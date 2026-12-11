using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using GameLauncher.Core.Models;

namespace GameLauncher.Core.Services;

/// <summary>
/// Descoberta automática LAN via UDP (porta 3061) e payload público /discover (sem localToken).
/// </summary>
public sealed class DiscoveryService : IDisposable
{
    public const string ProbePrefix = "GAMELAUNCHER_DISCOVER";

    /// <summary>Sondas maiores que isto são descartadas sem processar.</summary>
    public const int MaxProbeBytes = 128;

    private UdpClient? _udp;
    private CancellationTokenSource? _cts;

    public static object BuildDiscoveryPayload(int port, string version, bool requiresAuth, WolTarget wol, string serverIp)
    {
        return new
        {
            service = "gamelauncher",
            hostname = Environment.MachineName,
            version = string.IsNullOrWhiteSpace(version) ? "1.0.0" : version,
            ip = !string.IsNullOrWhiteSpace(wol.LanIp) ? wol.LanIp : (!string.IsNullOrWhiteSpace(serverIp) ? serverIp : "127.0.0.1"),
            port = port > 0 ? port : 3060,
            requiresAuth,
            wol = new
            {
                mac = wol.Mac ?? string.Empty,
                broadcastIp = wol.BroadcastIp ?? string.Empty,
                port = 9
            }
        };
    }

    /// <param name="isAllowedSource">Mesmo perímetro do HTTP (sub-rede local + Tailscale): sondas de fora são ignoradas.</param>
    public void Start(int udpPort, Func<object> payloadProvider, Action<string>? log = null, Func<string, bool>? isAllowedSource = null)
    {
        Stop();
        try
        {
            _udp = new UdpClient();
            // Porta exclusiva: com SO_REUSEADDR um processo comum do PC podia se ligar à mesma porta,
            // receber as sondas e responder com outro IP (falso PC na lista do celular).
            _udp.ExclusiveAddressUse = true;
            _udp.Client.Bind(new IPEndPoint(IPAddress.Any, udpPort));
            _udp.EnableBroadcast = true;
            _cts = new CancellationTokenSource();

            log?.Invoke($"[Discovery] Escutando descoberta automática UDP na porta {udpPort}");
            var limiter = new DiscoveryRateLimiter();
            _ = Task.Run(() => ListenLoopAsync(_udp, payloadProvider, isAllowedSource, limiter, _cts.Token));
        }
        catch (Exception ex)
        {
            log?.Invoke($"[Discovery] Aviso UDP porta {udpPort}: {ex.Message}");
            Stop();
        }
    }

    private static async Task ListenLoopAsync(UdpClient udp, Func<object> payloadProvider, Func<string, bool>? isAllowedSource,
        DiscoveryRateLimiter limiter, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var result = await udp.ReceiveAsync(ct);
                if (result.Buffer.Length > MaxProbeBytes) continue;
                var text = Encoding.UTF8.GetString(result.Buffer).Trim();
                if (!text.StartsWith(ProbePrefix, StringComparison.Ordinal))
                    continue;

                // Só responde a quem está no perímetro e com limite por origem e global: a resposta é ~12x maior
                // que a sonda, então sem isso o PC servia de refletor/amplificador para IPs forjados.
                var sourceIp = result.RemoteEndPoint.Address.ToString();
                if (isAllowedSource is not null && !isAllowedSource(sourceIp)) continue;
                if (!limiter.TryAcquire(sourceIp, Environment.TickCount64)) continue;

                var payload = payloadProvider();
                var json = JsonSerializer.SerializeToUtf8Bytes(payload);
                await udp.SendAsync(json, json.Length, result.RemoteEndPoint);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (ObjectDisposedException)
            {
                break;
            }
            catch
            {
                // Ignora erros transitórios de pacotes UDP malformados
            }
        }
    }

    public void Stop()
    {
        try { _cts?.Cancel(); } catch { }
        try { _udp?.Close(); _udp?.Dispose(); } catch { }
        _udp = null;
        _cts?.Dispose();
        _cts = null;
    }

    public void Dispose() => Stop();
}

/// <summary>
/// Limite de respostas do discovery: 1 por segundo por IP de origem e 20 por segundo no total.
/// </summary>
public sealed class DiscoveryRateLimiter
{
    public const int PerSourceIntervalMs = 1000;
    public const int GlobalPerSecond = 20;
    private const int MaxTrackedSources = 1024;

    private readonly Dictionary<string, long> _lastBySource = new(StringComparer.Ordinal);
    private long _windowStartMs;
    private int _windowCount;

    public bool TryAcquire(string sourceIp, long nowMs)
    {
        lock (_lastBySource)
        {
            // Janela começa na primeira resposta (long.MinValue como início estourava a subtração)
            if (_windowCount == 0 || nowMs - _windowStartMs >= 1000)
            {
                _windowStartMs = nowMs;
                _windowCount = 0;
            }
            if (_windowCount >= GlobalPerSecond) return false;
            if (_lastBySource.TryGetValue(sourceIp, out var last) && nowMs - last < PerSourceIntervalMs) return false;

            if (_lastBySource.Count >= MaxTrackedSources)
            {
                foreach (var stale in _lastBySource.Where(kv => nowMs - kv.Value >= PerSourceIntervalMs).Select(kv => kv.Key).ToList())
                    _lastBySource.Remove(stale);
                if (_lastBySource.Count >= MaxTrackedSources) return false;
            }

            _lastBySource[sourceIp] = nowMs;
            _windowCount++;
            return true;
        }
    }
}
