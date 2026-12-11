using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Text.Json;
using GameLauncher.Core.Models;
using GameLauncher.Core.Security;
using GameLauncher.Core.Services;
using GameLauncher.Service;
using Microsoft.Extensions.FileProviders;

// Prioridade BelowNormal para nunca disputar CPU com jogos em execução
try { Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.BelowNormal; } catch { }

var builder = WebApplication.CreateBuilder(args);

// Habilita execução nativa como Windows Service (Session 0, Automatic, LocalSystem)
builder.Host.UseWindowsService(o => o.ServiceName = "GameLauncherService");

// Caminhos (%ProgramData%\GameLauncher) e configuração nativa tipada (zero .env / zero pasta backend\)
var hostPaths = new HostPaths();

// Dados do host (identidade, config, banco, instaladores) só para SYSTEM e Administradores.
// Roda ANTES de ler config/identidade: arquivos pré-criados por um usuário comum (dono = ele) ou links
// plantados na pasta seriam lidos/gravados como SYSTEM se a proteção corresse em paralelo.
DataDirectoryAcl.Harden(hostPaths.DataDir, msg => Console.Error.WriteLine(msg));
var hostConfig = new HostConfigService(hostPaths);

// Pasta de instalação gravável por contas comuns = troca do serviço/DLLs executados como SYSTEM
if (DataDirectoryAcl.IsLocalSystem())
{
    foreach (var problem in DataDirectoryAcl.FindNonAdminWritableAncestors(AppContext.BaseDirectory))
        Console.Error.WriteLine($"[Segurança] ALERTA: pasta de instalação gravável por conta sem privilégio: {problem}. Reinstale em Program Files.");
}

// Certificado TLS próprio do PC: HTTPS/WSS na rede local, com a chave pública fixada no app pelo pareamento.
// Se falhar, o serviço segue só em HTTP (o app continua usando a porta antiga).
HostTlsCertificate? hostTls = null;
if (Environment.GetEnvironmentVariable("GAMELAUNCHER_TESTING") != "1")
{
    try { hostTls = HostTlsCertificate.LoadOrCreate(hostPaths.DataDir, msg => Console.Error.WriteLine(msg)); }
    catch (Exception ex) { Console.Error.WriteLine($"HTTPS local indisponível: {ex.Message}"); }
    if (hostTls is not null)
        _ = Task.Run(() => TlsFirewallRule.Ensure(hostConfig.TlsPort, msg => Console.Error.WriteLine(msg)));
}

// Bind seletivo no Kestrel (127.0.0.1 + LAN + Tailscale — nunca 0.0.0.0)
if (Environment.GetEnvironmentVariable("GAMELAUNCHER_TESTING") != "1")
{
    builder.WebHost.ConfigureKestrel(k =>
    {
        // Teto absoluto; o limite real por rota (4 MB por padrão, 512 MB no envio de arquivos)
        // é aplicado pelo SecurityMiddleware a partir da metadata da rota.
        k.Limits.MaxRequestBodySize = 512L * 1024 * 1024;
        // Teto de conexões: WebSockets ainda não autenticados seguram o socket por até 3 s
        k.Limits.MaxConcurrentConnections = 256;
        k.Limits.MaxConcurrentUpgradedConnections = 64;
        var bindAddresses = SecurityGuard.GetSelectiveBindAddresses(hostConfig.ServerIp);
        foreach (var addr in bindAddresses)
        {
            if (!IPAddress.TryParse(addr, out var ip)) continue;
            k.Listen(ip, hostConfig.Port);
            if (hostTls is not null)
                k.Listen(ip, hostConfig.TlsPort, o => o.UseHttps(hostTls.Certificate));
        }
    });
}

// Registro de serviços Core & Service
builder.Services.AddSingleton(hostPaths);
builder.Services.AddSingleton(hostConfig);
builder.Services.AddSingleton(new DatabaseService(hostPaths.DatabasePath));
builder.Services.AddSingleton<AuthFailureTracker>();
builder.Services.AddSingleton(new LocalAdminCredential(LocalAdminKey.LoadOrCreate(hostPaths.DataDir)));
builder.Services.AddSingleton<NativeSystemControl>();
builder.Services.AddSingleton<SystemCommandDispatcher>();
builder.Services.AddSingleton<DiscoveryService>();
builder.Services.AddSingleton<PowerTimerService>();
builder.Services.AddSingleton<GenreAndCoverService>();
builder.Services.AddSingleton<SaveBackupService>();
builder.Services.AddSingleton<RetentionService>();
builder.Services.AddSingleton<GameLibraryService>();
builder.Services.AddSingleton<UpdateServices>();
builder.Services.AddSingleton(sp =>
{
    var cfg = sp.GetRequiredService<HostConfigService>();
    var logger = sp.GetRequiredService<ILogger<HostPairingService>>();
    return new HostPairingService(
        hostPaths.IdentityFilePath,
        () => (cfg.SupabaseUrl, cfg.SupabaseKey),
        () =>
        {
            var wol = WolService.DetectTarget(serverIp: cfg.ServerIp, envMac: cfg.WolMac, envBroadcast: cfg.WolBroadcastIp);
            return new HostSnapshot(
                wol.LanIp,
                HostPairingService.DetectTailscaleIp(),
                cfg.Port,
                wol.Mac,
                wol.BroadcastIp,
                cfg.AppVersion,
                hostTls is null ? 0 : cfg.TlsPort,
                hostTls?.SpkiSha256 ?? string.Empty);
        },
        log: msg => logger.LogInformation("{Msg}", msg));
});
builder.Services.AddSingleton(sp =>
{
    var cfg = sp.GetRequiredService<HostConfigService>();
    var pairing = sp.GetRequiredService<HostPairingService>();
    var logger = sp.GetRequiredService<ILogger<PlaytimeCloudSyncService>>();
    return new PlaytimeCloudSyncService(
        sp.GetRequiredService<DatabaseService>(),
        pairing.GetSyncIdentity,
        () => (cfg.SupabaseUrl, cfg.SupabaseKey),
        log: msg => logger.LogInformation("{Msg}", msg));
});
builder.Services.AddSingleton<WsConnectionManager>();
builder.Services.AddHostedService<HostBackgroundWorker>();

var app = builder.Build();

// Garante banco inicializado antes do primeiro request (importante para WebApplicationFactory em testes)
await app.Services.GetRequiredService<DatabaseService>().InitAsync();

app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(15) });
app.UseMiddleware<SecurityMiddleware>();

// Capas locais (/covers/*)
Directory.CreateDirectory(hostPaths.CoversDir);
app.UseStaticFiles(new StaticFileOptions
{
    FileProvider = new PhysicalFileProvider(hostPaths.CoversDir),
    RequestPath = "/covers"
});

// ===== WebSocket /ws =====
app.Map("/ws", async (HttpContext ctx, WsConnectionManager ws) => await ws.HandleUpgradeAsync(ctx));

