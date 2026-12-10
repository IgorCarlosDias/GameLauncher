using System.Globalization;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using GameLauncher.Core.Models;

namespace GameLauncher.Core.Services;

/// <summary>
/// Regra de merge do tempo de jogo local × nuvem (espelho exato de
/// supabase/migrations/008_local_game_playtime.sql → merge_local_game_playtime):
/// 1. A edição manual mais recente define a base (pode até diminuir o tempo).
/// 2. Valor baseado numa edição manual mais antiga é descartado.
/// 3. Mesma base: vence o maior tempo (sessões só somam; snapshot antigo nunca apaga tempo).
/// </summary>
public static class PlaytimeMerge
{
    public readonly record struct State(long Seconds, DateTimeOffset? ManualAt, DateTimeOffset? LastPlayedAt);

    public static State Merge(State current, State incoming)
    {
        long seconds;
        DateTimeOffset? manual;
        if (incoming.ManualAt is { } im && (current.ManualAt is null || im > current.ManualAt.Value))
        {
            seconds = incoming.Seconds;
            manual = im;
        }
        else if (current.ManualAt is { } cm && (incoming.ManualAt is null || incoming.ManualAt.Value < cm))
        {
            seconds = current.Seconds;
            manual = cm;
        }
        else
        {
            seconds = Math.Max(current.Seconds, incoming.Seconds);
            manual = current.ManualAt;
        }

        DateTimeOffset? last = incoming.LastPlayedAt is null ? current.LastPlayedAt
            : current.LastPlayedAt is null ? incoming.LastPlayedAt
            : (incoming.LastPlayedAt > current.LastPlayedAt ? incoming.LastPlayedAt : current.LastPlayedAt);

        return new State(Math.Max(0, seconds), manual, last);
    }

    /// <summary>
    /// Identificador estável do jogo na conta: nome original do atalho, normalizado
    /// (sem acento de caixa/espaços extras). Não usa caminho: sobrevive a reinstalação e troca de pasta.
    /// </summary>
    public static string BuildGameKey(string? originalName)
    {
        var name = Regex.Replace((originalName ?? string.Empty).Trim(), @"\s+", " ").ToLowerInvariant();
        if (name.Length == 0) return string.Empty;
        var key = "name:" + name;
        return key.Length > 200 ? key[..200] : key;
    }

    public static DateTimeOffset? ParseIso(string? value)
        => DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var d)
            ? d
            : null;

    public static string? ToIso(DateTimeOffset? value) => value?.UtcDateTime.ToString("O", CultureInfo.InvariantCulture);
}

/// <summary>
/// Sincroniza o tempo de jogo dos jogos locais (não Steam) com a conta do usuário no Supabase
/// (Edge Function host-sync → action sync_local_playtime).
///
/// - O SQLite continua sendo a fonte de leitura/escrita do app (funciona offline).
/// - Linhas alteradas localmente ficam com playtime_dirty = 1 até a nuvem confirmar.
/// - Cada sincronização envia as linhas pendentes e recebe o estado final da conta, que é
///   mesclado de volta no SQLite (hidratação de reinstalação / novo pareamento).
/// - Disparos: edição manual, fim de sessão e importação (debounce de 5 s), inicialização,
///   abertura da biblioteca no app (limitada a 1/min) e a cada 30 min; falhas usam backoff.
/// - Nunca lança para quem chamou e nunca bloqueia PUT /games/{id}.
/// </summary>
public sealed class PlaytimeCloudSyncService : IDisposable
{
    public static readonly TimeSpan DebounceDelay = TimeSpan.FromSeconds(5);
    public static readonly TimeSpan PeriodicInterval = TimeSpan.FromMinutes(30);
    public static readonly TimeSpan AppTriggerMinInterval = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan MaxBackoff = TimeSpan.FromMinutes(30);
    private const int MaxRowsPerRequest = 500;

    public sealed record SyncResult(bool Ok, int Sent, int Changed, string? Error, bool Skipped = false);

    private readonly DatabaseService _db;
    private readonly Func<(string HostId, string HostSecret)> _identityProvider;
    private readonly Func<(string SupabaseUrl, string SupabaseKey)> _configProvider;
    private readonly HttpClient _http;
    private readonly Action<string>? _log;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly SemaphoreSlim _signal = new(0, int.MaxValue);
    private readonly object _lock = new();

    private Timer? _debounceTimer;
    private DateTime _lastSuccessUtc = DateTime.MinValue;
    private DateTime _lastAppTriggerUtc = DateTime.MinValue;
    private string? _lastError;
    private int _consecutiveFailures;

    public PlaytimeCloudSyncService(
        DatabaseService db,
        Func<(string HostId, string HostSecret)> identityProvider,
        Func<(string SupabaseUrl, string SupabaseKey)> configProvider,
        HttpClient? httpClient = null,
        Action<string>? log = null)
    {
        _db = db;
        _identityProvider = identityProvider;
        _configProvider = configProvider;
        _http = httpClient ?? new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        _log = log;
    }

