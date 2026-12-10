using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using GameLauncher.Core.Services;

namespace GameLauncher
{
    internal static class Native
    {
        private const int WM_NCLBUTTONDOWN = 0xA1;
        private const int HTCAPTION = 2;

        [DllImport("user32.dll")] private static extern bool ReleaseCapture();
        [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
        [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
        [DllImport("gdi32.dll")] private static extern IntPtr CreateRoundRectRgn(int l, int t, int r, int b, int w, int h);
        [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr hObject);

        public static bool IsWin11
        {
            get { return Environment.OSVersion.Version.Build >= 22000; }
        }

        public static void EnableDpiAwareness()
        {
            try { SetProcessDPIAware(); } catch { }
        }

        public static void DragWindow(Control source)
        {
            Form form = source.FindForm();
            if (form == null) return;
            ReleaseCapture();
            SendMessage(form.Handle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
        }

        // Windows 11 aplica cantos arredondados e borda via DWM; Windows 10 usa região GDI.
        public static void StyleFramelessWindow(Form form, int radius)
        {
            try
            {
                if (IsWin11)
                {
                    int dark = 1, round = 2;
                    int borderColor = ToColorRef(Theme.Border);
                    DwmSetWindowAttribute(form.Handle, 20, ref dark, 4);
                    DwmSetWindowAttribute(form.Handle, 33, ref round, 4);
                    DwmSetWindowAttribute(form.Handle, 34, ref borderColor, 4);
                }
                else
                {
                    IntPtr hrgn = CreateRoundRectRgn(0, 0, form.Width + 1, form.Height + 1, radius * 2, radius * 2);
                    try { form.Region = Region.FromHrgn(hrgn); }
                    finally { DeleteObject(hrgn); }
                }
            }
            catch { }
        }

        private static int ToColorRef(Color c) => c.R | (c.G << 8) | (c.B << 16);
    }

    /// <summary>
    /// Identidade visual do SyncRemote PC: grafite #23272D (base), terracota #B84A32 (destaque da marca)
    /// e areia #F5F2EC (texto e ação principal). Cores semânticas foscas e sólidas, sem brilho neon:
    /// jade = serviço ativo/sucesso, âmbar = transição/aviso, vermelho = parar/erro.
    /// </summary>
    internal static class Theme
    {
        public static readonly float Scale = ReadScale();

        // Superfícies
        public static readonly Color Bg = Hex("#23272D");
        public static readonly Color Card = Hex("#2A2E35");
        public static readonly Color Inset = Hex("#1C1F24");
        public static readonly Color Console = Hex("#181B1F");
        public static readonly Color Hover = Hex("#31363E");
        public static readonly Color Pressed = Hex("#3A4049");
        public static readonly Color BorderSubtle = Hex("#30353C");
        public static readonly Color Border = Hex("#3A4048");
        public static readonly Color BorderStrong = Hex("#4E555F");

        // Texto em areia (contraste medido sobre o grafite)
        public static readonly Color Text = Hex("#F5F2EC");       // 13:1
        public static readonly Color TextSoft = Hex("#C8C3BA");   // 8.5:1
        public static readonly Color Muted = Hex("#ABA69D");      // 6:1
        public static readonly Color Faint = Hex("#9A958C");      // ≥ 4.5:1
        public static readonly Color DisabledText = Hex("#7D828A");
        public static readonly Color Idle = Hex("#5C626B");       // pontos e trilhos inativos (não é texto)

        // Ação principal: areia sólida com texto grafite
        public static readonly Color Primary = Hex("#F5F2EC");
        public static readonly Color PrimaryHover = Hex("#FBF9F5");
        public static readonly Color PrimaryPressed = Hex("#E3DDD2");
        public static readonly Color PrimaryInk = Hex("#23272D");

        // Destaque da marca: terracota
        public static readonly Color Brand = Hex("#B84A32");
        public static readonly Color BrandHover = Hex("#A34129");
        public static readonly Color BrandPressed = Hex("#8E3824");
        public static readonly Color BrandText = Hex("#E39A84");

        // Semânticas (foscas)
        public static readonly Color Ok = Hex("#2E9C6C");
        public static readonly Color OkText = Hex("#7CCCA6");
        public static readonly Color OkSoft = Mix(Ok, Card, 0.16f);
        public static readonly Color OkBorder = Mix(Ok, Card, 0.5f);
        public static readonly Color Warn = Hex("#C7722C");
        public static readonly Color WarnText = Hex("#E8AD7A");
        public static readonly Color WarnSoft = Mix(Warn, Card, 0.16f);
        public static readonly Color WarnBorder = Mix(Warn, Card, 0.5f);
        public static readonly Color Danger = Hex("#C03434");
        public static readonly Color DangerText = Hex("#E69090");
        public static readonly Color DangerSoft = Mix(Danger, Bg, 0.18f);

        // Tipografia: Inter quando instalada (identidade do app); senão Segoe UI, nativa e legível.
        private static readonly string[] InstalledFamilies = ReadInstalledFamilies();
        public static readonly Font Body = UiFont(13f, false);
        public static readonly Font BodyBold = UiFont(13f, true);
        public static readonly Font Title = UiFont(17f, true);
        public static readonly Font Small = UiFont(12f, false);
        public static readonly Font SmallBold = UiFont(12f, true);
        public static readonly Font TinyBold = UiFont(10.5f, true);
        public static readonly Font Mono = new Font("Consolas", 12f, FontStyle.Regular, GraphicsUnit.Pixel);
        public static readonly Font MonoAddress = new Font("Consolas", 14f, FontStyle.Regular, GraphicsUnit.Pixel);

        private static readonly StringFormat[] Formats =
        {
            MakeFormat(StringAlignment.Near),
            MakeFormat(StringAlignment.Center),
            MakeFormat(StringAlignment.Far)
        };

        public static int Px(int logical)
        {
            return (int)Math.Round(logical * Scale);
        }

        public static Rectangle Area(int x, int y, int w, int h)
        {
            return new Rectangle(Px(x), Px(y), Px(w), Px(h));
        }

        public static Color Alpha(Color color, int alpha)
        {
            return Color.FromArgb(alpha, color);
        }

        /// <summary>Mistura sólida (sem transparência) de <paramref name="top"/> sobre <paramref name="bottom"/>.</summary>
        public static Color Mix(Color top, Color bottom, float amount)
        {
            int Channel(int a, int b) => (int)Math.Round(a * amount + b * (1f - amount));
            return Color.FromArgb(Channel(top.R, bottom.R), Channel(top.G, bottom.G), Channel(top.B, bottom.B));
        }

        public static GraphicsPath RoundRect(RectangleF r, float radius)
        {
            radius = Math.Min(radius, Math.Min(r.Width, r.Height) / 2f);
            float d = radius * 2f;
            var path = new GraphicsPath();
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        public static void FillRound(Graphics g, RectangleF r, float radius, Color fill, Color border)
        {
            using (GraphicsPath path = RoundRect(r, radius))
            using (var brush = new SolidBrush(fill))
            using (var pen = new Pen(border))
            {
                g.FillPath(brush, path);
                g.DrawPath(pen, path);
            }
        }

        public static void StrokeRound(Graphics g, RectangleF r, float radius, Color color, float width)
        {
            using (GraphicsPath path = RoundRect(r, radius))
            using (var pen = new Pen(color, width))
                g.DrawPath(pen, path);
        }

        public static void Draw(Graphics g, string text, Font font, Color color, RectangleF bounds, StringAlignment align)
        {
            using (var brush = new SolidBrush(color))
                g.DrawString(text, font, brush, bounds, Formats[(int)align]);
        }

        public static float Measure(Graphics g, string text, Font font)
        {
            return g.MeasureString(text, font, PointF.Empty, StringFormat.GenericTypographic).Width;
        }

        private static Font UiFont(float px, bool semibold)
        {
            if (Has("Inter"))
            {
                if (semibold && Has("Inter SemiBold"))
                    return new Font("Inter SemiBold", px, FontStyle.Regular, GraphicsUnit.Pixel);
                return new Font("Inter", px, semibold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel);
            }
            return new Font(semibold ? "Segoe UI Semibold" : "Segoe UI", px, FontStyle.Regular, GraphicsUnit.Pixel);
        }

        private static bool Has(string family) =>
            InstalledFamilies.Any(f => string.Equals(f, family, StringComparison.OrdinalIgnoreCase));

        private static string[] ReadInstalledFamilies()
        {
            try
            {
                using (var fonts = new InstalledFontCollection())
                    return fonts.Families.Select(f => f.Name).ToArray();
            }
            catch
            {
                return Array.Empty<string>();
            }
        }

        private static float ReadScale()
        {
            using (Graphics g = Graphics.FromHwnd(IntPtr.Zero))
                return g.DpiX / 96f;
        }

        private static Color Hex(string html)
        {
            return ColorTranslator.FromHtml(html);
        }

        private static StringFormat MakeFormat(StringAlignment horizontal)
        {
            var format = (StringFormat)StringFormat.GenericTypographic.Clone();
            format.Alignment = horizontal;
            format.LineAlignment = StringAlignment.Center;
            format.Trimming = StringTrimming.EllipsisCharacter;
            format.FormatFlags |= StringFormatFlags.NoWrap;
            return format;
        }
    }

    internal enum IconGlyph { None, Play, Stop, Shield, Sliders, Phone }

    internal static class Icons
    {
        public static void Draw(Graphics g, IconGlyph glyph, float cx, float cy, Color color)
        {
            if (glyph == IconGlyph.None) return;

            using (var pen = new Pen(color, 1.45f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
            using (var brush = new SolidBrush(color))
            {
                switch (glyph)
                {
                    case IconGlyph.Play:
                        g.FillPolygon(brush, new[]
                        {
                            new PointF(cx - 3.5f, cy - 4.8f),
                            new PointF(cx + 4.8f, cy),
                            new PointF(cx - 3.5f, cy + 4.8f)
                        });
                        break;

                    case IconGlyph.Stop:
                        Theme.FillRound(g, new RectangleF(cx - 4.2f, cy - 4.2f, 8.4f, 8.4f), 1.8f, color, color);
                        break;

                    case IconGlyph.Shield:
                        g.DrawPolygon(pen, new[]
                        {
                            new PointF(cx, cy - 5.2f),
                            new PointF(cx + 4.6f, cy - 3.4f),
                            new PointF(cx + 4.0f, cy + 1.4f),
                            new PointF(cx, cy + 5.2f),
                            new PointF(cx - 4.0f, cy + 1.4f),
                            new PointF(cx - 4.6f, cy - 3.4f)
                        });
                        break;

                    case IconGlyph.Sliders:
                        g.DrawLine(pen, cx - 4.8f, cy - 2.6f, cx + 4.8f, cy - 2.6f);
                        g.DrawLine(pen, cx - 4.8f, cy + 2.6f, cx + 4.8f, cy + 2.6f);
                        g.FillEllipse(brush, cx + 0.6f, cy - 4.4f, 3.6f, 3.6f);
                        g.FillEllipse(brush, cx - 4.2f, cy + 0.8f, 3.6f, 3.6f);
                        break;

                    case IconGlyph.Phone:
                        using (GraphicsPath body = Theme.RoundRect(new RectangleF(cx - 3.8f, cy - 6f, 7.6f, 12f), 1.8f))
                            g.DrawPath(pen, body);
                        g.DrawLine(pen, cx - 1.2f, cy + 3.6f, cx + 1.2f, cy + 3.6f);
                        break;
                }
            }
        }
    }

    // Controle base com buffer duplo e sistema de coordenadas lógicas (96 DPI).
    internal abstract class BufferedControl : Control
    {
        protected BufferedControl()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            BackColor = Theme.Bg;
        }

        protected float LW { get { return Width / Theme.Scale; } }
        protected float LH { get { return Height / Theme.Scale; } }

        protected PointF ToLogical(Point p)
        {
            return new PointF(p.X / Theme.Scale, p.Y / Theme.Scale);
        }

        protected Graphics Begin(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.Clear(BackColor);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            g.ScaleTransform(Theme.Scale, Theme.Scale);
            return g;
        }
    }

    internal enum ButtonKind { Primary, Brand, Secondary, Utility, DangerOutline }

    /// <summary>Botão plano: navegável por Tab, acionado por Enter/Espaço e com anel de foco visível pelo teclado.</summary>
    internal sealed class FlatButton : BufferedControl
    {
        private bool hover;
        private bool pressed;

        public ButtonKind Kind { get; set; }
        public IconGlyph Glyph { get; set; }
        public bool Selected { get; set; }
        public Color? DotColor { get; set; }

        public FlatButton(string text, ButtonKind kind, IconGlyph glyph = IconGlyph.None)
        {
            SetStyle(ControlStyles.Selectable, true);
            Text = text;
            Kind = kind;
            Glyph = glyph;
            Font = Theme.BodyBold;
            Cursor = Cursors.Hand;
            TabStop = true;
            AccessibleRole = AccessibleRole.PushButton;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = Begin(e);
            ResolveColors(out Color fill, out Color border, out Color fore);

            float radius = Kind == ButtonKind.Utility ? 8f : 9f;
            Theme.FillRound(g, new RectangleF(0.5f, 0.5f, LW - 1, LH - 1), radius, fill, border);

            if (Focused && ShowFocusCues)
                Theme.StrokeRound(g, new RectangleF(2.5f, 2.5f, LW - 5f, LH - 5f), radius - 2f, Theme.BrandText, 1.6f);

            bool hasLead = Glyph != IconGlyph.None || DotColor.HasValue;
            if (!hasLead)
            {
                Theme.Draw(g, Text, Font, fore, new RectangleF(0, 0, LW, LH), StringAlignment.Center);
                return;
            }

            float textWidth = Theme.Measure(g, Text, Font);
            const float leadGap = 18f;
            float startX = Math.Max(10f, (LW - (textWidth + leadGap)) / 2f);

            if (DotColor.HasValue)
            {
                using (var brush = new SolidBrush(Enabled ? DotColor.Value : Theme.Idle))
                    g.FillEllipse(brush, startX, LH / 2f - 3.5f, 7f, 7f);
            }
            else
            {
                Icons.Draw(g, Glyph, startX + 4.5f, LH / 2f, fore);
            }

            Theme.Draw(g, Text, Font, fore, new RectangleF(startX + leadGap, 0, Math.Min(textWidth + 8f, LW - startX - leadGap - 4f), LH), StringAlignment.Near);
        }

        private void ResolveColors(out Color fill, out Color border, out Color fore)
        {
            if (!Enabled)
            {
                // Desativado: superfície sólida e texto apagado, sem transparência
                fill = Kind == ButtonKind.Utility || Kind == ButtonKind.DangerOutline ? Theme.Bg : Theme.Inset;
                border = Theme.BorderSubtle;
                fore = Theme.DisabledText;
                return;
            }

            switch (Kind)
            {
                case ButtonKind.Primary:
                    fill = pressed ? Theme.PrimaryPressed : hover ? Theme.PrimaryHover : Theme.Primary;
                    border = fill;
                    fore = Theme.PrimaryInk;
                    break;

                case ButtonKind.Brand:
                    fill = pressed ? Theme.BrandPressed : hover ? Theme.BrandHover : Theme.Brand;
                    border = fill;
                    fore = Theme.Text;
                    break;

                case ButtonKind.Secondary:
                    fill = pressed ? Theme.Pressed : hover ? Theme.Hover : Theme.Card;
                    border = hover ? Theme.BorderStrong : Theme.Border;
                    fore = Theme.Text;
                    break;

                case ButtonKind.DangerOutline:
                    fill = pressed ? Theme.Mix(Theme.Danger, Theme.Bg, 0.3f) : hover ? Theme.DangerSoft : Theme.Bg;
                    border = hover ? Theme.Danger : Theme.Mix(Theme.Danger, Theme.Bg, 0.55f);
                    fore = Theme.DangerText;
                    break;

                default:
                    fill = pressed ? Theme.Hover : hover ? Theme.Card : Theme.Bg;
                    border = Selected ? Theme.Brand : (hover ? Theme.BorderStrong : Theme.Border);
                    fore = (Selected || hover) ? Theme.Text : Theme.TextSoft;
                    break;
            }
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Space || e.KeyCode == Keys.Enter)
            {
                e.Handled = true;
                if (Enabled) OnClick(EventArgs.Empty);
            }
            base.OnKeyDown(e);
        }

        protected override bool IsInputKey(Keys keyData) => keyData == Keys.Enter || keyData == Keys.Space || base.IsInputKey(keyData);
        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }
        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; pressed = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) { pressed = true; Invalidate(); } base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { pressed = false; Invalidate(); base.OnMouseUp(e); }
        protected override void OnEnabledChanged(EventArgs e) { if (!Enabled) { hover = pressed = false; } Invalidate(); base.OnEnabledChanged(e); }
        protected override void OnTextChanged(EventArgs e) { AccessibleName = Text; Invalidate(); base.OnTextChanged(e); }
    }

    internal sealed class ToggleSwitch : BufferedControl
    {
        private bool isOn;
        private bool hover;

        public event EventHandler CheckedChanged;

        public bool Checked
        {
            get { return isOn; }
            set
            {
                if (isOn == value) return;
                isOn = value;
                AccessibleDescription = isOn ? "Ligado" : "Desligado";
                Invalidate();
                CheckedChanged?.Invoke(this, EventArgs.Empty);
            }
        }

        public ToggleSwitch()
        {
            SetStyle(ControlStyles.Selectable, true);
            Font = Theme.Small;
            Cursor = Cursors.Hand;
            TabStop = true;
            AccessibleRole = AccessibleRole.CheckButton;
        }

        protected override void OnClick(EventArgs e)
        {
            Focus();
            Checked = !Checked;
            base.OnClick(e);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Space)
            {
                e.Handled = true;
                Checked = !Checked;
            }
            base.OnKeyDown(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = Begin(e);
            float top = (LH - 20f) / 2f;
            var trackRect = new RectangleF(0.5f, top, 36f, 20f);
            Color track = isOn ? (hover ? Theme.BrandHover : Theme.Brand) : (hover ? Theme.Hover : Theme.Inset);
            Color trackBorder = isOn ? track : Theme.BorderStrong;
            Theme.FillRound(g, trackRect, 10f, track, trackBorder);

            if (Focused && ShowFocusCues)
                Theme.StrokeRound(g, new RectangleF(-1.5f, top - 2f, 40f, 24f), 12f, Theme.BrandText, 1.4f);

            float knobX = isOn ? trackRect.Right - 17f : trackRect.X + 3f;
            using (var brush = new SolidBrush(isOn ? Theme.Text : Theme.Muted))
                g.FillEllipse(brush, knobX, top + 3f, 14f, 14f);

            Theme.Draw(g, Text, Font, hover ? Theme.Text : Theme.TextSoft, new RectangleF(48f, 0, LW - 48f, LH), StringAlignment.Near);
        }

        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }
        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnTextChanged(EventArgs e) { AccessibleName = Text; Invalidate(); base.OnTextChanged(e); }
    }