// ===== Rotas Públicas (sem segredos) =====
app.MapGet("/", (HostConfigService cfg) => Results.Ok(new
{
    status = "online",
    service = "GameLauncher Host (.NET 8)",
    version = cfg.AppVersion,
    hostname = Environment.MachineName
}));

app.MapGet("/discover", (HostConfigService cfg) =>
{
    var wol = WolService.DetectTarget(serverIp: cfg.ServerIp, envMac: cfg.WolMac, envBroadcast: cfg.WolBroadcastIp);
    return Results.Ok(DiscoveryService.BuildDiscoveryPayload(cfg.Port, cfg.AppVersion, requiresAuth: true, wol, cfg.ServerIp));
});

// ===== Auth Verify =====
app.MapGet("/auth/verify", (HostConfigService cfg) => Results.Ok(new
{
    authenticated = true,
    hostname = Environment.MachineName,
    version = cfg.AppVersion
}));

// ===== Pareamento & Revogação (Loopback-only via middleware) =====
app.MapGet("/host/pairing/status", (HostPairingService pairing) => Results.Ok(pairing.GetStatus()));

app.MapPost("/host/pairing/start", async (HttpRequest req, HostPairingService pairing) =>
{
    try
    {
        var body = await ReadJsonBodyAsync(req);
        var deviceName = GetString(body, "deviceName") ?? "Dispositivo Android";
        var res = await pairing.StartPairingAsync(deviceName);
        return Results.Ok(res);
    }
    catch (InvalidOperationException ex)
    {
        // Mensagens pensadas para o usuário (configuração ausente, recusa da Edge Function)
        return Results.BadRequest(new { success = false, message = ex.Message });
    }
    catch (Exception ex)
    {
        // Falhas de rede/IO: detalhes só no log, nunca na resposta
        app.Logger.LogWarning(ex, "[Pairing] Falha ao gerar código de pareamento");
        return Results.BadRequest(new { success = false, message = "Não foi possível gerar o código agora. Verifique a internet do PC e tente novamente." });
    }
});

app.MapPost("/host/pairing/unlink", (HostPairingService pairing) =>
{
    pairing.UnlinkHost();
    return Results.Ok(new { success = true });
});

app.MapPost("/host/pairing/approve", async (HttpRequest req, HostPairingService pairing) =>
{
    var body = await ReadJsonBodyAsync(req);
    var (ok, message) = pairing.ResolvePendingApproval(GetString(body, "decision"));
    return ok
        ? Results.Ok(new { success = true, message })
        : Results.BadRequest(new { success = false, message });
});

app.MapGet("/host/pairing/devices", (HostPairingService pairing) => Results.Ok(new
{
    success = true,
    devices = pairing.ListDevices()
}));

app.MapDelete("/host/pairing/devices/{id}", (string id, HostPairingService pairing) =>
{
    var (ok, removed) = pairing.RevokeDevice(id);
    return ok
        ? Results.Ok(new { success = true, removed })
        : Results.NotFound(new { success = false, message = "Dispositivo não encontrado." });
});

app.MapPost("/host/pairing/devices/revoke-all", (HostPairingService pairing) =>
{
    var (_, count) = pairing.RevokeAllDevices();
    return Results.Ok(new { success = true, revokedCount = count });
});

// O celular informa o próprio nome (ex.: renomeado nas configurações do Android).
// Fora de /host/pairing: autenticado pelo token do aparelho no middleware; só altera a linha desse token.
app.MapPost("/device/name", async (HttpRequest req, HostPairingService pairing) =>
{
    var body = await ReadJsonBodyAsync(req);
    var name = GetString(body, "deviceName") ?? GetString(body, "device_name");
    var token = SecurityGuard.ExtractRequestToken(req.Headers.Authorization.ToString(), req.Headers["x-api-token"].ToString());
    if (PairedDeviceNames.Sanitize(name).Length == 0)
        return Results.BadRequest(new { success = false, message = "Nome do aparelho inválido." });

    var (found, changed) = pairing.UpdateDeviceName(token, name);
    // Token de API/local (não é de aparelho pareado): nada a atualizar, mas não é erro
    return Results.Ok(new { success = true, found, changed });
});

app.MapPost("/host/pairing/ping", async (HostPairingService pairing) =>
{
    var ok = await pairing.SendHeartbeatOnceAsync();
    return Results.Ok(new { success = ok });
});

// ===== Biblioteca de Jogos =====
app.MapGet("/games", async (DatabaseService db) =>
{
    var games = await db.GetAllGamesAsync();
    return Results.Ok(games.Select(ToFrontendGameDto));
});

app.MapPost("/refresh", async (GameLibraryService library) =>
{
    var games = await library.RefreshLibraryAsync(allowNetwork: true);
    return Results.Ok(new { success = true, count = games.Count, games = games.Select(ToFrontendGameDto) });
});

app.MapPost("/games/{id:long}/favorite", async (long id, DatabaseService db) =>
{
    var game = await db.GetGameByIdAsync(id);
    if (game is null) return Results.NotFound(new { success = false, message = "Jogo não encontrado." });
    int next = game.Favorite == 1 ? 0 : 1;
    await db.ExecuteAsync("UPDATE games SET favorite = $f WHERE id = $id", ("$f", next), ("$id", id));
    return Results.Ok(new { success = true, id, favorite = next == 1 });
});

app.MapGet("/games/{id:long}/covers", async (long id, string? q, DatabaseService db, GenreAndCoverService gc) =>
{
    var game = await db.GetGameByIdAsync(id);
    var query = !string.IsNullOrWhiteSpace(q) ? q : (game?.CustomName ?? game?.Name ?? string.Empty);
    var covers = await gc.SearchSteamGridDbCoversAsync(query);
    return Results.Ok(new { success = true, query, covers });
});

