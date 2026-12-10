using System.Collections.Concurrent;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using GameLauncher.Core.Models;

namespace GameLauncher.Core.Services;

/// <summary>
/// Scanner de pasta de jogos, parsing de localconfig.vdf da Steam, formatação/importação de playtime,
/// lançamento de jogos e monitoramento de processos ativos + registro de sessões no SQLite.
/// </summary>
public sealed class GameLibraryService
{
    private readonly DatabaseService _db;
    private readonly HostConfigService _config;
    private readonly GenreAndCoverService _genreCover;
    private readonly SystemCommandDispatcher _sys;

    private readonly ConcurrentDictionary<long, ActiveGameState> _activeGames = new();
    private readonly ConcurrentDictionary<long, DateTime> _activeStartUtc = new();

    public event Action<List<ActiveGameState>>? ActiveGamesChanged;

    /// <summary>Tempo de jogo de um jogo mudou (fim de sessão) — usado para sincronizar com a nuvem.</summary>
    public event Action<long>? PlaytimeChanged;

    public GameLibraryService(
        DatabaseService db,
        HostConfigService config,
        GenreAndCoverService genreCover,
        SystemCommandDispatcher sys)
    {
        _db = db;
        _config = config;
        _genreCover = genreCover;
        _sys = sys;
    }

    public List<ActiveGameState> GetActiveGamesSnapshot()
    {
        var now = DateTime.UtcNow;
        var list = new List<ActiveGameState>();
        foreach (var kv in _activeGames)
        {
            var g = kv.Value;
            long elapsed = _activeStartUtc.TryGetValue(kv.Key, out var start)
                ? Math.Max(0, (long)(now - start).TotalSeconds)
                : g.ElapsedSeconds;
            list.Add(new ActiveGameState
            {
                GameId = g.GameId,
                Name = g.Name,
                Cover = g.Cover,
                StartedAt = g.StartedAt,
                ElapsedSeconds = elapsed,
                Pid = g.Pid,
                ProcessName = g.ProcessName,
                SteamId = g.SteamId
            });
        }
        return list;
    }

    public async Task<List<GameRecord>> RefreshLibraryAsync(bool allowNetwork = true)
    {
        var folder = _config.GameFolder;
        if (!string.IsNullOrWhiteSpace(folder) && Directory.Exists(folder))
        {
            var allowedExts = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { ".lnk", ".url", ".exe" };
            foreach (var file in Directory.EnumerateFiles(folder, "*", SearchOption.TopDirectoryOnly))
            {
                var ext = Path.GetExtension(file);
                if (!allowedExts.Contains(ext)) continue;

                var name = Path.GetFileNameWithoutExtension(file);
                string? resolvedExe = null;
                string? steamId = null;
                string? iconSource = null;

                if (ext.Equals(".url", StringComparison.OrdinalIgnoreCase))
                {
                    var (urlSteamId, urlIcon) = ParseInternetShortcut(file);
                    steamId = urlSteamId;
                    iconSource = urlIcon;
                }
                else if (ext.Equals(".lnk", StringComparison.OrdinalIgnoreCase))
                {
                    var sc = NativeSystemControl.ResolveShortcut(file);
                    if (sc is not null)
                    {
                        if (!string.IsNullOrWhiteSpace(sc.Target))
                        {
                            resolvedExe = Path.GetFileName(sc.Target);
                            iconSource = !string.IsNullOrWhiteSpace(sc.Icon) ? sc.Icon : sc.Target;
                        }
                        var m = Regex.Match(sc.Target + " " + sc.Args, @"steam://rungameid/(\d+)|-applaunch\s+(\d+)", RegexOptions.IgnoreCase);
                        if (m.Success) steamId = !string.IsNullOrEmpty(m.Groups[1].Value) ? m.Groups[1].Value : m.Groups[2].Value;
                    }
                }
                else if (ext.Equals(".exe", StringComparison.OrdinalIgnoreCase))
                {
                    resolvedExe = Path.GetFileName(file);
                    iconSource = file;
                }

                var existing = await _db.GetGameByPathAsync(file);
                var cover = existing?.Cover;

                if (string.IsNullOrWhiteSpace(cover) && !string.IsNullOrWhiteSpace(steamId))
                {
                    cover = $"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{steamId}/library_600x900_2x.jpg";
                }
                if (string.IsNullOrWhiteSpace(cover) && !string.IsNullOrWhiteSpace(iconSource))
                {
                    var iconName = $"{GenreAndCoverService.SanitizeCoverName(name)}-icon.png";
                    var iconOut = Path.Combine(_config.Paths.CoversDir, iconName);
                    if (File.Exists(iconOut) || NativeSystemControl.ExtractIconToPng(iconSource, iconOut))
                        cover = $"/covers/{iconName}";
                }

                var genre = existing?.Genre;
                if (string.IsNullOrWhiteSpace(genre))
                    genre = await _genreCover.DetectGameGenreAsync(name, name, resolvedExe, steamId, allowNetwork);

                await _db.UpsertScannedGameAsync(name, file, ext.ToLowerInvariant(), resolvedExe, steamId, cover, genre);
            }
        }

        return await _db.GetAllGamesAsync();
    }