    internal sealed class TitleBar : BufferedControl
    {
        private const int None = -1, Minimize = 0, Close = 1;
        private const float ButtonWidth = 46f;
        private int hot = None;

        public bool ShowMinimize { get; set; }
        public string Subtitle { get; set; }

        public event EventHandler MinimizeClicked;
        public event EventHandler CloseClicked;

        private static readonly Lazy<Bitmap> BrandMark = new Lazy<Bitmap>(() => BrandAssets.MarkBitmap(48));

        public TitleBar()
        {
            ShowMinimize = true;
            Text = BrandAssets.ProductName;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = Begin(e);

            var mark = new RectangleF(18f, LH / 2f - 9f, 18f, 18f);
            Bitmap emblem = BrandMark.Value;
            if (emblem != null)
            {
                InterpolationMode previousMode = g.InterpolationMode;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.DrawImage(emblem, mark);
                g.InterpolationMode = previousMode;
            }
            else
            {
                Theme.FillRound(g, mark, 4f, Theme.Brand, Theme.Brand);
            }

            float titleWidth = Theme.Measure(g, Text, Theme.BodyBold);
            Theme.Draw(g, Text, Theme.BodyBold, Theme.Text, new RectangleF(46f, 0, titleWidth + 8f, LH), StringAlignment.Near);

            if (!string.IsNullOrEmpty(Subtitle))
            {
                float captionArea = (ShowMinimize ? 2f : 1f) * ButtonWidth;
                Theme.Draw(g, Subtitle, Theme.Small, Theme.Faint,
                    new RectangleF(54f + titleWidth, 0, Math.Max(0f, LW - captionArea - titleWidth - 62f), LH), StringAlignment.Near);
            }

            if (ShowMinimize) DrawCaptionButton(g, Minimize, false);
            DrawCaptionButton(g, Close, true);

            using (var sep = new Pen(Theme.BorderSubtle))
                g.DrawLine(sep, 0, LH - 0.5f, LW, LH - 0.5f);
        }

