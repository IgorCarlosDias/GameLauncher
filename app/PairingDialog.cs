using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace GameLauncher
{
    internal sealed class PairingDialog : Form
    {
        private readonly ServerController server;
        private readonly Timer pollTimer = new Timer();
        private readonly Timer countdownTimer = new Timer();

        private CodeDisplayBox codeBox;
        private Label lblTitle, lblSubtitle, lblMeta, lblError;
        private FlatButton btnCopy, btnGenerate, btnUnlink, btnRevokeAll, btnClose;

        private string currentRawCode = "";
        private string currentFormattedCode = "";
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
            if (e.KeyCode == Keys.Escape)
            {
                Close();
                return;
            }
            base.OnKeyDown(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            Graphics g = e.Graphics;
            using (var sep = new Pen(Theme.BorderSubtle))
                g.DrawLine(sep, 0, Theme.Px(40), Width, Theme.Px(40));

            if (!Native.IsWin11)
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                using (GraphicsPath borderPath = Theme.RoundRect(new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f), Theme.Px(12)))
                using (var borderPen = new Pen(Theme.Border))
                    g.DrawPath(borderPen, borderPath);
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
            lblTitle = new Label
            {
                Text = "Conectando ao servidor...",
                Font = Theme.Title,
                ForeColor = Theme.Text,
                BackColor = Color.Transparent,
                TextAlign = ContentAlignment.MiddleCenter,
                Bounds = Theme.Area(24, 56, 392, 26)
            };

            lblSubtitle = new Label
            {
                Text = "Digite este código no aplicativo GameLauncher no seu celular.",
                Font = Theme.Small,
                ForeColor = Theme.Muted,
                BackColor = Color.Transparent,
                TextAlign = ContentAlignment.MiddleCenter,
                Bounds = Theme.Area(24, 86, 392, 34)
            };

            codeBox = new CodeDisplayBox
            {
                Bounds = Theme.Area(36, 130, 368, 92)
            };

            lblMeta = new Label
            {
                Text = "PC: " + Environment.MachineName,
                Font = Theme.Small,
                ForeColor = Theme.TextSoft,
                BackColor = Color.Transparent,
                TextAlign = ContentAlignment.MiddleCenter,
                Bounds = Theme.Area(24, 232, 392, 22)
            };

            lblError = new Label
            {
                Text = "",
                Font = Theme.Small,
                ForeColor = Theme.DangerText,
                BackColor = Color.Transparent,
                TextAlign = ContentAlignment.MiddleCenter,
                Bounds = Theme.Area(24, 256, 392, 32)
            };

            btnCopy = new FlatButton("Copiar Código", ButtonKind.Primary)
            {
                Bounds = Theme.Area(24, 298, 190, 38),
                Enabled = false
            };
            btnCopy.Click += delegate { CopyCode(); };

            btnGenerate = new FlatButton("Gerar Novo Código", ButtonKind.Secondary)
            {
                Bounds = Theme.Area(226, 298, 190, 38)
            };
            btnGenerate.Click += async (s, e) => await StartPairingAsync();

            btnUnlink = new FlatButton("Desvincular PC", ButtonKind.DangerOutline)
            {
                Bounds = Theme.Area(24, 344, 190, 32),
                Font = Theme.SmallBold,
                Visible = false
            };
            btnUnlink.Click += async (s, e) => await UnlinkAsync();

            btnRevokeAll = new FlatButton("Revogar Dispositivos", ButtonKind.DangerOutline)
            {
                Bounds = Theme.Area(24, 384, 190, 32),
                Font = Theme.SmallBold,
                Visible = false
            };
            btnRevokeAll.Click += async (s, e) => await RevokeAllDevicesAsync();

            btnClose = new FlatButton("Fechar", ButtonKind.Utility)
            {
                Bounds = Theme.Area(226, 384, 190, 32),
                Font = Theme.SmallBold
            };
            btnClose.Click += delegate { Close(); };

            Controls.AddRange(new Control[]
            {
                lblTitle, lblSubtitle, codeBox, lblMeta, lblError,
                btnCopy, btnGenerate, btnUnlink, btnRevokeAll, btnClose
            });
        }

        private string BaseUrl
        {
            get { return "http://127.0.0.1:" + server.BackendPort; }
        }

        private async Task InitializeAsync()
        {
            if (!server.Probe().Backend)
            {
                ShowError("Servidor backend offline.", "Inicie o servidor no painel principal antes de gerar o código de 6 dígitos.");
                return;
            }

            SetBusy(true);
            lblError.Text = "";
            try
            {
                string json = await HttpGetAsync(BaseUrl + "/host/pairing/status");
                bool paired = ParseBool(json, "paired");
                string activeCode = ParseString(json, "activeCode");
                string formattedCode = ParseString(json, "formattedCode");
                string expiresAt = ParseString(json, "expiresAt");
                string hostname = ParseString(json, "hostname");
                pairedDevicesCount = ParseInt(json, "pairedDevicesCount");
                btnRevokeAll.Visible = pairedDevicesCount > 0;
                if (string.IsNullOrEmpty(hostname)) hostname = Environment.MachineName;

                if (paired)
                {
                    isPaired = true;
                    ShowPairedState(hostname);
                }
                else if (!string.IsNullOrEmpty(activeCode))
                {
                    ApplyActiveCode(activeCode, string.IsNullOrEmpty(formattedCode) ? FormatCode(activeCode) : formattedCode, expiresAt, hostname);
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
                ShowError("Falha ao consultar pareamento.", ExtractFriendlyError(ex));
            }
            SetBusy(false);
        }

        private async Task StartPairingAsync()
        {
            if (busy) return;
            if (!server.Probe().Backend)
            {
                ShowError("Servidor backend offline.", "Inicie o servidor no painel principal antes de gerar o código.");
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
                string json = await HttpPostAsync(BaseUrl + "/host/pairing/start", "{}");
                string code = ParseString(json, "code");
                string formatted = ParseString(json, "formattedCode");
                string expiresAt = ParseString(json, "expiresAt");
                string hostname = ParseString(json, "hostname");
                pairedDevicesCount = ParseInt(json, "pairedDevicesCount");
                btnRevokeAll.Visible = pairedDevicesCount > 0;
                if (string.IsNullOrEmpty(hostname)) hostname = Environment.MachineName;

                if (string.IsNullOrEmpty(code))
                {
                    string err = ParseString(json, "error");
                    ShowError("Não foi possível gerar o código.", string.IsNullOrEmpty(err) ? "Resposta inválida do servidor." : err);
                }
                else
                {
                    isPaired = false;
                    ApplyActiveCode(code, string.IsNullOrEmpty(formatted) ? FormatCode(code) : formatted, expiresAt, hostname);
                }
            }
            catch (Exception ex)
            {
                ShowError("Erro ao gerar código.", ExtractFriendlyError(ex));
            }

            SetBusy(false);
        }

        private async Task PollStatusAsync()
        {
            if (busy || IsDisposed || string.IsNullOrEmpty(currentRawCode)) return;
            try
            {
                string json = await HttpGetAsync(BaseUrl + "/host/pairing/status");
                if (IsDisposed) return;

                if (ParseBool(json, "paired"))
                {
                    pollTimer.Stop();
                    countdownTimer.Stop();
                    isPaired = true;
                    PairedChanged = true;
                    string hostname = ParseString(json, "hostname");
                    if (string.IsNullOrEmpty(hostname)) hostname = Environment.MachineName;
                    ShowPairedState(hostname, true);
                }
                else if (string.IsNullOrEmpty(ParseString(json, "activeCode")))
                {
                    pollTimer.Stop();
                    countdownTimer.Stop();
                    currentRawCode = "";
                    currentFormattedCode = "";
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
            DialogResult confirm = MessageBox.Show(
                this,
                "Deseja desvincular este PC da sua conta? Será necessário digitar um novo código de 6 dígitos no celular para reconectar.",
                "Desvincular PC",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question);
            if (confirm != DialogResult.Yes) return;

            SetBusy(true);
            try
            {
                await HttpPostAsync(BaseUrl + "/host/pairing/unlink", "{}");
                isPaired = false;
                PairedChanged = true;
                btnUnlink.Visible = false;
                SetBusy(false);
                await StartPairingAsync();
                return;
            }
            catch (Exception ex)
            {
                lblError.Text = "Erro ao desvincular: " + ExtractFriendlyError(ex);
            }
            SetBusy(false);
        }

        private void ApplyActiveCode(string rawCode, string formattedCode, string expiresAtIso, string hostname)
        {
            currentRawCode = rawCode;
            currentFormattedCode = formattedCode;

            DateTime parsed;
            if (!string.IsNullOrEmpty(expiresAtIso) && DateTime.TryParse(expiresAtIso, null, System.Globalization.DateTimeStyles.RoundtripKind, out parsed))
                expiresAtUtc = parsed.ToUniversalTime();
            else
                expiresAtUtc = DateTime.UtcNow.AddMinutes(10);

            lblTitle.Text = "Digite este código no celular";
            lblSubtitle.Text = "Abra o app GameLauncher no Android, toque em Vincular PC e informe os 6 dígitos abaixo:";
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
            currentFormattedCode = "";
            pollTimer.Stop();
            countdownTimer.Stop();

            lblTitle.Text = justPaired ? "PC vinculado com sucesso!" : "PC já está vinculado";
            lblSubtitle.Text = justPaired
                ? "Seu celular agora está conectado a este computador."
                : "Este computador já está pareado. Você pode gerar um novo código ou desvincular.";
            codeBox.SetState("VINCULADO", true, false);
            lblMeta.Text = "PC: " + hostname + (pairedDevicesCount > 0 ? string.Format(" · {0} dispositivo(s) autorizado(s)", pairedDevicesCount) : "");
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
            currentFormattedCode = "";
            lblTitle.Text = title;
            lblSubtitle.Text = "Verifique se o servidor está rodando e conectado à internet.";
            codeBox.SetState("INDISPONÍVEL", false, true);
            lblMeta.Text = "PC: " + Environment.MachineName;
            lblError.Text = detail;
            btnCopy.Enabled = false;
            btnUnlink.Visible = isPaired;
        }

        private void UpdateCountdownLabel()
        {
            if (string.IsNullOrEmpty(currentRawCode) || expiresAtUtc == DateTime.MinValue) return;
            TimeSpan remaining = expiresAtUtc - DateTime.UtcNow;
            if (remaining.TotalSeconds <= 0)
            {
                countdownTimer.Stop();
                lblMeta.Text = "PC: " + Environment.MachineName + " · Código expirado";
                return;
            }
            lblMeta.Text = string.Format("PC: {0} · Expira em {1:00}:{2:00}", Environment.MachineName, (int)remaining.TotalMinutes, remaining.Seconds);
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

        private async Task RevokeAllDevicesAsync()
        {
            if (busy) return;
            DialogResult confirm = MessageBox.Show(
                this,
                "Deseja revogar o acesso de TODOS os celulares pareados com este PC? Eles precisarão parear novamente.",
                "Revogar Dispositivos",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning);
            if (confirm != DialogResult.Yes) return;

            SetBusy(true);
            try
            {
                await HttpPostAsync(BaseUrl + "/host/pairing/devices/revoke-all", "{}");
                pairedDevicesCount = 0;
                PairedChanged = true;
                btnRevokeAll.Visible = false;
                lblMeta.Text = "PC: " + Environment.MachineName + " · Todos os dispositivos revogados";
                lblError.Text = "";
            }
            catch (Exception ex)
            {
                lblError.Text = "Erro ao revogar dispositivos: " + ExtractFriendlyError(ex);
            }
            SetBusy(false);
        }

        private void SetBusy(bool value)
        {
            busy = value;
            btnGenerate.Enabled = !value;
            btnUnlink.Enabled = !value;
            btnRevokeAll.Enabled = !value;
            if (value) btnCopy.Enabled = false;
        }

        private static string FormatCode(string code)
        {
            string digits = Regex.Replace(code ?? "", "\\D", "");
            return digits.Length == 6 ? digits.Substring(0, 3) + "-" + digits.Substring(3) : digits;
        }

        private static Task<string> HttpGetAsync(string url)
        {
            return Task.Run(() =>
            {
                using (var wc = new WebClient())
                {
                    wc.Encoding = Encoding.UTF8;
                    return wc.DownloadString(url);
                }
            });
        }

        private static Task<string> HttpPostAsync(string url, string body)
        {
            return Task.Run(() =>
            {
                using (var wc = new WebClient())
                {
                    wc.Encoding = Encoding.UTF8;
                    wc.Headers[HttpRequestHeader.ContentType] = "application/json";
                    return wc.UploadString(url, "POST", body);
                }
            });
        }

        private static string ParseString(string json, string key)
        {
            if (string.IsNullOrEmpty(json)) return "";
            Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*\"([^\"]*)\"");
            return m.Success ? m.Groups[1].Value : "";
        }

        private static bool ParseBool(string json, string key)
        {
            if (string.IsNullOrEmpty(json)) return false;
            Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*(true|false)", RegexOptions.IgnoreCase);
            return m.Success && m.Groups[1].Value.Equals("true", StringComparison.OrdinalIgnoreCase);
        }

        private static int ParseInt(string json, string key)
        {
            if (string.IsNullOrEmpty(json)) return 0;
            Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*(\\d+)");
            int val;
            return m.Success && int.TryParse(m.Groups[1].Value, out val) ? val : 0;
        }

        private static string ExtractFriendlyError(Exception ex)
        {
            var wex = ex as WebException;
            if (wex != null && wex.Response != null)
            {
                try
                {
                    using (var reader = new System.IO.StreamReader(wex.Response.GetResponseStream(), Encoding.UTF8))
                    {
                        string body = reader.ReadToEnd();
                        string msg = ParseString(body, "error");
                        if (!string.IsNullOrEmpty(msg)) return msg;
                    }
                }
                catch { }
            }
            return ex.Message;
        }

        private sealed class CodeDisplayBox : Control
        {
            private static readonly Font CodeFont = new Font("Consolas", 34f, FontStyle.Bold, GraphicsUnit.Pixel);
            private static readonly Font BadgeFont = new Font("Segoe UI Semibold", 20f, FontStyle.Regular, GraphicsUnit.Pixel);

            private string displayText = "··· - ···";
            private bool pairedStyle;
            private bool errorStyle;

            public CodeDisplayBox()
            {
                DoubleBuffered = true;
                BackColor = Theme.Bg;
            }

            public void SetState(string text, bool isPaired, bool isError)
            {
                displayText = text ?? "";
                pairedStyle = isPaired;
                errorStyle = isError;
                Invalidate();
            }

            protected override void OnPaint(PaintEventArgs e)
            {
                Graphics g = e.Graphics;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
                g.ScaleTransform(Theme.Scale, Theme.Scale);

                float w = Width / Theme.Scale;
                float h = Height / Theme.Scale;

                Color fill = pairedStyle ? Theme.Alpha(Theme.Accent, 24) : Theme.Inset;
                Color border = pairedStyle ? Theme.Alpha(Theme.Accent, 110) : (errorStyle ? Theme.Alpha(Theme.Danger, 100) : Theme.BorderStrong);
                Color textCol = pairedStyle ? Theme.AccentText : (errorStyle ? Theme.DangerText : Theme.AccentText);

                Theme.FillRound(g, new RectangleF(0.5f, 0.5f, w - 1f, h - 1f), 12f, fill, border);

                Font font = (pairedStyle || errorStyle) ? BadgeFont : CodeFont;
                Theme.Draw(g, displayText, font, textCol, new RectangleF(8, 0, w - 16, h), StringAlignment.Center);
            }
        }
    }
}
