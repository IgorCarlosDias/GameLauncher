using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Sockets;
using System.ServiceProcess;
using GameLauncher.Core.Services;
using Microsoft.Win32;

namespace GameLauncher
{
    internal sealed class ServerStatus
    {
        public bool Backend { get; set; }
        public bool ServiceInstalled { get; set; }
        public string ServiceState { get; set; } = "Não instalado";
        public bool Online => Backend;
    }

    internal sealed class ApplyResult
    {
        public bool Saved { get; set; }
        public string Message { get; set; }
    }

    /// <summary>
    /// Controlador nativo do GameLauncherService (Windows Service em Session 0) com fallback para execução
    /// direta do binário GameLauncher.Service.exe em modo portátil/desenvolvimento. Zero Node.js / Zero PS1.
    /// </summary>
    internal sealed class ServerController
    {
        public const string WindowsServiceName = "GameLauncherService";
        private const string AutoStartTaskName = "GameLauncher Tray Agent";
        private const string RunRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunRegValue = "GameLauncherTray";

        public HostPaths Paths { get; }
        public HostConfigService Config { get; }
        public UpdateServices Updates { get; }

        public string ProjectDir => Paths.RootDir;
        public int BackendPort => Config.Port;
        public int DiscoveryPort => Config.DiscoveryUdpPort;
        public string Address => Config.ServerIp == "127.0.0.1" ? DetectLocalIp() : Config.ServerIp;
        public string Url => $"http://{Address}:{BackendPort}";

        public ServerController()
        {
            Paths = new HostPaths();
            Config = new HostConfigService(Paths, allowTokenGeneration: false);
            Updates = new UpdateServices(Config);
        }

        public string ServiceExePath
        {
            get
            {
                string besideMe = Path.Combine(AppContext.BaseDirectory, "GameLauncher.Service.exe");
                if (File.Exists(besideMe)) return besideMe;

                string rootExe = Path.Combine(Paths.RootDir, "GameLauncher.Service.exe");
                if (File.Exists(rootExe)) return rootExe;

                string debugBuild = Path.Combine(Paths.RootDir, "host", "GameLauncher.Service", "bin", "Debug", "net8.0-windows", "GameLauncher.Service.exe");
                if (File.Exists(debugBuild)) return debugBuild;

                return besideMe;
            }
        }

        public ServerStatus Probe()
        {
            bool be = IsPortListening(BackendPort);
            var (installed, state) = QueryWindowsService();
            return new ServerStatus
            {
                Backend = be,
                ServiceInstalled = installed,
                ServiceState = state
            };
        }

        public (bool Installed, string State) QueryWindowsService()
        {
            try
            {
                using var sc = new ServiceController(WindowsServiceName);
                var status = sc.Status;
                string pt = status switch
                {
                    ServiceControllerStatus.Running => "Em execução (Windows Service)",
                    ServiceControllerStatus.StartPending => "Iniciando...",
                    ServiceControllerStatus.StopPending => "Parando...",
                    ServiceControllerStatus.Stopped => "Parado (Windows Service)",
                    _ => status.ToString()
                };
                return (true, pt);
            }
            catch
            {
                return (false, "Modo portátil (serviço não instalado)");
            }
        }

        public bool Start(bool hidden)
        {
            var (installed, _) = QueryWindowsService();
            if (installed && hidden)
            {
                try
                {
                    using var sc = new ServiceController(WindowsServiceName);
                    if (sc.Status is ServiceControllerStatus.Stopped or ServiceControllerStatus.Paused)
                    {
                        sc.Start();
                        sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(15));
                    }
                    return true;
                }
                catch
                {
                    // Tenta elevar sc start se processo atual não for admin
                    if (RunElevated("sc.exe", $"start {WindowsServiceName}"))
                        return true;
                }
            }

