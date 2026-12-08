using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using GameLauncher.Core.Models;
using GameLauncher.Core.Security;

namespace GameLauncher.Core.Services;

public sealed class HostPaths
{
    public string RootDir { get; }
    public string DataDir { get; }
    public string RootEnvPath { get; }
    public string BackendEnvPath { get; }
    public string FrontendEnvPath { get; }
    public string FrontendDistDir { get; }
    public string DatabasePath { get; }
    public string IdentityFilePath { get; }
    public string CoversDir { get; }
    public string LogsDir { get; }
    public string TempUpdatesDir { get; }

    public HostPaths(string? explicitRootDir = null, string? explicitDataDir = null)
    {
        var envRoot = Environment.GetEnvironmentVariable("GAMELAUNCHER_ROOT_DIR");
        var envData = Environment.GetEnvironmentVariable("GAMELAUNCHER_DATA_DIR");

        RootDir = ResolveRootDir(explicitRootDir ?? envRoot);
        DataDir = !string.IsNullOrWhiteSpace(explicitDataDir ?? envData)
            ? Path.GetFullPath((explicitDataDir ?? envData)!)
            : ResolveDataDir(RootDir);

        RootEnvPath = Path.Combine(RootDir, ".env");
        BackendEnvPath = Directory.Exists(Path.Combine(RootDir, "backend"))
            ? Path.Combine(RootDir, "backend", ".env")
            : Path.Combine(DataDir, "host.env");
        FrontendEnvPath = Path.Combine(RootDir, "frontend", ".env");

        var candidateFrontendDist = Path.Combine(RootDir, "frontend", "dist");
        var candidateWww = Path.Combine(RootDir, "wwwroot");
        FrontendDistDir = Directory.Exists(candidateFrontendDist) ? candidateFrontendDist
            : Directory.Exists(candidateWww) ? candidateWww
            : candidateFrontendDist;

        DatabasePath = Path.Combine(DataDir, "database.sqlite");
        IdentityFilePath = Path.Combine(DataDir, "host-identity.json");
        CoversDir = Path.Combine(DataDir, "covers");
        LogsDir = Path.Combine(RootDir, "logs");
        TempUpdatesDir = Path.Combine(DataDir, "updates");

        Directory.CreateDirectory(DataDir);
        Directory.CreateDirectory(CoversDir);
        Directory.CreateDirectory(LogsDir);
    }

    private static string ResolveRootDir(string? explicitRoot)
    {
        if (!string.IsNullOrWhiteSpace(explicitRoot))
            return Path.GetFullPath(explicitRoot);

        var baseDir = AppContext.BaseDirectory;
        var current = new DirectoryInfo(baseDir);

        // Sobe até encontrar a raiz do projeto (contendo frontend/dist ou package.json ou .env)
        for (int depth = 0; depth < 7 && current is not null; depth++)
        {
            if (File.Exists(Path.Combine(current.FullName, "package.json")) ||
                Directory.Exists(Path.Combine(current.FullName, "frontend", "dist")) ||
                File.Exists(Path.Combine(current.FullName, ".env")))
            {
                return current.FullName;
            }
            current = current.Parent;
        }

        return Path.GetFullPath(baseDir);
    }

    private static string ResolveDataDir(string rootDir)
    {
        var legacyBackendDir = Path.Combine(rootDir, "backend");
        if (File.Exists(Path.Combine(legacyBackendDir, "database.sqlite")) ||
            File.Exists(Path.Combine(legacyBackendDir, "host-identity.json")))
        {
            return legacyBackendDir;
        }

        var dataDir = Path.Combine(rootDir, "data");
        if (Directory.Exists(dataDir))
            return dataDir;

        // Se backend/ existe (repositório de desenvolvimento), mantém compatibilidade com database.sqlite lá
        if (Directory.Exists(legacyBackendDir))
            return legacyBackendDir;

        return dataDir;
    }
}

public sealed class EnvConfigService
{
    public const string DefaultSupabaseUrl = "https://kcsodwqmcadgxsfobhcw.supabase.co";
    public const string DefaultSupabaseAnonKey = "sb_publishable_qGyfbpTYJ2hFyiYxI6I7XQ_Tb7JXR97";
    public const string FallbackVersion = "1.31.0";

    private readonly object _lock = new();
    private readonly Dictionary<string, string> _values = new(StringComparer.OrdinalIgnoreCase);
    public HostPaths Paths { get; }
    public string AppVersion { get; }

    public EnvConfigService(HostPaths paths)
    {
        Paths = paths;
        AppVersion = DetectAppVersion(paths.RootDir);
        ReloadFromDisk();
    }

