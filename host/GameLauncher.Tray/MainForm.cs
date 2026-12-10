using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using GameLauncher.Core.Services;

namespace GameLauncher
{
    internal static class Program
    {
        // Nomes mantidos: outras versões do agente usam o mesmo mutex de instância única
        private const string MutexName = "GameLauncher.Manager.SingleInstance";
        private const string ShowEventName = "GameLauncher.Manager.ShowWindow";

        [STAThread]
        private static void Main(string[] args)
        {
            Native.EnableDpiAwareness();

            // Modos sem interface usados pelo instalador (processo já elevado)
            if (LaunchOptions.HasFlag(args, "--register-autostart"))
            {
                Environment.Exit(AutoStartManager.Set(true) ? 0 : 1);
                return;
            }
            if (LaunchOptions.HasFlag(args, "--unregister-autostart"))
            {
                Environment.Exit(AutoStartManager.Set(false) ? 0 : 1);
                return;
            }
            if (LaunchOptions.HasFlag(args, "--migrate-autostart"))
            {
                AutoStartManager.EnsureHealthy();
                Environment.Exit(0);
                return;
            }

            LaunchOptions options = LaunchOptions.Parse(args);

            using (var mutex = new Mutex(true, MutexName, out bool created))
            {
                if (!created)
                {
                    // Agente já aberto (ex.: na bandeja): traz a janela dele para frente em vez de sair calado.
                    // Inícios ocultos (Tarefa Agendada) só encerram, sem incomodar.
                    if (!options.Hidden) SignalRunningInstance();
                    return;
                }

                using (var showSignal = new EventWaitHandle(false, EventResetMode.AutoReset, ShowEventName))
                {
                    MainForm form = null;
                    Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
                    Application.ThreadException += (s, e) =>
                    {
                        AgentLog.Write("ERRO", "Exceção na interface: " + e.Exception);
                        form?.ReportUnhandled(e.Exception);
                    };
                    AppDomain.CurrentDomain.UnhandledException += (s, e) =>
                        AgentLog.Write("FATAL", "Exceção não tratada: " + e.ExceptionObject);
                    TaskScheduler.UnobservedTaskException += (s, e) =>
                    {
                        AgentLog.Write("ERRO", "Tarefa com exceção não observada: " + e.Exception?.GetBaseException().Message);
                        e.SetObserved();
                    };

                    // Migra chaves Run legadas e corrige tarefas antigas/apontando para outro caminho
                    Task.Run(AutoStartManager.EnsureHealthy);

                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    form = new MainForm(options, showSignal);
                    Application.Run(form);
                }

                GC.KeepAlive(mutex);
            }
        }

        private static void SignalRunningInstance()
        {
            try
            {
                if (EventWaitHandle.TryOpenExisting(ShowEventName, out EventWaitHandle signal))
                    using (signal) signal.Set();
            }
            catch
            {
                // Instância antiga sem o sinal: nada a fazer
            }
        }
    }

    internal sealed class MainForm : Form
    {
        private const int PollVisibleMs = 2500;
        private const int PollHiddenMs = 10000;
        private const int UpdateCheckIntervalMs = 6 * 60 * 60 * 1000; // a cada 6 horas
        private const int PairingRequestIntervalMs = 4000;
        private const int ServiceStartTimeoutSeconds = 20;
        private const int ServiceStopTimeoutSeconds = 15;
        private const int AfterUpdateGraceSeconds = 20;
        private static readonly TimeSpan AutoStartRecheck = TimeSpan.FromSeconds(30);
        private static readonly System.Net.Http.HttpClient PairingHttp = LocalAdminKeyHandler.CreateClient(TimeSpan.FromSeconds(5));

        // Layout em pixels lógicos (96 DPI)
        private const int WindowWidth = 480;
        private const int WindowHeight = 648;
        private const int Gutter = 20;
        private const int ContentWidth = WindowWidth - Gutter * 2;

        private readonly ServerController server = new ServerController();
        private readonly NativeSystemControl nativeSys = new NativeSystemControl();
        private readonly SessionAgentPipeServer sessionAgent;
        private readonly LaunchOptions options;
        private readonly EventWaitHandle showSignal;
        private readonly int uiThreadId = Environment.CurrentManagedThreadId;
        private readonly ConcurrentQueue<(string Message, LogLevel Level)> pendingLogs = new ConcurrentQueue<(string, LogLevel)>();
        private readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer();
        private readonly System.Windows.Forms.Timer updateCheckTimer = new System.Windows.Forms.Timer();
        private readonly System.Windows.Forms.Timer pairingRequestTimer = new System.Windows.Forms.Timer();
        private readonly ToolTip tips = new ToolTip();
        private RegisteredWaitHandle showSignalWait;

        private TitleBar titleBar;
        private StatusCard card;
        private FlatButton btnStart, btnStop, btnPair, btnFirewall, btnAutoStart, btnSettings;
        private ToggleSwitch swTray;
        private LogFeed log;
        private NotifyIcon tray;
        private ToolStripMenuItem trayStatus, trayStart, trayStop, trayPair, trayUpdate;

