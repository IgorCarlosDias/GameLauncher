using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace GameLauncher.Core.Security;

/// <summary>
/// Inicia jogos e atalhos SEM o token de administrador do agente.
///
/// O GameLauncher.exe roda elevado (tarefa com RunLevel=Highest) para injetar entrada em janelas
/// elevadas. Sem isto, todo jogo herdava esse token: qualquer .lnk/.exe gravável por um processo comum
/// (pasta de jogos em C:\, executável de jogo fora de Program Files) virava execução como administrador
/// quando o jogo era aberto pelo celular — um desvio do UAC (e escalonamento entre contas do PC).
///
/// Aqui o processo nasce com o token do shell do usuário (explorer.exe, integridade média), o mesmo de
/// um duplo clique na área de trabalho. Jogos que exigem administrador continuam pedindo UAC normalmente.
/// Falha fechada: sem shell não elevado disponível, nada é executado.
/// </summary>
public static class UnelevatedLauncher
{
    /// <summary>True quando o processo atual tem token elevado (UAC).</summary>
    public static bool IsCurrentProcessElevated()
    {
        try
        {
            using var id = WindowsIdentity.GetCurrent();
            return IsTokenElevated(id.Token);
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// Monta a linha de comando: .exe com argumentos do atalho; qualquer outro alvo (URI steam://, .url,
    /// documento) é entregue ao explorer.exe, que o abre com a associação do usuário. Nulo se o alvo for inválido.
    /// </summary>
    public static (string Application, string CommandLine)? BuildCommand(string target, string? arguments, string windowsDir, bool forceShell = false)
    {
        if (string.IsNullOrWhiteSpace(target) || target.IndexOfAny(new[] { '"', '\0', '\r', '\n' }) >= 0) return null;
        var args = (arguments ?? string.Empty).Replace("\0", string.Empty).Replace("\r", " ").Replace("\n", " ").Trim();

        bool isUri = target.Contains("://", StringComparison.Ordinal);
        if (!forceShell && !isUri && target.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) && Path.IsPathFullyQualified(target))
            return (target, $"\"{target}\"" + (args.Length > 0 ? " " + args : string.Empty));

        var explorer = Path.Combine(windowsDir, "explorer.exe");
        return (explorer, $"\"{explorer}\" \"{target}\"");
    }

    /// <summary>Inicia o alvo com o token do shell do usuário. Retorna false (com o motivo) se não for possível.</summary>
    public static bool TryLaunch(string target, string? workingDir, string? arguments, out string error)
    {
        error = string.Empty;
        var windowsDir = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        if (string.IsNullOrEmpty(windowsDir)) windowsDir = @"C:\Windows";
        var command = BuildCommand(target, arguments, windowsDir);
        if (command is null)
        {
            error = "alvo inválido";
            return false;
        }

        if (!TryGetShellPrimaryToken(out var token, out error)) return false;
        using (token)
        {
            IntPtr env = IntPtr.Zero;
            try
            {
                if (!CreateEnvironmentBlock(out env, token, false)) env = IntPtr.Zero;

                var si = new STARTUPINFOW
                {
                    cb = Marshal.SizeOf<STARTUPINFOW>(),
                    lpDesktop = @"winsta0\default",
                    dwFlags = STARTF_USESHOWWINDOW,
                    wShowWindow = SW_SHOWNORMAL
                };
                var cwd = !string.IsNullOrWhiteSpace(workingDir) && Directory.Exists(workingDir) ? workingDir : null;
                uint flags = env != IntPtr.Zero ? CREATE_UNICODE_ENVIRONMENT : 0;

                if (!CreateProcessWithTokenW(token, 0, command.Value.Application, command.Value.CommandLine, flags, env, cwd, ref si, out var pi))
                {
                    int lastError = Marshal.GetLastWin32Error();
                    // Jogo com manifesto requireAdministrator: entrega ao Explorer do usuário, que mostra o UAC no PC.
                    // A elevação passa a depender de consentimento na tela, em vez de herdar o token do agente.
                    // (Os argumentos do atalho não passam pelo Explorer nesse caso.)
                    var viaShell = lastError == ERROR_ELEVATION_REQUIRED ? BuildCommand(target, null, windowsDir, forceShell: true) : null;
                    if (viaShell is null ||
                        !CreateProcessWithTokenW(token, 0, viaShell.Value.Application, viaShell.Value.CommandLine, flags, env, cwd, ref si, out pi))
                    {
                        error = "CreateProcessWithTokenW: " + new Win32Exception(viaShell is null ? lastError : Marshal.GetLastWin32Error()).Message;
                        return false;
                    }
                }
                if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
                if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
                return true;
            }
            finally
            {
                if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
            }
        }
    }

    private static bool TryGetShellPrimaryToken(out SafeAccessTokenHandle token, out string error)
    {
        token = SafeAccessTokenHandle.InvalidHandle;
        error = string.Empty;

        var shell = GetShellWindow();
        if (shell == IntPtr.Zero)
        {
            error = "shell do Windows (explorer.exe) não está em execução";
            return false;
        }
        GetWindowThreadProcessId(shell, out uint shellPid);
        if (shellPid == 0)
        {
            error = "PID do shell indisponível";
            return false;
        }

        using var process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, shellPid);
        if (process.IsInvalid)
        {
            error = "OpenProcess(shell): " + new Win32Exception(Marshal.GetLastWin32Error()).Message;
            return false;
        }
        if (!OpenProcessToken(process, TOKEN_DUPLICATE | TOKEN_QUERY, out var shellToken))
        {
            error = "OpenProcessToken(shell): " + new Win32Exception(Marshal.GetLastWin32Error()).Message;
            return false;
        }
        using (shellToken)
        {
            // Shell elevado (configuração incomum) não rebaixaria nada: recusa em vez de executar como admin
            if (IsTokenElevated(shellToken.DangerousGetHandle()))
            {
                error = "o shell do usuário está elevado; o jogo não será aberto como administrador";
                return false;
            }
            const uint access = TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT | TOKEN_ADJUST_SESSIONID;
            if (!DuplicateTokenEx(shellToken, access, IntPtr.Zero, SecurityImpersonation, TokenPrimary, out token))
            {
                error = "DuplicateTokenEx: " + new Win32Exception(Marshal.GetLastWin32Error()).Message;
                return false;
            }
        }
        return true;
    }

