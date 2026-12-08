using System.Net;
using System.Net.Sockets;
using System.Text.RegularExpressions;
using GameLauncher.Core.Models;
using GameLauncher.Core.Security;

namespace GameLauncher.Core.Services;

/// <summary>
/// Wake-on-LAN nativo: detecção de NIC física, cálculo de broadcast de sub-rede,
/// geração de Magic Packet de 102 bytes e envio UDP seguro.
/// </summary>
public static partial class WolService
{
    private static readonly Regex[] VirtualInterfacePatterns =
    {
        new(@"vethernet", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"\bwsl\b", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"hyper-v", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"virtualbox", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"vboxnet", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"vmware", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"vmnet", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"docker", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"tailscale", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"zerotier", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"radmin", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"hamachi", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"loopback", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"tunnel", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"teredo", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"isatap", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"bluetooth", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"npcap", RegexOptions.IgnoreCase | RegexOptions.Compiled),
    };

    private static readonly Regex[] WiredInterfacePatterns =
    {
        new(@"ethernet", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"\beth\d*\b", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"\benp\d+", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"\beno\d+", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"\blan\b", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"realtek", RegexOptions.IgnoreCase | RegexOptions.Compiled),
        new(@"intel.*(i21|i22|ethernet|gb)", RegexOptions.IgnoreCase | RegexOptions.Compiled),
    };

    [GeneratedRegex(@"[^0-9A-Fa-f]", RegexOptions.Compiled)]
    private static partial Regex NonHexRegex();

    public static string NormalizeMacAddress(string? raw)
    {
        var hex = NonHexRegex().Replace(raw ?? string.Empty, string.Empty).ToUpperInvariant();
        if (hex.Length != 12) return string.Empty;
        if (hex is "000000000000" or "FFFFFFFFFFFF") return string.Empty;

        return $"{hex[0..2]}:{hex[2..4]}:{hex[4..6]}:{hex[6..8]}:{hex[8..10]}:{hex[10..12]}";
    }

    public static bool IsPrivateLanIpv4(string? ip)
    {
        var n = SecurityGuard.Ipv4ToUInt(ip);
        if (n is null) return false;
        var a = (n.Value >> 24) & 255;
        var b = (n.Value >> 16) & 255;
        if (a == 10) return true;
        if (a == 172 && b is >= 16 and <= 31) return true;
        if (a == 192 && b == 168) return true;
        return false;
    }

    public static bool IsVirtualInterfaceName(string? name)
    {
        var label = (name ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(label)) return false;
        return VirtualInterfacePatterns.Any(re => re.IsMatch(label));
    }

    public static string ComputeSubnetBroadcast(string? ipv4, string? netmask)
    {
        var ipInt = SecurityGuard.Ipv4ToUInt(ipv4);
        var maskInt = SecurityGuard.Ipv4ToUInt(netmask);
        if (ipInt is null || maskInt is null || maskInt.Value == 0 || maskInt.Value == 0xFFFFFFFF)
            return "255.255.255.255";

        uint broadcast = ipInt.Value | ~maskInt.Value;
        return $"{(broadcast >> 24) & 0xFF}.{(broadcast >> 16) & 0xFF}.{(broadcast >> 8) & 0xFF}.{broadcast & 0xFF}";
    }

    public static byte[] CreateMagicPacket(string macAddress)
    {
        var normalized = NormalizeMacAddress(macAddress);
        if (string.IsNullOrEmpty(normalized))
            throw new ArgumentException("Endereço MAC inválido. Formato esperado: AA:BB:CC:DD:EE:FF", nameof(macAddress));

        var cleanHex = normalized.Replace(":", string.Empty, StringComparison.Ordinal);
        var macBytes = Convert.FromHexString(cleanHex);
        var packet = new byte[102];

        Array.Fill(packet, (byte)0xFF, 0, 6);
        for (int i = 0; i < 16; i++)
            Buffer.BlockCopy(macBytes, 0, packet, 6 + i * 6, 6);

        return packet;
    }

