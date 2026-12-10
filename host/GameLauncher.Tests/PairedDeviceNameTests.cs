using System.Net;
using System.Text.Json;
using GameLauncher.Core.Models;
using GameLauncher.Core.Services;
using Xunit;

namespace GameLauncher.Tests;

public sealed class PairedDeviceNameTests : IDisposable
{
    private const string Install = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
    private readonly string _file = Path.Combine(Path.GetTempPath(), $"gl_devname_{Guid.NewGuid():N}.json");

    public void Dispose()
    {
        try { File.Delete(_file); } catch { }
    }

    private HostPairingService NewPairing() => new(
        _file,
        () => (HostConfigService.DefaultSupabaseUrl, HostConfigService.DefaultSupabaseAnonKey),
        () => new HostSnapshot("192.168.50.10", "", 3060, "AA:BB:CC:DD:EE:01", "192.168.50.255", "1.44.0"));

    private static JsonElement Devices(HostPairingService mgr)
        => JsonSerializer.SerializeToElement(mgr.ListDevices());

    [Fact]
    public void Sanitize_RemovesControlTagsAndLimitsLength()
    {
        Assert.Equal("Galaxy S23 do Igor", PairedDeviceNames.Sanitize("  Galaxy\u0000 S23\n do <Igor> "));
        Assert.Equal(60, PairedDeviceNames.Sanitize(new string('x', 300)).Length);
        Assert.Equal(string.Empty, PairedDeviceNames.Sanitize("​ \t"));
    }

    [Fact]
    public void Display_FallsBackForEmptyAndLegacyDefaultNames()
    {
        Assert.Equal("Pixel 8", PairedDeviceNames.Display("Pixel 8", "abcd-1234"));
        Assert.Equal("Dispositivo sem nome (#abcd)", PairedDeviceNames.Display(null, "abcd-1234"));
        Assert.Equal("Dispositivo sem nome", PairedDeviceNames.Display("  ", null));
        Assert.Equal("Dispositivo Android (#abcd)", PairedDeviceNames.Display("Dispositivo Android", "ABCD-1234"));
    }

    [Fact]
    public void Claim_StoresPhoneNameAndListsItAsDisplayName()
    {
        using var mgr = NewPairing();
        var token = HostPairingService.GenerateDeviceToken();
        mgr.CompleteClaim("host-1", "user-owner", "Galaxy S23 do Igor", "", HostPairingService.HashToken(token), Install);

        var dev = Devices(mgr)[0];
        Assert.Equal("Galaxy S23 do Igor", dev.GetProperty("name").GetString());
        Assert.Equal("Galaxy S23 do Igor", dev.GetProperty("displayName").GetString());
    }

    [Fact]
    public void Claim_SameInstallAndAccountUpdatesExistingRowWithoutDuplicating()
    {
        using var mgr = NewPairing();
        var oldToken = HostPairingService.GenerateDeviceToken();
        var newToken = HostPairingService.GenerateDeviceToken();
        mgr.CompleteClaim("host-1", "user-owner", "Celular antigo", "", HostPairingService.HashToken(oldToken), Install);
        var firstId = Devices(mgr)[0].GetProperty("id").GetString();

        mgr.CompleteClaim("host-1", "user-owner", "Celular renomeado", "", HostPairingService.HashToken(newToken), Install.ToUpperInvariant());

        var list = Devices(mgr);
        Assert.Equal(1, list.GetArrayLength());
        Assert.Equal(firstId, list[0].GetProperty("id").GetString());
        Assert.Equal("Celular renomeado", list[0].GetProperty("name").GetString());
        Assert.False(mgr.VerifyDeviceToken(oldToken)); // token antigo deixa de valer
        Assert.True(mgr.VerifyDeviceToken(newToken));
    }

    [Fact]
    public void Claim_LegacyWithoutInstallIdStillAddsSeparateRows()
    {
        using var mgr = NewPairing();
        mgr.CompleteClaim("host-1", "user-owner", "", "", HostPairingService.HashToken(HostPairingService.GenerateDeviceToken()));
        mgr.CompleteClaim("host-1", "user-owner", "", "", HostPairingService.HashToken(HostPairingService.GenerateDeviceToken()));

        var list = Devices(mgr);
        Assert.Equal(2, list.GetArrayLength());
        Assert.StartsWith("Dispositivo Android (#", list[0].GetProperty("displayName").GetString());
    }

    [Fact]
    public void Claim_SameInstallFromOtherAccountIsNotMerged()
    {
        using var mgr = NewPairing();
        mgr.CompleteClaim("host-1", "user-owner", "Celular", "", HostPairingService.HashToken(HostPairingService.GenerateDeviceToken()), Install);
        var outcome = mgr.CompleteClaim("host-2", "user-other", "Celular", "Ana", HostPairingService.HashToken(HostPairingService.GenerateDeviceToken()), Install);
        Assert.Equal(ClaimOutcome.AwaitingApproval, outcome);
        mgr.ResolvePendingApproval("guest");
        Assert.Equal(2, Devices(mgr).GetArrayLength());
    }

    [Fact]
    public void UpdateDeviceName_ChangesOnlyTokenOwnerAndSurvivesRestart()
    {
        var token = HostPairingService.GenerateDeviceToken();
        using (var mgr = NewPairing())
        {
            mgr.CompleteClaim("host-1", "user-owner", "Dispositivo Android", "", HostPairingService.HashToken(token), Install);
            Assert.Equal((true, true), mgr.UpdateDeviceName(token, "Moto G84 da Sala"));
            Assert.Equal((true, false), mgr.UpdateDeviceName(token, "Moto G84 da Sala"));
            Assert.Equal((false, false), mgr.UpdateDeviceName("token-que-nao-existe", "Outro"));
            Assert.Equal((false, false), mgr.UpdateDeviceName(token, "   "));
        }

        using var restarted = NewPairing(); // simula reinício do executável
        var dev = Devices(restarted)[0];
        Assert.Equal("Moto G84 da Sala", dev.GetProperty("displayName").GetString());
        Assert.True(restarted.VerifyDeviceToken(token));
    }

    [Fact]
    public void LegacyIdentityFileWithoutNameOrInstallIdLoads()
    {
        var hash = HostPairingService.HashToken("legacy-token-0123456789");
        File.WriteAllText(_file, $$"""
            {"hostId":"h","userId":"u","hostSecret":"legacy-secret-0123456789abcdef",
             "pairedDevices":[{"id":"9f1e0000-0000-0000-0000-000000000000","name":"","tokenHash":"{{hash}}"}]}
            """);

        using var mgr = NewPairing();
        var dev = Devices(mgr)[0];
        Assert.Equal("Dispositivo sem nome (#9f1e)", dev.GetProperty("displayName").GetString());
        Assert.True(mgr.VerifyDeviceToken("legacy-token-0123456789"));
    }
}
