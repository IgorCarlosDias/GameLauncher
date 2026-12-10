using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using GameLauncher.Core.Models;

namespace GameLauncher
{
    internal sealed class PairingDialog : Form
    {
        private static readonly HttpClient Http = LocalAdminKeyHandler.CreateClient(TimeSpan.FromSeconds(10));

        private readonly ServerController server;
        private readonly System.Windows.Forms.Timer pollTimer = new System.Windows.Forms.Timer();
        private readonly System.Windows.Forms.Timer countdownTimer = new System.Windows.Forms.Timer();

        private CodeDisplayBox codeBox;
        private Label lblTitle, lblSubtitle, lblMeta, lblError;
        private FlatButton btnCopy, btnGenerate, btnUnlink, btnRevokeAll, btnClose;

        private string currentRawCode = "";
        private string currentHostname = Environment.MachineName;
        private DateTime expiresAtUtc = DateTime.MinValue;
        private int pairedDevicesCount;
        private bool isPaired;
        private bool showingPairedCode;
        private bool wasPairedAtCodeStart;
        private int devicesCountAtCodeStart;
        private string pairedAtAtCodeStart = "";
        private string lastKnownPairedAt = "";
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
            lblSubtitle = new Label { Text = "Digite este código no app SyncRemote PC no seu celular.", Font = Theme.Small, ForeColor = Theme.Muted, BackColor = Color.Transparent, TextAlign = ContentAlignment.MiddleCenter, Bounds = Theme.Area(24, 86, 392, 34) };
            codeBox = new CodeDisplayBox { Bounds = Theme.Area(36, 130, 368, 92) };
            codeBox.Click += async (s, e) => await TogglePairedCodeAsync();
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
            if (!server.IsApiListening())
            {
                ShowError("Serviço offline.", "Inicie o serviço no painel principal antes de gerar o código.");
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
                lastKnownPairedAt = GetStr(r, "pairedAt");
                btnRevokeAll.Visible = pairedDevicesCount > 0;
                if (string.IsNullOrEmpty(hostname)) hostname = Environment.MachineName;
                currentHostname = hostname;

                if (TryGetPendingApproval(r, out var pendingDevice, out var pendingAccount))
                {
                    isPaired = paired;
                    SetBusy(false);
                    await HandlePendingApprovalAsync(pendingDevice, pendingAccount);
                    return;
                }

                if (paired)
                {
                    isPaired = true;
                    if (!string.IsNullOrEmpty(activeCode))
                    {
                        currentRawCode = activeCode;
                        expiresAtUtc = DateTime.TryParse(expiresAt, null, System.Globalization.DateTimeStyles.RoundtripKind, out var parsed)
                            ? parsed.ToUniversalTime()
                            : DateTime.UtcNow.AddMinutes(10);
                    }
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
            if (!server.IsApiListening())
            {
                ShowError("Serviço offline.", "Inicie o serviço antes de gerar o código.");
                return;
            }

            SetBusy(true);
            pollTimer.Stop();
            countdownTimer.Stop();
            wasPairedAtCodeStart = isPaired;
            devicesCountAtCodeStart = pairedDevicesCount;
            pairedAtAtCodeStart = lastKnownPairedAt;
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
                bool serverPaired = GetBool(r, "paired");
                string serverActiveCode = GetStr(r, "activeCode");
                string serverPairedAt = GetStr(r, "pairedAt");
                int serverDevicesCount = GetInt(r, "pairedDevicesCount");
                pairedDevicesCount = serverDevicesCount;
                btnRevokeAll.Visible = pairedDevicesCount > 0;

                if (TryGetPendingApproval(r, out var pendingDevice, out var pendingAccount))
                {
                    pollTimer.Stop();
                    countdownTimer.Stop();
                    await HandlePendingApprovalAsync(pendingDevice, pendingAccount);
                    return;
                }

                // Enquanto o código recém-gerado continuar ativo no serviço, nunca sobrescreve a tela
                // com o estado anterior de "vinculado".
                if (!string.IsNullOrEmpty(serverActiveCode) &&
                    string.Equals(serverActiveCode, currentRawCode, StringComparison.OrdinalIgnoreCase))
                {
                    return;
                }

                bool newPairingCompleted =
                    (!wasPairedAtCodeStart && serverPaired) ||
                    (serverPaired && (serverDevicesCount > devicesCountAtCodeStart ||
                                      (!string.IsNullOrEmpty(serverPairedAt) && serverPairedAt != pairedAtAtCodeStart)));

                if (newPairingCompleted)
                {
                    pollTimer.Stop();
                    countdownTimer.Stop();
                    isPaired = true;
                    lastKnownPairedAt = serverPairedAt;
                    PairedChanged = true;
                    ShowPairedState(GetStr(r, "hostname") is { Length: > 0 } h ? h : Environment.MachineName, true);
                }
                else if (string.IsNullOrEmpty(serverActiveCode))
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

        private sealed class PairedDeviceItem
        {
            public string Id { get; set; } = "";
            /// <summary>Nome do telefone já com fallback ("Dispositivo sem nome", ID curto em nomes padrão antigos).</summary>
            public string DisplayName { get; set; } = PairedDeviceNames.Unnamed;
            public string CreatedAt { get; set; } = "";
            public string LastUsedAt { get; set; } = "";
            public bool IsGuest { get; set; }
            public string AccountLabel { get; set; } = "";

            /// <summary>Nome do telefone primeiro; papel, datas em seguida.</summary>
            public override string ToString()
            {
                var parts = new List<string> { DisplayName };
                if (IsGuest)
                    parts.Add("Convidado" + (string.IsNullOrEmpty(AccountLabel) ? "" : " (" + AccountLabel + ")"));
                if (!string.IsNullOrEmpty(CreatedAt))
                    parts.Add("Vinculado " + FormatShortDate(CreatedAt, withTime: false));
                parts.Add(string.IsNullOrEmpty(LastUsedAt) ? "Nunca usado" : "Último uso " + FormatShortDate(LastUsedAt, withTime: true));
                return string.Join("  ·  ", parts);
            }

            private static string FormatShortDate(string iso, bool withTime)
            {
                return DateTime.TryParse(iso, null, System.Globalization.DateTimeStyles.RoundtripKind, out var dt)
                    ? dt.ToLocalTime().ToString(withTime ? "dd/MM HH:mm" : "dd/MM/yyyy")
                    : iso;
            }
        }

        private async Task RevokeAllDevicesAsync()
        {
            if (busy) return;
            SetBusy(true);
            try
            {
                var devices = new List<PairedDeviceItem>();
                using (var doc = JsonDocument.Parse(await Http.GetStringAsync(BaseUrl + "/host/pairing/devices")))
                {
                    if (doc.RootElement.TryGetProperty("devices", out var arr) && arr.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var el in arr.EnumerateArray())
                        {
                            devices.Add(new PairedDeviceItem
                            {
                                Id = GetStr(el, "id"),
                                // displayName vem pronto do serviço; serviço antigo → mesmo fallback aqui
                                DisplayName = GetStr(el, "displayName") is { Length: > 0 } dn
                                    ? dn
                                    : PairedDeviceNames.Display(GetStr(el, "name"), GetStr(el, "id")),
                                CreatedAt = GetStr(el, "createdAt"),
                                LastUsedAt = GetStr(el, "lastUsedAt"),
                                IsGuest = GetStr(el, "role") == "guest",
                                AccountLabel = GetStr(el, "accountLabel")
                            });
                        }
                    }
                }

                if (devices.Count == 0)
                {
                    pairedDevicesCount = 0;
                    btnRevokeAll.Visible = false;
                    lblMeta.Text = "PC: " + Environment.MachineName + " · Nenhum dispositivo autorizado";
                    SetBusy(false);
                    return;
                }

                List<PairedDeviceItem>? selected = ShowSelectDevicesDialog(devices);
                if (selected is null || selected.Count == 0)
                {
                    SetBusy(false);
                    return;
                }

                int revoked = 0;
                foreach (var dev in selected)
                {
                    if (string.IsNullOrWhiteSpace(dev.Id)) continue;
                    using var resp = await Http.DeleteAsync(BaseUrl + "/host/pairing/devices/" + Uri.EscapeDataString(dev.Id));
                    if (resp.IsSuccessStatusCode) revoked++;
                }

                pairedDevicesCount = Math.Max(0, devices.Count - revoked);
                PairedChanged = true;
                btnRevokeAll.Visible = pairedDevicesCount > 0;
                lblMeta.Text = $"PC: {Environment.MachineName} · {revoked} revogado(s) · {pairedDevicesCount} restante(s)";
                lblError.Text = "";
            }
            catch (Exception ex)
            {
                lblError.Text = "Erro ao revogar: " + ex.Message;
            }
            SetBusy(false);
        }

        private List<PairedDeviceItem>? ShowSelectDevicesDialog(List<PairedDeviceItem> devices)
        {
            using var dlg = new Form
            {
                Text = "Aparelhos vinculados",
                StartPosition = FormStartPosition.CenterParent,
                FormBorderStyle = FormBorderStyle.FixedDialog,
                MaximizeBox = false,
                MinimizeBox = false,
                ShowInTaskbar = false,
                BackColor = Theme.Bg,
                ForeColor = Theme.Text,
                ClientSize = new Size(Theme.Px(520), Theme.Px(320))
            };

            var info = new Label
            {
                Text = $"{devices.Count} aparelho(s) com acesso a este PC. Marque os que devem perder o acesso:",
                Font = Theme.Small,
                ForeColor = Theme.Muted,
                Bounds = Theme.Area(16, 14, 488, 22)
            };

            var list = new CheckedListBox
            {
                CheckOnClick = true,
                BackColor = Theme.Card,
                ForeColor = Theme.Text,
                BorderStyle = BorderStyle.FixedSingle,
                Font = Theme.Small,
                HorizontalScrollbar = true,
                IntegralHeight = false,
                Bounds = Theme.Area(16, 42, 488, 214)
            };
            foreach (var d in devices) list.Items.Add(d, false);

            var btnCancel = new FlatButton("Cancelar", ButtonKind.Utility) { Bounds = Theme.Area(16, 268, 236, 36) };
            btnCancel.Click += delegate { dlg.DialogResult = DialogResult.Cancel; dlg.Close(); };

            var btnConfirm = new FlatButton("Revogar selecionados", ButtonKind.DangerOutline) { Bounds = Theme.Area(268, 268, 236, 36) };
            btnConfirm.Click += delegate
            {
                if (list.CheckedItems.Count == 0)
                {
                    MessageBox.Show(dlg, "Selecione ao menos um dispositivo para revogar.", "Revogar Dispositivos", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return;
                }
                dlg.DialogResult = DialogResult.OK;
                dlg.Close();
            };

            dlg.Controls.AddRange(new Control[] { info, list, btnCancel, btnConfirm });
            if (dlg.ShowDialog(this) != DialogResult.OK) return null;

            var result = new List<PairedDeviceItem>();
            foreach (var item in list.CheckedItems)
            {
                if (item is PairedDeviceItem d) result.Add(d);
            }
            return result;
        }

        internal static bool TryGetPendingApproval(JsonElement status, out string deviceName, out string accountLabel)
        {
            deviceName = "";
            accountLabel = "";
            if (!status.TryGetProperty("pendingApproval", out var p) || p.ValueKind != JsonValueKind.Object)
                return false;
            deviceName = GetStr(p, "deviceName") is { Length: > 0 } d ? d : "Dispositivo Android";
            accountLabel = GetStr(p, "accountLabel") is { Length: > 0 } a ? a : "Outra conta";
            return true;
        }

        private async Task HandlePendingApprovalAsync(string deviceName, string accountLabel)
        {
            if (busy) return;
            lblTitle.Text = "Pedido de acesso de outra conta";
            lblSubtitle.Text = "Um celular de outra conta usou o código. Escolha como liberar.";
            codeBox.SetState("AGUARDANDO", false, false);
            btnCopy.Enabled = false;

            string? decision = AskApproval(deviceName, accountLabel);
            if (decision is null) decision = "reject";

            SetBusy(true);
            try
            {
                var body = new StringContent(JsonSerializer.Serialize(new { decision }), Encoding.UTF8, "application/json");
                using var resp = await Http.PostAsync(BaseUrl + "/host/pairing/approve", body);
                using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
                string msg = GetStr(doc.RootElement, "message");
                SetBusy(false);

                if (!resp.IsSuccessStatusCode)
                {
                    ShowError("Não foi possível concluir.", string.IsNullOrEmpty(msg) ? "O pedido pode ter expirado. Gere um novo código." : msg);
                    return;
                }

                if (decision == "reject")
                {
                    currentRawCode = "";
                    lblTitle.Text = "Pedido recusado";
                    lblSubtitle.Text = "O celular da outra conta não tem acesso a este PC.";
                    codeBox.SetState("--- - ---", false, true);
                    btnCopy.Enabled = false;
                    return;
                }

                PairedChanged = true;
                await RefreshPairedSummaryAsync();
                ShowPairedState(currentHostname, true);
                lblSubtitle.Text = decision == "guest"
                    ? "Celular adicionado como convidado. Ele controla o PC na rede local, sem acesso aos dados da sua conta."
                    : "PC transferido. Os celulares anteriores perderam o acesso.";
            }
            catch (Exception ex)
            {
                SetBusy(false);
                ShowError("Erro ao responder o pedido.", ex.Message);
            }
        }

        private async Task RefreshPairedSummaryAsync()
        {
            try
            {
                using var doc = JsonDocument.Parse(await Http.GetStringAsync(BaseUrl + "/host/pairing/status"));
                var r = doc.RootElement;
                isPaired = GetBool(r, "paired");
                pairedDevicesCount = GetInt(r, "pairedDevicesCount");
                lastKnownPairedAt = GetStr(r, "pairedAt");
                currentRawCode = GetStr(r, "activeCode");
            }
            catch { }
        }

        private string? AskApproval(string deviceName, string accountLabel)
        {
            using var dlg = new Form
            {
                Text = "Pedido de acesso",
                StartPosition = FormStartPosition.CenterParent,
                FormBorderStyle = FormBorderStyle.FixedDialog,
                MaximizeBox = false,
                MinimizeBox = false,
                ShowInTaskbar = false,
                BackColor = Theme.Bg,
                ForeColor = Theme.Text,
                ClientSize = new Size(Theme.Px(420), Theme.Px(300))
            };

            var title = new Label
            {
                Text = accountLabel + " quer acessar este PC",
                Font = Theme.Title,
                ForeColor = Theme.Text,
                Bounds = Theme.Area(16, 14, 388, 28)
            };
            var info = new Label
            {
                Text = "Aparelho: " + deviceName + "\n\n" +
                       "Convidado: controla o PC na rede local. Sua conta continua dona do PC e nada da sua biblioteca vai para a conta dele.\n\n" +
                       "Transferir: a outra conta vira dona do PC e os celulares atuais perdem o acesso.",
                Font = Theme.Small,
                ForeColor = Theme.Muted,
                Bounds = Theme.Area(16, 48, 388, 150)
            };

            string? result = null;
            var btnGuest = new FlatButton("Adicionar como convidado", ButtonKind.Primary) { Bounds = Theme.Area(16, 206, 388, 36) };
            btnGuest.Click += delegate { result = "guest"; dlg.Close(); };

            var btnReject = new FlatButton("Recusar", ButtonKind.Utility) { Bounds = Theme.Area(16, 250, 188, 34) };
            btnReject.Click += delegate { result = "reject"; dlg.Close(); };

            var btnTransfer = new FlatButton("Transferir PC", ButtonKind.DangerOutline) { Bounds = Theme.Area(216, 250, 188, 34) };
            btnTransfer.Click += delegate
            {
                var confirm = MessageBox.Show(dlg,
                    "Os celulares vinculados hoje vão perder o acesso e o PC passa para a outra conta. Continuar?",
                    "Transferir PC", MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
                if (confirm != DialogResult.Yes) return;
                result = "transfer";
                dlg.Close();
            };

            dlg.Controls.AddRange(new Control[] { title, info, btnGuest, btnReject, btnTransfer });
            dlg.ShowDialog(this);
            return result;
        }

        private void ApplyActiveCode(string rawCode, string formattedCode, string expiresAtIso)
        {
            currentRawCode = rawCode;
            expiresAtUtc = DateTime.TryParse(expiresAtIso, null, System.Globalization.DateTimeStyles.RoundtripKind, out var parsed)
                ? parsed.ToUniversalTime()
                : DateTime.UtcNow.AddMinutes(10);

            lblTitle.Text = "Digite este código no celular";
            lblSubtitle.Text = "Abra o app SyncRemote PC no Android, toque em Vincular PC e informe os 6 dígitos:";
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
            showingPairedCode = false;
            currentHostname = hostname;
            pollTimer.Stop();
            countdownTimer.Stop();
            lblTitle.Text = justPaired ? "PC vinculado com sucesso!" : "PC já está vinculado";
            lblSubtitle.Text = justPaired
                ? "Seu celular agora está conectado a este computador."
                : "Este computador já está pareado. Você pode mostrar o código ou desvincular.";
            codeBox.SetState("VINCULADO", true, false, interactive: true, hint: "Clique para mostrar o código");
            lblMeta.Text = "PC: " + hostname + (pairedDevicesCount > 0 ? $" · {pairedDevicesCount} dispositivo(s) autorizado(s)" : "");
            lblError.Text = "";
            btnCopy.Text = "Copiar Código";
            btnCopy.Enabled = !string.IsNullOrEmpty(currentRawCode);
            btnUnlink.Visible = true;
            btnRevokeAll.Visible = pairedDevicesCount > 0;
        }

        private async Task TogglePairedCodeAsync()
        {
            if (busy || !isPaired) return;

            if (showingPairedCode)
            {
                ShowPairedState(currentHostname);
                return;
            }

            if (string.IsNullOrEmpty(currentRawCode) || expiresAtUtc <= DateTime.UtcNow)
            {
                await FetchCodeWithoutUnlinkingAsync();
                if (string.IsNullOrEmpty(currentRawCode)) return;
            }

            showingPairedCode = true;
            codeBox.SetState(FormatCode(currentRawCode), false, false, interactive: true, hint: "Clique para ocultar");
            btnCopy.Enabled = true;
            UpdateCountdownLabel();
            countdownTimer.Start();
            pollTimer.Start();
        }

        private async Task FetchCodeWithoutUnlinkingAsync()
        {
            if (!server.IsApiListening()) return;
            SetBusy(true);
            try
            {
                using var resp = await Http.PostAsync(BaseUrl + "/host/pairing/start", new StringContent("{}", Encoding.UTF8, "application/json"));
                using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
                var r = doc.RootElement;
                var code = GetStr(r, "code");
                var exp = GetStr(r, "expiresAt");
                if (!string.IsNullOrEmpty(code))
                {
                    currentRawCode = code;
                    expiresAtUtc = DateTime.TryParse(exp, null, System.Globalization.DateTimeStyles.RoundtripKind, out var parsed)
                        ? parsed.ToUniversalTime()
                        : DateTime.UtcNow.AddMinutes(10);
                }
            }
            catch (Exception ex)
            {
                lblError.Text = "Erro ao recuperar código: " + ex.Message;
            }
            SetBusy(false);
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
                btnCopy.Text = "Código copiado!";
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
            private static readonly Font CodeFont = new Font("Consolas", 32f, FontStyle.Bold, GraphicsUnit.Pixel);
            private static readonly Font BadgeFont = new Font("Segoe UI Semibold", 20f, FontStyle.Regular, GraphicsUnit.Pixel);
            private static readonly Font HintFont = new Font("Segoe UI", 11f, FontStyle.Regular, GraphicsUnit.Pixel);
            private string displayText = "··· - ···";
            private string hintText = "";
            private bool pairedStyle, errorStyle, isInteractive, hovered;

            public CodeDisplayBox()
            {
                DoubleBuffered = true;
                BackColor = Theme.Bg;
                MouseEnter += delegate { if (isInteractive) { hovered = true; Invalidate(); } };
                MouseLeave += delegate { if (hovered) { hovered = false; Invalidate(); } };
            }

            public void SetState(string text, bool isPaired, bool isError, bool interactive = false, string hint = "")
            {
                displayText = text ?? "";
                pairedStyle = isPaired;
                errorStyle = isError;
                isInteractive = interactive;
                hintText = hint ?? "";
                Cursor = isInteractive ? Cursors.Hand : Cursors.Default;
                Invalidate();
            }

            protected override void OnPaint(PaintEventArgs e)
            {
                Graphics g = e.Graphics;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
                g.ScaleTransform(Theme.Scale, Theme.Scale);

                float w = Width / Theme.Scale, h = Height / Theme.Scale;
                // Cores sólidas: código em areia (máximo contraste), vínculo concluído em jade, erro em vermelho
                Color fill = pairedStyle
                    ? (hovered ? Theme.Mix(Theme.Ok, Theme.Card, 0.24f) : Theme.OkSoft)
                    : (hovered && isInteractive ? Theme.Hover : Theme.Inset);
                Color border = pairedStyle
                    ? (hovered ? Theme.Ok : Theme.OkBorder)
                    : (errorStyle ? Theme.Mix(Theme.Danger, Theme.Bg, 0.55f) : (hovered && isInteractive ? Theme.Brand : Theme.BorderStrong));
                Color textCol = errorStyle ? Theme.DangerText : pairedStyle ? Theme.OkText : Theme.Text;

                Theme.FillRound(g, new RectangleF(0.5f, 0.5f, w - 1f, h - 1f), 12f, fill, border);
                float textHeight = string.IsNullOrEmpty(hintText) ? h : h - 18f;
                Theme.Draw(g, displayText, (pairedStyle || errorStyle) ? BadgeFont : CodeFont, textCol, new RectangleF(8, 2, w - 16, textHeight), StringAlignment.Center);

                if (!string.IsNullOrEmpty(hintText))
                {
                    Theme.Draw(g, hintText, HintFont, hovered ? Theme.TextSoft : Theme.Muted, new RectangleF(8, h - 24f, w - 16, 18f), StringAlignment.Center);
                }
            }
        }
    }
}
