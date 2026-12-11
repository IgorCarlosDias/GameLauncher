using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using GameLauncher.Core.Security;

namespace GameLauncher.Core.Services;

public sealed class SessionIpcRequest
{
    [JsonPropertyName("cmd")]
    public string Cmd { get; set; } = string.Empty;

    [JsonPropertyName("a")]
    public string? Arg1 { get; set; }

    [JsonPropertyName("b")]
    public string? Arg2 { get; set; }

    [JsonPropertyName("c")]
    public string? Arg3 { get; set; }

    [JsonPropertyName("x")]
    public int X { get; set; }

    [JsonPropertyName("y")]
    public int Y { get; set; }
}

public sealed class SessionIpcResponse
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("json")]
    public string? JsonPayload { get; set; }

    [JsonPropertyName("error")]
    public string? Error { get; set; }
}

/// <summary>
/// Servidor Named Pipe executado dentro do GameLauncher.exe (sessão interativa do usuário — Session N),
/// seguindo o padrão do RemotePC Host: recebe comandos de UI/input/áudio/launch vindos do
/// GameLauncher.Service (Session 0 / LocalSystem) com ACL restrita a SYSTEM + Administradores + usuário atual.
/// </summary>
public sealed class SessionAgentPipeServer : IDisposable
{
    public const string PipeName = "GameLauncherSessionAgent";

    private readonly NativeSystemControl _sys;
    private readonly Action<string>? _log;
    private CancellationTokenSource? _cts;

    public event Action<string, string>? FileReceived;

    public SessionAgentPipeServer(NativeSystemControl sys, Action<string>? log = null)
    {
        _sys = sys;
        _log = log;
    }

    public void Start()
    {
        if (_cts is not null) return;
        _cts = new CancellationTokenSource();
        _ = Task.Run(() => AcceptLoopAsync(_cts.Token));
    }