        private void DrawCaptionButton(Graphics g, int index, bool isClose)
        {
            float rightOffset = isClose ? ButtonWidth : ButtonWidth * 2f;
            var rect = new RectangleF(LW - rightOffset, 0, ButtonWidth, LH - 1f);
            bool active = hot == index;
            if (active)
            {
                using (var brush = new SolidBrush(isClose ? Theme.Danger : Theme.Hover))
                    g.FillRectangle(brush, rect);
            }

            float cx = rect.X + rect.Width / 2f, cy = rect.Y + rect.Height / 2f;
            using (var pen = new Pen(active ? Theme.Text : Theme.TextSoft, 1.3f) { StartCap = LineCap.Round, EndCap = LineCap.Round })
            {
                if (isClose)
                {
                    g.DrawLine(pen, cx - 4.5f, cy - 4.5f, cx + 4.5f, cy + 4.5f);
                    g.DrawLine(pen, cx - 4.5f, cy + 4.5f, cx + 4.5f, cy - 4.5f);
                }
                else
                {
                    g.DrawLine(pen, cx - 5f, cy, cx + 5f, cy);
                }
            }
        }

        private int HitTest(Point location)
        {
            float x = ToLogical(location).X;
            if (x >= LW - ButtonWidth) return Close;
            if (ShowMinimize && x >= LW - ButtonWidth * 2f) return Minimize;
            return None;
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            int hit = HitTest(e.Location);
            if (hit != hot) { hot = hit; Invalidate(); }
            base.OnMouseMove(e);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            if (hot != None) { hot = None; Invalidate(); }
            base.OnMouseLeave(e);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left && HitTest(e.Location) == None)
                Native.DragWindow(this);
            base.OnMouseDown(e);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
            int hit = HitTest(e.Location);
            EventHandler handler = hit == Close ? CloseClicked : hit == Minimize ? MinimizeClicked : null;
            handler?.Invoke(this, EventArgs.Empty);
            base.OnMouseUp(e);
        }
    }