    public static WolTarget DetectTarget(
        IReadOnlyList<NetworkInterfaceEntry>? interfaces = null,
        string? serverIp = null,
        string? envMac = null,
        string? envBroadcast = null)
    {
        var cleanServerIp = (serverIp ?? string.Empty).Trim();
        var explicitMac = NormalizeMacAddress(envMac);
        var explicitBroadcast = SecurityGuard.Ipv4ToUInt(envBroadcast) is not null
            ? envBroadcast!.Trim()
            : string.Empty;

        var active = SecurityGuard.GetActiveIpv4Interfaces(interfaces);
        var candidates = new List<WolCandidate>();

        foreach (var iface in active)
        {
            if (iface.IsInternal || string.IsNullOrWhiteSpace(iface.Address)) continue;

            var mac = NormalizeMacAddress(iface.Mac);
            var isVirtual = IsVirtualInterfaceName(iface.Name);
            var isWired = WiredInterfacePatterns.Any(re => re.IsMatch(iface.Name));
            var netmask = string.IsNullOrWhiteSpace(iface.Netmask) ? "255.255.255.0" : iface.Netmask;
            var broadcast = ComputeSubnetBroadcast(iface.Address, netmask);
            var isLan = IsPrivateLanIpv4(iface.Address);

            int score = 0;
            if (!string.IsNullOrEmpty(mac)) score += 20;
            if (!isVirtual) score += 50;
            else score -= 80;
            if (isLan) score += 30;
            if (isWired) score += 25;
            if (!string.IsNullOrEmpty(cleanServerIp) && iface.Address == cleanServerIp && isLan) score += 100;

            candidates.Add(new WolCandidate(
                iface.Name,
                iface.Address,
                netmask,
                mac,
                broadcast,
                isVirtual,
                isLan,
                isWired,
                score));
        }

        candidates.Sort((a, b) => b.Score.CompareTo(a.Score));
        var validCandidates = candidates.Where(c => !string.IsNullOrEmpty(c.Mac) && !c.IsVirtual).ToList();

        if (!string.IsNullOrEmpty(explicitMac))
        {
            var matched = candidates.FirstOrDefault(c => c.Mac == explicitMac);
            var bestLan = matched ?? candidates.FirstOrDefault(c => c.IsLan && !c.IsVirtual) ?? candidates.FirstOrDefault();
            return new WolTarget(
                explicitMac,
                !string.IsNullOrEmpty(explicitBroadcast) ? explicitBroadcast : bestLan?.BroadcastIp ?? "255.255.255.255",
                bestLan?.Address ?? cleanServerIp,
                matched?.Name ?? "Configurado manualmente",
                "env",
                validCandidates);
        }

        var best = candidates.FirstOrDefault(c => !string.IsNullOrEmpty(c.Mac) && !c.IsVirtual)
                   ?? candidates.FirstOrDefault(c => !string.IsNullOrEmpty(c.Mac));

        return new WolTarget(
            best?.Mac ?? string.Empty,
            !string.IsNullOrEmpty(explicitBroadcast) ? explicitBroadcast : best?.BroadcastIp ?? "255.255.255.255",
            best?.Address ?? cleanServerIp,
            best?.Name ?? string.Empty,
            best is not null ? "auto" : "none",
            validCandidates);
    }

    public static async Task SendMagicPacketAsync(string macAddress, string broadcastIp = "255.255.255.255", int port = 9)
    {
        if (!SecurityGuard.IsValidWolBroadcastIp(broadcastIp))
            throw new ArgumentException("Endereço de broadcast WoL inválido: permitido apenas faixa LAN privada ou 255.255.255.255.");

        if (port is <= 0 or > 65535)
            port = 9;

        var packet = CreateMagicPacket(macAddress);
        using var udp = new UdpClient();
        udp.EnableBroadcast = true;

        var endpoint = new IPEndPoint(IPAddress.Parse(broadcastIp), port);
        // Envia 3 pacotes com curto intervalo para máxima confiabilidade em redes Wi-Fi/switches
        for (int i = 0; i < 3; i++)
        {
            await udp.SendAsync(packet, packet.Length, endpoint);
            if (i < 2) await Task.Delay(50);
        }
    }
}
