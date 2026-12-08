using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace GameLauncher
{
    internal sealed class PairingDialog : Form
    {
        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };

        private readonly ServerController server;
        private readonly System.Windows.Forms.Timer pollTimer = new System.Windows.Forms.Timer();
        private readonly System.Windows.Forms.Timer countdownTimer = new System.Windows.Forms.Timer();

        private CodeDisplayBox codeBox;
        private Label lblTitle, lblSubtitle, lblMeta, lblError;
        private FlatButton btnCopy, btnGenerate, btnUnlink, btnRevokeAll, btnClose;

        private string currentRawCode = "";
        private DateTime expiresAtUtc = DateTime.MinValue;
        private int pairedDevicesCount;
        private bool isPaired;
        private bool busy;

        public bool PairedChanged { get; private set; }

        public PairingDialog(ServerController server)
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
            Text = "Vincular Celular";
            ClientSize = new Size(Theme.Px(440), Theme.Px(430));

            var titleBar = new TitleBar
            {
                Text = "Vincular Celular",
                Subtitle = "Código 6 dígitos",
                ShowMinimize = false,
                Bounds = Theme.Area(0, 0, 440, 40)
            };
            titleBar.CloseClicked += delegate { Close(); };
            Controls.Add(titleBar);

            BuildContent();

            pollTimer.Interval = 2500;
            pollTimer.Tick += async (s, e) => await PollStatusAsync();

            countdownTimer.Interval = 1000;
            countdownTimer.Tick += delegate { UpdateCountdownLabel(); };

            Shown += async (s, e) => await InitializeAsync();
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            Native.StyleFramelessWindow(this, 12);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Escape) { Close(); return; }
            base.OnKeyDown(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (var sep = new Pen(Theme.BorderSubtle))
                e.Graphics.DrawLine(sep, 0, Theme.Px(40), Width, Theme.Px(40));

            if (!Native.IsWin11)
            {
                e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                using (var borderPath = Theme.RoundRect(new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f), Theme.Px(12)))
                using (var borderPen = new Pen(Theme.Border))
                    e.Graphics.DrawPath(borderPen, borderPath);
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                pollTimer.Stop();
                pollTimer.Dispose();
                countdownTimer.Stop();
                countdownTimer.Dispose();
            }
            base.Dispose(disposing);
        }

        private void BuildContent()
        {
            lblTitle = new Label { Text = "Conectando ao serviço...", Font = Theme.Title, ForeColor = Theme.Text, BackColor = Color.Transparent, TextAlign = ContentAlignment.MiddleCenter, Bounds = Theme.Area(24, 56, 392, 26) };
            lblSubtitle = new Label { Text = "Digite este código no aplicativo GameLauncher no seu celular.", Font = Theme.Small, ForeColor = Theme.Muted, BackColor = Color.Transparent, TextAlign = ContentAlignment.MiddleCenter, Bounds = Theme.Area(24, 86, 392, 34) };
            codeBox = new CodeDisplayBox { Bounds = Theme.Area(36, 130, 368, 92) };
            lblMeta = new Label { Text = "PC: " + Environment.MachineName, Font = Theme.Small, ForeColor = Theme.TextSoft, BackColor = Color.Transparent, TextAlign = ContentAlignment.MiddleCenter, Bounds = Theme.Area(24, 232, 392, 22) };
            lblError = new Label { Text = "", Font = Theme.Small, ForeColor = Theme.DangerText, BackColor = Color.Transparent, TextAlign = ContentAlignment.MiddleCenter, Bounds = Theme.Area(24, 256, 392, 32) };

            btnCopy = new FlatButton("Copiar Código", ButtonKind.Primary) { Bounds = Theme.Area(24, 298, 190, 38), Enabled = false };
            btnCopy.Click += delegate { CopyCode(); };

            btnGenerate = new FlatButton("Gerar Novo Código", ButtonKind.Secondary) { Bounds = Theme.Area(226, 298, 190, 38) };
            btnGenerate.Click += async (s, e) => await StartPairingAsync();

            btnUnlink = new FlatButton("Desvincular PC", ButtonKind.DangerOutline) { Bounds = Theme.Area(24, 344, 190, 32), Font = Theme.SmallBold, Visible = false };
            btnUnlink.Click += async (s, e) => await UnlinkAsync();

            btnRevokeAll = new FlatButton("Revogar Dispositivos", ButtonKind.DangerOutline) { Bounds = Theme.Area(24, 384, 190, 32), Font = Theme.SmallBold, Visible = false };
            btnRevokeAll.Click += async (s, e) => await RevokeAllDevicesAsync();

            btnClose = new FlatButton("Fechar", ButtonKind.Utility) { Bounds = Theme.Area(226, 384, 190, 32), Font = Theme.SmallBold };
            btnClose.Click += delegate { Close(); };

            Controls.AddRange(new Control[] { lblTitle, lblSubtitle, codeBox, lblMeta, lblError, btnCopy, btnGenerate, btnUnlink, btnRevokeAll, btnClose });
        }

        private string BaseUrl => "http://127.0.0.1:" + server.BackendPort;

        private async Task InitializeAsync()
        {
            if (!server.Probe().Backend)
            {
                ShowError("Serviço offline.", "Inicie o GameLauncherService no painel principal antes de gerar o código.");
                return;
            }

            SetBusy(true);
            lblError.Text = "";
            try
            {
                using var doc = JsonDocument.Parse(await Http.GetStringAsync(BaseUrl + "/host/pairing/status"));
                var r = doc.RootElement;
                bool paired = GetBool(r, "paired");
                string activeCode = GetStr(r, "activeCode");
                string formattedCode = GetStr(r, "formattedCode");
                string expiresAt = GetStr(r, "expiresAt");
                string hostname = GetStr(r, "hostname");
                pairedDevicesCount = GetInt(r, "pairedDevicesCount");
                btnRevokeAll.Visible = pairedDevicesCount > 0;
                if (string.IsNullOrEmpty(hostname)) hostname = Environment.MachineName;

                if (paired)
                {
                    isPaired = true;
                    ShowPairedState(hostname);
                }
                else if (!string.IsNullOrEmpty(activeCode))
                {
                    ApplyActiveCode(activeCode, string.IsNullOrEmpty(formattedCode) ? FormatCode(activeCode) : formattedCode, expiresAt);
                }
                else
                {
                    SetBusy(false);
                    await StartPairingAsync();
                    return;
                }
            }
            catch (Exception ex)
            {
                ShowError("Falha ao consultar pareamento.", ex.Message);
            }
            SetBusy(false);
        }

        private async Task StartPairingAsync()
        {
            if (busy) return;
            if (!server.Probe().Backend)
            {
                ShowError("Serviço offline.", "Inicie o serviço antes de gerar o código.");
                return;
            }

            SetBusy(true);
            pollTimer.Stop();
            countdownTimer.Stop();
            lblError.Text = "";
            lblTitle.Text = "Gerando código de 6 dígitos...";
            lblSubtitle.Text = "Aguarde enquanto o código é registrado com segurança.";
            codeBox.SetState("··· - ···", false, false);

            try
            {
                using var resp = await Http.PostAsync(BaseUrl + "/host/pairing/start", new StringContent("{}", Encoding.UTF8, "application/json"));
                string json = await resp.Content.ReadAsStringAsync();
                using var doc = JsonDocument.Parse(json);
                var r = doc.RootElement;

                string code = GetStr(r, "code");
                string formatted = GetStr(r, "formattedCode");
                string expiresAt = GetStr(r, "expiresAt");

                if (string.IsNullOrEmpty(code))
                {
                    string err = GetStr(r, "message");
                    ShowError("Não foi possível gerar o código.", string.IsNullOrEmpty(err) ? "Resposta inválida do serviço." : err);
                }
                else
                {
                    isPaired = false;
                    ApplyActiveCode(code, string.IsNullOrEmpty(formatted) ? FormatCode(code) : formatted, expiresAt);
                }
            }
            catch (Exception ex)
            {
                ShowError("Erro ao gerar código.", ex.Message);
            }
            SetBusy(false);
        }

        private async Task PollStatusAsync()
        {
            if (busy || IsDisposed || string.IsNullOrEmpty(currentRawCode)) return;
            try
            {
                using var doc = JsonDocument.Parse(await Http.GetStringAsync(BaseUrl + "/host/pairing/status"));
                if (IsDisposed) return;
                var r = doc.RootElement;
                pairedDevicesCount = GetInt(r, "pairedDevicesCount");

                if (GetBool(r, "paired"))
                {
                    pollTimer.Stop();
                    countdownTimer.Stop();
                    isPaired = true;
                    PairedChanged = true;
                    ShowPairedState(GetStr(r, "hostname") is { Length: > 0 } h ? h : Environment.MachineName, true);
                }
                else if (string.IsNullOrEmpty(GetStr(r, "activeCode")))
                {
                    pollTimer.Stop();
                    countdownTimer.Stop();
                    currentRawCode = "";
                    lblTitle.Text = "Código expirado";
                    lblSubtitle.Text = "Clique em \"Gerar Novo Código\" para tentar novamente.";
                    codeBox.SetState("--- - ---", false, true);
                    btnCopy.Enabled = false;
                }
            }
            catch { }
        }

        private async Task UnlinkAsync()
        {
            if (busy) return;
            if (MessageBox.Show(this, "Deseja desvincular este PC da sua conta?", "Desvincular PC", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes)
                return;

            SetBusy(true);
            try
            {
                await Http.PostAsync(BaseUrl + "/host/pairing/unlink", new StringContent("{}", Encoding.UTF8, "application/json"));
                isPaired = false;
                pairedDevicesCount = 0;
                PairedChanged = true;
                btnUnlink.Visible = false;
                btnRevokeAll.Visible = false;
                SetBusy(false);
                await StartPairingAsync();
                return;
            }
            catch (Exception ex)
            {
                lblError.Text = "Erro ao desvincular: " + ex.Message;
            }
            SetBusy(false);
        }

        private async Task RevokeAllDevicesAsync()
        {
            if (busy) return;
            if (MessageBox.Show(this, "Deseja revogar o acesso de TODOS os celulares pareados com este PC?", "Revogar Dispositivos", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes)
                return;

            SetBusy(true);
            try
            {
                await Http.PostAsync(BaseUrl + "/host/pairing/devices/revoke-all", new StringContent("{}", Encoding.UTF8, "application/json"));
                pairedDevicesCount = 0;
                PairedChanged = true;
                btnRevokeAll.Visible = false;
                lblMeta.Text = "PC: " + Environment.MachineName + " · Todos os dispositivos revogados";
                lblError.Text = "";
            }
            catch (Exception ex)
            {
                lblError.Text = "Erro ao revogar: " + ex.Message;
            }
            SetBusy(false);
        }

        private void ApplyActiveCode(string rawCode, string formattedCode, string expiresAtIso)
        {
            currentRawCode = rawCode;
            expiresAtUtc = DateTime.TryParse(expiresAtIso, null, System.Globalization.DateTimeStyles.RoundtripKind, out var parsed)
                ? parsed.ToUniversalTime()
                : DateTime.UtcNow.AddMinutes(10);

            lblTitle.Text = "Digite este código no celular";
            lblSubtitle.Text = "Abra o app GameLauncher no Android, toque em Vincular PC e informe os 6 dígitos:";
            codeBox.SetState(formattedCode, false, false);
            lblError.Text = "";
            btnCopy.Text = "Copiar Código";
            btnCopy.Enabled = true;
            btnUnlink.Visible = false;

            UpdateCountdownLabel();
            countdownTimer.Start();
            pollTimer.Start();
        }

        private void ShowPairedState(string hostname, bool justPaired = false)
        {
            currentRawCode = "";
            pollTimer.Stop();
            countdownTimer.Stop();
            lblTitle.Text = justPaired ? "PC vinculado com sucesso!" : "PC já está vinculado";
            lblSubtitle.Text = justPaired
                ? "Seu celular agora está conectado a este computador."
                : "Este computador já está pareado. Você pode gerar novo código ou desvincular.";
            codeBox.SetState("VINCULADO", true, false);
            lblMeta.Text = "PC: " + hostname + (pairedDevicesCount > 0 ? $" · {pairedDevicesCount} dispositivo(s) autorizado(s)" : "");
            lblError.Text = "";
            btnCopy.Enabled = false;
            btnUnlink.Visible = true;
            btnRevokeAll.Visible = pairedDevicesCount > 0;
        }

        private void ShowError(string title, string detail)
        {
            pollTimer.Stop();
            countdownTimer.Stop();
            currentRawCode = "";
            lblTitle.Text = title;
            lblSubtitle.Text = "Verifique se o serviço está rodando e conectado à internet.";
            codeBox.SetState("INDISPONÍVEL", false, true);
            lblMeta.Text = "PC: " + Environment.MachineName;
            lblError.Text = detail;
            btnCopy.Enabled = false;
            btnUnlink.Visible = isPaired;
        }

        private void UpdateCountdownLabel()
        {
            if (string.IsNullOrEmpty(currentRawCode) || expiresAtUtc == DateTime.MinValue) return;
            var rem = expiresAtUtc - DateTime.UtcNow;
            if (rem.TotalSeconds <= 0) { countdownTimer.Stop(); lblMeta.Text = $"PC: {Environment.MachineName} · Código expirado"; return; }
            lblMeta.Text = $"PC: {Environment.MachineName} · Expira em {(int)rem.TotalMinutes:00}:{rem.Seconds:00}";
        }

        private async void CopyCode()
        {
            if (string.IsNullOrEmpty(currentRawCode)) return;
            try
            {
                Clipboard.SetText(currentRawCode);
                btnCopy.Text = "Copiado!";
                await Task.Delay(1800);
                if (!IsDisposed) btnCopy.Text = "Copiar Código";
            }
            catch { }
        }

        private void SetBusy(bool value)
        {
            busy = value;
            btnGenerate.Enabled = btnUnlink.Enabled = btnRevokeAll.Enabled = !value;
            if (value) btnCopy.Enabled = false;
        }

        private static string FormatCode(string code)
        {
            var digits = Regex.Replace(code ?? "", "\\D", "");
            return digits.Length == 6 ? digits[..3] + "-" + digits[3..] : digits;
        }

        private static string GetStr(JsonElement r, string prop)
            => r.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() ?? "" : "";
        private static bool GetBool(JsonElement r, string prop)
            => r.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.True;
        private static int GetInt(JsonElement r, string prop)
            => r.TryGetProperty(prop, out var p) && p.TryGetInt32(out int v) ? v : 0;

        private sealed class CodeDisplayBox : Control
        {
            private static readonly Font CodeFont = new Font("Consolas", 34f, FontStyle.Bold, GraphicsUnit.Pixel);
            private static readonly Font BadgeFont = new Font("Segoe UI Semibold", 20f, FontStyle.Regular, GraphicsUnit.Pixel);
            private string displayText = "··· - ···";
            private bool pairedStyle, errorStyle;

            public CodeDisplayBox() { DoubleBuffered = true; BackColor = Theme.Bg; }
            public void SetState(string text, bool isPaired, bool isError) { displayText = text ?? ""; pairedStyle = isPaired; errorStyle = isError; Invalidate(); }

            protected override void OnPaint(PaintEventArgs e)
            {
                Graphics g = e.Graphics;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
                g.ScaleTransform(Theme.Scale, Theme.Scale);

                float w = Width / Theme.Scale, h = Height / Theme.Scale;
                Color fill = pairedStyle ? Theme.Alpha(Theme.Accent, 24) : Theme.Inset;
                Color border = pairedStyle ? Theme.Alpha(Theme.Accent, 110) : (errorStyle ? Theme.Alpha(Theme.Danger, 100) : Theme.BorderStrong);
                Color textCol = errorStyle ? Theme.DangerText : Theme.AccentText;

                Theme.FillRound(g, new RectangleF(0.5f, 0.5f, w - 1f, h - 1f), 12f, fill, border);
                Theme.Draw(g, displayText, (pairedStyle || errorStyle) ? BadgeFont : CodeFont, textCol, new RectangleF(8, 0, w - 16, h), StringAlignment.Center);
            }
        }
    }
}
