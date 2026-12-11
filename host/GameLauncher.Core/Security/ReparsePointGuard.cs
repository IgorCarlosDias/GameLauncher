using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace GameLauncher.Core.Security;

/// <summary>
/// O serviço (LocalSystem) lê e grava pastas de save que o usuário controla. Junctions, links simbólicos e
/// hardlinks plantados nessas pastas transformariam o backup em leitura arbitrária e a restauração em
/// escrita arbitrária como SYSTEM (ex.: DLL em C:\Windows\System32). Estas verificações recusam qualquer
/// redirecionamento antes de cada leitura/escrita.
/// </summary>
public static class ReparsePointGuard
{
    /// <summary>True se o caminho, ou alguma pasta acima dele que exista, for junction/link simbólico.</summary>
    public static bool HasReparsePointInPath(string path)
    {
        if (string.IsNullOrWhiteSpace(path)) return true;
        string? current;
        try { current = Path.GetFullPath(path); }
        catch { return true; }

        while (!string.IsNullOrEmpty(current))
        {
            try
            {
                var attrs = File.GetAttributes(current);
                if ((attrs & FileAttributes.ReparsePoint) != 0) return true;
            }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
            catch { return true; }

            var parent = Path.GetDirectoryName(current);
            if (string.Equals(parent, current, StringComparison.OrdinalIgnoreCase)) break;
            current = parent;
        }
        return false;
    }

    /// <summary>True para hardlinks (mais de um nome para o mesmo arquivo) ou se não der para conferir.</summary>
    public static bool IsHardLinked(string filePath)
    {
        try
        {
            using var handle = File.OpenHandle(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return !GetFileInformationByHandle(handle, out var info) || info.NumberOfLinks > 1;
        }
        catch
        {
            return true;
        }
    }

    /// <summary>Enumeração recursiva que não entra em junctions e ignora links e hardlinks.</summary>
    public static IEnumerable<string> EnumerateRegularFiles(string root)
    {
        var options = new EnumerationOptions
        {
            RecurseSubdirectories = true,
            IgnoreInaccessible = true,
            AttributesToSkip = FileAttributes.ReparsePoint | FileAttributes.Device | FileAttributes.Offline
        };
        foreach (var file in Directory.EnumerateFiles(root, "*", options))
        {
            if (IsHardLinked(file)) continue;
            yield return file;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BY_HANDLE_FILE_INFORMATION
    {
        public uint FileAttributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastAccessTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWriteTime;
        public uint VolumeSerialNumber;
        public uint FileSizeHigh;
        public uint FileSizeLow;
        public uint NumberOfLinks;
        public uint FileIndexHigh;
        public uint FileIndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out BY_HANDLE_FILE_INFORMATION info);
}
