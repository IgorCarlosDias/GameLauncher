using GameLauncher.Core.Models;
using GameLauncher.Core.Security;
using GameLauncher.Core.Services;

namespace GameLauncher.Service;

/// <summary>Chave local exigida nas rotas /host/pairing/* (ver <see cref="LocalAdminKey"/>).</summary>
public sealed record LocalAdminCredential(string Key);

/// <summary>
/// Middleware de segurançaFail-Closed:
/// 1) Perímetro de rede (CIDR real das NICs LAN + Tailscale ACL)
/// 2) CORS com allowlist exata de origens
/// 3) Autenticação Bearer / x-api-token (API_TOKEN ou device_token revogável; nunca ?token=, nunca host_secret)
/// 4) Rate limit de falhas 401 com backoff exponencial por IP
/// </summary>
public sealed class SecurityMiddleware
{
    private readonly RequestDelegate _next;
    private readonly HostConfigService _config;
    private readonly HostPairingService _pairing;
    private readonly AuthFailureTracker _authTracker;
    private readonly ILogger<SecurityMiddleware> _logger;
    private readonly LocalAdminCredential _localAdmin;

    public SecurityMiddleware(
        RequestDelegate next,
        HostConfigService config,
        HostPairingService pairing,
        AuthFailureTracker authTracker,
        LocalAdminCredential localAdmin,
        ILogger<SecurityMiddleware> logger)
    {
        _localAdmin = localAdmin;
        _next = next;
        _config = config;
        _pairing = pairing;
        _authTracker = authTracker;
        _logger = logger;
    }

