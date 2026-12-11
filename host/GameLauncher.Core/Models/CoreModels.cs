using System.Text.Json.Serialization;

namespace GameLauncher.Core.Models;

public sealed record NetworkInterfaceEntry(
    string Name,
    string Address,
    string Netmask,
    string Mac,
    bool IsTailscale,
    bool IsInternal = false
);

public sealed record WolCandidate(
    string Name,
    string Address,
    string Netmask,
    string Mac,
    string BroadcastIp,
    bool IsVirtual,
    bool IsLan,
    bool IsWired,
    int Score
);

public sealed record WolTarget(
    string Mac,
    string BroadcastIp,
    string LanIp,
    string InterfaceName,
    string Source,
    IReadOnlyList<WolCandidate> Candidates
);

public sealed record HostSnapshot(
    string LanIp,
    string TailscaleIp,
    int Port,
    string Mac,
    string BroadcastIp,
    string Version,
    int TlsPort = 0,
    string TlsSpkiSha256 = ""
);

public sealed class PairedDevice
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = Guid.NewGuid().ToString();

    [JsonPropertyName("name")]
    public string Name { get; set; } = "Dispositivo Android";

    [JsonPropertyName("tokenHash")]
    public string TokenHash { get; set; } = string.Empty;

    [JsonPropertyName("createdAt")]
    public string CreatedAt { get; set; } = DateTime.UtcNow.ToString("O");

    [JsonPropertyName("lastUsedAt")]
    public string LastUsedAt { get; set; } = string.Empty;

    /// <summary>"owner" (conta dona do PC) ou "guest" (convidado local aprovado no PC).</summary>
    [JsonPropertyName("role")]
    public string Role { get; set; } = PairedDeviceRoles.Owner;

    /// <summary>Conta que pareou este aparelho (vazio em tokens locais e pareamentos antigos).</summary>
    [JsonPropertyName("accountId")]
    public string AccountId { get; set; } = string.Empty;

    /// <summary>Nome legível da conta, quando a nuvem informar.</summary>
    [JsonPropertyName("accountLabel")]
    public string AccountLabel { get; set; } = string.Empty;

    /// <summary>
    /// ID da instalação do app no celular (UUID). Vazio em vínculos antigos.
    /// Mesmo ID + mesma conta = mesmo aparelho: um novo pareamento atualiza esta linha.
    /// </summary>
    [JsonPropertyName("installId")]
    public string InstallId { get; set; } = string.Empty;
}

/// <summary>Nome do aparelho: sanitização na entrada e texto de exibição com fallback.</summary>
public static class PairedDeviceNames
{
    public const int MaxLength = 60;
    public const string Unnamed = "Dispositivo sem nome";
    public const string LegacyDefault = "Dispositivo Android";

    /// <summary>Remove controle/invisíveis e "&lt;&gt;", normaliza espaços e limita a 60 caracteres visíveis.</summary>
    public static string Sanitize(string? raw) => Sanitize(raw, MaxLength);

    /// <summary>
    /// Mesmo saneamento com outro limite. Usado também no rótulo da conta exibido no diálogo de aprovação
    /// do PC: sem isto, quebras de linha e caracteres de direção (RLO) no nome do perfil permitiam montar
    /// um texto enganoso induzindo o dono a clicar em "Transferir".
    /// </summary>
    public static string Sanitize(string? raw, int maxLength)
    {
        if (string.IsNullOrWhiteSpace(raw)) return string.Empty;
        var sb = new System.Text.StringBuilder(raw.Length);
        bool lastSpace = false;
        foreach (var ch in raw.Normalize(System.Text.NormalizationForm.FormC))
        {
            var cat = char.GetUnicodeCategory(ch);
            if (ch is '<' or '>') continue;
            bool space = char.IsWhiteSpace(ch) || cat is System.Globalization.UnicodeCategory.Control
                or System.Globalization.UnicodeCategory.Format
                or System.Globalization.UnicodeCategory.LineSeparator
                or System.Globalization.UnicodeCategory.ParagraphSeparator;
            if (space)
            {
                if (!lastSpace && sb.Length > 0) sb.Append(' ');
                lastSpace = true;
                continue;
            }
            sb.Append(ch);
            lastSpace = false;
        }
        var text = sb.ToString().Trim();
        var info = new System.Globalization.StringInfo(text);
        return info.LengthInTextElements <= maxLength ? text : info.SubstringByTextElements(0, maxLength).Trim();
    }

