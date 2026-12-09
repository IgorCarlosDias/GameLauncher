import { ChevronDown, Menu, Power } from "lucide-react";
import { SERVER_HOST } from "../../api";
import { haptic } from "../../lib/haptics";
import BrandMark from "../brand/BrandMark";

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
 * Cabeçalho superior SyncRemote PC:
 * - Esquerda: botão circular anodizado fosco de Energia / Standby (Wake-on-LAN / PowerSheet)
 * - Centro: pill "Entradas" com ícone de conector e chevron para alternar vídeo/áudio/conexão
 * - Direita: botão circular de Configurações/Ajustes
 */
export default function AppHeader({
  pc,
  onOpenMenu,
  onOpenPower,
  onOpenInputs,
}) {
  const host = pc.info?.serverIp || SERVER_HOST || "Configurar IP";
  const powerState = pc.waking
    ? "waking"
    : pc.online
      ? "online"
      : pc.checking
        ? "checking"
        : "offline";

  return (
    <header className="lg-header">
      <div className="gl-brand-strip" aria-hidden="true">
        <BrandMark size={14} className="gl-brand-strip__mark" />
        <span>SyncRemote PC</span>
      </div>

      <div className="lg-header__bar">
        {/* Esquerda: Menu Lateral */}
        <div style={{ display: "flex", alignItems: "center", width: "44px" }}>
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

        {/* Direita: Botão Circular Vermelho de Energia / Standby */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", width: "44px" }}>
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
      </div>

      {/* Referência semântica de versão mantida para sincronização automática do hook post-commit */}
      <span className="sr-only">
        <span className="app-header__version">v1.37.10</span>
      </span>
    </header>
  );
}
