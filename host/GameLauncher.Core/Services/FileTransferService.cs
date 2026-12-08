using System.Text.RegularExpressions;

namespace GameLauncher.Core.Services;

/// <summary>
/// Sanitização de nomes de arquivo, bloqueio de extensões executáveis e resolução sem sobrescrita
/// para uploads remotos (/system/files/upload).
/// </summary>
public static partial class FileTransferService
{
    public static readonly HashSet<string> WindowsReservedNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "CON", "PRN", "AUX", "NUL",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
    };

    public static readonly HashSet<string> BlockedUploadExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".exe", ".bat", ".cmd", ".ps1", ".psm1", ".psd1", ".lnk", ".vbs", ".vbe",
        ".js", ".jse", ".wsf", ".wsh", ".scr", ".msi", ".msp", ".mst", ".com",
        ".pif", ".reg", ".hta", ".cpl", ".dll", ".sys", ".jar"
    };

    [GeneratedRegex(@"[\x00-\x1f\x7f<>:""/\\|?*]+", RegexOptions.Compiled)]
    private static partial Regex InvalidCharsRegex();

    [GeneratedRegex(@"^[\s.]+|[\s.]+$", RegexOptions.Compiled)]
    private static partial Regex LeadingTrailingDotsSpacesRegex();

    public static bool IsBlockedUploadExtension(string? filename)
    {
        var clean = (filename ?? string.Empty).Trim().ToLowerInvariant();
        var ext = Path.GetExtension(clean);
        return !string.IsNullOrEmpty(ext) && BlockedUploadExtensions.Contains(ext);
    }

    public static string GetDefaultUploadFolder()
    {
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        if (!string.IsNullOrWhiteSpace(home) &&
            !home.Contains("systemprofile", StringComparison.OrdinalIgnoreCase) &&
            !home.Contains(@"\Windows\System32", StringComparison.OrdinalIgnoreCase))
        {
            return Path.Combine(home, "Downloads", "GameLauncher");
        }

        // Quando rodando como Windows Service (LocalSystem em Session 0),
        // evita C:\Windows\System32\config\systemprofile usando %ProgramData%\GameLauncher\Downloads.
        var progData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        if (string.IsNullOrWhiteSpace(progData)) progData = @"C:\ProgramData";
        return Path.Combine(progData, "GameLauncher", "Downloads");
    }

    public static (bool Valid, string? NormalizedPath, string? ErrorMessage) ValidateCustomUploadFolder(string? rawPath)
    {
        var trimmed = (rawPath ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(trimmed))
            return (true, string.Empty, null);

        string full;
        try
        {
            full = Path.GetFullPath(trimmed);
        }
        catch
        {
            return (false, null, "Pasta não encontrada no PC. Verifique o caminho e tente novamente.");
        }

        if (full.Contains("systemprofile", StringComparison.OrdinalIgnoreCase) ||
            full.Contains(@"\Windows\System32", StringComparison.OrdinalIgnoreCase))
        {
            return (false, null, "Diretório de sistema não permitido para recebimento de arquivos.");
        }

        if (!Directory.Exists(full))
            return (false, null, "Pasta não encontrada no PC. Verifique o caminho e tente novamente.");

        // Valida permissão real de escrita no diretório
        var probePath = Path.Combine(full, $".gl_write_probe_{Guid.NewGuid():N}");
        try
        {
            File.WriteAllText(probePath, "ok");
            File.Delete(probePath);
        }
        catch
        {
            return (false, null, "Sem permissão de escrita na pasta informada no PC.");
        }

        return (true, full, null);
    }

    public static string ResolveUploadFolder(string? configuredPath = null)
    {
        var candidate = !string.IsNullOrWhiteSpace(configuredPath)
            ? configuredPath.Trim()
            : (Environment.GetEnvironmentVariable("UPLOAD_FOLDER") ?? string.Empty).Trim();

        if (!string.IsNullOrEmpty(candidate) && !candidate.Contains("systemprofile", StringComparison.OrdinalIgnoreCase))
        {
            return Path.GetFullPath(candidate);
        }

        var def = GetDefaultUploadFolder();
        try { Directory.CreateDirectory(def); } catch { }
        return def;
    }

    public static string SanitizeUploadFilename(string? rawName)
    {
        var name = (rawName ?? string.Empty).Trim();
        try { name = Uri.UnescapeDataString(name); } catch { }

        name = name.Replace('\\', '/');
        int lastSlash = name.LastIndexOf('/');
        if (lastSlash >= 0) name = name[(lastSlash + 1)..];

        name = InvalidCharsRegex().Replace(name, "_");
        name = LeadingTrailingDotsSpacesRegex().Replace(name, string.Empty);

        if (string.IsNullOrEmpty(name)) return "arquivo.bin";

        var ext = Path.GetExtension(name);
        var baseName = string.IsNullOrEmpty(ext) ? name : name[..^ext.Length];

        if (WindowsReservedNames.Contains(baseName))
            baseName = "_" + baseName;

        int maxBaseLen = Math.Max(1, 180 - ext.Length);
        if (baseName.Length > maxBaseLen)
            baseName = baseName[..maxBaseLen];

        var finalName = (baseName + ext).Trim();
        return string.IsNullOrEmpty(finalName) ? "arquivo.bin" : finalName;
    }

    public static (string FileName, string FilePath) ResolveUniqueFilePath(string destDir, string safeFilename)
    {
        var ext = Path.GetExtension(safeFilename);
        var baseName = string.IsNullOrEmpty(ext) ? safeFilename : safeFilename[..^ext.Length];

        string candidateName = safeFilename;
        string candidatePath = Path.Combine(destDir, candidateName);
        int counter = 1;

        while (File.Exists(candidatePath) && counter < 10000)
        {
            candidateName = $"{baseName} ({counter}){ext}";
            candidatePath = Path.Combine(destDir, candidateName);
            counter++;
        }

        if (File.Exists(candidatePath))
            throw new IOException("Não foi possível gerar um nome de arquivo único sem sobrescrever.");

        return (candidateName, candidatePath);
    }
}
