using System.IO.Compression;
using GameLauncher.Core.Models;
using GameLauncher.Core.Security;
using GameLauncher.Core.Services;
using Xunit;

namespace GameLauncher.Tests;

// Altera AUTH_TOKEN/API_TOKEN/UPLOAD_FOLDER do processo: roda em série com os testes que sobem o serviço
[Collection("HostServiceEnvironment")]
public sealed class SecurityAndCoreTests
{
    [Fact]
    public void SecurityGuard_CidrAndTailscale_WorkCorrectly()
    {
        Assert.True(SecurityGuard.IsIpInCidr("192.168.10.45", "192.168.10.10", "255.255.255.0"));
        Assert.False(SecurityGuard.IsIpInCidr("192.168.11.45", "192.168.10.10", "255.255.255.0"));
        Assert.True(SecurityGuard.IsIpInCidr("10.0.5.99", "10.0.1.1", "255.255.0.0"));

        Assert.True(SecurityGuard.IsTailscaleIp("100.64.0.1"));
        Assert.True(SecurityGuard.IsTailscaleIp("100.127.255.254"));
        Assert.False(SecurityGuard.IsTailscaleIp("100.63.0.1"));
        Assert.False(SecurityGuard.IsTailscaleIp("100.128.0.1"));

        Assert.True(SecurityGuard.IsValidWolBroadcastIp("192.168.1.255"));
        Assert.True(SecurityGuard.IsValidWolBroadcastIp("255.255.255.255"));
        Assert.False(SecurityGuard.IsValidWolBroadcastIp("8.8.8.8"));
        Assert.False(SecurityGuard.IsValidWolBroadcastIp("1.1.1.255"));
    }

    [Fact]
    public void SecurityGuard_SelectiveBind_NeverUsesZeroZeroZeroZero()
    {
        var mockIfaces = new List<NetworkInterfaceEntry>
        {
            new("Ethernet", "192.168.50.10", "255.255.255.0", "AA:BB:CC:DD:EE:01", false),
            new("Tailscale", "100.80.10.5", "255.255.255.255", "AA:BB:CC:DD:EE:02", true),
            new("WAN", "203.0.113.5", "255.255.255.0", "AA:BB:CC:DD:EE:03", false)
        };

        var binds = SecurityGuard.GetSelectiveBindAddresses("192.168.50.10", mockIfaces);
        Assert.Contains("127.0.0.1", binds);
        Assert.Contains("192.168.50.10", binds);
        Assert.Contains("100.80.10.5", binds);
        Assert.DoesNotContain("0.0.0.0", binds);
        Assert.DoesNotContain("203.0.113.5", binds);
    }

    [Fact]
    public void SecurityGuard_ExactOriginAllowlist_BlocksLookalikes()
    {
        var opts = new SecurityOptions(
            NetworkInterfaces: new[] { new NetworkInterfaceEntry("Ethernet", "192.168.50.10", "255.255.255.0", "AA:BB:CC:DD:EE:01", false) },
            FrontendPort: "8060",
            ApiPort: "3060");

        Assert.True(SecurityGuard.IsAllowedOrigin("http://localhost:8060", "192.168.50.10", opts));
        Assert.True(SecurityGuard.IsAllowedOrigin("capacitor://localhost", "192.168.50.10", opts));
        Assert.True(SecurityGuard.IsAllowedOrigin("http://192.168.50.10:8060", "192.168.50.10", opts));
        Assert.False(SecurityGuard.IsAllowedOrigin("http://localhost.evil.com:8060", "192.168.50.10", opts));
        Assert.False(SecurityGuard.IsAllowedOrigin("https://attacker.ts.net", "192.168.50.10", opts));
    }

    [Fact]
    public void SecurityGuard_TokenComparisonIsFailClosed_AndRateLimiterTriggers()
    {
        Assert.False(SecurityGuard.VerifyTokenTimingSafe("", ""));
        Assert.False(SecurityGuard.VerifyTokenTimingSafe("abc", ""));
        Assert.False(SecurityGuard.VerifyTokenTimingSafe("", "abc"));
        Assert.True(SecurityGuard.VerifyTokenTimingSafe("gl_sec_12345", "gl_sec_12345"));
        Assert.False(SecurityGuard.VerifyTokenTimingSafe("gl_sec_12345", "gl_sec_12346"));

        Assert.True(SecurityGuard.IsAllowedSupabaseUrl("https://abc.supabase.co"));
        Assert.False(SecurityGuard.IsAllowedSupabaseUrl("http://abc.supabase.co"));
        Assert.False(SecurityGuard.IsAllowedSupabaseUrl("https://evil.example.com"));

        var tracker = new AuthFailureTracker();
        for (int i = 0; i < 10; i++) tracker.RecordFailure("192.168.50.99");
        var penalty = tracker.GetPenalty("192.168.50.99");
        Assert.True(penalty.Blocked);
        Assert.True(penalty.RetryAfterSec >= 55);
        tracker.Clear("192.168.50.99");
        Assert.False(tracker.GetPenalty("192.168.50.99").Blocked);
    }

