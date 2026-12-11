using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using GameLauncher.Core.Models;
using GameLauncher.Core.Security;
using GameLauncher.Core.Services;

namespace GameLauncher.Service;

/// <summary>
/// Gerenciador nativo ASP.NET Core WebSocket (/ws) com paridade total de eventos e segurança:
/// rejeita ?token=, exige header Bearer/x-api-token ou primeira mensagem { type: "AUTH", token } em 3s (close 4001),
/// frame máximo 32 KB e rate limit de 120 comandos/seg. Movimento do trackpad tem teto próprio (mais alto) e é
/// coalescido: o loop de recepção nunca espera o mouse andar, então PING/PONG não atrasam com o trackpad em uso.
/// </summary>
public sealed class WsConnectionManager
{
    public const int AuthTimeoutMs = 3000;
    public const int MaxFrameBytes = 32 * 1024;
    public const int MaxMessagesPerSec = 120;
    /// <summary>Teto de mensagens de qualquer tipo (inclui MOUSE_MOVE, enviado a cada quadro em telas de 120/144 Hz).</summary>
    public const int MaxInputMessagesPerSec = 1000;

    private sealed class WsClient
    {
        public string Id { get; init; } = "ws_" + Guid.NewGuid().ToString("N")[..16];
        public required WebSocket Socket { get; init; }
        public string Ip { get; init; } = string.Empty;
        public volatile bool Authenticated;
        /// <summary>Token que autenticou esta conexão; reconferido a cada mensagem e a cada revogação.</summary>
        public string? Token;
        public long MsgWindowStartMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        public int MsgCount;
        public int InputCount;
        public readonly SemaphoreSlim SendLock = new(1, 1);

        // Movimentos do trackpad esperando para serem aplicados no PC (fila curta, em ordem)
        public readonly Queue<(int Dx, int Dy)> PendingMoves = new();
        public bool MovePumpRunning; // protegido por lock(PendingMoves)
        public Task MovePump = Task.CompletedTask;
    }

    private readonly ConcurrentDictionary<string, WsClient> _clients = new();
    private readonly HostConfigService _config;
    private readonly HostPairingService _pairing;
    private readonly AuthFailureTracker _authTracker;
    private readonly SystemCommandDispatcher _sys;
    private readonly GameLibraryService _library;
    private readonly PowerTimerService _power;
    private readonly ILogger<WsConnectionManager> _logger;

    private int _volume = 50;
    private bool _muted;
    private List<AudioDeviceInfo> _devices = new();
    private int _volumeStep = 3;

    public WsConnectionManager(
        HostConfigService config,
        HostPairingService pairing,
        AuthFailureTracker authTracker,
        SystemCommandDispatcher sys,
        GameLibraryService library,
        PowerTimerService power,
        ILogger<WsConnectionManager> logger)
    {
        _config = config;
        _pairing = pairing;
        _authTracker = authTracker;
        _sys = sys;
        _library = library;
        _power = power;
        _logger = logger;

        _sys.VolumeChanged += (vol, muted, src, devChanged) =>
        {
            _volume = vol;
            _muted = muted;
            _ = BroadcastAsync(new
            {
                type = "VOLUME_UPDATE",
                value = vol,
                is_muted = muted,
                volume = vol,
                muted,
                devices = _devices,
                source = src,
                deviceChanged = devChanged
            });
        };

        _library.ActiveGamesChanged += activeList =>
        {
            _ = BroadcastAsync(new
            {
                type = "ACTIVE_GAMES_UPDATE",
                activeGames = activeList,
                activeGame = activeList.FirstOrDefault()
            });
        };

        // Revogou/desvinculou no PC: derruba na hora as conexões cujo token deixou de valer
        _pairing.DevicesChanged += () => _ = DropRevokedClientsAsync();

        _power.ScheduleChanged += sched =>
        {
            _ = BroadcastAsync(new
            {
                type = "POWER_UPDATE",
                schedule = sched
            });
        };
    }

    public int ConnectedCount => _clients.Count;

    /// <summary>Disparado quando um celular abre o WebSocket: permite aos loops de fundo dormirem sem polling enquanto não há ninguém conectado.</summary>
    public event Action? ClientConnected;
    public int CurrentVolume => _volume;
    public bool CurrentMuted => _muted;
    public List<AudioDeviceInfo> CurrentDevices => _devices;