    /// <summary>Jogo cujo tempo é sincronizado por aqui (atalhos Steam ficam com a sincronização Steam).</summary>
    public static bool IsLocalGame(GameRecord g)
        => !string.Equals(g.Extension, ".url", StringComparison.OrdinalIgnoreCase)
           && PlaytimeMerge.BuildGameKey(g.Name).Length > 0;

    /// <summary>Agenda uma sincronização em 5 s (várias chamadas seguidas viram uma só).</summary>
    public void RequestSync(string reason = "event")
    {
        lock (_lock)
        {
            _debounceTimer?.Dispose();
            _debounceTimer = new Timer(_ => SignalLoop(), null, DebounceDelay, Timeout.InfiniteTimeSpan);
        }
        _log?.Invoke($"[PlaytimeSync] Sincronização agendada ({reason})");
    }

    private void SignalLoop()
    {
        try { _signal.Release(); } catch (ObjectDisposedException) { }
    }

    /// <summary>Loop de fundo: espera um sinal, o intervalo periódico ou o backoff e sincroniza.</summary>
    public async Task RunAsync(CancellationToken ct)
    {
        SignalLoop(); // sincroniza logo ao iniciar (hidrata o SQLite após reinstalação)
        var wait = PeriodicInterval;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await _signal.WaitAsync(wait, ct);
                while (_signal.CurrentCount > 0) await _signal.WaitAsync(ct); // agrupa sinais
            }
            catch (OperationCanceledException) { break; }

