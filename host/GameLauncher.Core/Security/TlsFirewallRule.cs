using System.Diagnostics;

namespace GameLauncher.Core.Security;

/// <summary>
/// Atualizações silenciosas não repetem a etapa de firewall do instalador. Quando o usuário optou pelas
/// regras do GameLauncher (existe "GameLauncher API", da porta 3060), o serviço cria a regra equivalente
/// para a porta HTTPS, também só na rede privada. Sem essa escolha, nada é alterado.
/// </summary>
public static class TlsFirewallRule
{
    public const string ApiRuleName = "GameLauncher API";
    public const string TlsRuleName = "GameLauncher API TLS";

    public static void Ensure(int tlsPort, Action<string>? log = null)
    {
        if (!OperatingSystem.IsWindows() || !DataDirectoryAcl.IsLocalSystem()) return;
        if (tlsPort is <= 0 or > 65535) return;
        try
        {
            if (!RuleExists(ApiRuleName) || RuleExists(TlsRuleName)) return;
            var ok = RunNetsh($"advfirewall firewall add rule name=\"{TlsRuleName}\" dir=in action=allow protocol=TCP localport={tlsPort} profile=private") == 0;
            log?.Invoke(ok
                ? $"Regra de firewall \"{TlsRuleName}\" (TCP {tlsPort}, rede privada) criada."
                : $"Não foi possível criar a regra de firewall \"{TlsRuleName}\".");
        }
        catch (Exception ex)
        {
            log?.Invoke($"Firewall da porta HTTPS não verificado: {ex.Message}");
        }
    }

    private static bool RuleExists(string name)
        => RunNetsh($"advfirewall firewall show rule name=\"{name}\"") == 0;

    private static int RunNetsh(string args)
    {
        var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "netsh.exe"), args)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        using var p = Process.Start(psi)!;
        p.StandardOutput.ReadToEnd();
        p.StandardError.ReadToEnd();
        if (!p.WaitForExit(15000)) { try { p.Kill(); } catch { } return -1; }
        return p.ExitCode;
    }
}
