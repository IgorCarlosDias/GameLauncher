using System.Collections.Concurrent;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using GameLauncher.Core.Models;

namespace GameLauncher.Core.Security;

public sealed record SecurityOptions(
    IReadOnlyList<NetworkInterfaceEntry>? NetworkInterfaces = null,
    string? AllowedTailscaleIps = null,
    bool AllowTailscaleWithoutIface = false,
    string? FrontendPort = null,
    string? ApiPort = null,
    string? MagicDnsHost = null,
    string? ExtraOrigins = null,
    bool AllowEmptyOrigin = false
);

public sealed record AuthPenaltyResult(bool Blocked, int RetryAfterSec);

/// <summary>
/// Funções puras de perímetro de rede, CIDR real, Tailscale ACL, allowlist exata de origens,
/// comparação fail-closed em tempo constante e rate limiting de falhas 401.
/// </summary>
public static partial class SecurityGuard
{
    public const string DefaultFrontendPort = "8060";
    public const string DefaultApiPort = "3060";

    [GeneratedRegex(@"^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$", RegexOptions.Compiled)]
    private static partial Regex Ipv4Regex();

    [GeneratedRegex(@"^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$", RegexOptions.Compiled)]
    private static partial Regex TailscaleRegex();

    public static uint? Ipv4ToUInt(string? ip)
    {
        var match = Ipv4Regex().Match((ip ?? string.Empty).Trim());
        if (!match.Success) return null;

        uint acc = 0;
        for (int i = 1; i <= 4; i++)
        {
            if (!int.TryParse(match.Groups[i].Value, out int part) || part < 0 || part > 255)
                return null;
            acc = (acc << 8) | (uint)part;
        }
        return acc;
    }

    public static bool IsIpInCidr(string? clientIp, string? networkIp, string? netmask)
    {
        var c = Ipv4ToUInt(clientIp);
        var n = Ipv4ToUInt(networkIp);
        var m = Ipv4ToUInt(netmask);
        if (c is null || n is null || m is null) return false;
        return (c.Value & m.Value) == (n.Value & m.Value);
    }

    /// <summary>Faixa CGNAT usada pelo Tailscale: 100.64.0.0/10 (100.64.x.x – 100.127.x.x).</summary>
    public static bool IsTailscaleIp(string? ip)
    {
        var match = TailscaleRegex().Match((ip ?? string.Empty).Trim());
        if (!match.Success) return false;
        if (!int.TryParse(match.Groups[1].Value, out int second)) return false;
        return second is >= 64 and <= 127;
    }

    public static bool IsPrivateIpv4(string? ip)
    {
        var n = Ipv4ToUInt(ip);
        if (n is null) return false;
        var a = (n.Value >> 24) & 255;
        var b = (n.Value >> 16) & 255;
        if (a == 10) return true;
        if (a == 172 && b is >= 16 and <= 31) return true;
        if (a == 192 && b == 168) return true;
        if (a == 100 && b is >= 64 and <= 127) return true;
        return false;
    }

    public static bool IsValidWolBroadcastIp(string? ip)
    {
        var clean = (ip ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(clean)) return false;
        if (clean == "255.255.255.255") return true;
        return IsPrivateIpv4(clean);
    }

    public static string NormalizeIp(string? rawIp)
    {
        var clean = (rawIp ?? string.Empty).Trim();
        if (clean.StartsWith("::ffff:", StringComparison.OrdinalIgnoreCase))
            clean = clean[7..].Trim();
        return clean;
    }

    public static bool IsLoopbackIp(string? rawIp)
    {
        var clean = NormalizeIp(rawIp);
        return clean is "127.0.0.1" or "::1" or "localhost";
    }

