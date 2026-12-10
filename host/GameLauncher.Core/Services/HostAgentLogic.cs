namespace GameLauncher.Core.Services;

/// <summary>Estado exibido pela janela do host (GameLauncher.exe).</summary>
public enum HostRunState
{
    Offline,
    Starting,
    Online,
    Stopping
}

/// <summary>Estado do Windows Service no Gerenciador de Controle de Serviços (SCM).</summary>
public enum ScmState
{
    NotInstalled,
    Stopped,
    StartPending,
    Running,
    StopPending,
    Other
}

/// <summary>Operação de serviço disparada pela própria janela e ainda em andamento.</summary>
public enum ServiceAction
{
    None,
    Starting,
    Stopping
}

/// <summary>O que a janela pode oferecer em cada estado.</summary>
public readonly record struct HostControls(bool CanStart, bool CanStop, bool CanPair);

/// <summary>
/// Regras puras que mantêm o que a janela mostra coerente com o estado real do serviço:
/// a API ouvindo na porta TCP, o estado no SCM e a operação iniciada pela própria janela.
/// </summary>
public static class HostRunStateResolver
{
    public static HostRunState Resolve(bool apiListening, ScmState scm, ServiceAction action)
    {
        if (action == ServiceAction.Starting) return HostRunState.Starting;
        if (action == ServiceAction.Stopping) return HostRunState.Stopping;
        if (scm == ScmState.StopPending) return HostRunState.Stopping;
        if (apiListening) return HostRunState.Online;
        // Serviço já rodando mas a API ainda não abriu a porta: está subindo
        if (scm is ScmState.StartPending or ScmState.Running) return HostRunState.Starting;
        return HostRunState.Offline;
    }

    /// <param name="otherBusy">Outra operação da janela (firewall, auto-start, atualização) em andamento.</param>
    public static HostControls Controls(HostRunState state, ServiceAction action, bool otherBusy)
    {
        bool idle = action == ServiceAction.None && !otherBusy;
        return new HostControls(
            CanStart: idle && state == HostRunState.Offline,
            // "Iniciando" vindo do SCM (sem ação da janela) também pode ser parado: destrava serviço preso
            CanStop: idle && (state == HostRunState.Online || state == HostRunState.Starting),
            CanPair: action == ServiceAction.None && state == HostRunState.Online);
    }
}

/// <summary>Resultado informado ao executável reaberto pelo instalador.</summary>
public enum AfterUpdateResult
{
    None,
    Succeeded,
    Failed
}

/// <summary>
/// Contrato entre o executável e o instalador (installer/GameLauncher.iss) na atualização silenciosa:
/// o instalador reabre o executável com --after-update (ou --after-update=failed, se a instalação falhar).
/// </summary>
public static class DesktopUpdateLaunch
{
    public const string AfterUpdateFlag = "--after-update";
    public const string HiddenFlag = "--hidden";

    public static string BuildInstallerArguments(bool showWindowAfter, string appExePath, string logPath)
    {
        // Caminhos do Windows não contêm aspas; removê-las impede quebrar a linha de comando
        static string Clean(string value) => (value ?? string.Empty).Replace("\"", string.Empty).Trim();

        return "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS /GLUPDATE=1 " +
               $"/GLSHOW={(showWindowAfter ? 1 : 0)} \"/GLAPP={Clean(appExePath)}\" \"/LOG={Clean(logPath)}\"";
    }

    public static AfterUpdateResult ParseAfterUpdate(IEnumerable<string>? args)
    {
        var result = AfterUpdateResult.None;
        foreach (var raw in args ?? Array.Empty<string>())
        {
            var arg = (raw ?? string.Empty).Trim();
            if (arg.Equals(AfterUpdateFlag, StringComparison.OrdinalIgnoreCase) ||
                arg.Equals(AfterUpdateFlag + "=ok", StringComparison.OrdinalIgnoreCase))
            {
                result = AfterUpdateResult.Succeeded;
            }
            else if (arg.Equals(AfterUpdateFlag + "=failed", StringComparison.OrdinalIgnoreCase))
            {
                return AfterUpdateResult.Failed;
            }
        }
        return result;
    }

    public static string LogFileName(string? version)
        => $"update-v{UpdateServices.NormalizeVersion(version) ?? "desconhecida"}.log";
}