    private static bool IsTokenElevated(IntPtr token)
    {
        int size = Marshal.SizeOf<int>();
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try
        {
            return GetTokenInformation(token, TokenElevation, buffer, size, out _) && Marshal.ReadInt32(buffer) != 0;
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    private const int ERROR_ELEVATION_REQUIRED = 740;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint TOKEN_ASSIGN_PRIMARY = 0x0001;
    private const uint TOKEN_DUPLICATE = 0x0002;
    private const uint TOKEN_QUERY = 0x0008;
    private const uint TOKEN_ADJUST_DEFAULT = 0x0080;
    private const uint TOKEN_ADJUST_SESSIONID = 0x0100;
    private const int SecurityImpersonation = 2;
    private const int TokenPrimary = 1;
    private const int TokenElevation = 20;
    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    private const int STARTF_USESHOWWINDOW = 0x00000001;
    private const short SW_SHOWNORMAL = 1;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFOW
    {
        public int cb;
        public string? lpReserved;
        public string? lpDesktop;
        public string? lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetShellWindow();

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(uint desiredAccess, bool inheritHandle, uint processId);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool OpenProcessToken(SafeProcessHandle process, uint desiredAccess, out SafeAccessTokenHandle token);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DuplicateTokenEx(SafeAccessTokenHandle existing, uint desiredAccess, IntPtr attributes,
        int impersonationLevel, int tokenType, out SafeAccessTokenHandle newToken);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, int infoLength, out int returnLength);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreateProcessWithTokenW(SafeAccessTokenHandle token, uint logonFlags, string? applicationName,
        string commandLine, uint creationFlags, IntPtr environment, string? currentDirectory,
        ref STARTUPINFOW startupInfo, out PROCESS_INFORMATION processInfo);

    [DllImport("userenv.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreateEnvironmentBlock(out IntPtr environment, SafeAccessTokenHandle token, bool inherit);

    [DllImport("userenv.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DestroyEnvironmentBlock(IntPtr environment);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr handle);
}