    private async Task AcceptLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            NamedPipeServerStream? server = null;
            try
            {
                var security = BuildPipeSecurity();
                server = NamedPipeServerStreamAcl.Create(
                    PipeName,
                    PipeDirection.InOut,
                    NamedPipeServerStream.MaxAllowedServerInstances,
                    PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous,
                    4096,
                    4096,
                    security);

                await server.WaitForConnectionAsync(ct);
                var connected = server;
                server = null;
                _ = Task.Run(() => HandleClientAsync(connected, ct), ct);
            }
            catch (OperationCanceledException)
            {
                server?.Dispose();
                break;
            }
            catch (Exception ex)
            {
                server?.Dispose();
                _log?.Invoke($"[SessionAgent] Erro no Named Pipe: {ex.Message}");
                await Task.Delay(500, ct);
            }
        }
    }

    private async Task HandleClientAsync(NamedPipeServerStream pipe, CancellationToken ct)
    {
        // Só o GameLauncher.Service.exe instalado (Session 0) pode comandar o agente elevado (sem impersonação)
        if (!PipePeerVerifier.IsTrustedServiceClient(pipe, out var reason))
        {
            _log?.Invoke("[SessionAgent] Conexão recusada no pipe: " + reason);
            await pipe.DisposeAsync();
            return;
        }

        await using (pipe)
        using (var reader = new StreamReader(pipe, Encoding.UTF8, false, 4096, leaveOpen: true))
        await using (var writer = new StreamWriter(pipe, new UTF8Encoding(false), 4096, leaveOpen: true) { AutoFlush = true })
        {
            while (!ct.IsCancellationRequested && pipe.IsConnected)
            {
                var line = await reader.ReadLineAsync(ct);
                if (line is null) break;

                var resp = DispatchLocal(line);
                await writer.WriteLineAsync(JsonSerializer.Serialize(resp));
            }
        }
    }

    private SessionIpcResponse DispatchLocal(string rawJson)
    {
        try
        {
            var req = JsonSerializer.Deserialize<SessionIpcRequest>(rawJson);
            if (req is null || string.IsNullOrWhiteSpace(req.Cmd))
                return new SessionIpcResponse { Ok = false, Error = "Invalid command" };

            switch (req.Cmd.ToLowerInvariant())
            {
                case "ping":
                    return new SessionIpcResponse { Ok = true, JsonPayload = "{\"pong\":true}" };
                case "mouse_move":
                    _sys.MoveMouseRelative(req.X, req.Y);
                    return new SessionIpcResponse { Ok = true };
                case "mouse_down":
                    _sys.MouseDown(req.Arg1 ?? "left");
                    return new SessionIpcResponse { Ok = true };
                case "mouse_up":
                    _sys.MouseUp(req.Arg1 ?? "left");
                    return new SessionIpcResponse { Ok = true };
                case "mouse_click":
                    _sys.MouseClick(req.Arg1 ?? "left");
                    return new SessionIpcResponse { Ok = true };
                case "mouse_scroll":
                    _sys.MouseScroll(req.X);
                    return new SessionIpcResponse { Ok = true };
                case "key":
                {
                    bool ok = _sys.ExecuteKeyAction(req.Arg1 ?? "", req.Arg2 ?? "press");
                    return new SessionIpcResponse { Ok = ok, Error = ok ? null : (_sys.LastInputError ?? "Tecla não suportada ou bloqueada.") };
                }
                case "type_text":
                {
                    bool ok = _sys.TypeUnicodeText(req.Arg1 ?? "");
                    return new SessionIpcResponse { Ok = ok, Error = ok ? null : _sys.LastInputError };
                }
                case "launch":
                    return new SessionIpcResponse { Ok = _sys.Launch(req.Arg1 ?? "", req.Arg2, req.Arg3) };
                case "kill_foreground":
                    _sys.KillForegroundWindowProcess();
                    return new SessionIpcResponse { Ok = true };
                case "audio_get":
                    return new SessionIpcResponse
                    {
                        Ok = true,
                        JsonPayload = JsonSerializer.Serialize(new
                        {
                            vol = _sys.GetVolume(),
                            devices = _sys.ListAudioDevices()
                        })
                    };
                case "audio_set_vol":
                    return new SessionIpcResponse { Ok = true, JsonPayload = JsonSerializer.Serialize(_sys.SetVolume(req.X)) };
                case "audio_step":
                    return new SessionIpcResponse { Ok = true, JsonPayload = JsonSerializer.Serialize(_sys.AdjustVolumeRelative(req.X)) };
                case "audio_mute":
                    return new SessionIpcResponse { Ok = true, JsonPayload = JsonSerializer.Serialize(_sys.ToggleMute()) };
                case "audio_get_vol":
                    return new SessionIpcResponse { Ok = true, JsonPayload = JsonSerializer.Serialize(_sys.GetVolume()) };
                case "audio_set_mute":
                    return new SessionIpcResponse { Ok = true, JsonPayload = JsonSerializer.Serialize(_sys.SetMute(req.X != 0)) };
                case "audio_set_device":
                    return new SessionIpcResponse { Ok = _sys.SetDefaultAudioDevice(req.Arg1 ?? "") };
                case "display_get":
                    return new SessionIpcResponse { Ok = true, JsonPayload = JsonSerializer.Serialize(_sys.GetDisplayState()) };
                case "display_set":
                    return new SessionIpcResponse { Ok = true, JsonPayload = JsonSerializer.Serialize(_sys.SetDisplayMode(req.Arg1 ?? "toggle")) };
                case "text_focus_get":
                    return new SessionIpcResponse { Ok = true, JsonPayload = JsonSerializer.Serialize(_sys.GetTextInputFocus()) };
                case "steam_running_appid":
                    return new SessionIpcResponse { Ok = true, JsonPayload = NativeSystemControl.GetSteamRunningAppId() ?? string.Empty };
                case "notify_file_received":
                    FileReceived?.Invoke(req.Arg1 ?? "arquivo", req.Arg2 ?? string.Empty);
                    return new SessionIpcResponse { Ok = true };
                default:
                    return new SessionIpcResponse { Ok = false, Error = "Unknown cmd" };
            }
        }
        catch (Exception ex)
        {
            return new SessionIpcResponse { Ok = false, Error = ex.Message };
        }
    }

    /// <summary>
    /// SYSTEM (o serviço) conecta; Administradores só para o próprio agente elevado criar instâncias.
    /// Sem regra para o SID do usuário: processos comuns dele (integridade média, com Administradores
    /// desativado no token) não conseguem abrir o pipe nem criar uma instância falsa com o mesmo nome.
    /// </summary>
    public static PipeSecurity BuildPipeSecurity()
    {
        var ps = new PipeSecurity();
        ps.AddAccessRule(new PipeAccessRule(
            new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
            PipeAccessRights.FullControl,
            AccessControlType.Allow));
        ps.AddAccessRule(new PipeAccessRule(
            new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null),
            PipeAccessRights.FullControl,
            AccessControlType.Allow));
        return ps;
    }

    public void Stop()
    {
        try { _cts?.Cancel(); } catch { }
        _cts?.Dispose();
        _cts = null;
    }

    public void Dispose() => Stop();
}