    public async Task<(bool Success, string Message, ActiveGameState? Active)> LaunchGameAsync(long gameId)
    {
        var game = await _db.GetGameByIdAsync(gameId);
        if (game is null) return (false, "Jogo não encontrado.", null);

        string target = game.Path;
        string? workingDir = null;
        string? args = null;

        if (game.Extension?.Equals(".url", StringComparison.OrdinalIgnoreCase) == true)
        {
            if (!string.IsNullOrWhiteSpace(game.SteamId))
                target = $"steam://rungameid/{game.SteamId}";
        }
        else if (game.Extension?.Equals(".lnk", StringComparison.OrdinalIgnoreCase) == true)
        {
            var sc = NativeSystemControl.ResolveShortcut(game.Path);
            if (sc is not null && !string.IsNullOrWhiteSpace(sc.Target))
            {
                target = sc.Target;
                workingDir = sc.WorkingDir;
                args = sc.Args;
            }
        }

        bool launched = await _sys.LaunchAsync(target, workingDir, args);
        if (!launched)
            return (false, $"Não foi possível iniciar o jogo {game.CustomName ?? game.Name}.", null);

        var now = DateTime.UtcNow;
        var nowIso = now.ToString("O");
        await _db.ExecuteAsync(
            "UPDATE games SET play_count = COALESCE(play_count, 0) + 1, last_played = $lp WHERE id = $id",
            ("$lp", nowIso),
            ("$id", game.Id));

        var state = new ActiveGameState
        {
            GameId = game.Id,
            Name = game.CustomName ?? game.Name,
            Cover = game.Cover,
            StartedAt = nowIso,
            ElapsedSeconds = 0,
            ProcessName = game.ResolvedExe,
            SteamId = game.SteamId
        };

        _activeGames[game.Id] = state;
        _activeStartUtc[game.Id] = now;
        ActiveGamesChanged?.Invoke(GetActiveGamesSnapshot());

        return (true, $"Iniciando {state.Name}...", state);
    }

    public async Task<object?> FinishActiveGameSessionAsync(long gameId)
    {
        if (!_activeGames.TryRemove(gameId, out var state))
            return null;

        _activeStartUtc.TryRemove(gameId, out var startedUtc);
        var endedUtc = DateTime.UtcNow;
        long durationSec = startedUtc != default
            ? Math.Max(0, (long)(endedUtc - startedUtc).TotalSeconds)
            : 0;

        if (durationSec > 0)
        {
            await _db.ExecuteAsync(
                "UPDATE games SET play_time = COALESCE(play_time, 0) + $dur, last_played = $lp, playtime_dirty = 1 WHERE id = $id",
                ("$dur", durationSec),
                ("$lp", endedUtc.ToString("O")),
                ("$id", gameId));

            await _db.ExecuteInsertAsync(
                "INSERT INTO sessions (game_id, started_at, ended_at, duration) VALUES ($gid, $s, $e, $d)",
                ("$gid", gameId),
                ("$s", state.StartedAt),
                ("$e", endedUtc.ToString("O")),
                ("$d", durationSec));
        }

        ActiveGamesChanged?.Invoke(GetActiveGamesSnapshot());
        if (durationSec > 0) PlaytimeChanged?.Invoke(gameId);
        return new { gameId, name = state.Name, duration = durationSec };
    }

