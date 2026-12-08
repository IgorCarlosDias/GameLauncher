using System.Net;
using GameLauncher.Core.Security;
using GameLauncher.Core.Services;
using Microsoft.Extensions.FileProviders;

namespace GameLauncher.Service;

/// <summary>
/// Worker principal do Windows Service:
/// - Inicializa SQLite, Discovery UDP (3061), Heartbeat do Pareamento e Scan inicial de jogos
/// - Sobe o servidor estático embutido para o Frontend Web (porta 8060) com bind seletivo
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
    private readonly ILogger<HostBackgroundWorker> _logger;

    private WebApplication? _staticFrontendApp;

    public HostBackgroundWorker(
        HostConfigService config,
        DatabaseService db,
        DiscoveryService discovery,
        HostPairingService pairing,
        GameLibraryService library,
        SystemCommandDispatcher sys,
        WsConnectionManager ws,
        ILogger<HostBackgroundWorker> logger)
    {
        _config = config;
        _db = db;
        _discovery = discovery;
        _pairing = pairing;
        _library = library;
        _sys = sys;
        _ws = ws;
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
            }, msg => _logger.LogInformation("{Msg}", msg));
        }

        bool disablePairingHeartbeat = Environment.GetEnvironmentVariable("GAMELAUNCHER_DISABLE_HEARTBEAT") == "1";
        if (!disablePairingHeartbeat)
        {
            _pairing.StartHeartbeatLoop();
        }

        bool disableStatic = Environment.GetEnvironmentVariable("GAMELAUNCHER_DISABLE_STATIC_SERVER") == "1";
        if (!disableStatic && Directory.Exists(_config.Paths.FrontendDistDir))
        {
            await StartEmbeddedFrontendServerAsync(stoppingToken);
        }

        long tick = 0;
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await Task.Delay(1000, stoppingToken);
                tick++;

                if (tick % 3 == 0)
                    await _library.PollRunningGamesAsync();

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

    private async Task StartEmbeddedFrontendServerAsync(CancellationToken ct)
    {
        try
        {
            var distDir = _config.Paths.FrontendDistDir;
            var fePort = _config.FrontendPort;
            var bindAddrs = SecurityGuard.GetSelectiveBindAddresses(_config.ServerIp);

            var builder = WebApplication.CreateSlimBuilder();
            builder.Logging.ClearProviders();
            builder.WebHost.ConfigureKestrel(k =>
            {
                foreach (var addr in bindAddrs)
                {
                    if (IPAddress.TryParse(addr, out var ip))
                        k.Listen(ip, fePort);
                }
            });

            var app = builder.Build();
            var fp = new PhysicalFileProvider(distDir);
            app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = fp });
            app.UseStaticFiles(new StaticFileOptions { FileProvider = fp });
            app.MapFallback(async ctx =>
            {
                var idx = Path.Combine(distDir, "index.html");
                if (File.Exists(idx))
                {
                    ctx.Response.ContentType = "text/html; charset=utf-8";
                    await ctx.Response.SendFileAsync(idx);
                }
                else
                {
                    ctx.Response.StatusCode = 404;
                }
            });

            await app.StartAsync(ct);
            _staticFrontendApp = app;
            _logger.LogInformation("[Frontend] Servindo SPA em {Bind} porta {Port}", string.Join(", ", bindAddrs), fePort);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "[Frontend] Não foi possível iniciar servidor estático na porta {Port}", _config.FrontendPort);
        }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        _discovery.Stop();
        _pairing.StopHeartbeat();
        _pairing.StopPolling();
        if (_staticFrontendApp is not null)
        {
            try { await _staticFrontendApp.StopAsync(cancellationToken); } catch { }
            await _staticFrontendApp.DisposeAsync();
            _staticFrontendApp = null;
        }
        await base.StopAsync(cancellationToken);
    }
}
