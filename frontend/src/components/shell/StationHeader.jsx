import { ChevronRight, Menu } from "lucide-react";
import { SERVER_HOST } from "../../api";
import { haptic } from "../../lib/haptics";
import BrandMark from "../brand/BrandMark";

function connectionLabel(pc) {
  if (pc.waking) return "Ligando…";
  if (pc.online) return "Conectado";
  if (pc.checking) return "Procurando…";
  return "Offline";
}

function connectionTone(pc) {
  if (pc.online) return "online";
  if (pc.waking || pc.checking) return "pending";
  return "offline";
}

/**
 * Barra superior do SyncRemote PC (mobile): marca e nome do produto à esquerda; à direita,
 * o chip do PC conectado (abre Tela, áudio e conexão) e o menu. Energia fica no painel do PC
 * e na tela de Controle, não no cabeçalho.
 */
export default function StationHeader({ pc, hostName: savedHostName, onOpenMenu, onOpenConnection }) {
  const hostName = pc.info?.hostname || savedHostName || "Meu PC";
  const address = pc.info?.serverIp || SERVER_HOST || "";
  const tone = connectionTone(pc);

  return (
    <header className="station-header">
      <div className="station-header__brand">
        <BrandMark size={24} className="station-header__mark" />
        <span className="station-header__product">SyncRemote PC</span>
      </div>

      <button
        type="button"
        className={`station-chip station-chip--${tone}`}
        onClick={() => {
          haptic.tap();
          onOpenConnection?.();
        }}
        aria-label={`${hostName}: ${connectionLabel(pc)}${address && tone === "online" ? ` (${address})` : ""}. Abrir tela, áudio e conexão`}
        title={`${connectionLabel(pc)}${address ? ` · ${address}` : ""}`}
      >
        <i aria-hidden="true" />
        <span className="station-chip__name">{tone === "online" ? hostName : connectionLabel(pc)}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </button>

      {onOpenMenu && (
        <button
          type="button"
          className="station-icon-btn"
          onClick={() => {
            haptic.tap();
            onOpenMenu();
          }}
          aria-label="Abrir menu"
          title="Menu"
        >
          <Menu size={20} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
    </header>
  );
}
