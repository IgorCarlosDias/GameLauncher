using GameLauncher.Core.Services;
using Xunit;

namespace GameLauncher.Tests;

public sealed class HostAgentLogicTests
{
    [Theory]
    [InlineData(true, ScmState.Running, ServiceAction.None, HostRunState.Online)]
    [InlineData(true, ScmState.NotInstalled, ServiceAction.None, HostRunState.Online)] // modo portátil
    [InlineData(false, ScmState.Stopped, ServiceAction.None, HostRunState.Offline)]
    [InlineData(false, ScmState.NotInstalled, ServiceAction.None, HostRunState.Offline)]
    [InlineData(false, ScmState.StartPending, ServiceAction.None, HostRunState.Starting)]
    [InlineData(false, ScmState.Running, ServiceAction.None, HostRunState.Starting)] // API ainda subindo
    [InlineData(true, ScmState.StopPending, ServiceAction.None, HostRunState.Stopping)]
    [InlineData(true, ScmState.Running, ServiceAction.Starting, HostRunState.Starting)]
    [InlineData(true, ScmState.Running, ServiceAction.Stopping, HostRunState.Stopping)]
    public void Resolve_FollowsRealServiceState(bool api, ScmState scm, ServiceAction action, HostRunState expected)
    {
        Assert.Equal(expected, HostRunStateResolver.Resolve(api, scm, action));
    }

    [Fact]
    public void Controls_OnlyOfferActionsThatMakeSenseInEachState()
    {
        Assert.Equal(new HostControls(true, false, false),
            HostRunStateResolver.Controls(HostRunState.Offline, ServiceAction.None, otherBusy: false));
        Assert.Equal(new HostControls(false, true, true),
            HostRunStateResolver.Controls(HostRunState.Online, ServiceAction.None, otherBusy: false));
        Assert.Equal(new HostControls(false, true, false),
            HostRunStateResolver.Controls(HostRunState.Starting, ServiceAction.None, otherBusy: false));
        Assert.Equal(new HostControls(false, false, false),
            HostRunStateResolver.Controls(HostRunState.Starting, ServiceAction.Starting, otherBusy: false));
        Assert.Equal(new HostControls(false, false, false),
            HostRunStateResolver.Controls(HostRunState.Stopping, ServiceAction.Stopping, otherBusy: false));
        // Firewall/Auto-Start em andamento travam iniciar/parar, mas não o pareamento
        Assert.Equal(new HostControls(false, false, true),
            HostRunStateResolver.Controls(HostRunState.Online, ServiceAction.None, otherBusy: true));
    }

    [Fact]
    public void InstallerArguments_CarryRelaunchContractAndQuotePaths()
    {
        var args = DesktopUpdateLaunch.BuildInstallerArguments(
            true, @"C:\Program Files\GameLauncher\GameLauncher.exe", @"C:\ProgramData\GameLauncher\logs\update-v1.46.0.log");

        Assert.Contains("/VERYSILENT", args);
        Assert.Contains("/GLUPDATE=1", args);
        Assert.Contains("/GLSHOW=1", args);
        Assert.Contains("\"/GLAPP=C:\\Program Files\\GameLauncher\\GameLauncher.exe\"", args);
        Assert.Contains("\"/LOG=C:\\ProgramData\\GameLauncher\\logs\\update-v1.46.0.log\"", args);
        Assert.Contains("/GLSHOW=0", DesktopUpdateLaunch.BuildInstallerArguments(false, "a\"b.exe", "l.log"));
        Assert.DoesNotContain("a\"b", DesktopUpdateLaunch.BuildInstallerArguments(false, "a\"b.exe", "l.log"));
    }

    [Theory]
    [InlineData(new string[0], AfterUpdateResult.None)]
    [InlineData(new[] { "--hidden" }, AfterUpdateResult.None)]
    [InlineData(new[] { "--after-update" }, AfterUpdateResult.Succeeded)]
    [InlineData(new[] { "--hidden", "--AFTER-UPDATE=ok" }, AfterUpdateResult.Succeeded)]
    [InlineData(new[] { "--after-update=failed" }, AfterUpdateResult.Failed)]
    public void ParseAfterUpdate_ReadsInstallerFlag(string[] args, AfterUpdateResult expected)
    {
        Assert.Equal(expected, DesktopUpdateLaunch.ParseAfterUpdate(args));
    }

    [Fact]
    public void UpdateLogFileName_UsesNormalizedVersion()
    {
        Assert.Equal("update-v1.46.0.log", DesktopUpdateLaunch.LogFileName("v1.46.0"));
        Assert.Equal("update-vdesconhecida.log", DesktopUpdateLaunch.LogFileName("x"));
    }
}