app.MapPut("/games/{id:long}", async (long id, HttpRequest req, DatabaseService db, HostConfigService cfg, GenreAndCoverService gc, PlaytimeCloudSyncService playtimeSync) =>
{
    var game = await db.GetGameByIdAsync(id);
    if (game is null) return Results.NotFound(new { success = false, message = "Jogo não encontrado." });

    var body = await ReadJsonBodyAsync(req);
    var customName = GetString(body, "customName") ?? GetString(body, "custom_name") ?? game.CustomName;
    var genre = GetString(body, "genre") ?? game.Genre;
    var steamId = GetString(body, "steamId") ?? GetString(body, "steam_id") ?? game.SteamId;

    // Texto livre vai para a UI do app e do PC e para a nuvem: sem controles/bidi e com tamanho limitado.
    // steamId entra em steam://rungameid/{id}: só dígitos (sem "//args" repassados ao jogo).
    if (customName is not null) customName = PairedDeviceNames.Sanitize(customName, 120) is { Length: > 0 } cn ? cn : null;
    if (genre is not null) genre = PairedDeviceNames.Sanitize(genre, 60) is { Length: > 0 } gn ? gn : null;
    steamId = string.IsNullOrWhiteSpace(steamId) ? null : steamId.Trim();
    if (steamId is not null && !System.Text.RegularExpressions.Regex.IsMatch(steamId, @"^\d{1,10}$"))
        return Results.BadRequest(new { success = false, message = "Steam AppID inválido (somente números)." });
    var cover = game.Cover;
    var requestedCover = GetString(body, "cover") ?? GetString(body, "coverUrl");
    if (!string.IsNullOrWhiteSpace(requestedCover))
    {
        if (requestedCover.StartsWith("/covers/", StringComparison.Ordinal))
            cover = requestedCover;
        else
            cover = await gc.DownloadSafeCoverAsync(requestedCover, customName ?? game.Name, cfg.Paths.CoversDir)
                    ?? GenreAndCoverService.BuildSafeCoverUrl(requestedCover)
                    ?? game.Cover;
    }

    var savePath = game.SavePath;
    if (body.HasValue && (body.Value.TryGetProperty("savePath", out _) || body.Value.TryGetProperty("save_path", out _)))
    {
        var sp = GetString(body, "savePath") ?? GetString(body, "save_path") ?? string.Empty;
        if (string.IsNullOrWhiteSpace(sp))
        {
            savePath = null;
        }
        else
        {
            var val = SaveBackupService.ValidateSavePath(sp, cfg.Paths.RootDir);
            if (!val.Valid)
                return Results.BadRequest(new { success = false, message = val.Message });
            savePath = val.ResolvedPath;
        }
    }

    // Tempo jogado editável apenas para jogos locais: jogos Steam (.url) têm o tempo sincronizado pela conta Steam.
    var playTime = game.PlayTime;
    var isSteamGame = string.Equals(game.Extension, ".url", StringComparison.OrdinalIgnoreCase);
    if (body.HasValue && (body.Value.TryGetProperty("playTime", out _) || body.Value.TryGetProperty("play_time", out _)))
    {
        var requested = GetLong(body, "playTime") ?? GetLong(body, "play_time");
        if (!requested.HasValue)
        {
            var raw = GetString(body, "playTime") ?? GetString(body, "play_time");
            if (!string.IsNullOrWhiteSpace(raw))
            {
                requested = GameLibraryService.ParseHumanDuration(raw);
                if (!requested.HasValue)
                    return Results.BadRequest(new { success = false, message = "Tempo jogado inválido. Use o formato 00:00h." });
            }
        }
        if (requested.HasValue && requested.Value != game.PlayTime)
        {
            if (isSteamGame)
                return Results.BadRequest(new { success = false, message = "O tempo de jogos da Steam é sincronizado pela conta Steam e não pode ser editado." });
            playTime = Math.Clamp(requested.Value, 0, 100_000L * 3600);
        }
    }
    bool playTimeEdited = playTime != game.PlayTime;

    await db.ExecuteAsync("""
        UPDATE games
        SET custom_name = $cn, genre = $g, steam_id = $sid, cover = $cov, save_path = $sp, play_time = $pt
        WHERE id = $id
        """,
        ("$cn", customName), ("$g", genre), ("$sid", steamId), ("$cov", cover), ("$sp", savePath), ("$pt", playTime), ("$id", id));

    // Edição manual vira a nova base do merge com a nuvem (pode diminuir o tempo); envio em segundo plano
    if (playTimeEdited)
    {
        await db.ExecuteAsync(
            "UPDATE games SET playtime_manual_at = $m, playtime_dirty = 1 WHERE id = $id",
            ("$m", DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture)), ("$id", id));
        playtimeSync.RequestSync("manual_edit");
    }

    // Remove a capa local anterior quando ela deixa de ser usada (evita acúmulo de arquivos duplicados em covers/)
    if (!string.IsNullOrWhiteSpace(game.Cover) &&
        game.Cover.StartsWith("/covers/", StringComparison.Ordinal) &&
        !string.Equals(game.Cover, cover, StringComparison.Ordinal))
    {
        try
        {
            var allGames = await db.GetAllGamesAsync();
            if (!allGames.Any(g => string.Equals(g.Cover, game.Cover, StringComparison.Ordinal)))
            {
                var oldFile = Path.Combine(cfg.Paths.CoversDir, Path.GetFileName(game.Cover));
                if (File.Exists(oldFile)) File.Delete(oldFile);
            }
        }
        catch { }
    }

    var updated = await db.GetGameByIdAsync(id);
    return Results.Ok(new { success = true, game = updated is not null ? ToFrontendGameDto(updated) : null });
}).OwnerOnly();

app.MapPost("/play", async (HttpRequest req, GameLibraryService library) =>
{
    var body = await ReadJsonBodyAsync(req);
    var id = GetLong(body, "id") ?? GetLong(body, "gameId");
    if (!id.HasValue) return Results.BadRequest(new { success = false, message = "ID do jogo obrigatório." });

    var (ok, msg, active) = await library.LaunchGameAsync(id.Value);
    return ok
        ? Results.Ok(new { success = true, message = msg, activeGame = active, activeGames = library.GetActiveGamesSnapshot() })
        : Results.BadRequest(new { success = false, message = msg });
});

// ===== Jogo Ativo =====
app.MapGet("/system/active-game", (GameLibraryService library) =>
{
    var list = library.GetActiveGamesSnapshot();
    return Results.Ok(new { active = list.Count > 0, activeGame = list.FirstOrDefault(), activeGames = list });
});

app.MapPost("/system/close-game", async (HttpRequest req, GameLibraryService library, SystemCommandDispatcher sys) =>
{
    var body = await ReadJsonBodyAsync(req);
    var id = GetLong(body, "id") ?? GetLong(body, "gameId");
    JsonElement fEl = default;
    bool hasForce = body.HasValue && body.Value.TryGetProperty("force", out fEl);
    bool force = !hasForce || (fEl.ValueKind == JsonValueKind.True);

    // Quando force=false sem jogo específico (botão Alt+F4 do Controle Remoto), envia Alt+F4 à janela em foco
    if (!force && !id.HasValue)
    {
        await sys.ExecuteKeyAsync("altf4");
        return Results.Ok(new { success = true, softClose = true, activeGames = library.GetActiveGamesSnapshot() });
    }

    return Results.Ok(await library.CloseGameAsync(id));
});

app.MapPost("/system/clear-active", async (HttpRequest req, GameLibraryService library) =>
{
    var body = await ReadJsonBodyAsync(req);
    var id = GetLong(body, "id");
    if (id.HasValue)
    {
        await library.FinishActiveGameSessionAsync(id.Value, userInitiated: true);
    }
    else
    {
        foreach (var g in library.GetActiveGamesSnapshot())
            await library.FinishActiveGameSessionAsync(g.GameId, userInitiated: true);
    }
    return Results.Ok(new { success = true, activeGames = library.GetActiveGamesSnapshot() });
});

// ===== Saves (controlado pela feature flag EnableCloudSaves) =====
static IResult CloudSavesDisabledResult() => Results.Json(
    new { success = false, disabled = true, message = "Cloud Saves está temporariamente desativado nesta versão." },
    statusCode: StatusCodes.Status503ServiceUnavailable);