    public static IReadOnlyList<NetworkInterfaceEntry> GetActiveIpv4Interfaces(
        IReadOnlyList<NetworkInterfaceEntry>? overrideInterfaces = null)
    {
        if (overrideInterfaces is not null)
        {
            return overrideInterfaces
                .Where(i => !i.IsInternal && !string.IsNullOrWhiteSpace(i.Address) && !string.IsNullOrWhiteSpace(i.Netmask))
                .ToList();
        }

        var list = new List<NetworkInterfaceEntry>();
        try
        {
            foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (nic.OperationalStatus != OperationalStatus.Up) continue;
                if (nic.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;

                var macBytes = nic.GetPhysicalAddress().GetAddressBytes();
                var mac = macBytes.Length == 6
                    ? string.Join(":", macBytes.Select(b => b.ToString("X2")))
                    : string.Empty;

                var props = nic.GetIPProperties();
                foreach (var uni in props.UnicastAddresses)
                {
                    if (uni.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                    if (IPAddress.IsLoopback(uni.Address)) continue;

                    var addr = uni.Address.ToString();
                    var mask = uni.IPv4Mask?.ToString() ?? "255.255.255.0";
                    if (string.IsNullOrWhiteSpace(mask) || mask == "0.0.0.0") mask = "255.255.255.0";

                    list.Add(new NetworkInterfaceEntry(
                        nic.Name,
                        addr,
                        mask,
                        mac,
                        IsTailscaleIp(addr),
                        false));
                }
            }
        }
        catch
        {
            // Fallback seguro se enumeração de NIC falhar
        }

        return list;
    }

    /// <summary>
    /// Endereços de bind seletivo (evita 0.0.0.0 em interfaces públicas):
    /// 127.0.0.1 + IP LAN configurado/ativo + IP Tailscale ativo.
    /// </summary>
    public static IReadOnlyList<string> GetSelectiveBindAddresses(
        string? serverIp,
        IReadOnlyList<NetworkInterfaceEntry>? overrideInterfaces = null)
    {
        var targets = new HashSet<string>(StringComparer.Ordinal) { "127.0.0.1" };
        var active = GetActiveIpv4Interfaces(overrideInterfaces);
        var cleanServerIp = (serverIp ?? string.Empty).Trim();

        bool hasExplicit = !string.IsNullOrEmpty(cleanServerIp) &&
                           active.Any(i => string.Equals(i.Address, cleanServerIp, StringComparison.Ordinal));
        if (hasExplicit)
        {
            targets.Add(cleanServerIp);
        }
        else
        {
            var lanIface = active.FirstOrDefault(i => !i.IsTailscale && IsPrivateIpv4(i.Address));
            if (lanIface is not null) targets.Add(lanIface.Address);
        }

        foreach (var iface in active)
        {
            if (iface.IsTailscale)
                targets.Add(iface.Address);
        }

        return targets.ToList();
    }

    public static bool IsAllowedClientIp(string? rawIp, string? serverIp, SecurityOptions? options = null)
    {
        if (string.IsNullOrWhiteSpace(rawIp)) return false;
        var cleanIp = NormalizeIp(rawIp);
        if (IsLoopbackIp(cleanIp)) return true;

        var activeIfaces = GetActiveIpv4Interfaces(options?.NetworkInterfaces);
        var lanIfaces = activeIfaces.Where(i => !i.IsTailscale && IsPrivateIpv4(i.Address)).ToList();

        if (lanIfaces.Count > 0)
        {
            foreach (var iface in lanIfaces)
            {
                if (IsIpInCidr(cleanIp, iface.Address, iface.Netmask))
                    return true;
            }
        }
        else if (!string.IsNullOrWhiteSpace(serverIp) && Ipv4ToUInt(serverIp) is not null && !IsLoopbackIp(serverIp))
        {
            if (IsIpInCidr(cleanIp, serverIp, "255.255.255.0"))
                return true;
        }

        if (IsTailscaleIp(cleanIp))
        {
            var rawAcl = options?.AllowedTailscaleIps
                         ?? Environment.GetEnvironmentVariable("ALLOWED_TAILSCALE_IPS")
                         ?? string.Empty;

            var aclList = rawAcl
                .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Where(s => !string.IsNullOrWhiteSpace(s))
                .ToList();

            if (aclList.Count > 0)
                return aclList.Contains(cleanIp, StringComparer.Ordinal);

            bool hostHasTailscale = activeIfaces.Any(i => i.IsTailscale);
            return hostHasTailscale || (options?.AllowTailscaleWithoutIface ?? false);
        }

        return false;
    }

    public static HashSet<string> BuildAllowedOrigins(string? serverIp, SecurityOptions? options = null)
    {
        var allowed = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "capacitor://localhost",
            "http://localhost",
            "https://localhost",
            "http://127.0.0.1",
            "https://127.0.0.1"
        };

        var fePort = (options?.FrontendPort
                      ?? Environment.GetEnvironmentVariable("FRONTEND_PORT")
                      ?? DefaultFrontendPort).Trim();
        var apiPort = (options?.ApiPort
                       ?? Environment.GetEnvironmentVariable("PORT")
                       ?? DefaultApiPort).Trim();

        var hosts = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "localhost", "127.0.0.1" };
        var cleanSrv = (serverIp ?? string.Empty).Trim();
        if (!string.IsNullOrEmpty(cleanSrv) && !IsLoopbackIp(cleanSrv))
            hosts.Add(cleanSrv);