        private ServerStatus lastStatus;
        private ServiceAction serviceAction = ServiceAction.None;
        private string utilityOperation; // null quando livre: "firewall" | "autostart" | "update"
        private int probing;
        private bool? wasOnline;
        private bool autoStart, autoStartChecking, trayHintShown, hiddenStartDone, startupCheckDone, exiting;
        private bool pairingDialogOpen, checkingPairingRequest;
        private DateTime autoStartCheckedAt = DateTime.MinValue;
        private string lastReceivedFolder = "";
        private string promptedUpdateVersion;
        private Action balloonAction;

        public MainForm(LaunchOptions options, EventWaitHandle showSignal)
        {
            this.options = options;
            this.showSignal = showSignal;

            // Agente de Sessão Interativa (Named Pipe Session 0 <-> Session N). Callbacks chegam em outras threads.
            sessionAgent = new SessionAgentPipeServer(nativeSys, msg => Log(msg, LogLevel.Info));
            sessionAgent.FileReceived += (fileName, destDir) => RunOnUi(() =>
            {
                lastReceivedFolder = destDir ?? "";
                Log($"Arquivo recebido: '{fileName}' em {destDir}", LogLevel.Ok);
                Notify("Arquivo recebido — " + BrandAssets.ProductName,
                    $"O {BrandAssets.ProductName} recebeu '{fileName}' em {destDir}", OpenReceivedFolder, 6000);
            });

            BuildWindow();
            BuildTray();
            sessionAgent.Start();

            poll.Interval = PollVisibleMs;
            poll.Tick += delegate { RefreshStatus(); };
            poll.Start();

            Log($"{BrandAssets.ProductName} v{server.Config.AppVersion} pronto. Agente de sessão ativo.", LogLevel.Ok);
            ReportAfterUpdate();
            ApplyState();
            RefreshStatus();
            RefreshAutoStartAsync();

            CheckForDesktopUpdatesAsync(true);
            updateCheckTimer.Interval = UpdateCheckIntervalMs;
            updateCheckTimer.Tick += delegate { CheckForDesktopUpdatesAsync(true); };
            updateCheckTimer.Start();

            // Pedidos de acesso de outra conta precisam de aprovação aqui, mesmo com a janela de pareamento fechada
            pairingRequestTimer.Interval = PairingRequestIntervalMs;
            pairingRequestTimer.Tick += async delegate { await CheckPendingPairingRequestAsync(); };
            pairingRequestTimer.Start();

            // Segunda abertura do executável (atalho, menu Iniciar, reabertura após atualizar) mostra esta janela
            showSignalWait = ThreadPool.RegisterWaitForSingleObject(showSignal, (state, timedOut) => RunOnUi(ShowPanel), null, Timeout.Infinite, false);

            Shown += delegate
            {
                // Aberto visível após atualizar: confere se o serviço voltou (só uma vez por execução)
                if (options.AfterUpdate != AfterUpdateResult.None) RunStartupServiceCheck(AfterUpdateGraceSeconds);
                if (options.OpenSettings) OpenSettings();
            };
        }

        /// <summary>Exceção que escapou de um evento da interface: registra e segue funcionando.</summary>
        public void ReportUnhandled(Exception ex)
        {
            Log("Erro inesperado: " + (ex?.GetBaseException().Message ?? "desconhecido") + ". Detalhes em " + AgentLog.Directory, LogLevel.Error);
            utilityOperation = null;
            serviceAction = ServiceAction.None;
            RunOnUi(ApplyState);
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.Style |= 0x20000; // WS_MINIMIZEBOX: permite minimizar pela barra de tarefas
                return cp;
            }
        }