app.MapGet("/saves/quota", async (HostConfigService cfg, SaveBackupService saveBackup) =>
{
    if (!cfg.EnableCloudSaves) return CloudSavesDisabledResult();
    var q = await saveBackup.GetStorageQuotaSummaryAsync();
    return Results.Ok(new
    {
        success = true,
        usedBytes = q.UsedBytes,
        maxBytes = q.MaxBytes,
        remainingBytes = Math.Max(0, q.MaxBytes - q.UsedBytes),
        maxFileBytes = q.MaxFileBytes,
        maxSnapshotsPerGame = q.MaxSnapshotsPerGame
    });
});

app.MapGet("/games/{id:long}/saves", async (long id, HostConfigService cfg, DatabaseService db) =>
{
    if (!cfg.EnableCloudSaves) return CloudSavesDisabledResult();
    var game = await db.GetGameByIdAsync(id);
    if (game is null) return Results.NotFound(new { success = false, message = "Jogo não encontrado." });
    var backups = await db.GetSaveBackupsAsync(id);
    return Results.Ok(new
    {
        success = true,
        savePath = game.SavePath ?? string.Empty,
        autoBackup = game.SaveAutoBackup == 1,
        lastBackupAt = game.LastSaveBackupAt,
        backups
    });
});

app.MapPost("/games/{id:long}/saves/detect", async (long id, HostConfigService cfg, DatabaseService db) =>
{
    if (!cfg.EnableCloudSaves) return CloudSavesDisabledResult();
    var game = await db.GetGameByIdAsync(id);
    if (game is null) return Results.NotFound(new { success = false, message = "Jogo não encontrado." });
    var detected = SaveBackupService.DetectSavePath(game);
    if (!string.IsNullOrWhiteSpace(detected))
        await db.ExecuteAsync("UPDATE games SET save_path = $sp WHERE id = $id", ("$sp", detected), ("$id", id));
    return Results.Ok(new { success = !string.IsNullOrWhiteSpace(detected), savePath = detected ?? string.Empty });
}).OwnerOnly();

app.MapPost("/games/{id:long}/saves/backup", async (long id, DatabaseService db, SaveBackupService saves) =>
{
    var game = await db.GetGameByIdAsync(id);
    if (game is null) return Results.NotFound(new { success = false, message = "Jogo não encontrado." });
    return Results.Ok(await saves.BackupGameAsync(game, "manual"));
}).OwnerOnly();

app.MapPost("/games/{id:long}/saves/restore", async (long id, HttpRequest req, DatabaseService db, SaveBackupService saves) =>
{
    var game = await db.GetGameByIdAsync(id);
    if (game is null) return Results.NotFound(new { success = false, message = "Jogo não encontrado." });
    var body = await ReadJsonBodyAsync(req);
    var backupId = GetLong(body, "backupId");
    if (!backupId.HasValue) return Results.BadRequest(new { success = false, message = "backupId obrigatório." });
    return Results.Ok(await saves.RestoreBackupAsync(game, backupId.Value));
}).OwnerOnly();

app.MapDelete("/games/{id:long}/saves/{backupId:long}", async (long id, long backupId, DatabaseService db) =>
{
    var rec = await db.GetSaveBackupByIdAsync(backupId);
    if (rec is null || rec.GameId != id) return Results.NotFound(new { success = false, message = "Backup não encontrado." });
    try { if (File.Exists(rec.StoragePath)) File.Delete(rec.StoragePath); } catch { }
    await db.ExecuteAsync("DELETE FROM save_backups WHERE id = $id", ("$id", backupId));
    return Results.Ok(new { success = true });
}).OwnerOnly();

app.MapPost("/saves/backup-all", async (DatabaseService db, SaveBackupService saves) =>
{
    var games = await db.GetAllGamesAsync();
    int done = 0;
    foreach (var g in games.Where(x => !string.IsNullOrWhiteSpace(x.SavePath)))
    {
        await saves.BackupGameAsync(g, "batch");
        done++;
    }
    return Results.Ok(new { success = true, backedUp = done });
}).OwnerOnly();

// ===== Tempos de Jogo =====
app.MapGet("/times", async (DatabaseService db) =>
{
    var games = await db.GetAllGamesAsync();
    var sessions = await db.GetSessionsAsync(100);
    long gamesPlayTimeSeconds = games.Sum(g => Math.Max(0, g.PlayTime));
    long couchTimeSeconds = sessions.Sum(s => Math.Max(0, s.Duration));
    int playedGamesCount = games.Count(g => g.PlayTime > 0);
    long totalPlayCount = games.Sum(g => Math.Max(0, g.PlayCount));

    return Results.Ok(new
    {
        summary = new
        {
            couchTimeSeconds,
            couchTimeFormatted = GameLibraryService.FormatDurationText(couchTimeSeconds),
            gamesPlayTimeSeconds,
            gamesPlayTimeFormatted = GameLibraryService.FormatDurationText(gamesPlayTimeSeconds),
            totalGames = games.Count,
            playedGamesCount,
            totalSessionsRecorded = sessions.Count,
            totalPlayCount = Math.Max(totalPlayCount, sessions.Count)
        },
        games = games.Select(g => new
        {
            id = g.Id,
            name = g.CustomName ?? g.Name,
            playTime = g.PlayTime,
            playTimeFormatted = GameLibraryService.FormatDurationText(g.PlayTime),
            playCount = g.PlayCount,
            lastPlayed = g.LastPlayed
        }),
        sessions
    });
});

app.MapGet("/times/export", async (DatabaseService db) =>
{
    var games = await db.GetAllGamesAsync();
    return Results.Ok(new
    {
        exportedAt = DateTime.UtcNow.ToString("O"),
        games = games.Select(g => new
        {
            name = g.CustomName ?? g.Name,
            originalName = g.Name,
            path = g.Path,
            steamId = g.SteamId,
            playTime = g.PlayTime,
            playTimeFormatted = GameLibraryService.FormatDurationText(g.PlayTime),
            playCount = g.PlayCount,
            lastPlayed = g.LastPlayed
        })
    });
});

app.MapPost("/times/import", async (HttpRequest req, DatabaseService db, PlaytimeCloudSyncService playtimeSync) =>
{
    var body = await ReadJsonBodyAsync(req);
    if (!body.HasValue || !body.Value.TryGetProperty("games", out var arr) || arr.ValueKind != JsonValueKind.Array)
        return Results.BadRequest(new { success = false, message = "Lista de jogos inválida." });

    var dbGames = await db.GetAllGamesAsync();
    int updated = 0;
    foreach (var item in arr.EnumerateArray())
    {
        var p = GetString(item, "path");
        var nm = GetString(item, "name") ?? GetString(item, "originalName");
        var matched = dbGames.FirstOrDefault(g =>
            (!string.IsNullOrEmpty(p) && g.Path.Equals(p, StringComparison.OrdinalIgnoreCase)) ||
            (!string.IsNullOrEmpty(nm) && (g.Name.Equals(nm, StringComparison.OrdinalIgnoreCase) || (g.CustomName?.Equals(nm, StringComparison.OrdinalIgnoreCase) ?? false))));

        if (matched is null) continue;
        long? pt = GetLong(item, "playTime");
        if (!pt.HasValue) pt = GameLibraryService.ParseHumanDuration(GetString(item, "playTimeFormatted"));
        if (pt.HasValue && pt.Value > matched.PlayTime)
        {
            await db.ExecuteAsync("UPDATE games SET play_time = $pt, playtime_dirty = 1 WHERE id = $id", ("$pt", pt.Value), ("$id", matched.Id));
            updated++;
        }
    }
    if (updated > 0) playtimeSync.RequestSync("import");
    return Results.Ok(new { success = true, updated });
}).OwnerOnly().AllowLargeBody(16L * 1024 * 1024);