        foreach (var iface in GetActiveIpv4Interfaces(options?.NetworkInterfaces))
            hosts.Add(iface.Address);

        var magicDns = (options?.MagicDnsHost
                        ?? Environment.GetEnvironmentVariable("TAILSCALE_MAGICDNS_HOST")
                        ?? string.Empty).Trim();
        if (!string.IsNullOrEmpty(magicDns))
            hosts.Add(magicDns);

        foreach (var h in hosts)
        {
            allowed.Add($"http://{h}");
            allowed.Add($"https://{h}");
            if (!string.IsNullOrEmpty(fePort))
            {
                allowed.Add($"http://{h}:{fePort}");
                allowed.Add($"https://{h}:{fePort}");
            }
            if (!string.IsNullOrEmpty(apiPort))
            {
                allowed.Add($"http://{h}:{apiPort}");
                allowed.Add($"https://{h}:{apiPort}");
            }
        }

        var extra = (options?.ExtraOrigins
                     ?? Environment.GetEnvironmentVariable("EXTRA_ALLOWED_ORIGINS")
                     ?? string.Empty)
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

        foreach (var orig in extra)
        {
            var trimmed = orig.TrimEnd('/');
            if (!string.IsNullOrEmpty(trimmed))
                allowed.Add(trimmed);
        }

        return allowed;
    }

    public static bool IsAllowedOrigin(string? origin, string? serverIp, SecurityOptions? options = null)
    {
        if (string.IsNullOrWhiteSpace(origin))
            return options?.AllowEmptyOrigin ?? false;

        if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri))
            return false;

        var authority = uri.IsDefaultPort ? uri.Host : $"{uri.Host}:{uri.Port}";
        var normalized = $"{uri.Scheme}://{authority}";
        var allowlist = BuildAllowedOrigins(serverIp, options);
        return allowlist.Contains(normalized);
    }

    /// <summary>
    /// Proteção contra DNS rebinding: um site malicioso aberto por alguém da rede faz o próprio domínio
    /// apontar para o IP do PC e lê as rotas públicas como "mesma origem" (sem cabeçalho Origin).
    /// Só aceita Host que seja IP literal, localhost, o nome do PC, o MagicDNS configurado ou um host
    /// de EXTRA_ALLOWED_ORIGINS. O app sempre usa IP (LAN/Tailscale).
    /// </summary>
    public static bool IsAllowedHostHeader(string? host, string? magicDnsHost = null, string? extraOrigins = null, string? machineName = null)
    {
        var clean = (host ?? string.Empty).Trim().TrimEnd('.');
        if (clean.Length == 0) return false;
        if (clean.StartsWith('[') && clean.EndsWith(']')) clean = clean[1..^1];
        if (IPAddress.TryParse(clean, out _)) return true;
        if (clean.Equals("localhost", StringComparison.OrdinalIgnoreCase)) return true;

        var machine = (machineName ?? Environment.MachineName).Trim();
        if (machine.Length > 0 &&
            (clean.Equals(machine, StringComparison.OrdinalIgnoreCase) ||
             clean.Equals(machine + ".local", StringComparison.OrdinalIgnoreCase)))
            return true;

        var magic = (magicDnsHost ?? string.Empty).Trim().TrimEnd('.');
        if (magic.Length > 0 && clean.Equals(magic, StringComparison.OrdinalIgnoreCase)) return true;

        foreach (var origin in (extraOrigins ?? string.Empty).Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (Uri.TryCreate(origin, UriKind.Absolute, out var uri) &&
                clean.Equals(uri.Host, StringComparison.OrdinalIgnoreCase))
                return true;
        }
        return false;
    }

    /// <summary>Comparação fail-closed em tempo constante.</summary>
    public static bool VerifyTokenTimingSafe(string? provided, string? expected)
    {
        if (string.IsNullOrWhiteSpace(expected) || string.IsNullOrWhiteSpace(provided))
            return false;

        var bufA = Encoding.UTF8.GetBytes(provided.Trim());
        var bufB = Encoding.UTF8.GetBytes(expected.Trim());
        if (bufA.Length != bufB.Length)
            return false;

        return CryptographicOperations.FixedTimeEquals(bufA, bufB);
    }

    /// <summary>Extrai token Bearer exclusivamente de cabeçalhos HTTP (nunca de ?token=).</summary>
    public static string ExtractRequestToken(string? authorizationHeader, string? xApiTokenHeader)
    {
        var auth = authorizationHeader ?? string.Empty;
        if (auth.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            return auth[7..].Trim();

        if (!string.IsNullOrWhiteSpace(xApiTokenHeader))
            return xApiTokenHeader.Trim();

        return string.Empty;
    }

    public static bool IsAllowedSupabaseUrl(string? rawUrl)
    {
        var clean = (rawUrl ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(clean)) return true;

        if (!Uri.TryCreate(clean, UriKind.Absolute, out var uri))
            return false;

        if (!string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase))
            return false;

        return uri.Host.EndsWith(".supabase.co", StringComparison.OrdinalIgnoreCase) ||
               uri.Host.EndsWith(".supabase.in", StringComparison.OrdinalIgnoreCase);
    }

    public static string MaskIpForLog(string? rawIp)
    {
        var clean = NormalizeIp(rawIp);
        if (string.IsNullOrEmpty(clean)) return "unknown";
        if (IsLoopbackIp(clean)) return "127.0.0.1";

        var parts = clean.Split('.');
        if (parts.Length == 4)
            return $"{parts[0]}.{parts[1]}.x.{parts[3]}";

        return clean.Length > 6 ? clean[..6] + "***" : clean + "***";
    }

    public static string MaskTokenForLog(string? token)
    {
        var clean = (token ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(clean)) return "<vazio>";
        if (clean.Length <= 8) return "***";
        return $"{clean[..4]}***{clean[^4..]}";
    }

    public static string MaskSecretHint(string? value)
    {
        var clean = (value ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(clean)) return string.Empty;
        if (clean.Length <= 4) return "••••";
        return "••••" + clean[^4..];
    }

    public static string SanitizeEnvValue(string? value)
        => (value ?? string.Empty).Replace("\r", string.Empty).Replace("\n", string.Empty).Trim();
}