    public int Port => int.TryParse(Get("PORT"), out int p) && p is > 0 and <= 65535 ? p : 3060;
    public int FrontendPort => int.TryParse(Get("FRONTEND_PORT"), out int p) && p is > 0 and <= 65535 ? p : 8060;
    public int DiscoveryUdpPort => int.TryParse(Get("DISCOVERY_UDP_PORT"), out int p) && p is > 0 and <= 65535 ? p : 3061;
    public string ServerIp => Get("SERVER_IP", "127.0.0.1");
    public string GameFolder => Get("GAME_FOLDER", string.Empty);
    public string ApiToken => Get("AUTH_TOKEN", string.Empty);
    public string SteamGridDbKey => Get("STEAMGRIDDB_API_KEY", string.Empty);
    public string SteamApiKey => Get("STEAM_API_KEY", string.Empty);
    public string SteamId => Get("STEAM_ID", string.Empty);
    public string SupabaseUrl => Get("SUPABASE_URL", DefaultSupabaseUrl);
    public string SupabaseKey => Get("SUPABASE_KEY", DefaultSupabaseAnonKey);
    public string WolMac => Get("WOL_MAC", string.Empty);
    public string WolBroadcastIp => Get("WOL_BROADCAST_IP", string.Empty);
    public string UploadFolder => Get("UPLOAD_FOLDER", string.Empty);
    public string AllowedTailscaleIps => Get("ALLOWED_TAILSCALE_IPS", string.Empty);
    public string TailscaleMagicDnsHost => Get("TAILSCALE_MAGICDNS_HOST", string.Empty);
    public string ExtraAllowedOrigins => Get("EXTRA_ALLOWED_ORIGINS", string.Empty);
    public string GithubRepo => Get("GITHUB_REPO", "IgorCarlosDias/GameLauncher");

    public string Get(string key, string defaultValue = "")
    {
        lock (_lock)
        {
            if (_values.TryGetValue(key, out var val) && !string.IsNullOrEmpty(val))
                return val;
        }
        var env = Environment.GetEnvironmentVariable(key);
        return !string.IsNullOrEmpty(env) ? env : defaultValue;
    }

