using System.Net;
using System.Text;
using System.Text.Json;
using GameLauncher.Core.Services;
using Xunit;

namespace GameLauncher.Tests;

public sealed class PlaytimeCloudSyncTests : IDisposable
{
    private static readonly DateTimeOffset T0 = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);
    private readonly string _dir;
    private readonly DatabaseService _db;

    public PlaytimeCloudSyncTests()
    {
        _dir = Path.Combine(Path.GetTempPath(), $"gl_pts_{Guid.NewGuid():N}");
        Directory.CreateDirectory(_dir);
        _db = new DatabaseService(Path.Combine(_dir, "db.sqlite"));
        _db.InitAsync().GetAwaiter().GetResult();
    }

    public void Dispose()
    {
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        try { Directory.Delete(_dir, true); } catch { }
    }

    // ===== Regra de merge =====

    [Fact]
    public void Merge_NewerManualEditWinsEvenWhenLower()
    {
        var cloud = new PlaytimeMerge.State(50_000, T0, null);
        var edited = new PlaytimeMerge.State(3_600, T0.AddHours(1), null);
        Assert.Equal(3_600, PlaytimeMerge.Merge(cloud, edited).Seconds);
        Assert.Equal(T0.AddHours(1), PlaytimeMerge.Merge(cloud, edited).ManualAt);
    }

    [Fact]
    public void Merge_ValueBasedOnOlderManualEditIsDiscarded()
    {
        var cloud = new PlaytimeMerge.State(3_600, T0.AddHours(1), null);
        var stale = new PlaytimeMerge.State(99_000, T0, null);
        Assert.Equal(3_600, PlaytimeMerge.Merge(cloud, stale).Seconds);
        var noEdit = new PlaytimeMerge.State(99_000, null, null);
        Assert.Equal(3_600, PlaytimeMerge.Merge(cloud, noEdit).Seconds);
    }

    [Fact]
    public void Merge_SameBaseKeepsLargerTimeAndLatestLastPlayed()
    {
        var a = new PlaytimeMerge.State(1_000, T0, T0);
        var b = new PlaytimeMerge.State(4_000, T0, T0.AddDays(1));
        Assert.Equal(4_000, PlaytimeMerge.Merge(a, b).Seconds);
        Assert.Equal(4_000, PlaytimeMerge.Merge(b, a).Seconds);
        Assert.Equal(T0.AddDays(1), PlaytimeMerge.Merge(a, b).LastPlayedAt);
        Assert.Equal(900, PlaytimeMerge.Merge(new(0, null, null), new(900, null, null)).Seconds);
    }

    [Fact]
    public void BuildGameKey_NormalizesCaseAndSpaces()
    {
        Assert.Equal("name:hollow knight", PlaytimeMerge.BuildGameKey("  Hollow   Knight "));
        Assert.Equal(string.Empty, PlaytimeMerge.BuildGameKey("   "));
        Assert.True(PlaytimeMerge.BuildGameKey(new string('x', 500)).Length <= 200);
    }

    // ===== Serviço =====

    private sealed class FakeHandler : HttpMessageHandler
    {
        public Func<JsonDocument, Task<HttpResponseMessage>> Respond { get; set; } =
            _ => Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{\"rows\":[]}") });
        public List<JsonDocument> Requests { get; } = new();
        public List<string> Urls { get; } = new();

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Urls.Add(request.RequestUri!.ToString());
            var body = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(ct));
            Requests.Add(body);
            return await Respond(body);
        }
    }

    private static HttpResponseMessage Json(object o)
        => new(HttpStatusCode.OK) { Content = new StringContent(JsonSerializer.Serialize(o), Encoding.UTF8, "application/json") };

    private PlaytimeCloudSyncService CreateService(FakeHandler handler, bool paired = true)
        => new(
            _db,
            () => paired ? ("11111111-2222-3333-4444-555555555555", "host-secret-0123456789abcdef") : ("", ""),
            () => ("https://example.supabase.co", "anon-key"),
            new HttpClient(handler));

    private async Task<long> InsertGame(string name, string ext, long playTime, int dirty = 1, string? manualAt = null)
        => await _db.ExecuteInsertAsync(
            "INSERT INTO games (name, path, extension, play_time, playtime_dirty, playtime_manual_at) VALUES ($n, $p, $e, $pt, $d, $m)",
            ("$n", name), ("$p", Path.Combine(_dir, name + ext)), ("$e", ext), ("$pt", playTime), ("$d", dirty), ("$m", manualAt));

    [Fact]
    public async Task Sync_SendsOnlyDirtyLocalGamesAndClearsPendingOnConfirmation()
    {
        var local = await InsertGame("Local Game", ".lnk", 7_200);
        await InsertGame("Steam Game", ".url", 99_999);
        var handler = new FakeHandler
        {
            Respond = body =>
            {
                var row = body.RootElement.GetProperty("rows")[0];
                return Task.FromResult(Json(new { success = true, rows = new[] { new { game_key = row.GetProperty("game_key").GetString(), playtime_seconds = 7_200 } } }));
            }
        };
        using var svc = CreateService(handler);

        var res = await svc.SyncOnceAsync();

        Assert.True(res.Ok);
        Assert.Equal("https://example.supabase.co/functions/v1/host-sync", handler.Urls.Single());
        var sent = handler.Requests.Single().RootElement;
        Assert.Equal("sync_local_playtime", sent.GetProperty("action").GetString());
        var rows = sent.GetProperty("rows");
        Assert.Equal(1, rows.GetArrayLength()); // jogo Steam (.url) nunca é enviado
        Assert.Equal("name:local game", rows[0].GetProperty("game_key").GetString());
        Assert.Equal(7_200, rows[0].GetProperty("playtime_seconds").GetInt64());

        var after = await _db.GetGameByIdAsync(local);
        Assert.Equal(0, after!.PlaytimeDirty);
        Assert.NotNull(after.PlaytimeSyncedAt);
    }

    [Fact]
    public async Task Sync_HydratesReinstalledPcFromAccount()
    {
        var id = await InsertGame("Hades", ".lnk", 0);
        var manual = T0.ToString("O");
        var handler = new FakeHandler
        {
            Respond = _ => Task.FromResult(Json(new { rows = new[] { new { game_key = "name:hades", playtime_seconds = 45_000, manual_edit_at = manual } } }))
        };
        using var svc = CreateService(handler);

        var res = await svc.SyncOnceAsync();

        Assert.True(res.Ok);
        Assert.Equal(1, res.Changed);
        var g = await _db.GetGameByIdAsync(id);
        Assert.Equal(45_000, g!.PlayTime);
        Assert.Equal(0, g.PlaytimeDirty);
        Assert.Equal(T0, PlaytimeMerge.ParseIso(g.PlaytimeManualAt));
    }

    [Fact]
    public async Task Sync_NetworkFailureKeepsLocalValueAndPending()
    {
        var id = await InsertGame("Celeste", ".exe", 1_234);
        var handler = new FakeHandler
        {
            Respond = _ => Task.FromResult(new HttpResponseMessage(HttpStatusCode.InternalServerError) { Content = new StringContent("{\"error\":\"x\"}") })
        };
        using var svc = CreateService(handler);

        var res = await svc.SyncOnceAsync();

        Assert.False(res.Ok);
        var g = await _db.GetGameByIdAsync(id);
        Assert.Equal(1_234, g!.PlayTime);
        Assert.Equal(1, g.PlaytimeDirty);
    }

    [Fact]
    public async Task Sync_NotPairedSkipsWithoutNetwork()
    {
        await InsertGame("Celeste", ".exe", 1_234);
        var handler = new FakeHandler();
        using var svc = CreateService(handler, paired: false);

        var res = await svc.SyncOnceAsync();

        Assert.True(res.Skipped);
        Assert.Empty(handler.Requests);
    }

    [Fact]
    public async Task Sync_NeverOverwritesSessionTimeAddedDuringRequest()
    {
        var id = await InsertGame("Dead Cells", ".lnk", 1_000);
        var handler = new FakeHandler
        {
            Respond = async _ =>
            {
                // Sessão termina enquanto a requisição está em voo
                await _db.ExecuteAsync("UPDATE games SET play_time = play_time + 600, playtime_dirty = 1 WHERE id = $id", ("$id", id));
                return Json(new { rows = new[] { new { game_key = "name:dead cells", playtime_seconds = 1_000 } } });
            }
        };
        using var svc = CreateService(handler);

        await svc.SyncOnceAsync();

        var g = await _db.GetGameByIdAsync(id);
        Assert.Equal(1_600, g!.PlayTime);
        Assert.Equal(1, g.PlaytimeDirty); // segue pendente para o próximo envio
    }

    [Fact]
    public async Task Sync_LocalLargerThanCloudStaysPending()
    {
        var id = await InsertGame("Stardew", ".lnk", 9_000, dirty: 0);
        var handler = new FakeHandler
        {
            Respond = _ => Task.FromResult(Json(new { rows = new[] { new { game_key = "name:stardew", playtime_seconds = 3_000 } } }))
        };
        using var svc = CreateService(handler);

        await svc.SyncOnceAsync();

        var g = await _db.GetGameByIdAsync(id);
        Assert.Equal(9_000, g!.PlayTime);
        Assert.Equal(1, g.PlaytimeDirty);
    }
}