    [Fact]
    public void SecretStore_DpapiRoundtrip_WorksOnWindows()
    {
        var original = "gl_hst_super_secret_test_value";
        var protectedVal = SecretStore.Protect(original);
        Assert.StartsWith(SecretStore.DpapiPrefix, protectedVal);
        Assert.NotEqual(original, protectedVal);
        Assert.Equal(original, SecretStore.Unprotect(protectedVal));
    }

    [Fact]
    public void HostPairing_SeparatesHostSecretFromRevocableDeviceTokens()
    {
        var tempFile = Path.Combine(Path.GetTempPath(), $"gl_pair_test_{Guid.NewGuid():N}.json");
        try
        {
            using var mgr = new HostPairingService(
                tempFile,
                () => (HostConfigService.DefaultSupabaseUrl, HostConfigService.DefaultSupabaseAnonKey),
                () => new HostSnapshot("192.168.50.10", "", 3060, "AA:BB:CC:DD:EE:01", "192.168.50.255", "1.32.1"));

            // host_secret NUNCA autentica como device_token
            var hostSecret = mgr.GetHostSecret();
            Assert.False(mgr.VerifyDeviceToken(hostSecret));

            var issued = mgr.IssueLocalDeviceToken("Pixel Test");
            Assert.True(mgr.VerifyDeviceToken(issued.Token));
            Assert.Single(mgr.ListDevices());

            // Revogar dispositivo invalida imediatamente
            var (ok, removed) = mgr.RevokeDevice(issued.Id);
            Assert.True(ok);
            Assert.Equal(1, removed);
            Assert.False(mgr.VerifyDeviceToken(issued.Token));

            // Unlink rotaciona hostSecret e limpa dispositivos
            var issued2 = mgr.IssueLocalDeviceToken("Tablet Test");
            Assert.True(mgr.VerifyDeviceToken(issued2.Token));
            mgr.UnlinkHost();
            Assert.NotEqual(hostSecret, mgr.GetHostSecret());
            Assert.False(mgr.VerifyDeviceToken(issued2.Token));
        }
        finally
        {
            try { File.Delete(tempFile); } catch { }
        }
    }

    private static HostPairingService NewPairing(string file) => new(
        file,
        () => (HostConfigService.DefaultSupabaseUrl, HostConfigService.DefaultSupabaseAnonKey),
        () => new HostSnapshot("192.168.50.10", "", 3060, "AA:BB:CC:DD:EE:01", "192.168.50.255", "1.41.0"));

    [Fact]
    public void HostPairing_SameAccountKeepsAllPhones()
    {
        var tempFile = Path.Combine(Path.GetTempPath(), $"gl_pair_same_{Guid.NewGuid():N}.json");
        try
        {
            using var mgr = NewPairing(tempFile);
            var tokenA = HostPairingService.GenerateDeviceToken();
            var tokenB = HostPairingService.GenerateDeviceToken();

            Assert.Equal(ClaimOutcome.Paired, mgr.CompleteClaim("host-1", "user-owner", "Celular A", "", HostPairingService.HashToken(tokenA)));
            Assert.Equal(ClaimOutcome.Paired, mgr.CompleteClaim("host-1", "user-owner", "Celular B", "", HostPairingService.HashToken(tokenB)));

            Assert.True(mgr.VerifyDeviceToken(tokenA));
            Assert.True(mgr.VerifyDeviceToken(tokenB));
            Assert.Equal(2, mgr.ListDevices().Count);
        }
        finally
        {
            try { File.Delete(tempFile); } catch { }
        }
    }

