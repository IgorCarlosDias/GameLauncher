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

    public void Start(int udpPort, Func<object> payloadProvider, Action<string>? log = null)
    {
        Stop();
        try
        {
            _udp = new UdpClient();
            _udp.Client.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
            _udp.Client.Bind(new IPEndPoint(IPAddress.Any, udpPort));
            _udp.EnableBroadcast = true;
            _cts = new CancellationTokenSource();

            log?.Invoke($"[Discovery] Escutando descoberta automática UDP na porta {udpPort}");
            _ = Task.Run(() => ListenLoopAsync(_udp, payloadProvider, _cts.Token));
        }
        catch (Exception ex)
        {
            log?.Invoke($"[Discovery] Aviso UDP porta {udpPort}: {ex.Message}");
            Stop();
        }
    }

    private static async Task ListenLoopAsync(UdpClient udp, Func<object> payloadProvider, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var result = await udp.ReceiveAsync(ct);
                var text = Encoding.UTF8.GetString(result.Buffer).Trim();
                if (!text.StartsWith(ProbePrefix, StringComparison.Ordinal))
                    continue;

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
