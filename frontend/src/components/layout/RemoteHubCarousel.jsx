import { useEffect, useRef } from "react";
import {
  ArrowDownToLine,
  BarChart3,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Cpu,
  HardDrive,
  Keyboard,
  MousePointer,
  Play,
  SkipBack,
  SkipForward,
  XSquare,
} from "lucide-react";
import QuickBar from "./QuickBar";
import { displayLabel } from "../../hooks/useRemoteInfo";
import { systemApi } from "../../api";
import { haptic } from "../../lib/haptics";

const SLIDE_LABELS = [
  "Atalhos Rápidos",
  "Mídia & Volume",
  "Controle Rápido",
  "Desempenho",
];

function MappingShortcutIcon() {
  return (
    <svg
      width="28"
      height="28"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* Teclado compacto à esquerda */}
      <rect x="2.5" y="10" width="17.5" height="12.5" rx="2.5" />
      <path d="M5.5 13.5h1.5M9.5 13.5h1.5M13.5 13.5h1.5M17 13.5h.5" />
      <path d="M5.5 16.5h1.5M9.5 16.5h1.5M13.5 16.5h1.5" />
      <path d="M7.5 19.5h7.5" />
      {/* Mouse compacto à direita */}
      <rect x="22.5" y="10.5" width="7" height="12" rx="3.5" />
      <path d="M26 10.5v4" />
      <path d="M26 10.5c0-2.2-1.5-3.5-4.5-3.5H13" />
    </svg>
  );
}

function CloudNetworkShortcutIcon() {
  return (
    <svg
      width="28"
      height="28"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* Dois servidores empilhados */}
      <rect x="5.5" y="4.5" width="21" height="6.5" rx="1.8" />
      <rect x="5.5" y="13" width="21" height="6.5" rx="1.8" />
      <circle cx="9.2" cy="7.75" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="12.2" cy="7.75" r="0.9" fill="currentColor" stroke="none" />
      <path d="M18.5 7.75h4.5" />
      <circle cx="9.2" cy="16.25" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="12.2" cy="16.25" r="0.9" fill="currentColor" stroke="none" />
      <path d="M18.5 16.25h4.5" />
      {/* Topologia de rede na base */}
      <path d="M16 19.5v5.5" />
      <path d="M8 25h16" />
      <rect x="14.2" y="23.2" width="3.6" height="3.6" rx="0.8" fill="var(--bg-shortcut-tile)" />
    </svg>
  );
}

function PerformanceShortcutIcon() {
  return (
    <svg
      width="28"
      height="28"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* Chip de processador com pinos */}
      <rect x="8" y="8" width="16" height="16" rx="2.5" />
      <path d="M11.5 4.5v3.5M16 4.5v3.5M20.5 4.5v3.5" />
      <path d="M11.5 24v3.5M16 24v3.5M20.5 24v3.5" />
      <path d="M4.5 11.5H8M4.5 16H8M4.5 20.5H8" />
      <path d="M24 11.5h3.5M24 16h3.5M24 20.5h3.5" />
      {/* Ventoinha interna */}
      <circle cx="16" cy="16" r="2" />
      <path d="M16 14c.6-2 2.2-2.6 3-1.4" />
      <path d="M18 16c2 .6 2.6 2.2 1.4 3" />
      <path d="M16 18c-.6 2-2.2 2.6-3 1.4" />
      <path d="M14 16c-2-.6-2.6-2.2-1.4-3" />
    </svg>
  );
}

function SecurityShortcutIcon() {
  return (
    <svg
      width="28"
      height="28"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M16 4.5 6.5 8.5v7.2c0 5.6 3.9 10.2 9.5 11.8 5.6-1.6 9.5-6.2 9.5-11.8V8.5L16 4.5Z" />
      <path
        d="M16 5.4v21.2c4.8-1.4 8.5-5.6 8.5-10.9V9.1L16 5.4Z"
        fill="currentColor"
        fillOpacity="0.45"
        stroke="none"
      />
    </svg>
  );
}