    public void ReloadFromDisk()
    {
        lock (_lock)
        {
            _values.Clear();

            // Carrega .env raiz primeiro, depois backend/.env e por fim data/.env
            LoadEnvFileInto(_values, Paths.RootEnvPath);
            LoadEnvFileInto(_values, Paths.BackendEnvPath);
            var dataEnv = Path.Combine(Paths.DataDir, ".env");
            if (!string.Equals(dataEnv, Paths.RootEnvPath, StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(dataEnv, Paths.BackendEnvPath, StringComparison.OrdinalIgnoreCase))
            {
                LoadEnvFileInto(_values, dataEnv);
            }

            // Variáveis de ambiente explícitas do processo sobrescrevem (útil em testes/CI)
            string[] envKeys =
            {
                "PORT", "FRONTEND_PORT", "DISCOVERY_UDP_PORT", "SERVER_IP", "GAME_FOLDER",
                "AUTH_TOKEN", "API_TOKEN", "VITE_API_TOKEN",
                "STEAMGRIDDB_API_KEY", "STEAM_API_KEY", "STEAM_ID",
                "SUPABASE_URL", "SUPABASE_KEY",
                "WOL_MAC", "WOL_BROADCAST_IP", "UPLOAD_FOLDER",
                "ALLOWED_TAILSCALE_IPS", "TAILSCALE_MAGICDNS_HOST", "EXTRA_ALLOWED_ORIGINS",
                "GITHUB_REPO"
            };

            foreach (var k in envKeys)
            {
                var envVal = Environment.GetEnvironmentVariable(k);
                if (!string.IsNullOrWhiteSpace(envVal))
                    _values[k] = envVal.Trim();
            }

            // Resolve AUTH_TOKEN com fallback em API_TOKEN / VITE_API_TOKEN ou gera aleatório seguro
            var token = FirstNonEmpty(
                _values.GetValueOrDefault("AUTH_TOKEN"),
                _values.GetValueOrDefault("API_TOKEN"),
                _values.GetValueOrDefault("VITE_API_TOKEN"));

            bool generatedToken = false;
            if (string.IsNullOrWhiteSpace(token))
            {
                token = "gl_sec_" + Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
                generatedToken = true;
            }

            _values["AUTH_TOKEN"] = token;
            _values["API_TOKEN"] = token;

            if (generatedToken && string.IsNullOrEmpty(Environment.GetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV")))
            {
                try
                {
                    PersistUpdatesLocked(new Dictionary<string, string>
                    {
                        ["AUTH_TOKEN"] = token,
                        ["API_TOKEN"] = token
                    });
                }
                catch
                {
                    // Não impede boot se diretório for somente leitura
                }
            }
        }
    }

    public void UpdateSettings(IDictionary<string, string> updates)
    {
        lock (_lock)
        {
            var sanitized = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var kv in updates)
            {
                var clean = SecurityGuard.SanitizeEnvValue(kv.Value);
                _values[kv.Key] = clean;
                sanitized[kv.Key] = clean;
            }

            if (sanitized.TryGetValue("AUTH_TOKEN", out var authToken) && !string.IsNullOrEmpty(authToken))
            {
                _values["API_TOKEN"] = authToken;
                sanitized["API_TOKEN"] = authToken;
            }

            PersistUpdatesLocked(sanitized);
        }
    }

    public object GetMaskedSettingsSnapshot(WolTarget wolTarget, string effectiveUploadFolder)
    {
        lock (_lock)
        {
            var apiToken = ApiToken;
            var sgdb = SteamGridDbKey;
            var steamKey = SteamApiKey;
            var sbUrl = SupabaseUrl;
            var sbKey = SupabaseKey;

            return new
            {
                gameFolder = GameFolder,
                serverIp = ServerIp,
                port = Port.ToString(),
                frontendPort = FrontendPort.ToString(),
                hasApiToken = !string.IsNullOrWhiteSpace(apiToken),
                apiTokenHint = SecurityGuard.MaskSecretHint(apiToken),
                hasSteamGridDbKey = !string.IsNullOrWhiteSpace(sgdb),
                steamGridDbKeyHint = SecurityGuard.MaskSecretHint(sgdb),
                hasSteamApiKey = !string.IsNullOrWhiteSpace(steamKey),
                steamApiKeyHint = SecurityGuard.MaskSecretHint(steamKey),
                steamId = SteamId,
                supabaseUrl = sbUrl,
                hasSupabaseKey = !string.IsNullOrWhiteSpace(sbKey),
                supabaseKeyHint = SecurityGuard.MaskSecretHint(sbKey),
                wolMac = WolMac,
                wolBroadcastIp = WolBroadcastIp,
                detectedWolMac = wolTarget.Mac,
                detectedWolBroadcastIp = wolTarget.BroadcastIp,
                detectedWolInterface = wolTarget.InterfaceName,
                uploadFolder = UploadFolder,
                effectiveUploadFolder,
                version = AppVersion
            };
        }
    }

    private void PersistUpdatesLocked(IDictionary<string, string> updates)
    {
        if (updates.Count == 0) return;

        bool wroteRoot = false;
        try
        {
            WriteEnvFile(Paths.RootEnvPath, updates);
            wroteRoot = true;
        }
        catch
        {
            // Em Program Files sem elevação, persiste em data/.env (gravável pelo usuário e lido pelo serviço)
        }

        var dataEnv = Path.Combine(Paths.DataDir, ".env");
        if (!wroteRoot || File.Exists(dataEnv))
        {
            try { WriteEnvFile(dataEnv, updates); } catch { }
        }

        if (!string.Equals(Paths.BackendEnvPath, Paths.RootEnvPath, StringComparison.OrdinalIgnoreCase) &&
            Directory.Exists(Path.GetDirectoryName(Paths.BackendEnvPath)))
        {
            try { WriteEnvFile(Paths.BackendEnvPath, updates); } catch { }
        }
    }

    private static void LoadEnvFileInto(Dictionary<string, string> target, string filePath)
    {
        if (!File.Exists(filePath)) return;
        foreach (var rawLine in File.ReadAllLines(filePath))
        {
            var line = rawLine.Trim();
            if (string.IsNullOrEmpty(line) || line.StartsWith('#')) continue;
            var eq = line.IndexOf('=');
            if (eq <= 0) continue;

            var key = line[..eq].Trim();
            var val = line[(eq + 1)..].Trim();
            if (val.Length >= 2 && ((val.StartsWith('"') && val.EndsWith('"')) || (val.StartsWith('\'') && val.EndsWith('\''))))
                val = val[1..^1];

            if (!string.IsNullOrEmpty(val) || !target.ContainsKey(key))
                target[key] = val;
        }
    }

    private static void WriteEnvFile(string filePath, IDictionary<string, string> updates)
    {
        var dir = Path.GetDirectoryName(filePath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

        var lines = File.Exists(filePath)
            ? File.ReadAllLines(filePath, Encoding.UTF8).ToList()
            : new List<string>();

        var remaining = new Dictionary<string, string>(updates, StringComparer.OrdinalIgnoreCase);

        for (int i = 0; i < lines.Count; i++)
        {
            var trimmed = lines[i].Trim();
            if (string.IsNullOrEmpty(trimmed) || trimmed.StartsWith('#')) continue;
            var eq = trimmed.IndexOf('=');
            if (eq <= 0) continue;

            var key = trimmed[..eq].Trim();
            if (remaining.TryGetValue(key, out var newVal))
            {
                lines[i] = $"{key}={newVal}";
                remaining.Remove(key);
            }
        }

        foreach (var kv in remaining)
            lines.Add($"{kv.Key}={kv.Value}");

        File.WriteAllLines(filePath, lines, new UTF8Encoding(false));
    }

    private static string DetectAppVersion(string rootDir)
    {
        try
        {
            var pkgPath = Path.Combine(rootDir, "package.json");
            if (File.Exists(pkgPath))
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(pkgPath));
                if (doc.RootElement.TryGetProperty("version", out var v) && v.ValueKind == JsonValueKind.String)
                {
                    var str = v.GetString();
                    if (!string.IsNullOrWhiteSpace(str)) return str.Trim();
                }
            }
        }
        catch
        {
            // Fallback
        }
        return FallbackVersion;
    }

    private static string FirstNonEmpty(params string?[] candidates)
        => candidates.FirstOrDefault(c => !string.IsNullOrWhiteSpace(c))?.Trim() ?? string.Empty;
}
