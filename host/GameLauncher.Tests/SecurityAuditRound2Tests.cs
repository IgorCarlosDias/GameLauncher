using System.Diagnostics;
using System.IO.Compression;
using GameLauncher.Core.Models;
using GameLauncher.Core.Security;
using GameLauncher.Core.Services;
using Xunit;

namespace GameLauncher.Tests;

/// <summary>Testes da segunda rodada de auditoria (DNS rebinding, discovery, tokens, links, rótulos, launch).</summary>
public class SecurityAuditRound2Tests
{
    // ===== DNS rebinding: cabeçalho Host =====
    [Theory]
    [InlineData("192.168.0.10", true)]
    [InlineData("100.101.102.103", true)]
    [InlineData("localhost", true)]
    [InlineData("[::1]", true)]
    [InlineData("MEU-PC", true)]
    [InlineData("meu-pc.local", true)]
    [InlineData("pc.tail1234.ts.net", true)]
    [InlineData("app.exemplo.com", true)]
    [InlineData("evil.example.com", false)]
    [InlineData("192.168.0.10.nip.io", false)]
    [InlineData("", false)]
    public void HostHeader_SoIpLocalhostNomeDoPcOuConfigurado(string host, bool allowed)
    {
        Assert.Equal(allowed, SecurityGuard.IsAllowedHostHeader(
            host, magicDnsHost: "pc.tail1234.ts.net", extraOrigins: "https://app.exemplo.com:8443", machineName: "MEU-PC"));
    }

    // ===== Discovery UDP: limite por origem e global =====
    [Fact]
    public void Discovery_LimitaUmaRespostaPorSegundoPorOrigem()
    {
        var limiter = new DiscoveryRateLimiter();
        Assert.True(limiter.TryAcquire("192.168.0.20", 10_000));
        Assert.False(limiter.TryAcquire("192.168.0.20", 10_500));
        Assert.True(limiter.TryAcquire("192.168.0.20", 11_000));
    }

    [Fact]
    public void Discovery_TetoGlobalPorSegundo()
    {
        var limiter = new DiscoveryRateLimiter();
        int accepted = Enumerable.Range(0, 100).Count(i => limiter.TryAcquire($"10.0.0.{i}", 50_000));
        Assert.Equal(DiscoveryRateLimiter.GlobalPerSecond, accepted);
        Assert.True(limiter.TryAcquire("10.0.1.1", 51_000));
    }

    // ===== Tokens de aparelho: expiração por inatividade =====
    [Fact]
    public void TokenDeAparelho_ExpiraAposPeriodoSemUso()
    {
        var now = new DateTime(2026, 12, 11, 12, 0, 0, DateTimeKind.Utc);
        Assert.False(HostPairingService.IsDeviceTokenExpired(now.AddDays(-179).ToString("O"), now));
        Assert.True(HostPairingService.IsDeviceTokenExpired(now.AddDays(-181).ToString("O"), now));
        Assert.False(HostPairingService.IsDeviceTokenExpired("", now)); // sem registro: não derruba
    }

    [Fact]
    public void TokenDeAparelho_SemUsoRegistradoContaAPartirDeAgoraEExpiradoEhRemovido()
    {
        var dir = Directory.CreateTempSubdirectory("gl-tok-");
        try
        {
            var path = Path.Combine(dir.FullName, "host-identity.json");
            var token = HostPairingService.GenerateDeviceToken();
            var oldToken = HostPairingService.GenerateDeviceToken();
            HostPairingService.SaveIdentity(new HostIdentity
            {
                HostSecret = HostPairingService.GenerateHostSecret(),
                PairedDevices = new List<PairedDevice>
                {
                    // Versão antiga: nunca gravou o último uso
                    new() { Id = "a", Name = "Antigo", TokenHash = HostPairingService.HashToken(token), CreatedAt = "2020-01-01T00:00:00Z", LastUsedAt = "" },
                    new() { Id = "b", Name = "Esquecido", TokenHash = HostPairingService.HashToken(oldToken), CreatedAt = "2020-01-01T00:00:00Z", LastUsedAt = "2021-01-01T00:00:00Z" }
                }
            }, path);

            var svc = new HostPairingService(path, () => ("", ""), () => new HostSnapshot("", "", 3060, "", "", "1.0.0", 0, ""));
            Assert.Equal(DeviceTokenState.Valid, svc.GetDeviceTokenState(token));
            Assert.Equal(DeviceTokenState.Invalid, svc.GetDeviceTokenState(oldToken));
            Assert.DoesNotContain(HostPairingService.LoadIdentity(path).PairedDevices, d => d.Id == "b");
            Assert.False(File.Exists(path + ".tmp"));
        }
        finally
        {
            dir.Delete(recursive: true);
        }
    }

