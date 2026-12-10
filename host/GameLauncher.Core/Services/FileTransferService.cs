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
        // Executáveis e scripts clássicos
        ".exe", ".bat", ".cmd", ".ps1", ".psm1", ".psd1", ".lnk", ".vbs", ".vbe",
        ".js", ".jse", ".wsf", ".wsh", ".scr", ".msi", ".msp", ".mst", ".com",
        ".pif", ".reg", ".hta", ".cpl", ".dll", ".sys", ".jar",
        // Atalhos e formatos que o Windows executa/abre via shell
        ".url", ".msc", ".chm", ".hlp", ".inf", ".scf", ".ws", ".wsc", ".sct", ".vb",
        ".ps1xml", ".ps2xml", ".psc1", ".psc2", ".msh", ".msh1", ".msh2", ".mshxml",
        ".settingcontent-ms", ".library-ms", ".search-ms", ".searchconnector-ms",
        ".application", ".appref-ms", ".appx", ".appxbundle", ".msix", ".msixbundle", ".appinstaller",
        ".gadget", ".xll", ".mof", ".diagcab", ".shb", ".shs", ".ocx", ".drv", ".efi",
        ".vhd", ".vhdx"
    };

    /// <summary>
    /// Pastas onde o serviço (LocalSystem) nunca deve gravar arquivos recebidos remotamente:
    /// sistema, programas instalados, menus/inicialização automática e a própria instalação do GameLauncher.
    /// </summary>
    public static IReadOnlyList<string> GetProtectedRoots(IEnumerable<string>? extraRoots = null)
    {
        var roots = new List<string>();
        void Add(string? path)
        {
            if (string.IsNullOrWhiteSpace(path)) return;
            try { roots.Add(NormalizeDir(path)); } catch { }
        }

        foreach (var sf in new[]
        {
            Environment.SpecialFolder.Windows, Environment.SpecialFolder.System, Environment.SpecialFolder.SystemX86,
            Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86,
            Environment.SpecialFolder.CommonProgramFiles, Environment.SpecialFolder.CommonProgramFilesX86,
            Environment.SpecialFolder.StartMenu, Environment.SpecialFolder.CommonStartMenu,
            Environment.SpecialFolder.Startup, Environment.SpecialFolder.CommonStartup
        })
        {
            Add(Environment.GetFolderPath(sf));
        }

        var progData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        if (!string.IsNullOrWhiteSpace(progData)) Add(Path.Combine(progData, "Microsoft"));
        Add(AppContext.BaseDirectory);

        if (extraRoots is not null)
            foreach (var r in extraRoots) Add(r);

        return roots;
    }

    /// <summary>True quando o caminho é raiz de unidade, UNC, sistema/programas, menu Iniciar/Startup ou pasta protegida.</summary>
    /// <summary>
    /// Pastas que não podem virar "pasta de jogos": o launcher executa o que encontra nela.
    /// Bloqueia Windows, ProgramData (inclui os dados do GameLauncher), Inicializar, raiz de unidade e
    /// caminhos de rede. Program Files continua permitido (bibliotecas da Steam ficam lá).
    /// </summary>
    public static bool IsForbiddenGameFolder(string? rawPath)
    {
        if (string.IsNullOrWhiteSpace(rawPath)) return true;
        string full;
        try { full = NormalizeDir(rawPath); }
        catch { return true; }

        if (full.StartsWith(@"\\", StringComparison.Ordinal) || full.StartsWith("//", StringComparison.Ordinal))
            return true;

        var root = Path.GetPathRoot(full);
        if (!string.IsNullOrEmpty(root) && string.Equals(NormalizeDir(root), full, StringComparison.OrdinalIgnoreCase))
            return true;

        foreach (var sf in new[]
        {
            Environment.SpecialFolder.Windows, Environment.SpecialFolder.CommonApplicationData,
            Environment.SpecialFolder.Startup, Environment.SpecialFolder.CommonStartup,
            Environment.SpecialFolder.StartMenu, Environment.SpecialFolder.CommonStartMenu
        })
        {
            var dir = Environment.GetFolderPath(sf);
            if (string.IsNullOrWhiteSpace(dir)) continue;
            try
            {
                if (IsSameOrInside(full, NormalizeDir(dir))) return true;
            }
            catch { }
        }
        return false;
    }

    public static bool IsProtectedPath(string? rawPath, IEnumerable<string>? extraRoots = null)
    {
        if (string.IsNullOrWhiteSpace(rawPath)) return true;
        string full;
        try { full = NormalizeDir(rawPath); }
        catch { return true; }

        if (full.StartsWith(@"\\", StringComparison.Ordinal) || full.StartsWith("//", StringComparison.Ordinal))
            return true; // UNC / compartilhamentos de rede

        var root = Path.GetPathRoot(full);
        if (!string.IsNullOrEmpty(root) && string.Equals(NormalizeDir(root), full, StringComparison.OrdinalIgnoreCase))
            return true; // raiz da unidade (C:\)

        var probe = full + Path.DirectorySeparatorChar;
        foreach (var marker in new[] { "systemprofile", @"\Start Menu\", @"\AppData\Roaming\Microsoft\", @"\AppData\Local\Microsoft\" })
        {
            if (probe.Contains(marker, StringComparison.OrdinalIgnoreCase)) return true;
        }

        foreach (var protectedRoot in GetProtectedRoots(extraRoots))
        {
            if (IsSameOrInside(full, protectedRoot)) return true;
        }
        return false;
    }

    /// <summary>True quando um caminho é igual ou está dentro do outro (em qualquer direção).</summary>
    public static bool PathsOverlap(string? a, string? b)
    {
        if (string.IsNullOrWhiteSpace(a) || string.IsNullOrWhiteSpace(b)) return false;
        try
        {
            var na = NormalizeDir(a);
            var nb = NormalizeDir(b);
            return IsSameOrInside(na, nb) || IsSameOrInside(nb, na);
        }
        catch { return false; }
    }

    private static bool IsSameOrInside(string path, string root)
    {
        if (string.Equals(path, root, StringComparison.OrdinalIgnoreCase)) return true;
        return path.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
               path.StartsWith(root + Path.AltDirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
    }

    private static string NormalizeDir(string path)
    {
        var full = Path.GetFullPath(path.Trim());
        var root = Path.GetPathRoot(full) ?? string.Empty;
        return full.Length > root.Length ? full.TrimEnd('\\', '/') : full;
    }

    /// <summary>
    /// Marca o arquivo recebido com Mark-of-the-Web (Zone.Identifier, ZoneId=3) para que o Windows/SmartScreen
    /// trate o conteúdo como vindo da internet ao ser aberto.
    /// </summary>
    public static void ApplyMarkOfTheWeb(string filePath)
    {
        if (!OperatingSystem.IsWindows()) return;
        try
        {
            File.WriteAllText(filePath + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=GameLauncher-Remote-Upload\r\n");
        }
        catch { }
    }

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

    public static (bool Valid, string? NormalizedPath, string? ErrorMessage) ValidateCustomUploadFolder(string? rawPath, IEnumerable<string>? extraProtectedRoots = null)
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

        if (IsProtectedPath(full, extraProtectedRoots))
        {
            return (false, null, "Diretório de sistema ou protegido não permitido para recebimento de arquivos.");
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
