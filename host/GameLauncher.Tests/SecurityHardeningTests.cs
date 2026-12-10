using System.IO.Pipes;
using System.Net;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using GameLauncher.Core.Models;
using GameLauncher.Core.Security;
using GameLauncher.Core.Services;
using Microsoft.AspNetCore.Mvc.Testing;
using Xunit;

namespace GameLauncher.Tests;

/// <summary>Correções C1–C7 da auditoria de segurança.</summary>
public sealed class SecurityHardeningTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), $"gl_sec_{Guid.NewGuid():N}");

    public SecurityHardeningTests() => Directory.CreateDirectory(_dir);

    public void Dispose()
    {
        try { Directory.Delete(_dir, true); } catch { }
    }

    // ===== C1: pasta de dados =====

    [Fact]
    public void DataDirAcl_IsProtectedAndOnlyGrantsSystemAndAdministrators()
    {
        var security = DataDirectoryAcl.BuildRootSecurity();
        Assert.True(security.AreAccessRulesProtected);

        var sids = security.GetAccessRules(true, true, typeof(SecurityIdentifier))
            .Cast<FileSystemAccessRule>()
            .Select(r => ((SecurityIdentifier)r.IdentityReference).Value)
            .OrderBy(v => v)
            .ToArray();
        Assert.Equal(new[] { "S-1-5-18", "S-1-5-32-544" }, sids);
    }

    [Fact]
    public void DataDirAcl_HardenIsNoOpOutsideLocalSystem()
    {
        Assert.False(DataDirectoryAcl.IsLocalSystem());
        Assert.Equal(0, DataDirectoryAcl.Harden(_dir));
    }

    [Fact]
    public void UpdateRepo_IsPinnedAndIgnoresConfigAndEnvironment()
    {
        var previous = Environment.GetEnvironmentVariable("GITHUB_REPO");
        try
        {
            Environment.SetEnvironmentVariable("GITHUB_REPO", "attacker/evil");
            var config = new HostConfigService(new HostPaths(null, _dir));
            Assert.Equal(HostConfigService.DefaultGithubRepo, config.GithubRepo);
        }
        finally
        {
            Environment.SetEnvironmentVariable("GITHUB_REPO", previous);
        }
    }

    // ===== C2: atualização falha fechada =====

    private const string InstallerUrl = "https://github.com/IgorCarlosDias/GameLauncher/releases/download/v9.9.9/GameLauncher-Setup.exe";

    private sealed class ReleaseHandler(byte[] installer, string? shaContent) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var url = request.RequestUri!.ToString();
            if (url.EndsWith(".sha256", StringComparison.Ordinal))
            {
                return Task.FromResult(shaContent is null
                    ? new HttpResponseMessage(HttpStatusCode.NotFound)
                    : new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(shaContent) });
            }
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(installer) });
        }
    }

    private (UpdateServices Updates, HostPaths Paths) NewUpdates(byte[] installer, string? sha)
    {
        var paths = new HostPaths(null, _dir);
        return (new UpdateServices(new HostConfigService(paths), new HttpClient(new ReleaseHandler(installer, sha))), paths);
    }

    private static DesktopUpdateInfo Info(string? shaUrl) => new(
        "1.0.0", "9.9.9", true, "v9.9.9", "", "", "GameLauncher-Setup.exe", InstallerUrl, shaUrl, 4);

    private static string Hex(byte[] data) => Convert.ToHexString(SHA256.HashData(data)).ToLowerInvariant();

    [Fact]
    public async Task DesktopUpdate_RefusesReleaseWithoutChecksum()
    {
        var (updates, paths) = NewUpdates(new byte[] { 1, 2, 3, 4 }, null);
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => updates.DownloadAndVerifyDesktopInstallerAsync(Info(null)));
        Assert.Contains("checksum", ex.Message, StringComparison.OrdinalIgnoreCase);
        Assert.False(Directory.Exists(paths.TempUpdatesDir) && Directory.EnumerateFiles(paths.TempUpdatesDir).Any());
    }

    [Fact]
    public async Task DesktopUpdate_RefusesUnreadableChecksumFile()
    {
        var (updates, _) = NewUpdates(new byte[] { 1, 2, 3, 4 }, "sem hash aqui");
        await Assert.ThrowsAsync<InvalidOperationException>(() => updates.DownloadAndVerifyDesktopInstallerAsync(Info(InstallerUrl + ".sha256")));
    }

    [Fact]
    public async Task DesktopUpdate_DeletesDownloadWhenHashDoesNotMatch()
    {
        var (updates, paths) = NewUpdates(new byte[] { 1, 2, 3, 4 }, Hex(new byte[] { 9, 9, 9 }) + "  GameLauncher-Setup.exe");
        await Assert.ThrowsAsync<InvalidOperationException>(() => updates.DownloadAndVerifyDesktopInstallerAsync(Info(InstallerUrl + ".sha256")));
        Assert.Empty(Directory.EnumerateFiles(paths.TempUpdatesDir));
    }

    [Fact]
    public async Task DesktopUpdate_VerifiedInstallerIsLockedAgainstSwapUntilDisposed()
    {
        var payload = new byte[] { 1, 2, 3, 4 };
        var (updates, paths) = NewUpdates(payload, Hex(payload) + "  GameLauncher-Setup.exe\r\n");

        string path;
        using (var installer = await updates.DownloadAndVerifyDesktopInstallerAsync(Info(InstallerUrl + ".sha256")))
        {
            path = installer.Path;
            Assert.StartsWith(paths.TempUpdatesDir, path, StringComparison.OrdinalIgnoreCase);
            Assert.Equal(payload, File.ReadAllBytes(path)); // leitura continua liberada (o instalador abre o arquivo)
            Assert.Throws<IOException>(() => File.OpenWrite(path).Dispose());
            Assert.Throws<IOException>(() => File.Delete(path));
        }
        File.Delete(path); // liberado depois do Dispose
    }

    // ===== C5: pasta de jogos =====

    [Theory]
    [InlineData(@"C:\")]
    [InlineData(@"\\servidor\jogos")]
    [InlineData("")]
    public void ForbiddenGameFolder_BlocksRootsAndNetworkPaths(string path)
        => Assert.True(FileTransferService.IsForbiddenGameFolder(path));

    [Fact]
    public void ForbiddenGameFolder_BlocksWindowsAndProgramData()
    {
        Assert.True(FileTransferService.IsForbiddenGameFolder(Environment.GetFolderPath(Environment.SpecialFolder.System)));
        Assert.True(FileTransferService.IsForbiddenGameFolder(HostPaths.GetDefaultProgramDataDir()));
        Assert.True(FileTransferService.IsForbiddenGameFolder(Environment.GetFolderPath(Environment.SpecialFolder.Startup)));
    }

    [Fact]
    public void ForbiddenGameFolder_AllowsNormalLibraries()
    {
        Assert.False(FileTransferService.IsForbiddenGameFolder(_dir));
        Assert.False(FileTransferService.IsForbiddenGameFolder(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Steam", "steamapps", "common")));
    }

    // ===== C4: revogação =====

    private HostPairingService NewPairing() => new(
        Path.Combine(_dir, "host-identity.json"),
        () => (HostConfigService.DefaultSupabaseUrl, HostConfigService.DefaultSupabaseAnonKey),
        () => new HostSnapshot("192.168.50.10", "", 3060, "AA:BB:CC:DD:EE:01", "192.168.50.255", "1.0.0"));

    [Fact]
    public void Pairing_RaisesDevicesChangedOnRevokeRevokeAllAndUnlink()
    {
        using var mgr = NewPairing();
        int raised = 0;
        mgr.DevicesChanged += () => raised++;

        var dev = mgr.IssueLocalDeviceToken("Celular");
        Assert.Equal((false, 0), mgr.RevokeDevice("inexistente"));
        Assert.Equal(0, raised);

        Assert.Equal((true, 1), mgr.RevokeDevice(dev.Id));
        Assert.Equal(1, raised);
        Assert.Equal(DeviceTokenState.Invalid, mgr.GetDeviceTokenState(dev.Token));

        mgr.IssueLocalDeviceToken("Outro");
        mgr.RevokeAllDevices();
        Assert.Equal(2, raised);

        mgr.UnlinkHost();
        Assert.Equal(3, raised);
    }

    [Fact]
    public void Pairing_ReportsRoleOfValidDevice()
    {
        using var mgr = NewPairing();
        var token = HostPairingService.GenerateDeviceToken();
        mgr.CompleteClaim("host-1", "user-owner", "Dono", "", HostPairingService.HashToken(token));
        var guestToken = HostPairingService.GenerateDeviceToken();
        Assert.Equal(ClaimOutcome.AwaitingApproval,
            mgr.CompleteClaim("host-1", "user-other", "Visita", "Ana", HostPairingService.HashToken(guestToken)));
        mgr.ResolvePendingApproval("guest");

        Assert.Equal(DeviceTokenState.Valid, mgr.GetDeviceTokenState(token, out var ownerRole));
        Assert.Equal(PairedDeviceRoles.Owner, ownerRole);
        Assert.Equal(DeviceTokenState.Valid, mgr.GetDeviceTokenState(guestToken, out var guestRole));
        Assert.Equal(PairedDeviceRoles.Guest, guestRole);
    }

    // ===== C6: pipe =====

    [Fact]
    public void AgentPipe_AclHasNoRuleForTheInteractiveUser()
    {
        var sids = SessionAgentPipeServer.BuildPipeSecurity()
            .GetAccessRules(true, false, typeof(SecurityIdentifier))
            .Cast<PipeAccessRule>()
            .Select(r => ((SecurityIdentifier)r.IdentityReference).Value)
            .ToHashSet();
        Assert.Equal(new HashSet<string> { "S-1-5-18", "S-1-5-32-544" }, sids);
        Assert.DoesNotContain(WindowsIdentity.GetCurrent().User!.Value, sids);
    }

    [Fact]
    public async Task AgentPipe_ServiceRefusesServerThatIsNotTheInstalledAgent()
    {
        var name = "gl_test_pipe_" + Guid.NewGuid().ToString("N");
        using var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
        var accept = server.WaitForConnectionAsync();
        using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous, TokenImpersonationLevel.Identification);
        await client.ConnectAsync(2000);
        await accept;

        // O servidor aqui é o testhost, não o GameLauncher.exe instalado
        Assert.False(PipePeerVerifier.IsTrustedAgentServer(client, out var reason));
        Assert.Contains("esperado", reason);

        // E o agente recusa cliente fora da Session 0 (o próprio teste, na sessão do usuário)
        Assert.False(PipePeerVerifier.IsTrustedServiceClient(server, out var clientReason));
        Assert.Contains("Session 0", clientReason);
    }

    [Fact]
    public void PipePeer_SamePathIsCaseAndFormatInsensitive()
    {
        Assert.True(PipePeerVerifier.IsSamePath(@"C:\Program Files\GameLauncher\GameLauncher.exe", @"c:\program files\gamelauncher\.\GameLauncher.exe"));
        Assert.False(PipePeerVerifier.IsSamePath(@"C:\Temp\GameLauncher.exe", @"C:\Program Files\GameLauncher\GameLauncher.exe"));
        Assert.False(PipePeerVerifier.IsSamePath(null, @"C:\x.exe"));
    }

    // ===== C7: chave local =====

    [Fact]
    public void LocalAdminKey_IsCreatedOnceAndReused()
    {
        var key = LocalAdminKey.LoadOrCreate(_dir);
        Assert.True(LocalAdminKey.IsWellFormed(key));
        Assert.Equal(key, LocalAdminKey.LoadOrCreate(_dir));
        Assert.Equal(key, LocalAdminKey.TryRead(_dir));
    }

    [Fact]
    public void LocalAdminKey_MatchesOnlyTheExactWellFormedKey()
    {
        var key = LocalAdminKey.LoadOrCreate(_dir);
        Assert.True(LocalAdminKey.Matches(key, key));
        Assert.False(LocalAdminKey.Matches(key.ToUpperInvariant() + "x", key));
        Assert.False(LocalAdminKey.Matches("", key));
        Assert.False(LocalAdminKey.Matches(null, key));
        Assert.False(LocalAdminKey.Matches("", "")); // chave vazia nunca autoriza
        Assert.False(LocalAdminKey.Matches("abc", "abc"));
    }

    [Fact]
    public void LocalAdminKey_RecreatesCorruptedFile()
    {
        var path = LocalAdminKey.GetPath(_dir);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, "corrompido");
        Assert.Null(LocalAdminKey.TryRead(_dir));
        Assert.True(LocalAdminKey.IsWellFormed(LocalAdminKey.LoadOrCreate(_dir)));
    }
}

/// <summary>Rotas de pareamento, pasta de jogos e WebSocket no serviço real (TestServer).</summary>
[Collection("HostServiceEnvironment")]
public sealed class SecurityHardeningApiTests : IDisposable
{
    private const string TestToken = "gl_sec_hardening_test_token_123456";
    private readonly string _tempDataDir;
    private readonly GameLauncherTestFactory _factory;

    public SecurityHardeningApiTests()
    {
        _tempDataDir = Path.Combine(Path.GetTempPath(), $"gl_hard_{Guid.NewGuid():N}");
        Directory.CreateDirectory(_tempDataDir);
        Environment.SetEnvironmentVariable("GAMELAUNCHER_TESTING", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DATA_DIR", _tempDataDir);
        Environment.SetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DISABLE_DISCOVERY", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DISABLE_HEARTBEAT", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DISABLE_STATIC_SERVER", "1");
        Environment.SetEnvironmentVariable("AUTH_TOKEN", TestToken);
        Environment.SetEnvironmentVariable("API_TOKEN", TestToken);
        _factory = new GameLauncherTestFactory();
        _ = _factory.Server;
    }

    public void Dispose()
    {
        _factory.Dispose();
        try { Directory.Delete(_tempDataDir, true); } catch { }
    }

    private HttpClient Authed()
    {
        var c = _factory.CreateClient();
        c.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", TestToken);
        return c;
    }

    [Fact]
    public async Task PairingRoutes_RequireLocalAdminKeyEvenFromLoopback()
    {
        using var client = _factory.CreateClient();

        var noKey = await client.GetAsync("/host/pairing/status");
        Assert.Equal(HttpStatusCode.Forbidden, noKey.StatusCode);
        Assert.Contains("LOCAL_ADMIN_REQUIRED", await noKey.Content.ReadAsStringAsync());

        var revokeAll = await client.PostAsync("/host/pairing/devices/revoke-all", new StringContent("{}", Encoding.UTF8, "application/json"));
        Assert.Equal(HttpStatusCode.Forbidden, revokeAll.StatusCode);

        using var wrong = new HttpRequestMessage(HttpMethod.Get, "/host/pairing/status");
        wrong.Headers.Add(LocalAdminKey.HeaderName, new string('0', 64));
        Assert.Equal(HttpStatusCode.Forbidden, (await client.SendAsync(wrong)).StatusCode);

        using var ok = new HttpRequestMessage(HttpMethod.Get, "/host/pairing/status");
        ok.Headers.Add(LocalAdminKey.HeaderName, LocalAdminKey.TryRead(_tempDataDir)!);
        Assert.Equal(HttpStatusCode.OK, (await client.SendAsync(ok)).StatusCode);
    }

    [Fact]
    public async Task Settings_RejectsSystemFolderAsGameFolder()
    {
        using var client = Authed();
        var res = await client.PutAsJsonAsync("/settings", new { gameFolder = Environment.GetFolderPath(Environment.SpecialFolder.System) });
        Assert.Equal(HttpStatusCode.BadRequest, res.StatusCode);
        Assert.Contains("GAME_FOLDER_NOT_ALLOWED", await res.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task RevokingDevice_ClosesItsOpenWebSocket()
    {
        var pairing = (HostPairingService)_factory.Services.GetService(typeof(HostPairingService))!;
        var device = pairing.IssueLocalDeviceToken("Celular de teste");

        var wsClient = _factory.Server.CreateWebSocketClient();
        using var ws = await wsClient.ConnectAsync(new Uri("ws://localhost/ws"), CancellationToken.None);
        await ws.SendAsync(Encoding.UTF8.GetBytes($"{{\"type\":\"AUTH\",\"token\":\"{device.Token}\"}}"), WebSocketMessageType.Text, true, CancellationToken.None);

        var buf = new byte[16384];
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var first = await ws.ReceiveAsync(buf, cts.Token);
        Assert.Contains("AUTH_OK", Encoding.UTF8.GetString(buf, 0, first.Count));

        Assert.True(pairing.RevokeDevice(device.Id).Success);

        bool sawRevoked = false;
        while (!cts.IsCancellationRequested)
        {
            var rx = await ws.ReceiveAsync(buf, cts.Token);
            if (rx.MessageType == WebSocketMessageType.Close) break;
            if (Encoding.UTF8.GetString(buf, 0, rx.Count).Contains("AUTH_REVOKED")) sawRevoked = true;
        }

        Assert.True(sawRevoked);
        Assert.Equal((WebSocketCloseStatus)4001, ws.CloseStatus);
        Assert.Equal("revoked", ws.CloseStatusDescription);
    }
}

/// <summary>Papel de convidado, limite de corpo por rota e IP de origem (correções médias/baixas).</summary>
[Collection("HostServiceEnvironment")]
public sealed class GuestRoleAndLimitsApiTests : IDisposable
{
    private const string TestToken = "gl_sec_guest_role_test_token_1234567";
    private readonly string _tempDataDir;
    private readonly GameLauncherTestFactory _factory;

    public GuestRoleAndLimitsApiTests()
    {
        _tempDataDir = Path.Combine(Path.GetTempPath(), $"gl_guest_{Guid.NewGuid():N}");
        Directory.CreateDirectory(_tempDataDir);
        Environment.SetEnvironmentVariable("GAMELAUNCHER_TESTING", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DATA_DIR", _tempDataDir);
        Environment.SetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DISABLE_DISCOVERY", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DISABLE_HEARTBEAT", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DISABLE_STATIC_SERVER", "1");
        Environment.SetEnvironmentVariable("AUTH_TOKEN", TestToken);
        Environment.SetEnvironmentVariable("API_TOKEN", TestToken);
        _factory = new GameLauncherTestFactory();
        _ = _factory.Server;
    }

    public void Dispose()
    {
        _factory.Dispose();
        try { Directory.Delete(_tempDataDir, true); } catch { }
    }

    private HttpClient ClientWith(string token)
    {
        var c = _factory.CreateClient();
        c.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
        return c;
    }

    private (string Owner, string Guest) PairOwnerAndGuest()
    {
        var pairing = (HostPairingService)_factory.Services.GetService(typeof(HostPairingService))!;
        var owner = HostPairingService.GenerateDeviceToken();
        pairing.CompleteClaim("host-1", "user-owner", "Dono", "", HostPairingService.HashToken(owner));
        var guest = HostPairingService.GenerateDeviceToken();
        pairing.CompleteClaim("host-1", "user-guest", "Visita", "Ana", HostPairingService.HashToken(guest));
        pairing.ResolvePendingApproval("guest");
        return (owner, guest);
    }

    [Fact]
    public async Task Guest_CanUseLibraryButNotOwnerOnlyRoutes()
    {
        var (owner, guest) = PairOwnerAndGuest();
        using var guestClient = ClientWith(guest);

        Assert.Equal(HttpStatusCode.OK, (await guestClient.GetAsync("/games")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await guestClient.GetAsync("/settings")).StatusCode);

        var settings = await guestClient.PutAsJsonAsync("/settings", new { automation = new { } });
        Assert.Equal(HttpStatusCode.Forbidden, settings.StatusCode);
        Assert.Contains("OWNER_ONLY", await settings.Content.ReadAsStringAsync());

        Assert.Equal(HttpStatusCode.Forbidden, (await guestClient.PostAsJsonAsync("/system/power", new { action = "shutdown", delaySeconds = 600 })).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await guestClient.PostAsJsonAsync("/times/import", new { data = new { }, mode = "merge" })).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await guestClient.PutAsJsonAsync("/games/1", new { customName = "x" })).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await guestClient.PostAsync("/system/files/upload", new ByteArrayContent(new byte[] { 1 }))).StatusCode);

        // O dono continua com acesso (a rota responde algo diferente de 403)
        using var ownerClient = ClientWith(owner);
        var ownerPower = await ownerClient.PostAsJsonAsync("/system/power", new { action = "cancel" });
        Assert.NotEqual(HttpStatusCode.Forbidden, ownerPower.StatusCode);
    }

    [Fact]
    public async Task JsonRoutes_RejectBodiesAboveDefaultLimit()
    {
        using var client = ClientWith(TestToken);
        var big = new string('a', (int)GameLauncher.Service.SecurityMiddleware.DefaultMaxBodyBytes + 1024);
        var res = await client.PutAsync("/settings", new StringContent("{\"x\":\"" + big + "\"}", Encoding.UTF8, "application/json"));
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, res.StatusCode);

        var small = await client.PutAsJsonAsync("/settings", new { automation = new { } });
        Assert.Equal(HttpStatusCode.OK, small.StatusCode);
    }
}

/// <summary>Sem o atalho de teste: requisição de fora da rede local é barrada, mesmo com GAMELAUNCHER_TESTING.</summary>
[Collection("HostServiceEnvironment")]
public sealed class RemoteOriginApiTests : IDisposable
{
    private readonly string _tempDataDir = Path.Combine(Path.GetTempPath(), $"gl_remote_{Guid.NewGuid():N}");
    private readonly GameLauncherTestFactory _factory;

    public RemoteOriginApiTests()
    {
        Directory.CreateDirectory(_tempDataDir);
        Environment.SetEnvironmentVariable("GAMELAUNCHER_TESTING", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DATA_DIR", _tempDataDir);
        Environment.SetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DISABLE_DISCOVERY", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DISABLE_HEARTBEAT", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DISABLE_STATIC_SERVER", "1");
        _factory = new GameLauncherTestFactory(IPAddress.Parse("203.0.113.7"));
        _ = _factory.Server;
    }

    public void Dispose()
    {
        _factory.Dispose();
        try { Directory.Delete(_tempDataDir, true); } catch { }
    }

    [Fact]
    public async Task PublicInternetIp_IsBlockedByPerimeter()
    {
        using var client = _factory.CreateClient();
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/discover")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/host/pairing/status")).StatusCode);
    }
}
