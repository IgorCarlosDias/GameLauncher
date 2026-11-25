import { ArrowDownToLine, RefreshCw, Volume2, Wifi } from "lucide-react";
import { SERVER_HOST } from "../../api";
import { NAV_TABS } from "./navTabs";
import PowerStatusBadge from "./PowerStatusBadge";
import QuickBar from "./QuickBar";
import { haptic } from "../../lib/haptics";

const APP_VERSION = import.meta.env.VITE_APP_VERSION || "1.14.0";

/**
 * Sidebar fixa à esquerda para Desktop (lg: >= 1024px):
 * Logo, status/energia do PC, conexão host, navegação principal e volume mestre.
 */
export default function AppSidebar({
  page,
  onNavigate,
  pc,
  audio,
  hasRunningGame,
  onRefresh,
  refreshing,
  onOpenConnection,
  onOpenPower,
  appUpdate,
}) {
  const host = pc.info?.serverIp || SERVER_HOST || "Configurar IP";

  return (
    <aside className="app-sidebar" aria-label="Navegação desktop">
      <div className="app-sidebar__top">
        <div className="app-sidebar__brand">
          <img src="/gamepad.svg" alt="" className="app-sidebar__logo" width="34" height="34" />
          <div className="app-sidebar__brand-text">
            <span className="app-sidebar__title">GameLauncher</span>
            <div className="app-sidebar__version-row">
              <span className="app-sidebar__version">v{APP_VERSION}</span>
              {appUpdate?.hasUpdate && (
                <button
                  type="button"
                  className="app-update-pill"
                  onClick={() => {
                    haptic.tap();
                    appUpdate.openSheet();
                  }}
                  title={`Nova versão v${appUpdate.updateInfo?.latestVersion} disponível`}
                >
                  <ArrowDownToLine size={10} aria-hidden="true" />
                  <span>v{appUpdate.updateInfo?.latestVersion}</span>
                </button>
              )}
            </div>
          </div>
          {onRefresh && (
            <button
              type="button"
              className="icon-btn icon-btn--surface app-sidebar__refresh"
              onClick={onRefresh}
              disabled={refreshing || !pc.online}
              aria-label="Atualizar biblioteca"
              title="Escanear biblioteca"
            >
              <RefreshCw size={15} className={refreshing ? "spin" : undefined} />
            </button>
          )}
        </div>

        <div className="app-sidebar__status-block">
          <PowerStatusBadge pc={pc} onOpenPower={onOpenPower} variant="full" />
          <button
            type="button"
            className="app-sidebar__host-btn"
            onClick={onOpenConnection}
            title="Alterar IP do PC ou chave de acesso"
          >
            <Wifi size={13} aria-hidden="true" />
            <span className="truncate">{host}</span>
          </button>
        </div>
      </div>

      <nav className="app-sidebar__nav" role="tablist" aria-orientation="vertical">
        {NAV_TABS.map(({ id, label, Icon }) => {
          const active = page === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`sidebar-nav__item${active ? " is-active" : ""}`}
              onClick={() => {
                if (!active) {
                  haptic.tap();
                  onNavigate(id);
                }
              }}
            >
              <Icon size={19} strokeWidth={active ? 2.3 : 1.9} aria-hidden="true" />
              <span className="sidebar-nav__label">{label}</span>
              {id === "library" && hasRunningGame && (
                <span className="sidebar-nav__live" title="Jogo em execução" />
              )}
            </button>
          );
        })}
      </nav>

      <div className="app-sidebar__footer">
        <div className="app-sidebar__volume-head">
          <Volume2 size={14} aria-hidden="true" />
          <span>Volume do PC</span>
        </div>
        <QuickBar pc={pc} audio={audio} compact />
      </div>
    </aside>
  );
}