    public void UpdateCachedAudio(int vol, bool muted, List<AudioDeviceInfo>? devices = null)
    {
        _volume = Math.Clamp(vol, 0, 100);
        _muted = muted;
        if (devices is not null) _devices = devices;
    }

    public async Task HandleUpgradeAsync(HttpContext ctx)
    {
        if (!ctx.WebSockets.IsWebSocketRequest)
        {
            ctx.Response.StatusCode = StatusCodes.Status400BadRequest;
            return;
        }

        var clientIp = ctx.Connection.RemoteIpAddress?.ToString()
                       ?? string.Empty;
        if (!SecurityGuard.IsAllowedClientIp(clientIp, _config.ServerIp, new SecurityOptions(AllowedTailscaleIps: _config.AllowedTailscaleIps)))
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }

        var origin = ctx.Request.Headers.Origin.ToString();
        var ua = ctx.Request.Headers.UserAgent.ToString();
        bool looksLikeBrowser = ua.Contains("Mozilla/", StringComparison.OrdinalIgnoreCase);

        var secOpts = new SecurityOptions(
            FrontendPort: _config.FrontendPort.ToString(),
            ApiPort: _config.Port.ToString(),
            MagicDnsHost: _config.TailscaleMagicDnsHost,
            ExtraOrigins: _config.ExtraAllowedOrigins);

