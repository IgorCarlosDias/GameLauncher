using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.ServiceProcess;
using GameLauncher.Core.Services;
using Microsoft.Win32;

namespace GameLauncher
{
    /// <summary>Retrato do host num instante, obtido fora da thread da interface.</summary>
    internal sealed class ServerStatus
    {
        /// <summary>API/WebSocket ouvindo na porta TCP.</summary>
        public bool Backend { get; set; }
        /// <summary>Descoberta na rede local ouvindo na porta UDP.</summary>
        public bool Discovery { get; set; }
        public ScmState Scm { get; set; } = ScmState.NotInstalled;
        public bool ServiceInstalled => Scm != ScmState.NotInstalled;
        public string Address { get; set; } = "127.0.0.1";
        public bool HasLan => !string.IsNullOrWhiteSpace(Address) && Address != "127.0.0.1";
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

        /// <summary>
        /// Consulta portas em escuta (sem abrir conexão com o serviço), o estado no SCM e o IP da rede local.
        /// Pode levar dezenas de milissegundos: chame fora da thread da interface.
        /// </summary>
        public ServerStatus Probe()
        {
            var (tcp, udp) = ListeningPorts(BackendPort, DiscoveryPort);
            return new ServerStatus
            {
                Backend = tcp,
                Discovery = udp,
                Scm = QueryScmState(),
                Address = Address
            };
        }

        /// <summary>Checagem leve (só a tabela de portas TCP) para diálogos que precisam saber se a API responde.</summary>
        public bool IsApiListening() => ListeningPorts(BackendPort, DiscoveryPort).Tcp;

        public ScmState QueryScmState()
        {
            try
            {
                using var sc = new ServiceController(WindowsServiceName);
                return sc.Status switch
                {
                    ServiceControllerStatus.Running => ScmState.Running,
                    ServiceControllerStatus.StartPending or ServiceControllerStatus.ContinuePending => ScmState.StartPending,
                    ServiceControllerStatus.StopPending or ServiceControllerStatus.PausePending => ScmState.StopPending,
                    ServiceControllerStatus.Stopped or ServiceControllerStatus.Paused => ScmState.Stopped,
                    _ => ScmState.Other
                };
            }
            catch (InvalidOperationException)
            {
                return ScmState.NotInstalled; // serviço não registrado (modo portátil/desenvolvimento)
            }
            catch
            {
                return ScmState.Other;
            }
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
                $"netsh advfirewall firewall delete rule name=\"GameLauncher API TLS\" >nul 2>&1 & " +
                $"netsh advfirewall firewall add rule name=\"GameLauncher API\" dir=in action=allow protocol=TCP localport={bePort} profile=private & " +
                // HTTPS/WSS da rede local (certificado próprio fixado no app): sempre API + 2
                $"netsh advfirewall firewall add rule name=\"GameLauncher API TLS\" dir=in action=allow protocol=TCP localport={bePort + 2} profile=private & " +
                $"netsh advfirewall firewall add rule name=\"GameLauncher Discovery\" dir=in action=allow protocol=UDP localport={Config.DiscoveryUdpPort} profile=private";
            return RunElevated("cmd.exe", cmd);
        }

        /// <summary>Ativo apenas quando a Tarefa Agendada existe (chaves Run não abrem o .exe elevado).</summary>
        public bool IsAutoStartEnabled() => AutoStartManager.IsEnabled();

        public bool SetAutoStart(bool enable) => AutoStartManager.Set(enable);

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

        private static (bool Tcp, bool Udp) ListeningPorts(int tcpPort, int udpPort)
        {
            try
            {
                var props = IPGlobalProperties.GetIPGlobalProperties();
                bool tcp = props.GetActiveTcpListeners().Any(ep => ep.Port == tcpPort);
                bool udp = props.GetActiveUdpListeners().Any(ep => ep.Port == udpPort);
                return (tcp, udp);
            }
            catch
            {
                // Tabela de portas indisponível: volta ao teste de conexão (sem dado de UDP)
                bool tcp = IsPortListening(tcpPort);
                return (tcp, tcp);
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