        protected override void SetVisibleCore(bool value)
        {
            if (options.Hidden && !hiddenStartDone)
            {
                // Início oculto (logon, ou reabertura após atualizar com a janela fechada): só a bandeja
                hiddenStartDone = true;
                if (!IsHandleCreated) CreateHandle();
                int grace = options.AfterUpdate != AfterUpdateResult.None ? AfterUpdateGraceSeconds : 0;
                BeginInvoke((Action)(() => RunStartupServiceCheck(grace)));
                value = false;
            }
            base.SetVisibleCore(value);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            Native.StyleFramelessWindow(this, 12);
            FlushPendingLogs();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;

            GraphicsState saved = g.Save();
            g.ScaleTransform(Theme.Scale, Theme.Scale);
            DrawSectionLabel(g, "SERVIÇO", 210);
            DrawSectionLabel(g, "UTILITÁRIOS", 344);
            g.Restore(saved);

            if (!Native.IsWin11)
            {
                using (GraphicsPath borderPath = Theme.RoundRect(new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f), Theme.Px(12)))
                using (var borderPen = new Pen(Theme.Border))
                    g.DrawPath(borderPen, borderPath);
            }
        }

        private static void DrawSectionLabel(Graphics g, string text, float y)
        {
            Theme.Draw(g, text, Theme.TinyBold, Theme.Faint, new RectangleF(Gutter + 2, y, ContentWidth, 16f), StringAlignment.Near);
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!exiting && e.CloseReason == CloseReason.UserClosing)
            {
                if (swTray.Checked)
                {
                    e.Cancel = true;
                    HideToTray();
                    return;
                }

                DialogResult answer = MessageBox.Show(this,
                    "Encerrar o agente do " + BrandAssets.ProductName + "?\n\n" +
                    "O serviço do PC continua rodando, mas o controle de mouse/teclado, o envio de arquivos e os avisos " +
                    "desta janela param até você abrir o programa de novo.\n\n" +
                    "Para manter tudo ativo ao fechar, ligue \"Minimizar para a bandeja\".",
                    "Fechar — " + BrandAssets.ProductName, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
                if (answer != DialogResult.Yes)
                {
                    e.Cancel = true;
                    return;
                }
                exiting = true;
            }

            base.OnFormClosing(e);
            if (!e.Cancel && tray != null) tray.Visible = false;
        }

        protected override void OnVisibleChanged(EventArgs e)
        {
            base.OnVisibleChanged(e);
            UpdateActivity();
            if (Visible)
            {
                RefreshStatus();
                if (DateTime.UtcNow - autoStartCheckedAt > AutoStartRecheck) RefreshAutoStartAsync();
            }
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            // Minimizar pela barra de tarefas (ou Win+M) também respeita "Minimizar para a bandeja"
            if (WindowState == FormWindowState.Minimized && Visible && swTray != null && swTray.Checked && !exiting)
                HideToTray();
            UpdateActivity();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                showSignalWait?.Unregister(null);
                poll.Dispose();
                updateCheckTimer.Dispose();
                pairingRequestTimer.Dispose();
                tips.Dispose();
                sessionAgent.Dispose();
                nativeSys.Dispose();
                Microsoft.Win32.SystemEvents.UserPreferenceChanged -= OnUserPreferenceChanged;
                if (tray != null)
                {
                    tray.Visible = false;
                    tray.ContextMenuStrip?.Dispose();
                    tray.Icon?.Dispose();
                    tray.Dispose();
                }
            }
            base.Dispose(disposing);
        }

        // ------------------------------------------------------------------ Construção da janela

        private void BuildWindow()
        {
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Theme.Bg;
            ForeColor = Theme.Text;
            DoubleBuffered = true;
            KeyPreview = true;
            Text = BrandAssets.ProductName;
            ClientSize = new Size(Theme.Px(WindowWidth), Theme.Px(WindowHeight));
            Icon = BrandAssets.AppIcon();

            titleBar = new TitleBar { Subtitle = "Host do PC · v" + server.Config.AppVersion, Bounds = Theme.Area(0, 0, WindowWidth, 44) };
            titleBar.MinimizeClicked += delegate { MinimizeWindow(); };
            titleBar.CloseClicked += delegate { Close(); };

            // 1. Status do servidor e da rede
            card = new StatusCard { Bounds = Theme.Area(Gutter, 60, ContentWidth, 136) };

            // 2. Ações principais: controle do serviço (lado a lado) e vínculo do celular
            int half = (ContentWidth - 12) / 2;
            btnStart = new FlatButton("Iniciar Serviço", ButtonKind.Primary, IconGlyph.Play) { Bounds = Theme.Area(Gutter, 230, half, 42), TabIndex = 0 };
            btnStop = new FlatButton("Parar Serviço", ButtonKind.DangerOutline, IconGlyph.Stop) { Bounds = Theme.Area(Gutter + half + 12, 230, half, 42), TabIndex = 1 };
            btnPair = new FlatButton("Vincular Celular (Código 6 dígitos)", ButtonKind.Brand, IconGlyph.Phone) { Bounds = Theme.Area(Gutter, 282, ContentWidth, 44), TabIndex = 2 };

            // 3. Utilitários e preferência de bandeja
            int third = (ContentWidth - 20) / 3;
            btnFirewall = new FlatButton("Firewall", ButtonKind.Utility, IconGlyph.Shield) { Bounds = Theme.Area(Gutter, 364, third, 36), Font = Theme.SmallBold, TabIndex = 3 };
            btnAutoStart = new FlatButton("Auto-Start", ButtonKind.Utility) { Bounds = Theme.Area(Gutter + third + 10, 364, third, 36), Font = Theme.SmallBold, DotColor = Theme.Idle, TabIndex = 4 };
            btnSettings = new FlatButton("Configurações", ButtonKind.Utility, IconGlyph.Sliders) { Bounds = Theme.Area(Gutter + (third + 10) * 2, 364, third, 36), Font = Theme.SmallBold, TabIndex = 5 };
            swTray = new ToggleSwitch { Text = "Minimizar para a bandeja (manter agente ativo)", Bounds = Theme.Area(Gutter, 412, ContentWidth, 26), TabIndex = 6 };
            swTray.Checked = TrayPreferences.LoadMinimizeToTray();

            // 4. Terminal
            log = new LogFeed { Bounds = Theme.Area(Gutter, 452, ContentWidth, WindowHeight - 452 - Gutter), TabStop = false };

            btnStart.Click += async (s, e) => await StartAsync((ModifierKeys & Keys.Shift) == 0);
            btnStop.Click += async (s, e) => await StopAsync();
            btnPair.Click += delegate { OpenPairingDialog(); };
            btnFirewall.Click += async (s, e) => await FirewallAsync();
            btnAutoStart.Click += async (s, e) => await ToggleAutoStartAsync();
            btnSettings.Click += delegate { OpenSettings(); };
            swTray.CheckedChanged += delegate
            {
                TrayPreferences.SaveMinimizeToTray(swTray.Checked);
                Log(swTray.Checked
                    ? "Minimizar ou fechar a janela mantém o agente na bandeja."
                    : "Fechar a janela agora encerra o agente (com confirmação).", LogLevel.Info);
            };

            tips.SetToolTip(btnStart, "Inicia o serviço do PC (segure Shift para abrir em modo console)");
            tips.SetToolTip(btnStop, "Para o serviço do PC; o celular perde o acesso até iniciar de novo");
            tips.SetToolTip(btnPair, "Gera o código de 6 dígitos para vincular o app Android a este PC");
            tips.SetToolTip(btnFirewall, "Libera as portas atuais somente em rede Privada");
            tips.SetToolTip(btnSettings, "Pasta de jogos, firewall e diagnóstico do Windows Service");
            tips.SetToolTip(swTray, "Ligado: minimizar ou fechar mantém o agente na bandeja. Desligado: fechar encerra o agente.");
            UpdateAutoStartButton();

            Controls.AddRange(new Control[] { titleBar, card, btnStart, btnStop, btnPair, btnFirewall, btnAutoStart, btnSettings, swTray, log });
        }

        private void BuildTray()
        {
            var menu = new ContextMenuStrip();
            trayStatus = new ToolStripMenuItem("Serviço offline") { Enabled = false };
            trayStart = new ToolStripMenuItem("Iniciar serviço", null, async (s, e) => await StartAsync(true));
            trayStop = new ToolStripMenuItem("Parar serviço", null, async (s, e) => await StopAsync());
            trayPair = new ToolStripMenuItem("Vincular Celular (Código 6 dígitos)", null, delegate { ShowPanel(); OpenPairingDialog(); });
            trayUpdate = new ToolStripMenuItem("Verificar atualizações", null, delegate { ShowPanel(); CheckForDesktopUpdatesAsync(false); });

            menu.Items.Add(trayStatus);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(trayStart);
            menu.Items.Add(trayStop);
            menu.Items.Add(trayPair);
            menu.Items.Add(trayUpdate);
            menu.Items.Add("Configurações", null, delegate { ShowPanel(); OpenSettings(); });
            menu.Items.Add("Diagnóstico do Serviço", null, delegate { ShowPanel(); OpenSettings(2); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Mostrar painel", null, delegate { ShowPanel(); });
            menu.Items.Add("Sair", null, delegate { ExitApplication(); });

            tray = new NotifyIcon { Icon = BrandAssets.TrayIcon(), Text = BrandAssets.ProductName, Visible = true, ContextMenuStrip = menu };
            tray.DoubleClick += delegate { ShowPanel(); };
            // Cada aviso leva a própria ação (antes, qualquer clique abria a última pasta recebida)
            tray.BalloonTipClicked += delegate
            {
                Action action = balloonAction;
                balloonAction = null;
                action?.Invoke();
            };

            // Troca o ícone da bandeja quando o usuário alterna entre barra de tarefas clara e escura
            Microsoft.Win32.SystemEvents.UserPreferenceChanged += OnUserPreferenceChanged;
        }

        // ------------------------------------------------------------------ Estado do serviço

        private Task<ServerStatus> ProbeAsync() => Task.Run(() => server.Probe());

        /// <summary>Consulta o serviço fora da thread da interface; ignora se já houver uma consulta em andamento.</summary>
        private async void RefreshStatus()
        {
            if (Interlocked.Exchange(ref probing, 1) == 1) return;
            try
            {
                ServerStatus status = await ProbeAsync();
                if (!IsDisposed) ApplyStatus(status);
            }
            catch (Exception ex)
            {
                AgentLog.Write("AVISO", "Falha ao consultar o serviço: " + ex.Message);
            }
            finally
            {
                Interlocked.Exchange(ref probing, 0);
            }
        }

        private void ApplyStatus(ServerStatus status)
        {
            lastStatus = status;
            if (wasOnline != status.Online)
            {
                bool first = wasOnline == null;
                wasOnline = status.Online;
                if (status.Online) Log($"Host online em http://{status.Address}:{server.BackendPort}", LogLevel.Ok);
                else if (!first) Log("Host offline.", LogLevel.Info);
            }
            ApplyState();
        }

        private HostRunState CurrentState()
        {
            ServerStatus s = lastStatus;
            return HostRunStateResolver.Resolve(s?.Backend ?? false, s?.Scm ?? ScmState.NotInstalled, serviceAction);
        }

        /// <summary>Única fonte da verdade para textos, botões e bandeja: sempre derivados do estado atual.</summary>
        private void ApplyState()
        {
            if (IsDisposed || btnStart == null) return;

            ServerStatus s = lastStatus;
            HostRunState state = CurrentState();
            bool utilityBusy = utilityOperation != null;
            HostControls controls = HostRunStateResolver.Controls(state, serviceAction, utilityBusy);

            card.SetState(state, s?.Address ?? server.Config.ServerIp, s?.HasLan ?? false, s?.Backend ?? false,
                server.BackendPort, s?.Discovery ?? false, server.DiscoveryPort);

            btnStart.Text = serviceAction == ServiceAction.Starting ? "Iniciando…" : "Iniciar Serviço";
            btnStop.Text = serviceAction == ServiceAction.Stopping ? "Parando…" : "Parar Serviço";
            btnStart.Enabled = controls.CanStart;
            btnStop.Enabled = controls.CanStop;
            btnPair.Enabled = controls.CanPair && !pairingDialogOpen;

            bool utilitiesEnabled = !utilityBusy && serviceAction == ServiceAction.None;
            btnFirewall.Enabled = btnAutoStart.Enabled = btnSettings.Enabled = utilitiesEnabled;
            btnFirewall.Text = utilityOperation == "firewall" ? "Aplicando…" : "Firewall";

            string summary = state switch
            {
                HostRunState.Online => "Online · " + (s?.Address ?? ""),
                HostRunState.Starting => "Iniciando serviço…",
                HostRunState.Stopping => "Parando serviço…",
                _ => "Serviço offline"
            };
            trayStatus.Text = summary;
            trayStart.Enabled = controls.CanStart;
            trayStop.Enabled = controls.CanStop;
            trayPair.Enabled = controls.CanPair;
            trayUpdate.Enabled = utilityOperation != "update";
            string trayText = BrandAssets.ProductName + " · " + summary;
            tray.Text = trayText.Length > 63 ? trayText.Substring(0, 63) : trayText;
        }

        /// <summary>Aguarda a API ficar no estado pedido, atualizando a janela a cada consulta.</summary>
        private async Task<bool> WaitForApiAsync(bool up, int seconds)
        {
            DateTime deadline = DateTime.UtcNow.AddSeconds(seconds);
            while (true)
            {
                ServerStatus status = await ProbeAsync();
                if (IsDisposed) return false;
                ApplyStatus(status);
                if (status.Online == up) return true;
                if (DateTime.UtcNow >= deadline) return false;
                await Task.Delay(500);
            }
        }

        private void RunStartupServiceCheck(int graceSeconds)
        {
            if (startupCheckDone) return;
            startupCheckDone = true;
            _ = EnsureServiceRunningAsync(graceSeconds);
        }

        private async Task EnsureServiceRunningAsync(int graceSeconds)
        {
            try
            {
                // O instalador ou o Windows podem estar subindo o serviço: dá um tempo antes de agir
                if (graceSeconds > 0 && await WaitForApiAsync(true, graceSeconds)) return;
                ServerStatus status = await ProbeAsync();
                if (IsDisposed) return;
                ApplyStatus(status);
                if (CurrentState() == HostRunState.Offline) await StartAsync(true);
            }
            catch (Exception ex)
            {
                Log("Não foi possível verificar o serviço ao iniciar: " + ex.Message, LogLevel.Warn);
            }
        }

        private async Task StartAsync(bool hidden)
        {
            if (serviceAction != ServiceAction.None || utilityOperation != null) return;
            serviceAction = ServiceAction.Starting;
            ApplyState();
            Log(hidden ? "Iniciando o serviço..." : "Iniciando host em modo console...", LogLevel.Info);

            try
            {
                bool launched = await Task.Run(() => server.Start(hidden));
                bool up = launched && await WaitForApiAsync(true, ServiceStartTimeoutSeconds);

                if (!launched) Log("Não foi possível localizar/iniciar o serviço do PC.", LogLevel.Error);
                else if (!up) Log($"Tempo esgotado aguardando a porta {server.BackendPort}. Veja Configurações › Diagnóstico.", LogLevel.Warn);
                else Notify(BrandAssets.ProductName, $"Serviço online em http://{lastStatus?.Address}:{server.BackendPort}", ShowPanel, 2500);
            }
            catch (Exception ex)
            {
                Log("Falha ao iniciar o serviço: " + ex.Message, LogLevel.Error);
            }
            finally
            {
                serviceAction = ServiceAction.None;
                ApplyState();
                RefreshStatus();
            }
        }

        private async Task StopAsync()
        {
            if (serviceAction != ServiceAction.None || utilityOperation != null) return;
            serviceAction = ServiceAction.Stopping;
            ApplyState();
            Log("Parando o serviço...", LogLevel.Info);

            try
            {
                await Task.Run(() => server.Stop());
                bool down = await WaitForApiAsync(false, ServiceStopTimeoutSeconds);
                if (!down) Log("A porta do serviço continua em uso por outro processo.", LogLevel.Warn);
            }
            catch (Exception ex)
            {
                Log("Falha ao parar o serviço: " + ex.Message, LogLevel.Error);
            }
            finally
            {
                serviceAction = ServiceAction.None;
                ApplyState();
                RefreshStatus();
            }
        }

        // ------------------------------------------------------------------ Utilitários

        private async Task RunUtilityAsync(string name, Func<Task> work)
        {
            if (utilityOperation != null || serviceAction != ServiceAction.None) return;
            utilityOperation = name;
            ApplyState();
            try
            {
                await work();
            }
            catch (Exception ex)
            {
                Log("Falha: " + ex.Message, LogLevel.Error);
            }
            finally
            {
                utilityOperation = null;
                ApplyState();
            }
        }

        private Task FirewallAsync() => RunUtilityAsync("firewall", async () =>
        {
            int tcp = server.BackendPort;
            Log($"Aplicando regras de Firewall Privado (TCP {tcp} / UDP {server.DiscoveryPort})...", LogLevel.Info);
            bool ok = await Task.Run(() => server.ApplyFirewall(tcp));
            Log(ok ? "Regras de firewall aplicadas com sucesso." : "Firewall não aplicado (falha ou cancelado no UAC).", ok ? LogLevel.Ok : LogLevel.Warn);
        });

        private Task ToggleAutoStartAsync() => RunUtilityAsync("autostart", async () =>
        {
            // Lê o estado real antes de inverter: o valor em memória pode estar desatualizado
            bool current = await Task.Run(() => server.IsAutoStartEnabled());
            bool enable = !current;
            bool ok = await Task.Run(() => server.SetAutoStart(enable));
            autoStart = await Task.Run(() => server.IsAutoStartEnabled());
            autoStartCheckedAt = DateTime.UtcNow;
            UpdateAutoStartButton();

            if (!ok || autoStart != enable) Log("Não foi possível alterar o Auto-Start.", LogLevel.Error);
            else Log(enable ? "Auto-Start ativado: o agente abre na bandeja ao entrar no Windows." : "Auto-Start desativado.", LogLevel.Ok);
        });

        private async void RefreshAutoStartAsync()
        {
            if (autoStartChecking) return;
            autoStartChecking = true;
            try
            {
                autoStartCheckedAt = DateTime.UtcNow;
                bool enabled = await Task.Run(() => server.IsAutoStartEnabled());
                if (IsDisposed) return;
                autoStart = enabled;
                UpdateAutoStartButton();
            }
            catch (Exception ex)
            {
                AgentLog.Write("AVISO", "Falha ao ler o Auto-Start: " + ex.Message);
            }
            finally
            {
                autoStartChecking = false;
            }
        }

        private void UpdateAutoStartButton()
        {
            btnAutoStart.Selected = autoStart;
            btnAutoStart.DotColor = autoStart ? Theme.Brand : Theme.Idle;
            btnAutoStart.AccessibleDescription = autoStart ? "Ligado" : "Desligado";
            tips.SetToolTip(btnAutoStart, autoStart
                ? "Auto-Start ligado: o agente abre na bandeja ao entrar no Windows. Clique para desligar."
                : "Auto-Start desligado. Clique para abrir o agente na bandeja ao entrar no Windows.");
            btnAutoStart.Invalidate();
        }

        // ------------------------------------------------------------------ Pareamento, configurações

        private void OpenPairingDialog()
        {
            if (pairingDialogOpen) return;
            if (CurrentState() != HostRunState.Online)
            {
                Log("Inicie o serviço para gerar o código de pareamento.", LogLevel.Warn);
                return;
            }

            pairingDialogOpen = true;
            ApplyState();
            try
            {
                using (var dialog = new PairingDialog(server))
                {
                    dialog.ShowDialog(this);
                    if (dialog.PairedChanged)
                        Log("Status de pareamento do PC atualizado.", LogLevel.Ok);
                }
            }
            finally
            {
                pairingDialogOpen = false;
                ApplyState();
            }
        }

        private async Task CheckPendingPairingRequestAsync()
        {
            if (pairingDialogOpen || checkingPairingRequest || CurrentState() != HostRunState.Online) return;
            checkingPairingRequest = true;
            try
            {
                var json = await PairingHttp.GetStringAsync("http://127.0.0.1:" + server.BackendPort + "/host/pairing/status");
                using var doc = System.Text.Json.JsonDocument.Parse(json);
                if (!PairingDialog.TryGetPendingApproval(doc.RootElement, out _, out var account)) return;
                if (pairingDialogOpen || IsDisposed) return;

                Log($"Pedido de acesso de {account}. Aprove ou recuse na janela de pareamento.", LogLevel.Warn);
                ShowPanel();
                OpenPairingDialog();
            }
            catch
            {
                // Serviço indisponível: tenta de novo no próximo ciclo
            }
            finally
            {
                checkingPairingRequest = false;
            }
        }

        private void OpenSettings(int initialPage = 0)
        {
            using (var dialog = new SettingsDialog(server, autoStart, initialPage))
            {
                DialogResult result = dialog.ShowDialog(this);
                if (result == DialogResult.OK)
                {
                    Log("Configurações salvas.", LogLevel.Ok);
                    if (!string.IsNullOrEmpty(dialog.Warning)) Log("Aviso: " + dialog.Warning, LogLevel.Warn);
                }
            }
            // A página de diagnóstico pode reiniciar/instalar o serviço mesmo sem salvar
            RefreshAutoStartAsync();
            RefreshStatus();
        }

        // ------------------------------------------------------------------ Atualização do executável

        private async void CheckForDesktopUpdatesAsync(bool silent)
        {
            if (utilityOperation == "update") return;
            try
            {
                if (silent) await Task.Delay(4000);
                if (IsDisposed || exiting) return;

                if (!silent) Log("Verificando atualizações...", LogLevel.Info);
                DesktopUpdateInfo info = await server.Updates.CheckDesktopUpdateAsync(server.Config.AppVersion, !silent);
                if (IsDisposed || exiting) return;

                if (info == null)
                {
                    if (!silent)
                    {
                        string errMsg = !string.IsNullOrWhiteSpace(server.Updates.LastGithubError)
                            ? server.Updates.LastGithubError
                            : "Nenhuma atualização válida encontrada no servidor de atualizações.";
                        Log(errMsg, LogLevel.Warn);
                        MessageBox.Show(this, errMsg, "Atualizações — " + BrandAssets.ProductName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    }
                    return;
                }

                if (!info.UpdateAvailable)
                {
                    trayUpdate.Text = "Verificar atualizações";
                    if (!silent)
                    {
                        Log($"Você já está na última versão (v{server.Config.AppVersion}).", LogLevel.Ok);
                        MessageBox.Show(this, $"O {BrandAssets.ProductName} já está atualizado (v{server.Config.AppVersion}).",
                            "Atualizações — " + BrandAssets.ProductName, MessageBoxButtons.OK, MessageBoxIcon.Information);
                    }
                    return;
                }

                trayUpdate.Text = $"Atualizar para v{info.LatestVersion}";
                if (silent)
                {
                    // Verificação automática: pergunta no máximo uma vez por versão nesta sessão
                    if (string.Equals(promptedUpdateVersion, info.LatestVersion, StringComparison.Ordinal)) return;
                    Log($"Nova versão disponível: v{info.LatestVersion} (atual: v{info.CurrentVersion}).", LogLevel.Ok);
                    if (!Visible || WindowState == FormWindowState.Minimized)
                    {
                        // Na bandeja não abre caixa de diálogo do nada: avisa e pergunta só se o usuário clicar
                        promptedUpdateVersion = info.LatestVersion;
                        Notify(BrandAssets.ProductName + " v" + info.LatestVersion, "Nova versão disponível. Clique para atualizar.",
                            () => { ShowPanel(); _ = PromptAndInstallUpdateAsync(info); }, 6000);
                        return;
                    }
                }

                await PromptAndInstallUpdateAsync(info);
            }
            catch (Exception ex)
            {
                if (!silent)
                {
                    Log("Erro ao verificar atualização: " + ex.Message, LogLevel.Warn);
                    MessageBox.Show(this, "Não foi possível verificar atualizações.\n\nDetalhes: " + ex.Message,
                        "Atualizações — " + BrandAssets.ProductName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
                else
                {
                    AgentLog.Write("AVISO", "Verificação automática de atualização falhou: " + ex.Message);
                }
            }
        }

        private async Task PromptAndInstallUpdateAsync(DesktopUpdateInfo info)
        {
            if (utilityOperation == "update" || exiting) return;
            promptedUpdateVersion = info.LatestVersion;

            DialogResult answer = MessageBox.Show(this,
                $"Uma nova versão do {BrandAssets.ProductName} está disponível.\n\n" +
                $"Versão atual: v{info.CurrentVersion}\nNova versão: v{info.LatestVersion}\n\n" +
                "O instalador é baixado, conferido (SHA-256) e executado em silêncio. " +
                "O programa fecha durante a instalação e reabre sozinho ao terminar.\n\nAtualizar agora?",
                "Atualização disponível — " + BrandAssets.ProductName, MessageBoxButtons.YesNo, MessageBoxIcon.Information);
            if (answer != DialogResult.Yes)
            {
                Log($"Atualização para v{info.LatestVersion} adiada. Use o menu da bandeja quando quiser.", LogLevel.Info);
                return;
            }

            if (utilityOperation != null || serviceAction != ServiceAction.None)
            {
                Log("Aguarde a operação atual terminar e tente atualizar de novo.", LogLevel.Warn);
                return;
            }

            utilityOperation = "update";
            ApplyState();
            try
            {
                Log($"Baixando instalador v{info.LatestVersion} via HTTPS...", LogLevel.Info);
                int lastStep = -1;
                var progress = new Progress<int>(pct =>
                {
                    int step = pct / 25 * 25;
                    if (step > lastStep && step > 0) { lastStep = step; Log($"Download: {step}%", LogLevel.Info); }
                });
                // Fica travado contra escrita/exclusão até o instalador iniciar (verificação e execução do mesmo arquivo)
                using VerifiedInstaller installer = await server.Updates.DownloadAndVerifyDesktopInstallerAsync(info, progress);
                string installerPath = installer.Path;

                Directory.CreateDirectory(server.Paths.LogsDir);
                string setupLog = Path.Combine(server.Paths.LogsDir, DesktopUpdateLaunch.LogFileName(info.LatestVersion));
                bool showAfter = Visible && WindowState != FormWindowState.Minimized;
                string arguments = DesktopUpdateLaunch.BuildInstallerArguments(showAfter, Application.ExecutablePath, setupLog);

                Log($"Integridade SHA-256 verificada. Instalando v{info.LatestVersion}; a janela reabre sozinha ao terminar.", LogLevel.Ok);
                AgentLog.Write("INFO", $"Iniciando instalador: \"{installerPath}\" {arguments}");

                // O instalador para o serviço e este agente, troca os arquivos e reabre o novo executável
                // (ou o atual, se a instalação falhar). O serviço só é parado pelo instalador, nunca antes.
                using (Process.Start(new ProcessStartInfo
                {
                    FileName = installerPath,
                    Arguments = arguments,
                    UseShellExecute = true,
                    Verb = "runas"
                }))
                { }

                ExitApplication();
            }
            catch (Exception ex)
            {
                Log("Não foi possível concluir a atualização: " + ex.Message, LogLevel.Error);
                MessageBox.Show(this, "Não foi possível concluir a atualização automática.\n\nDetalhes: " + ex.Message,
                    "Atualizações — " + BrandAssets.ProductName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            finally
            {
                if (!exiting)
                {
                    utilityOperation = null;
                    ApplyState();
                }
            }
        }

        private void ReportAfterUpdate()
        {
            switch (options.AfterUpdate)
            {
                case AfterUpdateResult.Succeeded:
                    Log($"Atualização concluída: agora na v{server.Config.AppVersion}.", LogLevel.Ok);
                    Notify(BrandAssets.ProductName, $"Atualizado para a v{server.Config.AppVersion}.", ShowPanel, 4000);
                    AgentLog.Write("INFO", "Reaberto após atualização para v" + server.Config.AppVersion);
                    break;
                case AfterUpdateResult.Failed:
                    Log($"A atualização não terminou; a v{server.Config.AppVersion} foi mantida. Log do instalador em {server.Paths.LogsDir}.", LogLevel.Warn);
                    Notify(BrandAssets.ProductName, "A atualização não terminou. A versão atual continua funcionando.", ShowPanel, 6000);
                    AgentLog.Write("AVISO", "Reaberto após falha na atualização; versão mantida v" + server.Config.AppVersion);
                    break;
            }
        }

        // ------------------------------------------------------------------ Janela, bandeja e encerramento

        private void MinimizeWindow()
        {
            if (swTray.Checked) HideToTray();
            else WindowState = FormWindowState.Minimized;
        }

        private void HideToTray()
        {
            Hide();
            if (!trayHintShown)
            {
                trayHintShown = true;
                Notify(BrandAssets.ProductName, "Continua ativo na bandeja do sistema. Clique duas vezes no ícone para abrir.", ShowPanel, 2500);
            }
        }

        private void ShowPanel()
        {
            if (IsDisposed || exiting) return;
            // Restaura antes de mostrar: uma janela visível e minimizada voltaria direto para a bandeja (OnResize)
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            if (!Visible) Show();
            Activate();
            BringToFront();
        }

        private void ExitApplication()
        {
            exiting = true;
            if (tray != null) tray.Visible = false;
            Application.Exit();
        }

        private void UpdateActivity()
        {
            bool active = Visible && WindowState != FormWindowState.Minimized;
            poll.Interval = active ? PollVisibleMs : PollHiddenMs;
        }

        private void Notify(string title, string text, Action onClick = null, int timeoutMs = 3000)
        {
            if (tray == null || exiting) return;
            balloonAction = onClick;
            tray.ShowBalloonTip(timeoutMs, title, text, ToolTipIcon.Info);
        }

        private void OpenReceivedFolder()
        {
            if (string.IsNullOrWhiteSpace(lastReceivedFolder) || !Directory.Exists(lastReceivedFolder)) return;
            try
            {
                Process.Start(new ProcessStartInfo("explorer.exe", $"\"{lastReceivedFolder}\"") { UseShellExecute = true })?.Dispose();
            }
            catch (Exception ex)
            {
                Log("Não foi possível abrir a pasta: " + ex.Message, LogLevel.Warn);
            }
        }

        private void OnUserPreferenceChanged(object sender, Microsoft.Win32.UserPreferenceChangedEventArgs e)
        {
            if (e.Category != Microsoft.Win32.UserPreferenceCategory.General) return;
            RunOnUi(() =>
            {
                if (tray == null) return;
                Icon previous = tray.Icon;
                tray.Icon = BrandAssets.TrayIcon();
                if (previous != null && !ReferenceEquals(previous, Icon)) previous.Dispose();
            });
        }

        // ------------------------------------------------------------------ Threads

        /// <summary>Executa na thread da interface sem bloquear quem chamou; descarta se a janela já fechou.</summary>
        private void RunOnUi(Action action)
        {
            if (IsDisposed || Disposing) return;
            if (Environment.CurrentManagedThreadId == uiThreadId)
            {
                action();
                return;
            }
            if (!IsHandleCreated) return;
            try
            {
                BeginInvoke(action);
            }
            catch (InvalidOperationException)
            {
                // Janela fechando
            }
        }

        /// <summary>
        /// Registra no terminal e no arquivo. Pode ser chamado de qualquer thread: fora da thread da
        /// interface a mensagem entra numa fila e é desenhada depois, sem travar quem chamou.
        /// </summary>
        private void Log(string message, LogLevel level)
        {
            AgentLog.Write(level.ToString().ToUpperInvariant(), message);
            if (Environment.CurrentManagedThreadId == uiThreadId)
            {
                if (log != null && !log.IsDisposed) log.Add(message, level);
                else pendingLogs.Enqueue((message, level));
                return;
            }

            pendingLogs.Enqueue((message, level));
            if (IsHandleCreated && !IsDisposed)
            {
                try { BeginInvoke((Action)FlushPendingLogs); }
                catch (InvalidOperationException) { }
            }
        }

        private void FlushPendingLogs()
        {
            if (log == null || log.IsDisposed) return;
            while (pendingLogs.TryDequeue(out var entry))
                log.Add(entry.Message, entry.Level);
        }
    }
}
