using System;
using System.Diagnostics;
using System.IO;
using System.Security;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

namespace GameLauncher
{
    /// <summary>
    /// Inicialização automática do agente de bandeja (GameLauncher.exe) no logon do usuário.
    ///
    /// O executável exige elevação (requireAdministrator). O Windows ignora em silêncio programas
    /// elevados registrados nas chaves Run, então o único mecanismo que funciona é uma Tarefa Agendada
    /// com RunLevel=HighestAvailable. A tarefa é registrada por XML para fixar as configurações que o
    /// "schtasks /Create /SC ONLOGON" deixa com padrões ruins (limite de 72 h e bloqueio na bateria).
    /// </summary>
    internal static class AutoStartManager
    {
        public const string TaskName = "GameLauncher Tray Agent";
        private const string RunRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunRegValue = "GameLauncherTray";

        /// <summary>Marca presente no XML das tarefas criadas por esta versão (para detectar tarefas antigas).</summary>
        private const string TaskSchemaMarker = "GameLauncher autostart v2";

        private static string CurrentExe => Application.ExecutablePath;

        /// <summary>Auto-start só conta como ativo quando a tarefa agendada existe (as chaves Run não funcionam para o .exe elevado).</summary>
        public static bool IsEnabled() => QueryTaskXml() != null;

        /// <summary>Ativa ou desativa o auto-start. Sempre remove as chaves Run legadas.</summary>
        public static bool Set(bool enable)
        {
            bool ok = enable ? Register() : Unregister();
            RemoveLegacyRunEntries();
            if (enable && ok)
                RunHidden("sc.exe", "config GameLauncherService start= auto");
            return ok;
        }

        /// <summary>
        /// Autocorreção executada a cada início do agente e pelo instalador:
        /// - chaves Run legadas sem tarefa  => o usuário queria auto-start: cria a tarefa;
        /// - tarefa apontando para outro .exe ou criada por versão antiga => recria;
        /// - com a tarefa válida, remove as chaves Run legadas.
        /// </summary>
        public static void EnsureHealthy()
        {
            try
            {
                string xml = QueryTaskXml();
                bool legacy = HasLegacyRunEntries();

                if (xml == null)
                {
                    if (legacy && Register())
                        RemoveLegacyRunEntries();
                    return;
                }

                bool pointsToThisExe = xml.IndexOf(SecurityElement.Escape(CurrentExe), StringComparison.OrdinalIgnoreCase) >= 0
                                       || xml.IndexOf(CurrentExe, StringComparison.OrdinalIgnoreCase) >= 0;
                bool currentSchema = xml.IndexOf(TaskSchemaMarker, StringComparison.Ordinal) >= 0;

                if (!pointsToThisExe || !currentSchema)
                    Register();

                if (legacy)
                    RemoveLegacyRunEntries();
            }
            catch
            {
                // Nunca impede o agente de abrir
            }
        }

        public static bool HasLegacyRunEntries()
        {
            try
            {
                using var hkcu = Registry.CurrentUser.OpenSubKey(RunRegPath, false);
                if (!string.IsNullOrWhiteSpace(hkcu?.GetValue(RunRegValue) as string)) return true;
                using var hklm = Registry.LocalMachine.OpenSubKey(RunRegPath, false);
                return !string.IsNullOrWhiteSpace(hklm?.GetValue(RunRegValue) as string);
            }
            catch
            {
                return false;
            }
        }

        public static void RemoveLegacyRunEntries()
        {
            try
            {
                using var hkcu = Registry.CurrentUser.OpenSubKey(RunRegPath, true);
                hkcu?.DeleteValue(RunRegValue, false);
            }
            catch { }

            try
            {
                using var hklm = Registry.LocalMachine.OpenSubKey(RunRegPath, true);
                hklm?.DeleteValue(RunRegValue, false);
            }
            catch
            {
                // Sem elevação: tenta pelo reg.exe elevado
                RunElevated("reg.exe", $"delete \"HKLM\\{RunRegPath}\" /v {RunRegValue} /f");
            }
        }