            var result = await SyncOnceAsync(ct);
            if (result.Ok || result.Skipped)
            {
                wait = PeriodicInterval;
            }
            else
            {
                var backoff = TimeSpan.FromSeconds(30 * Math.Pow(2, Math.Min(6, _consecutiveFailures - 1)));
                wait = backoff > MaxBackoff ? MaxBackoff : backoff;
            }
        }
    }

    /// <summary>
    /// Disparado pelo app ao abrir a biblioteca. Limitado a 1/min quando não há pendências,
    /// para não gerar tráfego a cada troca de tela.
    /// </summary>
    public async Task<SyncResult> SyncFromAppAsync(TimeSpan maxWait)
    {
        int pending = await CountPendingAsync();
        lock (_lock)
        {
            if (pending == 0 && DateTime.UtcNow - _lastAppTriggerUtc < AppTriggerMinInterval)
                return new SyncResult(true, 0, 0, null, Skipped: true);
            _lastAppTriggerUtc = DateTime.UtcNow;
        }
        // A sincronização segue em segundo plano se a nuvem demorar; o app só deixa de esperar.
        var task = SyncOnceAsync(CancellationToken.None);
        try
        {
            return await task.WaitAsync(maxWait);
        }
        catch (TimeoutException)
        {
            return new SyncResult(false, 0, 0, "Nuvem lenta; sincronização continua em segundo plano", Skipped: true);
        }
    }

    public async Task<object> GetStatusAsync()
    {
        var (hostId, _) = _identityProvider();
        int pending = await CountPendingAsync();
        lock (_lock)
        {
            return new
            {
                paired = !string.IsNullOrWhiteSpace(hostId),
                pending,
                lastSyncAt = _lastSuccessUtc == DateTime.MinValue ? null : _lastSuccessUtc.ToString("O"),
                lastError = _lastError
            };
        }
    }

    private async Task<int> CountPendingAsync()
    {
        try
        {
            var games = await _db.GetAllGamesAsync();
            return games.Count(g => IsLocalGame(g) && g.PlaytimeDirty == 1);
        }
        catch
        {
            return 0;
        }
    }

    public async Task<SyncResult> SyncOnceAsync(CancellationToken ct = default)
    {
        var (hostId, hostSecret) = _identityProvider();
        if (string.IsNullOrWhiteSpace(hostId) || string.IsNullOrWhiteSpace(hostSecret))
            return new SyncResult(false, 0, 0, "PC não pareado com uma conta", Skipped: true);

        var (url, key) = _configProvider();
        var cleanUrl = (string.IsNullOrWhiteSpace(url) ? HostConfigService.DefaultSupabaseUrl : url).Trim().TrimEnd('/');
        var cleanKey = (string.IsNullOrWhiteSpace(key) ? HostConfigService.DefaultSupabaseAnonKey : key).Trim();
        if (string.IsNullOrWhiteSpace(cleanUrl))
            return new SyncResult(false, 0, 0, "Supabase não configurado", Skipped: true);

        await _gate.WaitAsync(ct);
        try
        {
            var games = (await _db.GetAllGamesAsync()).Where(IsLocalGame).ToList();

            // Snapshot do que foi enviado (para só limpar a pendência se nada mudou durante a requisição)
            var sent = games
                .Where(g => g.PlaytimeDirty == 1)
                .GroupBy(g => PlaytimeMerge.BuildGameKey(g.Name))
                .Select(grp => grp.OrderByDescending(g => g.PlayTime).First())
                .Take(MaxRowsPerRequest)
                .ToList();

            var rows = sent.Select(g => new
            {
                game_key = PlaytimeMerge.BuildGameKey(g.Name),
                name = g.Name,
                playtime_seconds = Math.Max(0, g.PlayTime),
                last_played_at = PlaytimeMerge.ToIso(PlaytimeMerge.ParseIso(g.LastPlayed)),
                manual_edit_at = PlaytimeMerge.ToIso(PlaytimeMerge.ParseIso(g.PlaytimeManualAt))
            }).ToList();

            using var req = new HttpRequestMessage(HttpMethod.Post, $"{cleanUrl}/functions/v1/host-sync")
            {
                Content = JsonContent.Create(new
                {
                    action = "sync_local_playtime",
                    host_id = hostId,
                    host_secret = hostSecret,
                    rows
                })
            };
            if (!string.IsNullOrWhiteSpace(cleanKey))
            {
                req.Headers.Add("apikey", cleanKey);
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", cleanKey);
            }

            using var resp = await _http.SendAsync(req, ct);
            var text = await resp.Content.ReadAsStringAsync(ct);
            if (!resp.IsSuccessStatusCode)
                throw new HttpRequestException($"HTTP {(int)resp.StatusCode}: {Truncate(text, 200)}");

            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(text) ? "{}" : text);
            var cloud = new Dictionary<string, PlaytimeMerge.State>(StringComparer.Ordinal);
            if (doc.RootElement.TryGetProperty("rows", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var el in arr.EnumerateArray())
                {
                    var k = el.TryGetProperty("game_key", out var kp) && kp.ValueKind == JsonValueKind.String ? kp.GetString() : null;
                    if (string.IsNullOrEmpty(k)) continue;
                    long secs = el.TryGetProperty("playtime_seconds", out var sp) && sp.ValueKind == JsonValueKind.Number && sp.TryGetInt64(out var s) ? s : 0;
                    cloud[k] = new PlaytimeMerge.State(
                        Math.Max(0, secs),
                        PlaytimeMerge.ParseIso(GetStr(el, "manual_edit_at")),
                        PlaytimeMerge.ParseIso(GetStr(el, "last_played_at")));
                }
            }

            int changed = await ApplyCloudStateAsync(games, cloud);

            lock (_lock)
            {
                _lastSuccessUtc = DateTime.UtcNow;
                _lastError = null;
                _consecutiveFailures = 0;
            }
            if (rows.Count > 0 || changed > 0)
                _log?.Invoke($"[PlaytimeSync] Enviados {rows.Count}, atualizados localmente {changed}.");
            return new SyncResult(true, rows.Count, changed, null);
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            lock (_lock)
            {
                _lastError = ex.Message;
                _consecutiveFailures++;
            }
            _log?.Invoke($"[PlaytimeSync] Falha (mantém pendências locais): {ex.Message}");
            return new SyncResult(false, 0, 0, ex.Message);
        }
        finally
        {
            _gate.Release();
        }
    }

    /// <summary>
    /// Mescla o estado da nuvem no SQLite. Escrita otimista: só altera a linha se ela ainda está
    /// como foi lida (uma sessão encerrada no meio da requisição nunca é sobrescrita).
    /// </summary>
    private async Task<int> ApplyCloudStateAsync(List<GameRecord> games, Dictionary<string, PlaytimeMerge.State> cloud)
    {
        int changed = 0;
        var nowIso = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture);
        foreach (var g in games)
        {
            var key = PlaytimeMerge.BuildGameKey(g.Name);
            if (!cloud.TryGetValue(key, out var remote)) continue; // ainda não está na conta: segue pendente

            var local = new PlaytimeMerge.State(
                Math.Max(0, g.PlayTime),
                PlaytimeMerge.ParseIso(g.PlaytimeManualAt),
                PlaytimeMerge.ParseIso(g.LastPlayed));
            var merged = PlaytimeMerge.Merge(local, remote);
            bool equalsCloud = merged.Seconds == remote.Seconds && merged.ManualAt == remote.ManualAt;
            bool localChanged = merged.Seconds != local.Seconds || merged.ManualAt != local.ManualAt;

            var rowsAffected = await _db.ExecuteAsync("""
                UPDATE games
                SET play_time = $pt,
                    playtime_manual_at = $pm,
                    last_played = COALESCE($lp, last_played),
                    playtime_dirty = $dirty,
                    playtime_synced_at = $now
                WHERE id = $id
                  AND COALESCE(play_time, 0) = $oldPt
                  AND COALESCE(playtime_manual_at, '') = $oldPm
                """,
                ("$pt", merged.Seconds),
                ("$pm", PlaytimeMerge.ToIso(merged.ManualAt)),
                ("$lp", localChanged ? PlaytimeMerge.ToIso(merged.LastPlayedAt) : null),
                ("$dirty", equalsCloud ? 0 : 1),
                ("$now", nowIso),
                ("$id", g.Id),
                ("$oldPt", g.PlayTime),
                ("$oldPm", g.PlaytimeManualAt ?? string.Empty));

            if (rowsAffected > 0 && localChanged) changed++;
        }
        return changed;
    }

    private static string? GetStr(JsonElement el, string prop)
        => el.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    private static string Truncate(string s, int max) => s.Length <= max ? s : s[..max];

    public void Dispose()
    {
        lock (_lock)
        {
            _debounceTimer?.Dispose();
            _debounceTimer = null;
        }
    }
}
