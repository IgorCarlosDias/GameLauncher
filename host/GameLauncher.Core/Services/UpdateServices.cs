using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace GameLauncher.Core.Services;

/// <summary>
/// Instalador baixado e verificado. Mantém o arquivo aberto só para leitura, sem compartilhar escrita
/// nem exclusão: ninguém troca o executável entre a verificação e a execução. Descarte depois de iniciar.
/// </summary>
public sealed class VerifiedInstaller : IDisposable
{
    private readonly FileStream _lock;
    public string Path { get; }

    internal VerifiedInstaller(string path, FileStream lockStream)
    {
        Path = path;
        _lock = lockStream;
    }

    public void Dispose() => _lock.Dispose();
}

public sealed record DesktopUpdateInfo(
    string CurrentVersion,
    string LatestVersion,
    bool UpdateAvailable,
    string ReleaseTitle,
    string ReleaseNotes,
    string ReleaseUrl,
    string AssetName,
    string DownloadUrl,
    string? Sha256Url,
    long SizeBytes
);

/// <summary>
/// Auto-update via GitHub Releases (HTTPS + verificação obrigatória de SHA-256)
/// tanto para o APK Android (/system/app-update/*) quanto para o instalador Windows (.exe).
/// </summary>
public sealed partial class UpdateServices
{
    private readonly HostConfigService _config;
    private readonly HttpClient _http;
    private DateTime _cacheExpiresUtc = DateTime.MinValue;
    private JsonDocument? _cachedLatestRelease;
    private readonly object _cacheLock = new();

    public string? LastGithubError { get; private set; }

    [GeneratedRegex(@"^v?(\d+)\.(\d+)\.(\d+)$", RegexOptions.Compiled)]
    private static partial Regex SemverRegex();

    [GeneratedRegex(@"^GameLauncher-v(\d+\.\d+\.\d+)-android\.apk$", RegexOptions.Compiled)]
    private static partial Regex ApkFilenameRegex();

    [GeneratedRegex(@"\b([a-fA-F0-9]{64})\b", RegexOptions.Compiled)]
    private static partial Regex Sha256Regex();

