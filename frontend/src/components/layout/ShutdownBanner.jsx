import { AlertTriangle } from "lucide-react";
import { formatTargetClockTime, formatTimer } from "../../lib/format";
import { vibrate } from "../../lib/haptics";

function buildBannerMessage(schedule, remainingSec) {
  if (schedule?.action === "sleep_timer") {
    const countdown = formatTimer(remainingSec);
    const clock = formatTargetClockTime(schedule.localTargetAt);
    return `Sleep ativo: PC desligará em ${countdown} (às ${clock}).`;
  }
  if (schedule?.action === "restart") {
    return remainingSec > 0
      ? `PC será reiniciado em ${remainingSec}s.`
      : "PC programado para reiniciar em instantes.";
  }
  return remainingSec > 0
    ? `PC programado para desligar em ${remainingSec}s.`
    : "PC programado para desligar em instantes.";
}

export default function ShutdownBanner({ schedule, remainingSec = 0, onCancel, busy }) {
  return (
    <div className="banner banner--warning" role="alert">
      <div className="banner__content">
        <AlertTriangle size={18} aria-hidden="true" />
        <span>{buildBannerMessage(schedule, remainingSec)}</span>
      </div>
      <button
        type="button"
        className="btn btn-sm btn-secondary"
        onClick={() => {
          vibrate(25);
          onCancel?.();
        }}
        disabled={busy}
      >
        Cancelar
      </button>
    </div>
  );
}