    [Fact]
    public void HostPairing_OtherAccountWaitsForApproval_ThenJoinsAsGuest()
    {
        var tempFile = Path.Combine(Path.GetTempPath(), $"gl_pair_guest_{Guid.NewGuid():N}.json");
        try
        {
            using var mgr = NewPairing(tempFile);
            var owner = HostPairingService.GenerateDeviceToken();
            var guest = HostPairingService.GenerateDeviceToken();
            mgr.CompleteClaim("host-owner", "user-owner", "Celular dono", "", HostPairingService.HashToken(owner));

            var outcome = mgr.CompleteClaim("host-guest", "user-guest", "Celular convidado", "Ana", HostPairingService.HashToken(guest));
            Assert.Equal(ClaimOutcome.AwaitingApproval, outcome);

            // Pendente: não autentica, mas também não é tratado como token inválido
            Assert.Equal(DeviceTokenState.PendingApproval, mgr.GetDeviceTokenState(guest));
            Assert.False(mgr.VerifyDeviceToken(guest));
            Assert.True(mgr.VerifyDeviceToken(owner));

            var (ok, _) = mgr.ResolvePendingApproval("guest");
            Assert.True(ok);
            Assert.True(mgr.VerifyDeviceToken(owner));
            Assert.True(mgr.VerifyDeviceToken(guest));

            // O PC continua da conta dona e o convidado fica salvo como tal
            var reloaded = HostPairingService.LoadIdentity(tempFile);
            Assert.Equal("host-owner", reloaded.HostId);
            Assert.Equal("user-owner", reloaded.UserId);
            var guestDev = Assert.Single(reloaded.PairedDevices, d => d.Role == PairedDeviceRoles.Guest);
            Assert.Equal("user-guest", guestDev.AccountId);
            Assert.Equal("Ana", guestDev.AccountLabel);

            // Nada pendente depois de decidir
            Assert.False(mgr.ResolvePendingApproval("guest").Success);
        }
        finally
        {
            try { File.Delete(tempFile); } catch { }
        }
    }

    [Fact]
    public void HostPairing_OtherAccount_TransferAndReject()
    {
        var tempFile = Path.Combine(Path.GetTempPath(), $"gl_pair_xfer_{Guid.NewGuid():N}.json");
        try
        {
            using var mgr = NewPairing(tempFile);
            var owner = HostPairingService.GenerateDeviceToken();
            var stranger = HostPairingService.GenerateDeviceToken();
            var newOwner = HostPairingService.GenerateDeviceToken();
            mgr.CompleteClaim("host-owner", "user-owner", "Celular dono", "", HostPairingService.HashToken(owner));

            // Recusar: o token nunca passa a valer
            mgr.CompleteClaim("host-x", "user-x", "Desconhecido", "", HostPairingService.HashToken(stranger));
            Assert.True(mgr.ResolvePendingApproval("reject").Success);
            Assert.Equal(DeviceTokenState.Invalid, mgr.GetDeviceTokenState(stranger));
            Assert.True(mgr.VerifyDeviceToken(owner));

            // Decisão inválida não consome o pedido
            mgr.CompleteClaim("host-new", "user-new", "Celular novo", "", HostPairingService.HashToken(newOwner));
            Assert.False(mgr.ResolvePendingApproval("qualquer").Success);

            // Transferir: nova conta vira dona e os aparelhos antigos saem
            Assert.True(mgr.ResolvePendingApproval("transfer").Success);
            Assert.True(mgr.VerifyDeviceToken(newOwner));
            Assert.False(mgr.VerifyDeviceToken(owner));
            var reloaded = HostPairingService.LoadIdentity(tempFile);
            Assert.Equal("host-new", reloaded.HostId);
            Assert.Equal("user-new", reloaded.UserId);
            Assert.All(reloaded.PairedDevices, d => Assert.Equal(PairedDeviceRoles.Owner, d.Role));
        }
        finally
        {
            try { File.Delete(tempFile); } catch { }
        }
    }

    [Fact]
    public void HostPairing_OldIdentityFileLoadsDevicesAsOwners()
    {
        var tempFile = Path.Combine(Path.GetTempPath(), $"gl_pair_legacy_{Guid.NewGuid():N}.json");
        try
        {
            var token = HostPairingService.GenerateDeviceToken();
            File.WriteAllText(tempFile, $$"""
            {
              "hostId": "host-legacy",
              "userId": "user-legacy",
              "hostname": "PC",
              "hostSecret": "gl_hst_0123456789abcdef0123456789abcdef",
              "pairedAt": "2026-01-01T00:00:00Z",
              "pairedDevices": [
                { "id": "d1", "name": "Celular", "tokenHash": "{{HostPairingService.HashToken(token)}}", "createdAt": "2026-01-01T00:00:00Z", "lastUsedAt": "" }
              ]
            }
            """);

            using var mgr = NewPairing(tempFile);
            Assert.True(mgr.VerifyDeviceToken(token));
            var dev = Assert.Single(HostPairingService.LoadIdentity(tempFile).PairedDevices);
            Assert.Equal(PairedDeviceRoles.Owner, dev.Role);
        }
        finally
        {
            try { File.Delete(tempFile); } catch { }
        }
    }