/**
 * Painel Carrossel Superior (4 páginas com scroll-snap e pontos indicadores):
 * 1. Atalhos Rápidos (grid 2x2: Mapeamento, Nuvem & Redes, Controle de Desempenho, Privacidade & Segurança)
 * 2. Mídia & Volume (slider de volume, play/pause, faixas e acesso rápido a Touchpad/Teclado)
 * 3. Controle Rápido (D-Pad direcional estilo controle LG + atalhos Windows)
 * 4. Desempenho & Telemetria (CPU, RAM, uptime, vídeo e status de atualização do APK)
 */
export default function RemoteHubCarousel({
  activeSlide = 0,
  onSlideChange,
  pc,
  audio,
  remoteInfo,
  appUpdate,
  onOpenMapping,
  onOpenCloudNetwork,
  onOpenPerformance,
  onOpenSecurity,
  onOpenKeyboard,
  onSoftCloseGame,
  toast,
}) {
  const trackRef = useRef(null);
  const programmaticRef = useRef(false);
  const scrollTimerRef = useRef(null);

  // Sincroniza rolagem quando activeSlide muda programaticamente (ex: botão Início / Voltar / cliques nos pontos)
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const width = el.clientWidth;
    if (!width) return;
    const targetLeft = activeSlide * width;
    if (Math.abs(el.scrollLeft - targetLeft) > 8) {
      programmaticRef.current = true;
      el.scrollTo({ left: targetLeft, behavior: "smooth" });
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = setTimeout(() => {
        programmaticRef.current = false;
      }, 360);
    }
  }, [activeSlide]);

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    };
  }, []);

  function handleTrackScroll() {
    if (programmaticRef.current) return;
    const el = trackRef.current;
    if (!el || !el.clientWidth) return;
    const nextIdx = Math.max(0, Math.min(SLIDE_LABELS.length - 1, Math.round(el.scrollLeft / el.clientWidth)));
    if (nextIdx !== activeSlide) {
      onSlideChange?.(nextIdx);
    }
  }

  function jumpToSlide(idx) {
    haptic.tap();
    onSlideChange?.(idx);
  }

  async function sendKey(key, label) {
    if (!pc.online) return;
    haptic.tap();
    try {
      await systemApi.key(key);
      if (label) toast?.show(label, "info");
    } catch {
      toast?.show("Falha ao enviar comando ao PC", "error");
    }
  }

  async function sendMedia(action, label) {
    if (!pc.online) return;
    haptic.tap();
    try {
      await systemApi.media(action);
      if (label) toast?.show(label, "info");
    } catch {
      toast?.show("Falha ao controlar mídia", "error");
    }
  }

  const stats = remoteInfo?.stats || null;

  return (
    <section className="hub-carousel" aria-label="Painel de Controle e Atalhos Rápidos">
      <div
        ref={trackRef}
        className="hub-carousel__track"
        onScroll={handleTrackScroll}
      >
        {/* PÁGINA 1 (Padrão): ATALHOS RÁPIDOS — Grid 2x2 fiel à referência */}
        <div className="hub-carousel__slide">
          <div className="hub-card">
            <div className="hub-card__head">
              <h2 className="hub-card__title">Atalhos Rápidos</h2>
            </div>

            <div className="shortcuts-grid">
              <button
                type="button"
                className="shortcut-tile"
                onClick={() => {
                  haptic.tap();
                  onOpenMapping?.();
                }}
              >
                <span className="shortcut-tile__icon">
                  <MappingShortcutIcon />
                </span>
                <span className="shortcut-tile__label">Mapeamento</span>
              </button>

              <button
                type="button"
                className="shortcut-tile"
                onClick={() => {
                  haptic.tap();
                  onOpenCloudNetwork?.();
                }}
              >
                <span className="shortcut-tile__icon">
                  <CloudNetworkShortcutIcon />
                </span>
                <span className="shortcut-tile__label">Nuvem &amp; Redes</span>
              </button>

              <button
                type="button"
                className="shortcut-tile"
                onClick={() => {
                  haptic.tap();
                  onOpenPerformance?.();
                }}
              >
                <span className="shortcut-tile__icon">
                  <PerformanceShortcutIcon />
                </span>
                <span className="shortcut-tile__label">Controle de Desempenho</span>
              </button>

              <button
                type="button"
                className="shortcut-tile"
                onClick={() => {
                  haptic.tap();
                  onOpenSecurity?.();
                }}
              >
                <span className="shortcut-tile__icon">
                  <SecurityShortcutIcon />
                </span>
                <span className="shortcut-tile__label">Privacidade &amp; Segurança</span>
              </button>
            </div>
          </div>
        </div>

        {/* PÁGINA 2: MÍDIA & VOLUME */}
        <div className="hub-carousel__slide">
          <div className="hub-card">
            <div className="hub-card__head">
              <h2 className="hub-card__title">Mídia &amp; Volume</h2>
              <span className="hub-card__badge">
                {!pc.online ? "Offline" : audio.muted ? "Mudo" : `${audio.volume}%`}
              </span>
            </div>

            <div className="hub-media-stack">
              <div className="hub-volume-surface">
                <QuickBar pc={pc} audio={audio} compact />
              </div>

              <div className="hub-media-controls">
                <button
                  type="button"
                  className="hub-pill-btn"
                  disabled={!pc.online}
                  onClick={() => sendMedia("prev", "Faixa anterior")}
                  aria-label="Faixa anterior"
                >
                  <SkipBack size={17} />
                </button>
                <button
                  type="button"
                  className="hub-pill-btn hub-pill-btn--accent"
                  disabled={!pc.online}
                  onClick={() => sendMedia("play_pause", "Play / Pause")}
                  aria-label="Play / Pause"
                >
                  <Play size={18} fill="currentColor" />
                </button>
                <button
                  type="button"
                  className="hub-pill-btn"
                  disabled={!pc.online}
                  onClick={() => sendMedia("next", "Próxima faixa")}
                  aria-label="Próxima faixa"
                >
                  <SkipForward size={17} />
                </button>
              </div>

              <div className="hub-quick-row">
                <button
                  type="button"
                  className="hub-pill-btn hub-pill-btn--text"
                  onClick={() => {
                    haptic.tap();
                    onOpenMapping?.();
                  }}
                >
                  <MousePointer size={14} aria-hidden="true" />
                  <span>Touchpad</span>
                </button>
                <button
                  type="button"
                  className="hub-pill-btn hub-pill-btn--text"
                  disabled={!pc.online}
                  onClick={() => {
                    haptic.tap();
                    onOpenKeyboard?.();
                  }}
                >
                  <Keyboard size={14} aria-hidden="true" />
                  <span>Teclado</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* PÁGINA 3: DIRECIONAL & ATALHOS (ESTILO CONTROLE LG) */}
        <div className="hub-carousel__slide">
          <div className="hub-card">
            <div className="hub-card__head">
              <h2 className="hub-card__title">Controle Rápido</h2>
              <span className={`hub-card__badge${pc.online ? " is-online" : ""}`}>
                {pc.online ? "Conectado" : "Offline"}
              </span>
            </div>

            <div className="hub-remote-split">
              {/* D-Pad Compacto */}
              <div className="hub-dpad" role="group" aria-label="Navegação direcional">
                <button
                  type="button"
                  className="hub-dpad__btn hub-dpad__up"
                  disabled={!pc.online}
                  onClick={() => sendKey("up")}
                  aria-label="Seta para cima"
                >
                  <ChevronUp size={18} />
                </button>
                <button
                  type="button"
                  className="hub-dpad__btn hub-dpad__left"
                  disabled={!pc.online}
                  onClick={() => sendKey("left")}
                  aria-label="Seta para esquerda"
                >
                  <ChevronLeft size={18} />
                </button>
                <button
                  type="button"
                  className="hub-dpad__btn hub-dpad__ok"
                  disabled={!pc.online}
                  onClick={() => sendKey("enter", "Enter")}
                  aria-label="Confirmar (Enter)"
                >
                  OK
                </button>
                <button
                  type="button"
                  className="hub-dpad__btn hub-dpad__right"
                  disabled={!pc.online}
                  onClick={() => sendKey("right")}
                  aria-label="Seta para direita"
                >
                  <ChevronRight size={18} />
                </button>
                <button
                  type="button"
                  className="hub-dpad__btn hub-dpad__down"
                  disabled={!pc.online}
                  onClick={() => sendKey("down")}
                  aria-label="Seta para baixo"
                >
                  <ChevronDown size={18} />
                </button>
              </div>

              {/* Atalhos Rápidos do Windows */}
              <div className="hub-shortcuts-col">
                <button
                  type="button"
                  className="hub-pill-btn hub-pill-btn--text"
                  disabled={!pc.online}
                  onClick={() => sendKey("alttab", "Alt + Tab")}
                >
                  Alt + Tab
                </button>
                <button
                  type="button"
                  className="hub-pill-btn hub-pill-btn--text"
                  disabled={!pc.online}
                  onClick={() => sendKey("wind", "Desktop (Win + D)")}
                >
                  Desktop
                </button>
                <button
                  type="button"
                  className="hub-pill-btn hub-pill-btn--text"
                  disabled={!pc.online}
                  onClick={() => sendKey("escape", "Esc")}
                >
                  Esc
                </button>
                <button
                  type="button"
                  className="hub-pill-btn hub-pill-btn--danger"
                  disabled={!pc.online}
                  onClick={() => {
                    haptic.heavy();
                    onSoftCloseGame?.();
                  }}
                >
                  <XSquare size={14} aria-hidden="true" />
                  <span>Alt + F4</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* PÁGINA 4: DESEMPENHO & TELEMETRIA DO PC */}
        <div className="hub-carousel__slide">
          <div className="hub-card">
            <div className="hub-card__head">
              <h2 className="hub-card__title">Desempenho do PC</h2>
              <span className="hub-card__badge">
                {stats?.hostname || (pc.online ? "Online" : "Offline")}
              </span>
            </div>

            <div className="hub-telemetry-body">
              <div className="hub-telemetry-meters">
                <div className="hub-meter-card">
                  <div className="hub-meter-card__head">
                    <span>
                      <Cpu size={13} aria-hidden="true" /> CPU
                    </span>
                    <strong>{stats ? `${stats.cpuPercent}%` : "—"}</strong>
                  </div>
                  <div className="meter-track">
                    <div
                      className="meter-fill meter-fill--cpu"
                      style={{ width: `${Math.min(100, stats?.cpuPercent || 0)}%` }}
                    />
                  </div>
                </div>

                <div className="hub-meter-card">
                  <div className="hub-meter-card__head">
                    <span>
                      <HardDrive size={13} aria-hidden="true" /> RAM
                    </span>
                    <strong>
                      {stats ? `${stats.ramUsedGB}/${stats.ramTotalGB} GB` : "—"}
                    </strong>
                  </div>
                  <div className="meter-track">
                    <div
                      className="meter-fill meter-fill--ram"
                      style={{ width: `${Math.min(100, stats?.ramPercent || 0)}%` }}
                    />
                  </div>
                </div>
              </div>

              <div className="hub-telemetry-footer">
                <span className="hub-telemetry-meta">
                  <Clock size={12} aria-hidden="true" />
                  {stats ? `Ativo ${stats.uptimeHours}h` : "Sem telemetria"}
                  {remoteInfo?.displayMode ? ` · ${displayLabel(remoteInfo.displayMode)}` : ""}
                </span>

                <div className="hub-quick-row">
                  <button
                    type="button"
                    className="hub-pill-btn hub-pill-btn--text"
                    onClick={() => {
                      haptic.tap();
                      onOpenPerformance?.();
                    }}
                  >
                    <BarChart3 size={14} aria-hidden="true" />
                    <span>Estatísticas</span>
                  </button>

                  {appUpdate?.hasUpdate && (
                    <button
                      type="button"
                      className="hub-pill-btn hub-pill-btn--emerald"
                      onClick={() => {
                        haptic.tap();
                        appUpdate.openSheet();
                      }}
                    >
                      <ArrowDownToLine size={14} aria-hidden="true" />
                      <span>v{appUpdate.updateInfo?.latestVersion}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Indicador de Paginação (4 pontos centralizados logo abaixo do container superior) */}
      <div className="hub-dots" role="tablist" aria-label="Páginas do painel superior">
        {SLIDE_LABELS.map((label, idx) => {
          const active = activeSlide === idx;
          return (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={`Ir para ${label}`}
              className={`hub-dots__btn${active ? " is-active" : ""}`}
              onClick={() => jumpToSlide(idx)}
            >
              <span className="hub-dots__dot" aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </section>
  );
}