    /// <summary>Cartão de status: estado real do serviço, rede local, endereço do host e portas ativas.</summary>
    internal sealed class StatusCard : BufferedControl
    {
        private HostRunState state = HostRunState.Offline;
        private bool hasLan, apiUp, discoveryUp;
        private string address = "";
        private int apiPort, discoveryPort;

        public void SetState(HostRunState runState, string addr, bool lan, bool api, int apiTcpPort, bool discovery, int discoveryUdpPort)
        {
            if (state == runState && address == (addr ?? "") && hasLan == lan && apiUp == api && discoveryUp == discovery &&
                apiPort == apiTcpPort && discoveryPort == discoveryUdpPort)
                return; // nada mudou: evita repintar a cada consulta

            state = runState;
            address = addr ?? "";
            hasLan = lan;
            apiUp = api;
            apiPort = apiTcpPort;
            discoveryUp = discovery;
            discoveryPort = discoveryUdpPort;
            AccessibleName = TitleFor(state) + ". " + HintFor(out _, out _, out _);
            Invalidate();
        }

        private static string TitleFor(HostRunState s) => s switch
        {
            HostRunState.Online => "Servidor Online",
            HostRunState.Starting => "Iniciando serviço…",
            HostRunState.Stopping => "Parando serviço…",
            _ => "Servidor Offline"
        };

