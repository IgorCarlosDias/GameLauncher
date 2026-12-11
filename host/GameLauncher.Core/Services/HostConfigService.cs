using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using GameLauncher.Core.Models;
using GameLauncher.Core.Security;

namespace GameLauncher.Core.Services;

/// <summary>
/// Resolve caminhos de instalação (somente leitura em Program Files) e dados persistentes
/// centralizados em %ProgramData%\GameLauncher (zero dependência de pasta legada backend\ ou .env).
/// </summary>
public sealed class HostPaths
{
    public string RootDir { get; }
    public string DataDir { get; }
    public string ConfigFilePath { get; }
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
        DataDir = ResolveDataDir(explicitDataDir ?? envData);

        var candidateFrontendDist = Path.Combine(RootDir, "frontend", "dist");
        var candidateWww = Path.Combine(RootDir, "wwwroot");
        FrontendDistDir = Directory.Exists(candidateFrontendDist) ? candidateFrontendDist
            : Directory.Exists(candidateWww) ? candidateWww
            : candidateFrontendDist;

        ConfigFilePath = Path.Combine(DataDir, "host-config.json");
        DatabasePath = Path.Combine(DataDir, "database.sqlite");
        IdentityFilePath = Path.Combine(DataDir, "host-identity.json");
        CoversDir = Path.Combine(DataDir, "covers");
        LogsDir = Path.Combine(DataDir, "logs");
        TempUpdatesDir = Path.Combine(DataDir, "updates");

        Directory.CreateDirectory(DataDir);
        Directory.CreateDirectory(CoversDir);
        Directory.CreateDirectory(LogsDir);
    }

    /// <summary>Pasta de dados sem criar nada: explícita, GAMELAUNCHER_DATA_DIR ou %ProgramData%\GameLauncher.</summary>
    public static string ResolveDataDir(string? explicitDataDir = null)
    {
        var dir = explicitDataDir ?? Environment.GetEnvironmentVariable("GAMELAUNCHER_DATA_DIR");
        return !string.IsNullOrWhiteSpace(dir) ? Path.GetFullPath(dir) : GetDefaultProgramDataDir();
    }

    public static string GetDefaultProgramDataDir()
    {
        var programData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        if (string.IsNullOrWhiteSpace(programData))
            programData = Environment.GetEnvironmentVariable("ProgramData") ?? @"C:\ProgramData";
        return Path.Combine(programData, "GameLauncher");
    }

    private static string ResolveRootDir(string? explicitRoot)
    {
        if (!string.IsNullOrWhiteSpace(explicitRoot))
            return Path.GetFullPath(explicitRoot);

        var baseDir = AppContext.BaseDirectory;
        var current = new DirectoryInfo(baseDir);

        for (int depth = 0; depth < 7 && current is not null; depth++)
        {
            if (File.Exists(Path.Combine(current.FullName, "package.json")) ||
                Directory.Exists(Path.Combine(current.FullName, "frontend", "dist")))
            {
                return current.FullName;
            }
            current = current.Parent;
        }

        return Path.GetFullPath(baseDir);
    }
}

public sealed class HostConfigModel
{
    [JsonPropertyName("port")]
    public int Port { get; set; } = HostConfigService.DefaultApiPort;

    [JsonPropertyName("frontendPort")]
    public int FrontendPort { get; set; } = HostConfigService.DefaultFrontendPort;

    [JsonPropertyName("discoveryUdpPort")]
    public int DiscoveryUdpPort { get; set; } = HostConfigService.DefaultDiscoveryUdpPort;

    [JsonPropertyName("serverIp")]
    public string ServerIp { get; set; } = "127.0.0.1";

    [JsonPropertyName("gameFolder")]
    public string GameFolder { get; set; } = string.Empty;

    [JsonPropertyName("authToken")]
    public string AuthToken { get; set; } = string.Empty;

    [JsonPropertyName("wolMac")]
    public string WolMac { get; set; } = string.Empty;

    [JsonPropertyName("wolBroadcastIp")]
    public string WolBroadcastIp { get; set; } = string.Empty;

    [JsonPropertyName("uploadFolder")]
    public string UploadFolder { get; set; } = string.Empty;