// ===== Tempo de jogos locais na conta (Supabase) =====
// Disparado pelo app ao abrir a biblioteca; limitado no serviço e com teto de 10 s para não travar a tela.
app.MapPost("/games/playtime/sync", async (PlaytimeCloudSyncService playtimeSync) =>
{
    var result = await playtimeSync.SyncFromAppAsync(TimeSpan.FromSeconds(10));
    return Results.Ok(new
    {
        success = result.Ok || result.Skipped,
        synced = result.Ok && !result.Skipped,
        sent = result.Sent,
        changed = result.Changed,
        error = result.Ok ? null : result.Error,
        status = await playtimeSync.GetStatusAsync()
    });
});

app.MapGet("/games/playtime/sync-status", async (PlaytimeCloudSyncService playtimeSync)
    => Results.Ok(await playtimeSync.GetStatusAsync()));

app.MapGet("/supabase/status", (HostConfigService cfg) => Results.Ok(new
{
    configured = !string.IsNullOrWhiteSpace(cfg.SupabaseUrl) && !string.IsNullOrWhiteSpace(cfg.SupabaseKey),
    url = cfg.SupabaseUrl
}));

// ===== Settings (GET mascarado, PUT campos sensíveis somente via loopback; zero .env e zero API keys individuais) =====
app.MapGet("/settings", (HostConfigService cfg) =>
{
    cfg.ReloadFromDisk();
    var wol = WolService.DetectTarget(serverIp: cfg.ServerIp, envMac: cfg.WolMac, envBroadcast: cfg.WolBroadcastIp);
    var uploadDir = FileTransferService.ResolveUploadFolder(cfg.UploadFolder);
    return Results.Ok(cfg.GetMaskedSettingsSnapshot(wol, uploadDir));
});

app.MapPut("/settings", async (HttpContext ctx, HostConfigService cfg) =>
{
    var body = await ReadJsonBodyAsync(ctx.Request);
    if (!body.HasValue) return Results.BadRequest(new { success = false, message = "Payload inválido." });

    var remoteIp = ctx.Connection.RemoteIpAddress?.ToString()
                   ?? string.Empty;
    bool isLoopback = SecurityGuard.IsLoopbackIp(remoteIp);

    // Campos que alteram credenciais ou o perímetro de rede só podem ser mudados localmente no PC
    string[] sensitiveFields =
    {
        "apiToken", "authToken", "serverIp", "port", "frontendPort", "discoveryUdpPort",
        "allowedTailscaleIps", "tailscaleMagicDnsHost", "extraAllowedOrigins"
    };
    if (!isLoopback && sensitiveFields.Any(f => body.Value.TryGetProperty(f, out _)))
    {
        return Results.Json(new
        {
            success = false,
            message = "Alteração de credenciais e configurações sensíveis é permitida apenas localmente no PC (127.0.0.1)."
        }, statusCode: StatusCodes.Status403Forbidden);
    }

    var wolBroadcast = GetString(body, "wolBroadcastIp");
    if (!string.IsNullOrWhiteSpace(wolBroadcast) && !SecurityGuard.IsValidWolBroadcastIp(wolBroadcast))
        return Results.BadRequest(new { success = false, message = "Broadcast WoL inválido." });

    // Aceita uploadFolder tanto no topo quanto aninhado em automation.uploadFolder (compatibilidade UI Android)
    bool hasUploadFolder = false;
    string? requestedUploadFolder = null;
    if (body.Value.TryGetProperty("uploadFolder", out var ufTop))
    {
        hasUploadFolder = true;
        requestedUploadFolder = ufTop.ValueKind == JsonValueKind.String ? ufTop.GetString() : string.Empty;
    }
    else if (body.Value.TryGetProperty("automation", out var autoEl) &&
             autoEl.ValueKind == JsonValueKind.Object &&
             autoEl.TryGetProperty("uploadFolder", out var ufNested))
    {
        hasUploadFolder = true;
        requestedUploadFolder = ufNested.ValueKind == JsonValueKind.String ? ufNested.GetString() : string.Empty;
    }

    string? validatedUploadFolder = null;
    if (hasUploadFolder)
    {
        var val = FileTransferService.ValidateCustomUploadFolder(requestedUploadFolder);
        if (!val.Valid)
        {
            return Results.BadRequest(new
            {
                success = false,
                code = "UPLOAD_FOLDER_NOT_FOUND",
                message = val.ErrorMessage ?? "Pasta não encontrada no PC. Verifique o caminho e tente novamente."
            });
        }
        validatedUploadFolder = val.NormalizedPath ?? string.Empty;
    }

    // Impede a cadeia upload -> biblioteca -> /play: a pasta de recebimento nunca pode coincidir
    // (nem estar dentro/conter) a pasta de jogos escaneada pelo launcher.
    var requestedGameFolder = GetString(body, "gameFolder");
    if (requestedGameFolder is not null)
    {
        // O launcher executa o que acha nesta pasta: só o dono (ou o próprio PC) muda, e nunca para pastas do sistema
        bool isOwner = isLoopback || Equals(ctx.Items[SecurityMiddleware.DeviceRoleItemKey], PairedDeviceRoles.Owner);
        if (!isOwner)
            return Results.Json(new { success = false, code = "OWNER_ONLY", message = "Somente o dono do PC pode alterar a pasta de jogos." }, statusCode: StatusCodes.Status403Forbidden);
        if (!string.IsNullOrWhiteSpace(requestedGameFolder) && FileTransferService.IsForbiddenGameFolder(requestedGameFolder))
            return Results.BadRequest(new { success = false, code = "GAME_FOLDER_NOT_ALLOWED", message = "Essa pasta não pode ser usada como pasta de jogos (pasta do sistema, raiz de unidade ou rede)." });
    }
    var effectiveGameFolder = requestedGameFolder ?? cfg.GameFolder;
    var effectiveUploadFolder = FileTransferService.ResolveUploadFolder(hasUploadFolder ? validatedUploadFolder : cfg.UploadFolder);
    if (!string.IsNullOrWhiteSpace(effectiveGameFolder) &&
        FileTransferService.PathsOverlap(effectiveGameFolder, effectiveUploadFolder))
    {
        return Results.BadRequest(new
        {
            success = false,
            code = "FOLDER_OVERLAP",
            message = "A pasta de recebimento de arquivos não pode ser a mesma (nem estar dentro) da pasta de jogos."
        });
    }

    int? TryParsePort(string prop)
    {
        if (!body.Value.TryGetProperty(prop, out var el)) return null;
        if (el.ValueKind == JsonValueKind.Number && el.TryGetInt32(out int n)) return n;
        if (el.ValueKind == JsonValueKind.String && int.TryParse(el.GetString(), out int s)) return s;
        return null;
    }

    // Bloco "automation" (sensibilidade do touchpad, timers…): antes era ignorado e nunca persistia
    HostAutomationPatch? automationPatch = null;
    if (body.Value.TryGetProperty("automation", out var automationEl) && automationEl.ValueKind == JsonValueKind.Object)
    {
        JsonElement? a = automationEl;
        static bool? GetBool(JsonElement? el, string prop)
            => el.HasValue && el.Value.TryGetProperty(prop, out var p) && p.ValueKind is JsonValueKind.True or JsonValueKind.False
                ? p.GetBoolean()
                : null;
        static int? GetOptInt(JsonElement? el, string prop)
            => el.HasValue && el.Value.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetDouble(out double d) && double.IsFinite(d)
                ? (int)Math.Round(d)
                : null;

        automationPatch = new HostAutomationPatch
        {
            AutoDetectGames = GetBool(a, "autoDetectGames"),
            MonitorIntervalSec = GetOptInt(a, "monitorIntervalSec"),
            ShutdownTimerSec = GetOptInt(a, "shutdownTimerSec"),
            DefaultCloseMode = GetString(a, "defaultCloseMode"),
            TouchpadSensitivity = GetDouble(a, "touchpadSensitivity"),
            AutoBackupSaves = GetBool(a, "autoBackupSaves"),
            MaxSaveBackupsPerGame = GetOptInt(a, "maxSaveBackupsPerGame")
        };
    }

    var patch = new HostSettingsPatch
    {
        Automation = automationPatch,
        GameFolder = GetString(body, "gameFolder"),
        ServerIp = GetString(body, "serverIp"),
        Port = TryParsePort("port"),
        FrontendPort = TryParsePort("frontendPort"),
        DiscoveryUdpPort = TryParsePort("discoveryUdpPort"),
        AuthToken = GetString(body, "authToken") ?? GetString(body, "apiToken"),
        WolMac = GetString(body, "wolMac"),
        WolBroadcastIp = wolBroadcast,
        UploadFolder = hasUploadFolder ? validatedUploadFolder : null,
        AllowedTailscaleIps = GetString(body, "allowedTailscaleIps"),
        TailscaleMagicDnsHost = GetString(body, "tailscaleMagicDnsHost"),
        ExtraAllowedOrigins = GetString(body, "extraAllowedOrigins")
    };

    cfg.UpdateSettings(patch);
    var wol = WolService.DetectTarget(serverIp: cfg.ServerIp, envMac: cfg.WolMac, envBroadcast: cfg.WolBroadcastIp);
    return Results.Ok(new
    {
        success = true,
        message = hasUploadFolder ? "Pasta de destino salva com sucesso" : "Configurações salvas com sucesso!",
        settings = cfg.GetMaskedSettingsSnapshot(wol, FileTransferService.ResolveUploadFolder(cfg.UploadFolder))
    });
}).OwnerOnly();

