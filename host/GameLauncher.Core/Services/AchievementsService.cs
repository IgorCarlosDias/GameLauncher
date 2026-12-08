using System.Buffers.Binary;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using GameLauncher.Core.Models;
using Microsoft.Win32;

namespace GameLauncher.Core.Services;

public sealed record ParsedAchievementState(int Achieved, long UnlockTime);

/// <summary>
/// Decodificadores puros (VDF binário, INI e JSON de emuladores), detecção local de conta Steam
/// e sincronização de conquistas via Steam Web API / cache SQLite.
/// </summary>
public sealed class AchievementsService
{
    private readonly DatabaseService _db;
    private readonly HostConfigService _config;
    private readonly HttpClient _http;

    public AchievementsService(DatabaseService db, HostConfigService config, HttpClient? httpClient = null)
    {
        _db = db;
        _config = config;
        _http = httpClient ?? new HttpClient { Timeout = TimeSpan.FromSeconds(12) };
    }

    public static Dictionary<string, object?> ParseBinaryVdf(byte[] buffer)
    {
        int offset = 0;

        string ReadCString()
        {
            int start = offset;
            while (offset < buffer.Length && buffer[offset] != 0) offset++;
            var str = Encoding.UTF8.GetString(buffer, start, offset - start);
            if (offset < buffer.Length) offset++;
            return str;
        }

        Dictionary<string, object?> ParseObject()
        {
            var obj = new Dictionary<string, object?>(StringComparer.Ordinal);
            while (offset < buffer.Length)
            {
                byte type = buffer[offset++];
                if (type == 0x08) break;
                var key = ReadCString();

                switch (type)
                {
                    case 0x00:
                        obj[key] = ParseObject();
                        break;
                    case 0x01:
                        obj[key] = ReadCString();
                        break;
                    case 0x02:
                        if (offset + 4 <= buffer.Length)
                        {
                            obj[key] = BinaryPrimitives.ReadInt32LittleEndian(buffer.AsSpan(offset, 4));
                            offset += 4;
                        }
                        break;
                    case 0x03:
                        if (offset + 4 <= buffer.Length)
                        {
                            obj[key] = BinaryPrimitives.ReadSingleLittleEndian(buffer.AsSpan(offset, 4));
                            offset += 4;
                        }
                        break;
                    case 0x04:
                    case 0x06:
                        offset += 4;
                        break;
                    case 0x05:
                        int start16 = offset;
                        while (offset + 1 < buffer.Length && !(buffer[offset] == 0 && buffer[offset + 1] == 0))
                            offset += 2;
                        obj[key] = Encoding.Unicode.GetString(buffer, start16, offset - start16);
                        offset += 2;
                        break;
                    case 0x07:
                        if (offset + 8 <= buffer.Length)
                        {
                            obj[key] = BinaryPrimitives.ReadUInt64LittleEndian(buffer.AsSpan(offset, 8)).ToString();
                            offset += 8;
                        }
                        break;
                    default:
                        return obj;
                }
            }
            return obj;
        }

        return ParseObject();
    }

    public static Dictionary<string, ParsedAchievementState> ParseEmulatorIni(string? content)
    {
        var map = new Dictionary<string, ParsedAchievementState>(StringComparer.Ordinal);
        var ignoredSections = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            { "Achievements", "SteamAchievements", "Settings", "Stats", "General", "DLC" };

        string? currentSection = null;
        foreach (var rawLine in (content ?? string.Empty).Split(new[] { "\r\n", "\n" }, StringSplitOptions.None))
        {
            var line = rawLine.Trim();
            if (string.IsNullOrEmpty(line) || line.StartsWith('#') || line.StartsWith(';')) continue;

            if (line.StartsWith('[') && line.EndsWith(']'))
            {
                currentSection = line[1..^1].Trim();
                continue;
            }

            int eq = line.IndexOf('=');
            if (eq < 0) continue;
            var key = line[..eq].Trim();
            var val = line[(eq + 1)..].Trim();

            if (!string.IsNullOrEmpty(currentSection) && !ignoredSections.Contains(currentSection))
            {
                map.TryGetValue(currentSection, out var existing);
                int achieved = existing?.Achieved ?? 0;
                long unlockTime = existing?.UnlockTime ?? 0;

                if (string.Equals(key, "achieved", StringComparison.OrdinalIgnoreCase))
                    achieved = val is "1" || val.Equals("true", StringComparison.OrdinalIgnoreCase) ? 1 : 0;
                else if (string.Equals(key, "unlocktime", StringComparison.OrdinalIgnoreCase))
                    long.TryParse(val, out unlockTime);

                map[currentSection] = new ParsedAchievementState(achieved, unlockTime);
            }
            else
            {
                if (key.StartsWith("ach_time_", StringComparison.OrdinalIgnoreCase))
                {
                    var achName = key[9..];
                    map.TryGetValue(achName, out var existing);
                    long.TryParse(val, out long unlockTime);
                    map[achName] = new ParsedAchievementState(existing?.Achieved ?? 1, unlockTime);
                }
                else if (val == "1" || val.Equals("true", StringComparison.OrdinalIgnoreCase))
                {
                    map.TryGetValue(key, out var existing);
                    map[key] = new ParsedAchievementState(1, existing?.UnlockTime ?? 0);
                }
            }
        }
        return map;
    }