    [JsonPropertyName("allowedTailscaleIps")]
    public string AllowedTailscaleIps { get; set; } = string.Empty;

    [JsonPropertyName("tailscaleMagicDnsHost")]
    public string TailscaleMagicDnsHost { get; set; } = string.Empty;

    [JsonPropertyName("extraAllowedOrigins")]
    public string ExtraAllowedOrigins { get; set; } = string.Empty;

    [JsonPropertyName("githubRepo")]
    public string GithubRepo { get; set; } = HostConfigService.DefaultGithubRepo;

    /// <summary>Feature flag de Cloud Saves (desativado por padrão; altere para true ao reativar no plano Pro).</summary>
    [JsonPropertyName("enableCloudSaves")]
    public bool EnableCloudSaves { get; set; } = false;

    [JsonPropertyName("legacyEnvMigrated")]
    public bool LegacyEnvMigrated { get; set; }

    /// <summary>Preferências de automação/controle salvas pelo app (sensibilidade do touchpad, timers…).</summary>
    [JsonPropertyName("automation")]
    public HostAutomationSettings Automation { get; set; } = new();
}

/// <summary>
/// Preferências de automação persistidas no host-config.json. Antes desta classe o PUT /settings
/// descartava o bloco "automation" e o GET não o devolvia, então o app sempre voltava aos padrões
/// (ex.: sensibilidade do touchpad presa em 2.1).
/// </summary>
public sealed class HostAutomationSettings
{
    public const double DefaultTouchpadSensitivity = 2.1;
    public const double MinTouchpadSensitivity = 0.0;
    public const double MaxTouchpadSensitivity = 5.0;

    [JsonPropertyName("autoDetectGames")]
    public bool AutoDetectGames { get; set; } = true;

    [JsonPropertyName("monitorIntervalSec")]
    public int MonitorIntervalSec { get; set; } = 8;

    [JsonPropertyName("shutdownTimerSec")]
    public int ShutdownTimerSec { get; set; } = 30;

    [JsonPropertyName("defaultCloseMode")]
    public string DefaultCloseMode { get; set; } = "force";

    [JsonPropertyName("touchpadSensitivity")]
    public double TouchpadSensitivity { get; set; } = DefaultTouchpadSensitivity;

    [JsonPropertyName("autoBackupSaves")]
    public bool AutoBackupSaves { get; set; } = true;

    [JsonPropertyName("maxSaveBackupsPerGame")]
    public int MaxSaveBackupsPerGame { get; set; } = 2;

    public static double ClampSensitivity(double value)
        => double.IsFinite(value)
            ? Math.Round(Math.Clamp(value, MinTouchpadSensitivity, MaxTouchpadSensitivity), 2)
            : DefaultTouchpadSensitivity;

    public void Normalize()
    {
        MonitorIntervalSec = Math.Clamp(MonitorIntervalSec, 2, 60);
        ShutdownTimerSec = Math.Clamp(ShutdownTimerSec, 5, 600);
        DefaultCloseMode = DefaultCloseMode == "soft" ? "soft" : "force";
        TouchpadSensitivity = ClampSensitivity(TouchpadSensitivity);
        MaxSaveBackupsPerGame = Math.Clamp(MaxSaveBackupsPerGame, 1, 50);
    }
}

public sealed class HostAutomationPatch
{
    public bool? AutoDetectGames { get; set; }
    public int? MonitorIntervalSec { get; set; }
    public int? ShutdownTimerSec { get; set; }
    public string? DefaultCloseMode { get; set; }
    public double? TouchpadSensitivity { get; set; }
    public bool? AutoBackupSaves { get; set; }
    public int? MaxSaveBackupsPerGame { get; set; }
}

public sealed class HostSettingsPatch
{
    public string? GameFolder { get; set; }
    public string? ServerIp { get; set; }
    public int? Port { get; set; }
    public int? FrontendPort { get; set; }
    public int? DiscoveryUdpPort { get; set; }
    public string? AuthToken { get; set; }
    public string? WolMac { get; set; }
    public string? WolBroadcastIp { get; set; }
    public string? UploadFolder { get; set; }
    public string? AllowedTailscaleIps { get; set; }
    public string? TailscaleMagicDnsHost { get; set; }
    public string? ExtraAllowedOrigins { get; set; }
    public bool? EnableCloudSaves { get; set; }
    public HostAutomationPatch? Automation { get; set; }
}