        private string HintFor(out Color fore, out Color fill, out Color border)
        {
            switch (state)
            {
                case HostRunState.Online when hasLan:
                    fore = Theme.OkText; fill = Theme.OkSoft; border = Theme.OkBorder;
                    return "Rede local ativa";
                case HostRunState.Online:
                    fore = Theme.WarnText; fill = Theme.WarnSoft; border = Theme.WarnBorder;
                    return "Sem rede local";
                case HostRunState.Starting:
                    fore = Theme.WarnText; fill = Theme.WarnSoft; border = Theme.WarnBorder;
                    return "Aguardando a API";
                case HostRunState.Stopping:
                    fore = Theme.WarnText; fill = Theme.WarnSoft; border = Theme.WarnBorder;
                    return "Encerrando";
                default:
                    fore = Theme.Muted; fill = Theme.Inset; border = Theme.Border;
                    return "Serviço parado";
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = Begin(e);
            Theme.FillRound(g, new RectangleF(0.5f, 0.5f, LW - 1f, LH - 1f), 12f, Theme.Card, Theme.Border);

            // Linha 1: indicador sólido + estado + rede
            Color dot = state == HostRunState.Online ? Theme.Ok
                : state == HostRunState.Offline ? Theme.Idle
                : Theme.Warn;
            const float cx = 26f, cy = 30f;
            using (var ring = new SolidBrush(Theme.Mix(dot, Theme.Card, 0.28f)))
                g.FillEllipse(ring, cx - 9f, cy - 9f, 18f, 18f);
            using (var core = new SolidBrush(dot))
                g.FillEllipse(core, cx - 5f, cy - 5f, 10f, 10f);

            Theme.Draw(g, TitleFor(state), Theme.Title, Theme.Text, new RectangleF(44f, 16f, LW - 200f, 28f), StringAlignment.Near);

            string hint = HintFor(out Color hintFore, out Color hintFill, out Color hintBorder);
            float hintWidth = Theme.Measure(g, hint, Theme.SmallBold) + 22f;
            var hintRect = new RectangleF(LW - 16f - hintWidth, 18f, hintWidth, 24f);
            Theme.FillRound(g, hintRect, 12f, hintFill, hintBorder);
            Theme.Draw(g, hint, Theme.SmallBold, hintFore, hintRect, StringAlignment.Center);

            // Linha 2: endereço do host (informativo)
            var addressBox = new RectangleF(16f, 56f, LW - 32f, 34f);
            Theme.FillRound(g, addressBox, 8f, Theme.Inset, Theme.BorderSubtle);
            Theme.Draw(g, "HOST", Theme.TinyBold, Theme.Faint,
                new RectangleF(addressBox.X + 12f, addressBox.Y, 44f, addressBox.Height), StringAlignment.Near);
            Theme.Draw(g, "http://" + address, Theme.MonoAddress, state == HostRunState.Online ? Theme.Text : Theme.Muted,
                new RectangleF(addressBox.X + 56f, addressBox.Y, addressBox.Width - 68f, addressBox.Height), StringAlignment.Near);

            // Linha 3: portas que o celular usa
            float x = 16f;
            x += DrawBadge(g, x, 100f, "API / WS", apiPort, apiUp) + 8f;
            DrawBadge(g, x, 100f, "Discovery UDP", discoveryPort, discoveryUp);
        }

        private static float DrawBadge(Graphics g, float x, float y, string service, int port, bool active)
        {
            string label = string.Format("{0}: {1}", service, active ? "Ativo" : "Inativo");
            string portTag = ":" + port;
            float labelWidth = Theme.Measure(g, label, Theme.SmallBold);
            float portWidth = Theme.Measure(g, portTag, Theme.Mono);
            float width = 24f + labelWidth + 6f + portWidth + 12f;

            Color fill = active ? Theme.OkSoft : Theme.Inset;
            Color border = active ? Theme.OkBorder : Theme.Border;
            Color dotColor = active ? Theme.Ok : Theme.Idle;
            Color labelColor = active ? Theme.OkText : Theme.TextSoft;

            Theme.FillRound(g, new RectangleF(x + 0.5f, y + 0.5f, width, 25f), 12.5f, fill, border);
            using (var dot = new SolidBrush(dotColor))
                g.FillEllipse(dot, x + 10f, y + 10f, 6f, 6f);

            Theme.Draw(g, label, Theme.SmallBold, labelColor,
                new RectangleF(x + 22f, y + 0.5f, labelWidth + 4f, 25f), StringAlignment.Near);
            Theme.Draw(g, portTag, Theme.Mono, Theme.Muted,
                new RectangleF(x + 25f + labelWidth, y + 0.5f, portWidth + 8f, 25f), StringAlignment.Near);

            return width;
        }
    }

