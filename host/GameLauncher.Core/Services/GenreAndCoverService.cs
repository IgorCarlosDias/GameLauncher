using System.Collections.Concurrent;
using System.Globalization;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace GameLauncher.Core.Services;

/// <summary>
/// Detecção heurística + Steam Store de gênero, busca/teste de capas no SteamGridDB
/// e cache seguro de imagens em covers/ (HTTPS + allowlist estrita de domínios).
/// </summary>
public sealed class GenreAndCoverService
{
    public static readonly string[] Genres =
    {
        "Ação", "Luta", "Tiro", "RPG", "Corrida", "Esportes", "Terror",
        "Aventura", "MOBA", "Casual", "Estratégia", "Simulação", "Emulador", "Utilitário"
    };

    private static readonly (string Genre, Regex Pattern)[] GenreRules =
    {
        ("Emulador", new(@"\b(citra|yuzu|ryujinx|pcsx2|psxfin|epsxe|duckstation|rpcs3|dolphin|cemu|ppsspp|retroarch|xenia|desmume|melonds|project64|mame|nintendo\s*switch|sony\s*playstation|playstation\s*[12345]?)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("Utilitário", new(@"\b(unverum|vortex|mod\s*manager|hedgemodmanager|cheat\s*engine|lossless\s*scaling)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("Luta", new(@"\b(tekken|mortal\s*kombat|mk1[12]?|street\s*fighter|king\s*of\s*fighters|kof\s*x?[ivx]*|dragon\s*ball.*(sparking|budokai|tenkaichi|fighterz|xenoverse)|sparking!?\s*zero|brawlhalla|multiversus|marvel\s*v(s\.?)?\s*capcom|guilty\s*gear|naruto.*(storm|ninja)|injustice|soulcalibur|fatal\s*fury|granblue\s*fantasy\s*versus|skullgirls|blazblue|killer\s*instinct|sifu)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("Corrida", new(@"\b(need\s*for\s*speed|nfs|forza\s*(horizon|motorsport)|kartrider|mario\s*kart|gran\s*turismo|assetto\s*corsa|f1\s*20\d\d|f1\s*2[1-9]|dirt\s*rally|burnout|the\s*crew|trackmania|horizon\s*chase|project\s*cars|wreckfest|carx|grid\s*legends|hot\s*wheels)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("Esportes", new(@"\b(efootball|fifa|ea\s*sports\s*fc|pro\s*evolution\s*soccer|\bpes\s*20\d\d|tony\s*hawk|thps|skate\.?|nba\s*2k|madden|wwe\s*2k|pga\s*tour|rocket\s*league|rematch|riders\s*republic|steep|football\s*manager)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("Terror", new(@"\b(resident\s*evil|\bre[234789]\b|silent\s*hill|dead\s*space|outlast|phasmophobia|alan\s*wake|evil\s*within|five\s*nights\s*at\s*freddy|fnaf|dead\s*by\s*daylight|until\s*dawn|the\s*quarry|amnesia|soma|lethal\s*company|layers\s*of\s*fear|visage|tormented\s*souls|poppy\s*playtime|little\s*nightmares)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("MOBA", new(@"\b(league\s*of\s*legends|dota\s*2?|smite|supervive|heroes\s*of\s*the\s*storm|pokemon\s*unite|deadlock|eternal\s*return)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("Tiro", new(@"\b(helldivers|marvel\s*rivals|crossfire|counter[\s-]*strike|\bcs2\b|\bcsgo\b|valorant|overwatch|call\s*of\s*duty|warzone|battlefield|apex\s*legends|fortnite|pubg|rainbow\s*six|doom\b|halo\b|destiny\s*2?|left\s*4\s*dead|back\s*4\s*blood|borderlands|bioshock|sniper\s*elite|payday|titanfall|team\s*fortress|the\s*finals|fragpunk|delta\s*force|warframe|metro\s*exodus|stalker|wolfenstein|crysis|remnant)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("Casual", new(@"\b(fall\s*guys|stumble\s*guys|overcooked|dead\s*as\s*disco|speedrunners|among\s*us|party\s*animals|pummel\s*party|gang\s*beasts|moving\s*out|jackbox|human\s*fall\s*flat|golf\s*with\s*your\s*friends|uno\b|monopoly|gartic|stardew\s*valley|the\s*sims)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("RPG", new(@"\b(zenless\s*zone\s*zero|genshin\s*impact|honkai|wuthering\s*waves|crimson\s*desert|black\s*myth|wukong|maneater|final\s*fantasy|persona\s*[345]|metaphor\s*refantazio|elden\s*ring|dark\s*souls|bloodborne|the\s*witcher|cyberpunk\s*2077|skyrim|elder\s*scrolls|fallout|baldur'?s\s*gate|diablo|path\s*of\s*exile|monster\s*hunter|dragon'?s\s*dogma|kingdom\s*hearts|nier\b|tales\s*of|starfield|mass\s*effect|dragon\s*age|yakuza\s*like\s*a\s*dragon|like\s*a\s*dragon\s*infinite|chrono\s*trigger|octopath|xenoblade|undertale|deltarune)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("Aventura", new(@"\b(crash\s*bandicoot|sonic\b|split\s*fiction|it\s*takes\s*two|a\s*way\s*out|super\s*mario|legend\s*of\s*zelda|tomb\s*raider|uncharted|stray\b|ori\s*and|hollow\s*knight|celeste\b|cuphead|rayman|spyro|ratchet\s*&\s*clank|astro\s*bot|life\s*is\s*strange|detroit\s*become\s*human|heavy\s*rain|beyond\s*two\s*souls|subnautica|outer\s*wilds|sea\s*of\s*thieves|no\s*man'?s\s*sky|palworld|minecraft|terraria)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("Estratégia", new(@"\b(age\s*of\s*empires|civilization|starcraft|warcraft\s*iii|total\s*war|xcom|company\s*of\s*heroes|crusader\s*kings|hearts\s*of\s*iron|europa\s*universalis|stellaris|anno\s*1800|frostpunk|cities\s*skylines|factorio|rimworld|slay\s*the\s*spire|balatro|into\s*the\s*breach)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("Simulação", new(@"\b(euro\s*truck|american\s*truck|flight\s*simulator|farming\s*simulator|powerwash\s*simulator|pc\s*building\s*simulator|house\s*flipper|goat\s*simulator|kerbal|planet\s*coaster|planet\s*zoo|assetto)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
        ("Ação", new(@"\b(devil\s*may\s*cry|\bdmc\b|onimusha|god\s*of\s*war|spider[\s-]*man|chivalry|grand\s*theft\s*auto|\bgta\b|red\s*dead|batman\s*arkham|assassin'?s\s*creed|metal\s*gear|ghost\s*of\s*tsushima|sekiro|bayonetta|ninja\s*gaiden|darksiders|hitman|watch\s*dogs|far\s*cry|just\s*cause|mafia\b|sleeping\s*dogs|max\s*payne|control\b|quantum\s*break|stellar\s*blade|lies\s*of\s*p|armored\s*core|hades\b|dead\s*cells)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled)),
    };

    public static readonly HashSet<string> AllowedCoverHosts = new(StringComparer.OrdinalIgnoreCase)
    {
        "cdn2.steamgriddb.com", "cdn.steamgriddb.com", "www.steamgriddb.com",
        "cdn.cloudflare.steamstatic.com", "shared.akamai.steamstatic.com", "shared.fastly.steamstatic.com",
        "steamcdn-a.akamaihd.net", "avatars.steamstatic.com", "images.igdb.com",
        "i.imgur.com", "media.rawg.io", "upload.wikimedia.org", "raw.githubusercontent.com"
    };

    private readonly ConcurrentDictionary<string, string?> _steamGenreCache = new();
    private readonly HttpClient _http;
    private readonly HostConfigService _config;

    public GenreAndCoverService(HostConfigService config, HttpClient? httpClient = null)
    {
        _config = config;
        _http = httpClient ?? new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
    }

    public static string SanitizeCoverName(string? name)
    {
        var normalized = (name ?? string.Empty).ToLowerInvariant().Normalize(NormalizationForm.FormD);
        var sb = new StringBuilder(normalized.Length);
        foreach (char c in normalized)
        {
            if (CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark)
                sb.Append(c);
        }
        var cleaned = Regex.Replace(sb.ToString(), @"[^a-z0-9\-_]+", "-").Trim('-');
        return string.IsNullOrEmpty(cleaned) ? "game" : cleaned;
    }

    public static string? BuildSafeCoverUrl(string? rawUrl)
    {
        if (string.IsNullOrWhiteSpace(rawUrl)) return null;
        if (!Uri.TryCreate(rawUrl.Trim(), UriKind.Absolute, out var uri)) return null;
        if (!string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase)) return null;
        if (!AllowedCoverHosts.Contains(uri.Host)) return null;
        if (string.IsNullOrEmpty(uri.AbsolutePath) || !uri.AbsolutePath.StartsWith('/') || uri.AbsolutePath.StartsWith("//"))
            return null;
        return $"https://{uri.Host.ToLowerInvariant()}{uri.AbsolutePath}{uri.Query}";
    }

    public static string? DetectGenreFromLocalRules(string? name, string? originalName = null, string? resolvedExe = null)
    {
        var combined = string.Join(" ", new[] { name, originalName, resolvedExe }.Where(s => !string.IsNullOrWhiteSpace(s)));
        combined = Regex.Replace(combined, @"[._-]+", " ").Trim();
        if (string.IsNullOrEmpty(combined)) return null;

        foreach (var (genre, pattern) in GenreRules)
        {
            if (pattern.IsMatch(combined))
                return genre;
        }
        return null;
    }

    public async Task<string> DetectGameGenreAsync(string? name, string? originalName, string? resolvedExe, string? steamId, bool allowNetwork = true)
    {
        var local = DetectGenreFromLocalRules(name, originalName, resolvedExe);
        if (local is not null) return local;

        if (allowNetwork && !string.IsNullOrWhiteSpace(steamId))
        {
            var fromSteam = await FetchSteamStoreGenreAsync(steamId);
            if (!string.IsNullOrEmpty(fromSteam)) return fromSteam;
        }
        return "Ação";
    }

    public async Task<string?> FetchSteamStoreGenreAsync(string? steamId)
    {
        var cleanId = new string((steamId ?? string.Empty).Where(char.IsDigit).ToArray());
        if (string.IsNullOrEmpty(cleanId)) return null;

        if (_steamGenreCache.TryGetValue(cleanId, out var cached))
            return cached;

        try
        {
            using var resp = await _http.GetAsync($"https://store.steampowered.com/api/appdetails?appids={cleanId}&l=brazilian");
            if (!resp.IsSuccessStatusCode) return null;

            using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
            if (!doc.RootElement.TryGetProperty(cleanId, out var entry) ||
                !entry.TryGetProperty("success", out var okProp) || !okProp.GetBoolean() ||
                !entry.TryGetProperty("data", out var data))
            {
                _steamGenreCache[cleanId] = null;
                return null;
            }

            var officialName = data.TryGetProperty("name", out var nProp) ? nProp.GetString() : null;
            var fromName = DetectGenreFromLocalRules(officialName);
            if (fromName is not null)
            {
                _steamGenreCache[cleanId] = fromName;
                return fromName;
            }

            var shortDesc = data.TryGetProperty("short_description", out var dProp) ? dProp.GetString() ?? "" : "";
            var genreNames = new List<string>();
            if (data.TryGetProperty("genres", out var gArr) && gArr.ValueKind == JsonValueKind.Array)
            {
                foreach (var g in gArr.EnumerateArray())
                {
                    if (g.TryGetProperty("description", out var desc) && desc.ValueKind == JsonValueKind.String)
                        genreNames.Add(desc.GetString()!.ToLowerInvariant());
                }
            }

            var mapped = MapSteamGenres(genreNames, shortDesc);
            _steamGenreCache[cleanId] = mapped;
            return mapped;
        }
        catch
        {
            return null;
        }
    }

    private static string? MapSteamGenres(List<string> names, string shortDesc)
    {
        if (Regex.IsMatch(shortDesc, @"\b(fighting|luta|beat\s*'em\s*up|brawler|arena\s*fighter)\b", RegexOptions.IgnoreCase)) return "Luta";
        if (Regex.IsMatch(shortDesc, @"\b(survival\s*horror|terror|horror\s*psicol[oó]gico|psychological\s*horror)\b", RegexOptions.IgnoreCase)) return "Terror";
        if (Regex.IsMatch(shortDesc, @"\bmoba\b", RegexOptions.IgnoreCase)) return "MOBA";
        if (Regex.IsMatch(shortDesc, @"\b(fps|first-person\s*shooter|third-person\s*shooter|hero\s*shooter|tiro\s*em\s*(primeira|terceira)\s*pessoa)\b", RegexOptions.IgnoreCase)) return "Tiro";

        bool Has(string pat) => names.Any(n => Regex.IsMatch(n, pat, RegexOptions.IgnoreCase));
        if (Has("corrida|racing")) return "Corrida";
        if (Has("esporte|sports")) return "Esportes";
        if (Has("rpg")) return "RPG";
        if (Has(@"estrat[eé]gia|strategy")) return "Estratégia";
        if (Has(@"simula[cç][aã]o|simulation")) return "Simulação";
        if (Has("casual") && !Has(@"a[cç][aã]o|action")) return "Casual";
        if (Has("aventura|adventure") && !Has(@"a[cç][aã]o|action")) return "Aventura";
        if (Has(@"a[cç][aã]o|action")) return "Ação";
        if (Has("aventura|adventure")) return "Aventura";
        if (Has("casual")) return "Casual";
        return null;
    }

    public async Task<List<object>> SearchSteamGridDbCoversAsync(string query, string? overrideApiKey = null)
    {
        var apiKey = (overrideApiKey ?? Environment.GetEnvironmentVariable("STEAMGRIDDB_API_KEY") ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(apiKey) || string.IsNullOrWhiteSpace(query))
            return new List<object>();

        var results = new List<object>();
        try
        {
            using var searchReq = new HttpRequestMessage(HttpMethod.Get,
                $"https://www.steamgriddb.com/api/v2/search/autocomplete/{Uri.EscapeDataString(query)}");
            searchReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);

            using var searchResp = await _http.SendAsync(searchReq);
            if (!searchResp.IsSuccessStatusCode) return results;

            using var searchDoc = JsonDocument.Parse(await searchResp.Content.ReadAsStringAsync());
            if (!searchDoc.RootElement.TryGetProperty("data", out var matches) || matches.ValueKind != JsonValueKind.Array)
                return results;

            foreach (var match in matches.EnumerateArray().Take(3))
            {
                if (!match.TryGetProperty("id", out var idProp)) continue;
                long gameId = idProp.GetInt64();
                string matchName = match.TryGetProperty("name", out var nm) ? nm.GetString() ?? query : query;

                try
                {
                    using var gridReq = new HttpRequestMessage(HttpMethod.Get,
                        $"https://www.steamgriddb.com/api/v2/grids/game/{gameId}");
                    gridReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
                    using var gridResp = await _http.SendAsync(gridReq);
                    if (!gridResp.IsSuccessStatusCode) continue;

                    using var gridDoc = JsonDocument.Parse(await gridResp.Content.ReadAsStringAsync());
                    if (!gridDoc.RootElement.TryGetProperty("data", out var grids) || grids.ValueKind != JsonValueKind.Array)
                        continue;

                    foreach (var g in grids.EnumerateArray().Take(8))
                    {
                        var url = g.TryGetProperty("url", out var u) ? u.GetString() : null;
                        if (string.IsNullOrWhiteSpace(url)) continue;
                        var thumb = g.TryGetProperty("thumb", out var t) ? t.GetString() ?? url : url;
                        results.Add(new
                        {
                            id = g.TryGetProperty("id", out var gid) ? gid.GetInt64() : 0,
                            url,
                            thumb,
                            gameName = matchName,
                            width = g.TryGetProperty("width", out var w) ? w.GetInt32() : 600,
                            height = g.TryGetProperty("height", out var h) ? h.GetInt32() : 900
                        });
                    }
                }
                catch { }
                if (results.Count >= 16) break;
            }
        }
        catch { }
        return results.Take(16).ToList();
    }

    public async Task<object> TestSteamGridDbKeyAsync(string? customKey = null)
    {
        var apiKey = (customKey ?? Environment.GetEnvironmentVariable("STEAMGRIDDB_API_KEY") ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(apiKey))
            return new { valid = false, message = "Chave de API vazia." };

        if (!Regex.IsMatch(apiKey, @"^[a-f0-9]{32}$", RegexOptions.IgnoreCase))
            return new { valid = false, message = "Formato de chave inválido (a chave do SteamGridDB deve ter 32 caracteres hexadecimais)." };

        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get,
                $"https://www.steamgriddb.com/api/v2/search/autocomplete/portal_{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}");
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);

            using var resp = await _http.SendAsync(req);
            if ((int)resp.StatusCode is 401 or 403)
                return new { valid = false, message = $"Chave inválida ou não autorizada pelo SteamGridDB (HTTP {(int)resp.StatusCode})." };

            using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
            if (doc.RootElement.TryGetProperty("success", out var ok) && ok.GetBoolean())
                return new { valid = true, message = "Chave SteamGridDB válida e autenticada com sucesso!" };

            return new { valid = false, message = "Resposta inesperada da API SteamGridDB." };
        }
        catch (Exception ex)
        {
            return new { valid = false, message = "Erro ao conectar ao SteamGridDB: " + ex.Message };
        }
    }

    public async Task<string?> DownloadSafeCoverAsync(string rawUrl, string gameName, string coversDir)
    {
        var safeUrl = BuildSafeCoverUrl(rawUrl);
        if (safeUrl is null) return null;

        try
        {
            using var resp = await _http.GetAsync(safeUrl);
            if (!resp.IsSuccessStatusCode) return null;

            var bytes = await resp.Content.ReadAsByteArrayAsync();
            if (bytes.Length == 0 || bytes.Length > 10 * 1024 * 1024) return null;

            var contentType = resp.Content.Headers.ContentType?.MediaType ?? "";
            var ext = contentType.Contains("png") ? ".png"
                : contentType.Contains("webp") ? ".webp"
                : ".jpg";

            Directory.CreateDirectory(coversDir);
            var fileName = $"{SanitizeCoverName(gameName)}-{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}{ext}";
            var outPath = Path.Combine(coversDir, fileName);
            await File.WriteAllBytesAsync(outPath, bytes);
            return $"/covers/{fileName}";
        }
        catch
        {
            return null;
        }
    }
}
