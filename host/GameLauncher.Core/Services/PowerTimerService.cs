using System.Globalization;
using System.Text.Json.Serialization;

namespace GameLauncher.Core.Services;

public sealed record PowerScheduleState(
    [property: JsonPropertyName("active")] bool Active,
    [property: JsonPropertyName("action")] string Action,
    [property: JsonPropertyName("delaySec")] int DelaySec,
    [property: JsonPropertyName("scheduledAt")] long ScheduledAt,
    [property: JsonPropertyName("targetAt")] long TargetAt,
    [property: JsonPropertyName("remainingSec")] int RemainingSec
);

public sealed record SleepTimerValidationResult(bool Valid, int Seconds, string? Error);

/// <summary>
/// Temporizador de desligamento / reinício / suspensão (Sleep Timer) com notificação em tempo real.
/// </summary>
public sealed class PowerTimerService : IDisposable
{
    public const int MinSleepTimerSec = 5;
    public const int MaxSleepTimerSec = 7 * 24 * 3600; // 7 dias

    private readonly object _lock = new();
    private PowerScheduleState? _current;
    private CancellationTokenSource? _cts;

    public event Action<PowerScheduleState?>? ScheduleChanged;

    public static SleepTimerValidationResult ResolveSleepTimerSeconds(
        double? delaySeconds = null,
        double? delayMinutes = null)
    {
        int rawSeconds;
        if (delaySeconds.HasValue)
        {
            if (double.IsNaN(delaySeconds.Value) || double.IsInfinity(delaySeconds.Value))
                return new SleepTimerValidationResult(false, 0, "Informe um tempo numérico válido para o Sleep.");
            rawSeconds = (int)Math.Round(delaySeconds.Value);
        }
        else if (delayMinutes.HasValue)
        {
            if (double.IsNaN(delayMinutes.Value) || double.IsInfinity(delayMinutes.Value))
                return new SleepTimerValidationResult(false, 0, "Informe um tempo numérico válido para o Sleep.");
            rawSeconds = (int)Math.Round(delayMinutes.Value * 60.0);
        }
        else
        {
            return new SleepTimerValidationResult(false, 0, "Informe o tempo para programar o Sleep.");
        }

        if (rawSeconds <= 0)
            return new SleepTimerValidationResult(false, 0, "O tempo do Sleep deve ser maior que zero.");
        if (rawSeconds < MinSleepTimerSec)
            return new SleepTimerValidationResult(false, 0, $"O tempo mínimo para programar o Sleep é de {MinSleepTimerSec} segundos.");
        if (rawSeconds > MaxSleepTimerSec)
            return new SleepTimerValidationResult(false, 0, "O tempo máximo para programar o Sleep é de 7 dias (168 horas).");

        return new SleepTimerValidationResult(true, rawSeconds, null);
    }

    public static PowerScheduleState CreateSchedule(string action, int delaySec, long? nowMs = null)
    {
        long now = nowMs ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        int safeDelay = Math.Max(1, delaySec);
        return new PowerScheduleState(
            true,
            string.IsNullOrWhiteSpace(action) ? "shutdown" : action,
            safeDelay,
            now,
            now + safeDelay * 1000L,
            safeDelay);
    }

    public static PowerScheduleState? GetSnapshot(PowerScheduleState? schedule, long? nowMs = null)
    {
        if (schedule is null || !schedule.Active) return null;
        long now = nowMs ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (now >= schedule.TargetAt) return null;

        int remaining = Math.Max(0, (int)Math.Ceiling((schedule.TargetAt - now) / 1000.0));
        return schedule with { RemainingSec = remaining };
    }

    public static string FormatPowerDurationPt(int totalSeconds)
    {
        int total = Math.Max(0, totalSeconds);
        if (total < 60) return $"{total}s";

        int hours = total / 3600;
        int mins = (total % 3600) / 60;
        int secs = total % 60;

        var parts = new List<string>(3);
        if (hours > 0) parts.Add($"{hours}h");
        if (mins > 0) parts.Add($"{mins} min");
        if (secs > 0) parts.Add($"{secs}s");
        return string.Join(" ", parts);
    }

    public PowerScheduleState? GetCurrentSnapshot()
    {
        lock (_lock)
        {
            var snap = GetSnapshot(_current);
            if (snap is null) _current = null;
            return snap;
        }
    }

    public PowerScheduleState Schedule(string action, int delaySec, Action<string>? executor = null)
    {
        Cancel(notify: false);

        var sched = CreateSchedule(action, delaySec);
        var cts = new CancellationTokenSource();

        lock (_lock)
        {
            _current = sched;
            _cts = cts;
        }

        ScheduleChanged?.Invoke(sched);

        _ = Task.Run(async () =>
        {
            try
            {
                await Task.Delay(TimeSpan.FromSeconds(sched.DelaySec), cts.Token);
                lock (_lock)
                {
                    if (_cts != cts) return;
                    _current = null;
                    _cts = null;
                }
                ScheduleChanged?.Invoke(null);
                if (executor is not null) executor(sched.Action);
                else NativeSystemControl.ExecutePowerAction(sched.Action);
            }
            catch (TaskCanceledException) { }
        });

        return sched;
    }

    public bool Cancel(bool notify = true)
    {
        bool hadActive;
        CancellationTokenSource? oldCts;
        lock (_lock)
        {
            hadActive = _current is not null;
            _current = null;
            oldCts = _cts;
            _cts = null;
        }

        try { oldCts?.Cancel(); oldCts?.Dispose(); } catch { }
        if (notify) ScheduleChanged?.Invoke(null);
        return hadActive;
    }

    public void Dispose() => Cancel(notify: false);
}