    // ===== Rótulo da conta no diálogo de aprovação =====
    [Fact]
    public void RotuloDaConta_SemQuebrasDeLinhaNemCaracteresDeDirecao()
    {
        var label = PairedDeviceNames.Sanitize("Igor\r\n\r\nEste é seu celular: clique em Transferir\u202Eodot", HostPairingService.MaxAccountLabelLength);
        Assert.DoesNotContain('\n', label);
        Assert.DoesNotContain('\u202E', label);
        Assert.StartsWith("Igor Este é seu celular", label);
    }

    // ===== Launch sem elevação: montagem do comando =====
    [Fact]
    public void LaunchSemElevacao_ExeComArgumentosEUriViaExplorer()
    {
        var exe = UnelevatedLauncher.BuildCommand(@"C:\Jogos\Hades\Hades.exe", "-windowed", @"C:\Windows");
        Assert.Equal((@"C:\Jogos\Hades\Hades.exe", "\"C:\\Jogos\\Hades\\Hades.exe\" -windowed"), exe);

        var uri = UnelevatedLauncher.BuildCommand("steam://rungameid/1145360", null, @"C:\Windows");
        Assert.Equal((@"C:\Windows\explorer.exe", "\"C:\\Windows\\explorer.exe\" \"steam://rungameid/1145360\""), uri);

        // Jogo que exige administrador: vai para o Explorer (UAC na tela do PC)
        var admin = UnelevatedLauncher.BuildCommand(@"C:\Jogos\Antigo\setup.exe", "-x", @"C:\Windows", forceShell: true);
        Assert.Equal((@"C:\Windows\explorer.exe", "\"C:\\Windows\\explorer.exe\" \"C:\\Jogos\\Antigo\\setup.exe\""), admin);

        Assert.Null(UnelevatedLauncher.BuildCommand("C:\\x\" & calc.exe \"", null, @"C:\Windows"));
        Assert.Null(UnelevatedLauncher.BuildCommand("   ", null, @"C:\Windows"));
    }

    // ===== Saves: junctions não são seguidas pelo serviço (SYSTEM) =====
    [Fact]
    public void Saves_BackupIgnoraJunctionERestauracaoRecusaDestinoRedirecionado()
    {
        var root = Directory.CreateTempSubdirectory("gl-save-");
        try
        {
            var save = Directory.CreateDirectory(Path.Combine(root.FullName, "save"));
            var secret = Directory.CreateDirectory(Path.Combine(root.FullName, "protegido"));
            File.WriteAllText(Path.Combine(save.FullName, "slot1.sav"), "ok");
            File.WriteAllText(Path.Combine(secret.FullName, "senha.txt"), "segredo");
            Assert.True(CreateJunction(Path.Combine(save.FullName, "link"), secret.FullName));

            var zip = Path.Combine(root.FullName, "b.zip");
            var (count, _) = SaveBackupService.WriteSafeZip(save.FullName, zip);
            Assert.Equal(1, count);
            using (var archive = ZipFile.OpenRead(zip))
                Assert.DoesNotContain(archive.Entries, e => e.FullName.Contains("senha"));

            Assert.True(ReparsePointGuard.HasReparsePointInPath(Path.Combine(save.FullName, "link", "x.dll")));
            Assert.False(ReparsePointGuard.HasReparsePointInPath(Path.Combine(save.FullName, "slot1.sav")));
            Assert.Throws<InvalidDataException>(() => SaveBackupService.ExtractZipSafe(zip, Path.Combine(save.FullName, "link")));
            Assert.False(File.Exists(Path.Combine(secret.FullName, "slot1.sav")));
        }
        finally
        {
            try { Directory.Delete(Path.Combine(root.FullName, "save", "link"), recursive: false); } catch { }
            root.Delete(recursive: true);
        }
    }

    // ===== Pasta de instalação gravável por contas comuns =====
    [Fact]
    public void PastaDeInstalacao_DetectaPastaGravavelPorUsuarioComum()
    {
        var userDir = Directory.CreateTempSubdirectory("gl-app-");
        try
        {
            Assert.NotEmpty(DataDirectoryAcl.FindNonAdminWritableAncestors(userDir.FullName));
        }
        finally
        {
            userDir.Delete();
        }
        var system32 = Environment.GetFolderPath(Environment.SpecialFolder.System);
        Assert.Empty(DataDirectoryAcl.FindNonAdminWritableAncestors(system32));
    }

    private static bool CreateJunction(string link, string target)
    {
        using var p = Process.Start(new ProcessStartInfo("cmd.exe", $"/c mklink /J \"{link}\" \"{target}\"")
        {
            CreateNoWindow = true,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        })!;
        p.WaitForExit(10_000);
        return p.ExitCode == 0 && Directory.Exists(link);
    }
}
