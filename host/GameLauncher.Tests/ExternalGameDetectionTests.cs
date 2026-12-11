using GameLauncher.Core.Models;
using GameLauncher.Core.Services;
using Xunit;

namespace GameLauncher.Tests;

public class ExternalGameDetectionTests
{
    private static GameRecord Game(long id, string ext, string? exe = null, string? steamId = null) =>
        new() { Id = id, Name = $"Jogo {id}", Path = $"C:\\Jogos\\{id}{ext}", Extension = ext, ResolvedExe = exe, SteamId = steamId };

    [Fact]
    public void DetectaJogoPeloExecutavelDoAtalho()
    {
        var games = new[] { Game(1, ".lnk", "Hades.exe"), Game(2, ".lnk", "Celeste.exe") };
        var procs = new List<(string, int)> { ("explorer.exe", 10), ("hades.exe", 4242) };

        var found = GameLibraryService.FindRunningCandidates(games, procs, null);

        var c = Assert.Single(found);
        Assert.Equal(1, c.Game.Id);
        Assert.Equal(4242, c.Pid);
        Assert.Equal("pid:4242", c.Token);
    }

    [Fact]
    public void DetectaJogoDaSteamPeloAppId()
    {
        var games = new[] { Game(7, ".url", steamId: "1145360") };

        var found = GameLibraryService.FindRunningCandidates(games, new List<(string, int)>(), "1145360");

        var c = Assert.Single(found);
        Assert.Equal(7, c.Game.Id);
        Assert.Null(c.Pid);
        Assert.Equal("steam:1145360", c.Token);
    }

    [Fact]
    public void IgnoraLaunchersEExecutaveisCompartilhados()
    {
        var games = new[]
        {
            Game(1, ".lnk", "steam.exe", steamId: "570"),
            Game(2, ".lnk", "Game.exe"),
            Game(3, ".lnk", "game.exe"),
        };
        var procs = new List<(string, int)> { ("steam.exe", 5), ("Game.exe", 6) };

        Assert.Empty(GameLibraryService.FindRunningCandidates(games, procs, null));
    }
}