        if (!string.IsNullOrWhiteSpace(origin))
        {
            if (!SecurityGuard.IsAllowedOrigin(origin, _config.ServerIp, secOpts))
            {
                _logger.LogWarning("[WS Segurança] Origem bloqueada no /ws: {Origin}", origin);
                ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }
        }
        else if (looksLikeBrowser)
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }

        // Nunca aceitar ?token= na query string
        if (ctx.Request.Query.ContainsKey("token"))
        {
            _logger.LogWarning("[WS Segurança] Query ?token= rejeitada no /ws (IP: {Ip})", SecurityGuard.MaskIpForLog(clientIp));
            ctx.Response.StatusCode = StatusCodes.Status400BadRequest;
            return;
        }

        var penalty = _authTracker.GetPenalty(clientIp);
        if (penalty.Blocked)
        {
            ctx.Response.Headers["Retry-After"] = penalty.RetryAfterSec.ToString();
            ctx.Response.StatusCode = StatusCodes.Status429TooManyRequests;
            return;
        }

        var headerToken = SecurityGuard.ExtractRequestToken(
            ctx.Request.Headers.Authorization.ToString(),
            ctx.Request.Headers["x-api-token"].ToString());

        bool preAuthenticated = false;
        if (!string.IsNullOrWhiteSpace(headerToken))
        {
            var headerState = GetTokenState(headerToken);
            if (headerState == DeviceTokenState.PendingApproval)
            {
                ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }
            if (headerState != DeviceTokenState.Valid)
            {
                _authTracker.RecordFailure(clientIp);
                ctx.Response.Headers.WWWAuthenticate = "Bearer realm=\"GameLauncher\"";
                ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return;
            }
            _authTracker.Clear(clientIp);
            preAuthenticated = true;
        }

        using var ws = await ctx.WebSockets.AcceptWebSocketAsync();
        var client = new WsClient
        {
            Socket = ws,
            Ip = clientIp,
            Authenticated = preAuthenticated,
            Token = preAuthenticated ? headerToken : null
        };
        _clients[client.Id] = client;
        try { ClientConnected?.Invoke(); } catch { }

        using var authCts = new CancellationTokenSource();
        if (preAuthenticated)
        {
            await SendInitialSnapshotAsync(client);
        }
        else
        {
            _ = Task.Run(async () =>
            {
                try
                {
                    await Task.Delay(AuthTimeoutMs, authCts.Token);
                    if (!client.Authenticated && ws.State == WebSocketState.Open)
                    {
                        _authTracker.RecordFailure(client.Ip);
                        await SendAsync(client, new { type = "AUTH_ERROR", message = "Tempo limite de autenticação excedido." });
                        await SafeCloseAsync(ws, (WebSocketCloseStatus)4001, "auth_timeout");
                    }
                }
                catch (TaskCanceledException) { }
            });
        }

        try
        {
            await ReceiveLoopAsync(client, authCts, ctx.RequestAborted);
        }
        finally
        {
            authCts.Cancel();
            _clients.TryRemove(client.Id, out _);
            client.SendLock.Dispose();
        }
    }

    private async Task ReceiveLoopAsync(WsClient client, CancellationTokenSource authCts, CancellationToken ct)
    {
        var buffer = new byte[8192];
        using var ms = new MemoryStream();

        while (client.Socket.State == WebSocketState.Open && !ct.IsCancellationRequested)
        {
            WebSocketReceiveResult result;
            try
            {
                result = await client.Socket.ReceiveAsync(buffer, ct);
            }
            catch
            {
                break;
            }

            if (result.MessageType == WebSocketMessageType.Close)
            {
                await SafeCloseAsync(client.Socket, WebSocketCloseStatus.NormalClosure, "closed");
                break;
            }

            if (result.MessageType != WebSocketMessageType.Text)
                continue;

            // Mensagem inteira num único frame (o caso do trackpad): usa o buffer direto, sem cópia
            if (result.EndOfMessage && ms.Length == 0)
            {
                await HandleMessageAsync(client, buffer.AsMemory(0, result.Count), authCts);
                continue;
            }

            ms.Write(buffer, 0, result.Count);
            if (ms.Length > MaxFrameBytes)
            {
                await SafeCloseAsync(client.Socket, WebSocketCloseStatus.MessageTooBig, "frame_too_large");
                break;
            }

            if (!result.EndOfMessage) continue;

            await HandleMessageAsync(client, ms.GetBuffer().AsMemory(0, (int)ms.Length), authCts);
            ms.SetLength(0);
        }
    }

    /// <summary>
    /// Trata uma mensagem. <paramref name="raw"/> aponta para o buffer de recepção e só vale durante esta chamada:
    /// nenhum JsonElement pode ser guardado além dela.
    /// </summary>
    private async Task HandleMessageAsync(WsClient client, ReadOnlyMemory<byte> raw, CancellationTokenSource authCts)
    {
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (now - client.MsgWindowStartMs >= 1000)
        {
            client.MsgWindowStartMs = now;
            client.MsgCount = 0;
            client.InputCount = 0;
        }
        // Teto bruto antes do parse: protege contra flood de qualquer tipo
        if (++client.InputCount > MaxInputMessagesPerSec)
        {
            await SafeCloseAsync(client.Socket, WebSocketCloseStatus.PolicyViolation, "rate_limited");
            return;
        }

        JsonDocument doc;
        try { doc = JsonDocument.Parse(raw); }
        catch { return; }

        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return;

            var action = (GetString(root, "action") ?? GetString(root, "type") ?? string.Empty).Trim().ToUpperInvariant();

            // Movimento do trackpad sai do limite de comandos: o app manda um por quadro (120/144 Hz) e
            // derrubar a conexão por isso era a "queda" ao usar o trackpad sem parar.
            bool isMove = action == "MOUSE_MOVE"
                || (action == "MOUSE" && string.Equals(GetString(root, "mouseAction") ?? GetString(root, "subAction") ?? "move", "move", StringComparison.OrdinalIgnoreCase));
            if (!isMove && ++client.MsgCount > MaxMessagesPerSec)
            {
                await SafeCloseAsync(client.Socket, WebSocketCloseStatus.PolicyViolation, "rate_limited");
                return;
            }

            if (!client.Authenticated)
            {
                if (action != "AUTH")
                {
                    _authTracker.RecordFailure(client.Ip);
                    await SendAsync(client, new { type = "AUTH_ERROR", message = "Autenticação obrigatória via mensagem AUTH." });
                    await SafeCloseAsync(client.Socket, (WebSocketCloseStatus)4001, "unauthenticated");
                    return;
                }

                var token = (GetString(root, "token") ?? string.Empty).Trim();
                var tokenState = GetTokenState(token);
                if (tokenState == DeviceTokenState.PendingApproval)
                {
                    // Aparelho de outra conta esperando aprovação no PC: não conta como falha
                    await SendAsync(client, new { type = "AUTH_PENDING", message = "Aguardando aprovação no PC." });
                    await SafeCloseAsync(client.Socket, (WebSocketCloseStatus)4003, "pending_approval");
                    return;
                }
                if (tokenState != DeviceTokenState.Valid)
                {
                    _authTracker.RecordFailure(client.Ip);
                    await SendAsync(client, new { type = "AUTH_ERROR", message = "Token inválido." });
                    await SafeCloseAsync(client.Socket, (WebSocketCloseStatus)4001, "invalid_token");
                    return;
                }

                client.Token = token;
                client.Authenticated = true;
                _authTracker.Clear(client.Ip);
                authCts.Cancel();
                await SendAsync(client, new { type = "AUTH_OK" });
                await SendInitialSnapshotAsync(client);
                return;
            }

            // Defesa extra: token revogado por qualquer caminho (inclusive edição do arquivo) perde o canal
            if (GetTokenState(client.Token ?? string.Empty) != DeviceTokenState.Valid)
            {
                await CloseRevokedAsync(client);
                return;
            }

            switch (action)
            {
                case "AUTH":
                    await SendAsync(client, new { type = "AUTH_OK" });
                    break;

                case "PING":
                case "HEARTBEAT":
                    await SendAsync(client, new
                    {
                        type = "PONG",
                        status = "online",
                        timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                        clientTimestamp = root.TryGetProperty("timestamp", out var ts) ? ts.GetRawText() : null,
                        hostname = Environment.MachineName,
                        version = _config.AppVersion
                    });
                    break;

                case "GET_STATE":
                case "SYNC":
                    await SendInitialSnapshotAsync(client);
                    break;

                case "SET_VOLUME":
                    if (root.TryGetProperty("value", out var vProp) && vProp.TryGetDouble(out double dv))
                    {
                        var st = await _sys.SetVolumeAsync(Math.Clamp((int)Math.Round(dv), 0, 100));
                        _volume = st.Volume;
                        _muted = st.Muted;
                        await BroadcastVolumeAsync("client", client.Id);
                    }
                    break;

                case "STEP_VOLUME":
                case "VOLUME_STEP":
                {
                    var dir = (GetString(root, "direction") ?? "up").ToLowerInvariant();
                    int step = root.TryGetProperty("step", out var sp) && sp.TryGetInt32(out int s) ? Math.Clamp(s, 1, 20) : _volumeStep;
                    int delta = dir == "down" ? -step : step;
                    var st = await _sys.AdjustVolumeRelativeAsync(delta);
                    _volume = st.Volume;
                    _muted = st.Muted;
                    await BroadcastVolumeAsync("client", client.Id);
                    break;
                }

                case "TOGGLE_MUTE":
                case "MUTE_TOGGLE":
                {
                    var st = await _sys.ToggleMuteAsync();
                    _volume = st.Volume;
                    _muted = st.Muted;
                    // Inclui quem pediu: o app confirma o estado real em vez de ficar só no otimista
                    await BroadcastVolumeAsync("mute");
                    break;
                }

                case "SET_AUDIO_DEVICE":
                {
                    var devId = (GetString(root, "deviceId") ?? string.Empty).Trim();
                    if (!string.IsNullOrEmpty(devId))
                    {
                        var (_, curDevs) = await _sys.GetAudioStatusAsync();
                        if (curDevs.Any(d => d.Id == devId))
                        {
                            await _sys.SetDefaultAudioDeviceAsync(devId);
                            var (v, devs) = await _sys.GetAudioStatusAsync();
                            _volume = v.Volume;
                            _muted = v.Muted;
                            _devices = devs;
                            await BroadcastVolumeAsync("device_switch");
                        }
                    }
                    break;
                }

                case "MOUSE_MOVE":
                    QueueMouseMove(client, GetInt(root, "dx"), GetInt(root, "dy"));
                    break;

                // Botões e rolagem esperam o movimento pendente: o clique cai onde o cursor deveria estar
                case "MOUSE_DOWN":
                    await client.MovePump;
                    await _sys.MouseDownAsync(GetString(root, "button") ?? "left");
                    break;

                case "MOUSE_UP":
                    await client.MovePump;
                    await _sys.MouseUpAsync(GetString(root, "button") ?? "left");
                    break;

                case "MOUSE_CLICK":
                    await client.MovePump;
                    await _sys.MouseClickAsync(GetString(root, "button") ?? "left");
                    break;

                case "MOUSE_SCROLL":
                    await client.MovePump;
                    await _sys.MouseScrollAsync(GetInt(root, "delta"));
                    break;

                case "TYPE_TEXT":
                {
                    var text = GetString(root, "text") ?? string.Empty;
                    bool submitEnter = root.TryGetProperty("submitEnter", out var se) && se.ValueKind == JsonValueKind.True;
                    if (text.Length <= 2000)
                        await _sys.TypeTextAsync(text, submitEnter);
                    break;
                }

                case "KEY":
                {
                    var key = GetString(root, "key") ?? string.Empty;
                    var mode = GetString(root, "mode") ?? "press";
                    if (!string.IsNullOrWhiteSpace(key))
                        await _sys.ExecuteKeyAsync(key, mode);
                    break;
                }

                case "MOUSE":
                {
                    var sub = (GetString(root, "mouseAction") ?? GetString(root, "subAction") ?? "move").ToLowerInvariant();
                    switch (sub)
                    {
                        case "move": QueueMouseMove(client, GetInt(root, "dx"), GetInt(root, "dy")); break;
                        case "down": await client.MovePump; await _sys.MouseDownAsync(GetString(root, "button") ?? "left"); break;
                        case "up": await client.MovePump; await _sys.MouseUpAsync(GetString(root, "button") ?? "left"); break;
                        case "click": await client.MovePump; await _sys.MouseClickAsync(GetString(root, "button") ?? "left"); break;
                        case "scroll": await client.MovePump; await _sys.MouseScrollAsync(GetInt(root, "delta")); break;
                    }
                    break;
                }
            }
        }
    }

    private async Task SendInitialSnapshotAsync(WsClient client)
    {
        await SendAsync(client, new
        {
            type = "HOST_STATUS",
            status = "online",
            hostname = Environment.MachineName,
            version = _config.AppVersion,
            timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
        });

        var (vol, devs) = await _sys.GetAudioStatusAsync();
        _volume = vol.Volume;
        _muted = vol.Muted;
        _devices = devs;

        await SendAsync(client, new
        {
            type = "VOLUME_UPDATE",
            value = _volume,
            is_muted = _muted,
            volume = _volume,
            muted = _muted,
            devices = _devices,
            source = "initial"
        });

        var active = _library.GetActiveGamesSnapshot();
        await SendAsync(client, new
        {
            type = "ACTIVE_GAMES_UPDATE",
            activeGames = active,
            activeGame = active.FirstOrDefault()
        });

        await SendAsync(client, new
        {
            type = "POWER_UPDATE",
            schedule = _power.GetCurrentSnapshot()
        });

        var stats = _sys.Local.GetSystemStats();
        await SendAsync(client, new
        {
            type = "SYSTEM_STATS_UPDATE",
            stats = new
            {
                cpuPercent = stats.CpuPercent,
                ramPercent = stats.RamPercent,
                ramUsedGB = stats.RamUsedGB,
                ramTotalGB = stats.RamTotalGB,
                uptimeHours = stats.UptimeHours,
                hostname = stats.Hostname
            }
        });

        var disp = await _sys.GetDisplayStateAsync();
        await SendAsync(client, new
        {
            type = "DISPLAY_UPDATE",
            mode = disp.Mode,
            label = disp.Label
        });
    }

    public Task BroadcastVolumeAsync(string source, string? excludeClientId = null)
        => BroadcastAsync(new
        {
            type = "VOLUME_UPDATE",
            value = _volume,
            is_muted = _muted,
            volume = _volume,
            muted = _muted,
            devices = _devices,
            source
        }, excludeClientId);

    public Task BroadcastDisplayAsync(DisplayState disp)
        => BroadcastAsync(new
        {
            type = "DISPLAY_UPDATE",
            mode = disp.Mode,
            label = disp.Label
        });

    /// <summary>
    /// Até quantos movimentos ficam na fila antes de começar a somar (~8 quadros = 55–65 ms a 120/144 Hz).
    /// Abaixo disso cada movimento é aplicado sozinho e em ordem, preservando o ritmo do dedo; acima, o PC
    /// não está dando conta e somar evita que o atraso cresça.
    /// </summary>
    public const int MaxQueuedMoves = 8;

    /// <summary>
    /// Enfileira o deslocamento e garante um único "pump" aplicando no PC. O loop de recepção nunca espera
    /// o cursor andar (PING/PONG seguem em dia) e a memória fica limitada à fila curta.
    /// Só é chamado pelo loop de recepção do próprio cliente (um por vez).
    /// </summary>
    private void QueueMouseMove(WsClient client, int dx, int dy)
    {
        if (dx == 0 && dy == 0) return;
        dx = Math.Clamp(dx, -20000, 20000);
        dy = Math.Clamp(dy, -20000, 20000);
        lock (client.PendingMoves)
        {
            var q = client.PendingMoves;
            if (q.Count >= MaxQueuedMoves)
            {
                // Atraso real: junta os dois mais antigos (o mais novo continua chegando por último)
                var first = q.Dequeue();
                var second = q.Dequeue();
                var merged = (first.Dx + second.Dx, first.Dy + second.Dy);
                var rest = q.ToArray();
                q.Clear();
                q.Enqueue(merged);
                foreach (var m in rest) q.Enqueue(m);
            }
            q.Enqueue((dx, dy));
            if (client.MovePumpRunning) return;
            client.MovePumpRunning = true;
        }
        client.MovePump = PumpMouseMovesAsync(client);
    }

    private async Task PumpMouseMovesAsync(WsClient client)
    {
        await Task.Yield(); // devolve o loop de recepção na hora
        while (true)
        {
            (int Dx, int Dy) move;
            lock (client.PendingMoves)
            {
                if (client.PendingMoves.Count == 0)
                {
                    client.MovePumpRunning = false;
                    return;
                }
                move = client.PendingMoves.Dequeue();
            }

            try
            {
                await _sys.MoveMouseAsync(move.Dx, move.Dy);
            }
            catch { }
        }
    }

    public async Task BroadcastAsync(object payload, string? excludeClientId = null)
    {
        if (_clients.IsEmpty) return;
        var bytes = JsonSerializer.SerializeToUtf8Bytes(payload);
        var tasks = new List<Task>();

        foreach (var kv in _clients)
        {
            if (!kv.Value.Authenticated) continue;
            if (excludeClientId is not null && kv.Key == excludeClientId) continue;
            if (kv.Value.Socket.State != WebSocketState.Open) continue;
            tasks.Add(SendBytesAsync(kv.Value, bytes));
        }

        if (tasks.Count > 0)
            await Task.WhenAll(tasks);
    }

    private Task SendAsync(WsClient client, object payload)
        => SendBytesAsync(client, JsonSerializer.SerializeToUtf8Bytes(payload));

    private static async Task SendBytesAsync(WsClient client, byte[] bytes)
    {
        if (client.Socket.State != WebSocketState.Open) return;
        await client.SendLock.WaitAsync();
        try
        {
            if (client.Socket.State == WebSocketState.Open)
                await client.Socket.SendAsync(bytes, WebSocketMessageType.Text, true, CancellationToken.None);
        }
        catch { }
        finally
        {
            client.SendLock.Release();
        }
    }

    /// <summary>Fecha as conexões autenticadas cujo token não é mais válido. Devolve quantas foram fechadas.</summary>
    public async Task<int> DropRevokedClientsAsync()
    {
        int closed = 0;
        foreach (var client in _clients.Values)
        {
            if (!client.Authenticated) continue;
            if (GetTokenState(client.Token ?? string.Empty) == DeviceTokenState.Valid) continue;
            await CloseRevokedAsync(client);
            closed++;
        }
        if (closed > 0) _logger.LogInformation("[WS] {Count} conexão(ões) encerrada(s) após revogação.", closed);
        return closed;
    }

    private async Task CloseRevokedAsync(WsClient client)
    {
        client.Authenticated = false; // para de receber broadcasts e comandos imediatamente
        try
        {
            await SendAsync(client, new { type = "AUTH_REVOKED", message = "Acesso deste aparelho foi revogado no PC." });
        }
        catch { }

        bool locked = false;
        try
        {
            locked = await client.SendLock.WaitAsync(TimeSpan.FromSeconds(2));
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            if (client.Socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
                await client.Socket.CloseOutputAsync((WebSocketCloseStatus)4001, "revoked", cts.Token);
        }
        catch
        {
            try { client.Socket.Abort(); } catch { }
        }
        finally
        {
            if (locked)
            {
                try { client.SendLock.Release(); } catch (ObjectDisposedException) { }
            }
        }
    }

    private static async Task SafeCloseAsync(WebSocket ws, WebSocketCloseStatus status, string desc)
    {
        try
        {
            if (ws.State is WebSocketState.Open or WebSocketState.CloseReceived)
                await ws.CloseAsync(status, desc, CancellationToken.None);
        }
        catch { }
    }

    private DeviceTokenState GetTokenState(string candidate)
        => SecurityGuard.VerifyTokenTimingSafe(candidate, _config.ApiToken)
            ? DeviceTokenState.Valid
            : _pairing.GetDeviceTokenState(candidate);

    private static string? GetString(JsonElement el, string prop)
        => el.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    private static int GetInt(JsonElement el, string prop)
        => el.TryGetProperty(prop, out var p) && p.TryGetInt32(out int v) ? v : 0;
}