    public UpdateServices(HostConfigService config, HttpClient? httpClient = null)
    {
        _config = config;
        _http = httpClient ?? new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        if (!_http.DefaultRequestHeaders.UserAgent.Any())
            _http.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("GameLauncher-Updater", "2.0"));
    }

    public static string? NormalizeVersion(string? raw)
    {
        var m = SemverRegex().Match((raw ?? string.Empty).Trim());
        if (!m.Success) return null;
        return $"{int.Parse(m.Groups[1].Value)}.{int.Parse(m.Groups[2].Value)}.{int.Parse(m.Groups[3].Value)}";
    }

    public static int VersionToCode(string? raw)
    {
        var norm = NormalizeVersion(raw);
        if (norm is null) return 0;
        var p = norm.Split('.').Select(int.Parse).ToArray();
        return p[0] * 10000 + p[1] * 100 + p[2];
    }

    public static int CompareSemver(string? a, string? b)
    {
        var na = NormalizeVersion(a);
        var nb = NormalizeVersion(b);
        if (na is null && nb is null) return 0;
        if (na is null) return -1;
        if (nb is null) return 1;
        var pa = na.Split('.').Select(int.Parse).ToArray();
        var pb = nb.Split('.').Select(int.Parse).ToArray();
        for (int i = 0; i < 3; i++)
            if (pa[i] != pb[i]) return pa[i].CompareTo(pb[i]);
        return 0;
    }

    public static bool IsNewerVersion(string? latest, string? current)
    {
        var nl = NormalizeVersion(latest);
        var nc = NormalizeVersion(current);
        if (nl is null) return false;
        if (nc is null) return true;
        return CompareSemver(nl, nc) > 0;
    }

    public static string? ParseSha256Content(string? content)
    {
        var m = Sha256Regex().Match(content ?? string.Empty);
        return m.Success ? m.Groups[1].Value.ToLowerInvariant() : null;
    }

    public static string? ParseApkFilename(string? fileName)
    {
        var baseName = Path.GetFileName((fileName ?? string.Empty).Trim());
        var m = ApkFilenameRegex().Match(baseName);
        return m.Success ? NormalizeVersion(m.Groups[1].Value) : null;
    }

    public static string? ResolveSafeFileInDir(string baseDir, string fileName)
    {
        var fullBase = Path.GetFullPath(baseDir);
        var safeName = Path.GetFileName(fileName ?? string.Empty);
        if (string.IsNullOrEmpty(safeName) || safeName != fileName) return null;
        var candidate = Path.GetFullPath(Path.Combine(fullBase, safeName));
        var prefix = fullBase.EndsWith(Path.DirectorySeparatorChar) ? fullBase : fullBase + Path.DirectorySeparatorChar;
        return candidate.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) ? candidate : null;
    }

    public static async Task<string> ComputeFileSha256Async(string filePath)
    {
        await using var fs = File.OpenRead(filePath);
        var hash = await SHA256.HashDataAsync(fs);
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    public async Task<JsonElement?> FetchLatestGithubReleaseAsync(bool force = false)
    {
        lock (_cacheLock)
        {
            if (!force && _cachedLatestRelease is not null && DateTime.UtcNow < _cacheExpiresUtc)
                return _cachedLatestRelease.RootElement.Clone();
        }

        try
        {
            LastGithubError = null;
            var repo = _config.GithubRepo;
            using var req = new HttpRequestMessage(HttpMethod.Get, $"https://api.github.com/repos/{repo}/releases/latest");
            req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github+json"));
            var ghToken = Environment.GetEnvironmentVariable("GITHUB_TOKEN") ?? Environment.GetEnvironmentVariable("GH_TOKEN");
            if (!string.IsNullOrWhiteSpace(ghToken))
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", ghToken.Trim());

            using var resp = await _http.SendAsync(req);
            if (!resp.IsSuccessStatusCode)
            {
                int code = (int)resp.StatusCode;
                LastGithubError = code is 404 or 401 or 403
                    ? $"GitHub Releases retornou HTTP {code} para {repo}. Se o repositório for privado, torne-o público (ou configure GITHUB_TOKEN no host) para habilitar o auto-update."
                    : $"Falha ao consultar GitHub Releases (HTTP {code}).";
                return null;
            }

            var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
            lock (_cacheLock)
            {
                _cachedLatestRelease?.Dispose();
                _cachedLatestRelease = doc;
                _cacheExpiresUtc = DateTime.UtcNow.AddMinutes(10);
                return doc.RootElement.Clone();
            }
        }
        catch (Exception ex)
        {
            LastGithubError = $"Erro de rede ao consultar GitHub Releases: {ex.Message}";
            return null;
        }
    }

    public async Task<object> CheckApkUpdateAsync(string? currentVersion = null, bool force = false)
    {
        var normCurrent = NormalizeVersion(currentVersion) ?? string.Empty;
        var distDir = Path.Combine(_config.Paths.RootDir, "dist-release");

        string? localVersion = null, localFile = null, localPath = null, localSha = null;
        long localSize = 0;

        if (Directory.Exists(distDir))
        {
            foreach (var f in Directory.EnumerateFiles(distDir, "GameLauncher-v*-android.apk"))
            {
                var v = ParseApkFilename(f);
                if (v is null) continue;
                var fi = new FileInfo(f);
                if (fi.Length <= 0) continue;
                if (localVersion is null || CompareSemver(v, localVersion) > 0)
                {
                    localVersion = v;
                    localFile = fi.Name;
                    localPath = fi.FullName;
                    localSize = fi.Length;
                    var shaPath = fi.FullName + ".sha256";
                    localSha = File.Exists(shaPath) ? ParseSha256Content(await File.ReadAllTextAsync(shaPath)) : null;
                }
            }
        }

        var gh = await FetchLatestGithubReleaseAsync(force);
        string? ghVersion = null, ghFile = null, ghUrl = null, ghShaUrl = null, ghTitle = null, ghNotes = null, ghHtml = null, ghPub = null;
        long ghSize = 0;

        if (gh.HasValue)
        {
            var r = gh.Value;
            ghVersion = NormalizeVersion(r.TryGetProperty("tag_name", out var t) ? t.GetString() : null);
            ghTitle = r.TryGetProperty("name", out var n) ? n.GetString() : null;
            ghNotes = r.TryGetProperty("body", out var b) ? b.GetString() : null;
            ghHtml = r.TryGetProperty("html_url", out var u) ? u.GetString() : null;
            ghPub = r.TryGetProperty("published_at", out var p) ? p.GetString() : null;

            if (r.TryGetProperty("assets", out var assets) && assets.ValueKind == JsonValueKind.Array)
            {
                foreach (var a in assets.EnumerateArray())
                {
                    var name = a.TryGetProperty("name", out var an) ? an.GetString() ?? "" : "";
                    var dl = a.TryGetProperty("browser_download_url", out var ad) ? ad.GetString() ?? "" : "";
                    if (ParseApkFilename(name) is not null)
                    {
                        ghFile = name;
                        ghUrl = dl;
                        ghSize = a.TryGetProperty("size", out var asz) ? asz.GetInt64() : 0;
                    }
                    else if (name.EndsWith("-android.apk.sha256", StringComparison.OrdinalIgnoreCase))
                    {
                        ghShaUrl = dl;
                    }
                }
            }
        }

        string? bestVersion = localVersion;
        if (ghVersion is not null && (bestVersion is null || CompareSemver(ghVersion, bestVersion) > 0))
            bestVersion = ghVersion;

        if (bestVersion is null)
        {
            if (!string.IsNullOrWhiteSpace(LastGithubError))
            {
                return new
                {
                    success = false,
                    currentVersion = normCurrent,
                    latestVersion = string.IsNullOrEmpty(normCurrent) ? null : normCurrent,
                    versionCode = VersionToCode(normCurrent),
                    updateAvailable = false,
                    source = "github_error",
                    message = LastGithubError,
                    checkedAt = DateTime.UtcNow.ToString("O")
                };
            }

            return new
            {
                success = true,
                currentVersion = normCurrent,
                latestVersion = string.IsNullOrEmpty(normCurrent) ? null : normCurrent,
                versionCode = VersionToCode(normCurrent),
                updateAvailable = false,
                source = "none",
                checkedAt = DateTime.UtcNow.ToString("O")
            };
        }

        bool useLocal = localVersion == bestVersion && localPath is not null && File.Exists(localPath);
        var fileName = useLocal ? localFile! : (ghFile ?? $"GameLauncher-v{bestVersion}-android.apk");
        var sha = useLocal ? (localSha ?? await ComputeFileSha256Async(localPath!)) : null;

        if (sha is null && !string.IsNullOrEmpty(ghShaUrl) && ghShaUrl.StartsWith("https://github.com/", StringComparison.OrdinalIgnoreCase))
        {
            try { sha = ParseSha256Content(await _http.GetStringAsync(ghShaUrl)); } catch { }
        }

        return new
        {
            success = true,
            currentVersion = normCurrent,
            latestVersion = bestVersion,
            versionCode = VersionToCode(bestVersion),
            updateAvailable = IsNewerVersion(bestVersion, normCurrent),
            source = useLocal ? (ghVersion == bestVersion ? "local+github" : "local") : "github",
            localCached = useLocal,
            fileName,
            sizeBytes = useLocal ? localSize : ghSize,
            sha256 = sha,
            publishedAt = ghPub,
            releaseTitle = ghTitle ?? $"GameLauncher v{bestVersion}",
            releaseNotes = ghNotes ?? string.Empty,
            releaseUrl = ghHtml ?? string.Empty,
            githubDownloadUrl = ghUrl ?? $"https://github.com/{_config.GithubRepo}/releases/download/v{bestVersion}/{fileName}",
            downloadPath = $"/system/app-update/download?version={Uri.EscapeDataString(bestVersion)}",
            checkedAt = DateTime.UtcNow.ToString("O")
        };
    }

    public async Task<(string FilePath, string FileName, string Sha256, long SizeBytes)?> ResolveApkDownloadAsync(string? requestedVersion)
    {
        var distDir = Path.Combine(_config.Paths.RootDir, "dist-release");
        var targetVer = NormalizeVersion(requestedVersion);
        if (targetVer is null)
        {
            var gh = await FetchLatestGithubReleaseAsync(false);
            if (gh.HasValue && gh.Value.TryGetProperty("tag_name", out var t))
                targetVer = NormalizeVersion(t.GetString());
        }
        if (targetVer is null) return null;

        var fileName = $"GameLauncher-v{targetVer}-android.apk";
        var localPath = ResolveSafeFileInDir(distDir, fileName);
        if (localPath is null) return null;

        if (!File.Exists(localPath))
        {
            // Só baixa a versão mais recente publicada: qualquer aparelho pareado (inclusive convidado) pedia
            // versões antigas arbitrárias, que ficavam em cache no PC (rebaixamento e disco).
            var gh = await FetchLatestGithubReleaseAsync(false);
            var latest = gh.HasValue && gh.Value.TryGetProperty("tag_name", out var lt) ? NormalizeVersion(lt.GetString()) : null;
            if (latest is null || CompareSemver(targetVer, latest) != 0) return null;

            var baseUrl = $"https://github.com/{_config.GithubRepo}/releases/download/v{targetVer}/{fileName}";
            // O hash publicado na release é a referência; antes o host devolvia o hash do próprio download
            string? expected;
            try { expected = ParseSha256Content(await _http.GetStringAsync(baseUrl + ".sha256")); }
            catch { expected = null; }
            if (expected is null) return null;

            Directory.CreateDirectory(distDir);
            var tmp = localPath + $".{Guid.NewGuid():N}.tmp";
            try
            {
                using (var resp = await _http.GetAsync(baseUrl, HttpCompletionOption.ResponseHeadersRead))
                {
                    if (!resp.IsSuccessStatusCode) return null;
                    await using var outStream = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                    await resp.Content.CopyToAsync(outStream);
                }
                if (!string.Equals(await ComputeFileSha256Async(tmp), expected, StringComparison.OrdinalIgnoreCase)) return null;
                await File.WriteAllTextAsync(localPath + ".sha256", $"{expected}  {fileName}\n");
                File.Move(tmp, localPath, overwrite: true);
            }
            finally
            {
                try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
            }
        }

        var fi = new FileInfo(localPath);
        var sha = await ComputeFileSha256Async(localPath);
        // Cache local com .sha256 divergente (arquivo alterado no disco): não serve
        var shaFile = localPath + ".sha256";
        if (File.Exists(shaFile))
        {
            var recorded = ParseSha256Content(await File.ReadAllTextAsync(shaFile));
            if (recorded is not null && !string.Equals(recorded, sha, StringComparison.OrdinalIgnoreCase)) return null;
        }
        return (localPath, fileName, sha, fi.Length);
    }

    public async Task<DesktopUpdateInfo?> CheckDesktopUpdateAsync(string currentVersion, bool force = false)
    {
        var gh = await FetchLatestGithubReleaseAsync(force);
        if (!gh.HasValue) return null;

        var r = gh.Value;
        var latest = NormalizeVersion(r.TryGetProperty("tag_name", out var t) ? t.GetString() : null);
        if (latest is null) return null;

        string? setupName = null, setupUrl = null, shaUrl = null;
        long size = 0;

        if (r.TryGetProperty("assets", out var assets) && assets.ValueKind == JsonValueKind.Array)
        {
            foreach (var a in assets.EnumerateArray())
            {
                var name = a.TryGetProperty("name", out var an) ? an.GetString() ?? "" : "";
                var dl = a.TryGetProperty("browser_download_url", out var ad) ? ad.GetString() ?? "" : "";
                if (name.StartsWith("GameLauncher-Setup", StringComparison.OrdinalIgnoreCase) &&
                    name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) &&
                    dl.StartsWith("https://github.com/", StringComparison.OrdinalIgnoreCase))
                {
                    setupName = name;
                    setupUrl = dl;
                    size = a.TryGetProperty("size", out var s) ? s.GetInt64() : 0;
                }
                else if (name.StartsWith("GameLauncher-Setup", StringComparison.OrdinalIgnoreCase) &&
                         name.EndsWith(".exe.sha256", StringComparison.OrdinalIgnoreCase) &&
                         dl.StartsWith("https://github.com/", StringComparison.OrdinalIgnoreCase))
                {
                    shaUrl = dl;
                }
            }
        }

        if (setupName is null || setupUrl is null) return null;

        return new DesktopUpdateInfo(
            NormalizeVersion(currentVersion) ?? currentVersion,
            latest,
            IsNewerVersion(latest, currentVersion),
            r.TryGetProperty("name", out var nm) ? nm.GetString() ?? $"GameLauncher v{latest}" : $"GameLauncher v{latest}",
            r.TryGetProperty("body", out var bd) ? bd.GetString() ?? string.Empty : string.Empty,
            r.TryGetProperty("html_url", out var hu) ? hu.GetString() ?? string.Empty : string.Empty,
            setupName,
            setupUrl,
            shaUrl,
            size);
    }

    public static bool IsAllowedGithubHttpsUrl(string? rawUrl)
    {
        if (string.IsNullOrWhiteSpace(rawUrl)) return false;
        if (!Uri.TryCreate(rawUrl.Trim(), UriKind.Absolute, out var uri)) return false;
        if (!string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)) return false;
        var host = uri.Host.ToLowerInvariant();
        return host is "github.com" or "api.github.com" or "objects.githubusercontent.com" or "release-assets.githubusercontent.com";
    }

    /// <summary>
    /// Baixa o instalador para %ProgramData%\GameLauncher\updates (só SYSTEM/Administradores) e confere o SHA-256
    /// publicado na mesma release. Falha fechada: sem checksum válido, nada é executado.
    /// </summary>
    public async Task<VerifiedInstaller> DownloadAndVerifyDesktopInstallerAsync(DesktopUpdateInfo info, IProgress<int>? progress = null, CancellationToken ct = default)
    {
        if (!IsAllowedGithubHttpsUrl(info.DownloadUrl))
            throw new InvalidOperationException("URL de atualização fora do domínio oficial GitHub HTTPS.");
        if (!IsAllowedGithubHttpsUrl(info.Sha256Url))
            throw new InvalidOperationException("A release não publica o checksum SHA-256 do instalador: atualização recusada.");

        var shaText = await _http.GetStringAsync(info.Sha256Url, ct);
        var expected = ParseSha256Content(shaText);
        if (string.IsNullOrEmpty(expected))
            throw new InvalidOperationException("Checksum SHA-256 ausente ou inválido na release: atualização recusada.");

        var updateDir = _config.Paths.TempUpdatesDir;
        Directory.CreateDirectory(updateDir);
        var outPath = Path.Combine(updateDir, $"GameLauncher-Setup-{Guid.NewGuid():N}.exe");

        using (var resp = await _http.GetAsync(info.DownloadUrl, HttpCompletionOption.ResponseHeadersRead, ct))
        {
            resp.EnsureSuccessStatusCode();
            var total = resp.Content.Headers.ContentLength ?? info.SizeBytes;
            await using var src = await resp.Content.ReadAsStreamAsync(ct);
            await using var dst = new FileStream(outPath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, useAsync: true);
            var buf = new byte[65536];
            long readTotal = 0;
            int read;
            while ((read = await src.ReadAsync(buf, ct)) > 0)
            {
                await dst.WriteAsync(buf.AsMemory(0, read), ct);
                readTotal += read;
                if (total > 0) progress?.Report((int)Math.Min(100, readTotal * 100 / total));
            }
        }

        // Reabre só para leitura (sem FileShare.Write/Delete) e verifica o mesmo handle que ficará travado
        var locked = new FileStream(outPath, FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            var actual = await SHA256.HashDataAsync(locked, ct);
            if (!CryptographicOperations.FixedTimeEquals(actual, Convert.FromHexString(expected)))
                throw new InvalidOperationException("Verificação de integridade SHA-256 falhou! Download descartado.");
            return new VerifiedInstaller(outPath, locked);
        }
        catch
        {
            locked.Dispose();
            try { File.Delete(outPath); } catch { }
            throw;
        }
    }
}
