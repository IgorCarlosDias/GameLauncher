using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using GameLauncher.Core.Models;
using GameLauncher.Core.Security;

namespace GameLauncher.Core.Services;

public sealed record SavePathValidation(bool Valid, string? ResolvedPath, string? Message);

/// <summary>
/// Backup e restauração de saves com validação estrita contra diretórios do sistema operacional,
/// compactação ZIP nativa com proteção contra Zip-Slip e backups locais de segurança.
/// </summary>
public sealed class SaveBackupService
{
    public const long MaxCloudQuotaBytes = 25L * 1024 * 1024; // 25 MB por usuário
    public const long MaxSingleSaveBytes = 10L * 1024 * 1024; // 10 MB por arquivo de save
    public const int MaxSnapshotsPerGame = 2;                 // 2 snapshots mais recentes por jogo

    private readonly DatabaseService _db;
    private readonly HostPaths _paths;

    public static (bool Allowed, string? Message) ValidateCloudQuota(long newFileSizeBytes, long currentTotalUsedBytes)
    {
        if (newFileSizeBytes > MaxSingleSaveBytes)
            return (false, $"Arquivo de save excede o limite de {MaxSingleSaveBytes / (1024 * 1024)} MB por arquivo.");
        if (currentTotalUsedBytes + newFileSizeBytes > MaxCloudQuotaBytes)
            return (false, $"Espaço na Nuvem insuficiente (limite de {MaxCloudQuotaBytes / (1024 * 1024)} MB por usuário). Remova backups antigos antes de enviar.");
        return (true, null);
    }

    public SaveBackupService(DatabaseService db, HostPaths paths)
    {
        _db = db;
        _paths = paths;
    }