app.MapPost("/settings/validate-folder", async (HttpContext ctx) =>
{
    // Sondar pastas arbitrárias do PC só faz sentido localmente; remotamente vira enumeração de diretórios
    var callerIp = ctx.Connection.RemoteIpAddress?.ToString()
                   ?? string.Empty;
    if (!SecurityGuard.IsLoopbackIp(callerIp))
        return Results.Json(new { success = false, message = "Validação de pastas permitida apenas localmente no PC (127.0.0.1)." }, statusCode: StatusCodes.Status403Forbidden);

    var req = ctx.Request;
    var body = await ReadJsonBodyAsync(req);
    var folder = GetString(body, "folder") ?? GetString(body, "path") ?? string.Empty;
    bool exists = !string.IsNullOrWhiteSpace(folder) && Directory.Exists(folder);
    int count = exists ? Directory.EnumerateFiles(folder).Count(f => Path.GetExtension(f).ToLowerInvariant() is ".lnk" or ".url" or ".exe") : 0;
    return Results.Ok(new { valid = exists, exists, gameCount = count });
});

app.MapPost("/settings/test-steamgriddb", async (HttpRequest req, GenreAndCoverService gc) =>
{
    var body = await ReadJsonBodyAsync(req);
    return Results.Ok(await gc.TestSteamGridDbKeyAsync(GetString(body, "apiKey")));
}).OwnerOnly();

// ===== Sistema: Stats, Áudio, Tela, Volume, Mídia, Mouse, Teclado =====
app.MapGet("/system/stats", (SystemCommandDispatcher sys) => Results.Ok(sys.Local.GetSystemStats()));

app.MapGet("/system/audio", async (SystemCommandDispatcher sys, WsConnectionManager ws) =>
{
    var (vol, devs) = await sys.GetAudioStatusAsync();
    ws.UpdateCachedAudio(vol.Volume, vol.Muted, devs);
    return Results.Ok(new { volume = vol.Volume, muted = vol.Muted, devices = devs });
});

app.MapPost("/system/audio/device", async (HttpRequest req, SystemCommandDispatcher sys, WsConnectionManager ws) =>
{
    var body = await ReadJsonBodyAsync(req);
    var deviceId = GetString(body, "deviceId");
    if (string.IsNullOrWhiteSpace(deviceId))
        return Results.BadRequest(new { success = false, message = "deviceId obrigatório" });

    var (_, currentDevs) = await sys.GetAudioStatusAsync();
    var matched = currentDevs.FirstOrDefault(d => d.Id == deviceId);
    if (matched is null)
        return Results.BadRequest(new { success = false, message = "Dispositivo de áudio inválido" });

    await sys.SetDefaultAudioDeviceAsync(matched.Id);
    var (vol, devs) = await sys.GetAudioStatusAsync();
    ws.UpdateCachedAudio(vol.Volume, vol.Muted, devs);
    await ws.BroadcastVolumeAsync("device_switch");
    return Results.Ok(new { success = true, devices = devs });
});

app.MapGet("/system/display", async (SystemCommandDispatcher sys) =>
{
    var d = await sys.GetDisplayStateAsync();
    return Results.Ok(new { success = true, mode = d.Mode, label = d.Label });
});

app.MapPost("/system/display", async (HttpRequest req, SystemCommandDispatcher sys, WsConnectionManager ws) =>
{
    var body = await ReadJsonBodyAsync(req);
    var mode = (GetString(body, "mode") ?? "toggle").Trim().ToLowerInvariant();
    if (mode is not ("toggle" or "internal" or "external" or "clone" or "extend" or "pc" or "tv"))
        return Results.BadRequest(new { success = false, message = "Modo de tela inválido" });

    var updated = await sys.SetDisplayModeAsync(mode);
    await ws.BroadcastDisplayAsync(updated);
    return Results.Ok(new { success = true, mode = updated.Mode, label = updated.Label });
});

