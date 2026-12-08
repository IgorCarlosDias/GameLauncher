using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace GameLauncher
{
    internal sealed class SettingsDialog : Form
    {
        private readonly ServerController server;
        private readonly Panel[] pages = new Panel[3];
        private readonly FlatButton[] tabs = new FlatButton[3];

        private InputBox gameFolder;
        private ToggleSwitch swFirewall, swAutoStart, swShortcut;
        private Label lblServiceStatus, lblRuntimeStatus, lblAgentStatus;
        private FlatButton btnInstallService, btnRestartService, btnRecheck;
        private FlatButton btnSave;
        private Label status;

        public string Warning { get; private set; }

        public SettingsDialog(ServerController server, bool autoStartEnabled, int initialPage = 0)
        {
            this.server = server;

            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterParent;
            ShowInTaskbar = false;
            KeyPreview = true;
            DoubleBuffered = true;
            BackColor = Theme.Bg;
            ForeColor = Theme.Text;
            Text = "Configurações";
            ClientSize = new Size(Theme.Px(500), Theme.Px(460));

            var titleBar = new TitleBar
            {
                Text = "Configurações",
                Subtitle = "Host Service (.NET 8)",
                ShowMinimize = false,
                Bounds = Theme.Area(0, 0, 500, 40)
            };
            titleBar.CloseClicked += delegate { DialogResult = DialogResult.Cancel; };
            Controls.Add(titleBar);

            BuildTabs();
            BuildGamesPage(pages[0]);
            BuildSystemPage(pages[1], autoStartEnabled);
            BuildServicePage(pages[2]);
            BuildFooter();
            ShowPage(initialPage);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            Native.StyleFramelessWindow(this, 12);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Escape) DialogResult = DialogResult.Cancel;
            base.OnKeyDown(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (var sep = new Pen(Theme.BorderSubtle))
            {
                e.Graphics.DrawLine(sep, 0, Theme.Px(40), Width, Theme.Px(40));
                e.Graphics.DrawLine(sep, Theme.Px(22), Theme.Px(394), Theme.Px(478), Theme.Px(394));
            }
            if (!Native.IsWin11)
            {
                e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                using (var borderPath = Theme.RoundRect(new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f), Theme.Px(12)))
                using (var borderPen = new Pen(Theme.Border))
                    e.Graphics.DrawPath(borderPen, borderPath);
            }
        }

        private void BuildTabs()
        {
            string[] titles = { "Jogos", "Sistema", "Serviço" };
            for (int i = 0; i < pages.Length; i++)
            {
                int index = i;
                tabs[i] = new FlatButton(titles[i], ButtonKind.Utility) { Bounds = Theme.Area(22 + i * 154, 52, 148, 30), Font = Theme.SmallBold };
                tabs[i].Click += delegate { ShowPage(index); };
                pages[i] = new Panel { Bounds = Theme.Area(22, 96, 456, 286), BackColor = Theme.Bg };
                Controls.Add(tabs[i]);
                Controls.Add(pages[i]);
            }
        }

        private void BuildGamesPage(Panel page)
        {
            page.Controls.Add(new Label { Text = "Pasta de jogos", ForeColor = Theme.Muted, Font = Theme.Small, Bounds = Theme.Area(0, 0, 344, 18) });
            gameFolder = new InputBox { Bounds = Theme.Area(0, 20, 344, 32), Text = server.Config.GameFolder };
            page.Controls.Add(gameFolder);

            var browse = new FlatButton("Procurar", ButtonKind.Secondary) { Bounds = Theme.Area(354, 20, 102, 32), Font = Theme.SmallBold };
            browse.Click += delegate
            {
                using var dlg = new FolderBrowserDialog { Description = "Selecione a pasta com atalhos ou executáveis dos seus jogos" };
                if (Directory.Exists(gameFolder.Text)) dlg.SelectedPath = gameFolder.Text;
                if (dlg.ShowDialog(this) == DialogResult.OK) gameFolder.Text = dlg.SelectedPath;
            };
            page.Controls.Add(browse);

            page.Controls.Add(new Label
            {
                Text = $"Configurações, banco SQLite e segredos DPAPI ficam centralizados em:\r\n{server.Paths.DataDir}\r\n\r\nPortas: API/WS {server.BackendPort} · Web {server.FrontendPort} · Discovery UDP {server.Config.DiscoveryUdpPort}",
                ForeColor = Theme.Muted,
                Font = Theme.Small,
                Bounds = Theme.Area(0, 74, 456, 84)
            });
        }

        private void BuildSystemPage(Panel page, bool autoStartEnabled)
        {
            swFirewall = new ToggleSwitch { Text = "Aplicar regras de firewall (apenas perfil de rede Privado)", Checked = true, Bounds = Theme.Area(0, 8, 456, 24) };
            swAutoStart = new ToggleSwitch { Text = "Iniciar automaticamente com o Windows (Serviço + Bandeja)", Checked = autoStartEnabled, Bounds = Theme.Area(0, 48, 456, 24) };
            swShortcut = new ToggleSwitch { Text = "Criar atalho do GameLauncher na Área de Trabalho", Checked = false, Bounds = Theme.Area(0, 88, 456, 24) };
            page.Controls.AddRange(new Control[] { swFirewall, swAutoStart, swShortcut });
        }

        private void BuildServicePage(Panel page)
        {
            page.Controls.Add(new Label { Text = "ARQUITETURA NATIVA (WINDOWS SERVICE + SESSION AGENT)", ForeColor = Theme.Faint, Font = Theme.TinyBold, Bounds = Theme.Area(0, 0, 456, 16) });

            var pnl = new Panel { Bounds = Theme.Area(0, 22, 456, 98), BackColor = Theme.Card };
            lblServiceStatus = new Label { Text = "Serviço: Verificando...", ForeColor = Theme.Text, Font = Theme.SmallBold, Bounds = Theme.Area(12, 10, 430, 22), TextAlign = ContentAlignment.MiddleLeft };
            lblAgentStatus = new Label { Text = "Agente Interativo (Named Pipe): Ativo", ForeColor = Theme.AccentText, Font = Theme.SmallBold, Bounds = Theme.Area(12, 36, 430, 22), TextAlign = ContentAlignment.MiddleLeft };
            lblRuntimeStatus = new Label { Text = $"Motor: .NET 8 Self-Contained (v{server.Config.AppVersion}) · Zero .env / Zero Node.js", ForeColor = Theme.TextSoft, Font = Theme.Small, Bounds = Theme.Area(12, 62, 430, 22), TextAlign = ContentAlignment.MiddleLeft };
            pnl.Controls.AddRange(new Control[] { lblServiceStatus, lblAgentStatus, lblRuntimeStatus });
            page.Controls.Add(pnl);

            btnInstallService = new FlatButton("Instalar / Reparar Serviço", ButtonKind.Secondary) { Bounds = Theme.Area(0, 134, 180, 34), Font = Theme.SmallBold };
            btnInstallService.Click += async (s, e) =>
            {
                btnInstallService.Enabled = false;
                status.Text = "Registrando GameLauncherService...";
                bool ok = await Task.Run(() => server.InstallOrRepairWindowsService());
                status.Text = ok ? "Serviço registrado e iniciado!" : "Cancelado ou requer administrador.";
                btnInstallService.Enabled = true;
                RefreshServiceInfo();
            };

            btnRestartService = new FlatButton("Reiniciar Serviço", ButtonKind.Secondary) { Bounds = Theme.Area(188, 134, 134, 34), Font = Theme.SmallBold };
            btnRestartService.Click += async (s, e) =>
            {
                btnRestartService.Enabled = false;
                status.Text = "Reiniciando...";
                await Task.Run(() => { server.Stop(); server.Start(true); });
                status.Text = "Serviço reiniciado.";
                btnRestartService.Enabled = true;
                RefreshServiceInfo();
            };

            btnRecheck = new FlatButton("Atualizar", ButtonKind.Utility) { Bounds = Theme.Area(330, 134, 126, 34), Font = Theme.SmallBold };
            btnRecheck.Click += delegate { RefreshServiceInfo(); };

            page.Controls.AddRange(new Control[] { btnInstallService, btnRestartService, btnRecheck });
            RefreshServiceInfo();
        }

        private void RefreshServiceInfo()
        {
            var (installed, state) = server.QueryWindowsService();
            lblServiceStatus.Text = "GameLauncherService: " + state;
            lblServiceStatus.ForeColor = installed && state.Contains("execução") ? Theme.AccentText : Theme.Warn;
        }

        private void BuildFooter()
        {
            status = new Label { ForeColor = Theme.Muted, Font = Theme.Small, Bounds = Theme.Area(22, 408, 212, 36), TextAlign = ContentAlignment.MiddleLeft };
            var cancel = new FlatButton("Cancelar", ButtonKind.Secondary) { Bounds = Theme.Area(242, 408, 96, 36) };
            cancel.Click += delegate { DialogResult = DialogResult.Cancel; };
            btnSave = new FlatButton("Salvar e Aplicar", ButtonKind.Primary) { Bounds = Theme.Area(346, 408, 132, 36) };
            btnSave.Click += async (s, e) => await SaveAsync();
            Controls.AddRange(new Control[] { status, cancel, btnSave });
        }

        private void ShowPage(int index)
        {
            for (int i = 0; i < pages.Length; i++)
            {
                pages[i].Visible = i == index;
                tabs[i].Selected = i == index;
                tabs[i].Invalidate();
            }
            if (index == 2) RefreshServiceInfo();
        }

        private async Task SaveAsync()
        {
            btnSave.Enabled = false;
            status.ForeColor = Theme.Muted;
            status.Text = "Salvando...";
            ApplyResult result = await Task.Run(() => server.ApplySettings(gameFolder.Text, swFirewall.Checked, swAutoStart.Checked, swShortcut.Checked));
            if (!result.Saved)
            {
                btnSave.Enabled = true;
                status.ForeColor = Theme.DangerText;
                status.Text = "Erro: " + result.Message;
                return;
            }
            Warning = result.Message;
            DialogResult = DialogResult.OK;
        }
    }
}