    public static SavePathValidation ValidateSavePath(string? candidatePath, string? appRootDir = null)
    {
        var raw = (candidatePath ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(raw))
            return new SavePathValidation(false, null, "Caminho da pasta de save vazio.");

        string resolved;
        try { resolved = Path.GetFullPath(raw).TrimEnd('\\', '/'); }
        catch { return new SavePathValidation(false, null, "Caminho de diretório inválido."); }

        var root = (Path.GetPathRoot(resolved) ?? string.Empty).TrimEnd('\\', '/');
        if (string.Equals(resolved, root, StringComparison.OrdinalIgnoreCase))
            return new SavePathValidation(false, null, "Não é permitido selecionar a raiz do disco como pasta de save.");

        var userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var localLow = string.IsNullOrEmpty(userProfile) ? "" : Path.Combine(userProfile, "AppData", "LocalLow");
        var docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        var publicDocs = Path.Combine(Environment.GetEnvironmentVariable("PUBLIC") ?? @"C:\Users\Public", "Documents");
        var savedGames = string.IsNullOrEmpty(userProfile) ? "" : Path.Combine(userProfile, "Saved Games");

        var forbiddenExact = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        void AddForbidden(string? p)
        {
            if (!string.IsNullOrWhiteSpace(p))
            {
                try { forbiddenExact.Add(Path.GetFullPath(p).TrimEnd('\\', '/')); } catch { }
            }
        }

        AddForbidden(userProfile);
        AddForbidden(appData);
        AddForbidden(localAppData);
        AddForbidden(localLow);
        AddForbidden(docs);
        AddForbidden(string.IsNullOrEmpty(docs) ? null : Path.Combine(docs, "My Games"));
        AddForbidden(publicDocs);
        AddForbidden(savedGames);
        AddForbidden(Environment.GetEnvironmentVariable("WINDIR") ?? @"C:\Windows");
        AddForbidden(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles));
        AddForbidden(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86));
        AddForbidden(appRootDir);

        if (forbiddenExact.Contains(resolved))
            return new SavePathValidation(false, null, "Diretório de sistema protegido não pode ser usado como pasta de save.");

        var winDir = Path.GetFullPath(Environment.GetEnvironmentVariable("WINDIR") ?? @"C:\Windows").TrimEnd('\\', '/');
        if (resolved.StartsWith(winDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            return new SavePathValidation(false, null, "Subpastas do Windows não podem ser usadas como pasta de save.");

        return new SavePathValidation(true, resolved, null);
    }

    public static string? DetectSavePath(GameRecord game)
    {
        if (!string.IsNullOrWhiteSpace(game.SavePath) && Directory.Exists(game.SavePath))
            return game.SavePath;

        var cleanName = Regex.Replace(game.CustomName ?? game.Name ?? "", @"[^a-zA-Z0-9\s]", "").Trim();
        if (string.IsNullOrWhiteSpace(cleanName)) return null;

        var userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var searchRoots = new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "My Games"),
            Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
            Path.Combine(userProfile, "Saved Games"),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            Path.Combine(userProfile, "AppData", "LocalLow"),
        };

        var token = NormalizeToken(cleanName);
        if (token.Length < 4) return null;

        foreach (var root in searchRoots)
        {
            if (!Directory.Exists(root)) continue;
            try
            {
                foreach (var dir in Directory.EnumerateDirectories(root))
                {
                    var dirName = Path.GetFileName(dir);
                    if (NormalizeToken(dirName).Contains(token, StringComparison.Ordinal))
                    {
                        if (ValidateSavePath(dir).Valid) return dir;
                    }
                }
            }
            catch { }
        }
        return null;
    }

    public async Task<object> BackupGameAsync(GameRecord game, string source = "manual")
    {
        var savePath = game.SavePath;
        var validation = ValidateSavePath(savePath, _paths.RootDir);
        if (!validation.Valid || string.IsNullOrEmpty(validation.ResolvedPath))
            return new { success = false, message = validation.Message ?? "Pasta de save não configurada ou inválida." };

        if (!Directory.Exists(validation.ResolvedPath))
            return new { success = false, message = "A pasta de save configurada não existe neste PC." };

        // O serviço lê como SYSTEM: uma junction na pasta de save viraria leitura de arquivos protegidos
        if (ReparsePointGuard.HasReparsePointInPath(validation.ResolvedPath))
            return new { success = false, message = "A pasta de save é um atalho de pasta (junction/link) e não pode ser copiada com segurança." };

        var backupsDir = Path.Combine(_paths.DataDir, "save_backups");
        Directory.CreateDirectory(backupsDir);

        var slug = GenreAndCoverService.SanitizeCoverName(game.CustomName ?? game.Name);
        var stamp = DateTime.UtcNow.ToString("yyyyMMdd_HHmmss");
        var zipName = $"{slug}_{stamp}.zip";
        var zipPath = Path.Combine(backupsDir, zipName);

        long uncompressed = 0;
        int fileCount = 0;

        (fileCount, uncompressed) = WriteSafeZip(validation.ResolvedPath, zipPath);

        if (fileCount == 0)
        {
            try { File.Delete(zipPath); } catch { }
            return new { success = false, message = "Nenhum arquivo encontrado na pasta de save." };
        }

        var zipInfo = new FileInfo(zipPath);
        var quotaSummary = await GetStorageQuotaSummaryAsync();
        var (allowed, quotaErr) = ValidateCloudQuota(zipInfo.Length, quotaSummary.UsedBytes);
        if (!allowed)
        {
            try { File.Delete(zipPath); } catch { }
            return new { success = false, message = quotaErr ?? "Cota de armazenamento de saves excedida." };
        }

        string hash;
        await using (var rs = File.OpenRead(zipPath))
            hash = Convert.ToHexString(await SHA256.HashDataAsync(rs)).ToLowerInvariant();

        var nowIso = DateTime.UtcNow.ToString("O");
        var rec = new SaveBackupRecord
        {
            GameId = game.Id,
            GameIdentifier = slug,
            StoragePath = zipPath,
            PartCount = 1,
            FileSize = zipInfo.Length,
            UncompressedSize = uncompressed,
            FileCount = fileCount,
            FileHash = hash,
            SavePath = validation.ResolvedPath,
            Source = source,
            DeviceName = Environment.MachineName,
            CreatedAt = nowIso
        };

        rec.Id = await _db.InsertSaveBackupAsync(rec);
        await _db.ExecuteAsync(
            "UPDATE games SET last_save_hash = $h, last_save_backup_at = $at WHERE id = $id",
            ("$h", hash),
            ("$at", nowIso),
            ("$id", game.Id));

        // Rotação automática: mantém apenas os 2 snapshots mais recentes por jogo
        var allForGame = await _db.GetSaveBackupsAsync(game.Id);
        foreach (var old in allForGame.Skip(MaxSnapshotsPerGame))
        {
            if (!string.IsNullOrWhiteSpace(old.StoragePath) && File.Exists(old.StoragePath))
            {
                try { File.Delete(old.StoragePath); } catch { }
            }
            await _db.ExecuteAsync("DELETE FROM save_backups WHERE id = $id", ("$id", old.Id));
        }

        return new { success = true, backup = rec };
    }

    public Task<(long UsedBytes, long MaxBytes, long MaxFileBytes, int MaxSnapshotsPerGame)> GetStorageQuotaSummaryAsync()
    {
        var backupsDir = Path.Combine(_paths.DataDir, "save_backups");
        long used = 0;
        if (Directory.Exists(backupsDir))
        {
            used = Directory.EnumerateFiles(backupsDir, "*.zip").Sum(f => new FileInfo(f).Length);
        }
        return Task.FromResult((used, MaxCloudQuotaBytes, MaxSingleSaveBytes, MaxSnapshotsPerGame));
    }

    public async Task<object> RestoreBackupAsync(GameRecord game, long backupId)
    {
        var rec = await _db.GetSaveBackupByIdAsync(backupId);
        if (rec is null || rec.GameId != game.Id)
            return new { success = false, message = "Backup não encontrado." };

        var targetDir = !string.IsNullOrWhiteSpace(game.SavePath) ? game.SavePath : rec.SavePath;
        var validation = ValidateSavePath(targetDir, _paths.RootDir);
        if (!validation.Valid || string.IsNullOrEmpty(validation.ResolvedPath))
            return new { success = false, message = validation.Message ?? "Destino de restauração inválido." };

        if (!File.Exists(rec.StoragePath))
            return new { success = false, message = "Arquivo de backup local não encontrado." };

        // A restauração grava como SYSTEM: destino redirecionado por junction/link permitiria escrever em pastas do sistema
        if (ReparsePointGuard.HasReparsePointInPath(validation.ResolvedPath))
            return new { success = false, message = "O destino da restauração é um atalho de pasta (junction/link): restauração recusada." };

        // Backup de segurança antes de restaurar
        if (Directory.Exists(validation.ResolvedPath))
        {
            var safetyDir = Path.Combine(_paths.DataDir, "save_safety_backups");
            Directory.CreateDirectory(safetyDir);
            var safetyZip = Path.Combine(safetyDir, $"pre_restore_{game.Id}_{DateTime.UtcNow:yyyyMMdd_HHmmss}.zip");
            try { WriteSafeZip(validation.ResolvedPath, safetyZip); } catch { }
        }

        try
        {
            ExtractZipSafe(rec.StoragePath, validation.ResolvedPath);
        }
        catch (InvalidDataException ex)
        {
            return new { success = false, message = ex.Message };
        }
        return new { success = true, message = "Save restaurado com sucesso.", restoredTo = validation.ResolvedPath };
    }

    /// <summary>
    /// Compacta a pasta sem seguir junctions/links e sem hardlinks (o serviço lê como SYSTEM).
    /// Devolve (arquivos, bytes descompactados).
    /// </summary>
    public static (int FileCount, long Uncompressed) WriteSafeZip(string sourceDir, string zipPath)
    {
        int fileCount = 0;
        long uncompressed = 0;
        using var fs = new FileStream(zipPath, FileMode.Create, FileAccess.Write, FileShare.None);
        using var archive = new ZipArchive(fs, ZipArchiveMode.Create);
        foreach (var file in ReparsePointGuard.EnumerateRegularFiles(sourceDir))
        {
            var rel = Path.GetRelativePath(sourceDir, file).Replace('\\', '/');
            if (rel.StartsWith("..", StringComparison.Ordinal) || Path.IsPathRooted(rel)) continue;
            uncompressed += new FileInfo(file).Length;
            fileCount++;
            archive.CreateEntryFromFile(file, rel, CompressionLevel.Optimal);
        }
        return (fileCount, uncompressed);
    }

    /// <summary>
    /// Extração ZIP segura: bloqueia Zip-Slip e, como grava como SYSTEM, recusa qualquer junction/link no
    /// caminho de destino e nunca escreve através de link simbólico ou hardlink já existente.
    /// </summary>
    public static void ExtractZipSafe(string zipPath, string destinationDir)
    {
        var destFull = Path.GetFullPath(destinationDir);
        if (ReparsePointGuard.HasReparsePointInPath(destFull))
            throw new InvalidDataException("Destino da restauração é um atalho de pasta (junction/link).");
        Directory.CreateDirectory(destFull);
        var destPrefix = destFull.EndsWith(Path.DirectorySeparatorChar) ? destFull : destFull + Path.DirectorySeparatorChar;

        using var archive = ZipFile.OpenRead(zipPath);
        foreach (var entry in archive.Entries)
        {
            if (string.IsNullOrEmpty(entry.Name)) continue; // diretório
            var outPath = Path.GetFullPath(Path.Combine(destFull, entry.FullName));
            if (!outPath.StartsWith(destPrefix, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException($"Entrada ZIP maliciosa (Zip-Slip bloqueado): {entry.FullName}");

            var parent = Path.GetDirectoryName(outPath);
            if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
            // Revalida logo antes de gravar: uma subpasta trocada por junction depois da primeira checagem
            if (ReparsePointGuard.HasReparsePointInPath(outPath))
                throw new InvalidDataException($"Caminho redirecionado por junction/link na restauração: {entry.FullName}");

            // Arquivo existente com outro nome (hardlink) seria alterado fora da pasta: remove o vínculo e cria um novo
            if (File.Exists(outPath)) File.Delete(outPath);
            using var input = entry.Open();
            using var output = new FileStream(outPath, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            input.CopyTo(output);
        }
    }

    private static string NormalizeToken(string s)
        => Regex.Replace(s.ToLowerInvariant(), @"[^a-z0-9]", string.Empty);
}
