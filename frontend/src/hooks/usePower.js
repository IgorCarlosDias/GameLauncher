import { useCallback, useEffect, useState } from "react";
import { errorMessage, systemApi } from "../api";
import { formatPowerDurationPt, formatTargetClockTime } from "../lib/format";
import { haptic } from "../lib/haptics";
import { useWebSocket } from "./useWebSocket";

function normalizeSchedule(rawSchedule, nowMs = Date.now()) {
  if (!rawSchedule || !rawSchedule.active) return null;
  const remaining =
    typeof rawSchedule.remainingSec === "number" && Number.isFinite(rawSchedule.remainingSec)
      ? Math.max(0, Math.ceil(rawSchedule.remainingSec))
      : rawSchedule.targetAt
      ? Math.max(0, Math.ceil((rawSchedule.targetAt - nowMs) / 1000))
      : 0;

  if (remaining <= 0) return null;
  return {
    active: true,
    action: rawSchedule.action || "shutdown",
    delaySec: Number(rawSchedule.delaySec) || remaining,
    scheduledAt: Number(rawSchedule.scheduledAt) || nowMs,
    targetAt: Number(rawSchedule.targetAt) || nowMs + remaining * 1000,
    localTargetAt: nowMs + remaining * 1000,
  };
}

/** Energia do PC (suspender / sleep programado / desligar / reiniciar / cancelar). */
export function usePower({ toast, enabled = true }) {
  const { subscribe, probe } = useWebSocket();
  const [schedule, setSchedule] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);

  const applySchedule = useCallback((raw) => {
    const now = Date.now();
    setNowMs(now);
    setSchedule(normalizeSchedule(raw, now));
  }, []);

  useEffect(() => {
    return subscribe("POWER_UPDATE", (payload) => {
      applySchedule(payload?.schedule || null);
    });
  }, [subscribe, applySchedule]);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    systemApi
      .getPower()
      .then((res) => {
        if (!cancelled && res?.success) {
          applySchedule(res.schedule || null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled, applySchedule]);

  const effectiveSchedule = enabled ? schedule : null;
  const remainingSec = effectiveSchedule
    ? Math.max(0, Math.ceil((effectiveSchedule.localTargetAt - nowMs) / 1000))
    : 0;
  const shutdownScheduled = Boolean(effectiveSchedule && remainingSec > 0);

  useEffect(() => {
    if (!shutdownScheduled) return undefined;
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [shutdownScheduled]);

  const run = useCallback(
    async (action, payload = {}) => {
      haptic.heavy();
      setBusy(true);
      try {
        const res = await systemApi.power(action, payload);
        const sec = res?.timerSec || payload?.delaySeconds || 30;
        if (action === "sleep") {
          toast.show("PC entrando em suspensão…", "info");
          setTimeout(() => probe(2500), 2000);
        } else if (action === "sleep_timer") {
          const next = res?.schedule || {
            active: true,
            action: "sleep_timer",
            delaySec: sec,
            remainingSec: sec,
          };
          applySchedule(next);
          const clock = formatTargetClockTime(Date.now() + sec * 1000);
          toast.show(
            `Sleep programado: PC desligará em ${formatPowerDurationPt(sec)} (às ${clock})`,
            "warning"
          );
        } else if (action === "shutdown") {
          applySchedule(
            res?.schedule || { active: true, action: "shutdown", delaySec: sec, remainingSec: sec }
          );
          toast.show(`PC será desligado em ${sec}s`, "warning");
        } else if (action === "restart") {
          applySchedule(
            res?.schedule || { active: true, action: "restart", delaySec: sec, remainingSec: sec }
          );
          toast.show(`PC será reiniciado em ${sec}s`, "warning");
        } else if (action === "cancel") {
          applySchedule(null);
          toast.show("Programação de energia cancelada", "success");
        }
        return true;
      } catch (err) {
        toast.show(errorMessage(err, "Falha ao executar comando de energia"), "error");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [toast, applySchedule, probe]
  );

  return {
    schedule: shutdownScheduled ? effectiveSchedule : null,
    shutdownScheduled,
    remainingSec,
    busy,
    run,
  };
}