    public static Dictionary<string, ParsedAchievementState> ParseEmulatorJson(string? content)
    {
        var map = new Dictionary<string, ParsedAchievementState>(StringComparer.Ordinal);
        if (string.IsNullOrWhiteSpace(content)) return map;

        try
        {
            using var doc = JsonDocument.Parse(content);
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in root.EnumerateArray())
                {
                    if (item.ValueKind == JsonValueKind.String)
                    {
                        var s = item.GetString();
                        if (!string.IsNullOrEmpty(s)) map[s] = new ParsedAchievementState(1, 0);
                    }
                    else if (item.ValueKind == JsonValueKind.Object)
                    {
                        var name = GetStringProp(item, "name") ?? GetStringProp(item, "id");
                        if (string.IsNullOrEmpty(name)) continue;
                        bool earned = GetBoolish(item, "earned") || GetBoolish(item, "achieved") || GetBoolish(item, "unlocked");
                        long time = GetLongProp(item, "earned_time") ?? GetLongProp(item, "unlock_time") ?? GetLongProp(item, "time") ?? 0;
                        map[name] = new ParsedAchievementState(earned ? 1 : 0, time);
                    }
                }
            }
            else if (root.ValueKind == JsonValueKind.Object)
            {
                foreach (var prop in root.EnumerateObject())
                {
                    var v = prop.Value;
                    if (v.ValueKind is JsonValueKind.True or JsonValueKind.False)
                        map[prop.Name] = new ParsedAchievementState(v.GetBoolean() ? 1 : 0, 0);
                    else if (v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out long num))
                        map[prop.Name] = new ParsedAchievementState(num > 0 ? 1 : 0, num > 1_000_000 ? num : 0);
                    else if (v.ValueKind == JsonValueKind.Object)
                    {
                        bool earned = GetBoolish(v, "earned") || GetBoolish(v, "achieved") || GetBoolish(v, "unlocked");
                        long time = GetLongProp(v, "earned_time") ?? GetLongProp(v, "unlock_time") ?? GetLongProp(v, "time") ?? 0;
                        map[prop.Name] = new ParsedAchievementState(earned ? 1 : 0, time);
                    }
                }
            }
        }
        catch { }

        return map;
    }

    public static object DetectLocalSteamUser()
    {
        try
        {
            string? steamPath = null;
            using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Valve\Steam"))
                steamPath = key?.GetValue("SteamPath")?.ToString();

            if (string.IsNullOrWhiteSpace(steamPath))
                steamPath = @"C:\Program Files (x86)\Steam";

            var loginUsersPath = Path.Combine(steamPath.Replace('/', '\\'), "config", "loginusers.vdf");
            if (!File.Exists(loginUsersPath))
                return new { found = false, message = "Arquivo loginusers.vdf não encontrado no PC." };

            var text = File.ReadAllText(loginUsersPath, Encoding.UTF8);
            var idMatch = Regex.Match(text, @"""(7656\d{13})""");
            if (!idMatch.Success)
                return new { found = false, message = "Nenhuma conta Steam local encontrada." };

            var steamId = idMatch.Groups[1].Value;
            var nameMatch = Regex.Match(text, @"""PersonaName""\s+""([^""]+)""");
            return new
            {
                found = true,
                steamId,
                personaName = nameMatch.Success ? nameMatch.Groups[1].Value : string.Empty,
                steamPath
            };
        }
        catch (Exception ex)
        {
            return new { found = false, message = ex.Message };
        }
    }

    public async Task<object> TestSteamApiKeyAsync(string? customKey, string? customSteamId)
    {
        var apiKey = (customKey ?? Environment.GetEnvironmentVariable("STEAM_API_KEY") ?? string.Empty).Trim();
        var steamId = (customSteamId ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(apiKey))
            return new { valid = false, message = "Chave da Steam Web API não informada." };
        if (string.IsNullOrEmpty(steamId))
            return new { valid = false, message = "SteamID64 não informado." };

        try
        {
            var url = $"https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v0002/?key={Uri.EscapeDataString(apiKey)}&steamids={Uri.EscapeDataString(steamId)}";
            using var resp = await _http.GetAsync(url);
            if (!resp.IsSuccessStatusCode)
                return new { valid = false, message = $"Steam API retornou HTTP {(int)resp.StatusCode}." };

            using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
            var players = doc.RootElement.GetProperty("response").GetProperty("players");
            if (players.GetArrayLength() == 0)
                return new { valid = false, message = "SteamID64 não encontrado." };

            var p = players[0];
            return new
            {
                valid = true,
                personaName = GetStringProp(p, "personaname") ?? string.Empty,
                avatar = GetStringProp(p, "avatarmedium") ?? string.Empty,
                message = "Conexão com a Steam Web API validada!"
            };
        }
        catch (Exception ex)
        {
            return new { valid = false, message = ex.Message };
        }
    }

    public async Task<object> GetGameAchievementsResponseAsync(long gameId)
    {
        var list = await _db.GetAchievementsAsync(gameId);
        int unlocked = list.Count(a => a.Achieved == 1);
        int total = list.Count;
        int pct = total > 0 ? (int)Math.Round(unlocked * 100.0 / total) : 0;

        return new
        {
            success = true,
            total,
            unlocked,
            percent = pct,
            achievements = list
        };
    }

    public async Task<object> SyncGameAchievementsAsync(GameRecord game, string? overrideSteamId = null)
    {
        var appId = (game.SteamId ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(appId))
            return new { success = false, message = "Este jogo não possui AppID da Steam vinculado.", achievements = Array.Empty<object>() };

        var apiKey = (Environment.GetEnvironmentVariable("STEAM_API_KEY") ?? string.Empty).Trim();
        var userSteamId = (overrideSteamId ?? string.Empty).Trim();
        var merged = new List<AchievementRecord>();

        if (!string.IsNullOrEmpty(apiKey))
        {
            try
            {
                var schemaUrl = $"https://api.steampowered.com/ISteamUserStats/GetSchemaForGame/v2/?key={Uri.EscapeDataString(apiKey)}&appid={Uri.EscapeDataString(appId)}&l=brazilian";
                using var schemaResp = await _http.GetAsync(schemaUrl);
                if (schemaResp.IsSuccessStatusCode)
                {
                    using var schemaDoc = JsonDocument.Parse(await schemaResp.Content.ReadAsStringAsync());
                    if (schemaDoc.RootElement.TryGetProperty("game", out var gEl) &&
                        gEl.TryGetProperty("availableGameStats", out var statsEl) &&
                        statsEl.TryGetProperty("achievements", out var achArr) &&
                        achArr.ValueKind == JsonValueKind.Array)
                    {
                        var playerMap = new Dictionary<string, (int Achieved, long UnlockTime)>(StringComparer.Ordinal);
                        if (!string.IsNullOrEmpty(userSteamId))
                        {
                            try
                            {
                                var pUrl = $"https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/?appid={Uri.EscapeDataString(appId)}&key={Uri.EscapeDataString(apiKey)}&steamid={Uri.EscapeDataString(userSteamId)}";
                                using var pResp = await _http.GetAsync(pUrl);
                                if (pResp.IsSuccessStatusCode)
                                {
                                    using var pDoc = JsonDocument.Parse(await pResp.Content.ReadAsStringAsync());
                                    if (pDoc.RootElement.TryGetProperty("playerstats", out var ps) &&
                                        ps.TryGetProperty("achievements", out var pAchs) &&
                                        pAchs.ValueKind == JsonValueKind.Array)
                                    {
                                        foreach (var pa in pAchs.EnumerateArray())
                                        {
                                            var api = GetStringProp(pa, "apiname");
                                            if (!string.IsNullOrEmpty(api))
                                                playerMap[api] = ((int)(GetLongProp(pa, "achieved") ?? 0), GetLongProp(pa, "unlocktime") ?? 0);
                                        }
                                    }
                                }
                            }
                            catch { }
                        }

                        foreach (var sa in achArr.EnumerateArray())
                        {
                            var apiName = GetStringProp(sa, "name") ?? string.Empty;
                            if (string.IsNullOrEmpty(apiName)) continue;
                            playerMap.TryGetValue(apiName, out var st);
                            merged.Add(new AchievementRecord
                            {
                                GameId = game.Id,
                                SteamId = appId,
                                ApiName = apiName,
                                Name = GetStringProp(sa, "displayName") ?? apiName,
                                Description = GetStringProp(sa, "description"),
                                IconUrl = GetStringProp(sa, "icon"),
                                IconGrayUrl = GetStringProp(sa, "icongray"),
                                Hidden = (int)(GetLongProp(sa, "hidden") ?? 0),
                                Achieved = st.Achieved,
                                UnlockTime = st.UnlockTime
                            });
                        }
                    }
                }
            }
            catch { }
        }

        if (merged.Count > 0)
            await _db.UpsertAchievementsAsync(game.Id, appId, merged);

        return await GetGameAchievementsResponseAsync(game.Id);
    }

    private static string? GetStringProp(JsonElement el, string name)
        => el.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    private static long? GetLongProp(JsonElement el, string name)
        => el.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetInt64(out long v) ? v : null;

    private static bool GetBoolish(JsonElement el, string name)
    {
        if (!el.TryGetProperty(name, out var p)) return false;
        return p.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.Number => p.TryGetInt64(out long n) && n != 0,
            _ => false
        };
    }
}
