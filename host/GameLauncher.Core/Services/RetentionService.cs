namespace GameLauncher.Core.Services;

/// <summary>
/// Serviço de retenção e limpeza segura de dados antigos:
/// - Logs locais (&gt; 14 dias)
/// - Arquivos temporários de atualização (&gt; 3 dias) em %ProgramData%\GameLauncher\updates e %TEMP%\GameLauncherUpdate
/// - Backups de segurança pré-restauração (&gt; 7 dias) em save_safety_backups
/// - Sessões brutas antigas (&gt; 90 dias) em lotes controlados, preservando 100% do tempo consolidado em games.play_time
/// Nunca toca em covers\, host-config.json, host-identity.json ou database.sqlite.
/// </summary>
public sealed class RetentionService
{
    public static readonly TimeSpan LogRetention = TimeSpan.FromDays(14);
    public static readonly TimeSpan TempUpdateRetention = TimeSpan.FromDays(3);
    public static readonly TimeSpan SafetyBackupRetention = TimeSpan.FromDays(7);
    public static readonly TimeSpan RawSessionRetention = TimeSpan.FromDays(90);

    private readonly HostPaths _paths;
    private readonly DatabaseService _db;

    public RetentionService(HostPaths paths, DatabaseService db)
    {
        _paths = paths;
        _db = db;
    }

    public async Task<(int DeletedFiles, int DeletedSessions)> RunCleanupAsync(DateTime? nowUtc = null)
    {
        var now = nowUtc ?? DateTime.UtcNow;
        int deletedFiles = 0;

        deletedFiles += PruneOldFilesInDirectory(_paths.LogsDir, "*", now - LogRetention);
        deletedFiles += PruneOldFilesInDirectory(_paths.TempUpdatesDir, "*", now - TempUpdateRetention);
        deletedFiles += PruneOldFilesInDirectory(Path.Combine(Path.GetTempPath(), "GameLauncherUpdate"), "*", now - TempUpdateRetention);
        deletedFiles += PruneOldFilesInDirectory(Path.Combine(_paths.DataDir, "save_safety_backups"), "*.zip", now - SafetyBackupRetention);

        int deletedSessions = 0;
        try
        {
            var cutoffIso = (now - RawSessionRetention).ToString("O");
            deletedSessions = (int)await _db.ExecuteAsync(
                "DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE ended_at IS NOT NULL AND ended_at < $cutoff LIMIT 200)",
                ("$cutoff", cutoffIso));
        }
        catch
        {
            // Silencioso: nunca interrompe o serviço por erro transitório de retenção
        }

        return (deletedFiles, deletedSessions);
    }

    public static int PruneOldFilesInDirectory(string dirPath, string searchPattern, DateTime cutoffUtc)
    {
        if (string.IsNullOrWhiteSpace(dirPath) || !Directory.Exists(dirPath))
            return 0;

        var fullBase = Path.GetFullPath(dirPath);
        var prefix = fullBase.EndsWith(Path.DirectorySeparatorChar) ? fullBase : fullBase + Path.DirectorySeparatorChar;
        int removed = 0;

        try
        {
            foreach (var file in Directory.EnumerateFiles(fullBase, searchPattern, SearchOption.TopDirectoryOnly))
            {
                var fullFile = Path.GetFullPath(file);
                if (!fullFile.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                    continue;

                var info = new FileInfo(fullFile);
                if (info.LastWriteTimeUtc < cutoffUtc)
                {
                    try
                    {
                        info.Delete();
                        removed++;
                    }
                    catch { }
                }
            }
        }
        catch { }

        return removed;
    }
}
