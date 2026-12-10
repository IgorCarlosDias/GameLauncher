using System.Net;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace GameLauncher.Tests;

/// <summary>
/// Sobe o serviço real no TestServer. O TestServer não tem IP de origem; em vez de o serviço tratar
/// "sem IP" como loopback (atalho que existia em produção), o teste injeta o IP explicitamente.
/// Também não grava no Log de Eventos do Windows da máquina que roda os testes.
/// </summary>
public sealed class GameLauncherTestFactory(IPAddress? remoteIp = null) : WebApplicationFactory<Program>
{
    private readonly IPAddress _remoteIp = remoteIp ?? IPAddress.Loopback;

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.ConfigureLogging(logging => logging.ClearProviders());
        builder.ConfigureServices(services => services.AddSingleton<IStartupFilter>(new RemoteIpStartupFilter(_remoteIp)));
    }

    private sealed class RemoteIpStartupFilter(IPAddress ip) : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use((ctx, nextMiddleware) =>
            {
                ctx.Connection.RemoteIpAddress ??= ip;
                return nextMiddleware(ctx);
            });
            next(app);
        };
    }
}
