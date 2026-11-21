import { Loader2, Power, Radio } from "lucide-react";
import { haptic } from "../../lib/haptics";

/**
 * Badge interativo de estado do PC ("Ligado" / "Offline" / "Conectando…" / "Ligando…").
 * Ao clicar, abre o Modal de Energia com confirmação (WoL, Suspender, Reiniciar, Desligar).
 */
export default function PowerStatusBadge({ pc, onOpenPower, variant = "compact" }) {
  const isSending = pc.wakeState === "sending";
  const isWaiting = pc.wakeState === "waiting";
  const isWaking = isSending || isWaiting;

  let tone = "offline";
  let label = "Offline";

  if (isWaking) {
    tone = "waking";
    label = isSending ? "Enviando…" : "Ligando…";
  } else if (pc.online) {
    tone = "online";
    label = "Ligado";
  } else if (pc.status === "checking") {
    tone = "checking";
    label = "Conectando…";
  }

  return (
    <button
      type="button"
      className={`power-status-btn power-status-btn--${tone} power-status-btn--${variant}`}
      data-ws-state={pc.connectionState}
      onClick={() => {
        haptic.select();
        onOpenPower?.();
      }}
      aria-live="polite"
      aria-label={`PC ${label}. Abrir controles de energia`}
      title="Abrir Modal de Energia (WoL, Suspender, Reiniciar, Desligar)"
    >
      <span className="power-status-btn__indicator" aria-hidden="true">
        {isSending ? (
          <Loader2 size={13} className="spin" />
        ) : isWaiting ? (
          <Radio size={13} />
        ) : (
          <span className="power-status-btn__dot" />
        )}
      </span>
      <span className="power-status-btn__label">{label}</span>
      <Power size={14} className="power-status-btn__icon" aria-hidden="true" />
    </button>
  );
}
