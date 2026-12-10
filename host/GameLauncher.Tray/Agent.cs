using System;
using System.IO;
using System.Linq;
using System.Text;
using GameLauncher.Core.Services;
using Microsoft.Win32;

namespace GameLauncher
{
    /// <summary>Opções de linha de comando do agente (GameLauncher.exe).</summary>
    internal sealed class LaunchOptions
    {
        public bool Hidden { get; private set; }
        public bool OpenSettings { get; private set; }
        public AfterUpdateResult AfterUpdate { get; private set; }

        public static LaunchOptions Parse(string[] args)
        {
            return new LaunchOptions
            {
                Hidden = HasFlag(args, DesktopUpdateLaunch.HiddenFlag),
                OpenSettings = HasFlag(args, "--setup"),
                AfterUpdate = DesktopUpdateLaunch.ParseAfterUpdate(args)
            };
        }

        public static bool HasFlag(string[] args, string flag)
        {
            return args != null && args.Any(a => string.Equals(a, flag, StringComparison.OrdinalIgnoreCase));
        }
    }

    /// <summary>
    /// Log em arquivo do agente (%ProgramData%\GameLauncher\logs\agent.log), com rotação simples em 1 MB.
    /// Guarda o que aconteceu antes de uma atualização ou falha, quando o terminal da janela já não existe.
    /// Nunca lança exceção.
    /// </summary>
    internal static class AgentLog
    {
        private const long MaxBytes = 1024 * 1024;
        private static readonly object Gate = new object();
        private static readonly string LogPath = ResolvePath();

        public static string Directory => Path.GetDirectoryName(LogPath) ?? string.Empty;

        public static void Write(string level, string message)
        {
            if (string.IsNullOrEmpty(LogPath)) return;
            try
            {
                lock (Gate)
                {
                    System.IO.Directory.CreateDirectory(Directory);
                    var info = new FileInfo(LogPath);
                    if (info.Exists && info.Length > MaxBytes)
                        File.Copy(LogPath, Path.ChangeExtension(LogPath, ".old.log"), overwrite: true);
                    bool truncate = info.Exists && info.Length > MaxBytes;
                    using var writer = new StreamWriter(LogPath, append: !truncate, Encoding.UTF8);
                    writer.WriteLine($"{DateTime.Now:yyyy-MM-dd HH:mm:ss} [{level}] {message}");
                }
            }
            catch
            {
                // Log é auxiliar: nunca derruba o agente
            }
        }

        private static string ResolvePath()
        {
            try
            {
                return Path.Combine(new HostPaths().LogsDir, "agent.log");
            }
            catch
            {
                return string.Empty;
            }
        }
    }

    /// <summary>Preferências locais da janela (HKCU\Software\GameLauncher\Agent).</summary>
    internal static class TrayPreferences
    {
        private const string KeyPath = @"Software\GameLauncher\Agent";
        private const string MinimizeToTrayValue = "MinimizeToTray";

        public static bool LoadMinimizeToTray()
        {
            try
            {
                using var key = Registry.CurrentUser.OpenSubKey(KeyPath, false);
                return key?.GetValue(MinimizeToTrayValue) is not int value || value != 0; // padrão: ligado
            }
            catch
            {
                return true;
            }
        }

        public static void SaveMinimizeToTray(bool enabled)
        {
            try
            {
                using var key = Registry.CurrentUser.CreateSubKey(KeyPath, true);
                key?.SetValue(MinimizeToTrayValue, enabled ? 1 : 0, RegistryValueKind.DWord);
            }
            catch
            {
                // Sem persistência: vale só para esta sessão
            }
        }
    }
}