    public async Task<object> CloseGameAsync(long? id = null)
    {
        ActiveGameState? current = null;
        if (id.HasValue && _activeGames.TryGetValue(id.Value, out var found))
            current = found;
        else
            current = _activeGames.Values.FirstOrDefault();

        bool killedTarget = false;
        if (current is not null)
        {
            if (current.Pid is > 4)
            {
                NativeSystemControl.KillPid(current.Pid.Value);
                killedTarget = true;
            }
            if (!string.IsNullOrWhiteSpace(current.ProcessName))
            {
                var lower = current.ProcessName.Trim().ToLowerInvariant();
                if (!NativeSystemControl.ProtectedSystemExes.Contains(lower))
                {
                    if (NativeSystemControl.KillByExeName(current.ProcessName))
                        killedTarget = true;
                }
            }
        }

        if (!killedTarget)
            await _sys.KillForegroundAsync();

        object? closed = current is not null ? await FinishActiveGameSessionAsync(current.GameId) : null;
        return new
        {
            success = true,
            message = current is not null ? $"Jogo {current.Name} encerrado." : "Processo em primeiro plano encerrado.",
            closed,
            activeGames = GetActiveGamesSnapshot()
        };
    }

    public async Task PollRunningGamesAsync()
    {
        if (_activeGames.IsEmpty) return;

        var runningProcs = NativeSystemControl.ListProcesses();
        var runningSteamApp = await _sys.GetSteamRunningAppIdAsync();
        bool changed = false;

        foreach (var kv in _activeGames.ToArray())
        {
            var g = kv.Value;
            if (_activeStartUtc.TryGetValue(kv.Key, out var startUtc) && (DateTime.UtcNow - startUtc).TotalSeconds < 20)
                continue; // período de graça para inicialização do jogo

            bool stillRunning = false;
            if (!string.IsNullOrWhiteSpace(g.SteamId) && string.Equals(g.SteamId, runningSteamApp, StringComparison.Ordinal))
            {
                stillRunning = true;
            }
            else if (!string.IsNullOrWhiteSpace(g.ProcessName))
            {
                var match = runningProcs.FirstOrDefault(p => p.ExeName.Equals(g.ProcessName, StringComparison.OrdinalIgnoreCase));
                if (match.Pid > 0)
                {
                    g.Pid = match.Pid;
                    stillRunning = true;
                }
            }

            if (!stillRunning && (!string.IsNullOrWhiteSpace(g.SteamId) || !string.IsNullOrWhiteSpace(g.ProcessName)))
            {
                await FinishActiveGameSessionAsync(kv.Key);
                changed = true;
            }
        }

        if (changed)
            ActiveGamesChanged?.Invoke(GetActiveGamesSnapshot());
    }

