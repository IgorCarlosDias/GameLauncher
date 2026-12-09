using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Win32;

namespace GameLauncher
{
    /// <summary>
    /// Identidade visual do SyncRemote PC no agente de bandeja: nome público e ícones oficiais
    /// embutidos no executável (app.ico multi-resolução e tray-dark/tray-light.ico, gerados por brand/generate.py).
    /// Nomes internos (serviço Windows, tarefa agendada, pastas de dados) não mudam aqui.
    /// </summary>
    internal static class BrandAssets
    {
        public const string ProductName = "SyncRemote PC";

        private const string ResourcePrefix = "SyncRemotePC.Brand.";

        private static Stream Open(string name)
        {
            return typeof(BrandAssets).Assembly.GetManifestResourceStream(ResourcePrefix + name);
        }

        /// <summary>Ícone principal (todas as resoluções), usado nas janelas.</summary>
        public static Icon AppIcon()
        {
            try
            {
                using (Stream s = Open("app.ico"))
                {
                    if (s != null) return new Icon(s);
                }
            }
            catch { }

            try { return Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            return SystemIcons.Application;
        }

        /// <summary>
        /// Ícone da bandeja no tamanho pequeno do sistema (16 a 40 px conforme o DPI).
        /// Barra de tarefas escura recebe o emblema em Areia; barra clara, o emblema em Grafite.
        /// </summary>
        public static Icon TrayIcon()
        {
            string name = IsLightTaskbar() ? "tray-light.ico" : "tray-dark.ico";
            try
            {
                using (Stream s = Open(name))
                {
                    if (s != null) return new Icon(s, SystemInformation.SmallIconSize);
                }
            }
            catch { }
            return AppIcon();
        }

        /// <summary>Emblema rasterizado para desenhar na barra de título.</summary>
        public static Bitmap MarkBitmap(int px)
        {
            try
            {
                using (Stream s = Open("app.ico"))
                {
                    if (s == null) return null;
                    using (var icon = new Icon(s, new Size(px, px)))
                        return icon.ToBitmap();
                }
            }
            catch
            {
                return null;
            }
        }

        /// <summary>Lê HKCU\...\Themes\Personalize\SystemUsesLightTheme (1 = barra de tarefas clara).</summary>
        public static bool IsLightTaskbar()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                {
                    object value = key?.GetValue("SystemUsesLightTheme");
                    return value is int v && v == 1;
                }
            }
            catch
            {
                return false;
            }
        }
    }
}
