using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Serialization;
using Microsoft.Win32;

namespace GameLauncher.Core.Services;

public sealed record VolumeState(
    [property: JsonPropertyName("volume")] int Volume,
    [property: JsonPropertyName("muted")] bool Muted
);

public sealed record AudioDeviceInfo(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("isDefault")] bool IsDefault
);

public sealed record DisplayState(
    [property: JsonPropertyName("mode")] string Mode,
    [property: JsonPropertyName("label")] string Label
);

/// <summary>Estado do foco de digitação no PC (caixa de texto com cursor/caret ativo na janela em primeiro plano).</summary>
public sealed record TextFocusState(
    [property: JsonPropertyName("focused")] bool Focused,
    [property: JsonPropertyName("token")] long Token
);

public sealed record ShortcutInfo(
    [property: JsonPropertyName("target")] string Target,
    [property: JsonPropertyName("args")] string Args,
    [property: JsonPropertyName("workingDir")] string WorkingDir,
    [property: JsonPropertyName("icon")] string Icon
);

public sealed record SystemStatsSnapshot(
    [property: JsonPropertyName("cpuPercent")] int CpuPercent,
    [property: JsonPropertyName("ramPercent")] int RamPercent,
    [property: JsonPropertyName("ramUsedGB")] string RamUsedGB,
    [property: JsonPropertyName("ramTotalGB")] string RamTotalGB,
    [property: JsonPropertyName("uptimeHours")] string UptimeHours,
    [property: JsonPropertyName("hostname")] string Hostname
);

/// <summary>
/// Controle nativo Win32/COM em memória (substitui 100% o antigo syscontrol.exe):
/// CoreAudio volume/dispositivos, DisplayConfig, SendInput/mouse/teclado, .lnk, ícones,
/// telemetria CPU/RAM (GetSystemTimes + GlobalMemoryStatusEx), launch e encerramento seguro.
/// </summary>
public sealed class NativeSystemControl : IDisposable
{
    public static readonly HashSet<string> ProtectedSystemExes = new(StringComparer.OrdinalIgnoreCase)
    {
        "explorer.exe", "svchost.exe", "csrss.exe", "winlogon.exe", "lsass.exe",
        "services.exe", "smss.exe", "dwm.exe", "msmpeng.exe", "node.exe",
        "gamelauncher.exe", "gamelauncher.service.exe", "system", "idle", "wininit.exe"
    };

    private static readonly Guid SelfEventContext = new("7A91C3E2-4B5D-4F8E-9A1C-2D3E4F5A6B7C");