/// <summary>
/// Fachada unificada usada pelo GameLauncher.Service:
/// - Quando o serviço roda em Session 0 (Windows Service), delega ações interativas via Named Pipe ao GameLauncher.exe (Session N).
/// - Quando o serviço roda interativamente (dev/console) ou quando o pipe não está conectado em sessão interativa, executa in-process diretamente.
/// </summary>
public sealed class SystemCommandDispatcher : IDisposable
{
    public NativeSystemControl Local { get; }
    private readonly bool _isSessionZero;

    public event Action<int, bool, string, bool>? VolumeChanged;
    public event Action<string, string>? LocalFileReceived;

    public SystemCommandDispatcher(NativeSystemControl local)
    {
        Local = local;
        _isSessionZero = System.Diagnostics.Process.GetCurrentProcess().SessionId == 0;
        Local.VolumeChanged += (v, m, src, devCh) => VolumeChanged?.Invoke(v, m, src, devCh);
        if (!_isSessionZero)
        {
            Local.StartVolumeWatcher();
        }
    }

    public bool IsSessionZero => _isSessionZero;

    // Último estado de áudio informado pelo agente de sessão. No Session 0 o COM local não
    // enxerga o áudio do usuário, então este valor é a referência quando o IPC falha.
    private VolumeState? _lastAgentVolume;

    private VolumeState TrackAgentVolume(VolumeState state)
    {
        _lastAgentVolume = state;
        return state;
    }

    /// <summary>
    /// Conexão persistente com o agente. Há duas: uma só para entrada (mouse/teclado) e outra para consultas
    /// (foco de texto a cada 400 ms, Steam, áudio, tela). Assim uma consulta nunca segura o pipe enquanto o
    /// trackpad está mexendo o cursor — era isso que dava as "travadinhas" periódicas no movimento.
    /// O agente aceita várias conexões e atende cada uma na sua própria tarefa.
    /// </summary>
    private sealed class AgentChannel
    {
        public readonly SemaphoreSlim Lock = new(1, 1);
        public NamedPipeClientStream? Pipe;
        public StreamWriter? Writer;
        public StreamReader? Reader;

        public void Reset()
        {
            try { Writer?.Dispose(); } catch { }
            try { Reader?.Dispose(); } catch { }
            try { Pipe?.Dispose(); } catch { }
            Writer = null;
            Reader = null;
            Pipe = null;
        }
    }

    private readonly AgentChannel _inputChannel = new();
    private readonly AgentChannel _queryChannel = new();

    private static bool IsInputCommand(string? cmd) => cmd is "mouse_move" or "mouse_down" or "mouse_up"
        or "mouse_click" or "mouse_scroll" or "key" or "type_text";

    private async Task<SessionIpcResponse?> TrySendToSessionAgentAsync(SessionIpcRequest req, int timeoutMs = 400)
    {
        var ch = IsInputCommand(req.Cmd) ? _inputChannel : _queryChannel;
        await ch.Lock.WaitAsync();
        try
        {
            if (ch.Pipe is null || !ch.Pipe.IsConnected)
            {
                ch.Reset();
                // Identification: o servidor do pipe pode saber quem somos, mas não agir como SYSTEM
                var client = new NamedPipeClientStream(".", SessionAgentPipeServer.PipeName, PipeDirection.InOut,
                    PipeOptions.Asynchronous, TokenImpersonationLevel.Identification);
                using var connectCts = new CancellationTokenSource(Math.Min(timeoutMs, 300));
                await client.ConnectAsync(connectCts.Token);
                if (!PipePeerVerifier.IsTrustedAgentServer(client, out var reason))
                {
                    client.Dispose();
                    Console.Error.WriteLine("[SessionAgent] Pipe recusado (servidor não é o GameLauncher.exe instalado): " + reason);
                    return null;
                }
                ch.Pipe = client;
                ch.Writer = new StreamWriter(client, new UTF8Encoding(false), 4096, leaveOpen: true) { AutoFlush = true };
                ch.Reader = new StreamReader(client, Encoding.UTF8, false, 4096, leaveOpen: true);
            }

            using var cts = new CancellationTokenSource(timeoutMs);
            await ch.Writer!.WriteLineAsync(JsonSerializer.Serialize(req));
            var respLine = await ch.Reader!.ReadLineAsync(cts.Token);
            if (string.IsNullOrWhiteSpace(respLine))
            {
                ch.Reset();
                return null;
            }
            return JsonSerializer.Deserialize<SessionIpcResponse>(respLine);
        }
        catch
        {
            ch.Reset();
            return null;
        }
        finally
        {
            ch.Lock.Release();
        }
    }