app.MapPost("/system/volume", async (HttpRequest req, SystemCommandDispatcher sys, WsConnectionManager ws) =>
{
    var body = await ReadJsonBodyAsync(req);
    var action = (GetString(body, "action") ?? string.Empty).ToLowerInvariant();
    VolumeState st;
    if (action == "up") st = await sys.AdjustVolumeRelativeAsync(3);
    else if (action == "down") st = await sys.AdjustVolumeRelativeAsync(-3);
    else if (action == "mute") st = await sys.ToggleMuteAsync();
    else if (action == "set" && body.HasValue && body.Value.TryGetProperty("value", out var vEl) && vEl.TryGetDouble(out double dv))
        st = await sys.SetVolumeAsync((int)Math.Round(dv));
    else
        return Results.BadRequest(new { success = false, message = "Ação de volume inválida" });

    ws.UpdateCachedAudio(st.Volume, st.Muted);
    await ws.BroadcastVolumeAsync("http");
    return Results.Ok(new { success = true, action, volume = st.Volume, muted = st.Muted });
});

app.MapPost("/system/media", async (HttpRequest req, SystemCommandDispatcher sys) =>
{
    var body = await ReadJsonBodyAsync(req);
    var action = (GetString(body, "action") ?? string.Empty).ToLowerInvariant();
    if (action is not ("play_pause" or "playpause" or "next" or "prev"))
        return Results.BadRequest(new { success = false, message = "Ação de mídia inválida" });

    await sys.ExecuteKeyAsync(action);
    return Results.Ok(new { success = true, action });
});

app.MapPost("/system/mouse", async (HttpRequest req, SystemCommandDispatcher sys) =>
{
    var body = await ReadJsonBodyAsync(req);
    var action = (GetString(body, "action") ?? "move").ToLowerInvariant();
    switch (action)
    {
        case "move": await sys.MoveMouseAsync(GetInt(body, "dx"), GetInt(body, "dy")); break;
        case "down": await sys.MouseDownAsync(GetString(body, "button") ?? "left"); break;
        case "up": await sys.MouseUpAsync(GetString(body, "button") ?? "left"); break;
        case "click": await sys.MouseClickAsync(GetString(body, "button") ?? "left"); break;
        case "scroll": await sys.MouseScrollAsync(GetInt(body, "delta")); break;
        default: return Results.BadRequest(new { success = false, message = "Ação de mouse inválida" });
    }
    return Results.Ok(new { success = true, action });
});

app.MapPost("/system/key", async (HttpRequest req, SystemCommandDispatcher sys) =>
{
    var body = await ReadJsonBodyAsync(req);
    var key = GetString(body, "key") ?? string.Empty;
    var mode = GetString(body, "mode") ?? GetString(body, "action") ?? "press";
    if (!await sys.ExecuteKeyAsync(key, mode))
        return Results.BadRequest(new { success = false, message = "Tecla não suportada" });
    return Results.Ok(new { success = true, key, mode });
});

app.MapPost("/system/keyboard", async (HttpRequest req, SystemCommandDispatcher sys) =>
{
    var body = await ReadJsonBodyAsync(req);
    var text = GetString(body, "text") ?? string.Empty;
    bool submitEnter = body.HasValue && body.Value.TryGetProperty("submitEnter", out var se) && se.ValueKind == JsonValueKind.True;
    if (text.Length > 2000) return Results.BadRequest(new { success = false, message = "Texto excede limite de 2000 caracteres." });
    await sys.TypeTextAsync(text, submitEnter);
    return Results.Ok(new { success = true, length = text.Length, submitEnter });
});

// ===== Envio de Arquivos (stream seguro + bloqueio de extensões executáveis) =====
app.MapGet("/system/files/config", (HostConfigService cfg) =>
{
    cfg.ReloadFromDisk();
    return Results.Ok(new
    {
        success = true,
        uploadFolder = FileTransferService.ResolveUploadFolder(cfg.UploadFolder),
        customUploadFolder = cfg.UploadFolder,
        blockedExtensions = FileTransferService.BlockedUploadExtensions.OrderBy(e => e).ToArray()
    });
});

app.MapPost("/system/files/upload", async (HttpRequest req, HostConfigService cfg, SystemCommandDispatcher sys) =>
{
    cfg.ReloadFromDisk();
    var rawName = req.Headers["x-file-name"].ToString();
    if (string.IsNullOrWhiteSpace(rawName))
        rawName = req.Query["filename"].ToString();

    var safeName = FileTransferService.SanitizeUploadFilename(rawName);
    if (FileTransferService.IsBlockedUploadExtension(safeName))
    {
        return Results.BadRequest(new
        {
            success = false,
            code = "BLOCKED_FILE_EXTENSION",
            message = $"Extensão de arquivo bloqueada por segurança ({Path.GetExtension(safeName)})."
        });
    }

    var destDir = FileTransferService.ResolveUploadFolder(cfg.UploadFolder);
    if (FileTransferService.IsProtectedPath(destDir) ||
        FileTransferService.PathsOverlap(destDir, cfg.GameFolder))
    {
        return Results.BadRequest(new
        {
            success = false,
            code = "UPLOAD_FOLDER_NOT_ALLOWED",
            message = "A pasta de destino configurada não é permitida (pasta protegida do sistema ou pasta de jogos). Escolha outra nas configurações."
        });
    }
    if (!string.IsNullOrWhiteSpace(cfg.UploadFolder) && !Directory.Exists(destDir))
    {
        return Results.BadRequest(new
        {
            success = false,
            code = "UPLOAD_FOLDER_NOT_FOUND",
            message = "Pasta de destino configurada não foi encontrada no PC. Verifique as configurações."
        });
    }
    Directory.CreateDirectory(destDir);
    var (fileName, filePath) = FileTransferService.ResolveUniqueFilePath(destDir, safeName);

    // Cota de disco: mantém sempre pelo menos 2 GB livres na unidade de destino
    const long MinFreeBytesAfterUpload = 2L * 1024 * 1024 * 1024;
    long allowedBytes = long.MaxValue;
    try
    {
        var drive = new DriveInfo(Path.GetPathRoot(destDir)!);
        allowedBytes = Math.Max(0, drive.AvailableFreeSpace - MinFreeBytesAfterUpload);
    }
    catch { }

    var insufficient = Results.Json(new
    {
        success = false,
        code = "INSUFFICIENT_STORAGE",
        message = "Espaço insuficiente no PC para receber o arquivo (é preciso manter 2 GB livres)."
    }, statusCode: StatusCodes.Status507InsufficientStorage);

    if (req.ContentLength is long declared && declared > allowedBytes)
        return insufficient;

    long written = 0;
    bool exceeded = false;
    await using (var fs = new FileStream(filePath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, useAsync: true))
    {
        var buffer = new byte[81920];
        int read;
        while ((read = await req.Body.ReadAsync(buffer)) > 0)
        {
            written += read;
            if (written > allowedBytes) { exceeded = true; break; }
            await fs.WriteAsync(buffer.AsMemory(0, read));
        }
    }
    if (exceeded)
    {
        try { File.Delete(filePath); } catch { }
        return insufficient;
    }
    FileTransferService.ApplyMarkOfTheWeb(filePath);

    _ = sys.NotifyFileReceivedAsync(fileName, destDir);

    return Results.Ok(new
    {
        success = true,
        fileName,
        filePath,
        sizeBytes = written
    });
}).OwnerOnly().AllowLargeBody(512L * 1024 * 1024);

