using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using GameLauncher.Core.Models;
using GameLauncher.Core.Security;

namespace GameLauncher.Core.Services;

/// <summary>
/// Gerencia identidade do host (host_secret protegido via Windows DPAPI), pareamento de 6 dígitos
/// com Supabase Edge Function `host-pairing`, tokens revogáveis por dispositivo (SHA-256) e heartbeat periódico.
/// </summary>
public enum ClaimOutcome
{
    Paired,
    AwaitingApproval
}

public sealed class HostPairingService : IDisposable
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true
    };

    private sealed class ActivePairingSession
    {
        public string Code { get; init; } = string.Empty;
        public string PollToken { get; init; } = string.Empty;
        public string PendingDeviceToken { get; init; } = string.Empty;
        public string PendingDeviceName { get; init; } = "Dispositivo Android";
        public string ExpiresAt { get; init; } = string.Empty;
    }

    /// <summary>
    /// Pareamento feito por uma conta diferente da dona do PC. O token só passa a valer
    /// depois que alguém aprova no próprio PC (como convidado ou transferindo o PC).
    /// </summary>
    private sealed class PendingApproval
    {
        public string HostId { get; init; } = string.Empty;
        public string AccountId { get; init; } = string.Empty;
        public string AccountLabel { get; init; } = string.Empty;
        public string DeviceName { get; init; } = "Dispositivo Android";
        public string InstallId { get; init; } = string.Empty;
        public string TokenHash { get; init; } = string.Empty;
        public DateTime ExpiresAtUtc { get; init; }
    }

    public static readonly TimeSpan PendingApprovalTimeout = TimeSpan.FromMinutes(10);

    public const int MaxAccountLabelLength = 120;

    /// <summary>
    /// Token de aparelho sem uso por este período deixa de valer (celular perdido/vendido, token copiado
    /// de um backup antigo). Quem usa o app nesse intervalo nunca expira; depois basta parear de novo.
    /// </summary>
    public static readonly TimeSpan DeviceTokenIdleLifetime = TimeSpan.FromDays(180);

    /// <summary>Último uso é gravado em disco no máximo uma vez neste intervalo por aparelho.</summary>
    public static readonly TimeSpan LastUsedPersistInterval = TimeSpan.FromHours(12);

    private readonly Dictionary<string, DateTime> _lastPersistedUse = new(StringComparer.Ordinal);

    private readonly object _lock = new();
    private readonly string _identityFilePath;
    private readonly Func<(string SupabaseUrl, string SupabaseKey)> _configProvider;
    private readonly Func<HostSnapshot> _snapshotProvider;
    private readonly HttpClient _http;
    private readonly Action<string>? _log;

    private HostIdentity _identity;
    private ActivePairingSession? _activePairing;
    private PendingApproval? _pendingApproval;
    private Timer? _pollTimer;
    public static readonly TimeSpan DefaultHeartbeatInterval = TimeSpan.FromMinutes(5);
    public static readonly TimeSpan HeartbeatDebounceInterval = TimeSpan.FromSeconds(5);

    private Timer? _heartbeatTimer;
    private Timer? _debounceTimer;
    private string _lastSentLanIp = string.Empty;
    private string _lastSentTailscaleIp = string.Empty;
    private bool _networkSubscribed;
    private string? _lastHeartbeatAt;
    private string _lastHeartbeatError = string.Empty;

    /// <summary>
    /// Disparado (fora do lock) quando aparelhos perdem o acesso: revogação, desvinculação ou transferência.
    /// O WebSocket usa para derrubar conexões abertas com tokens que deixaram de valer.
    /// </summary>
    public event Action? DevicesChanged;

    private void RaiseDevicesChanged()
    {
        try { DevicesChanged?.Invoke(); }
        catch (Exception ex) { _log?.Invoke("[Pairing] Falha ao notificar revogação: " + ex.Message); }
    }

    public HostPairingService(
        string identityFilePath,
        Func<(string SupabaseUrl, string SupabaseKey)> configProvider,
        Func<HostSnapshot> snapshotProvider,
        HttpClient? httpClient = null,
        Action<string>? log = null)
    {
        _identityFilePath = identityFilePath;
        _configProvider = configProvider;
        _snapshotProvider = snapshotProvider;
        _http = httpClient ?? new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
        _log = log;
        _identity = LoadIdentity(_identityFilePath);
    }

    public static string HashToken(string? token)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(token ?? string.Empty));
        return Convert.ToHexString(bytes).ToLowerInvariant();
    }

    public static string GenerateHostSecret()
        => "gl_hst_" + Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();

    /// <summary>Porta HTTPS publicada no Supabase só quando há certificado válido (64 hex) e porta plausível.</summary>
    public static int? TlsPortOrNull(HostSnapshot snap)
        => snap.TlsPort is > 0 and <= 65535
           && snap.TlsSpkiSha256 is { Length: 64 } spki && spki.All(Uri.IsHexDigit)
            ? snap.TlsPort
            : null;

    public static string GenerateDeviceToken()
        => "gl_dev_" + Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();

    public static string FormatPairingCode(string? code)
    {
        var digits = new string((code ?? string.Empty).Where(char.IsDigit).ToArray());
        return digits.Length == 6 ? $"{digits[..3]}-{digits[3..]}" : digits;
    }

    public static string DetectTailscaleIp()
    {
        var iface = SecurityGuard.GetActiveIpv4Interfaces().FirstOrDefault(i => i.IsTailscale);
        return iface?.Address ?? string.Empty;
    }

    public static HostIdentity LoadIdentity(string filePath)
    {
        try
        {
            if (File.Exists(filePath))
            {
                var raw = File.ReadAllText(filePath, Encoding.UTF8);
                var parsed = JsonSerializer.Deserialize<HostIdentity>(raw, JsonOpts);
                if (parsed is not null)
                {
                    var rawSecret = !string.IsNullOrEmpty(parsed.HostSecret)
                        ? parsed.HostSecret
                        : parsed.LegacyLocalSecret ?? string.Empty;

                    var plainSecret = SecretStore.Unprotect(rawSecret);
                    if (string.IsNullOrWhiteSpace(plainSecret))
                        plainSecret = GenerateHostSecret();

                    var loaded = new HostIdentity
                    {
                        HostId = parsed.HostId ?? string.Empty,
                        UserId = parsed.UserId ?? string.Empty,
                        Hostname = string.IsNullOrWhiteSpace(parsed.Hostname) ? Environment.MachineName : parsed.Hostname,
                        HostSecret = plainSecret,
                        PairedAt = parsed.PairedAt ?? string.Empty,
                        PairedDevices = NormalizeDevices(parsed.PairedDevices)
                    };

                    if (string.IsNullOrEmpty(parsed.HostSecret) || !string.IsNullOrEmpty(parsed.LegacyLocalSecret))
                        SaveIdentity(loaded, filePath);

                    return loaded;
                }
            }
        }
        catch
        {
            // Corrompido: guarda uma cópia para recuperação manual antes de recriar
            try { if (File.Exists(filePath)) File.Copy(filePath, filePath + $".corrupt-{DateTime.UtcNow:yyyyMMddHHmmss}", overwrite: false); } catch { }
        }

        var fresh = new HostIdentity
        {
            Hostname = Environment.MachineName,
            HostSecret = GenerateHostSecret(),
            PairedDevices = new List<PairedDevice>()
        };
        SaveIdentity(fresh, filePath);
        return fresh;
    }

    public static HostIdentity SaveIdentity(HostIdentity identity, string filePath)
    {
        var plainSecret = string.IsNullOrWhiteSpace(identity.HostSecret)
            ? GenerateHostSecret()
            : identity.HostSecret;

        var normalized = new HostIdentity
        {
            HostId = identity.HostId ?? string.Empty,
            UserId = identity.UserId ?? string.Empty,
            Hostname = string.IsNullOrWhiteSpace(identity.Hostname) ? Environment.MachineName : identity.Hostname,
            HostSecret = plainSecret,
            PairedAt = identity.PairedAt ?? string.Empty,
            PairedDevices = NormalizeDevices(identity.PairedDevices)
        };

        var toDisk = new HostIdentity
        {
            HostId = normalized.HostId,
            UserId = normalized.UserId,
            Hostname = normalized.Hostname,
            HostSecret = SecretStore.Protect(normalized.HostSecret),
            PairedAt = normalized.PairedAt,
            PairedDevices = normalized.PairedDevices
        };

        var dir = Path.GetDirectoryName(filePath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        // Gravação atômica: queda de energia no meio da escrita não deixa a identidade truncada
        // (arquivo corrompido = todos os aparelhos desvinculados e host_id perdido).
        var tmp = filePath + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(toDisk, JsonOpts), new UTF8Encoding(false));
        File.Move(tmp, filePath, overwrite: true);
        return normalized;
    }

    private static List<PairedDevice> NormalizeDevices(List<PairedDevice>? raw)
    {
        if (raw is null) return new List<PairedDevice>();
        return raw
            .Where(d => d is not null && !string.IsNullOrWhiteSpace(d.TokenHash) && d.TokenHash.Length == 64)
            .Select(d => new PairedDevice
            {
                Id = string.IsNullOrWhiteSpace(d.Id) ? Guid.NewGuid().ToString() : d.Id,
                // Vazio continua vazio: a exibição mostra "Dispositivo sem nome" (PairedDeviceNames.Display)
                Name = PairedDeviceNames.Sanitize(d.Name),
                TokenHash = d.TokenHash,
                CreatedAt = string.IsNullOrWhiteSpace(d.CreatedAt) ? DateTime.UtcNow.ToString("O") : d.CreatedAt,
                // Sem registro de uso (versões antigas não gravavam): conta a partir de agora, sem derrubar ninguém
                LastUsedAt = string.IsNullOrWhiteSpace(d.LastUsedAt) ? DateTime.UtcNow.ToString("O") : d.LastUsedAt,
                Role = PairedDeviceRoles.Normalize(d.Role),
                AccountId = (d.AccountId ?? string.Empty).Trim(),
                AccountLabel = PairedDeviceNames.Sanitize(d.AccountLabel, MaxAccountLabelLength),
                InstallId = NormalizeInstallId(d.InstallId)
            })
            .ToList();
    }

    public string GetHostSecret()
    {
        lock (_lock) return _identity.HostSecret;
    }

    /// <summary>host_id + segredo para chamadas autenticadas do host às Edge Functions (vazio se não pareado).</summary>
    public (string HostId, string HostSecret) GetSyncIdentity()
    {
        lock (_lock) return (_identity.HostId ?? string.Empty, _identity.HostSecret ?? string.Empty);
    }

    public bool VerifyDeviceToken(string? candidateToken)
        => GetDeviceTokenState(candidateToken) == DeviceTokenState.Valid;

    /// <summary>
    /// Diz se o token pertence a um aparelho pareado, a um aparelho aguardando aprovação
    /// no PC, ou a ninguém. Aparelhos pendentes não contam como tentativa inválida.
    /// </summary>
    public DeviceTokenState GetDeviceTokenState(string? candidateToken) => GetDeviceTokenState(candidateToken, out _);

    /// <summary>Igual a <see cref="GetDeviceTokenState(string?)"/>, informando o papel (dono/convidado) do aparelho válido.</summary>
    public DeviceTokenState GetDeviceTokenState(string? candidateToken, out string? role)
    {
        role = null;
        if (string.IsNullOrWhiteSpace(candidateToken)) return DeviceTokenState.Invalid;
        var candidateHash = HashToken(candidateToken.Trim());

        bool expiredRemoved = false;
        lock (_lock)
        {
            foreach (var dev in _identity.PairedDevices)
            {
                if (HashEquals(candidateHash, dev.TokenHash))
                {
                    var now = DateTime.UtcNow;
                    if (IsDeviceTokenExpired(dev.LastUsedAt, now))
                    {
                        _identity.PairedDevices.Remove(dev);
                        _identity = SaveIdentity(_identity, _identityFilePath);
                        _log?.Invoke($"[Pairing] Token de aparelho expirado por inatividade (> {DeviceTokenIdleLifetime.TotalDays:0} dias): {dev.Id}");
                        expiredRemoved = true;
                        break;
                    }

                    dev.LastUsedAt = now.ToString("O");
                    if (!_lastPersistedUse.TryGetValue(dev.Id, out var persisted) || now - persisted >= LastUsedPersistInterval)
                    {
                        _lastPersistedUse[dev.Id] = now;
                        try { _identity = SaveIdentity(_identity, _identityFilePath); } catch { }
                    }
                    role = PairedDeviceRoles.Normalize(dev.Role);
                    return DeviceTokenState.Valid;
                }
            }

            DropExpiredPendingLocked();
            if (!expiredRemoved && _pendingApproval is not null && HashEquals(candidateHash, _pendingApproval.TokenHash))
                return DeviceTokenState.PendingApproval;

            // Código já usado no celular, mas o PC ainda não terminou de processar (até ~3s)
            if (!expiredRemoved && _activePairing is not null && !string.IsNullOrEmpty(_activePairing.PendingDeviceToken) &&
                HashEquals(candidateHash, HashToken(_activePairing.PendingDeviceToken)))
                return DeviceTokenState.PendingApproval;
        }
        if (expiredRemoved) RaiseDevicesChanged();
        return DeviceTokenState.Invalid;
    }

    /// <summary>Último uso mais antigo que <see cref="DeviceTokenIdleLifetime"/>. Data ilegível conta como uso agora.</summary>
    public static bool IsDeviceTokenExpired(string? lastUsedAtIso, DateTime nowUtc)
    {
        if (!DateTime.TryParse(lastUsedAtIso, System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var lastUsed))
            return false;
        return nowUtc - lastUsed > DeviceTokenIdleLifetime;
    }

    private static bool HashEquals(string candidateHashHex, string? storedHashHex)
    {
        if (string.IsNullOrEmpty(storedHashHex) || storedHashHex.Length != 64) return false;
        try
        {
            var a = Convert.FromHexString(candidateHashHex);
            var b = Convert.FromHexString(storedHashHex);
            return a.Length == b.Length && CryptographicOperations.FixedTimeEquals(a, b);
        }
        catch
        {
            return false;
        }
    }

    private void DropExpiredPendingLocked()
    {
        if (_pendingApproval is not null && _pendingApproval.ExpiresAtUtc <= DateTime.UtcNow)
        {
            _log?.Invoke("[Pairing] Pedido de acesso expirou sem aprovação.");
            _pendingApproval = null;
        }
    }

    public (string Id, string Name, string Token, string CreatedAt) IssueLocalDeviceToken(string name = "Dispositivo Local")
    {
        var token = GenerateDeviceToken();
        var entry = new PairedDevice
        {
            Id = Guid.NewGuid().ToString(),
            Name = Truncate(string.IsNullOrWhiteSpace(name) ? "Dispositivo Local" : name, 80),
            TokenHash = HashToken(token),
            CreatedAt = DateTime.UtcNow.ToString("O"),
            LastUsedAt = string.Empty
        };

        lock (_lock)
        {
            _identity.PairedDevices.Add(entry);
            _identity = SaveIdentity(_identity, _identityFilePath);
        }

        return (entry.Id, entry.Name, token, entry.CreatedAt);
    }

    public List<object> ListDevices()
    {
        lock (_lock)
        {
            return _identity.PairedDevices.Select(d => (object)new
            {
                id = d.Id,
                name = d.Name,
                displayName = PairedDeviceNames.Display(d.Name, d.Id),
                shortId = PairedDeviceNames.ShortId(d.Id),
                createdAt = d.CreatedAt,
                lastUsedAt = d.LastUsedAt,
                role = d.Role,
                accountLabel = d.AccountLabel
            }).ToList();
        }
    }

    public (bool Success, int Removed) RevokeDevice(string? deviceId)
    {
        var id = (deviceId ?? string.Empty).Trim();
        int removed;
        lock (_lock)
        {
            int before = _identity.PairedDevices.Count;
            _identity.PairedDevices = _identity.PairedDevices
                .Where(d => !string.Equals(d.Id, id, StringComparison.Ordinal))
                .ToList();
            removed = before - _identity.PairedDevices.Count;
            if (removed <= 0) return (false, 0);

            _identity = SaveIdentity(_identity, _identityFilePath);
        }
        RaiseDevicesChanged();
        return (true, removed);
    }

    public (bool Success, int RevokedCount) RevokeAllDevices()
    {
        int count;
        lock (_lock)
        {
            count = _identity.PairedDevices.Count;
            _identity.PairedDevices.Clear();
            _pendingApproval = null;
            _identity = SaveIdentity(_identity, _identityFilePath);
        }
        RaiseDevicesChanged();
        return (true, count);
    }

    public void UnlinkHost()
    {
        StopPolling();
        StopHeartbeat();
        lock (_lock)
        {
            _activePairing = null;
            _pendingApproval = null;
            _identity.HostId = string.Empty;
            _identity.UserId = string.Empty;
            _identity.PairedAt = string.Empty;
            _identity.HostSecret = GenerateHostSecret();
            _identity.PairedDevices.Clear();
            _identity = SaveIdentity(_identity, _identityFilePath);
        }
        RaiseDevicesChanged();
    }

    public object GetStatus()
    {
        lock (_lock)
        {
            DropExpiredPendingLocked();
            return new
            {
                paired = !string.IsNullOrEmpty(_identity.HostId),
                hostId = _identity.HostId,
                userId = _identity.UserId,
                hostname = string.IsNullOrWhiteSpace(_identity.Hostname) ? Environment.MachineName : _identity.Hostname,
                pairedAt = _identity.PairedAt,
                pairedDevicesCount = _identity.PairedDevices.Count,
                devices = _identity.PairedDevices.Select(d => new
                {
                    id = d.Id,
                    name = d.Name,
                    createdAt = d.CreatedAt,
                    lastUsedAt = d.LastUsedAt,
                    role = d.Role,
                    accountLabel = d.AccountLabel
                }).ToList(),
                guestCount = _identity.PairedDevices.Count(d => d.Role == PairedDeviceRoles.Guest),
                pendingApproval = _pendingApproval is null ? null : (object)new
                {
                    deviceName = _pendingApproval.DeviceName,
                    accountLabel = DescribeAccount(_pendingApproval.AccountLabel, _pendingApproval.AccountId),
                    expiresAt = _pendingApproval.ExpiresAtUtc.ToString("O")
                },
                activeCode = _activePairing?.Code ?? string.Empty,
                formattedCode = _activePairing is not null ? FormatPairingCode(_activePairing.Code) : string.Empty,
                expiresAt = _activePairing?.ExpiresAt ?? string.Empty,
                lastHeartbeatAt = _lastHeartbeatAt,
                lastHeartbeatError = _lastHeartbeatError
            };
        }
    }

    public async Task<object> StartPairingAsync(string deviceName = "Dispositivo Android")
    {
        var edge = GetEdgeEndpoint()
            ?? throw new InvalidOperationException("SUPABASE_URL não configurado no servidor.");

        var pendingDeviceToken = GenerateDeviceToken();
        var snap = _snapshotProvider();
        string hostSecret;
        lock (_lock) hostSecret = _identity.HostSecret;

        var payload = new
        {
            action = "create",
            hostname = Environment.MachineName,
            host_secret = hostSecret,
            pairing_device_token = pendingDeviceToken,
            local_secret = hostSecret,
            lan_ip = snap.LanIp ?? string.Empty,
            tailscale_ip = !string.IsNullOrWhiteSpace(snap.TailscaleIp) ? snap.TailscaleIp : DetectTailscaleIp(),
            port = snap.Port > 0 ? snap.Port : 3060,
            mac_address = snap.Mac ?? string.Empty,
            broadcast_ip = snap.BroadcastIp ?? string.Empty,
            os_version = $"Windows {Environment.OSVersion.Version}",
            app_version = snap.Version ?? string.Empty,
            tls_port = TlsPortOrNull(snap),
            tls_spki_sha256 = TlsPortOrNull(snap) is null ? null : snap.TlsSpkiSha256
        };

        using var doc = await PostEdgeAsync(edge.Url, edge.AnonKey, payload);
        var root = doc.RootElement;
        var code = root.TryGetProperty("code", out var cProp) ? cProp.GetString() : null;
        var pollToken = root.TryGetProperty("poll_token", out var pProp) ? pProp.GetString() : null;
        var expiresAt = root.TryGetProperty("expires_at", out var eProp) ? eProp.GetString() ?? string.Empty : string.Empty;

        if (string.IsNullOrWhiteSpace(code) || string.IsNullOrWhiteSpace(pollToken))
        {
            var errMsg = root.TryGetProperty("error", out var errProp) ? errProp.GetString() : null;
            throw new InvalidOperationException(errMsg ?? "Resposta inválida da Edge Function host-pairing.");
        }

        lock (_lock)
        {
            _activePairing = new ActivePairingSession
            {
                Code = code,
                PollToken = pollToken,
                PendingDeviceToken = pendingDeviceToken,
                PendingDeviceName = Truncate(string.IsNullOrWhiteSpace(deviceName) ? "Dispositivo Android" : deviceName, 80),
                ExpiresAt = expiresAt
            };
        }

        StopPolling();
        _pollTimer = new Timer(_ => _ = PollOnceAsync(), null, TimeSpan.FromSeconds(3), TimeSpan.FromSeconds(3));

        return new
        {
            code,
            formattedCode = FormatPairingCode(code),
            expiresAt,
            hostname = Environment.MachineName
        };
    }

    public void StartHeartbeatLoop()
    {
        StopHeartbeat();
        lock (_lock)
        {
            if (string.IsNullOrEmpty(_identity.HostId)) return;
            if (!_networkSubscribed)
            {
                System.Net.NetworkInformation.NetworkChange.NetworkAddressChanged += OnNetworkAddressChanged;
                _networkSubscribed = true;
            }
        }
        _ = SendHeartbeatOnceAsync();
        _heartbeatTimer = new Timer(_ => _ = SendHeartbeatOnceAsync(), null, DefaultHeartbeatInterval, DefaultHeartbeatInterval);
    }

    private void OnNetworkAddressChanged(object? sender, EventArgs e)
    {
        CheckNetworkAndTriggerIfChanged();
    }

    public bool CheckNetworkAndTriggerIfChanged()
    {
        var wol = WolService.DetectTarget();
        var currentLan = wol.LanIp ?? string.Empty;
        lock (_lock)
        {
            if (string.Equals(currentLan, _lastSentLanIp, StringComparison.Ordinal))
            {
                return false;
            }
        }
        RequestImmediateHeartbeat("network_changed");
        return true;
    }

    public void RequestImmediateHeartbeat(string reason = "event")
    {
        lock (_lock)
        {
            if (string.IsNullOrEmpty(_identity.HostId)) return;
            _debounceTimer?.Dispose();
            _debounceTimer = new Timer(_ => _ = SendHeartbeatOnceAsync(), null, HeartbeatDebounceInterval, Timeout.InfiniteTimeSpan);
        }
        _log?.Invoke($"[Pairing] Heartbeat imediato agendado ({reason})");
    }

    public async Task<bool> SendHeartbeatOnceAsync()
    {
        string hostId, hostSecret;
        lock (_lock)
        {
            hostId = _identity.HostId;
            hostSecret = _identity.HostSecret;
        }

        if (string.IsNullOrEmpty(hostId) || string.IsNullOrEmpty(hostSecret)) return false;
        var edge = GetEdgeEndpoint();
        if (edge is null) return false;

        var snap = _snapshotProvider();
        try
        {
            var payload = new
            {
                action = "heartbeat",
                host_id = hostId,
                host_secret = hostSecret,
                local_secret = hostSecret,
                lan_ip = snap.LanIp ?? string.Empty,
                tailscale_ip = !string.IsNullOrWhiteSpace(snap.TailscaleIp) ? snap.TailscaleIp : DetectTailscaleIp(),
                port = snap.Port > 0 ? snap.Port : 3060,
                mac_address = snap.Mac ?? string.Empty,
                broadcast_ip = snap.BroadcastIp ?? string.Empty,
                app_version = snap.Version ?? string.Empty,
                tls_port = TlsPortOrNull(snap),
                tls_spki_sha256 = TlsPortOrNull(snap) is null ? null : snap.TlsSpkiSha256
            };

            using var _ = await PostEdgeAsync(edge.Value.Url, edge.Value.AnonKey, payload);
            lock (_lock)
            {
                _lastHeartbeatAt = DateTime.UtcNow.ToString("O");
                _lastHeartbeatError = string.Empty;
            }
            return true;
        }
        catch (Exception ex)
        {
            lock (_lock) _lastHeartbeatError = ex.Message;
            return false;
        }
    }

    private async Task PollOnceAsync()
    {
        ActivePairingSession? session;
        lock (_lock) session = _activePairing;
        if (session is null)
        {
            StopPolling();
            return;
        }

        var edge = GetEdgeEndpoint();
        if (edge is null)
        {
            StopPolling();
            return;
        }

        try
        {
            using var doc = await PostEdgeAsync(edge.Value.Url, edge.Value.AnonKey, new
            {
                action = "poll",
                code = session.Code,
                poll_token = session.PollToken
            });

            var root = doc.RootElement;
            var status = root.TryGetProperty("status", out var sProp) ? sProp.GetString() : null;

            if (status == "claimed" && root.TryGetProperty("host_id", out var hProp) && !string.IsNullOrWhiteSpace(hProp.GetString()))
            {
                var nextHostId = hProp.GetString()!;
                var nextUserId = root.TryGetProperty("user_id", out var uProp) ? uProp.GetString() ?? string.Empty : string.Empty;
                // Nome/ID enviados pelo celular (migration 009); vínculos de apps antigos não trazem
                var devName = root.TryGetProperty("device_name", out var dProp) && dProp.ValueKind == JsonValueKind.String &&
                              PairedDeviceNames.Sanitize(dProp.GetString()).Length > 0
                    ? dProp.GetString()!
                    : session.PendingDeviceName;
                var installId = root.TryGetProperty("device_install_id", out var iProp) && iProp.ValueKind == JsonValueKind.String
                    ? iProp.GetString() ?? string.Empty
                    : string.Empty;

                var accountLabel = root.TryGetProperty("claimed_by_name", out var nProp) && nProp.ValueKind == JsonValueKind.String
                    ? nProp.GetString() ?? string.Empty
                    : string.Empty;

                StopPolling();
                var outcome = CompleteClaim(nextHostId, nextUserId, devName, accountLabel, HashToken(session.PendingDeviceToken), installId);
                if (outcome == ClaimOutcome.Paired)
                {
                    _log?.Invoke($"[Pairing] Dispositivo vinculado com sucesso! hostId={nextHostId}");
                    StartHeartbeatLoop();
                }
                else
                {
                    _log?.Invoke("[Pairing] Código usado por outra conta. Aguardando aprovação no PC.");
                }
            }
            else if (status is "expired" or "not_found")
            {
                lock (_lock) _activePairing = null;
                StopPolling();
            }
        }
        catch
        {
            // Tenta novamente no próximo ciclo
        }
    }

    /// <summary>
    /// Registra o resultado de um código usado no celular. Mesma conta (ou PC sem dono):
    /// adiciona o aparelho na hora. Outra conta: fica pendente até aprovação no PC.
    /// </summary>
    public ClaimOutcome CompleteClaim(string hostId, string userId, string deviceName, string accountLabel, string tokenHash, string? installId = null)
    {
        var sanitized = PairedDeviceNames.Sanitize(deviceName);
        var name = sanitized.Length > 0 ? sanitized : PairedDeviceNames.LegacyDefault;
        var install = NormalizeInstallId(installId);
        var cleanUser = (userId ?? string.Empty).Trim();

        lock (_lock)
        {
            if (_activePairing is not null && HashToken(_activePairing.PendingDeviceToken) == tokenHash)
                _activePairing = null;

            bool otherAccount = !string.IsNullOrEmpty(_identity.UserId) &&
                                !string.IsNullOrEmpty(cleanUser) &&
                                !string.Equals(_identity.UserId, cleanUser, StringComparison.Ordinal);

            if (otherAccount)
            {
                _pendingApproval = new PendingApproval
                {
                    HostId = hostId ?? string.Empty,
                    AccountId = cleanUser,
                    AccountLabel = PairedDeviceNames.Sanitize(accountLabel, MaxAccountLabelLength),
                    DeviceName = name,
                    InstallId = install,
                    TokenHash = tokenHash,
                    ExpiresAtUtc = DateTime.UtcNow.Add(PendingApprovalTimeout)
                };
                return ClaimOutcome.AwaitingApproval;
            }

            AddOrUpdateDeviceLocked(NewDevice(name, tokenHash, PairedDeviceRoles.Owner, cleanUser, accountLabel, install));
            _identity.HostId = hostId ?? string.Empty;
            _identity.UserId = cleanUser;
            _identity.Hostname = Environment.MachineName;
            _identity.PairedAt = DateTime.UtcNow.ToString("O");
            _identity = SaveIdentity(_identity, _identityFilePath);
            return ClaimOutcome.Paired;
        }
    }

    /// <summary>
    /// Decide um pedido pendente de outra conta: "guest" (acesso local, PC continua com o dono atual),
    /// "transfer" (a outra conta vira dona e os aparelhos antigos saem) ou "reject".
    /// </summary>
    public (bool Success, string Message) ResolvePendingApproval(string? decision)
    {
        var choice = (decision ?? string.Empty).Trim().ToLowerInvariant();
        bool transferred = false;
        string message;

        lock (_lock)
        {
            DropExpiredPendingLocked();
            var pending = _pendingApproval;
            if (pending is null) return (false, "Não há pedido de acesso pendente.");

            switch (choice)
            {
                case "guest":
                    AddOrUpdateDeviceLocked(NewDevice(pending.DeviceName, pending.TokenHash, PairedDeviceRoles.Guest, pending.AccountId, pending.AccountLabel, pending.InstallId));
                    _identity = SaveIdentity(_identity, _identityFilePath);
                    message = "Aparelho adicionado como convidado.";
                    break;

                case "transfer":
                    _identity.PairedDevices = new List<PairedDevice>
                    {
                        NewDevice(pending.DeviceName, pending.TokenHash, PairedDeviceRoles.Owner, pending.AccountId, pending.AccountLabel, pending.InstallId)
                    };
                    _identity.HostId = pending.HostId;
                    _identity.UserId = pending.AccountId;
                    _identity.Hostname = Environment.MachineName;
                    _identity.PairedAt = DateTime.UtcNow.ToString("O");
                    _identity = SaveIdentity(_identity, _identityFilePath);
                    transferred = true;
                    message = "PC transferido para a nova conta.";
                    break;

                case "reject":
                    message = "Pedido de acesso recusado.";
                    break;

                default:
                    return (false, "Decisão inválida.");
            }

            _pendingApproval = null;
        }

        _log?.Invoke($"[Pairing] Pedido de outra conta: {choice}.");
        if (transferred)
        {
            RaiseDevicesChanged();
            StartHeartbeatLoop();
        }
        return (true, message);
    }

    private static string NormalizeInstallId(string? raw)
        => Guid.TryParse((raw ?? string.Empty).Trim(), out var g) ? g.ToString("D") : string.Empty;

    /// <summary>
    /// Mesmo celular (mesmo ID de instalação) da mesma conta pareando de novo: troca o token e
    /// atualiza nome/papel na linha existente (mantém Id e data de vínculo) em vez de duplicar.
    /// Vínculos antigos (sem ID de instalação) nunca são mesclados.
    /// </summary>
    private void AddOrUpdateDeviceLocked(PairedDevice incoming)
    {
        var existing = string.IsNullOrEmpty(incoming.InstallId)
            ? null
            : _identity.PairedDevices.FirstOrDefault(d =>
                string.Equals(d.InstallId, incoming.InstallId, StringComparison.OrdinalIgnoreCase) &&
                string.Equals(d.AccountId, incoming.AccountId, StringComparison.Ordinal));

        if (existing is null)
        {
            _identity.PairedDevices.Add(incoming);
            return;
        }

        existing.TokenHash = incoming.TokenHash;
        existing.Name = incoming.Name;
        existing.Role = incoming.Role;
        existing.AccountLabel = incoming.AccountLabel;
        existing.LastUsedAt = DateTime.UtcNow.ToString("O");
    }

    /// <summary>
    /// O próprio celular (autenticado pelo token) informa o nome atual. Salva só se mudou.
    /// Retorna (encontrado, alterado).
    /// </summary>
    public (bool Found, bool Changed) UpdateDeviceName(string? deviceToken, string? deviceName)
    {
        var clean = PairedDeviceNames.Sanitize(deviceName);
        if (string.IsNullOrWhiteSpace(deviceToken) || clean.Length == 0) return (false, false);
        var hash = HashToken(deviceToken.Trim());

        lock (_lock)
        {
            var dev = _identity.PairedDevices.FirstOrDefault(d => HashEquals(hash, d.TokenHash));
            if (dev is null) return (false, false);
            if (string.Equals(dev.Name, clean, StringComparison.Ordinal)) return (true, false);
            dev.Name = clean;
            _identity = SaveIdentity(_identity, _identityFilePath);
            return (true, true);
        }
    }

    private static PairedDevice NewDevice(string name, string tokenHash, string role, string accountId, string? accountLabel, string? installId = null) => new()
    {
        Id = Guid.NewGuid().ToString(),
        Name = Truncate(name, 80),
        TokenHash = tokenHash,
        CreatedAt = DateTime.UtcNow.ToString("O"),
        LastUsedAt = string.Empty,
        Role = role,
        AccountId = accountId ?? string.Empty,
        AccountLabel = PairedDeviceNames.Sanitize(accountLabel, MaxAccountLabelLength),
        InstallId = NormalizeInstallId(installId)
    };

    private static string DescribeAccount(string label, string accountId)
    {
        if (!string.IsNullOrWhiteSpace(label)) return label;
        var id = (accountId ?? string.Empty).Replace("-", "");
        return id.Length >= 8 ? $"Conta {id[..4]}…{id[^4..]}" : "Outra conta";
    }

    private (string Url, string AnonKey)? GetEdgeEndpoint()
    {
        var (url, key) = _configProvider();
        var cleanUrl = (string.IsNullOrWhiteSpace(url) ? HostConfigService.DefaultSupabaseUrl : url).Trim().TrimEnd('/');
        var cleanKey = (string.IsNullOrWhiteSpace(key) ? HostConfigService.DefaultSupabaseAnonKey : key).Trim();
        if (string.IsNullOrWhiteSpace(cleanUrl)) return null;
        return ($"{cleanUrl}/functions/v1/host-pairing", cleanKey);
    }

    private async Task<JsonDocument> PostEdgeAsync(string url, string anonKey, object body)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = JsonContent.Create(body)
        };
        if (!string.IsNullOrWhiteSpace(anonKey))
        {
            req.Headers.Add("apikey", anonKey);
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", anonKey);
        }

        using var resp = await _http.SendAsync(req);
        var text = await resp.Content.ReadAsStringAsync();
        if (!resp.IsSuccessStatusCode)
            throw new HttpRequestException($"HTTP {(int)resp.StatusCode}: {text}");

        return JsonDocument.Parse(string.IsNullOrWhiteSpace(text) ? "{}" : text);
    }

    public void StopPolling()
    {
        _pollTimer?.Dispose();
        _pollTimer = null;
    }

    public void StopHeartbeat()
    {
        _heartbeatTimer?.Dispose();
        _heartbeatTimer = null;
    }

    public void Dispose()
    {
        StopPolling();
        StopHeartbeat();
    }

    private static string Truncate(string s, int max) => s.Length <= max ? s : s[..max];
}
