import React from "react";
import {
  BarChart3,
  Gamepad2,
  House,
  MousePointer2,
  LogOut,
  Monitor,
  ShieldCheck,
  User,
  X,
  Zap,
} from "lucide-react";
import { haptic } from "../../lib/haptics";
import "../../styles/host-menu.css";

const SETTINGS_MENU_ITEMS = [
  { id: "account", label: "Conta", Icon: ShieldCheck },
  { id: "steam", label: "Steam", Icon: Gamepad2 },
  { id: "automation", label: "Automação", Icon: Zap },
];

export default function SideMenuDrawer({
  open,
  onClose,
  session,
  activePage,
  activeSettingsTab = "account",
  hasSelectedHost,
  onNavigate,
  onSwitchHost,
  onLogout,
}) {
  if (!open) return null;

  const userName =
    session?.user?.user_metadata?.full_name ||
    session?.user?.user_metadata?.name ||
    session?.user?.email?.split("@")[0] ||
    "Modo Local";

  const identities = session?.user?.identities || [];
  const hasGoogle =
    identities.some((i) => i.provider === "google") ||
    session?.user?.app_metadata?.provider === "google";
  const hasSteam = Boolean(
    session?.user?.user_metadata?.steam_id64 ||
      session?.user?.user_metadata?.provider === "steam"
  );

  const providerLabel =
    hasGoogle && hasSteam
      ? "Google + Steam"
      : hasGoogle
        ? "Conta Google"
        : hasSteam
          ? "Conta Steam"
          : session
            ? "Conta na Cloud"
            : "Rede Local";

  function go(page, subTab = null) {
    haptic.tap();
    onNavigate?.(page, subTab ? { tab: subTab } : undefined);
    onClose?.();
  }

  return (
    <div
      className="side-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Menu lateral"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <aside className="side-drawer">
        <div className="side-drawer__header">
          <div className="side-drawer__profile">
            <div className="side-drawer__avatar">
              <User size={18} />
            </div>
            <div className="side-drawer__user-meta">
              <strong>{userName}</strong>
              <span>{providerLabel}</span>
            </div>
          </div>

          <button
            type="button"
            className="host-icon-btn"
            onClick={onClose}
            aria-label="Fechar menu"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="side-drawer__nav">
          {hasSelectedHost && (
            <>
              <button
                type="button"
                className={`side-drawer__item${activePage === "library" ? " is-active" : ""}`}
                onClick={() => go("library")}
              >
                <House size={18} />
                <span>Início</span>
              </button>

              <button
                type="button"
                className={`side-drawer__item${activePage === "games" ? " is-active" : ""}`}
                onClick={() => go("games")}
              >
                <Gamepad2 size={18} />
                <span>Games</span>
              </button>

              <button
                type="button"
                className={`side-drawer__item${activePage === "remote" ? " is-active" : ""}`}
                onClick={() => go("remote")}
              >
                <MousePointer2 size={18} />
                <span>Controle</span>
              </button>

              <button
                type="button"
                className={`side-drawer__item${activePage === "stats" ? " is-active" : ""}`}
                onClick={() => go("stats")}
              >
                <BarChart3 size={18} />
                <span>Tempo</span>
              </button>

              <div className="side-drawer__sep" />
            </>
          )}

          <button
            type="button"
            className="side-drawer__item"
            onClick={() => {
              haptic.tap();
              onSwitchHost?.();
              onClose?.();
            }}
          >
            <Monitor size={18} />
            <span>Trocar Máquina (PC)</span>
          </button>

          <div className="side-drawer__sep" />

          <div className="side-drawer__section-label">Configurações</div>

          {SETTINGS_MENU_ITEMS.map(({ id, label, Icon }) => {
            const isSelected = activePage === "settings" && activeSettingsTab === id;
            return (
              <button
                key={id}
                type="button"
                className={`side-drawer__item side-drawer__item--sub${isSelected ? " is-active" : ""}`}
                onClick={() => go("settings", id)}
                aria-current={isSelected ? "page" : undefined}
              >
                <Icon size={17} />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="side-drawer__footer">
          <button
            type="button"
            className="side-drawer__item side-drawer__item--danger"
            onClick={() => {
              haptic.select();
              onClose?.();
              onLogout?.();
            }}
          >
            <LogOut size={18} />
            <span>Sair da conta</span>
          </button>
        </div>
      </aside>
    </div>
  );
}