    internal enum LogLevel { Info, Ok, Warn, Error }

    /// <summary>
    /// Terminal de eventos: quebra linhas longas, ancora no fim, rola com a roda do mouse,
    /// "Limpar" no cabeçalho e menu de contexto para copiar. Só é chamado na thread da interface.
    /// </summary>
    internal sealed class LogFeed : BufferedControl
    {
        private struct Entry
        {
            public string Time;
            public string Text;
            public LogLevel Level;
        }

        private const float HeaderHeight = 32f;
        private const float TextLeft = 92f;
        private const int MaxEntries = 300;
        private readonly List<Entry> entries = new List<Entry>();
        private readonly StringFormat wrapFormat;
        private RectangleF clearRect;
        private bool clearHover;
        private int scrollOffset; // quantos eventos mais recentes estão escondidos abaixo

        public event EventHandler Cleared;

        public int Count => entries.Count;

        public LogFeed()
        {
            wrapFormat = (StringFormat)StringFormat.GenericTypographic.Clone();
            wrapFormat.FormatFlags &= ~StringFormatFlags.NoWrap;
            wrapFormat.Trimming = StringTrimming.Word;
            wrapFormat.LineAlignment = StringAlignment.Near;

            AccessibleRole = AccessibleRole.List;
            AccessibleName = "Terminal de eventos";

            var menu = new ContextMenuStrip();
            menu.Items.Add("Copiar tudo", null, delegate { CopyAll(); });
            menu.Items.Add("Limpar", null, delegate { Clear(); });
            menu.Opening += (s, e) =>
            {
                foreach (ToolStripItem item in menu.Items) item.Enabled = entries.Count > 0;
            };
            ContextMenuStrip = menu;
        }