/// <summary>
/// Serviço nativo de configuração tipada em %ProgramData%\GameLauncher\host-config.json:
/// - Elimina definitivamente o uso de arquivos .env e a pasta legada backend\
/// - Protege AUTH_TOKEN exclusivamente via Windows DPAPI (dpapi:v1:)
/// - Migra automaticamente um .env legado único na inicialização e o remove com segurança
/// - Não persiste nem exige chaves individuais de Steam/SteamGridDB ou credenciais pessoais de Supabase
/// </summary>
public sealed class HostConfigService
{
    public const int DefaultApiPort = 3060;
    public const int DefaultFrontendPort = 8060;
    public const int DefaultDiscoveryUdpPort = 3061;
    public const string DefaultSupabaseUrl = "https://kcsodwqmcadgxsfobhcw.supabase.co";
    public const string DefaultSupabaseAnonKey = "sb_publishable_qGyfbpTYJ2hFyiYxI6I7XQ_Tb7JXR97";
    public const string DefaultGithubRepo = "IgorCarlosDias/GameLauncher";
    public const string FallbackVersion = "1.32.1";

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true
    };

    private readonly object _lock = new();
    private HostConfigModel _model = new();
    private string _plainAuthToken = string.Empty;
    private string _rawStoredAuthToken = string.Empty;

    public HostPaths Paths { get; }
    public string AppVersion { get; }
    public bool MigratedLegacyEnv { get; private set; }

    public HostConfigService(HostPaths paths, bool allowTokenGeneration = true)
    {
        Paths = paths;
        AppVersion = DetectAppVersion(paths.RootDir);
        LoadAndMigrate(allowTokenGeneration);
    }

    public int Port { get { lock (_lock) return ValidatePort(GetEnvInt("PORT") ?? _model.Port, DefaultApiPort); } }

    /// <summary>Porta HTTPS/WSS da rede local (certificado próprio fixado no app): sempre API + 2 (3062 por padrão).</summary>
    public int TlsPort => Port + 2;
    public int FrontendPort { get { lock (_lock) return ValidatePort(GetEnvInt("FRONTEND_PORT") ?? _model.FrontendPort, DefaultFrontendPort); } }
    public int DiscoveryUdpPort { get { lock (_lock) return ValidatePort(GetEnvInt("DISCOVERY_UDP_PORT") ?? _model.DiscoveryUdpPort, DefaultDiscoveryUdpPort); } }
    public string ServerIp { get { lock (_lock) return FirstNonEmpty(Environment.GetEnvironmentVariable("SERVER_IP"), _model.ServerIp, "127.0.0.1"); } }
    public string GameFolder { get { lock (_lock) return FirstNonEmpty(Environment.GetEnvironmentVariable("GAME_FOLDER"), _model.GameFolder); } }
    public string ApiToken { get { lock (_lock) return FirstNonEmpty(Environment.GetEnvironmentVariable("AUTH_TOKEN"), Environment.GetEnvironmentVariable("API_TOKEN"), _plainAuthToken); } }
    public string SupabaseUrl => DefaultSupabaseUrl;
    public string SupabaseKey => DefaultSupabaseAnonKey;
    public string WolMac { get { lock (_lock) return FirstNonEmpty(Environment.GetEnvironmentVariable("WOL_MAC"), _model.WolMac); } }
    public string WolBroadcastIp { get { lock (_lock) return FirstNonEmpty(Environment.GetEnvironmentVariable("WOL_BROADCAST_IP"), _model.WolBroadcastIp); } }
    public string UploadFolder { get { lock (_lock) return FirstNonEmpty(Environment.GetEnvironmentVariable("UPLOAD_FOLDER"), _model.UploadFolder); } }
    public string AllowedTailscaleIps { get { lock (_lock) return FirstNonEmpty(Environment.GetEnvironmentVariable("ALLOWED_TAILSCALE_IPS"), _model.AllowedTailscaleIps); } }
    public string TailscaleMagicDnsHost { get { lock (_lock) return FirstNonEmpty(Environment.GetEnvironmentVariable("TAILSCALE_MAGICDNS_HOST"), _model.TailscaleMagicDnsHost); } }
    public string ExtraAllowedOrigins { get { lock (_lock) return FirstNonEmpty(Environment.GetEnvironmentVariable("EXTRA_ALLOWED_ORIGINS"), _model.ExtraAllowedOrigins); } }
    // Origem das atualizações fixa no binário: o agente elevado e o serviço (SYSTEM) baixam e executam
    // instaladores/APKs daqui, então nem o host-config.json nem variáveis de ambiente podem redirecionar.
    public string GithubRepo => DefaultGithubRepo;
    public bool EnableCloudSaves { get { lock (_lock) return _model.EnableCloudSaves; } }
    public double TouchpadSensitivity { get { lock (_lock) return _model.Automation.TouchpadSensitivity; } }
    public bool AutoDetectGames { get { lock (_lock) return _model.Automation.AutoDetectGames; } }

    public void ReloadFromDisk()
    {
        LoadAndMigrate(allowTokenGeneration: false);
    }

    private void LoadAndMigrate(bool allowTokenGeneration)
    {
        lock (_lock)
        {
            bool dirty = false;
            bool fileExisted = File.Exists(Paths.ConfigFilePath);

            if (fileExisted)
            {
                try
                {
                    var raw = File.ReadAllText(Paths.ConfigFilePath, Encoding.UTF8);
                    var loaded = JsonSerializer.Deserialize<HostConfigModel>(raw, JsonOpts);
                    if (loaded is not null)
                        _model = loaded;
                }
                catch
                {
                    _model = new HostConfigModel();
                    dirty = true;
                }
            }
            else
            {
                _model = new HostConfigModel();
                dirty = true;
            }

            // Normaliza portas
            _model.Port = ValidatePort(_model.Port, DefaultApiPort);
            _model.FrontendPort = ValidatePort(_model.FrontendPort, DefaultFrontendPort);
            _model.DiscoveryUdpPort = ValidatePort(_model.DiscoveryUdpPort, DefaultDiscoveryUdpPort);
            _model.ServerIp = string.IsNullOrWhiteSpace(_model.ServerIp) ? "127.0.0.1" : _model.ServerIp.Trim();
            _model.GithubRepo = string.IsNullOrWhiteSpace(_model.GithubRepo) ? DefaultGithubRepo : _model.GithubRepo.Trim();
            _model.Automation ??= new HostAutomationSettings();
            _model.Automation.Normalize();

            _rawStoredAuthToken = (_model.AuthToken ?? string.Empty).Trim();
            _plainAuthToken = string.IsNullOrEmpty(_rawStoredAuthToken)
                ? string.Empty
                : SecretStore.Unprotect(_rawStoredAuthToken);

            // Migração única automática de .env legado (somente quando não estiver em modo efêmero de teste)
            if (!_model.LegacyEnvMigrated && Environment.GetEnvironmentVariable("GAMELAUNCHER_SKIP_LEGACY_MIGRATION") != "1")
            {
                if (TryMigrateLegacyEnvLocked())
                {
                    MigratedLegacyEnv = true;
                    dirty = true;
                }
                _model.LegacyEnvMigrated = true;
                dirty = true;
            }

            // Gera AUTH_TOKEN aleatório protegido via DPAPI se ainda não houver nenhum configurado
            // (se houver um ciphertext dpapi:v1: de outra conta Windows como LocalSystem, preserva-o intacto!)
            bool hasUnreadableForeignDpapi = string.IsNullOrEmpty(_plainAuthToken) && SecretStore.IsProtected(_rawStoredAuthToken);
            if (allowTokenGeneration && string.IsNullOrEmpty(_plainAuthToken) && !hasUnreadableForeignDpapi)
            {
                var envTok = FirstNonEmpty(
                    Environment.GetEnvironmentVariable("AUTH_TOKEN"),
                    Environment.GetEnvironmentVariable("API_TOKEN"));
                _plainAuthToken = !string.IsNullOrWhiteSpace(envTok)
                    ? envTok
                    : "gl_sec_" + Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
                _rawStoredAuthToken = SecretStore.Protect(_plainAuthToken);
                _model.AuthToken = _rawStoredAuthToken;
                dirty = true;
            }
            else if (!string.IsNullOrEmpty(_plainAuthToken) && !SecretStore.IsProtected(_rawStoredAuthToken))
            {
                // Migra token eventualmente salvo em texto puro no JSON para DPAPI
                _rawStoredAuthToken = SecretStore.Protect(_plainAuthToken);
                _model.AuthToken = _rawStoredAuthToken;
                dirty = true;
            }

            if (dirty && Environment.GetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV") != "1")
            {
                TryPersistLocked();
            }
        }
    }

    private bool TryMigrateLegacyEnvLocked()
    {
        var candidates = new List<string>
        {
            Path.Combine(Paths.DataDir, ".env"),
            Path.Combine(Paths.RootDir, "data", ".env"),
            Path.Combine(Paths.RootDir, ".env")
        };

        var migratedValues = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var foundFiles = new List<string>();

        foreach (var candidate in candidates.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            if (!File.Exists(candidate)) continue;
            foundFiles.Add(candidate);
            try
            {
                foreach (var rawLine in File.ReadAllLines(candidate, Encoding.UTF8))
                {
                    var line = rawLine.Trim();
                    if (string.IsNullOrEmpty(line) || line.StartsWith('#')) continue;
                    int eq = line.IndexOf('=');
                    if (eq <= 0) continue;

                    var key = line[..eq].Trim();
                    var val = line[(eq + 1)..].Trim();
                    if (val.Length >= 2 && ((val.StartsWith('"') && val.EndsWith('"')) || (val.StartsWith('\'') && val.EndsWith('\''))))
                        val = val[1..^1];

                    if (!string.IsNullOrWhiteSpace(val) && !migratedValues.ContainsKey(key))
                        migratedValues[key] = SecurityGuard.SanitizeEnvValue(val);
                }
            }
            catch
            {
                // Ignora arquivo ilegível
            }
        }

        if (foundFiles.Count == 0) return false;

        if (migratedValues.TryGetValue("PORT", out var pStr) && int.TryParse(pStr, out int pVal))
            _model.Port = ValidatePort(pVal, DefaultApiPort);
        if (migratedValues.TryGetValue("FRONTEND_PORT", out var feStr) && int.TryParse(feStr, out int feVal))
            _model.FrontendPort = ValidatePort(feVal, DefaultFrontendPort);
        if (migratedValues.TryGetValue("DISCOVERY_UDP_PORT", out var udpStr) && int.TryParse(udpStr, out int udpVal))
            _model.DiscoveryUdpPort = ValidatePort(udpVal, DefaultDiscoveryUdpPort);
        if (migratedValues.TryGetValue("GAME_FOLDER", out var gf) && string.IsNullOrWhiteSpace(_model.GameFolder))
            _model.GameFolder = gf;
        if (migratedValues.TryGetValue("SERVER_IP", out var sip) && (_model.ServerIp == "127.0.0.1" || string.IsNullOrWhiteSpace(_model.ServerIp)))
            _model.ServerIp = sip;
        if (migratedValues.TryGetValue("WOL_MAC", out var wm) && string.IsNullOrWhiteSpace(_model.WolMac))
            _model.WolMac = wm;
        if (migratedValues.TryGetValue("WOL_BROADCAST_IP", out var wb) && string.IsNullOrWhiteSpace(_model.WolBroadcastIp))
            _model.WolBroadcastIp = wb;
        if (migratedValues.TryGetValue("UPLOAD_FOLDER", out var uf) && string.IsNullOrWhiteSpace(_model.UploadFolder))
            _model.UploadFolder = uf;
        if (migratedValues.TryGetValue("ALLOWED_TAILSCALE_IPS", out var tsAcl) && string.IsNullOrWhiteSpace(_model.AllowedTailscaleIps))
            _model.AllowedTailscaleIps = tsAcl;
        if (migratedValues.TryGetValue("TAILSCALE_MAGICDNS_HOST", out var tsDns) && string.IsNullOrWhiteSpace(_model.TailscaleMagicDnsHost))
            _model.TailscaleMagicDnsHost = tsDns;
        if (migratedValues.TryGetValue("EXTRA_ALLOWED_ORIGINS", out var extra) && string.IsNullOrWhiteSpace(_model.ExtraAllowedOrigins))
            _model.ExtraAllowedOrigins = extra;

        var legacyTok = FirstNonEmpty(
            migratedValues.GetValueOrDefault("AUTH_TOKEN"),
            migratedValues.GetValueOrDefault("API_TOKEN"),
            migratedValues.GetValueOrDefault("VITE_API_TOKEN"));
        if (!string.IsNullOrWhiteSpace(legacyTok) && string.IsNullOrWhiteSpace(_plainAuthToken))
        {
            _plainAuthToken = legacyTok;
            _rawStoredAuthToken = SecretStore.Protect(legacyTok);
            _model.AuthToken = _rawStoredAuthToken;
        }

        // Remove com segurança os .env legados (ou arquiva como .env.migrated caso bloqueado)
        // Nota: nunca apaga um .env da raiz do repositório git de desenvolvimento se .git existir
        bool isDevRepo = Directory.Exists(Path.Combine(Paths.RootDir, ".git"));
        foreach (var f in foundFiles)
        {
            if (isDevRepo && string.Equals(f, Path.Combine(Paths.RootDir, ".env"), StringComparison.OrdinalIgnoreCase))
                continue;
            try
            {
                File.Delete(f);
            }
            catch
            {
                try { File.Move(f, f + ".migrated", overwrite: true); } catch { }
            }
        }

        return true;
    }

    public void UpdateSettings(HostSettingsPatch patch)
    {
        lock (_lock)
        {
            if (patch.GameFolder is not null) _model.GameFolder = SecurityGuard.SanitizeEnvValue(patch.GameFolder);
            if (patch.ServerIp is not null) _model.ServerIp = string.IsNullOrWhiteSpace(patch.ServerIp) ? "127.0.0.1" : SecurityGuard.SanitizeEnvValue(patch.ServerIp);
            if (patch.Port.HasValue) _model.Port = ValidatePort(patch.Port.Value, _model.Port);
            if (patch.FrontendPort.HasValue) _model.FrontendPort = ValidatePort(patch.FrontendPort.Value, _model.FrontendPort);
            if (patch.DiscoveryUdpPort.HasValue) _model.DiscoveryUdpPort = ValidatePort(patch.DiscoveryUdpPort.Value, _model.DiscoveryUdpPort);
            if (patch.WolMac is not null) _model.WolMac = SecurityGuard.SanitizeEnvValue(patch.WolMac);
            if (patch.WolBroadcastIp is not null) _model.WolBroadcastIp = SecurityGuard.SanitizeEnvValue(patch.WolBroadcastIp);
            if (patch.UploadFolder is not null) _model.UploadFolder = SecurityGuard.SanitizeEnvValue(patch.UploadFolder);
            if (patch.AllowedTailscaleIps is not null) _model.AllowedTailscaleIps = SecurityGuard.SanitizeEnvValue(patch.AllowedTailscaleIps);
            if (patch.TailscaleMagicDnsHost is not null) _model.TailscaleMagicDnsHost = SecurityGuard.SanitizeEnvValue(patch.TailscaleMagicDnsHost);
            if (patch.ExtraAllowedOrigins is not null) _model.ExtraAllowedOrigins = SecurityGuard.SanitizeEnvValue(patch.ExtraAllowedOrigins);

            if (patch.Automation is { } auto)
            {
                var a = _model.Automation ??= new HostAutomationSettings();
                if (auto.AutoDetectGames.HasValue) a.AutoDetectGames = auto.AutoDetectGames.Value;
                if (auto.MonitorIntervalSec.HasValue) a.MonitorIntervalSec = auto.MonitorIntervalSec.Value;
                if (auto.ShutdownTimerSec.HasValue) a.ShutdownTimerSec = auto.ShutdownTimerSec.Value;
                if (auto.DefaultCloseMode is not null) a.DefaultCloseMode = auto.DefaultCloseMode;
                if (auto.TouchpadSensitivity.HasValue) a.TouchpadSensitivity = auto.TouchpadSensitivity.Value;
                if (auto.AutoBackupSaves.HasValue) a.AutoBackupSaves = auto.AutoBackupSaves.Value;
                if (auto.MaxSaveBackupsPerGame.HasValue) a.MaxSaveBackupsPerGame = auto.MaxSaveBackupsPerGame.Value;
                a.Normalize();
            }

            if (!string.IsNullOrWhiteSpace(patch.AuthToken))
            {
                _plainAuthToken = SecurityGuard.SanitizeEnvValue(patch.AuthToken);
                _rawStoredAuthToken = SecretStore.Protect(_plainAuthToken);
                _model.AuthToken = _rawStoredAuthToken;
            }
            else
            {
                // Preserva o token DPAPI existente intacto mesmo quando a Bandeja salva gameFolder
                _model.AuthToken = _rawStoredAuthToken;
            }

            if (Environment.GetEnvironmentVariable("GAMELAUNCHER_EPHEMERAL_ENV") != "1")
            {
                TryPersistLocked();
            }
        }
    }

    public object GetMaskedSettingsSnapshot(WolTarget wolTarget, string effectiveUploadFolder)
    {
        lock (_lock)
        {
            var token = ApiToken;
            bool hasToken = !string.IsNullOrWhiteSpace(token) || SecretStore.IsProtected(_rawStoredAuthToken);

            return new
            {
                gameFolder = GameFolder,
                serverIp = ServerIp,
                port = Port.ToString(),
                frontendPort = FrontendPort.ToString(),
                discoveryUdpPort = DiscoveryUdpPort.ToString(),
                hasApiToken = hasToken,
                apiTokenHint = string.IsNullOrWhiteSpace(token) ? (hasToken ? "••••DPAPI" : "") : SecurityGuard.MaskSecretHint(token),
                supabaseUrl = SupabaseUrl,
                hasSupabaseKey = true,
                wolMac = WolMac,
                wolBroadcastIp = WolBroadcastIp,
                detectedWolMac = wolTarget.Mac,
                detectedWolBroadcastIp = wolTarget.BroadcastIp,
                detectedWolInterface = wolTarget.InterfaceName,
                uploadFolder = UploadFolder,
                effectiveUploadFolder,
                dataDir = Paths.DataDir,
                version = AppVersion,
                automation = new
                {
                    autoDetectGames = _model.Automation.AutoDetectGames,
                    monitorIntervalSec = _model.Automation.MonitorIntervalSec,
                    shutdownTimerSec = _model.Automation.ShutdownTimerSec,
                    defaultCloseMode = _model.Automation.DefaultCloseMode,
                    touchpadSensitivity = _model.Automation.TouchpadSensitivity,
                    autoBackupSaves = _model.Automation.AutoBackupSaves,
                    maxSaveBackupsPerGame = _model.Automation.MaxSaveBackupsPerGame,
                    uploadFolder = UploadFolder
                }
            };
        }
    }

    private void TryPersistLocked()
    {
        try
        {
            Directory.CreateDirectory(Paths.DataDir);
            var tmp = Paths.ConfigFilePath + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(_model, JsonOpts), new UTF8Encoding(false));
            File.Move(tmp, Paths.ConfigFilePath, overwrite: true);
        }
        catch
        {
            // Não interrompe operação se permissão estiver restrita
        }
    }

    private static int ValidatePort(int candidate, int fallback)
        => candidate is > 0 and <= 65535 ? candidate : fallback;

    private static int? GetEnvInt(string key)
        => int.TryParse(Environment.GetEnvironmentVariable(key), out int val) && val is > 0 and <= 65535 ? val : null;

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
        catch { }
        return FallbackVersion;
    }

    private static string FirstNonEmpty(params string?[] candidates)
        => candidates.FirstOrDefault(c => !string.IsNullOrWhiteSpace(c))?.Trim() ?? string.Empty;
}
