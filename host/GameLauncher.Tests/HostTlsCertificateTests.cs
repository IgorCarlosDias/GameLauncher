using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography.X509Certificates;
using GameLauncher.Core.Models;
using GameLauncher.Core.Security;
using GameLauncher.Core.Services;
using Xunit;

namespace GameLauncher.Tests;

/// <summary>C8: certificado próprio do PC para HTTPS/WSS na rede local, fixado no app pela chave pública.</summary>
public sealed class HostTlsCertificateTests : IDisposable
{
    private readonly string _dataDir = Path.Combine(Path.GetTempPath(), $"gl_tls_{Guid.NewGuid():N}");

    public HostTlsCertificateTests() => Directory.CreateDirectory(_dataDir);

    public void Dispose()
    {
        try { Directory.Delete(_dataDir, true); } catch { }
    }

    [Fact]
    public void Certificate_IsReusedAcrossRestarts()
    {
        string first;
        using (var a = HostTlsCertificate.LoadOrCreate(_dataDir)) first = a.SpkiSha256;
        using var b = HostTlsCertificate.LoadOrCreate(_dataDir);

        Assert.Matches("^[0-9a-f]{64}$", first);
        Assert.Equal(first, b.SpkiSha256);
        Assert.True(b.Certificate.HasPrivateKey);
        Assert.True(File.Exists(HostTlsCertificate.GetPath(_dataDir)));
    }

    [Fact]
    public void CorruptedFile_IsReplacedWithNewCertificate()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(HostTlsCertificate.GetPath(_dataDir))!);
        File.WriteAllBytes(HostTlsCertificate.GetPath(_dataDir), new byte[] { 1, 2, 3 });
        using var cert = HostTlsCertificate.LoadOrCreate(_dataDir);
        Assert.True(cert.Certificate.HasPrivateKey);
        Assert.Matches("^[0-9a-f]{64}$", cert.SpkiSha256);
    }

    [Fact]
    public async Task TlsHandshake_SucceedsOnlyForPinnedPublicKey()
    {
        using var hostCert = HostTlsCertificate.LoadOrCreate(_dataDir);
        Assert.True(await HandshakeAsync(hostCert.Certificate, hostCert.SpkiSha256));

        // Outro certificado no mesmo endereço (ataque no Wi-Fi) não passa pelo pin
        var otherDir = Path.Combine(_dataDir, "other");
        using var attacker = HostTlsCertificate.LoadOrCreate(otherDir);
        Assert.NotEqual(hostCert.SpkiSha256, attacker.SpkiSha256);
        Assert.False(await HandshakeAsync(attacker.Certificate, hostCert.SpkiSha256));
    }

    [Fact]
    public void Snapshot_PublishesTlsOnlyWithValidPortAndFingerprint()
    {
        var spki = new string('a', 64);
        Assert.Equal(3062, HostPairingService.TlsPortOrNull(new HostSnapshot("", "", 3060, "", "", "1", 3062, spki)));
        Assert.Null(HostPairingService.TlsPortOrNull(new HostSnapshot("", "", 3060, "", "", "1")));
        Assert.Null(HostPairingService.TlsPortOrNull(new HostSnapshot("", "", 3060, "", "", "1", 3062, "abc")));
        Assert.Null(HostPairingService.TlsPortOrNull(new HostSnapshot("", "", 3060, "", "", "1", 0, spki)));
    }

    /// <summary>Servidor TLS (SChannel) com o certificado; cliente aceita só a chave pública fixada.</summary>
    private static async Task<bool> HandshakeAsync(X509Certificate2 serverCert, string pinnedSpki)
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        try
        {
            var serverTask = Task.Run(async () =>
            {
                using var tcp = await listener.AcceptTcpClientAsync();
                using var ssl = new SslStream(tcp.GetStream());
                try { await ssl.AuthenticateAsServerAsync(serverCert); } catch { }
            });

            using var client = new TcpClient();
            await client.ConnectAsync(IPAddress.Loopback, port);
            using var clientSsl = new SslStream(client.GetStream(), false, (_, cert, _, _) =>
                cert is not null && HostTlsCertificate.ComputeSpkiSha256(new X509Certificate2(cert)) == pinnedSpki);
            bool ok;
            try
            {
                await clientSsl.AuthenticateAsClientAsync("192.168.0.10");
                ok = clientSsl.IsAuthenticated;
            }
            catch (System.Security.Authentication.AuthenticationException)
            {
                ok = false;
            }
            await Task.WhenAny(serverTask, Task.Delay(5000));
            return ok;
        }
        finally
        {
            listener.Stop();
        }
    }
}
