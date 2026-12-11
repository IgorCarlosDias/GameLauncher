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

        long tick = 0;
        int lastRunningCount = -1;
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await Task.Delay(1000, stoppingToken);
                tick++;

                // PC pareado (ou re-pareado) com uma conta: hidrata/sobe os tempos locais na hora
                if (tick % 30 == 0 && !disablePairingHeartbeat)
                {
                    var currentHostId = _pairing.GetSyncIdentity().HostId;
                    if (!string.Equals(currentHostId, lastSyncHostId, StringComparison.Ordinal))
                    {
                        lastSyncHostId = currentHostId;
                        if (!string.IsNullOrEmpty(currentHostId)) _playtimeSync.RequestSync("paired");
                    }
                }

                // Com jogo aberto: a cada 3 s (fim de sessão preciso). PC parado: a cada 5 s (só procura jogos abertos fora do app)
                if (tick % (_library.HasActiveGames ? 3 : 5) == 0)
                {
                    await _library.PollRunningGamesAsync();
                    var runningNow = _library.GetActiveGamesSnapshot().Count;
                    if (lastRunningCount >= 0 && runningNow != lastRunningCount)
                    {
                        _pairing.RequestImmediateHeartbeat(runningNow > lastRunningCount ? "game_started" : "game_stopped");
                    }
                    lastRunningCount = runningNow;
                }

                if (tick % 4 == 0 && _ws.ConnectedCount > 0)
                {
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

                if (tick % 5 == 0 && _ws.ConnectedCount > 0)
                {
                    await _ws.BroadcastAsync(new
                    {
                        type = "HEARTBEAT",
                        status = "online",
                        hostname = Environment.MachineName,
                        version = _config.AppVersion,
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
                _logger.LogDebug(ex, "[Worker] Erro transitório no loop de monitoramento");
            }
        }
    }

    private async Task RunTextFocusWatcherAsync(CancellationToken stoppingToken)
    {
        if (Environment.GetEnvironmentVariable("GAMELAUNCHER_TESTING") == "1") return;

        var detector = new TextFocusEdgeDetector();
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await Task.Delay(400, stoppingToken);

                // Só consulta o foco enquanto houver celular conectado (custo zero com o app fechado)
                if (_ws.ConnectedCount == 0)
                {
                    detector.Reset();
                    continue;
                }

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

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        _discovery.Stop();
        _pairing.StopHeartbeat();
        _pairing.StopPolling();
        await base.StopAsync(cancellationToken);
    }
}
