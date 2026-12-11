using GameLauncher.Core.Security;
using GameLauncher.Core.Services;

namespace GameLauncher.Service;

/// <summary>
/// Worker principal do Windows Service:
/// - Inicializa SQLite, Discovery UDP (3061), Heartbeat do Pareamento e Scan inicial de jogos
/// - Executa loops leves de telemetria CPU/RAM, heartbeat WS e monitoramento de processos de jogos
/// </summary>
public sealed class HostBackgroundWorker : BackgroundService
{
    private readonly HostConfigService _config;
    private readonly DatabaseService _db;
    private readonly DiscoveryService _discovery;
    private readonly HostPairingService _pairing;
    private readonly GameLibraryService _library;
    private readonly SystemCommandDispatcher _sys;
    private readonly WsConnectionManager _ws;
    private readonly RetentionService _retention;
    private readonly PlaytimeCloudSyncService _playtimeSync;
    private readonly ILogger<HostBackgroundWorker> _logger;

    public HostBackgroundWorker(
        HostConfigService config,
        DatabaseService db,
        DiscoveryService discovery,
        HostPairingService pairing,
        GameLibraryService library,
        SystemCommandDispatcher sys,
        WsConnectionManager ws,
        RetentionService retention,
        PlaytimeCloudSyncService playtimeSync,
        ILogger<HostBackgroundWorker> logger)
    {
        _config = config;
        _db = db;
        _discovery = discovery;
        _pairing = pairing;
        _library = library;
        _sys = sys;
        _ws = ws;
        _retention = retention;
        _playtimeSync = playtimeSync;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await _db.InitAsync();

        try
        {
            await _library.RefreshLibraryAsync(allowNetwork: false);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "[Library] Aviso no scan inicial");
        }

        bool disableDiscovery = Environment.GetEnvironmentVariable("GAMELAUNCHER_DISABLE_DISCOVERY") == "1";
        if (!disableDiscovery)
        {
            _discovery.Start(_config.DiscoveryUdpPort, () =>
            {
                var wol = WolService.DetectTarget(serverIp: _config.ServerIp, envMac: _config.WolMac, envBroadcast: _config.WolBroadcastIp);
                return DiscoveryService.BuildDiscoveryPayload(
                    _config.Port,
                    _config.AppVersion,
                    requiresAuth: true,
                    wol,
                    _config.ServerIp);
            }, msg => _logger.LogInformation("{Msg}", msg),
            isAllowedSource: ip => SecurityGuard.IsAllowedClientIp(ip, _config.ServerIp,
                new SecurityOptions(AllowedTailscaleIps: _config.AllowedTailscaleIps)));
        }

        bool disablePairingHeartbeat = Environment.GetEnvironmentVariable("GAMELAUNCHER_DISABLE_HEARTBEAT") == "1";
        if (!disablePairingHeartbeat)
        {
            _pairing.StartHeartbeatLoop();

            // Tempo de jogos locais na conta: hidrata ao iniciar, envia após fim de sessão e a cada 30 min
            _library.PlaytimeChanged += _ => _playtimeSync.RequestSync("session_end");
            _ = Task.Run(() => _playtimeSync.RunAsync(stoppingToken), stoppingToken);
        }
        string lastSyncHostId = _pairing.GetSyncIdentity().HostId;

        _ = Task.Run(async () =>
        {
            var (files, sessions) = await _retention.RunCleanupAsync();
            if (files > 0 || sessions > 0)
                _logger.LogInformation("[Retention] Limpeza inicial: {Files} arquivo(s) e {Sessions} sessão(ões) antigas removidas.", files, sessions);
        }, stoppingToken);

        // Foco de digitação no PC: quando uma caixa de texto ganha foco, avisa o app para abrir o teclado
        _ = Task.Run(() => RunTextFocusWatcherAsync(stoppingToken), stoppingToken);

        // Loop por prazos (deadlines) em vez de acordar a cada 1 s: dorme até o próximo evento realmente
        // devido e é acordado na hora quando um celular conecta (ClientConnected).
        using var wake = new SemaphoreSlim(0, 1);
        void Wake() { if (wake.CurrentCount == 0) { try { wake.Release(); } catch (SemaphoreFullException) { } } }
        _ws.ClientConnected += Wake;

        const int ActiveGamePollMs = 3000;   // jogo aberto: fim de sessão preciso
        const int ClientPollMs = 5000;       // celular conectado: detecção de jogo em até 5 s
        const int IdlePollMs = 15000;        // ninguém conectado: início do jogo usa a hora real do processo, sem perda de playtime
        const int StatsMs = 4000, HeartbeatMs = 5000, PairCheckMs = 30000;

