import { ArrowDownToLine, RefreshCw, Wifi } from "lucide-react";
import { SERVER_HOST } from "../../api";
import PowerStatusBadge from "./PowerStatusBadge";
import { haptic } from "../../lib/haptics";

export default function AppHeader({
  pc,
  onRefresh,
  refreshing,
  onOpenConnection,
  onOpenPower,
  appUpdate,
}) {
  const host = pc.info?.serverIp || SERVER_HOST || "Configurar IP";

  return (
    <header className="app-header">
      <div className="app-header__brand">
        <img src="/gamepad.svg" alt="" className="app-header__logo" width="30" height="30" />
        <div className="app-header__text">
          <div className="app-header__title-row">
            <h1 className="app-header__title">GameLauncher</h1>
            <span className="app-header__version">v1.15.0</span>
            {appUpdate?.hasUpdate && (
              <button
                type="button"
                className="app-update-pill"
                onClick={() => {
                  haptic.tap();
                  appUpdate.openSheet();
                }}
                title={`Atualizar para v${appUpdate.updateInfo?.latestVersion}`}
                aria-label={`Nova versão v${appUpdate.updateInfo?.latestVersion} disponível`}
              >
                <ArrowDownToLine size={10} aria-hidden="true" />
                <span>v{appUpdate.updateInfo?.latestVersion}</span>
              </button>
            )}
          </div>
          <button
            type="button"
            className="host-chip"
            onClick={onOpenConnection}
            title="Configurar IP do PC e Chave de Acesso"
          >
            <Wifi size={11} aria-hidden="true" />
            <span className="host-chip__text">{host}</span>
          </button>
        </div>
      </div>

      <div className="app-header__actions">
        {onRefresh && (
          <button
            type="button"
            className="icon-btn icon-btn--surface"
            onClick={onRefresh}
            disabled={refreshing || !pc.online}
            aria-label="Atualizar biblioteca"
            title="Escanear biblioteca"
          >
            <RefreshCw size={16} className={refreshing ? "spin" : undefined} />
          </button>
        )}
        <PowerStatusBadge pc={pc} onOpenPower={onOpenPower} variant="compact" />
      </div>
    </header>
  );
}