    // ===== Pure Parsing & Duration Utilities =====
    public static Dictionary<string, (int PlaytimeMinutes, long LastPlayedUnix)> ParseSteamAppsPlaytime(string? vdfContent)
    {
        var result = new Dictionary<string, (int, long)>(StringComparer.Ordinal);
        var keyStack = new Stack<string>();
        string? pendingKey = null;

        foreach (var rawLine in (vdfContent ?? string.Empty).Split(new[] { "\r\n", "\n" }, StringSplitOptions.None))
        {
            var line = rawLine.Trim();
            if (string.IsNullOrEmpty(line) || line.StartsWith("//")) continue;

            if (line == "{") { keyStack.Push(pendingKey ?? string.Empty); pendingKey = null; continue; }
            if (line == "}") { if (keyStack.Count > 0) keyStack.Pop(); pendingKey = null; continue; }

            var kv = Regex.Match(line, @"^""([^""]+)""\s+""([^""]*)""$");
            if (kv.Success)
            {
                var k = kv.Groups[1].Value.ToLowerInvariant();
                var v = kv.Groups[2].Value;
                var stackArr = keyStack.ToArray(); // top at 0
                var parent = stackArr.Length > 0 ? stackArr[0] : string.Empty;
                var grandParent = stackArr.Length > 1 ? stackArr[1].ToLowerInvariant() : string.Empty;

                if (grandParent == "apps" && Regex.IsMatch(parent, @"^\d+$"))
                {
                    result.TryGetValue(parent, out var entry);
                    if (k == "playtime" && int.TryParse(v, out int mins))
                        entry.Item1 = Math.Max(entry.Item1, mins);
                    else if (k == "lastplayed" && long.TryParse(v, out long lp))
                        entry.Item2 = Math.Max(entry.Item2, lp);
                    result[parent] = entry;
                }
                pendingKey = null;
                continue;
            }

            var keyOnly = Regex.Match(line, @"^""([^""]+)""$");
            if (keyOnly.Success) pendingKey = keyOnly.Groups[1].Value;
        }
        return result;
    }

    public static string FormatDurationText(long seconds)
    {
        long total = Math.Max(0, seconds);
        if (total == 0) return "0m";
        if (total < 60) return $"{total}s";
        long hrs = total / 3600;
        long mins = (total % 3600) / 60;
        if (hrs > 0) return mins > 0 ? $"{hrs}h {mins}m" : $"{hrs}h";
        return $"{mins}m";
    }

    public static long? ParseHumanDuration(string? val)
    {
        if (string.IsNullOrWhiteSpace(val)) return null;
        var trimmed = val.Trim().ToLowerInvariant();
        if (trimmed.Length > 64) trimmed = trimmed[..64];

        if (!trimmed.Contains(' ') && long.TryParse(trimmed, out long direct))
            return Math.Max(0, direct);

        // Formato "HH:MMh" / "HH:MM" (horas sem limite, minutos 0-59)
        var clock = Regex.Match(trimmed, @"^(\d{1,6})\s*:\s*([0-5]?\d)\s*h?$");
        if (clock.Success)
            return long.Parse(clock.Groups[1].Value, CultureInfo.InvariantCulture) * 3600
                 + long.Parse(clock.Groups[2].Value, CultureInfo.InvariantCulture) * 60;
        if (trimmed.Contains(':')) return null;

        long total = 0;
        bool matched = false;
        var numBuf = new StringBuilder();

        for (int i = 0; i < trimmed.Length; i++)
        {
            char ch = trimmed[i];
            if ((ch >= '0' && ch <= '9') || ch is '.' or ',')
            {
                numBuf.Append(ch == ',' ? '.' : ch);
                continue;
            }
            if (ch == ' ') continue;

            if (numBuf.Length > 0)
            {
                if (double.TryParse(numBuf.ToString(), NumberStyles.Float, CultureInfo.InvariantCulture, out double parsed))
                {
                    if (ch == 'h') { total += (long)Math.Round(parsed * 3600); matched = true; }
                    else if (ch == 'm' && (i + 1 >= trimmed.Length || trimmed[i + 1] != 's')) { total += (long)Math.Round(parsed * 60); matched = true; }
                    else if (ch == 's') { total += (long)Math.Round(parsed); matched = true; }
                }
                numBuf.Clear();
            }
        }
        return matched ? Math.Max(0, total) : null;
    }

    private static (string? SteamId, string? IconFile) ParseInternetShortcut(string urlFile)
    {
        string? steamId = null;
        string? iconFile = null;
        try
        {
            foreach (var line in File.ReadAllLines(urlFile))
            {
                if (line.StartsWith("URL=", StringComparison.OrdinalIgnoreCase))
                {
                    var m = Regex.Match(line, @"steam://rungameid/(\d+)", RegexOptions.IgnoreCase);
                    if (m.Success) steamId = m.Groups[1].Value;
                }
                else if (line.StartsWith("IconFile=", StringComparison.OrdinalIgnoreCase))
                {
                    iconFile = line[9..].Trim();
                }
            }
        }
        catch { }
        return (steamId, iconFile);
    }
}
