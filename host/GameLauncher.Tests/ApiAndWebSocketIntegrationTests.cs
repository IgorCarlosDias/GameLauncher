using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Xunit;

namespace GameLauncher.Tests;

// Mesma coleção dos outros testes que sobem o serviço: variáveis de ambiente do processo são globais
[Collection("HostServiceEnvironment")]
public sealed class ApiAndWebSocketIntegrationTests : IDisposable
{
    private const string TestToken = "gl_sec_integration_test_token_123456";
    private readonly string _tempDataDir;
    private readonly GameLauncherTestFactory _factory;

    public ApiAndWebSocketIntegrationTests()
    {
        _tempDataDir = Path.Combine(Path.GetTempPath(), $"gl_int_{Guid.NewGuid():N}");
        Directory.CreateDirectory(_tempDataDir);

        Environment.SetEnvironmentVariable("GAMELAUNCHER_TESTING", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DATA_DIR", _tempDataDir);
        Environment.SetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DISABLE_DISCOVERY", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DISABLE_HEARTBEAT", "1");
        Environment.SetEnvironmentVariable("GAMELAUNCHER_DISABLE_STATIC_SERVER", "1");
        Environment.SetEnvironmentVariable("AUTH_TOKEN", TestToken);
        Environment.SetEnvironmentVariable("API_TOKEN", TestToken);
        var uploadDir = Path.Combine(_tempDataDir, "uploads");
        Directory.CreateDirectory(uploadDir);
        Environment.SetEnvironmentVariable("UPLOAD_FOLDER", uploadDir);

        _factory = new GameLauncherTestFactory();
    }

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("UPLOAD_FOLDER", null);
        _factory.Dispose();
        try { Directory.Delete(_tempDataDir, true); } catch { }
    }

    private HttpClient CreateAuthedClient()
    {
        var c = _factory.CreateClient();
        c.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", TestToken);
        return c;
    }

    private async Task<long> InsertGameAsync(string name, string extension, long playTime)
    {
        _ = _factory.Server; // garante o host inicializado (schema criado)
        var db = (GameLauncher.Core.Services.DatabaseService)_factory.Services.GetService(typeof(GameLauncher.Core.Services.DatabaseService))!;
        return await db.ExecuteInsertAsync(
            "INSERT INTO games (name, path, extension, play_time) VALUES ($n, $p, $e, $pt)",
            ("$n", name), ("$p", Path.Combine(_tempDataDir, name + extension)), ("$e", extension), ("$pt", playTime));
    }

    [Fact]
    public async Task UpdateGame_PersistsEditedPlayTimeForLocalGames()
    {
        var id = await InsertGameAsync("LocalGame", ".lnk", 600);
        using var client = CreateAuthedClient();

        var r1 = await client.PutAsJsonAsync($"/games/{id}", new { customName = "LocalGame", playTime = 12 * 3600 + 30 * 60 });
        Assert.Equal(HttpStatusCode.OK, r1.StatusCode);

        var r2 = await client.PutAsJsonAsync($"/games/{id}", new { customName = "LocalGame" });
        Assert.Equal(HttpStatusCode.OK, r2.StatusCode);
        var json = await r2.Content.ReadAsStringAsync();
        Assert.Contains("\"playTime\":45000", json);

        var r3 = await client.PutAsJsonAsync($"/games/{id}", new { playTime = "03:05h" });
        Assert.Contains("\"playTime\":11100", await r3.Content.ReadAsStringAsync());

        var bad = await client.PutAsJsonAsync($"/games/{id}", new { playTime = "abc" });
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);

        // Edição manual vira base do merge com a nuvem e fica pendente de envio
        var db = (GameLauncher.Core.Services.DatabaseService)_factory.Services.GetService(typeof(GameLauncher.Core.Services.DatabaseService))!;
        var stored = await db.GetGameByIdAsync(id);
        Assert.NotNull(stored!.PlaytimeManualAt);
        Assert.Equal(1, stored.PlaytimeDirty);
        Assert.Contains("\"playtimeSyncPending\":true", await r3.Content.ReadAsStringAsync());

        // Sem pareamento: sincronização pelo app não falha nem trava
        var sync = await client.PostAsync("/games/playtime/sync", null);
        Assert.Equal(HttpStatusCode.OK, sync.StatusCode);
        Assert.Contains("\"synced\":false", await sync.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task UpdateGame_RejectsPlayTimeEditForSteamGames()
    {
        var id = await InsertGameAsync("SteamGame", ".url", 7200);
        using var client = CreateAuthedClient();

        var blocked = await client.PutAsJsonAsync($"/games/{id}", new { playTime = 99999 });
        Assert.Equal(HttpStatusCode.BadRequest, blocked.StatusCode);

        // Enviar o mesmo valor (ou omitir) continua permitido para editar outros campos
        var ok = await client.PutAsJsonAsync($"/games/{id}", new { customName = "Renomeado", playTime = 7200 });
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
        Assert.Contains("\"playTime\":7200", await ok.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task DeviceName_RequiresAuthAndIgnoresNonDeviceTokens()
    {
        var anon = _factory.CreateClient();
        var unauth = await anon.PostAsJsonAsync("/device/name", new { deviceName = "Pixel 8" });
        Assert.Equal(HttpStatusCode.Unauthorized, unauth.StatusCode);

        using var client = CreateAuthedClient(); // token de API, não de aparelho pareado
        var ok = await client.PostAsJsonAsync("/device/name", new { deviceName = "Pixel 8" });
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
        Assert.Contains("\"found\":false", await ok.Content.ReadAsStringAsync());

        var bad = await client.PostAsJsonAsync("/device/name", new { deviceName = " \u0000 " });
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);
    }

    [Fact]
    public async Task Discover_IsPublicAndNeverExposesSecrets()
    {
        var client = _factory.CreateClient();
        var resp = await client.GetAsync("/discover");
        Assert.Equal(HttpStatusCode.OK, resp.StatusCode);

        var body = await resp.Content.ReadAsStringAsync();
        Assert.Contains("\"service\":\"gamelauncher\"", body);
        Assert.Contains("\"requiresAuth\":true", body);
        Assert.DoesNotContain("localToken", body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("hostSecret", body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(TestToken, body, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AuthMiddleware_EnforcesBearerAndRejectsQueryToken()
    {
        var client = _factory.CreateClient();

        // Sem token -> 401
        var r1 = await client.GetAsync("/games");
        Assert.Equal(HttpStatusCode.Unauthorized, r1.StatusCode);

        // ?token= na query string -> 401 (NUNCA aceito!)
        var r2 = await client.GetAsync($"/games?token={TestToken}");
        Assert.Equal(HttpStatusCode.Unauthorized, r2.StatusCode);

        // Bearer válido -> 200
        using var authed = CreateAuthedClient();
        var r3 = await authed.GetAsync("/games");
        Assert.Equal(HttpStatusCode.OK, r3.StatusCode);
    }

    [Fact]
    public async Task Settings_MasksSecretsAndAllowsValidUpdatesOnLoopback()
    {
        using var client = CreateAuthedClient();
        var resp = await client.GetAsync("/settings");
        Assert.Equal(HttpStatusCode.OK, resp.StatusCode);

        var json = await resp.Content.ReadAsStringAsync();
        Assert.Contains("\"hasApiToken\":true", json);
        Assert.DoesNotContain(TestToken, json);
    }

    [Fact]
    public async Task Settings_PersistsTouchpadSensitivityAndClampsRange()
    {
        using var client = CreateAuthedClient();

        // A resposta do PUT traz o snapshot salvo (o ambiente de teste é efêmero, sem gravação em disco)
        var put = await client.PutAsJsonAsync("/settings", new { automation = new { touchpadSensitivity = 4.3, shutdownTimerSec = 45 } });
        Assert.Equal(HttpStatusCode.OK, put.StatusCode);
        var json = await put.Content.ReadAsStringAsync();
        Assert.Contains("\"touchpadSensitivity\":4.3", json);
        Assert.Contains("\"shutdownTimerSec\":45", json);

        // Fora da faixa 0–5 é limitado no host
        var high = await client.PutAsJsonAsync("/settings", new { automation = new { touchpadSensitivity = 9 } });
        Assert.Equal(HttpStatusCode.OK, high.StatusCode);
        Assert.Contains("\"touchpadSensitivity\":5", await high.Content.ReadAsStringAsync());

        var zero = await client.PutAsJsonAsync("/settings", new { automation = new { touchpadSensitivity = 0 } });
        Assert.Equal(HttpStatusCode.OK, zero.StatusCode);
        Assert.Contains("\"touchpadSensitivity\":0", await zero.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task Upload_BlocksExecutableAndAllowsSafeTextFile()
    {
        using var client = CreateAuthedClient();

        using var badReq = new HttpRequestMessage(HttpMethod.Post, "/system/files/upload");
        badReq.Headers.Add("x-file-name", "dropper.exe");
        badReq.Content = new ByteArrayContent(Encoding.UTF8.GetBytes("MZ"));
        var badResp = await client.SendAsync(badReq);
        Assert.Equal(HttpStatusCode.BadRequest, badResp.StatusCode);
        var badBody = await badResp.Content.ReadAsStringAsync();
        Assert.Contains("BLOCKED_FILE_EXTENSION", badBody);

        using var okReq = new HttpRequestMessage(HttpMethod.Post, "/system/files/upload");
        okReq.Headers.Add("x-file-name", "hello.txt");
        okReq.Content = new ByteArrayContent(Encoding.UTF8.GetBytes("GameLauncher C# Host"));
        var okResp = await client.SendAsync(okReq);
        Assert.Equal(HttpStatusCode.OK, okResp.StatusCode);
        var okBody = await okResp.Content.ReadAsStringAsync();
        Assert.Contains("\"fileName\":\"hello.txt\"", okBody);
    }

    [Fact]
    public async Task Settings_RejectGameFolderOverlappingUploadFolder()
    {
        using var client = CreateAuthedClient();
        var uploadDir = Path.Combine(_tempDataDir, "uploads");

        var same = await client.PutAsJsonAsync("/settings", new { gameFolder = uploadDir });
        Assert.Equal(HttpStatusCode.BadRequest, same.StatusCode);
        Assert.Contains("FOLDER_OVERLAP", await same.Content.ReadAsStringAsync());

        var parent = await client.PutAsJsonAsync("/settings", new { gameFolder = _tempDataDir });
        Assert.Equal(HttpStatusCode.BadRequest, parent.StatusCode);

        var gamesDir = Path.Combine(_tempDataDir, "jogos");
        Directory.CreateDirectory(gamesDir);
        var ok = await client.PutAsJsonAsync("/settings", new { gameFolder = gamesDir });
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
    }

    [Fact]
    public async Task PowerTimerAndWolValidation_WorkAsExpected()
    {
        using var client = CreateAuthedClient();

        // WoL broadcast público deve falhar
        var badWol = await client.PostAsJsonAsync("/system/wake", new { mac = "AA:BB:CC:DD:EE:FF", broadcastIp = "8.8.8.8" });
        Assert.Equal(HttpStatusCode.BadRequest, badWol.StatusCode);

        // Agendar e cancelar Sleep Timer
        var sched = await client.PostAsJsonAsync("/system/power", new { action = "shutdown", delaySeconds = 120 });
        Assert.Equal(HttpStatusCode.OK, sched.StatusCode);
        var schedBody = await sched.Content.ReadAsStringAsync();
        Assert.Contains("\"scheduled\":true", schedBody);

        var cancel = await client.PostAsJsonAsync("/system/power", new { action = "cancel" });
        Assert.Equal(HttpStatusCode.OK, cancel.StatusCode);
        var cancelBody = await cancel.Content.ReadAsStringAsync();
        Assert.Contains("\"cancelled\":true", cancelBody);
    }

    [Fact]
    public async Task WebSocket_RequiresAuthMessage_RejectsInvalidAndAcceptsValidToken()
    {
        var wsClient = _factory.Server.CreateWebSocketClient();

        // 1. Token inválido via mensagem AUTH -> AUTH_ERROR + fechamento 4001
        using (var wsBad = await wsClient.ConnectAsync(new Uri("ws://localhost/ws"), CancellationToken.None))
        {
            var badMsg = Encoding.UTF8.GetBytes("{\"type\":\"AUTH\",\"token\":\"wrong_token\"}");
            await wsBad.SendAsync(badMsg, WebSocketMessageType.Text, true, CancellationToken.None);

            var buf = new byte[4096];
            var first = await wsBad.ReceiveAsync(buf, CancellationToken.None);
            var text = Encoding.UTF8.GetString(buf, 0, first.Count);
            Assert.Contains("AUTH_ERROR", text);

            var closeRes = await wsBad.ReceiveAsync(buf, CancellationToken.None);
            Assert.Equal(WebSocketMessageType.Close, closeRes.MessageType);
            Assert.Equal((WebSocketCloseStatus)4001, wsBad.CloseStatus);
        }

        // 2. Token válido via primeira mensagem AUTH -> AUTH_OK + PING -> PONG
        using (var wsGood = await wsClient.ConnectAsync(new Uri("ws://localhost/ws"), CancellationToken.None))
        {
            var authMsg = Encoding.UTF8.GetBytes($"{{\"type\":\"AUTH\",\"token\":\"{TestToken}\"}}");
            await wsGood.SendAsync(authMsg, WebSocketMessageType.Text, true, CancellationToken.None);

            var buf = new byte[8192];
            var r1 = await wsGood.ReceiveAsync(buf, CancellationToken.None);
            var t1 = Encoding.UTF8.GetString(buf, 0, r1.Count);
            Assert.Contains("AUTH_OK", t1);

            // Envia PING e verifica PONG
            var ping = Encoding.UTF8.GetBytes("{\"type\":\"PING\",\"timestamp\":12345}");
            await wsGood.SendAsync(ping, WebSocketMessageType.Text, true, CancellationToken.None);

            bool gotPong = false;
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(4));
            while (!gotPong && !cts.IsCancellationRequested)
            {
                var rx = await wsGood.ReceiveAsync(buf, cts.Token);
                if (rx.MessageType == WebSocketMessageType.Text)
                {
                    var msg = Encoding.UTF8.GetString(buf, 0, rx.Count);
                    if (msg.Contains("\"type\":\"PONG\"")) gotPong = true;
                }
            }
            Assert.True(gotPong);
        }
    }

    private async Task<WebSocket> ConnectAuthenticatedAsync()
    {
        var ws = await _factory.Server.CreateWebSocketClient().ConnectAsync(new Uri("ws://localhost/ws"), CancellationToken.None);
        await ws.SendAsync(Encoding.UTF8.GetBytes($"{{\"type\":\"AUTH\",\"token\":\"{TestToken}\"}}"), WebSocketMessageType.Text, true, CancellationToken.None);
        var buf = new byte[8192];
        var r = await ws.ReceiveAsync(buf, CancellationToken.None);
        Assert.Contains("AUTH_OK", Encoding.UTF8.GetString(buf, 0, r.Count));
        return ws;
    }

    /// <summary>Lê até achar <paramref name="type"/>; devolve false se o servidor fechar antes.</summary>
    private static async Task<bool> WaitForTypeAsync(WebSocket ws, string type, TimeSpan timeout)
    {
        var buf = new byte[16384];
        using var cts = new CancellationTokenSource(timeout);
        try
        {
            while (true)
            {
                var rx = await ws.ReceiveAsync(buf, cts.Token);
                if (rx.MessageType == WebSocketMessageType.Close) return false;
                if (rx.MessageType == WebSocketMessageType.Text && Encoding.UTF8.GetString(buf, 0, rx.Count).Contains($"\"type\":\"{type}\""))
                    return true;
            }
        }
        catch (OperationCanceledException) { return false; }
    }

    [Fact]
    public async Task WebSocket_TrackpadAt144HzKeepsConnectionAndAnswersPing()
    {
        using var ws = await ConnectAuthenticatedAsync();

        // 2 s de trackpad numa tela de 144 Hz (~290 MOUSE_MOVE), acima do antigo limite de 120 msg/s.
        // dx/dy = 0 percorre o caminho inteiro sem mexer no cursor real da máquina de teste.
        var move = Encoding.UTF8.GetBytes("{\"action\":\"MOUSE_MOVE\",\"dx\":0,\"dy\":0}");
        for (int i = 0; i < 290; i++)
            await ws.SendAsync(move, WebSocketMessageType.Text, true, CancellationToken.None);

        await ws.SendAsync(Encoding.UTF8.GetBytes("{\"type\":\"PING\",\"timestamp\":1}"), WebSocketMessageType.Text, true, CancellationToken.None);
        Assert.True(await WaitForTypeAsync(ws, "PONG", TimeSpan.FromSeconds(4)));
        Assert.Equal(WebSocketState.Open, ws.State);
    }

    [Fact]
    public async Task WebSocket_CommandFloodStillClosesWithRateLimit()
    {
        using var ws = await ConnectAuthenticatedAsync();

        var ping = Encoding.UTF8.GetBytes("{\"type\":\"PING\",\"timestamp\":1}");
        for (int i = 0; i < GameLauncher.Service.WsConnectionManager.MaxMessagesPerSec + 10; i++)
            await ws.SendAsync(ping, WebSocketMessageType.Text, true, CancellationToken.None);

        var buf = new byte[16384];
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(4));
        WebSocketReceiveResult rx;
        do { rx = await ws.ReceiveAsync(buf, cts.Token); } while (rx.MessageType != WebSocketMessageType.Close);
        Assert.Equal(WebSocketCloseStatus.PolicyViolation, ws.CloseStatus);
    }

    [Fact]
    public async Task WebSocket_RejectsQueryStringToken()
    {
        var wsClient = _factory.Server.CreateWebSocketClient();
        await Assert.ThrowsAnyAsync<Exception>(async () =>
            await wsClient.ConnectAsync(new Uri($"ws://localhost/ws?token={TestToken}"), CancellationToken.None));
    }

    [Fact]
    public async Task AuthRateLimit_Returns429AfterRepeatedFailures()
    {
        var client = _factory.CreateClient();
        for (int i = 0; i < 10; i++)
        {
            var r = await client.GetAsync("/games");
            Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode);
        }

        var blocked = await client.GetAsync("/games");
        Assert.Equal(HttpStatusCode.TooManyRequests, blocked.StatusCode);
        Assert.True(blocked.Headers.Contains("Retry-After"));
    }

    [Fact]
    public async Task RemoteControls_EndpointsAcceptKeyboardMediaAndSoftClose()
    {
        var client = CreateAuthedClient();

        var keyResp = await client.PostAsJsonAsync("/system/key", new { key = "backspace", action = "down" });
        Assert.Equal(HttpStatusCode.OK, keyResp.StatusCode);

        var badKeyResp = await client.PostAsJsonAsync("/system/key", new { key = "invalid_key_xyz" });
        Assert.Equal(HttpStatusCode.BadRequest, badKeyResp.StatusCode);

        var kbResp = await client.PostAsJsonAsync("/system/keyboard", new { text = "", submitEnter = true });
        Assert.Equal(HttpStatusCode.OK, kbResp.StatusCode);

        var mediaResp = await client.PostAsJsonAsync("/system/media", new { action = "play_pause" });
        Assert.Equal(HttpStatusCode.OK, mediaResp.StatusCode);
    }
}
