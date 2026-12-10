using GameLauncher.Core.Models;
using Microsoft.Data.Sqlite;

namespace GameLauncher.Core.Services;

/// <summary>
/// Camada SQLite nativa (Microsoft.Data.Sqlite) 100% compatível com o schema de backend/database.js.
/// </summary>
public sealed class DatabaseService
{
    private readonly string _connectionString;
    private readonly SemaphoreSlim _writeLock = new(1, 1);

    public string DbPath { get; }

    public DatabaseService(string dbPath)
    {
        DbPath = dbPath;
        var dir = Path.GetDirectoryName(dbPath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

        var builder = new SqliteConnectionStringBuilder
        {
            DataSource = dbPath,
            Mode = SqliteOpenMode.ReadWriteCreate,
            Cache = SqliteCacheMode.Shared,
            DefaultTimeout = 10
        };
        _connectionString = builder.ToString();
    }

    private SqliteConnection OpenConnection()
    {
        var conn = new SqliteConnection(_connectionString);
        conn.Open();
        using var pragma = conn.CreateCommand();
        pragma.CommandText = "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;";
        pragma.ExecuteNonQuery();
        return conn;
    }

    public async Task InitAsync()
    {
        await _writeLock.WaitAsync();
        try
        {
            using var conn = OpenConnection();

            await ExecuteNonQueryInternalAsync(conn, """
                CREATE TABLE IF NOT EXISTS games (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT,
                    custom_name TEXT,
                    path TEXT UNIQUE,
                    extension TEXT,
                    cover TEXT,
                    resolved_exe TEXT,
                    steam_id TEXT,
                    play_time INTEGER DEFAULT 0,
                    play_count INTEGER DEFAULT 0,
                    favorite INTEGER DEFAULT 0,
                    last_played TEXT,
                    genre TEXT,
                    save_path TEXT,
                    save_auto_backup INTEGER DEFAULT 1,
                    last_save_hash TEXT,
                    last_save_backup_at TEXT
                )
                """);

            // Migrações idempotentes para bancos existentes
            var existingCols = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using (var colCmd = conn.CreateCommand())
            {
                colCmd.CommandText = "PRAGMA table_info(games)";
                using var reader = await colCmd.ExecuteReaderAsync();
                while (await reader.ReadAsync())
                    existingCols.Add(reader.GetString(1));
            }

            (string Col, string Sql)[] migrations =
            {
                ("custom_name", "ALTER TABLE games ADD COLUMN custom_name TEXT"),
                ("extension", "ALTER TABLE games ADD COLUMN extension TEXT"),
                ("cover", "ALTER TABLE games ADD COLUMN cover TEXT"),
                ("resolved_exe", "ALTER TABLE games ADD COLUMN resolved_exe TEXT"),
                ("last_played", "ALTER TABLE games ADD COLUMN last_played TEXT"),
                ("genre", "ALTER TABLE games ADD COLUMN genre TEXT"),
                ("save_path", "ALTER TABLE games ADD COLUMN save_path TEXT"),
                ("save_auto_backup", "ALTER TABLE games ADD COLUMN save_auto_backup INTEGER DEFAULT 1"),
                ("last_save_hash", "ALTER TABLE games ADD COLUMN last_save_hash TEXT"),
                ("last_save_backup_at", "ALTER TABLE games ADD COLUMN last_save_backup_at TEXT"),
                // Sincronização do tempo de jogos locais com a conta (Supabase)
                ("playtime_manual_at", "ALTER TABLE games ADD COLUMN playtime_manual_at TEXT"),
                ("playtime_dirty", "ALTER TABLE games ADD COLUMN playtime_dirty INTEGER DEFAULT 1"),
                ("playtime_synced_at", "ALTER TABLE games ADD COLUMN playtime_synced_at TEXT"),
            };

            foreach (var (col, sql) in migrations)
            {
                if (!existingCols.Contains(col))
                {
                    try { await ExecuteNonQueryInternalAsync(conn, sql); } catch { }
                }
            }

            await ExecuteNonQueryInternalAsync(conn, """
                CREATE TABLE IF NOT EXISTS sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    game_id INTEGER,
                    started_at TEXT,
                    ended_at TEXT,
                    duration INTEGER
                )
                """);

            await ExecuteNonQueryInternalAsync(conn, """
                CREATE TABLE IF NOT EXISTS app_meta (
                    key TEXT PRIMARY KEY,
                    value TEXT
                )
                """);

            await ExecuteNonQueryInternalAsync(conn, """
                CREATE TABLE IF NOT EXISTS achievements (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    game_id INTEGER NOT NULL,
                    steam_id TEXT NOT NULL,
                    api_name TEXT NOT NULL,
                    name TEXT NOT NULL,
                    description TEXT,
                    icon_url TEXT,
                    icon_gray_url TEXT,
                    hidden INTEGER DEFAULT 0,
                    achieved INTEGER DEFAULT 0,
                    unlock_time INTEGER DEFAULT 0,
                    updated_at TEXT,
                    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
                    UNIQUE(game_id, api_name)
                )
                """);

            await ExecuteNonQueryInternalAsync(conn, "CREATE INDEX IF NOT EXISTS idx_achievements_game_id ON achievements(game_id)");
            await ExecuteNonQueryInternalAsync(conn, "CREATE INDEX IF NOT EXISTS idx_achievements_steam_id ON achievements(steam_id)");

            await ExecuteNonQueryInternalAsync(conn, """
                CREATE TABLE IF NOT EXISTS save_backups (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    cloud_id INTEGER,
                    game_id INTEGER NOT NULL,
                    game_identifier TEXT NOT NULL,
                    storage_path TEXT NOT NULL UNIQUE,
                    part_count INTEGER DEFAULT 1,
                    file_size INTEGER DEFAULT 0,
                    uncompressed_size INTEGER DEFAULT 0,
                    file_count INTEGER DEFAULT 0,
                    file_hash TEXT NOT NULL,
                    save_path TEXT,
                    source TEXT DEFAULT 'manual',
                    device_name TEXT,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
                )
                """);
            await ExecuteNonQueryInternalAsync(conn, "CREATE INDEX IF NOT EXISTS idx_save_backups_game_id ON save_backups(game_id)");
        }
        finally
        {
            _writeLock.Release();
        }
    }

    public async Task<long> ExecuteAsync(string sql, params (string Name, object? Value)[] parameters)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var conn = OpenConnection();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = sql;
            BindParams(cmd, parameters);
            return await cmd.ExecuteNonQueryAsync();
        }
        finally
        {
            _writeLock.Release();
        }
    }

    public async Task<long> ExecuteInsertAsync(string sql, params (string Name, object? Value)[] parameters)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var conn = OpenConnection();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = sql + "; SELECT last_insert_rowid();";
            BindParams(cmd, parameters);
            var scalar = await cmd.ExecuteScalarAsync();
            return scalar is long l ? l : Convert.ToInt64(scalar ?? 0);
        }
        finally
        {
            _writeLock.Release();
        }
    }

    public async Task<List<GameRecord>> GetAllGamesAsync()
    {
        using var conn = OpenConnection();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT * FROM games ORDER BY favorite DESC, COALESCE(custom_name, name) COLLATE NOCASE ASC";
        var list = new List<GameRecord>();
        using var r = await cmd.ExecuteReaderAsync();
        while (await r.ReadAsync())
            list.Add(ReadGame(r));
        return list;
    }

    public async Task<GameRecord?> GetGameByIdAsync(long id)
    {
        using var conn = OpenConnection();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT * FROM games WHERE id = $id";
        cmd.Parameters.AddWithValue("$id", id);
        using var r = await cmd.ExecuteReaderAsync();
        return await r.ReadAsync() ? ReadGame(r) : null;
    }

    public async Task<GameRecord?> GetGameByPathAsync(string gamePath)
    {
        using var conn = OpenConnection();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT * FROM games WHERE path = $path";
        cmd.Parameters.AddWithValue("$path", gamePath);
        using var r = await cmd.ExecuteReaderAsync();
        return await r.ReadAsync() ? ReadGame(r) : null;
    }

    public async Task<long> UpsertScannedGameAsync(
        string name,
        string path,
        string? extension,
        string? resolvedExe,
        string? steamId,
        string? cover,
        string? genre)
    {
        var existing = await GetGameByPathAsync(path);
        if (existing is not null)
        {
            await ExecuteAsync("""
                UPDATE games
                SET extension = COALESCE($ext, extension),
                    resolved_exe = COALESCE($exe, resolved_exe),
                    steam_id = COALESCE(NULLIF(steam_id, ''), $steamId),
                    cover = COALESCE(NULLIF(cover, ''), $cover),
                    genre = COALESCE(NULLIF(genre, ''), $genre)
                WHERE id = $id
                """,
                ("$ext", extension),
                ("$exe", resolvedExe),
                ("$steamId", steamId),
                ("$cover", cover),
                ("$genre", genre),
                ("$id", existing.Id));
            return existing.Id;
        }

        return await ExecuteInsertAsync("""
            INSERT INTO games (name, path, extension, resolved_exe, steam_id, cover, genre)
            VALUES ($name, $path, $ext, $exe, $steamId, $cover, $genre)
            """,
            ("$name", name),
            ("$path", path),
            ("$ext", extension),
            ("$exe", resolvedExe),
            ("$steamId", steamId),
            ("$cover", cover),
            ("$genre", genre));
    }

    public async Task<string?> GetMetaAsync(string key)
    {
        using var conn = OpenConnection();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT value FROM app_meta WHERE key = $k";
        cmd.Parameters.AddWithValue("$k", key);
        var val = await cmd.ExecuteScalarAsync();
        return val is null || val is DBNull ? null : Convert.ToString(val);
    }

    public Task SetMetaAsync(string key, string value)
        => ExecuteAsync(
            "INSERT INTO app_meta (key, value) VALUES ($k, $v) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            ("$k", key),
            ("$v", value));

    public async Task<List<AchievementRecord>> GetAchievementsAsync(long gameId)
    {
        using var conn = OpenConnection();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT * FROM achievements WHERE game_id = $gid ORDER BY achieved DESC, unlock_time DESC, name COLLATE NOCASE ASC";
        cmd.Parameters.AddWithValue("$gid", gameId);
        var list = new List<AchievementRecord>();
        using var r = await cmd.ExecuteReaderAsync();
        while (await r.ReadAsync())
        {
            list.Add(new AchievementRecord
            {
                Id = r.GetInt64(r.GetOrdinal("id")),
                GameId = r.GetInt64(r.GetOrdinal("game_id")),
                SteamId = GetStringOrEmpty(r, "steam_id"),
                ApiName = GetStringOrEmpty(r, "api_name"),
                Name = GetStringOrEmpty(r, "name"),
                Description = GetNullableString(r, "description"),
                IconUrl = GetNullableString(r, "icon_url"),
                IconGrayUrl = GetNullableString(r, "icon_gray_url"),
                Hidden = GetInt32(r, "hidden"),
                Achieved = GetInt32(r, "achieved"),
                UnlockTime = GetInt64(r, "unlock_time"),
                UpdatedAt = GetNullableString(r, "updated_at")
            });
        }
        return list;
    }

    public async Task UpsertAchievementsAsync(long gameId, string steamId, IEnumerable<AchievementRecord> items)
    {
        await _writeLock.WaitAsync();
        try
        {
            using var conn = OpenConnection();
            using var tx = conn.BeginTransaction();
            var now = DateTime.UtcNow.ToString("O");

            foreach (var item in items)
            {
                using var cmd = conn.CreateCommand();
                cmd.Transaction = tx;
                cmd.CommandText = """
                    INSERT INTO achievements (game_id, steam_id, api_name, name, description, icon_url, icon_gray_url, hidden, achieved, unlock_time, updated_at)
                    VALUES ($gid, $sid, $api, $name, $desc, $icon, $iconGray, $hidden, $achieved, $unlock, $updated)
                    ON CONFLICT(game_id, api_name) DO UPDATE SET
                        steam_id = excluded.steam_id,
                        name = excluded.name,
                        description = COALESCE(excluded.description, achievements.description),
                        icon_url = COALESCE(excluded.icon_url, achievements.icon_url),
                        icon_gray_url = COALESCE(excluded.icon_gray_url, achievements.icon_gray_url),
                        hidden = excluded.hidden,
                        achieved = MAX(achievements.achieved, excluded.achieved),
                        unlock_time = CASE WHEN excluded.unlock_time > 0 THEN excluded.unlock_time ELSE achievements.unlock_time END,
                        updated_at = excluded.updated_at
                    """;
                cmd.Parameters.AddWithValue("$gid", gameId);
                cmd.Parameters.AddWithValue("$sid", steamId);
                cmd.Parameters.AddWithValue("$api", item.ApiName);
                cmd.Parameters.AddWithValue("$name", item.Name);
                cmd.Parameters.AddWithValue("$desc", (object?)item.Description ?? DBNull.Value);
                cmd.Parameters.AddWithValue("$icon", (object?)item.IconUrl ?? DBNull.Value);
                cmd.Parameters.AddWithValue("$iconGray", (object?)item.IconGrayUrl ?? DBNull.Value);
                cmd.Parameters.AddWithValue("$hidden", item.Hidden);
                cmd.Parameters.AddWithValue("$achieved", item.Achieved);
                cmd.Parameters.AddWithValue("$unlock", item.UnlockTime);
                cmd.Parameters.AddWithValue("$updated", now);
                await cmd.ExecuteNonQueryAsync();
            }

            tx.Commit();
        }
        finally
        {
            _writeLock.Release();
        }
    }

    public async Task<List<SaveBackupRecord>> GetSaveBackupsAsync(long gameId)
    {
        using var conn = OpenConnection();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT * FROM save_backups WHERE game_id = $gid ORDER BY created_at DESC";
        cmd.Parameters.AddWithValue("$gid", gameId);
        var list = new List<SaveBackupRecord>();
        using var r = await cmd.ExecuteReaderAsync();
        while (await r.ReadAsync())
            list.Add(ReadSaveBackup(r));
        return list;
    }

    public async Task<SaveBackupRecord?> GetSaveBackupByIdAsync(long backupId)
    {
        using var conn = OpenConnection();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT * FROM save_backups WHERE id = $id";
        cmd.Parameters.AddWithValue("$id", backupId);
        using var r = await cmd.ExecuteReaderAsync();
        return await r.ReadAsync() ? ReadSaveBackup(r) : null;
    }

    public async Task<long> InsertSaveBackupAsync(SaveBackupRecord rec)
    {
        return await ExecuteInsertAsync("""
            INSERT INTO save_backups (cloud_id, game_id, game_identifier, storage_path, part_count, file_size, uncompressed_size, file_count, file_hash, save_path, source, device_name, created_at)
            VALUES ($cloudId, $gid, $ident, $spath, $parts, $fsize, $usize, $fcount, $hash, $savePath, $src, $dev, $created)
            """,
            ("$cloudId", rec.CloudId),
            ("$gid", rec.GameId),
            ("$ident", rec.GameIdentifier),
            ("$spath", rec.StoragePath),
            ("$parts", rec.PartCount),
            ("$fsize", rec.FileSize),
            ("$usize", rec.UncompressedSize),
            ("$fcount", rec.FileCount),
            ("$hash", rec.FileHash),
            ("$savePath", rec.SavePath),
            ("$src", rec.Source),
            ("$dev", rec.DeviceName),
            ("$created", rec.CreatedAt));
    }

    public async Task<List<SessionRecord>> GetSessionsAsync(int limit = 100)
    {
        using var conn = OpenConnection();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT * FROM sessions ORDER BY id DESC LIMIT $limit";
        cmd.Parameters.AddWithValue("$limit", limit);
        var list = new List<SessionRecord>();
        using var r = await cmd.ExecuteReaderAsync();
        while (await r.ReadAsync())
        {
            list.Add(new SessionRecord
            {
                Id = r.GetInt64(r.GetOrdinal("id")),
                GameId = GetInt64(r, "game_id"),
                StartedAt = GetNullableString(r, "started_at"),
                EndedAt = GetNullableString(r, "ended_at"),
                Duration = GetInt64(r, "duration")
            });
        }
        return list;
    }

    private static async Task ExecuteNonQueryInternalAsync(SqliteConnection conn, string sql)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        await cmd.ExecuteNonQueryAsync();
    }

    private static void BindParams(SqliteCommand cmd, (string Name, object? Value)[] parameters)
    {
        foreach (var (name, val) in parameters)
            cmd.Parameters.AddWithValue(name, val ?? DBNull.Value);
    }

    private static GameRecord ReadGame(SqliteDataReader r) => new()
    {
        Id = r.GetInt64(r.GetOrdinal("id")),
        Name = GetStringOrEmpty(r, "name"),
        CustomName = GetNullableString(r, "custom_name"),
        Path = GetStringOrEmpty(r, "path"),
        Extension = GetNullableString(r, "extension"),
        Cover = GetNullableString(r, "cover"),
        ResolvedExe = GetNullableString(r, "resolved_exe"),
        SteamId = GetNullableString(r, "steam_id"),
        PlayTime = GetInt64(r, "play_time"),
        PlayCount = GetInt64(r, "play_count"),
        Favorite = GetInt32(r, "favorite"),
        LastPlayed = GetNullableString(r, "last_played"),
        Genre = GetNullableString(r, "genre"),
        SavePath = GetNullableString(r, "save_path"),
        SaveAutoBackup = GetInt32(r, "save_auto_backup", 1),
        LastSaveHash = GetNullableString(r, "last_save_hash"),
        LastSaveBackupAt = GetNullableString(r, "last_save_backup_at"),
        PlaytimeManualAt = GetNullableString(r, "playtime_manual_at"),
        PlaytimeDirty = GetInt32(r, "playtime_dirty", 1),
        PlaytimeSyncedAt = GetNullableString(r, "playtime_synced_at")
    };

    private static SaveBackupRecord ReadSaveBackup(SqliteDataReader r) => new()
    {
        Id = r.GetInt64(r.GetOrdinal("id")),
        CloudId = r.IsDBNull(r.GetOrdinal("cloud_id")) ? null : r.GetInt64(r.GetOrdinal("cloud_id")),
        GameId = GetInt64(r, "game_id"),
        GameIdentifier = GetStringOrEmpty(r, "game_identifier"),
        StoragePath = GetStringOrEmpty(r, "storage_path"),
        PartCount = GetInt32(r, "part_count", 1),
        FileSize = GetInt64(r, "file_size"),
        UncompressedSize = GetInt64(r, "uncompressed_size"),
        FileCount = GetInt32(r, "file_count"),
        FileHash = GetStringOrEmpty(r, "file_hash"),
        SavePath = GetNullableString(r, "save_path"),
        Source = GetStringOrEmpty(r, "source"),
        DeviceName = GetNullableString(r, "device_name"),
        CreatedAt = GetStringOrEmpty(r, "created_at")
    };

    private static string GetStringOrEmpty(SqliteDataReader r, string col)
    {
        int idx = r.GetOrdinal(col);
        return r.IsDBNull(idx) ? string.Empty : r.GetString(idx);
    }

    private static string? GetNullableString(SqliteDataReader r, string col)
    {
        int idx = r.GetOrdinal(col);
        return r.IsDBNull(idx) ? null : r.GetString(idx);
    }

    private static int GetInt32(SqliteDataReader r, string col, int fallback = 0)
    {
        int idx = r.GetOrdinal(col);
        return r.IsDBNull(idx) ? fallback : r.GetInt32(idx);
    }

    private static long GetInt64(SqliteDataReader r, string col, long fallback = 0)
    {
        int idx = r.GetOrdinal(col);
        return r.IsDBNull(idx) ? fallback : r.GetInt64(idx);
    }
}
