import { ChevronDown, Menu, Power, Settings } from "lucide-react";
import { SERVER_HOST } from "../../api";
import { haptic } from "../../lib/haptics";

function InputPlugIcon({ size = 18 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12h4" />
      <path d="M9 8h4a4 4 0 0 1 4 4v0a4 4 0 0 1-4 4H9z" fill="currentColor" stroke="currentColor" />
      <path d="M17 10h3" />
      <path d="M17 14h3" />
    </svg>
  );
}

/**
 * Cabeçalho superior GameLauncher (Obsidian Deck):
 * - Esquerda: botão circular anodizado fosco de Energia / Standby (Wake-on-LAN / PowerSheet)
 * - Centro: pill "Entradas" com ícone de conector e chevron para alternar vídeo/áudio/conexão
 * - Direita: botão circular de Configurações/Ajustes
 */
export default function AppHeader({
  pc,
  page,
  onOpenMenu,
  onOpenPower,
  onOpenInputs,
  onOpenSettings,
  appUpdate,
}) {
  const host = pc.info?.serverIp || SERVER_HOST || "Configurar IP";
  const powerState = pc.waking
    ? "waking"
    : pc.online
      ? "online"
      : pc.checking
        ? "checking"
        : "offline";

  const isSettings = page === "settings";

  return (
    <header className="lg-header">
      <div className="gl-brand-strip" aria-hidden="true">
        <span className="gl-brand-strip__pip" />
        <span>GAMELAUNCHER</span>
      </div>

      <div className="lg-header__bar">
        {/* Esquerda: Menu Lateral + Botão Circular Vermelho de Energia / Standby */}
        <div style={{ display: "flex", alignItems: "center", gap: "0.45rem" }}>
          {onOpenMenu && (
            <button
              type="button"
              className="lg-settings-btn"
              onClick={() => {
                haptic.tap();
                onOpenMenu();
              }}
              aria-label="Abrir menu lateral"
              title="Menu lateral"
            >
              <Menu size={20} strokeWidth={2.1} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className={`lg-power-btn lg-power-btn--${powerState}`}
            onClick={() => {
              haptic.select();
              onOpenPower?.();
            }}
            aria-label={
              pc.online
                ? "Opções de energia do PC (Online)"
                : "Ligar PC via Wake-on-LAN (Offline)"
            }
            title={
              pc.online
                ? `PC Online (${host}) — Opções de energia`
                : `PC Offline (${host}) — Ligar via Wake-on-LAN`
            }
          >
            <Power size={21} strokeWidth={2.2} aria-hidden="true" />
            <span className={`lg-power-btn__dot lg-power-btn__dot--${powerState}`} aria-hidden="true" />
          </button>
        </div>

        {/* Centro: Pill "Entradas" (Conexão, Vídeo e Áudio) */}
        <button
          type="button"
          className="lg-inputs-pill"
          onClick={() => {
            haptic.tap();
            onOpenInputs?.();
          }}
          aria-label={`Entradas e conexões — ${host}`}
          title={`Entradas de vídeo, áudio e rede (${host})`}
        >
          <InputPlugIcon size={18} />
          <span className="lg-inputs-pill__label">Entradas</span>
          <ChevronDown size={17} strokeWidth={2.1} className="lg-inputs-pill__chevron" aria-hidden="true" />
        </button>

        {/* Direita: Botão Circular de Configurações */}
        <button
          type="button"
          className={`lg-icon-circle${isSettings ? " is-active" : ""}`}
          onClick={() => {
            haptic.tap();
            onOpenSettings?.();
          }}
          aria-label={isSettings ? "Voltar para o início" : "Abrir configurações"}
          title={
            appUpdate?.hasUpdate
              ? `Configurações • Atualização v${appUpdate.updateInfo?.latestVersion} disponível`
              : "Configurações"
          }
        >
          <Settings size={21} strokeWidth={1.9} aria-hidden="true" />
          {appUpdate?.hasUpdate && <span className="lg-icon-circle__badge" aria-hidden="true" />}
        </button>
      </div>

      {/* Referência semântica de versão mantida para sincronização automática do hook post-commit */}
      <span className="sr-only">
        <span className="app-header__version">v1.28.0</span>
      </span>
    </header>
  );
}