/// <summary>Rate limiter dedicado para falhas 401 com backoff exponencial por IP (até 15 min).</summary>
public sealed class AuthFailureTracker
{
    private const long WindowMs = 60_000;
    private const int MaxFailures = 10;
    private const long MaxBackoffMs = 15 * 60_000;

    private sealed class Entry
    {
        public int Count;
        public long WindowStartMs;
        public long BlockedUntilMs;
    }

    private readonly ConcurrentDictionary<string, Entry> _entries = new(StringComparer.Ordinal);

    public AuthPenaltyResult GetPenalty(string? rawIp)
    {
        var key = NormalizeKey(rawIp);
        if (!_entries.TryGetValue(key, out var entry))
            return new AuthPenaltyResult(false, 0);

        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (entry)
        {
            if (entry.BlockedUntilMs > now)
            {
                var retrySec = (int)Math.Ceiling((entry.BlockedUntilMs - now) / 1000.0);
                return new AuthPenaltyResult(true, Math.Max(1, retrySec));
            }
            if (now - entry.WindowStartMs > WindowMs)
            {
                _entries.TryRemove(key, out _);
            }
        }

        return new AuthPenaltyResult(false, 0);
    }

    public void RecordFailure(string? rawIp)
    {
        var key = NormalizeKey(rawIp);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var entry = _entries.GetOrAdd(key, _ => new Entry { WindowStartMs = now });

        lock (entry)
        {
            if (now - entry.WindowStartMs > WindowMs && entry.BlockedUntilMs <= now)
            {
                entry.Count = 0;
                entry.WindowStartMs = now;
                entry.BlockedUntilMs = 0;
            }

            entry.Count++;
            if (entry.Count >= MaxFailures)
            {
                var excess = Math.Min(entry.Count - MaxFailures, 4);
                var backoffMs = Math.Min(MaxBackoffMs, 60_000L * (1L << excess));
                entry.BlockedUntilMs = now + backoffMs;
            }
        }
    }

    public void Clear(string? rawIp)
    {
        var key = NormalizeKey(rawIp);
        _entries.TryRemove(key, out _);
    }

    private static string NormalizeKey(string? rawIp)
    {
        var clean = SecurityGuard.NormalizeIp(rawIp);
        return string.IsNullOrEmpty(clean) ? "unknown" : clean;
    }
}