            // Fallback: inicia GameLauncher.Service.exe diretamente (desenvolvimento ou Shift+Iniciar com console)
            string exe = ServiceExePath;
            if (!File.Exists(exe)) return false;

            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = exe,
                    WorkingDirectory = Paths.RootDir,
                    UseShellExecute = !hidden,
                    CreateNoWindow = hidden,
                    WindowStyle = hidden ? ProcessWindowStyle.Hidden : ProcessWindowStyle.Normal
                };
                Process.Start(psi);
                return true;
            }
            catch
            {
                return false;
            }
        }

        public bool Stop()
        {
            var (installed, _) = QueryWindowsService();
            if (installed)
            {
                try
                {
                    using var sc = new ServiceController(WindowsServiceName);
                    if (sc.Status != ServiceControllerStatus.Stopped)
                    {
                        sc.Stop();
                        sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(15));
                    }
                }
                catch
                {
                    RunElevated("sc.exe", $"stop {WindowsServiceName}");
                }
            }

            // Garante encerramento de instâncias diretas (modo portátil/dev)
            foreach (var p in Process.GetProcessesByName("GameLauncher.Service"))
            {
                try { p.Kill(entireProcessTree: true); } catch { }
                finally { p.Dispose(); }
            }

            return true;
        }

        public bool InstallOrRepairWindowsService()
        {
            string exe = ServiceExePath;
            if (!File.Exists(exe)) return false;

            string cmd = $"/c sc.exe stop {WindowsServiceName} >nul 2>&1 & " +
                         $"sc.exe delete {WindowsServiceName} >nul 2>&1 & " +
                         $"timeout /t 1 /nobreak >nul & " +
                         $"sc.exe create {WindowsServiceName} binPath= \"\\\"{exe}\\\"\" start= auto DisplayName= \"GameLauncher Host Service\" & " +
                         $"sc.exe description {WindowsServiceName} \"Servico nativo de controle remoto, biblioteca de jogos e Wake-on-LAN do GameLauncher.\" & " +
                         $"sc.exe failure {WindowsServiceName} reset= 86400 actions= restart/5000/restart/15000/restart/30000 & " +
                         $"sc.exe start {WindowsServiceName}";
            return RunElevated("cmd.exe", cmd);
        }

        public bool ApplyFirewall(int bePort)
        {
            string cmd =
                $"/c netsh advfirewall firewall delete rule name=\"GameLauncher API\" >nul 2>&1 & " +
                $"netsh advfirewall firewall delete rule name=\"GameLauncher Web\" >nul 2>&1 & " +
                $"netsh advfirewall firewall delete rule name=\"GameLauncher Discovery\" >nul 2>&1 & " +
                $"netsh advfirewall firewall add rule name=\"GameLauncher API\" dir=in action=allow protocol=TCP localport={bePort} profile=private & " +
                $"netsh advfirewall firewall add rule name=\"GameLauncher Discovery\" dir=in action=allow protocol=UDP localport={Config.DiscoveryUdpPort} profile=private";
            return RunElevated("cmd.exe", cmd);
        }

        public bool IsAutoStartEnabled()
        {
            try
            {
                using var p = Process.Start(new ProcessStartInfo
                {
                    FileName = "schtasks.exe",
                    Arguments = $"/Query /TN \"{AutoStartTaskName}\"",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                });
                p?.WaitForExit(3000);
                if (p != null && p.ExitCode == 0) return true;

                using var hkcu = Registry.CurrentUser.OpenSubKey(RunRegPath, false);
                if (!string.IsNullOrWhiteSpace(hkcu?.GetValue(RunRegValue) as string))
                    return true;
                using var hklm = Registry.LocalMachine.OpenSubKey(RunRegPath, false);
                return !string.IsNullOrWhiteSpace(hklm?.GetValue(RunRegValue) as string);
            }
            catch
            {
                return false;
            }
        }

        public bool SetAutoStart(bool enable)
        {
            try
            {
                using var hkcu = Registry.CurrentUser.OpenSubKey(RunRegPath, true);
                hkcu?.DeleteValue(RunRegValue, false);
            }
            catch { }

            if (enable)
            {
                string exe = Application.ExecutablePath;
                string cmd = $"/c reg delete \"HKLM\\{RunRegPath}\" /v {RunRegValue} /f >nul 2>&1 & " +
                             $"schtasks /Create /TN \"{AutoStartTaskName}\" /TR \"\\\"{exe}\\\" --hidden\" /SC ONLOGON /RL HIGHEST /F & " +
                             $"sc.exe config {WindowsServiceName} start= auto >nul 2>&1";
                return RunElevated("cmd.exe", cmd);
            }
            else
            {
                string cmd = $"/c reg delete \"HKLM\\{RunRegPath}\" /v {RunRegValue} /f >nul 2>&1 & " +
                             $"schtasks /Delete /TN \"{AutoStartTaskName}\" /F >nul 2>&1";
                return RunElevated("cmd.exe", cmd);
            }
        }

        public ApplyResult ApplySettings(string gameFolder, bool applyFirewall, bool autoStart, bool createShortcut)
        {
            try
            {
                Config.ReloadFromDisk();
                Config.UpdateSettings(new HostSettingsPatch
                {
                    GameFolder = (gameFolder ?? "").Trim()
                });

                string warning = null;
                if (applyFirewall && !ApplyFirewall(BackendPort))
                    warning = "Firewall não aplicado (requer confirmação de administrador).";

                SetAutoStart(autoStart);

                if (createShortcut)
                    CreateDesktopShortcut();

                return new ApplyResult { Saved = true, Message = warning };
            }
            catch (Exception ex)
            {
                return new ApplyResult { Saved = false, Message = ex.Message };
            }
        }

        private static void CreateDesktopShortcut()
        {
            try
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string lnkPath = Path.Combine(desktop, "GameLauncher.lnk");
                var shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null) return;
                dynamic shell = Activator.CreateInstance(shellType);
                dynamic sc = shell.CreateShortcut(lnkPath);
                sc.TargetPath = Application.ExecutablePath;
                sc.WorkingDirectory = Path.GetDirectoryName(Application.ExecutablePath);
                sc.Description = "GameLauncher Host";
                sc.Save();
            }
            catch { }
        }

        private static bool RunElevated(string fileName, string arguments)
        {
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = fileName,
                    Arguments = arguments,
                    UseShellExecute = true,
                    Verb = "runas",
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                using var p = Process.Start(psi);
                p?.WaitForExit(20000);
                return p != null && p.ExitCode == 0;
            }
            catch
            {
                return false;
            }
        }

        private static bool IsPortListening(int port)
        {
            try
            {
                using var client = new TcpClient();
                var res = client.BeginConnect("127.0.0.1", port, null, null);
                bool ok = res.AsyncWaitHandle.WaitOne(TimeSpan.FromMilliseconds(220));
                if (!ok) return false;
                client.EndConnect(res);
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static string DetectLocalIp()
        {
            var wol = WolService.DetectTarget();
            return !string.IsNullOrWhiteSpace(wol.LanIp) ? wol.LanIp : "127.0.0.1";
        }
    }
}