    /// <summary>
    /// Texto principal da lista: o nome do celular; vazio → "Dispositivo sem nome"; nome padrão
    /// antigo ("Dispositivo Android") ganha o ID curto para diferenciar aparelhos iguais.
    /// </summary>
    public static string Display(string? name, string? id)
    {
        var clean = Sanitize(name);
        var shortId = ShortId(id);
        if (clean.Length == 0) return shortId.Length > 0 ? $"{Unnamed} (#{shortId})" : Unnamed;
        if (string.Equals(clean, LegacyDefault, StringComparison.OrdinalIgnoreCase) && shortId.Length > 0)
            return $"{clean} (#{shortId})";
        return clean;
    }

    public static string ShortId(string? id)
    {
        var hex = new string((id ?? string.Empty).Where(char.IsLetterOrDigit).ToArray());
        return hex.Length >= 4 ? hex[..4].ToLowerInvariant() : string.Empty;
    }
}

public static class PairedDeviceRoles
{
    public const string Owner = "owner";
    public const string Guest = "guest";

    public static string Normalize(string? role)
        => string.Equals(role?.Trim(), Guest, StringComparison.OrdinalIgnoreCase) ? Guest : Owner;
}

/// <summary>Resultado da verificação de um token de aparelho.</summary>
public enum DeviceTokenState
{
    Invalid,
    Valid,
    /// <summary>Token conhecido, mas o aparelho ainda espera aprovação no PC.</summary>
    PendingApproval
}

public sealed class HostIdentity
{
    [JsonPropertyName("hostId")]
    public string HostId { get; set; } = string.Empty;

    [JsonPropertyName("userId")]
    public string UserId { get; set; } = string.Empty;

    [JsonPropertyName("hostname")]
    public string Hostname { get; set; } = Environment.MachineName;

    [JsonPropertyName("hostSecret")]
    public string HostSecret { get; set; } = string.Empty;

    [JsonPropertyName("localSecret")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? LegacyLocalSecret { get; set; }

    [JsonPropertyName("pairedAt")]
    public string PairedAt { get; set; } = string.Empty;

    [JsonPropertyName("pairedDevices")]
    public List<PairedDevice> PairedDevices { get; set; } = new();
}

public sealed class GameRecord
{
    [JsonPropertyName("id")]
    public long Id { get; set; }

    [JsonPropertyName("name")]
    public string Name { get; set; } = string.Empty;

    [JsonPropertyName("custom_name")]
    public string? CustomName { get; set; }

    [JsonPropertyName("path")]
    public string Path { get; set; } = string.Empty;

    [JsonPropertyName("extension")]
    public string? Extension { get; set; }

    [JsonPropertyName("cover")]
    public string? Cover { get; set; }

    [JsonPropertyName("resolved_exe")]
    public string? ResolvedExe { get; set; }

    [JsonPropertyName("steam_id")]
    public string? SteamId { get; set; }

    [JsonPropertyName("play_time")]
    public long PlayTime { get; set; }

    [JsonPropertyName("play_count")]
    public long PlayCount { get; set; }

    [JsonPropertyName("favorite")]
    public int Favorite { get; set; }

    [JsonPropertyName("last_played")]
    public string? LastPlayed { get; set; }

    [JsonPropertyName("genre")]
    public string? Genre { get; set; }

    [JsonPropertyName("save_path")]
    public string? SavePath { get; set; }

    [JsonPropertyName("save_auto_backup")]
    public int SaveAutoBackup { get; set; } = 1;

    [JsonPropertyName("last_save_hash")]
    public string? LastSaveHash { get; set; }

    [JsonPropertyName("last_save_backup_at")]
    public string? LastSaveBackupAt { get; set; }

    /// <summary>Data (ISO UTC) da última edição manual do tempo; base do merge com a nuvem.</summary>
    [JsonPropertyName("playtime_manual_at")]
    public string? PlaytimeManualAt { get; set; }