        public void Add(string text, LogLevel level)
        {
            entries.Add(new Entry { Time = DateTime.Now.ToString("HH:mm:ss"), Text = text ?? string.Empty, Level = level });
            if (entries.Count > MaxEntries) entries.RemoveRange(0, entries.Count - MaxEntries);
            scrollOffset = 0; // evento novo: volta para o fim
            Invalidate();
        }

        public void Clear()
        {
            if (entries.Count == 0) return;
            entries.Clear();
            scrollOffset = 0;
            clearHover = false;
            Cursor = Cursors.Default;
            Invalidate();
            Cleared?.Invoke(this, EventArgs.Empty);
        }

        public string ExportText()
        {
            var sb = new StringBuilder();
            foreach (Entry entry in entries)
                sb.Append(entry.Time).Append(" [").Append(entry.Level).Append("] ").AppendLine(entry.Text);
            return sb.ToString();
        }

        private void CopyAll()
        {
            if (entries.Count == 0) return;
            try { Clipboard.SetText(ExportText()); } catch { }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = Begin(e);
            Theme.FillRound(g, new RectangleF(0.5f, 0.5f, LW - 1f, LH - 1f), 10f, Theme.Console, Theme.Border);

            using (var sep = new Pen(Theme.BorderSubtle))
                g.DrawLine(sep, 1f, HeaderHeight, LW - 1f, HeaderHeight);

            Theme.Draw(g, "TERMINAL", Theme.TinyBold, Theme.Faint, new RectangleF(14f, 0f, 100f, HeaderHeight), StringAlignment.Near);
            if (scrollOffset > 0)
            {
                Theme.Draw(g, $"+{scrollOffset} abaixo", Theme.Small, Theme.WarnText,
                    new RectangleF(100f, 0f, LW - 190f, HeaderHeight), StringAlignment.Near);
            }

            // "Limpar": pílula no cabeçalho, apagada quando não há eventos
            clearRect = new RectangleF(LW - 70f, 6f, 60f, HeaderHeight - 12f);
            bool canClear = entries.Count > 0;
            Theme.FillRound(g, clearRect, 6f, clearHover && canClear ? Theme.Hover : Theme.Console,
                canClear ? (clearHover ? Theme.BorderStrong : Theme.Border) : Theme.BorderSubtle);
            Theme.Draw(g, "Limpar", Theme.SmallBold, canClear ? (clearHover ? Theme.Text : Theme.TextSoft) : Theme.DisabledText,
                clearRect, StringAlignment.Center);

            var body = new RectangleF(1f, HeaderHeight + 1f, LW - 2f, LH - HeaderHeight - 2f);
            if (entries.Count == 0)
            {
                Theme.Draw(g, "Nenhum evento registrado.", Theme.Small, Theme.Faint, body, StringAlignment.Center);
                return;
            }

            float textWidth = Math.Max(40f, LW - TextLeft - 14f);
            // Fonte em pixels lógicos: a altura já está no mesmo sistema de coordenadas do desenho
            float lineHeight = Theme.Mono.GetHeight(g);
            if (lineHeight <= 0f) lineHeight = 15f;
            float y = LH - 10f;
            float top = HeaderHeight + 6f;

            g.SetClip(body);
            for (int i = entries.Count - 1 - scrollOffset; i >= 0 && y > top; i--)
            {
                Entry entry = entries[i];
                SizeF size = g.MeasureString(entry.Text, Theme.Mono, (int)textWidth, wrapFormat);
                float height = Math.Max(lineHeight, size.Height) + 3f;
                y -= height;

                using (var timeBrush = new SolidBrush(Theme.Faint))
                    g.DrawString(entry.Time, Theme.Mono, timeBrush, new PointF(14f, y), StringFormat.GenericTypographic);
                using (var markBrush = new SolidBrush(AccentFor(entry.Level)))
                    g.DrawString("›", Theme.Mono, markBrush, new PointF(TextLeft - 12f, y), StringFormat.GenericTypographic);
                using (var textBrush = new SolidBrush(TextFor(entry.Level)))
                    g.DrawString(entry.Text, Theme.Mono, textBrush, new RectangleF(TextLeft, y, textWidth, height), wrapFormat);
            }
            g.ResetClip();
        }

