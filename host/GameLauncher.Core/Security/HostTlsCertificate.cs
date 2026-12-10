using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace GameLauncher.Core.Security;

/// <summary>
/// Certificado TLS próprio do PC (autoassinado, ECDSA P-256) para a API e o WebSocket na rede local.
/// Fica em %ProgramData%\GameLauncher\secure\host-tls.pfx (só SYSTEM e Administradores) e é reaproveitado
/// entre reinícios: o app não confia em autoridade nenhuma, e sim no SHA-256 da chave pública
/// (<see cref="SpkiSha256"/>), que recebe pelo pareamento via Supabase e fixa para aquele PC.
/// </summary>
public sealed class HostTlsCertificate : IDisposable
{
    private const string FileName = "host-tls.pfx";

    public X509Certificate2 Certificate { get; }

    /// <summary>SHA-256 do SubjectPublicKeyInfo, em hexadecimal minúsculo (64 caracteres).</summary>
    public string SpkiSha256 { get; }

    private HostTlsCertificate(X509Certificate2 certificate)
    {
        Certificate = certificate;
        SpkiSha256 = ComputeSpkiSha256(certificate);
    }

    public static string GetPath(string dataDir) => Path.Combine(dataDir, "secure", FileName);

    /// <summary>Lê o certificado salvo ou cria um novo. Um arquivo corrompido ou sem chave privada é substituído.</summary>
    public static HostTlsCertificate LoadOrCreate(string dataDir, Action<string>? log = null)
    {
        LocalAdminKey.EnsureSecureDirectory(dataDir);
        var path = GetPath(dataDir);

        if (File.Exists(path))
        {
            try
            {
                var loaded = Load(File.ReadAllBytes(path));
                if (loaded.HasPrivateKey && loaded.NotAfter > DateTime.UtcNow.AddDays(30))
                    return new HostTlsCertificate(loaded);
                loaded.Dispose();
                log?.Invoke("Certificado TLS do host vencendo ou sem chave privada; gerando um novo.");
            }
            catch (Exception ex)
            {
                log?.Invoke($"Certificado TLS do host ilegível ({ex.GetType().Name}); gerando um novo.");
            }
        }

        var pfx = CreatePfx(Environment.MachineName);
        var tmp = path + ".tmp";
        File.WriteAllBytes(tmp, pfx);
        File.Move(tmp, path, overwrite: true);
        log?.Invoke("Certificado TLS do host criado.");
        return new HostTlsCertificate(Load(pfx));
    }

    internal static byte[] CreatePfx(string machineName)
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var cn = new string((machineName ?? "PC").Where(c => char.IsLetterOrDigit(c) || c is '-' or '_').Take(60).ToArray());
        var req = new CertificateRequest($"CN=GameLauncher {(cn.Length > 0 ? cn : "PC")}", key, HashAlgorithmName.SHA256);
        req.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
        req.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, true));
        req.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(new OidCollection { new Oid("1.3.6.1.5.5.7.3.1") }, false));
        var san = new SubjectAlternativeNameBuilder();
        san.AddIpAddress(IPAddress.Loopback);
        if (!string.IsNullOrWhiteSpace(cn)) san.AddDnsName(cn.ToLowerInvariant());
        req.CertificateExtensions.Add(san.Build());
        using var cert = req.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddYears(10));
        return cert.Export(X509ContentType.Pfx);
    }

    // O SChannel (Windows) exige a chave em um provedor, não em memória efêmera; ela some quando o
    // certificado é descartado, o que acontece só quando o serviço para.
    private static X509Certificate2 Load(byte[] pfx)
        => new(pfx, (string?)null, DataDirectoryAcl.IsLocalSystem() ? X509KeyStorageFlags.MachineKeySet : X509KeyStorageFlags.UserKeySet);

    public static string ComputeSpkiSha256(X509Certificate2 certificate)
        => Convert.ToHexString(SHA256.HashData(certificate.PublicKey.ExportSubjectPublicKeyInfo())).ToLowerInvariant();

    public void Dispose() => Certificate.Dispose();
}