    /// <summary>1 = tempo alterado localmente e ainda não confirmado pela nuvem.</summary>
    [JsonPropertyName("playtime_dirty")]
    public int PlaytimeDirty { get; set; } = 1;

    [JsonPropertyName("playtime_synced_at")]
    public string? PlaytimeSyncedAt { get; set; }
}

public sealed class SessionRecord
{
    [JsonPropertyName("id")]
    public long Id { get; set; }

    [JsonPropertyName("game_id")]
    public long GameId { get; set; }

    [JsonPropertyName("started_at")]
    public string? StartedAt { get; set; }

    [JsonPropertyName("ended_at")]
    public string? EndedAt { get; set; }

    [JsonPropertyName("duration")]
    public long Duration { get; set; }
}

public sealed class AchievementRecord
{
    [JsonPropertyName("id")]
    public long Id { get; set; }

    [JsonPropertyName("game_id")]
    public long GameId { get; set; }

    [JsonPropertyName("steam_id")]
    public string SteamId { get; set; } = string.Empty;

    [JsonPropertyName("api_name")]
    public string ApiName { get; set; } = string.Empty;

    [JsonPropertyName("name")]
    public string Name { get; set; } = string.Empty;

    [JsonPropertyName("description")]
    public string? Description { get; set; }

    [JsonPropertyName("icon_url")]
    public string? IconUrl { get; set; }

    [JsonPropertyName("icon_gray_url")]
    public string? IconGrayUrl { get; set; }

    [JsonPropertyName("hidden")]
    public int Hidden { get; set; }

    [JsonPropertyName("achieved")]
    public int Achieved { get; set; }

    [JsonPropertyName("unlock_time")]
    public long UnlockTime { get; set; }

    [JsonPropertyName("updated_at")]
    public string? UpdatedAt { get; set; }
}

public sealed class SaveBackupRecord
{
    [JsonPropertyName("id")]
    public long Id { get; set; }

    [JsonPropertyName("cloud_id")]
    public long? CloudId { get; set; }

    [JsonPropertyName("game_id")]
    public long GameId { get; set; }

    [JsonPropertyName("game_identifier")]
    public string GameIdentifier { get; set; } = string.Empty;

    [JsonPropertyName("storage_path")]
    public string StoragePath { get; set; } = string.Empty;

    [JsonPropertyName("part_count")]
    public int PartCount { get; set; } = 1;

    [JsonPropertyName("file_size")]
    public long FileSize { get; set; }

    [JsonPropertyName("uncompressed_size")]
    public long UncompressedSize { get; set; }

    [JsonPropertyName("file_count")]
    public int FileCount { get; set; }

    [JsonPropertyName("file_hash")]
    public string FileHash { get; set; } = string.Empty;

    [JsonPropertyName("save_path")]
    public string? SavePath { get; set; }

    [JsonPropertyName("source")]
    public string Source { get; set; } = "manual";

    [JsonPropertyName("device_name")]
    public string? DeviceName { get; set; }

    [JsonPropertyName("created_at")]
    public string CreatedAt { get; set; } = string.Empty;
}

public sealed class ActiveGameState
{
    [JsonPropertyName("gameId")]
    public long GameId { get; set; }

    [JsonPropertyName("name")]
    public string Name { get; set; } = string.Empty;

    [JsonPropertyName("cover")]
    public string? Cover { get; set; }

    [JsonPropertyName("startedAt")]
    public string StartedAt { get; set; } = DateTime.UtcNow.ToString("O");

    [JsonPropertyName("elapsedSeconds")]
    public long ElapsedSeconds { get; set; }

    [JsonPropertyName("pid")]
    public int? Pid { get; set; }

    [JsonPropertyName("processName")]
    public string? ProcessName { get; set; }

    [JsonPropertyName("steamId")]
    public string? SteamId { get; set; }

    /// <summary>Alias de <see cref="GameId"/>: o app identifica jogos em execução por <c>id</c>.</summary>
    [JsonPropertyName("id")]
    public long Id => GameId;

    /// <summary>"manual" (iniciado pelo app) ou "auto" (detectado em execução no PC).</summary>
    [JsonPropertyName("source")]
    public string Source { get; set; } = "manual";
}