    public async Task InvokeAsync(HttpContext ctx)
    {
        var remoteIp = ctx.Connection.RemoteIpAddress?.ToString()
                       ?? string.Empty;
        var path = ctx.Request.Path.Value ?? "/";
        var method = ctx.Request.Method;
        var endpoint = ctx.GetEndpoint();

        // Limite de corpo por rota: 4 MB por padrão; só o envio de arquivos (e a importação de
        // tempos) declara um limite maior. Evita que qualquer rota JSON aceite 512 MB.
        var maxBody = endpoint?.Metadata.GetMetadata<LargeBodyMetadata>()?.MaxBytes ?? DefaultMaxBodyBytes;
        if (ctx.Request.ContentLength > maxBody)
        {
            ctx.Response.StatusCode = StatusCodes.Status413PayloadTooLarge;
            await ctx.Response.WriteAsJsonAsync(new { success = false, code = "PAYLOAD_TOO_LARGE", message = "Requisição grande demais para esta operação." });
            return;
        }
        // Corpos sem Content-Length (chunked) são cortados pelo Kestrel no mesmo limite
        var bodyLimit = ctx.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>();
        if (bodyLimit is { IsReadOnly: false })
            bodyLimit.MaxRequestBodySize = maxBody;

        // 0. DNS rebinding: Host precisa ser IP, localhost, nome do PC ou host configurado
        if (!SecurityGuard.IsAllowedHostHeader(ctx.Request.Host.Host, _config.TailscaleMagicDnsHost, _config.ExtraAllowedOrigins))
        {
            _logger.LogWarning("[Segurança] Cabeçalho Host recusado (possível DNS rebinding) de {Ip}", SecurityGuard.MaskIpForLog(remoteIp));
            ctx.Response.StatusCode = StatusCodes.Status421MisdirectedRequest;
            await ctx.Response.WriteAsJsonAsync(new { success = false, code = "HOST_NOT_ALLOWED", message = "Endereço de acesso não permitido." });
            return;
        }

        // 1. Filtro de Sub-rede + Tailscale ACL
        // ACL Tailscale vem da configuração persistida (com prioridade para ALLOWED_TAILSCALE_IPS)
        var perimeterOpts = new SecurityOptions(AllowedTailscaleIps: _config.AllowedTailscaleIps);
        if (!SecurityGuard.IsAllowedClientIp(remoteIp, _config.ServerIp, perimeterOpts))
        {
            _logger.LogWarning("[Segurança] Acesso bloqueado de IP fora da sub-rede autorizada: {Ip}", SecurityGuard.MaskIpForLog(remoteIp));
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            await ctx.Response.WriteAsJsonAsync(new
            {
                success = false,
                message = "Acesso negado: dispositivo fora da sub-rede local autorizada ou da rede Tailscale."
            });
            return;
        }

        // 2. CORS com allowlist exata
        var origin = ctx.Request.Headers.Origin.ToString();
        if (!string.IsNullOrWhiteSpace(origin))
        {
            var secOpts = new SecurityOptions(
                FrontendPort: _config.FrontendPort.ToString(),
                ApiPort: _config.Port.ToString(),
                MagicDnsHost: _config.TailscaleMagicDnsHost,
                ExtraOrigins: _config.ExtraAllowedOrigins);

            if (!SecurityGuard.IsAllowedOrigin(origin, _config.ServerIp, secOpts))
            {
                _logger.LogWarning("[Segurança] Origem CORS bloqueada: {Origin}", origin);
                ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                await ctx.Response.WriteAsJsonAsync(new
                {
                    success = false,
                    message = "Origem não permitida pelo CORS do GameLauncher."
                });
                return;
            }

            ctx.Response.Headers.AccessControlAllowOrigin = origin;
            ctx.Response.Headers.Vary = "Origin";
            ctx.Response.Headers.AccessControlAllowMethods = "GET, POST, PUT, DELETE, OPTIONS";
            ctx.Response.Headers.AccessControlAllowHeaders = "Content-Type, x-api-token, Authorization";
        }

        if (HttpMethods.IsOptions(method))
        {
            ctx.Response.StatusCode = StatusCodes.Status204NoContent;
            return;
        }

        // WebSocket /ws faz sua própria validação de handshake + mensagem AUTH
        if (path.Equals("/ws", StringComparison.OrdinalIgnoreCase))
        {
            await _next(ctx);
            return;
        }

        // Rotas públicas sem segredos: GET/HEAD /, /discover, /covers/*
        if ((HttpMethods.IsGet(method) || HttpMethods.IsHead(method)) &&
            (path == "/" ||
             path.Equals("/discover", StringComparison.OrdinalIgnoreCase) ||
             path.StartsWith("/covers/", StringComparison.OrdinalIgnoreCase)))
        {
            await _next(ctx);
            return;
        }

        // Rotas de pareamento/revogação: só o GameLauncher.exe (loopback + chave local de administrador).
        // A chave fica num arquivo que só SYSTEM e Administradores leem: outras contas e processos comuns
        // do PC não aprovam pedidos, não desvinculam e não revogam aparelhos.
        if (path.StartsWith("/host/pairing/", StringComparison.OrdinalIgnoreCase))
        {
            if (!SecurityGuard.IsLoopbackIp(remoteIp))
            {
                ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                await ctx.Response.WriteAsJsonAsync(new
                {
                    success = false,
                    message = "Operação de pareamento permitida apenas localmente (127.0.0.1)."
                });
                return;
            }
            if (!LocalAdminKey.Matches(ctx.Request.Headers[LocalAdminKey.HeaderName].ToString(), _localAdmin.Key))
            {
                _logger.LogWarning("[Segurança] Rota de pareamento chamada sem a chave local de administrador.");
                ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                await ctx.Response.WriteAsJsonAsync(new
                {
                    success = false,
                    code = "LOCAL_ADMIN_REQUIRED",
                    message = "Use o GameLauncher instalado neste PC (executado como administrador) para gerenciar o pareamento."
                });
                return;
            }
            await _next(ctx);
            return;
        }

        // 3. Rate limit de falhas 401
        var penalty = _authTracker.GetPenalty(remoteIp);
        if (penalty.Blocked)
        {
            ctx.Response.Headers["Retry-After"] = penalty.RetryAfterSec.ToString();
            ctx.Response.StatusCode = StatusCodes.Status429TooManyRequests;
            await ctx.Response.WriteAsJsonAsync(new
            {
                success = false,
                code = "AUTH_RATE_LIMITED",
                message = $"Muitas tentativas de autenticação inválidas. Tente novamente em {penalty.RetryAfterSec}s."
            });
            return;
        }

        // 4. Token exclusivamente via Authorization: Bearer ou x-api-token (nunca ?token=)
        var candidateToken = SecurityGuard.ExtractRequestToken(
            ctx.Request.Headers.Authorization.ToString(),
            ctx.Request.Headers["x-api-token"].ToString());

        string? deviceRole = PairedDeviceRoles.Owner; // token mestre local equivale ao dono
        var tokenState = SecurityGuard.VerifyTokenTimingSafe(candidateToken, _config.ApiToken)
            ? DeviceTokenState.Valid
            : _pairing.GetDeviceTokenState(candidateToken, out deviceRole);

        if (tokenState == DeviceTokenState.PendingApproval)
        {
            // Aparelho de outra conta esperando aprovação no PC: 403 (não 401) e sem penalidade
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            await ctx.Response.WriteAsJsonAsync(new
            {
                success = false,
                code = "PAIRING_PENDING_APPROVAL",
                message = "Aguardando aprovação no PC."
            });
            return;
        }

        bool valid = tokenState == DeviceTokenState.Valid;

        if (!valid)
        {
            _authTracker.RecordFailure(remoteIp);
            _logger.LogWarning("[Segurança] 401 Unauthorized em {Method} {Path} (IP: {Ip})",
                method, path, SecurityGuard.MaskIpForLog(remoteIp));
            ctx.Response.Headers.WWWAuthenticate = "Bearer realm=\"GameLauncher\"";
            ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
            await ctx.Response.WriteAsJsonAsync(new
            {
                success = false,
                code = "INVALID_API_TOKEN",
                message = "Não autorizado: Token Bearer de segurança inválido ou ausente."
            });
            return;
        }

        _authTracker.Clear(remoteIp);
        var role = PairedDeviceRoles.Normalize(deviceRole);
        ctx.Items[DeviceRoleItemKey] = role;

        if (endpoint?.Metadata.GetMetadata<OwnerOnlyMetadata>() is not null && role != PairedDeviceRoles.Owner)
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            await ctx.Response.WriteAsJsonAsync(new
            {
                success = false,
                code = "OWNER_ONLY",
                message = "Somente o dono do PC pode fazer isso. Aparelhos convidados usam o controle remoto e a biblioteca."
            });
            return;
        }

        await _next(ctx);
    }

    public const long DefaultMaxBodyBytes = 4L * 1024 * 1024;

    /// <summary>Chave em HttpContext.Items com o papel do aparelho autenticado ("owner" ou "guest").</summary>
    public const string DeviceRoleItemKey = "gl.deviceRole";
}