// ===== Energia & Wake-on-LAN =====
app.MapGet("/system/power", (PowerTimerService power) => Results.Ok(new
{
    success = true,
    schedule = power.GetCurrentSnapshot()
}));

app.MapPost("/system/power", async (HttpRequest req, PowerTimerService power) =>
{
    var body = await ReadJsonBodyAsync(req);
    var action = (GetString(body, "action") ?? string.Empty).Trim().ToLowerInvariant();

    if (action is "cancel" or "abort")
    {
        bool had = power.Cancel();
        return Results.Ok(new { success = true, cancelled = had, schedule = (object?)null });
    }

    if (action is not ("shutdown" or "restart" or "reboot" or "sleep" or "suspend"))
        return Results.BadRequest(new { success = false, message = "Ação de energia inválida." });

    double? delaySec = GetDouble(body, "delaySeconds") ?? GetDouble(body, "seconds") ?? GetDouble(body, "timerSec");
    double? delayMin = GetDouble(body, "delayMinutes") ?? GetDouble(body, "minutes");

    if (delaySec.HasValue || delayMin.HasValue)
    {
        var val = PowerTimerService.ResolveSleepTimerSeconds(delaySec, delayMin);
        if (!val.Valid) return Results.BadRequest(new { success = false, message = val.Error });

        var sched = power.Schedule(action, val.Seconds);
        return Results.Ok(new
        {
            success = true,
            scheduled = true,
            schedule = sched,
            message = $"Ação '{action}' agendada para {PowerTimerService.FormatPowerDurationPt(val.Seconds)}."
        });
    }

    // Ação imediata com atraso de 500ms para garantir entrega da resposta HTTP antes do desligamento
    _ = Task.Run(async () =>
    {
        await Task.Delay(500);
        NativeSystemControl.ExecutePowerAction(action);
    });
    return Results.Ok(new { success = true, action, immediate = true });
}).OwnerOnly();

app.MapPost("/system/wake", async (HttpRequest req, HostConfigService cfg) =>
{
    var body = await ReadJsonBodyAsync(req);
    var wol = WolService.DetectTarget(serverIp: cfg.ServerIp, envMac: cfg.WolMac, envBroadcast: cfg.WolBroadcastIp);
    var mac = WolService.NormalizeMacAddress(GetString(body, "mac") ?? wol.Mac);
    var broadcastIp = (GetString(body, "broadcastIp") ?? wol.BroadcastIp ?? "255.255.255.255").Trim();
    int port = GetInt(body, "port") is > 0 and <= 65535 ? GetInt(body, "port") : 9;

    if (string.IsNullOrEmpty(mac))
        return Results.BadRequest(new { success = false, message = "Endereço MAC inválido ou não configurado." });
    if (!SecurityGuard.IsValidWolBroadcastIp(broadcastIp))
        return Results.BadRequest(new { success = false, message = "Endereço de broadcast WoL inválido." });

    await WolService.SendMagicPacketAsync(mac, broadcastIp, port);
    return Results.Ok(new { success = true, mac, broadcastIp, port });
});

// ===== Auto-Update APK Android =====
app.MapGet("/system/app-update/check", async (string? currentVersion, string? force, UpdateServices updates) =>
{
    bool forceRefresh = force is "1" or "true";
    return Results.Ok(await updates.CheckApkUpdateAsync(currentVersion, forceRefresh));
});

app.MapGet("/system/app-update/download", async (string? version, HttpContext ctx, UpdateServices updates) =>
{
    var resolved = await updates.ResolveApkDownloadAsync(version);
    if (resolved is null)
        return Results.NotFound(new { success = false, message = "APK não encontrado para a versão solicitada." });

    ctx.Response.Headers["X-Apk-Sha256"] = resolved.Value.Sha256;
    ctx.Response.Headers["Content-Disposition"] = $"attachment; filename=\"{resolved.Value.FileName}\"";
    return Results.File(resolved.Value.FilePath, "application/vnd.android.package-archive", resolved.Value.FileName);
});

app.Run();

// ===== Helpers =====
static async Task<JsonElement?> ReadJsonBodyAsync(HttpRequest req)
{
    try
    {
        if (req.ContentLength == 0) return null;
        using var doc = await JsonDocument.ParseAsync(req.Body);
        return doc.RootElement.Clone();
    }
    catch { return null; }
}

static string? GetString(JsonElement? el, string prop)
    => el.HasValue && el.Value.ValueKind == JsonValueKind.Object && el.Value.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.String
        ? p.GetString()
        : null;

static int GetInt(JsonElement? el, string prop)
    => el.HasValue && el.Value.ValueKind == JsonValueKind.Object && el.Value.TryGetProperty(prop, out var p) && p.TryGetInt32(out int v)
        ? v
        : 0;

static long? GetLong(JsonElement? el, string prop)
    => el.HasValue && el.Value.ValueKind == JsonValueKind.Object && el.Value.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetInt64(out long v)
        ? v
        : null;

static double? GetDouble(JsonElement? el, string prop)
    => el.HasValue && el.Value.ValueKind == JsonValueKind.Object && el.Value.TryGetProperty(prop, out var p) && p.TryGetDouble(out double v)
        ? v
        : null;

static object ToFrontendGameDto(GameRecord g) => new
{
    id = g.Id,
    name = g.CustomName ?? g.Name,
    originalName = g.Name,
    customName = g.CustomName,
    path = g.Path,
    extension = g.Extension,
    cover = g.Cover,
    resolvedExe = g.ResolvedExe,
    steamId = g.SteamId,
    playTime = g.PlayTime,
    playTimeFormatted = GameLibraryService.FormatDurationText(g.PlayTime),
    // Tempo local ainda não confirmado na conta (só jogos não Steam)
    playtimeSyncPending = PlaytimeCloudSyncService.IsLocalGame(g) && g.PlaytimeDirty == 1,
    playCount = g.PlayCount,
    favorite = g.Favorite == 1,
    lastPlayed = g.LastPlayed,
    genre = g.Genre ?? "Ação",
    savePath = g.SavePath,
    saveAutoBackup = g.SaveAutoBackup == 1,
    lastSaveBackupAt = g.LastSaveBackupAt
};

public partial class Program { }