    // ===== CoreAudio COM Definitions =====
    private enum EDataFlow { eRender = 0, eCapture = 1, eAll = 2 }
    private enum ERole { eConsole = 0, eMultimedia = 1, eCommunications = 2 }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROPERTYKEY
    {
        public Guid fmtid;
        public uint pid;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROPVARIANT
    {
        public ushort vt;
        public ushort wReserved1;
        public ushort wReserved2;
        public ushort wReserved3;
        public IntPtr p;
        public int p2;

        public string? GetStringValue()
            => vt == 31 && p != IntPtr.Zero ? Marshal.PtrToStringUni(p) : null;
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumeratorComObject { }

    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(EDataFlow dataFlow, uint dwStateMask, out IMMDeviceCollection ppDevices);
        int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice ppEndpoint);
        int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IMMDevice ppDevice);
    }

    [Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceCollection
    {
        int GetCount(out uint pcDevices);
        int Item(uint nDevice, out IMMDevice ppDevice);
    }

    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        int Activate(ref Guid iid, uint dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
        int OpenPropertyStore(uint stgmAccess, out IPropertyStore ppProperties);
        int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
        int GetState(out uint pdwState);
    }

    [Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        int GetCount(out uint cProps);
        int GetAt(uint iProp, out PROPERTYKEY pkey);
        int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
    }

    [Guid("657804FA-D6AD-4496-8A60-352752AF4F89"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioEndpointVolumeCallback
    {
        [PreserveSig]
        int OnNotify(IntPtr pNotifyData);
    }

    [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioEndpointVolume
    {
        int RegisterControlChangeNotify([MarshalAs(UnmanagedType.Interface)] IAudioEndpointVolumeCallback pNotify);
        int UnregisterControlChangeNotify([MarshalAs(UnmanagedType.Interface)] IAudioEndpointVolumeCallback pNotify);
        int GetChannelCount(out uint pnChannelCount);
        int SetMasterVolumeLevel(float fLevelDB, ref Guid pguidEventContext);
        int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);
        int GetMasterVolumeLevel(out float pfLevelDB);
        int GetMasterVolumeLevelScalar(out float pfLevel);
        int SetChannelVolumeLevel(uint nChannel, float fLevelDB, ref Guid pguidEventContext);
        int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, ref Guid pguidEventContext);
        int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
        int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
        int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);
        int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
    }

    [ComImport, Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")]
    private class PolicyConfigClientComObject { }

    [Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPolicyConfig
    {
        int GetMixFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr ppFormat);
        int GetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bDefault, IntPtr ppFormat);
        int ResetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName);
        int SetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr pEndpointFormat, IntPtr MixFormat);
        int GetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bDefault, IntPtr pmftDefaultPeriod, IntPtr pmftMinimumPeriod);
        int SetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr pmftPeriod);
        int GetShareMode([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr pMode);
        int SetShareMode([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr mode);
        int GetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bFxStore, IntPtr key, IntPtr pv);
        int SetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bFxStore, IntPtr key, IntPtr pv);
        int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, ERole role);
        int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bVisible);
    }

    private sealed class VolumeCallbackHandler : IAudioEndpointVolumeCallback
    {
        private readonly AutoResetEvent _signal;
        public volatile int LastVolume = -1;
        public volatile bool LastMuted;
        public volatile bool LastIsExternal = true;
        public volatile bool HasNotification;

        public VolumeCallbackHandler(AutoResetEvent signal) => _signal = signal;

        public int OnNotify(IntPtr pNotifyData)
        {
            try
            {
                if (pNotifyData != IntPtr.Zero)
                {
                    var guidBytes = new byte[16];
                    Marshal.Copy(pNotifyData, guidBytes, 0, 16);
                    var ctx = new Guid(guidBytes);
                    bool muted = Marshal.ReadInt32(pNotifyData, 16) != 0;
                    var floatBytes = new byte[4];
                    Marshal.Copy(IntPtr.Add(pNotifyData, 20), floatBytes, 0, 4);
                    float level = BitConverter.ToSingle(floatBytes, 0);
                    int pct = Math.Clamp((int)Math.Round(level * 100.0f), 0, 100);

                    LastVolume = pct;
                    LastMuted = muted;
                    LastIsExternal = ctx != SelfEventContext;
                    HasNotification = true;
                    _signal.Set();
                }
            }
            catch { }
            return 0;
        }
    }

    private static readonly HashSet<string> EditableWindowClasses = new(StringComparer.OrdinalIgnoreCase)
    {
        "Edit", "RichEdit", "RichEdit20A", "RichEdit20W", "RICHEDIT50W", "RichEditD2DPT",
        "WindowsForms10.EDIT", "WindowsForms10.RichEdit20W", "Scintilla"
    };

    /// <summary>
    /// Detecta se a janela em primeiro plano está com uma caixa de texto focada, usando o caret do sistema
    /// (GetGUIThreadInfo) e, como apoio, a classe da janela com foco (Edit/RichEdit…).
    /// Precisa rodar na sessão do usuário (no serviço em Session 0 é feito via agente de sessão).
    /// </summary>
    public TextFocusState GetTextInputFocus()
    {
        try
        {
            var fg = GetForegroundWindow();
            if (fg == IntPtr.Zero) return new TextFocusState(false, 0);
            uint tid = GetWindowThreadProcessId(fg, out _);
            if (tid == 0) return new TextFocusState(false, 0);

            var info = new GUITHREADINFO { cbSize = (uint)Marshal.SizeOf<GUITHREADINFO>() };
            if (!GetGUIThreadInfo(tid, ref info)) return new TextFocusState(false, 0);

            bool hasCaret = info.hwndCaret != IntPtr.Zero || (info.flags & GUI_CARETBLINKING) != 0;
            bool editableClass = false;
            if (!hasCaret && info.hwndFocus != IntPtr.Zero)
            {
                var sb = new StringBuilder(128);
                if (GetClassNameW(info.hwndFocus, sb, sb.Capacity) > 0)
                {
                    var cls = sb.ToString();
                    editableClass = EditableWindowClasses.Contains(cls) ||
                                    cls.StartsWith("WindowsForms10.EDIT", StringComparison.OrdinalIgnoreCase) ||
                                    cls.StartsWith("RichEdit", StringComparison.OrdinalIgnoreCase);
                }
            }

            bool focused = hasCaret || editableClass;
            var tokenHandle = info.hwndCaret != IntPtr.Zero ? info.hwndCaret : info.hwndFocus;
            return new TextFocusState(focused, focused ? tokenHandle.ToInt64() : 0);
        }
        catch
        {
            return new TextFocusState(false, 0);
        }
    }

    // ===== Win32 P/Invoke =====
    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct GUITHREADINFO
    {
        public uint cbSize;
        public uint flags;
        public IntPtr hwndActive;
        public IntPtr hwndFocus;
        public IntPtr hwndCapture;
        public IntPtr hwndMenuOwner;
        public IntPtr hwndMoveSize;
        public IntPtr hwndCaret;
        public RECT rcCaret;
    }

    private const uint GUI_CARETBLINKING = 0x00000001;
    [DllImport("user32.dll", SetLastError = true)] private static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO lpgui);

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public INPUTUNION u;
    }

    [StructLayout(LayoutKind.Explicit, Size = 32)]
    private struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFOW
    {
        public int cb;
        public string? lpReserved;
        public string? lpDesktop;
        public string? lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MEMORYSTATUSEX
    {
        public uint dwLength;
        public uint dwMemoryLoad;
        public ulong ullTotalPhys;
        public ulong ullAvailPhys;
        public ulong ullTotalPageFile;
        public ulong ullAvailPageFile;
        public ulong ullTotalVirtual;
        public ulong ullAvailVirtual;
        public ulong ullAvailExtendedVirtual;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FILETIME
    {
        public uint dwLowDateTime;
        public uint dwHighDateTime;
        public ulong ToUInt64() => ((ulong)dwHighDateTime << 32) | dwLowDateTime;
    }

    [DllImport("user32.dll")] private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, int dwExtraInfo);
    [DllImport("user32.dll")] private static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, int dwExtraInfo);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int nIndex);
    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] private static extern uint MapVirtualKey(uint uCode, uint uMapType);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll")] private static extern IntPtr PostMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern uint PrivateExtractIcons(string szFileName, int nIconIndex, int cxIcon, int cyIcon, IntPtr[] phicon, uint[] piconid, uint nIcons, uint flags);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool DestroyIcon(IntPtr hIcon);
    [DllImport("powrprof.dll", SetLastError = true)] private static extern bool SetSuspendState(bool hibernate, bool forceCritical, bool disableWakeEvent);
    [DllImport("user32.dll")] private static extern int GetDisplayConfigBufferSizes(uint flags, out uint numPathArrayElements, out uint numModeInfoArrayElements);
    [DllImport("user32.dll")] private static extern int QueryDisplayConfig(uint flags, ref uint numPathArrayElements, IntPtr pathArray, ref uint numModeInfoArrayElements, IntPtr modeInfoArray, out uint currentTopologyId);
    [DllImport("user32.dll")] private static extern int SetDisplayConfig(uint numPathArrayElements, IntPtr pathArray, uint numModeInfoArrayElements, IntPtr modeInfoArray, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessW(string? lpApplicationName, string lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string? lpCurrentDirectory, ref STARTUPINFOW lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CloseHandle(IntPtr hObject);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetSystemTimes(out FILETIME lpIdleTime, out FILETIME lpKernelTime, out FILETIME lpUserTime);

    private const uint QDC_DATABASE_CURRENT = 0x00000004;
    private const uint SDC_APPLY = 0x00000080;
    private const uint SDC_TOPOLOGY_INTERNAL = 0x00000001;
    private const uint SDC_TOPOLOGY_CLONE = 0x00000002;
    private const uint SDC_TOPOLOGY_EXTEND = 0x00000004;
    private const uint SDC_TOPOLOGY_EXTERNAL = 0x00000008;

    private const byte VK_BACK = 0x08, VK_TAB = 0x09, VK_RETURN = 0x0D, VK_MENU = 0x12, VK_ESCAPE = 0x1B, VK_SPACE = 0x20;
    private const byte VK_LEFT = 0x25, VK_UP = 0x26, VK_RIGHT = 0x27, VK_DOWN = 0x28, VK_LWIN = 0x5B, VK_F4 = 0x73;
    private const byte VK_MEDIA_NEXT_TRACK = 0xB0, VK_MEDIA_PREV_TRACK = 0xB1, VK_MEDIA_PLAY_PAUSE = 0xB3;
    private const uint KEYEVENTF_EXTENDEDKEY = 0x0001, KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;
    private const uint MOUSEEVENTF_MOVE = 0x0001, MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010, MOUSEEVENTF_WHEEL = 0x0800, MOUSEEVENTF_ABSOLUTE = 0x8000;
    private const uint WM_CLOSE = 0x0010, INPUT_KEYBOARD = 1;

    private ulong _prevIdleTime, _prevKernelTime, _prevUserTime;
    private bool _hasPrevCpuSample;
    private int _lastCpuPercent;
    private readonly object _cpuLock = new();
    // Endpoint de áudio em cache POR THREAD: objetos COM criados numa thread (ex.: a thread STA da
    // interface) e usados em outra (threads do pipe de IPC) podem falhar de forma intermitente.
    // Com falha, GetVolume devolvia 50%/sem mudo e o toggle de mudo perdia a sincronia.
    // A "geração" invalida o cache de todas as threads de uma vez (troca de dispositivo, erro COM).
    [ThreadStatic] private static IAudioEndpointVolume? t_audioEndpoint;
    [ThreadStatic] private static int t_audioEndpointGeneration;
    private static int s_audioEndpointGeneration;

    // Último estado de áudio lido/aplicado com sucesso, usado quando o COM falha
    private VolumeState _lastKnownVolume = new(50, false);

    private CancellationTokenSource? _volumeWatcherCts;
    private Thread? _volumeWatcherThread;

    public event Action<int, bool, string, bool>? VolumeChanged;

    // ===== Audio =====
    private IAudioEndpointVolume GetAudioEndpointVolume()
    {
        int generation = Volatile.Read(ref s_audioEndpointGeneration);
        if (t_audioEndpoint is not null && t_audioEndpointGeneration == generation)
            return t_audioEndpoint;

        var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
        enumerator.GetDefaultAudioEndpoint(EDataFlow.eRender, ERole.eMultimedia, out var dev);
        var iid = typeof(IAudioEndpointVolume).GUID;
        dev.Activate(ref iid, 23, IntPtr.Zero, out var obj);
        t_audioEndpoint = (IAudioEndpointVolume)obj;
        t_audioEndpointGeneration = generation;
        return t_audioEndpoint;
    }

    private static void InvalidateAudioCache()
    {
        Interlocked.Increment(ref s_audioEndpointGeneration);
        t_audioEndpoint = null;
    }

    private VolumeState Remember(VolumeState state)
    {
        _lastKnownVolume = state;
        return state;
    }

    /// <summary>Último estado de áudio conhecido (sem tocar no COM).</summary>
    public VolumeState LastKnownVolume => _lastKnownVolume;

    public VolumeState GetVolume()
    {
        try
        {
            var vol = GetAudioEndpointVolume();
            vol.GetMasterVolumeLevelScalar(out float level);
            vol.GetMute(out bool muted);
            return Remember(new VolumeState(Math.Clamp((int)Math.Round(level * 100f), 0, 100), muted));
        }
        catch
        {
            InvalidateAudioCache();
        }

        // Segunda tentativa com endpoint novo; se ainda falhar, devolve o último estado conhecido
        // (antes devolvia 50%/sem mudo, o que fazia o toggle de mudo calcular o alvo errado)
        try
        {
            var vol = GetAudioEndpointVolume();
            vol.GetMasterVolumeLevelScalar(out float level);
            vol.GetMute(out bool muted);
            return Remember(new VolumeState(Math.Clamp((int)Math.Round(level * 100f), 0, 100), muted));
        }
        catch
        {
            InvalidateAudioCache();
            return _lastKnownVolume;
        }
    }

    public VolumeState SetVolume(int pct)
    {
        pct = Math.Clamp(pct, 0, 100);
        try
        {
            var vol = GetAudioEndpointVolume();
            var ctx = SelfEventContext;
            vol.SetMasterVolumeLevelScalar(pct / 100f, ref ctx);
            if (pct > 0) vol.SetMute(false, ref ctx);
            // Reporta o mudo real (antes reportava "mudo" sempre que o volume era 0)
            bool mutedNow = pct == 0;
            try { vol.GetMute(out mutedNow); } catch { }
            return Remember(new VolumeState(pct, mutedNow));
        }
        catch
        {
            InvalidateAudioCache();
            try
            {
                var vol = GetAudioEndpointVolume();
                var ctx = SelfEventContext;
                vol.SetMasterVolumeLevelScalar(pct / 100f, ref ctx);
                if (pct > 0) vol.SetMute(false, ref ctx);
            }
            catch { }
            return new VolumeState(pct, pct == 0);
        }
    }

    public VolumeState AdjustVolumeRelative(int deltaPct)
    {
        for (int attempt = 0; attempt < 2; attempt++)
        {
            try
            {
                var cur = GetVolume();
                int next = Math.Clamp(cur.Volume + deltaPct, 0, 100);
                var vol = GetAudioEndpointVolume();
                var ctx = SelfEventContext;
                vol.SetMasterVolumeLevelScalar(next / 100f, ref ctx);
                if (deltaPct > 0) vol.SetMute(false, ref ctx);
                return Remember(new VolumeState(next, deltaPct > 0 ? false : cur.Muted));
            }
            catch
            {
                InvalidateAudioCache();
            }
        }
        return _lastKnownVolume;
    }

    /// <summary>
    /// Define o mudo para um estado explícito. Idempotente: repetir a chamada
    /// (ex.: fallback após timeout do IPC) não desfaz a ação, ao contrário do toggle.
    /// </summary>
    public VolumeState SetMute(bool muted)
    {
        for (int attempt = 0; attempt < 2; attempt++)
        {
            try
            {
                var vol = GetAudioEndpointVolume();
                var ctx = SelfEventContext;
                vol.SetMute(muted, ref ctx);
                vol.GetMasterVolumeLevelScalar(out float level);
                return Remember(new VolumeState(Math.Clamp((int)Math.Round(level * 100f), 0, 100), muted));
            }
            catch
            {
                InvalidateAudioCache();
            }
        }
        // Fallback via tecla de hardware só quando o estado atual difere do desejado.
        // A tecla leva o PC ao estado pedido, então é esse estado que reportamos ao app.
        var cur = GetVolume();
        if (cur.Muted != muted) PressKey(0xAD, true);
        return Remember(new VolumeState(cur.Volume, muted));
    }

    public VolumeState ToggleMute()
    {
        for (int attempt = 0; attempt < 2; attempt++)
        {
            try
            {
                var vol = GetAudioEndpointVolume();
                vol.GetMute(out bool muted);
                var ctx = SelfEventContext;
                bool nextMuted = !muted;
                vol.SetMute(nextMuted, ref ctx);
                vol.GetMasterVolumeLevelScalar(out float level);
                return Remember(new VolumeState(Math.Clamp((int)Math.Round(level * 100f), 0, 100), nextMuted));
            }
            catch
            {
                InvalidateAudioCache();
            }
        }
        // Fallback via tecla de hardware VK_VOLUME_MUTE se COM falhar: a tecla inverte o mudo
        var last = _lastKnownVolume;
        PressKey(0xAD, true);
        return Remember(new VolumeState(last.Volume, !last.Muted));
    }

    public List<AudioDeviceInfo> ListAudioDevices()
    {
        var result = new List<AudioDeviceInfo>();
        try
        {
            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
            string defaultId = string.Empty;
            try
            {
                enumerator.GetDefaultAudioEndpoint(EDataFlow.eRender, ERole.eMultimedia, out var defDev);
                defDev?.GetId(out defaultId);
            }
            catch { }

            enumerator.EnumAudioEndpoints(EDataFlow.eRender, 1 /* ACTIVE */, out var collection);
            collection.GetCount(out uint count);

            var friendlyKey = new PROPERTYKEY
            {
                fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"),
                pid = 14
            };

            for (uint i = 0; i < count; i++)
            {
                collection.Item(i, out var dev);
                dev.GetId(out var id);
                dev.OpenPropertyStore(0, out var props);
                props.GetValue(ref friendlyKey, out var pv);
                var name = pv.GetStringValue() ?? $"Dispositivo {i + 1}";
                result.Add(new AudioDeviceInfo(id, name, string.Equals(id, defaultId, StringComparison.Ordinal)));
            }
        }
        catch { }
        return result;
    }

    public bool SetDefaultAudioDevice(string deviceId)
    {
        try
        {
            var policy = (IPolicyConfig)new PolicyConfigClientComObject();
            policy.SetDefaultEndpoint(deviceId, ERole.eConsole);
            policy.SetDefaultEndpoint(deviceId, ERole.eMultimedia);
            policy.SetDefaultEndpoint(deviceId, ERole.eCommunications);
            InvalidateAudioCache();
            return true;
        }
        catch
        {
            return false;
        }
    }

    public void StartVolumeWatcher()
    {
        if (_volumeWatcherThread is not null) return;
        _volumeWatcherCts = new CancellationTokenSource();
        var ct = _volumeWatcherCts.Token;

        _volumeWatcherThread = new Thread(() => VolumeWatchLoop(ct))
        {
            IsBackground = true,
            Name = "GameLauncher.VolumeWatcher"
        };
        _volumeWatcherThread.SetApartmentState(ApartmentState.MTA);
        _volumeWatcherThread.Start();
    }

    private void VolumeWatchLoop(CancellationToken ct)
    {
        using var signal = new AutoResetEvent(false);
        var handler = new VolumeCallbackHandler(signal);
        IMMDeviceEnumerator? enumerator = null;
        IAudioEndpointVolume? currentVol = null;
        string currentDeviceId = string.Empty;
        int lastVol = -1;
        bool lastMuted = false;

        while (!ct.IsCancellationRequested)
        {
            try
            {
                enumerator ??= (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
                string devId = string.Empty;
                IMMDevice? defDev = null;
                try
                {
                    enumerator.GetDefaultAudioEndpoint(EDataFlow.eRender, ERole.eMultimedia, out defDev);
                    defDev?.GetId(out devId);
                }
                catch { }

                bool deviceChanged = false;
                if (!string.IsNullOrEmpty(devId) && devId != currentDeviceId && defDev is not null)
                {
                    if (currentVol is not null)
                    {
                        try { currentVol.UnregisterControlChangeNotify(handler); } catch { }
                    }
                    var iid = typeof(IAudioEndpointVolume).GUID;
                    defDev.Activate(ref iid, 23, IntPtr.Zero, out var o);
                    currentVol = (IAudioEndpointVolume)o;
                    currentVol.RegisterControlChangeNotify(handler);
                    currentDeviceId = devId;
                    deviceChanged = true;
                }

                if (currentVol is not null)
                {
                    int pctNow;
                    bool mutedNow;
                    bool isExternal = true;

                    if (handler.HasNotification)
                    {
                        handler.HasNotification = false;
                        pctNow = handler.LastVolume;
                        mutedNow = handler.LastMuted;
                        isExternal = handler.LastIsExternal;
                    }
                    else
                    {
                        currentVol.GetMasterVolumeLevelScalar(out float lvl);
                        currentVol.GetMute(out mutedNow);
                        pctNow = Math.Clamp((int)Math.Round(lvl * 100f), 0, 100);
                    }

                    if (deviceChanged || pctNow != lastVol || mutedNow != lastMuted)
                    {
                        lastVol = pctNow;
                        lastMuted = mutedNow;
                        VolumeChanged?.Invoke(pctNow, mutedNow, isExternal ? "external" : "internal", deviceChanged);
                    }
                }
            }
            catch
            {
                Thread.Sleep(500);
            }

            // Mudanças de volume/mudo acordam a thread na hora via callback (signal.Set). O timeout só serve
            // para notar troca do dispositivo padrão, então 1 s basta (antes 250 ms = 4 acordadas/s com COM).
            signal.WaitOne(1000);
        }

        if (currentVol is not null)
        {
            try { currentVol.UnregisterControlChangeNotify(handler); } catch { }
        }
    }

    // ===== Display =====
    public DisplayState GetDisplayState()
    {
        string mode = "unknown";
        try
        {
            int r1 = GetDisplayConfigBufferSizes(QDC_DATABASE_CURRENT, out uint numPath, out uint numMode);
            if (r1 == 0 && numPath > 0)
            {
                IntPtr pPaths = Marshal.AllocHGlobal((int)numPath * 72);
                IntPtr pModes = Marshal.AllocHGlobal((int)numMode * 64);
                try
                {
                    int r2 = QueryDisplayConfig(QDC_DATABASE_CURRENT, ref numPath, pPaths, ref numMode, pModes, out uint top);
                    if (r2 == 0)
                    {
                        mode = top switch
                        {
                            1 => "internal",
                            8 => "external",
                            4 => "extend",
                            2 => "clone",
                            _ => "unknown"
                        };
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(pPaths);
                    Marshal.FreeHGlobal(pModes);
                }
            }
        }
        catch { }

        return new DisplayState(mode, GetDisplayLabel(mode));
    }

    public DisplayState SetDisplayMode(string target)
    {
        var safe = (target ?? "internal").Trim().ToLowerInvariant();
        if (safe == "toggle")
        {
            var cur = GetDisplayState().Mode;
            safe = cur == "external" ? "internal" : "external";
        }
        if (safe == "pc") safe = "internal";
        if (safe == "tv") safe = "external";

        (uint flag, string arg) = safe switch
        {
            "external" => (SDC_TOPOLOGY_EXTERNAL, "/external"),
            "clone" => (SDC_TOPOLOGY_CLONE, "/clone"),
            "extend" => (SDC_TOPOLOGY_EXTEND, "/extend"),
            _ => (SDC_TOPOLOGY_INTERNAL, "/internal")
        };

        bool applied = false;
        try
        {
            applied = SetDisplayConfig(0, IntPtr.Zero, 0, IntPtr.Zero, SDC_APPLY | flag) == 0;
        }
        catch { }

        if (!applied)
        {
            try
            {
                var sysPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "DisplaySwitch.exe");
                using var p = Process.Start(new ProcessStartInfo
                {
                    FileName = File.Exists(sysPath) ? sysPath : "DisplaySwitch.exe",
                    Arguments = arg,
                    CreateNoWindow = true,
                    UseShellExecute = false
                });
                p?.WaitForExit(3000);
            }
            catch { }
        }

        Thread.Sleep(250);
        var updated = GetDisplayState();
        return updated.Mode == "unknown" ? new DisplayState(safe, GetDisplayLabel(safe)) : updated;
    }

    private static string GetDisplayLabel(string mode) => mode switch
    {
        "internal" => "Tela do PC (Tela do computador somente)",
        "external" => "TV (Segunda tela somente)",
        "extend" => "Estender telas",
        "clone" => "Duplicar telas",
        _ => "Desconhecido"
    };

    // ===== Mouse & Keyboard =====
    public void MoveMouseRelative(int dx, int dy)
    {
        if (dx == 0 && dy == 0) return;
        if (GetCursorPos(out var pt))
        {
            int w = GetSystemMetrics(0);
            int h = GetSystemMetrics(1);
            if (w <= 1) w = 1920;
            if (h <= 1) h = 1080;
            int tx = Math.Clamp(pt.X + dx, 0, w - 1);
            int ty = Math.Clamp(pt.Y + dy, 0, h - 1);
            int absX = (int)Math.Round(tx * 65535.0 / (w - 1));
            int absY = (int)Math.Round(ty * 65535.0 / (h - 1));
            SetCursorPos(tx, ty);
            mouse_event(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, absX, absY, 0, 0);
        }
        else
        {
            mouse_event(MOUSEEVENTF_MOVE, dx, dy, 0, 0);
        }
    }

    public void MouseDown(string button)
    {
        if (string.Equals(button, "right", StringComparison.OrdinalIgnoreCase))
            mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, 0);
        else
            mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
    }

    public void MouseUp(string button)
    {
        if (string.Equals(button, "right", StringComparison.OrdinalIgnoreCase))
            mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, 0);
        else
            mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
    }

    public void MouseClick(string button)
    {
        var btn = (button ?? "left").ToLowerInvariant();
        if (btn == "right")
        {
            mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, 0);
            Thread.Sleep(15);
            mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, 0);
        }
        else if (btn == "double")
        {
            mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
            Thread.Sleep(12);
            mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
            Thread.Sleep(35);
            mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
            Thread.Sleep(12);
            mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
        }
        else
        {
            mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
            Thread.Sleep(15);
            mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
        }
    }

    public void MouseScroll(int delta)
    {
        if (delta != 0)
            mouse_event(MOUSEEVENTF_WHEEL, 0, 0, delta, 0);
    }

    public string? LastInputError { get; private set; }

    public static bool IsProcessElevated()
    {
        try
        {
            using var identity = System.Security.Principal.WindowsIdentity.GetCurrent();
            var principal = new System.Security.Principal.WindowsPrincipal(identity);
            return principal.IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
        }
        catch
        {
            return false;
        }
    }

    private bool SendInputsChecked(INPUT[] inputs)
    {
        if (inputs.Length == 0) return true;
        LastInputError = null;
        uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<INPUT>());
        if (sent == 0)
        {
            int err = Marshal.GetLastWin32Error();
            LastInputError = err == 5
                ? "Entrada bloqueada pelo Windows (tela protegida UAC / Bloqueio ou UIPI)."
                : $"Falha ao injetar entrada no Windows (código Win32: {err}).";
            return false;
        }
        return true;
    }

    public bool TypeUnicodeText(string text)
    {
        if (string.IsNullOrEmpty(text)) return true;
        var normalized = text.Replace("\r\n", "\n").Replace('\r', '\n');
        var inputs = new List<INPUT>(normalized.Length * 2);
        foreach (char c in normalized)
        {
            if (c == '\n')
            {
                inputs.Add(BuildVirtualKeyInput(VK_RETURN, false, false));
                inputs.Add(BuildVirtualKeyInput(VK_RETURN, false, true));
                continue;
            }
            inputs.Add(new INPUT
            {
                type = INPUT_KEYBOARD,
                u = new INPUTUNION { ki = new KEYBDINPUT { wVk = 0, wScan = c, dwFlags = KEYEVENTF_UNICODE } }
            });
            inputs.Add(new INPUT
            {
                type = INPUT_KEYBOARD,
                u = new INPUTUNION { ki = new KEYBDINPUT { wVk = 0, wScan = c, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP } }
            });
        }
        return SendInputsChecked(inputs.ToArray());
    }

    public bool ExecuteKeyAction(string keyName, string mode = "press")
    {
        var clean = (keyName ?? string.Empty).Trim().ToLowerInvariant();
        switch (clean)
        {
            case "playpause":
            case "play_pause":
                PressKey(VK_MEDIA_PLAY_PAUSE, true);
                return true;
            case "next":
                PressKey(VK_MEDIA_NEXT_TRACK, true);
                return true;
            case "prev":
                PressKey(VK_MEDIA_PREV_TRACK, true);
                return true;
            case "alttab":
            case "alt_tab":
                PressCombo(VK_MENU, VK_TAB);
                return true;
            case "altf4":
            case "alt_f4":
                SendSoftClose();
                return true;
            case "wind":
            case "win_d":
                PressCombo(VK_LWIN, 0x44, true);
                return true;
            case "winp":
            case "win_p":
                SetDisplayMode("toggle");
                return true;
        }

        if (!TryResolveVirtualKey(clean, out byte vk, out bool ext))
            return false;

        switch ((mode ?? "press").ToLowerInvariant())
        {
            case "down": KeyDown(vk, ext); break;
            case "up": KeyUp(vk, ext); break;
            default: PressKey(vk, ext); break;
        }
        return true;
    }

    private static bool TryResolveVirtualKey(string keyName, out byte vk, out bool extended)
    {
        vk = 0;
        extended = false;
        switch (keyName)
        {
            case "backspace": vk = VK_BACK; return true;
            case "tab": vk = VK_TAB; return true;
            case "enter": vk = VK_RETURN; return true;
            case "escape": case "esc": vk = VK_ESCAPE; return true;
            case "space": vk = VK_SPACE; return true;
            case "up": vk = VK_UP; extended = true; return true;
            case "down": vk = VK_DOWN; extended = true; return true;
            case "left": vk = VK_LEFT; extended = true; return true;
            case "right": vk = VK_RIGHT; extended = true; return true;
            case "win": vk = VK_LWIN; extended = true; return true;
            default: return false;
        }
    }

    private static INPUT BuildVirtualKeyInput(byte vk, bool ext, bool keyUp)
    {
        uint flags = (ext ? KEYEVENTF_EXTENDEDKEY : 0u) | (keyUp ? KEYEVENTF_KEYUP : 0u);
        return new INPUT
        {
            type = INPUT_KEYBOARD,
            u = new INPUTUNION
            {
                ki = new KEYBDINPUT
                {
                    wVk = vk,
                    wScan = (ushort)MapVirtualKey(vk, 0),
                    dwFlags = flags
                }
            }
        };
    }

    private static void KeyDown(byte vk, bool ext = false)
    {
        var inp = BuildVirtualKeyInput(vk, ext, false);
        SendInput(1, new[] { inp }, Marshal.SizeOf<INPUT>());
    }

    private static void KeyUp(byte vk, bool ext = false)
    {
        var inp = BuildVirtualKeyInput(vk, ext, true);
        SendInput(1, new[] { inp }, Marshal.SizeOf<INPUT>());
    }

    private static void PressKey(byte vk, bool ext = false)
    {
        var inputs = new[]
        {
            BuildVirtualKeyInput(vk, ext, false),
            BuildVirtualKeyInput(vk, ext, true)
        };
        SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<INPUT>());
    }

    private static void PressCombo(byte vk1, byte vk2, bool ext1 = false)
    {
        var inputs = new[]
        {
            BuildVirtualKeyInput(vk1, ext1, false),
            BuildVirtualKeyInput(vk2, false, false),
            BuildVirtualKeyInput(vk2, false, true),
            BuildVirtualKeyInput(vk1, ext1, true)
        };
        SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<INPUT>());
    }

    private static void SendSoftClose()
    {
        var beforeHwnd = GetForegroundWindow();
        PressCombo(VK_MENU, VK_F4);
        Thread.Sleep(80);
        try
        {
            var afterHwnd = GetForegroundWindow();
            if (beforeHwnd != IntPtr.Zero && afterHwnd == beforeHwnd)
            {
                var cls = new StringBuilder(128);
                GetClassNameW(beforeHwnd, cls, 128);
                var clsName = cls.ToString();
                if (clsName is not ("Progman" or "WorkerW" or "Shell_TrayWnd"))
                    PostMessageW(beforeHwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            }
        }
        catch { }
    }

    // ===== Launch & Process Control =====
    public bool Launch(string filePath, string? workingDir = null, string? arguments = null)
    {
        if (string.IsNullOrWhiteSpace(filePath)) return false;

        bool isUri = filePath.Contains("://", StringComparison.Ordinal);
        string dir = workingDir ?? string.Empty;
        if (string.IsNullOrWhiteSpace(dir) && !isUri)
        {
            try { dir = Path.GetDirectoryName(filePath) ?? string.Empty; } catch { dir = string.Empty; }
        }
        string? cwd = !string.IsNullOrWhiteSpace(dir) && Directory.Exists(dir) ? dir : null;

        // Agente elevado: o jogo nunca herda o token de administrador (desvio do UAC via .lnk/.exe gravável).
        // Abre com o token do shell do usuário; sem ele, falha fechada.
        if (Security.UnelevatedLauncher.IsCurrentProcessElevated())
        {
            if (Security.UnelevatedLauncher.TryLaunch(filePath, cwd, arguments, out var launchError)) return true;
            Console.Error.WriteLine($"[Launch] Jogo não iniciado sem elevação: {launchError}");
            return false;
        }

        if (!isUri && File.Exists(filePath) && filePath.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                var si = new STARTUPINFOW
                {
                    cb = Marshal.SizeOf<STARTUPINFOW>(),
                    lpDesktop = @"winsta0\default",
                    dwFlags = 1,
                    wShowWindow = 1
                };
                var cmd = $"\"{filePath}\"" + (string.IsNullOrWhiteSpace(arguments) ? string.Empty : " " + arguments);
                if (CreateProcessW(filePath, cmd, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, cwd, ref si, out var pi))
                {
                    if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
                    if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
                    return true;
                }
            }
            catch { }
        }

        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = filePath,
                Arguments = arguments ?? string.Empty,
                UseShellExecute = true,
                WindowStyle = ProcessWindowStyle.Normal
            };
            if (cwd is not null) psi.WorkingDirectory = cwd;
            Process.Start(psi);
            return true;
        }
        catch
        {
            return false;
        }
    }

    public static void KillPid(int pid)
    {
        if (pid <= 4) return;
        try
        {
            using var proc = Process.GetProcessById(pid);
            if (ProtectedSystemExes.Contains(proc.ProcessName + ".exe")) return;
            proc.Kill(entireProcessTree: true);
        }
        catch { }
    }

    public static bool KillByExeName(string exeName)
    {
        var clean = (exeName ?? string.Empty).Trim().Trim('"');
        if (string.IsNullOrWhiteSpace(clean)) return false;
        if (!clean.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) clean += ".exe";
        if (ProtectedSystemExes.Contains(clean)) return false;

        var baseName = clean[..^4];
        bool killedAny = false;
        foreach (var proc in Process.GetProcessesByName(baseName))
        {
            try
            {
                proc.Kill(entireProcessTree: true);
                killedAny = true;
            }
            catch { }
            finally { proc.Dispose(); }
        }
        return killedAny;
    }

    public void KillForegroundWindowProcess()
    {
        var hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero) return;
        GetWindowThreadProcessId(hwnd, out uint pid);
        if (pid <= 4) return;
        KillPid((int)pid);
    }

    // Snapshot Toolhelp32: nome do .exe + PID direto do kernel, sem abrir handle nem montar um objeto
    // Process por processo (Process.GetProcesses custa dezenas de ms de CPU e muita alocação a cada varredura).
    private const uint TH32CS_SNAPPROCESS = 0x2;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PROCESSENTRY32W
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    public static List<(string ExeName, int Pid)> ListProcesses()
    {
        var list = new List<(string, int)>(256);
        var snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snap != IntPtr.Zero && snap != new IntPtr(-1))
        {
            try
            {
                var entry = new PROCESSENTRY32W { dwSize = (uint)Marshal.SizeOf<PROCESSENTRY32W>() };
                if (Process32FirstW(snap, ref entry))
                {
                    do
                    {
                        if (entry.th32ProcessID != 0 && !string.IsNullOrEmpty(entry.szExeFile))
                            list.Add((entry.szExeFile, (int)entry.th32ProcessID));
                    }
                    while (Process32NextW(snap, ref entry));
                }
                return list;
            }
            catch { list.Clear(); }
            finally { CloseHandle(snap); }
        }

        // Fallback (snapshot indisponível)
        foreach (var p in Process.GetProcesses())
        {
            try { list.Add((p.ProcessName + ".exe", p.Id)); }
            catch { }
            finally { p.Dispose(); }
        }
        return list;
    }

    /// <summary>Hora (UTC) em que o processo foi iniciado; null se não for possível consultar.</summary>
    public static DateTime? TryGetProcessStartUtc(int pid)
    {
        try
        {
            using var p = Process.GetProcessById(pid);
            return p.StartTime.ToUniversalTime();
        }
        catch { return null; }
    }

    public static string? GetSteamRunningAppId()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Valve\Steam");
            var val = key?.GetValue("RunningAppId");
            if (val is not null && int.TryParse(val.ToString(), out int appId) && appId > 0)
                return appId.ToString();
        }
        catch { }
        return null;
    }

    // ===== Shortcuts & Icons =====
    public static ShortcutInfo? ResolveShortcut(string lnkPath)
    {
        if (string.IsNullOrWhiteSpace(lnkPath) || !File.Exists(lnkPath)) return null;
        try
        {
            var shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType is null) return null;
            dynamic? shell = Activator.CreateInstance(shellType);
            if (shell is null) return null;
            dynamic sc = shell.CreateShortcut(lnkPath);
            string target = sc.TargetPath ?? string.Empty;
            string args = sc.Arguments ?? string.Empty;
            string workingDir = sc.WorkingDirectory ?? string.Empty;
            string icon = sc.IconLocation ?? string.Empty;
            return new ShortcutInfo(target, args, workingDir, icon);
        }
        catch
        {
            return null;
        }
    }

    public static bool ExtractIconToPng(string srcPath, string outPath, int iconIndex = 0)
    {
        try
        {
            var clean = (srcPath ?? string.Empty).Trim().Trim('"');
            int comma = clean.LastIndexOf(',');
            if (comma > 0 && int.TryParse(clean[(comma + 1)..].Trim(), out int parsedIdx))
            {
                iconIndex = parsedIdx;
                clean = clean[..comma].Trim();
            }
            clean = Environment.ExpandEnvironmentVariables(clean.Trim('"'));
            if (!File.Exists(clean)) return false;

            var dir = Path.GetDirectoryName(outPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

            var handles = new IntPtr[1];
            var ids = new uint[1];
            uint extracted = PrivateExtractIcons(clean, iconIndex, 256, 256, handles, ids, 1, 0);
            if (extracted > 0 && handles[0] != IntPtr.Zero)
            {
                try
                {
                    using var ico = Icon.FromHandle(handles[0]);
                    using var bmp = ico.ToBitmap();
                    bmp.Save(outPath, ImageFormat.Png);
                    return true;
                }
                finally
                {
                    DestroyIcon(handles[0]);
                }
            }

            using var assoc = Icon.ExtractAssociatedIcon(clean);
            if (assoc is not null)
            {
                using var bmp = assoc.ToBitmap();
                bmp.Save(outPath, ImageFormat.Png);
                return true;
            }
        }
        catch { }
        return false;
    }

    // ===== Power =====
    public static void ExecutePowerAction(string action)
    {
        switch ((action ?? string.Empty).Trim().ToLowerInvariant())
        {
            case "shutdown":
                Process.Start(new ProcessStartInfo("shutdown.exe", "/s /t 0") { CreateNoWindow = true, UseShellExecute = false });
                break;
            case "restart":
            case "reboot":
                Process.Start(new ProcessStartInfo("shutdown.exe", "/r /t 0") { CreateNoWindow = true, UseShellExecute = false });
                break;
            case "sleep":
            case "suspend":
                SetSuspendState(false, false, false);
                break;
        }
    }

    // ===== Telemetry (CPU, RAM, Uptime) =====
    public SystemStatsSnapshot GetSystemStats()
    {
        int cpu = SampleCpuPercent();

        var mem = new MEMORYSTATUSEX { dwLength = (uint)Marshal.SizeOf<MEMORYSTATUSEX>() };
        ulong totalBytes = 0, usedBytes = 0;
        int ramPct = 0;
        if (GlobalMemoryStatusEx(ref mem) && mem.ullTotalPhys > 0)
        {
            totalBytes = mem.ullTotalPhys;
            usedBytes = mem.ullTotalPhys - mem.ullAvailPhys;
            ramPct = (int)Math.Round(usedBytes * 100.0 / totalBytes);
        }

        double uptimeHours = Environment.TickCount64 / 3600000.0;
        const double gb = 1024.0 * 1024.0 * 1024.0;

        return new SystemStatsSnapshot(
            cpu,
            ramPct,
            (usedBytes / gb).ToString("0.0", System.Globalization.CultureInfo.InvariantCulture),
            (totalBytes / gb).ToString("0.0", System.Globalization.CultureInfo.InvariantCulture),
            uptimeHours.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture),
            Environment.MachineName);
    }

    private int SampleCpuPercent()
    {
        lock (_cpuLock)
        {
            if (!GetSystemTimes(out var idleFt, out var kernelFt, out var userFt))
                return _lastCpuPercent;

            ulong idle = idleFt.ToUInt64();
            ulong kernel = kernelFt.ToUInt64();
            ulong user = userFt.ToUInt64();

            if (!_hasPrevCpuSample)
            {
                _prevIdleTime = idle;
                _prevKernelTime = kernel;
                _prevUserTime = user;
                _hasPrevCpuSample = true;
                return _lastCpuPercent;
            }

            ulong idleDelta = idle - _prevIdleTime;
            ulong totalDelta = (kernel - _prevKernelTime) + (user - _prevUserTime);

            _prevIdleTime = idle;
            _prevKernelTime = kernel;
            _prevUserTime = user;

            if (totalDelta > 0)
            {
                double busy = Math.Max(0, (double)(totalDelta - idleDelta));
                _lastCpuPercent = Math.Clamp((int)Math.Round(busy * 100.0 / totalDelta), 0, 100);
            }
            return _lastCpuPercent;
        }
    }

    public void Dispose()
    {
        try { _volumeWatcherCts?.Cancel(); } catch { }
        _volumeWatcherCts?.Dispose();
        _volumeWatcherCts = null;
        _volumeWatcherThread = null;
    }
}