        private static bool Register()
        {
            // Sem elevação: o próprio executável instalado (Program Files) faz o registro elevado.
            // Antes o XML ia para %TEMP% e o schtasks elevado o lia de lá: um processo comum da mesma conta
            // podia trocar o arquivo nesse intervalo e criar uma tarefa elevada com outro comando.
            if (!IsElevated()) return RunElevated(CurrentExe, "--register-autostart");

            string xmlPath = Path.Combine(ProtectedTempDir(), $"gl-autostart-{Guid.NewGuid():N}.xml");
            try
            {
                using var identity = WindowsIdentity.GetCurrent();
                string xml = BuildTaskXml(CurrentExe, identity.Name, identity.User?.Value ?? identity.Name);
                // schtasks /XML espera UTF-16 com BOM; arquivo só para SYSTEM e Administradores
                WriteProtectedFile(xmlPath, Encoding.Unicode.GetPreamble(), Encoding.Unicode.GetBytes(xml));

                string args = $"/Create /TN \"{TaskName}\" /XML \"{xmlPath}\" /F";
                return RunHidden("schtasks.exe", args) == 0;
            }
            catch
            {
                return false;
            }
            finally
            {
                try { File.Delete(xmlPath); } catch { }
            }
        }

        /// <summary>%ProgramData%\GameLauncher\updates (só SYSTEM/Administradores após a instalação).</summary>
        private static string ProtectedTempDir()
        {
            var dir = Path.Combine(GameLauncher.Core.Services.HostPaths.GetDefaultProgramDataDir(), "updates");
            Directory.CreateDirectory(dir);
            return dir;
        }

        private static void WriteProtectedFile(string path, byte[] preamble, byte[] content)
        {
            var security = new FileSecurity();
            security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
            security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), FileSystemRights.FullControl, AccessControlType.Allow));
            security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null), FileSystemRights.FullControl, AccessControlType.Allow));
            using var fs = new FileInfo(path).Create(FileMode.CreateNew, FileSystemRights.FullControl, FileShare.Read, 4096, FileOptions.None, security);
            fs.Write(preamble, 0, preamble.Length);
            fs.Write(content, 0, content.Length);
        }

        private static bool Unregister()
        {
            if (QueryTaskXml() == null) return true;
            string args = $"/Delete /TN \"{TaskName}\" /F";
            return IsElevated() ? RunHidden("schtasks.exe", args) == 0 : RunElevated("schtasks.exe", args);
        }

        internal static string BuildTaskXml(string exePath, string userName, string userSid)
        {
            string exe = SecurityElement.Escape(exePath);
            string dir = SecurityElement.Escape(Path.GetDirectoryName(exePath) ?? string.Empty);
            string user = SecurityElement.Escape(userName);
            string sid = SecurityElement.Escape(userSid);

            return $@"<?xml version=""1.0"" encoding=""UTF-16""?>
<Task version=""1.2"" xmlns=""http://schemas.microsoft.com/windows/2004/02/mit/task"">
  <RegistrationInfo>
    <Author>GameLauncher</Author>
    <Description>{TaskSchemaMarker}: inicia o agente de bandeja do GameLauncher (elevado) no logon.</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>{user}</UserId>
      <Delay>PT10S</Delay>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id=""Author"">
      <UserId>{sid}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>6</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context=""Author"">
    <Exec>
      <Command>{exe}</Command>
      <Arguments>--hidden</Arguments>
      <WorkingDirectory>{dir}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
";
        }

        /// <summary>XML da tarefa registrada, ou null se ela não existir.</summary>
        private static string QueryTaskXml()
        {
            try
            {
                using var p = Process.Start(new ProcessStartInfo
                {
                    FileName = "schtasks.exe",
                    Arguments = $"/Query /TN \"{TaskName}\" /XML",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                });
                if (p == null) return null;
                string output = p.StandardOutput.ReadToEnd();
                p.WaitForExit(5000);
                return p.ExitCode == 0 && output.Contains("<Task", StringComparison.Ordinal) ? output : null;
            }
            catch
            {
                return null;
            }
        }

        private static bool IsElevated()
        {
            try
            {
                using var id = WindowsIdentity.GetCurrent();
                return new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator);
            }
            catch
            {
                return false;
            }
        }

        private static int RunHidden(string fileName, string arguments)
        {
            try
            {
                using var p = Process.Start(new ProcessStartInfo
                {
                    FileName = fileName,
                    Arguments = arguments,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                });
                if (p == null) return -1;
                p.StandardOutput.ReadToEnd();
                p.WaitForExit(20000);
                return p.ExitCode;
            }
            catch
            {
                return -1;
            }
        }

        private static bool RunElevated(string fileName, string arguments)
        {
            try
            {
                using var p = Process.Start(new ProcessStartInfo
                {
                    FileName = fileName,
                    Arguments = arguments,
                    UseShellExecute = true,
                    Verb = "runas",
                    WindowStyle = ProcessWindowStyle.Hidden
                });
                p?.WaitForExit(20000);
                return p != null && p.ExitCode == 0;
            }
            catch
            {
                return false;
            }
        }
    }
}