    [Fact]
    public void WolService_MagicPacketAndPhysicalNicSelection()
    {
        Assert.Equal("AA:BB:CC:DD:EE:FF", WolService.NormalizeMacAddress("aa-bb-cc-dd-ee-ff"));
        Assert.Equal("", WolService.NormalizeMacAddress("00:00:00:00:00:00"));
        Assert.Equal("192.168.10.255", WolService.ComputeSubnetBroadcast("192.168.10.50", "255.255.255.0"));

        var packet = WolService.CreateMagicPacket("AA:BB:CC:DD:EE:FF");
        Assert.Equal(102, packet.Length);
        for (int i = 0; i < 6; i++) Assert.Equal(0xFF, packet[i]);
        Assert.Equal(0xAA, packet[6]);
        Assert.Equal(0xFF, packet[101]);

        var ifaces = new List<NetworkInterfaceEntry>
        {
            new("vEthernet (WSL)", "172.24.0.1", "255.255.240.0", "00:15:5D:01:02:03", false),
            new("Tailscale", "100.80.1.2", "255.255.255.255", "11:22:33:44:55:66", true),
            new("Ethernet", "192.168.20.15", "255.255.255.0", "AA:11:BB:22:CC:33", false)
        };
        var target = WolService.DetectTarget(ifaces, "192.168.20.15");
        Assert.Equal("AA:11:BB:22:CC:33", target.Mac);
        Assert.Equal("192.168.20.255", target.BroadcastIp);
        Assert.Equal("Ethernet", target.InterfaceName);
    }

    [Fact]
    public void FileTransferService_BlocksExecutablesAndSanitizesNames()
    {
        Assert.True(FileTransferService.IsBlockedUploadExtension("malware.exe"));
        Assert.True(FileTransferService.IsBlockedUploadExtension("script.PS1"));
        Assert.True(FileTransferService.IsBlockedUploadExtension("evil.lnk"));
        Assert.False(FileTransferService.IsBlockedUploadExtension("screenshot.png"));
        Assert.False(FileTransferService.IsBlockedUploadExtension("manual.pdf"));

        Assert.Equal("secret.txt", FileTransferService.SanitizeUploadFilename("../../windows/secret.txt"));
        Assert.Equal("_CON.txt", FileTransferService.SanitizeUploadFilename("CON.txt"));

        // Atalhos e formatos executados pelo shell também são bloqueados
        Assert.True(FileTransferService.IsBlockedUploadExtension("jogo.url"));
        Assert.True(FileTransferService.IsBlockedUploadExtension("console.MSC"));
        Assert.True(FileTransferService.IsBlockedUploadExtension("ajuda.chm"));
        Assert.True(FileTransferService.IsBlockedUploadExtension("x.settingcontent-ms"));
        Assert.False(FileTransferService.IsBlockedUploadExtension("mod.zip"));
        Assert.False(FileTransferService.IsBlockedUploadExtension("rom.iso"));
    }