        private static Color AccentFor(LogLevel level)
        {
            switch (level)
            {
                case LogLevel.Ok: return Theme.Ok;
                case LogLevel.Warn: return Theme.Warn;
                case LogLevel.Error: return Theme.Danger;
                default: return Theme.Idle;
            }
        }

        private static Color TextFor(LogLevel level)
        {
            switch (level)
            {
                case LogLevel.Ok: return Theme.OkText;
                case LogLevel.Warn: return Theme.WarnText;
                case LogLevel.Error: return Theme.DangerText;
                default: return Theme.TextSoft;
            }
        }

        protected override void OnMouseWheel(MouseEventArgs e)
        {
            int next = Math.Max(0, Math.Min(entries.Count - 1, scrollOffset + (e.Delta > 0 ? 1 : -1)));
            if (next != scrollOffset)
            {
                scrollOffset = next;
                Invalidate();
            }
            base.OnMouseWheel(e);
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            bool inside = entries.Count > 0 && clearRect.Contains(ToLogical(e.Location));
            if (inside != clearHover)
            {
                clearHover = inside;
                Cursor = inside ? Cursors.Hand : Cursors.Default;
                Invalidate();
            }
            base.OnMouseMove(e);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            if (clearHover) { clearHover = false; Cursor = Cursors.Default; Invalidate(); }
            base.OnMouseLeave(e);
        }

        protected override void OnMouseClick(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left && entries.Count > 0 && clearRect.Contains(ToLogical(e.Location)))
                Clear();
            base.OnMouseClick(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                wrapFormat.Dispose();
                ContextMenuStrip?.Dispose();
            }
            base.Dispose(disposing);
        }
    }

    internal sealed class InputBox : Panel
    {
        public readonly TextBox Box = new TextBox();

        public InputBox()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            BackColor = Theme.Bg;
            Height = Theme.Px(32);
            Padding = new Padding(Theme.Px(10), Theme.Px(7), Theme.Px(10), Theme.Px(5));

            Box.BorderStyle = BorderStyle.None;
            Box.BackColor = Theme.Inset;
            Box.ForeColor = Theme.Text;
            Box.Font = Theme.Body;
            Box.Dock = DockStyle.Fill;
            Box.Enter += delegate { Invalidate(); };
            Box.Leave += delegate { Invalidate(); };
            Controls.Add(Box);
        }

        public override string Text
        {
            get { return Box.Text; }
            set { Box.Text = value; }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.Clear(BackColor);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Color border = Box.Focused ? Theme.Brand : Theme.Border;
            Theme.FillRound(g, new RectangleF(0.5f, 0.5f, Width - 1, Height - 1), Theme.Px(7), Theme.Inset, border);
        }
    }
}
