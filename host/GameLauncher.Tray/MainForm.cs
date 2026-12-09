using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using GameLauncher.Core.Services;

namespace GameLauncher
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            Native.EnableDpiAwareness();

            // Modos sem interface usados pelo instalador (processo já elevado)
            if (HasFlag(args, "--register-autostart"))
            {
                Environment.Exit(AutoStartManager.Set(true) ? 0 : 1);
                return;
            }
            if (HasFlag(args, "--unregister-autostart"))
            {
                Environment.Exit(AutoStartManager.Set(false) ? 0 : 1);
                return;
            }
            if (HasFlag(args, "--migrate-autostart"))
            {
                AutoStartManager.EnsureHealthy();
                Environment.Exit(0);
                return;
            }

            bool created;
            using (new System.Threading.Mutex(true, "GameLauncher.Manager.SingleInstance", out created))
            {
                if (!created) return;

                // Migra chaves Run legadas e corrige tarefas antigas/apontando para outro caminho
                System.Threading.Tasks.Task.Run(AutoStartManager.EnsureHealthy);

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm(HasFlag(args, "--hidden"), HasFlag(args, "--setup")));
            }
        }

        private static bool HasFlag(string[] args, string flag)
        {
            return args != null && args.Any(a => a.Equals(flag, StringComparison.OrdinalIgnoreCase));
        }
    }

    internal sealed class MainForm : Form
    {
        private const int PollVisibleMs = 3000;
        private const int PollHiddenMs = 10000;
        private static readonly TimeSpan AutoStartRecheck = TimeSpan.FromSeconds(30);

        private readonly ServerController server = new ServerController();
        private readonly NativeSystemControl nativeSys = new NativeSystemControl();
        private readonly SessionAgentPipeServer sessionAgent;
        private readonly bool startHidden;
        private readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer();
        private readonly System.Windows.Forms.Timer updateCheckTimer = new System.Windows.Forms.Timer();
        private readonly System.Windows.Forms.Timer pairingRequestTimer = new System.Windows.Forms.Timer();
        private static readonly System.Net.Http.HttpClient PairingHttp = new System.Net.Http.HttpClient { Timeout = TimeSpan.FromSeconds(5) };
        private bool pairingDialogOpen;
        private bool checkingPairingRequest;

        private TitleBar titleBar;
        private StatusCard card;
        private FlatButton btnStart, btnBrowser, btnStop, btnPair, btnFirewall, btnAutoStart, btnSettings;
        private ToggleSwitch swTray;
        private LogFeed log;
        private NotifyIcon tray;
        private ToolStripMenuItem trayStatus;

        private bool busy, wasOnline, autoStart, trayHintShown, hiddenStartDone;
        private DateTime autoStartCheckedAt = DateTime.MinValue;
        private string lastReceivedFolder = "";

        public MainForm(bool startHidden, bool openSettings)
        {
            this.startHidden = startHidden;

            // Inicia o Agente de Sessão Interativa (Named Pipe Session 0 <-> Session N, padrão RemotePC Host)
            sessionAgent = new SessionAgentPipeServer(nativeSys, msg =>
            {
                if (IsHandleCreated && !IsDisposed)
                    BeginInvoke((Action)(() => Log(msg, LogLevel.Info)));
            });
            sessionAgent.FileReceived += (fileName, destDir) =>
            {
                if (IsDisposed) return;
                void Notify()
                {
                    lastReceivedFolder = destDir ?? "";
                    Log($"Arquivo recebido: '{fileName}' em {destDir}", LogLevel.Ok);
                    tray?.ShowBalloonTip(
                        6000,
                        "Arquivo recebido — " + BrandAssets.ProductName,
                        $"O {BrandAssets.ProductName} recebeu '{fileName}' em {destDir}",
                        ToolTipIcon.Info);
                }
                if (IsHandleCreated) BeginInvoke((Action)Notify);
            };
            sessionAgent.Start();

            BuildWindow();
            BuildTray();

            if (tray != null)
            {
                tray.BalloonTipClicked += delegate
                {
                    if (!string.IsNullOrWhiteSpace(lastReceivedFolder) && Directory.Exists(lastReceivedFolder))
                    {
                        try
                        {
                            Process.Start(new ProcessStartInfo("explorer.exe", $"\"{lastReceivedFolder}\"") { UseShellExecute = true });
                        }
                        catch { }
                    }
                };
            }

            poll.Interval = PollVisibleMs;
            poll.Tick += delegate { RefreshStatus(); };
            poll.Start();

            Log($"{BrandAssets.ProductName} v{server.Config.AppVersion} pronto. Agente de sessão ativo.", LogLevel.Ok);
            RefreshStatus();
            CheckForDesktopUpdatesAsync(true);

            updateCheckTimer.Interval = 6 * 60 * 60 * 1000; // Verifica atualizações a cada 6 horas
            updateCheckTimer.Tick += delegate { CheckForDesktopUpdatesAsync(true); };
            updateCheckTimer.Start();

            // Pedidos de acesso de outra conta precisam de aprovação aqui, mesmo com a janela de pareamento fechada
            pairingRequestTimer.Interval = 4000;
            pairingRequestTimer.Tick += async delegate { await CheckPendingPairingRequestAsync(); };
            pairingRequestTimer.Start();

            if (!startHidden && openSettings)
                Shown += delegate { OpenSettings(); };
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.Style |= 0x20000;
                return cp;
            }
        }

        protected override void SetVisibleCore(bool value)
        {
            if (startHidden && !hiddenStartDone)
            {
                hiddenStartDone = true;
                if (!IsHandleCreated) CreateHandle();
                BeginInvoke((Action)(async () =>
                {
                    if (!server.Probe().Online)
                        await StartAsync(true);
                }));
                value = false;
            }
            base.SetVisibleCore(value);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            Native.StyleFramelessWindow(this, 12);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            Graphics g = e.Graphics;
            using (var sep = new Pen(Theme.BorderSubtle))
            {
                g.DrawLine(sep, 0, Theme.Px(40), Width, Theme.Px(40));
                g.DrawLine(sep, Theme.Px(22), Theme.Px(404), Theme.Px(458), Theme.Px(404));
            }

            if (!Native.IsWin11)
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                using (GraphicsPath borderPath = Theme.RoundRect(new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f), Theme.Px(12)))
                using (var borderPen = new Pen(Theme.Border))
                    g.DrawPath(borderPen, borderPath);
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (e.CloseReason == CloseReason.UserClosing && swTray.Checked)
            {
                e.Cancel = true;
                Hide();
                if (!trayHintShown)
                {
                    trayHintShown = true;
                    tray.ShowBalloonTip(2000, BrandAssets.ProductName, "Continua ativo na bandeja do sistema.", ToolTipIcon.Info);
                }
                return;
            }
            base.OnFormClosing(e);
        }

        protected override void OnVisibleChanged(EventArgs e)
        {
            base.OnVisibleChanged(e);
            UpdateActivity();
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            UpdateActivity();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                poll.Dispose();
                pairingRequestTimer.Dispose();
                sessionAgent.Dispose();
                nativeSys.Dispose();
                if (tray != null) tray.Dispose();
            }
            base.Dispose(disposing);
        }

        private void BuildWindow()
        {
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Theme.Bg;
            DoubleBuffered = true;
            Text = BrandAssets.ProductName;
            ClientSize = new Size(Theme.Px(480), Theme.Px(626));
            Icon = BrandAssets.AppIcon();

            titleBar = new TitleBar { Subtitle = "Serviço do PC", Bounds = Theme.Area(0, 0, 480, 40) };
            titleBar.MinimizeClicked += delegate { WindowState = FormWindowState.Minimized; };
            titleBar.CloseClicked += delegate { Close(); };

            card = new StatusCard { Bounds = Theme.Area(22, 54, 436, 136) };
            card.AddressClicked += delegate { OpenBrowser(); };

            btnStart = new FlatButton("Iniciar Serviço", ButtonKind.Primary, IconGlyph.Play) { Bounds = Theme.Area(22, 204, 436, 44) };
            btnBrowser = new FlatButton("Abrir no Navegador", ButtonKind.Secondary, IconGlyph.External) { Bounds = Theme.Area(22, 258, 214, 40) };
            btnStop = new FlatButton("Parar Serviço", ButtonKind.DangerOutline, IconGlyph.Stop) { Bounds = Theme.Area(244, 258, 214, 40) };

            btnPair = new FlatButton("Vincular Celular (Código 6 dígitos)", ButtonKind.Secondary) { Bounds = Theme.Area(22, 308, 436, 36), Font = Theme.SmallBold };

            btnFirewall = new FlatButton("Firewall", ButtonKind.Utility, IconGlyph.Shield) { Bounds = Theme.Area(22, 356, 140, 30), Font = Theme.SmallBold };
            btnAutoStart = new FlatButton("Auto-Start", ButtonKind.Utility) { Bounds = Theme.Area(170, 356, 140, 30), Font = Theme.SmallBold, DotColor = Theme.Faint };
            btnSettings = new FlatButton("Configurações", ButtonKind.Utility, IconGlyph.Sliders) { Bounds = Theme.Area(318, 356, 140, 30), Font = Theme.SmallBold };

            swTray = new ToggleSwitch { Text = "Minimizar para a bandeja (manter agente ativo)", Checked = true, Bounds = Theme.Area(22, 416, 436, 24) };
            log = new LogFeed { Bounds = Theme.Area(22, 452, 436, 154) };

            btnStart.Click += async (s, e) => await StartAsync((ModifierKeys & Keys.Shift) == 0);
            btnBrowser.Click += delegate { OpenBrowser(); };
            btnStop.Click += async (s, e) => await StopAsync();
            btnPair.Click += delegate { OpenPairingDialog(); };
            btnFirewall.Click += async (s, e) => await FirewallAsync();
            btnAutoStart.Click += async (s, e) => await ToggleAutoStartAsync();
            btnSettings.Click += delegate { OpenSettings(); };

            var tips = new ToolTip();
            tips.SetToolTip(btnStart, "Inicia o Windows Service nativo (segure Shift para abrir em console)");
            tips.SetToolTip(btnPair, "Gera o código de 6 dígitos para parear o app Android com este PC");
            tips.SetToolTip(btnFirewall, "Libera as portas atuais somente em rede Privada");
            tips.SetToolTip(btnAutoStart, "Ativa inicialização automática silenciosa com o Windows");
            tips.SetToolTip(btnSettings, "Configurar pasta de jogos, firewall e diagnóstico do Windows Service");

            Controls.AddRange(new Control[] { titleBar, card, btnStart, btnBrowser, btnStop, btnPair, btnFirewall, btnAutoStart, btnSettings, swTray, log });
        }

        private void BuildTray()
        {
            var menu = new ContextMenuStrip();
            trayStatus = new ToolStripMenuItem("Serviço offline") { Enabled = false };
            menu.Items.Add(trayStatus);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Iniciar serviço", null, async (s, e) => await StartAsync(true));
            menu.Items.Add("Parar serviço", null, async (s, e) => await StopAsync());
            menu.Items.Add("Abrir no navegador", null, delegate { OpenBrowser(); });
            menu.Items.Add("Vincular Celular (Código 6 dígitos)", null, delegate { ShowPanel(); OpenPairingDialog(); });
            menu.Items.Add("Verificar Atualizações", null, delegate { ShowPanel(); CheckForDesktopUpdatesAsync(false); });
            menu.Items.Add("Configurações", null, delegate { ShowPanel(); OpenSettings(); });
            menu.Items.Add("Diagnóstico do Serviço", null, delegate { ShowPanel(); OpenSettings(2); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Mostrar painel", null, delegate { ShowPanel(); });
            menu.Items.Add("Sair", null, delegate { ExitApplication(); });

            tray = new NotifyIcon { Icon = BrandAssets.TrayIcon(), Text = BrandAssets.ProductName, Visible = true, ContextMenuStrip = menu };
            tray.DoubleClick += delegate { ShowPanel(); };

            // Troca o ícone da bandeja quando o usuário alterna entre barra de tarefas clara e escura
            Microsoft.Win32.SystemEvents.UserPreferenceChanged += OnUserPreferenceChanged;
            FormClosed += delegate { Microsoft.Win32.SystemEvents.UserPreferenceChanged -= OnUserPreferenceChanged; };
        }

        private async void CheckForDesktopUpdatesAsync(bool silent)
        {
            try
            {
                if (silent) await Task.Delay(4000);
                if (IsDisposed) return;

                if (!silent) Log("Verificando atualizações...", LogLevel.Info);
                DesktopUpdateInfo info = await server.Updates.CheckDesktopUpdateAsync(server.Config.AppVersion, !silent);
                if (IsDisposed) return;

                if (info == null)
                {
                    if (!silent)
                    {
                        string errMsg = !string.IsNullOrWhiteSpace(server.Updates.LastGithubError)
                            ? server.Updates.LastGithubError
                            : "Nenhuma atualização válida encontrada no servidor de atualizações.";
                        Log(errMsg, LogLevel.Warn);
                        MessageBox.Show(this,
                            errMsg,
                            "Atualizações — " + BrandAssets.ProductName,
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Warning);
                    }
                    return;
                }

                if (!info.UpdateAvailable)
                {
                    if (!silent)
                    {
                        Log($"Você já está na última versão (v{server.Config.AppVersion}).", LogLevel.Ok);
                        MessageBox.Show(this,
                            $"O {BrandAssets.ProductName} já está atualizado (v{server.Config.AppVersion}).",
                            "Atualizações — " + BrandAssets.ProductName,
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Information);
                    }
                    return;
                }

                Log($"Nova versão disponível: v{info.LatestVersion} (atual: v{info.CurrentVersion}).", LogLevel.Ok);
                if (silent && tray != null)
                    tray.ShowBalloonTip(4000, BrandAssets.ProductName + " v" + info.LatestVersion, "Nova versão disponível.", ToolTipIcon.Info);

                DialogResult res = MessageBox.Show(this,
                    $"Uma nova versão do {BrandAssets.ProductName} está disponível!\n\nVersão atual: v{info.CurrentVersion}\nNova versão: v{info.LatestVersion}\n\nDeseja baixar, validar o SHA-256 e atualizar agora?",
                    "Atualização Disponível — " + BrandAssets.ProductName,
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Information);

                if (res != DialogResult.Yes) return;

                SetBusy(true);
                Log($"Baixando instalador v{info.LatestVersion} via HTTPS...", LogLevel.Info);
                string installerPath = await server.Updates.DownloadAndVerifyDesktopInstallerAsync(info);
                Log($"Integridade SHA-256 verificada! Iniciando instalador v{info.LatestVersion}...", LogLevel.Ok);

                await Task.Run(() => server.Stop());
                Process.Start(new ProcessStartInfo
                {
                    FileName = installerPath,
                    Arguments = "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS",
                    UseShellExecute = true,
                    Verb = "runas"
                });
                ExitApplication();
            }
            catch (Exception ex)
            {
                SetBusy(false);
                if (!silent)
                {
                    Log("Erro ao verificar/baixar atualização: " + ex.Message, LogLevel.Warn);
                    MessageBox.Show(this,
                        "Não foi possível concluir a atualização automática.\n\nDetalhes: " + ex.Message,
                        "Atualizações — " + BrandAssets.ProductName,
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Warning);
                }
            }
        }

        private void OpenPairingDialog()
        {
            if (pairingDialogOpen) return;
            pairingDialogOpen = true;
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
            }
        }

        private async Task CheckPendingPairingRequestAsync()
        {
            if (pairingDialogOpen || checkingPairingRequest) return;
            checkingPairingRequest = true;
            try
            {
                var json = await PairingHttp.GetStringAsync("http://127.0.0.1:" + server.BackendPort + "/host/pairing/status");
                using var doc = System.Text.Json.JsonDocument.Parse(json);
                if (!PairingDialog.TryGetPendingApproval(doc.RootElement, out _, out var account)) return;
                if (pairingDialogOpen) return;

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

        private void ShowPanel()
        {
            Show();
            WindowState = FormWindowState.Normal;
            Activate();
        }

        private void ExitApplication()
        {
            tray.Visible = false;
            Application.Exit();
        }

        private void UpdateActivity()
        {
            bool active = Visible && WindowState != FormWindowState.Minimized;
            poll.Interval = active ? PollVisibleMs : PollHiddenMs;
            if (card != null) card.SetWindowActive(active);
        }

        private void Log(string message, LogLevel level) => log.Add(message, level);

        private void OnUserPreferenceChanged(object sender, Microsoft.Win32.UserPreferenceChangedEventArgs e)
        {
            if (e.Category != Microsoft.Win32.UserPreferenceCategory.General || tray == null || IsDisposed) return;
            try
            {
                BeginInvoke((Action)delegate
                {
                    Icon previous = tray.Icon;
                    tray.Icon = BrandAssets.TrayIcon();
                    if (previous != null && !ReferenceEquals(previous, Icon)) previous.Dispose();
                });
            }
            catch (InvalidOperationException) { }
        }

        private void RefreshStatus()
        {
            ServerStatus status = server.Probe();
            card.SetState(status.Online, status.Backend, server.Address, server.BackendPort, server.DiscoveryPort);

            string summary = status.Online ? "Online · " + server.Address : "Serviço offline";
            string trayText = BrandAssets.ProductName + " · " + summary;
            trayStatus.Text = summary;
            tray.Text = trayText.Length > 63 ? trayText.Substring(0, 63) : trayText;

            if (status.Online != wasOnline)
            {
                wasOnline = status.Online;
                Log(status.Online ? "Host online em " + server.Url : "Host offline.", status.Online ? LogLevel.Ok : LogLevel.Info);
            }

            if (DateTime.UtcNow - autoStartCheckedAt > AutoStartRecheck)
                RefreshAutoStartAsync();
        }

        private async void RefreshAutoStartAsync()
        {
            autoStartCheckedAt = DateTime.UtcNow;
            bool enabled = await Task.Run(() => server.IsAutoStartEnabled());
            if (IsDisposed) return;

            autoStart = enabled;
            btnAutoStart.DotColor = enabled ? Theme.Accent : Theme.Faint;
            btnAutoStart.Selected = enabled;
            btnAutoStart.Invalidate();
        }

        private void SetBusy(bool value)
        {
            busy = value;
            btnStart.Enabled = btnStop.Enabled = btnPair.Enabled = btnFirewall.Enabled = btnAutoStart.Enabled = btnSettings.Enabled = !value;
        }

        private async Task<bool> WaitForStateAsync(bool online, int seconds)
        {
            for (int i = 0; i < seconds; i++)
            {
                if (server.Probe().Online == online) return true;
                await Task.Delay(500);
            }
            return server.Probe().Online == online;
        }

        private async Task StartAsync(bool hidden)
        {
            if (busy) return;
            SetBusy(true);
            Log(hidden ? "Iniciando o serviço..." : "Iniciando host em modo console...", LogLevel.Info);

            bool launched = await Task.Run(() => server.Start(hidden));
            bool up = launched && await WaitForStateAsync(true, 16);

            if (!launched) Log("Não foi possível localizar/iniciar o serviço do PC.", LogLevel.Error);
            else if (!up) Log("Tempo esgotado aguardando porta " + server.BackendPort, LogLevel.Warn);

            SetBusy(false);
            RefreshStatus();
            if (up) tray.ShowBalloonTip(2000, BrandAssets.ProductName, "Serviço online em " + server.Url, ToolTipIcon.Info);
        }

        private async Task StopAsync()
        {
            if (busy) return;
            SetBusy(true);
            Log("Parando o serviço...", LogLevel.Info);

            await Task.Run(() => server.Stop());
            bool down = await WaitForStateAsync(false, 12);
            if (!down) Log("Algumas portas permanecem em uso.", LogLevel.Warn);

            SetBusy(false);
            RefreshStatus();
        }

        private async Task FirewallAsync()
        {
            if (busy) return;
            SetBusy(true);
            int be = server.BackendPort;
            Log($"Aplicando regras de Firewall Privado (TCP {be} / UDP {server.DiscoveryPort})...", LogLevel.Info);

            bool ok = await Task.Run(() => server.ApplyFirewall(be));
            Log(ok ? "Regras de firewall aplicadas com sucesso." : "Falha ou cancelado pelo UAC.", ok ? LogLevel.Ok : LogLevel.Warn);
            SetBusy(false);
        }

        private async Task ToggleAutoStartAsync()
        {
            if (busy) return;
            SetBusy(true);
            bool enable = !autoStart;
            bool ok = await Task.Run(() => server.SetAutoStart(enable));
            Log(ok ? (enable ? "Auto-Start ativado." : "Auto-Start desativado.") : "Falha ao alterar Auto-Start.", ok ? LogLevel.Ok : LogLevel.Error);
            SetBusy(false);
            RefreshAutoStartAsync();
        }

        private void OpenBrowser()
        {
            try
            {
                Process.Start(new ProcessStartInfo(server.Url) { UseShellExecute = true });
                Log("Navegador -> " + server.Url, LogLevel.Info);
            }
            catch (Exception ex)
            {
                Log("Erro ao abrir URL: " + ex.Message, LogLevel.Error);
            }
        }

        private void OpenSettings(int initialPage = 0)
        {
            using (var dialog = new SettingsDialog(server, autoStart, initialPage))
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                Log("Configurações salvas.", LogLevel.Ok);
                if (!string.IsNullOrEmpty(dialog.Warning)) Log("Aviso: " + dialog.Warning, LogLevel.Warn);
                autoStartCheckedAt = DateTime.MinValue;
                RefreshStatus();
            }
        }
    }
}