    public async Task MoveMouseAsync(int dx, int dy)
    {
        if (_isSessionZero)
        {
            await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "mouse_move", X = dx, Y = dy }, 300);
            return;
        }
        Local.MoveMouseRelative(dx, dy);
    }

    public async Task MouseDownAsync(string button)
    {
        if (_isSessionZero) { await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "mouse_down", Arg1 = button }, 300); return; }
        Local.MouseDown(button);
    }

    public async Task MouseUpAsync(string button)
    {
        if (_isSessionZero) { await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "mouse_up", Arg1 = button }, 300); return; }
        Local.MouseUp(button);
    }

    public async Task MouseClickAsync(string button)
    {
        if (_isSessionZero) { await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "mouse_click", Arg1 = button }, 500); return; }
        Local.MouseClick(button);
    }

    public async Task MouseScrollAsync(int delta)
    {
        if (_isSessionZero) { await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "mouse_scroll", X = delta }, 300); return; }
        Local.MouseScroll(delta);
    }

    public async Task<bool> ExecuteKeyAsync(string key, string mode = "press")
    {
        if (_isSessionZero)
        {
            var r = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "key", Arg1 = key, Arg2 = mode }, 600);
            return r?.Ok ?? false;
        }
        return Local.ExecuteKeyAction(key, mode);
    }

    public async Task TypeTextAsync(string text, bool submitEnter = false)
    {
        if (_isSessionZero)
        {
            await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "type_text", Arg1 = text }, 1200);
            if (submitEnter)
                await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "key", Arg1 = "enter", Arg2 = "press" }, 500);
            return;
        }
        Local.TypeUnicodeText(text);
        if (submitEnter)
            Local.ExecuteKeyAction("enter", "press");
    }

    public async Task<bool> LaunchAsync(string filePath, string? workingDir = null, string? arguments = null)
    {
        if (_isSessionZero)
        {
            // No serviço (Session 0, LocalSystem) só o agente da sessão do usuário inicia programas.
            // Sem agente, recusa: o fallback local rodaria o executável como SYSTEM.
            var r = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "launch", Arg1 = filePath, Arg2 = workingDir, Arg3 = arguments }, 3000);
            return r?.Ok ?? false;
        }
        return Local.Launch(filePath, workingDir, arguments);
    }

    public async Task KillForegroundAsync()
    {
        if (_isSessionZero) { await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "kill_foreground" }, 1000); return; }
        Local.KillForegroundWindowProcess();
    }

    public async Task<(VolumeState Volume, List<AudioDeviceInfo> Devices)> GetAudioStatusAsync()
    {
        if (_isSessionZero)
        {
            var r = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "audio_get" }, 1500);
            if (r is { Ok: true, JsonPayload: not null })
            {
                using var doc = JsonDocument.Parse(r.JsonPayload);
                var vol = doc.RootElement.GetProperty("vol").Deserialize<VolumeState>();
                var devs = doc.RootElement.GetProperty("devices").Deserialize<List<AudioDeviceInfo>>() ?? new();
                return (vol is null ? _lastAgentVolume ?? new VolumeState(50, false) : TrackAgentVolume(vol), devs);
            }
        }
        return (Local.GetVolume(), Local.ListAudioDevices());
    }

    public async Task<VolumeState> SetVolumeAsync(int pct)
    {
        if (_isSessionZero)
        {
            var r = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "audio_set_vol", X = pct }, 800);
            if (r is { Ok: true, JsonPayload: not null })
                return TrackAgentVolume(JsonSerializer.Deserialize<VolumeState>(r.JsonPayload) ?? new VolumeState(pct, false));
        }
        return Local.SetVolume(pct);
    }

    public async Task<VolumeState> AdjustVolumeRelativeAsync(int delta)
    {
        if (_isSessionZero)
        {
            var r = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "audio_step", X = delta }, 800);
            if (r is { Ok: true, JsonPayload: not null } && JsonSerializer.Deserialize<VolumeState>(r.JsonPayload) is { } stepped)
                return TrackAgentVolume(stepped);
        }
        return Local.AdjustVolumeRelative(delta);
    }

    /// <summary>
    /// Alterna o mudo lendo o estado atual e enviando um "set" explícito.
    /// Antes o toggle era repassado ao agente e, se a resposta passasse do timeout,
    /// o fallback local alternava de novo — anulando o mudo (o botão "não respondia").
    /// </summary>
    public async Task<VolumeState> ToggleMuteAsync()
    {
        if (_isSessionZero)
        {
            VolumeState? current = null;
            var g = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "audio_get_vol" }, 1500);
            if (g is { Ok: true, JsonPayload: not null })
                current = JsonSerializer.Deserialize<VolumeState>(g.JsonPayload);
            // Sem resposta do agente, usa o último estado que ele informou (o COM do Session 0
            // não enxerga o áudio do usuário e devolveria um valor sem relação com o PC)
            current ??= _lastAgentVolume ?? Local.GetVolume();

            bool target = !current.Muted;
            var r = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "audio_set_mute", X = target ? 1 : 0 }, 1500);
            if (r is { Ok: true, JsonPayload: not null })
                return TrackAgentVolume(JsonSerializer.Deserialize<VolumeState>(r.JsonPayload) ?? new VolumeState(current.Volume, target));

            // Segunda tentativa no agente (SetMute é idempotente, repetir não desfaz o mudo)
            r = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "audio_set_mute", X = target ? 1 : 0 }, 1500);
            if (r is { Ok: true, JsonPayload: not null })
                return TrackAgentVolume(JsonSerializer.Deserialize<VolumeState>(r.JsonPayload) ?? new VolumeState(current.Volume, target));

            // Último recurso: tecla de mudo local (mesmo comportamento anterior)
            return Local.SetMute(target);
        }
        return Local.ToggleMute();
    }

    public async Task<bool> SetDefaultAudioDeviceAsync(string deviceId)
    {
        if (_isSessionZero)
        {
            var r = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "audio_set_device", Arg1 = deviceId }, 1500);
            if (r is not null) return r.Ok;
        }
        return Local.SetDefaultAudioDevice(deviceId);
    }

    /// <summary>Consulta se há uma caixa de texto focada no PC (para abrir o teclado do celular automaticamente).</summary>
    public async Task<TextFocusState> GetTextInputFocusAsync()
    {
        if (_isSessionZero)
        {
            var r = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "text_focus_get" }, 300);
            if (r is { Ok: true, JsonPayload: not null })
                return JsonSerializer.Deserialize<TextFocusState>(r.JsonPayload) ?? new TextFocusState(false, 0);
            return new TextFocusState(false, 0);
        }
        return Local.GetTextInputFocus();
    }

    public async Task<DisplayState> GetDisplayStateAsync()
    {
        if (_isSessionZero)
        {
            var r = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "display_get" }, 1500);
            if (r is { Ok: true, JsonPayload: not null })
                return JsonSerializer.Deserialize<DisplayState>(r.JsonPayload) ?? new DisplayState("unknown", "Desconhecido");
        }
        return Local.GetDisplayState();
    }

    public async Task<DisplayState> SetDisplayModeAsync(string target)
    {
        if (_isSessionZero)
        {
            var r = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "display_set", Arg1 = target }, 4000);
            if (r is { Ok: true, JsonPayload: not null })
                return JsonSerializer.Deserialize<DisplayState>(r.JsonPayload) ?? new DisplayState(target, target);
        }
        return Local.SetDisplayMode(target);
    }

    public async Task NotifyFileReceivedAsync(string fileName, string destDir)
    {
        if (_isSessionZero)
        {
            await TrySendToSessionAgentAsync(new SessionIpcRequest
            {
                Cmd = "notify_file_received",
                Arg1 = fileName,
                Arg2 = destDir
            }, 600);
            return;
        }
        LocalFileReceived?.Invoke(fileName, destDir);
    }

    public async Task<string?> GetSteamRunningAppIdAsync()
    {
        if (_isSessionZero)
        {
            var r = await TrySendToSessionAgentAsync(new SessionIpcRequest { Cmd = "steam_running_appid" }, 600);
            if (r is { Ok: true } && !string.IsNullOrWhiteSpace(r.JsonPayload))
                return r.JsonPayload;
        }
        return NativeSystemControl.GetSteamRunningAppId();
    }

    public void Dispose()
    {
        _inputChannel.Reset();
        _queryChannel.Reset();
        Local.Dispose();
        _inputChannel.Lock.Dispose();
        _queryChannel.Lock.Dispose();
    }
}
