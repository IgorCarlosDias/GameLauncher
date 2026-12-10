using System.ComponentModel;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace GameLauncher.Core.Security;

/// <summary>
/// Confere quem está do outro lado do pipe GameLauncherSessionAgent.
/// O agente (GameLauncher.exe elevado) só aceita o GameLauncher.Service.exe instalado (Session 0);
/// o serviço só fala com o GameLauncher.exe instalado ao lado dele. Sem isso, um processo comum poderia comandar o agente
/// elevado ou criar o pipe antes dele e receber o que o celular digita.
/// </summary>
public static class PipePeerVerifier
{
    public const string AgentExeName = "GameLauncher.exe";
    public const string ServiceExeName = "GameLauncher.Service.exe";

    /// <summary>
    /// Lado do agente: o cliente precisa ser o GameLauncher.Service.exe instalado, rodando na Session 0.
    /// Não usa impersonação: com o token do cliente em nível Identification o processo não consegue
    /// ler arquivos (nem carregar assemblies), então tudo é conferido pelo PID do cliente.
    /// </summary>
    public static bool IsTrustedServiceClient(NamedPipeServerStream pipe, out string reason)
    {
        reason = string.Empty;
        if (!GetNamedPipeClientSessionId(pipe.SafePipeHandle, out uint sessionId))
        {
            reason = "sessão do cliente indisponível (" + new Win32Exception(Marshal.GetLastWin32Error()).Message + ")";
            return false;
        }
        if (sessionId != 0)
        {
            reason = $"cliente na sessão {sessionId}; só o serviço (Session 0) comanda o agente";
            return false;
        }
        if (!GetNamedPipeClientProcessId(pipe.SafePipeHandle, out uint pid))
        {
            reason = "PID do cliente indisponível (" + new Win32Exception(Marshal.GetLastWin32Error()).Message + ")";
            return false;
        }

        var image = TryGetProcessImagePath(pid);
        var expected = ExpectedServicePath();
        if (image is not null && IsSamePath(image, expected)) return true;
        reason = $"processo {pid} é \"{image ?? "?"}\", esperado \"{expected}\"";
        return false;
    }

    /// <summary>
    /// Lado do serviço: o servidor do pipe precisa ser o GameLauncher.exe da pasta de instalação
    /// (Program Files, onde só administradores gravam).
    /// </summary>
    public static bool IsTrustedAgentServer(NamedPipeClientStream pipe, out string reason)
    {
        reason = string.Empty;
        if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out uint pid))
        {
            reason = "PID do servidor indisponível (" + new Win32Exception(Marshal.GetLastWin32Error()).Message + ")";
            return false;
        }

        var image = TryGetProcessImagePath(pid);
        if (image is null)
        {
            reason = "não foi possível ler o executável do processo " + pid;
            return false;
        }

        var expected = ExpectedAgentPath();
        if (IsSamePath(image, expected)) return true;
        reason = $"processo {pid} é \"{image}\", esperado \"{expected}\"";
        return false;
    }

    public static string ExpectedAgentPath() => Path.Combine(AppContext.BaseDirectory, AgentExeName);

    public static string ExpectedServicePath() => Path.Combine(AppContext.BaseDirectory, ServiceExeName);

    public static bool IsSamePath(string? a, string? b)
    {
        if (string.IsNullOrWhiteSpace(a) || string.IsNullOrWhiteSpace(b)) return false;
        try
        {
            return string.Equals(Path.GetFullPath(a), Path.GetFullPath(b), StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    private static string? TryGetProcessImagePath(uint pid)
    {
        const uint ProcessQueryLimitedInformation = 0x1000;
        using var process = OpenProcess(ProcessQueryLimitedInformation, false, pid);
        if (process.IsInvalid) return null;

        var buffer = new StringBuilder(1024);
        int size = buffer.Capacity;
        return QueryFullProcessImageNameW(process, 0, buffer, ref size) ? buffer.ToString(0, size) : null;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out uint serverProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint clientProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetNamedPipeClientSessionId(SafePipeHandle pipe, out uint clientSessionId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(uint desiredAccess, bool inheritHandle, uint processId);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool QueryFullProcessImageNameW(SafeProcessHandle process, int flags, StringBuilder exeName, ref int size);
}