    [Fact]
    public void FileTransferService_ProtectedFoldersAndOverlap()
    {
        var tmpBase = Path.Combine(Path.GetTempPath(), $"gl_prot_{Guid.NewGuid():N}");
        var games = Path.Combine(tmpBase, "Jogos");
        var inbox = Path.Combine(tmpBase, "Recebidos");
        Directory.CreateDirectory(games);
        Directory.CreateDirectory(inbox);
        try
        {
            Assert.False(FileTransferService.IsProtectedPath(inbox));
            Assert.True(FileTransferService.IsProtectedPath(inbox, new[] { tmpBase }));
            Assert.True(FileTransferService.IsProtectedPath("   "));

            Assert.True(FileTransferService.PathsOverlap(games, games));
            Assert.True(FileTransferService.PathsOverlap(games, Path.Combine(games, "Sub")));
            Assert.True(FileTransferService.PathsOverlap(Path.Combine(games, "Sub"), games));
            Assert.False(FileTransferService.PathsOverlap(games, inbox));
            Assert.False(FileTransferService.PathsOverlap(games, games + "2"));
            Assert.False(FileTransferService.PathsOverlap(games, null));

            if (OperatingSystem.IsWindows())
            {
                var sysDrive = Path.GetPathRoot(Environment.GetFolderPath(Environment.SpecialFolder.Windows))!;
                Assert.True(FileTransferService.IsProtectedPath(sysDrive));
                Assert.True(FileTransferService.IsProtectedPath(Environment.GetFolderPath(Environment.SpecialFolder.Windows)));
                Assert.True(FileTransferService.IsProtectedPath(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles)));
                Assert.True(FileTransferService.IsProtectedPath(Environment.GetFolderPath(Environment.SpecialFolder.CommonStartup)));
                Assert.True(FileTransferService.IsProtectedPath(Environment.GetFolderPath(Environment.SpecialFolder.Startup)));
                Assert.True(FileTransferService.IsProtectedPath(@"\\servidor\compartilhamento"));

                var rejected = FileTransferService.ValidateCustomUploadFolder(Environment.GetFolderPath(Environment.SpecialFolder.CommonStartup));
                Assert.False(rejected.Valid);
            }

            Assert.True(FileTransferService.ValidateCustomUploadFolder(inbox).Valid);
        }
        finally
        {
            try { Directory.Delete(tmpBase, true); } catch { }
        }
    }

    [Fact]
    public void SecurityGuard_TailscaleAclFromOptions_IsEnforced()
    {
        var ifaces = new List<NetworkInterfaceEntry>
        {
            new("Ethernet", "192.168.50.10", "255.255.255.0", "AA:BB:CC:DD:EE:01", false),
            new("Tailscale", "100.80.10.5", "255.255.255.255", "AA:BB:CC:DD:EE:02", true)
        };
        var withAcl = new SecurityOptions(NetworkInterfaces: ifaces, AllowedTailscaleIps: "100.80.10.7, 100.80.10.8");
        Assert.True(SecurityGuard.IsAllowedClientIp("100.80.10.7", "192.168.50.10", withAcl));
        Assert.False(SecurityGuard.IsAllowedClientIp("100.80.10.9", "192.168.50.10", withAcl));
        Assert.True(SecurityGuard.IsAllowedClientIp("192.168.50.20", "192.168.50.10", withAcl));
    }

    [Fact]
    public void SaveBackupService_BlocksSystemPathsAndZipSlip()
    {
        Assert.False(SaveBackupService.ValidateSavePath(@"C:\").Valid);
        Assert.False(SaveBackupService.ValidateSavePath(@"C:\Windows").Valid);
        Assert.False(SaveBackupService.ValidateSavePath(@"C:\Windows\System32").Valid);
        Assert.False(SaveBackupService.ValidateSavePath(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)).Valid);
        Assert.True(SaveBackupService.ValidateSavePath(Path.Combine(Path.GetTempPath(), "MyGameSaves", "Slot1")).Valid);

        // Teste de proteção contra Zip-Slip
        var tmpDir = Path.Combine(Path.GetTempPath(), $"gl_zip_test_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tmpDir);
        try
        {
            var evilZip = Path.Combine(tmpDir, "evil.zip");
            using (var fs = File.Create(evilZip))
            using (var zip = new ZipArchive(fs, ZipArchiveMode.Create))
            {
                var entry = zip.CreateEntry("../../escaped.txt");
                using var sw = new StreamWriter(entry.Open());
                sw.Write("malicious");
            }
            var extractTarget = Path.Combine(tmpDir, "out");
            Assert.Throws<InvalidDataException>(() => SaveBackupService.ExtractZipSafe(evilZip, extractTarget));
        }
        finally
        {
            try { Directory.Delete(tmpDir, true); } catch { }
        }
    }

    [Fact]
    public void ParsersAndSemver_WorkAccurately()
    {
        Assert.Equal("1h 30m", GameLibraryService.FormatDurationText(5400));
        Assert.Equal(5400, GameLibraryService.ParseHumanDuration("1h 30m"));
        Assert.Equal(5400, GameLibraryService.ParseHumanDuration("01:30h"));
        Assert.Equal(45000, GameLibraryService.ParseHumanDuration("12:30"));
        Assert.Equal(360000 + 300, GameLibraryService.ParseHumanDuration("100:05h"));
        Assert.Null(GameLibraryService.ParseHumanDuration("12:75h"));
        Assert.True(UpdateServices.IsNewerVersion("1.32.0", "1.31.0"));
        Assert.False(UpdateServices.IsNewerVersion("1.31.0", "1.31.0"));

        var timerBad = PowerTimerService.ResolveSleepTimerSeconds(delaySeconds: 2);
        Assert.False(timerBad.Valid);
        var timerOk = PowerTimerService.ResolveSleepTimerSeconds(delayMinutes: 15);
        Assert.True(timerOk.Valid);
        Assert.Equal(900, timerOk.Seconds);
    }

    [Fact]
    public void TextFocusEdgeDetector_FiresOnlyOnFocusChanges()
    {
        var d = new TextFocusEdgeDetector();
        Assert.Null(d.Update(new TextFocusState(false, 0)));
        Assert.True(d.Update(new TextFocusState(true, 100)));   // entrou numa caixa
        Assert.Null(d.Update(new TextFocusState(true, 100)));   // mesma caixa: não reabre
        Assert.True(d.Update(new TextFocusState(true, 200)));   // outro campo
        Assert.False(d.Update(new TextFocusState(false, 0)));   // saiu do campo
        Assert.Null(d.Update(new TextFocusState(false, 0)));
        Assert.True(d.Update(new TextFocusState(true, 200)));   // voltou ao campo
        d.Reset();
        Assert.True(d.Update(new TextFocusState(true, 200)));
    }

    [Fact]
    public void HostConfigService_PersistsAutomationTouchpadSensitivityAcrossReloads()
    {
        var tmpRoot = Path.Combine(Path.GetTempPath(), $"gl_auto_root_{Guid.NewGuid():N}");
        var tmpData = Path.Combine(Path.GetTempPath(), $"gl_auto_data_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tmpRoot);
        Directory.CreateDirectory(tmpData);
        var prevEph = Environment.GetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV");
        try
        {
            Environment.SetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV", null);
            var cfg = new HostConfigService(new HostPaths(tmpRoot, tmpData));
            Assert.Equal(HostAutomationSettings.DefaultTouchpadSensitivity, cfg.TouchpadSensitivity);

            cfg.UpdateSettings(new HostSettingsPatch { Automation = new HostAutomationPatch { TouchpadSensitivity = 3.7 } });
            Assert.Equal(3.7, new HostConfigService(new HostPaths(tmpRoot, tmpData)).TouchpadSensitivity);

            // ReloadFromDisk (chamado pelo GET /settings) não pode voltar ao padrão
            cfg.ReloadFromDisk();
            Assert.Equal(3.7, cfg.TouchpadSensitivity);

            cfg.UpdateSettings(new HostSettingsPatch { Automation = new HostAutomationPatch { TouchpadSensitivity = -2 } });
            Assert.Equal(0, cfg.TouchpadSensitivity);
        }
        finally
        {
            Environment.SetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV", prevEph);
            try { Directory.Delete(tmpRoot, true); } catch { }
            try { Directory.Delete(tmpData, true); } catch { }
        }
    }

    [Fact]
    public void HostConfigService_WorksWithoutEnvOrBackendFolder_AndProtectsTokenWithDpapi()
    {
        var tmpRoot = Path.Combine(Path.GetTempPath(), $"gl_root_{Guid.NewGuid():N}");
        var tmpData = Path.Combine(Path.GetTempPath(), $"gl_progdata_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tmpRoot);
        Directory.CreateDirectory(tmpData);

        var prevAuth = Environment.GetEnvironmentVariable("AUTH_TOKEN");
        var prevApi = Environment.GetEnvironmentVariable("API_TOKEN");
        var prevEph = Environment.GetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV");
        try
        {
            Environment.SetEnvironmentVariable("AUTH_TOKEN", null);
            Environment.SetEnvironmentVariable("API_TOKEN", null);
            Environment.SetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV", null);

            var paths = new HostPaths(tmpRoot, tmpData);
            var cfg = new HostConfigService(paths);

            Assert.Equal(3060, cfg.Port);
            Assert.Equal(8060, cfg.FrontendPort);
            Assert.Equal(3061, cfg.DiscoveryUdpPort);
            Assert.StartsWith("gl_sec_", cfg.ApiToken);
            Assert.True(File.Exists(paths.ConfigFilePath));
            Assert.False(File.Exists(Path.Combine(tmpRoot, ".env")));
            Assert.False(File.Exists(Path.Combine(tmpData, ".env")));
            Assert.False(Directory.Exists(Path.Combine(tmpRoot, "backend")));

            var rawJson = File.ReadAllText(paths.ConfigFilePath);
            Assert.Contains(SecretStore.DpapiPrefix, rawJson);
            Assert.DoesNotContain(cfg.ApiToken, rawJson);
        }
        finally
        {
            Environment.SetEnvironmentVariable("AUTH_TOKEN", prevAuth);
            Environment.SetEnvironmentVariable("API_TOKEN", prevApi);
            Environment.SetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV", prevEph);
            try { Directory.Delete(tmpRoot, true); } catch { }
            try { Directory.Delete(tmpData, true); } catch { }
        }
    }

    [Fact]
    public void HostConfigService_MigratesLegacyEnvOnce_RemovesLegacyFile_AndSkipsExternalKeys()
    {
        var tmpRoot = Path.Combine(Path.GetTempPath(), $"gl_mig_root_{Guid.NewGuid():N}");
        var tmpData = Path.Combine(Path.GetTempPath(), $"gl_mig_data_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tmpRoot);
        Directory.CreateDirectory(tmpData);

        var prevAuth = Environment.GetEnvironmentVariable("AUTH_TOKEN");
        var prevApi = Environment.GetEnvironmentVariable("API_TOKEN");
        var prevEph = Environment.GetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV");
        try
        {
            Environment.SetEnvironmentVariable("AUTH_TOKEN", null);
            Environment.SetEnvironmentVariable("API_TOKEN", null);
            Environment.SetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV", null);

            var legacyEnv = Path.Combine(tmpData, ".env");
            File.WriteAllText(legacyEnv,
                "PORT=3077\nFRONTEND_PORT=8077\nDISCOVERY_UDP_PORT=3078\n" +
                "GAME_FOLDER=D:\\MyGames\nAUTH_TOKEN=gl_sec_legacy_migrated_999\n" +
                "STEAM_API_KEY=personal_key_must_not_be_saved\n");

            var paths = new HostPaths(tmpRoot, tmpData);
            var cfg = new HostConfigService(paths);

            Assert.True(cfg.MigratedLegacyEnv);
            Assert.Equal(3077, cfg.Port);
            Assert.Equal(8077, cfg.FrontendPort);
            Assert.Equal(3078, cfg.DiscoveryUdpPort);
            Assert.Equal(@"D:\MyGames", cfg.GameFolder);
            Assert.Equal("gl_sec_legacy_migrated_999", cfg.ApiToken);
            Assert.False(File.Exists(legacyEnv));

            var rawJson = File.ReadAllText(paths.ConfigFilePath);
            Assert.Contains(SecretStore.DpapiPrefix, rawJson);
            Assert.DoesNotContain("gl_sec_legacy_migrated_999", rawJson);
            Assert.DoesNotContain("personal_key_must_not_be_saved", rawJson);
        }
        finally
        {
            Environment.SetEnvironmentVariable("AUTH_TOKEN", prevAuth);
            Environment.SetEnvironmentVariable("API_TOKEN", prevApi);
            Environment.SetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV", prevEph);
            try { Directory.Delete(tmpRoot, true); } catch { }
            try { Directory.Delete(tmpData, true); } catch { }
        }
    }

    [Fact]
    public async Task UpdateServices_ValidatesSemverGithubHttpsAndSha256()
    {
        Assert.True(UpdateServices.IsNewerVersion("v1.34.0", "1.33.2"));
        Assert.False(UpdateServices.IsNewerVersion("1.33.2", "1.33.2"));
        Assert.False(UpdateServices.IsNewerVersion("1.32.0", "1.33.2"));

        Assert.True(UpdateServices.IsAllowedGithubHttpsUrl("https://github.com/IgorCarlosDias/GameLauncher/releases/download/v1.34.0/GameLauncher-Setup-v1.34.0-win64.exe"));
        Assert.True(UpdateServices.IsAllowedGithubHttpsUrl("https://objects.githubusercontent.com/github-production-release-asset/test.exe"));
        Assert.True(UpdateServices.IsAllowedGithubHttpsUrl("https://release-assets.githubusercontent.com/test.exe"));
        Assert.False(UpdateServices.IsAllowedGithubHttpsUrl("http://github.com/IgorCarlosDias/GameLauncher/test.exe"));
        Assert.False(UpdateServices.IsAllowedGithubHttpsUrl("https://evil.example.com/test.exe"));

        var tmpFile = Path.Combine(Path.GetTempPath(), $"gl_sha_{Guid.NewGuid():N}.bin");
        try
        {
            await File.WriteAllBytesAsync(tmpFile, new byte[] { 1, 2, 3, 4, 5 });
            var actual = await UpdateServices.ComputeFileSha256Async(tmpFile);
            var parsed = UpdateServices.ParseSha256Content($"{actual}  GameLauncher-Setup-v1.34.0-win64.exe\n");
            Assert.Equal(actual, parsed);
            Assert.Equal(64, actual.Length);
        }
        finally
        {
            try { File.Delete(tmpFile); } catch { }
        }
    }

    [Fact]
    public void HeartbeatIntervalAndCloudSaveQuota_EnforceFreePlanLimits()
    {
        Assert.Equal(TimeSpan.FromMinutes(5), HostPairingService.DefaultHeartbeatInterval);
        Assert.Equal(TimeSpan.FromSeconds(5), HostPairingService.HeartbeatDebounceInterval);

        Assert.Equal(25L * 1024 * 1024, SaveBackupService.MaxCloudQuotaBytes);
        Assert.Equal(10L * 1024 * 1024, SaveBackupService.MaxSingleSaveBytes);
        Assert.Equal(2, SaveBackupService.MaxSnapshotsPerGame);

        var ok = SaveBackupService.ValidateCloudQuota(5 * 1024 * 1024, 10 * 1024 * 1024);
        Assert.True(ok.Allowed);

        var tooBigFile = SaveBackupService.ValidateCloudQuota(11 * 1024 * 1024, 0);
        Assert.False(tooBigFile.Allowed);

        var quotaFull = SaveBackupService.ValidateCloudQuota(2 * 1024 * 1024, 24 * 1024 * 1024);
        Assert.False(quotaFull.Allowed);
    }

    [Fact]
    public void RetentionService_PrunesOnlyExpiredFiles_AndPreservesRecentFiles()
    {
        var tmpDir = Path.Combine(Path.GetTempPath(), $"gl_ret_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tmpDir);
        try
        {
            var oldFile = Path.Combine(tmpDir, "old.log");
            var newFile = Path.Combine(tmpDir, "new.log");
            File.WriteAllText(oldFile, "old");
            File.WriteAllText(newFile, "new");
            File.SetLastWriteTimeUtc(oldFile, DateTime.UtcNow.AddDays(-20));
            File.SetLastWriteTimeUtc(newFile, DateTime.UtcNow.AddHours(-1));

            int removed = RetentionService.PruneOldFilesInDirectory(tmpDir, "*", DateTime.UtcNow.AddDays(-14));
            Assert.Equal(1, removed);
            Assert.False(File.Exists(oldFile));
            Assert.True(File.Exists(newFile));
        }
        finally
        {
            try { Directory.Delete(tmpDir, true); } catch { }
        }
    }

    [Fact]
    public void CloudSavesFeatureFlag_DefaultsToDisabled_WhilePreservingQuotaLogic()
    {
        var tmpRoot = Path.Combine(Path.GetTempPath(), $"gl_ff_root_{Guid.NewGuid():N}");
        var tmpData = Path.Combine(Path.GetTempPath(), $"gl_ff_data_{Guid.NewGuid():N}");
        var prevUpload = Environment.GetEnvironmentVariable("UPLOAD_FOLDER");
        var prevEph = Environment.GetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV");
        Environment.SetEnvironmentVariable("UPLOAD_FOLDER", null);
        Environment.SetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV", null);
        Directory.CreateDirectory(tmpRoot);
        Directory.CreateDirectory(tmpData);
        try
        {
            var cfg = new HostConfigService(new HostPaths(tmpRoot, tmpData));
            Assert.False(cfg.EnableCloudSaves);
            Assert.True(SaveBackupService.ValidateCloudQuota(1024, 0).Allowed);

            var customUpload = Path.Combine(tmpData, "MeusRecebidos");
            Directory.CreateDirectory(customUpload);
            var validRes = FileTransferService.ValidateCustomUploadFolder(customUpload);
            Assert.True(validRes.Valid);
            Assert.Equal(Path.GetFullPath(customUpload), validRes.NormalizedPath);

            cfg.UpdateSettings(new HostSettingsPatch { UploadFolder = validRes.NormalizedPath });
            var cfgReloaded = new HostConfigService(new HostPaths(tmpRoot, tmpData));
            Assert.Equal(Path.GetFullPath(customUpload), cfgReloaded.UploadFolder);

            var missingDir = Path.Combine(tmpData, "PastaInexistente_12345");
            var invalidRes = FileTransferService.ValidateCustomUploadFolder(missingDir);
            Assert.False(invalidRes.Valid);
            Assert.Contains("Pasta não encontrada", invalidRes.ErrorMessage);

            var emptyRes = FileTransferService.ValidateCustomUploadFolder("   ");
            Assert.True(emptyRes.Valid);
            Assert.Equal(string.Empty, emptyRes.NormalizedPath);
            Assert.DoesNotContain("systemprofile", FileTransferService.ResolveUploadFolder(emptyRes.NormalizedPath), StringComparison.OrdinalIgnoreCase);

            // Valida helper de elevação de processo e contrato IPC de erro UIPI/UAC
            _ = NativeSystemControl.IsProcessElevated();
            var errResp = new SessionIpcResponse { Ok = false, Error = "Entrada bloqueada pelo Windows (UAC/UIPI)." };
            Assert.False(errResp.Ok);
            Assert.Contains("UIPI", errResp.Error);
        }
        finally
        {
            Environment.SetEnvironmentVariable("UPLOAD_FOLDER", prevUpload);
            Environment.SetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV", prevEph);
            try { Directory.Delete(tmpRoot, true); } catch { }
            try { Directory.Delete(tmpData, true); } catch { }
        }
    }

    [Fact]
    public async Task NotifyFileReceivedAsync_RaisesLocalEventAndSerializesIpcRequest()
    {
        var req = new SessionIpcRequest
        {
            Cmd = "notify_file_received",
            Arg1 = "save.zip",
            Arg2 = @"C:\Users\igorc\Downloads\GameLauncher",
        };
        var json = System.Text.Json.JsonSerializer.Serialize(req);
        var roundtrip = System.Text.Json.JsonSerializer.Deserialize<SessionIpcRequest>(json);
        Assert.NotNull(roundtrip);
        Assert.Equal("notify_file_received", roundtrip!.Cmd);
        Assert.Equal("save.zip", roundtrip.Arg1);
        Assert.Equal(@"C:\Users\igorc\Downloads\GameLauncher", roundtrip.Arg2);

        if (System.Diagnostics.Process.GetCurrentProcess().SessionId != 0)
        {
            using var dispatcher = new SystemCommandDispatcher(new NativeSystemControl());
            string? capturedFile = null;
            string? capturedDir = null;
            dispatcher.LocalFileReceived += (f, d) =>
            {
                capturedFile = f;
                capturedDir = d;
            };

            await dispatcher.NotifyFileReceivedAsync("rom.iso", @"C:\Games\Uploads");
            Assert.Equal("rom.iso", capturedFile);
            Assert.Equal(@"C:\Games\Uploads", capturedDir);
        }
    }
}
