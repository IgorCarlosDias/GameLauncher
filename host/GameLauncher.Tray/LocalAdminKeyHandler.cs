using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using GameLauncher.Core.Security;
using GameLauncher.Core.Services;

namespace GameLauncher
{
    /// <summary>
    /// Anexa a chave local de administrador às chamadas /host/pairing/* feitas ao serviço.
    /// Lê o arquivo a cada requisição: o serviço pode criá-lo depois que esta janela abriu.
    /// </summary>
    internal sealed class LocalAdminKeyHandler : DelegatingHandler
    {
        public LocalAdminKeyHandler() : base(new HttpClientHandler()) { }

        public static HttpClient CreateClient(TimeSpan timeout)
            => new HttpClient(new LocalAdminKeyHandler()) { Timeout = timeout };

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var key = LocalAdminKey.TryRead(HostPaths.ResolveDataDir());
            request.Headers.Remove(LocalAdminKey.HeaderName);
            if (key is not null && request.RequestUri is { IsLoopback: true })
                request.Headers.TryAddWithoutValidation(LocalAdminKey.HeaderName, key);
            return base.SendAsync(request, cancellationToken);
        }
    }
}