        var clock = System.Diagnostics.Stopwatch.StartNew();
        long nextGame = 0, nextStats = StatsMs, nextHeartbeat = HeartbeatMs, nextPair = PairCheckMs;
        int lastRunningCount = -1;
        bool hadClients = false;

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                long now = clock.ElapsedMilliseconds;
                bool hasClients = _ws.ConnectedCount > 0;
                if (hasClients && !hadClients)
                {
                    // Primeiro celular conectado: reinicia as cadências para ele receber stats/heartbeat no ritmo normal
                    nextStats = now + StatsMs;
                    nextHeartbeat = now + HeartbeatMs;
                    nextGame = Math.Min(nextGame, now + ClientPollMs);
                }
                hadClients = hasClients;

                // PC pareado (ou re-pareado) com uma conta: hidrata/sobe os tempos locais na hora
                if (now >= nextPair)
                {
                    nextPair = now + PairCheckMs;
                    if (!disablePairingHeartbeat)
                    {
                        var currentHostId = _pairing.GetSyncIdentity().HostId;
                        if (!string.Equals(currentHostId, lastSyncHostId, StringComparison.Ordinal))
                        {
                            lastSyncHostId = currentHostId;
                            if (!string.IsNullOrEmpty(currentHostId)) _playtimeSync.RequestSync("paired");
                        }
                    }
                }

                if (now >= nextGame)
                {
                    await _library.PollRunningGamesAsync();
                    var runningNow = _library.GetActiveGamesSnapshot().Count;
                    if (lastRunningCount >= 0 && runningNow != lastRunningCount)
                    {
                        _pairing.RequestImmediateHeartbeat(runningNow > lastRunningCount ? "game_started" : "game_stopped");
                    }
                    lastRunningCount = runningNow;
                    nextGame = clock.ElapsedMilliseconds + (_library.HasActiveGames ? ActiveGamePollMs : hasClients ? ClientPollMs : IdlePollMs);
                }

                if (hasClients && now >= nextStats)
                {
                    nextStats = now + StatsMs;
                    var stats = _sys.Local.GetSystemStats();
                    await _ws.BroadcastAsync(new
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
                }

                if (hasClients && now >= nextHeartbeat)
                {
                    nextHeartbeat = now + HeartbeatMs;
                    await _ws.BroadcastAsync(new
                    {
                        type = "HEARTBEAT",
                        status = "online",
                        hostname = Environment.MachineName,
                        version = _config.AppVersion,
                        timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                    });
                }

                // Próximo prazo: sem celular conectado, stats/heartbeat não entram na conta
                long due = Math.Min(nextGame, nextPair);
                if (_ws.ConnectedCount > 0) due = Math.Min(due, Math.Min(nextStats, nextHeartbeat));
                int sleepMs = (int)Math.Clamp(due - clock.ElapsedMilliseconds, 100, IdlePollMs);
                await wake.WaitAsync(sleepMs, stoppingToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "[Worker] Erro transitório no loop de monitoramento");
                try { await Task.Delay(1000, stoppingToken); } catch (OperationCanceledException) { break; }
            }
        }
        _ws.ClientConnected -= Wake;
    }

    private async Task RunTextFocusWatcherAsync(CancellationToken stoppingToken)
    {
        if (Environment.GetEnvironmentVariable("GAMELAUNCHER_TESTING") == "1") return;

        var detector = new TextFocusEdgeDetector();
        using var arrived = new SemaphoreSlim(0, 1);
        void OnArrived() { if (arrived.CurrentCount == 0) { try { arrived.Release(); } catch (SemaphoreFullException) { } } }
        _ws.ClientConnected += OnArrived;
        try
        {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                // Sem celular conectado: dorme até alguém conectar (zero acordadas); timeout longo só como rede de segurança
                if (_ws.ConnectedCount == 0)
                {
                    detector.Reset();
                    await arrived.WaitAsync(TimeSpan.FromSeconds(30), stoppingToken);
                    continue;
                }

                await Task.Delay(400, stoppingToken); // com celular conectado mantém os 400 ms (teclado abre rápido)

                var state = await _sys.GetTextInputFocusAsync();
                var edge = detector.Update(state);
                if (edge.HasValue)
                {
                    await _ws.BroadcastAsync(new
                    {
                        type = "PC_TEXT_FOCUS",
                        focused = edge.Value,
                        timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                    });
                }
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "[TextFocus] Erro transitório ao consultar o foco de digitação");
            }
        }
        }
        finally { _ws.ClientConnected -= OnArrived; }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        _discovery.Stop();
        _pairing.StopHeartbeat();
        _pairing.StopPolling();
        await base.StopAsync(cancellationToken);
    }
}
