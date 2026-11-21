import { RefreshCw } from "lucide-react";
import { SERVER_HOST } from "../../api";
import WakeButton from "./WakeButton";

const STATUS_TEXT = {
  checking: "Conectando…",
  online: "Online",
  offline: "Offline",
};

const WS_STATE_TEXT = {
  CONNECTING: "Conectando…",
  CONNECTED: "Online",
  DISCONNECTED: "Offline",
};

export default function AppHeader({ pc, onRefresh, refreshing, onOpenConnection }) {
  const host = pc.info?.serverIp || SERVER_HOST || "Configurar IP";
  const stateLabel = WS_STATE_TEXT[pc.connectionState] || STATUS_TEXT[pc.status] || "Conectando…";

  return (
    <header className="app-header">
      <div className="app-header__brand">
        <img src="/gamepad.svg" alt="" className="app-header__logo" width="28" height="28" />
        <div className="app-header__text">
          <div className="app-header__title-row">
            <h1 className="app-header__title">GameLauncher</h1>
            <span className="app-header__version">v1.13.0</span>
          </div>
          <button
            type="button"
            className={`status-pill status-pill--${pc.status} ${
              onOpenConnection ? "status-pill--interactive" : ""
            }`}
            data-ws-state={pc.connectionState}
            aria-live="polite"
            onClick={onOpenConnection}
            title="Configurar IP do PC e Chave de Acesso"
          >
            <span className="status-pill__dot" aria-hidden="true" />
            <span className="status-pill__state">{stateLabel}</span>
            <span className="status-pill__host">{host}</span>
          </button>
        </div>
      </div>

      <div className="app-header__actions">
        {onRefresh && (
          <button
            type="button"
            className="icon-btn"
            onClick={onRefresh}
            disabled={refreshing || !pc.online}
            aria-label="Atualizar biblioteca"
          >
            <RefreshCw size={16} className={refreshing ? "spin" : undefined} />
          </button>
        )}
        <WakeButton online={pc.online} wakeState={pc.wakeState} onWake={pc.wake} />
      </div>
    </header>
  );
}
