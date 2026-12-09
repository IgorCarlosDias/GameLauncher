import { useEffect, useRef } from "react";
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  Cpu,
  FastForward,
  HardDrive,
  Keyboard,
  Menu,
  Minus,
  Monitor,
  Play,
  Plus,
  Rewind,
  Sliders,
  Tv,
  Upload,
  VolumeX,
  XSquare,
} from "lucide-react";
import { usePersistentHold } from "../../hooks/useLongPress";
import { displayLabel } from "../../hooks/useRemoteInfo";
import { haptic } from "../../lib/haptics";

const SLIDE_LABELS = [
  "Controles Principais",
  "Mídia & Volume",
  "Atalhos do PC",
  "Sistema & Telemetria",
];

// Passo de rolagem do rocker PG reduzido em 30% (140 -> 98) para controle mais preciso
const PG_SCROLL_STEP = 98;

function HardwarePipsMini() {
  return (
    <span className="gl-hardware-pips" aria-hidden="true">
      <i />
      <i className="is-accent" />
      <i />
    </span>
  );
}

/**
 * Carrossel superior de 4 páginas do SyncRemote PC para a tela de Touchpad:
 * 1. Rocker VOL (+ / −) | Pills centrais (Teclado + Sistema) | Rocker PG (∧ / ∨)
 * 2. Rocker VOL (+ / −) | Play/Pause largo + Faixa Anterior/Próxima dividido
 * 3. Grade 4×2 de Atalhos Rápidos do PC (Alt+Tab, Desktop, Win, Esc, Tela, Linha Reta, Mudo, Alt+F4)
 * 4. Telemetria do PC (CPU/RAM) + alternador rápido de Tela PC / TV
 */
export default function RemoteRockerCarousel({
  activeSlide = 0,
  onSlideChange,
  pcOnline,
  audio,
  remoteInfo,
  angleSnapEnabled,
  onToggleAngleSnap,
  onOpenKeyboard,
  onOpenFiles,
  onOpenSystemControls,
  onSendKey,
  onSendMedia,
  onScrollStep,
  onCloseGameSoft,
}) {
  const trackRef = useRef(null);
  const programmaticRef = useRef(false);
  const timerRef = useRef(null);

  useEffect(() => {
    const el = trackRef.current;
    if (!el || !el.clientWidth) return;
    const targetLeft = activeSlide * el.clientWidth;
    if (Math.abs(el.scrollLeft - targetLeft) > 8) {
      programmaticRef.current = true;
      el.scrollTo({ left: targetLeft, behavior: "smooth" });
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        programmaticRef.current = false;
      }, 360);
    }
  }, [activeSlide]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  function handleTrackScroll() {
    if (programmaticRef.current) return;
    const el = trackRef.current;
    if (!el || !el.clientWidth) return;
    const idx = Math.max(0, Math.min(SLIDE_LABELS.length - 1, Math.round(el.scrollLeft / el.clientWidth)));
    if (idx !== activeSlide) {
      onSlideChange?.(idx);
    }
  }

  function stepVolume(delta) {
    if (!pcOnline || !audio) return;
    haptic.tap();
    const next = Math.min(100, Math.max(0, (audio.volume ?? 50) + delta));
    audio.setLevel(next);
    audio.commitLevel();
  }

  const volUpHold = usePersistentHold({
    enabled: Boolean(pcOnline),
    holdMs: 260,
    keepAliveMs: 120,
    onDown: () => stepVolume(4),
    onKeepAlive: () => stepVolume(4),
    onUp: () => {},
    onFallbackClick: () => stepVolume(4),
  });

  const volDownHold = usePersistentHold({
    enabled: Boolean(pcOnline),
    holdMs: 260,
    keepAliveMs: 120,
    onDown: () => stepVolume(-4),
    onKeepAlive: () => stepVolume(-4),
    onUp: () => {},
    onFallbackClick: () => stepVolume(-4),
  });

  const pgUpHold = usePersistentHold({
    enabled: Boolean(pcOnline),
    holdMs: 260,
    keepAliveMs: 110,
    onDown: () => {
      haptic.tap();
      onScrollStep?.(PG_SCROLL_STEP);
    },
    onKeepAlive: () => onScrollStep?.(PG_SCROLL_STEP),
    onUp: () => {},
    onFallbackClick: () => {
      haptic.tap();
      onScrollStep?.(PG_SCROLL_STEP);
    },
  });

  const pgDownHold = usePersistentHold({
    enabled: Boolean(pcOnline),
    holdMs: 260,
    keepAliveMs: 110,
    onDown: () => {
      haptic.tap();
      onScrollStep?.(-PG_SCROLL_STEP);
    },
    onKeepAlive: () => onScrollStep?.(-PG_SCROLL_STEP),
    onUp: () => {},
    onFallbackClick: () => {
      haptic.tap();
      onScrollStep?.(-PG_SCROLL_STEP);
    },
  });

  const renderVolRocker = () => (
    <div className="lg-rocker" role="group" aria-label="Controle de volume">
      <button
        type="button"
        className={`lg-rocker__half${volUpHold.holding ? " is-holding" : ""}`}
        disabled={!pcOnline}
        aria-label="Aumentar volume"
        {...volUpHold.handlers}
      >
        <Plus size={22} strokeWidth={1.9} />
      </button>
      <span className="lg-rocker__center" aria-hidden="true">
        {audio?.muted ? "MUDO" : "VOL"}
      </span>
      <button
        type="button"
        className={`lg-rocker__half${volDownHold.holding ? " is-holding" : ""}`}
        disabled={!pcOnline}
        aria-label="Diminuir volume"
        {...volDownHold.handlers}
      >
        <Minus size={22} strokeWidth={1.9} />
      </button>
    </div>
  );

  const stats = remoteInfo?.stats || null;

  return (
    <section className="lg-remote-deck" aria-label="Controles superiores do controle remoto">
      <div
        ref={trackRef}
        className="lg-remote-deck__track"
        onScroll={handleTrackScroll}
      >
        {/* PÁGINA 1 (Inspirada na Foto 3): VOL Rocker | Teclado & Sistema | PG Rocker */}
        <div className="lg-remote-deck__slide">
          <div className="lg-deck-page lg-deck-page--rockers">
            {renderVolRocker()}

            <div className="lg-deck-center-col">
              <button
                type="button"
                className="lg-center-pill"
                disabled={!pcOnline}
                onClick={() => {
                  haptic.tap();
                  onOpenKeyboard?.();
                }}
                aria-label="Abrir teclado remoto"
              >
                <span className="lg-center-pill__title">
                  <Keyboard size={15} aria-hidden="true" />
                  <span>ABC</span>
                </span>
                <HardwarePipsMini />
              </button>

              <div className="lg-center-pill-row">
                <button
                  type="button"
                  className="lg-center-pill"
                  onClick={() => {
                    haptic.tap();
                    onOpenSystemControls?.();
                  }}
                  aria-label="Abrir painel completo de Sistema e Teclas"
                >
                  <Sliders size={15} aria-hidden="true" />
                  <span className="lg-center-pill__sub">SISTEMA</span>
                </button>

                <button
                  type="button"
                  className="lg-center-pill"
                  disabled={!pcOnline}
                  onClick={() => {
                    haptic.tap();
                    onOpenFiles?.();
                  }}
                  aria-label="Enviar arquivos do celular para o servidor"
                >
                  <Upload size={15} aria-hidden="true" />
                  <span className="lg-center-pill__sub">ARQUIVOS</span>
                </button>
              </div>
            </div>

            <div className="lg-rocker" role="group" aria-label="Rolagem de página">
              <button
                type="button"
                className={`lg-rocker__half${pgUpHold.holding ? " is-holding" : ""}`}
                disabled={!pcOnline}
                aria-label="Rolar para cima"
                {...pgUpHold.handlers}
              >
                <ChevronUp size={22} strokeWidth={2} />
              </button>
              <span className="lg-rocker__center" aria-hidden="true">
                PG
              </span>
              <button
                type="button"
                className={`lg-rocker__half${pgDownHold.holding ? " is-holding" : ""}`}
                disabled={!pcOnline}
                aria-label="Rolar para baixo"
                {...pgDownHold.handlers}
              >
                <ChevronDown size={22} strokeWidth={2} />
              </button>
            </div>
          </div>
        </div>

        {/* PÁGINA 2 (Inspirada na Foto 2): VOL Rocker | Play/Pause + Faixa Anterior/Próxima */}
        <div className="lg-remote-deck__slide">
          <div className="lg-deck-page lg-deck-page--media">
            {renderVolRocker()}

            <div className="lg-deck-media-col">
              <button
                type="button"
                className="lg-media-wide-pill"
                disabled={!pcOnline}
                onClick={() => onSendMedia?.("play_pause", "Play / Pause")}
                aria-label="Play ou Pause"
              >
                <Play size={20} fill="currentColor" aria-hidden="true" />
                <span className="lg-pause-bars" aria-hidden="true">
                  <i />
                  <i />
                </span>
              </button>

              <div className="lg-media-split-pill" role="group" aria-label="Navegar faixas">
                <button
                  type="button"
                  className="lg-media-split-pill__btn"
                  disabled={!pcOnline}
                  onClick={() => onSendMedia?.("prev", "Faixa anterior")}
                  aria-label="Faixa anterior"
                >
                  <Rewind size={20} fill="currentColor" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="lg-media-split-pill__btn"
                  disabled={!pcOnline}
                  onClick={() => onSendMedia?.("next", "Próxima faixa")}
                  aria-label="Próxima faixa"
                >
                  <FastForward size={20} fill="currentColor" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* PÁGINA 3 (Inspirada na Foto 1): Card arredondado com grade 4×2 de Atalhos Rápidos do PC */}
        <div className="lg-remote-deck__slide">
          <div className="lg-deck-page lg-deck-page--grid-card">
            <div className="lg-quick-grid">
              <button
                type="button"
                className="lg-quick-tile"
                disabled={!pcOnline}
                onClick={() => onSendKey?.("alttab", "Alt + Tab")}
              >
                <ArrowLeftRight size={17} aria-hidden="true" />
                <span>Alt+Tab</span>
              </button>

              <button
                type="button"
                className="lg-quick-tile"
                disabled={!pcOnline}
                onClick={() => onSendKey?.("wind", "Área de Trabalho")}
              >
                <Monitor size={17} aria-hidden="true" />
                <span>Desktop</span>
              </button>

              <button
                type="button"
                className="lg-quick-tile"
                disabled={!pcOnline}
                onClick={() => onSendKey?.("win", "Menu Iniciar")}
              >
                <Menu size={17} aria-hidden="true" />
                <span>Iniciar</span>
              </button>

              <button
                type="button"
                className="lg-quick-tile"
                disabled={!pcOnline}
                onClick={() => onSendKey?.("escape", "Esc")}
              >
                <span className="lg-quick-tile__mono">ESC</span>
                <span>Voltar</span>
              </button>

              <button
                type="button"
                className="lg-quick-tile"
                disabled={!pcOnline || remoteInfo?.switching}
                onClick={() => remoteInfo?.switchDisplay?.("toggle")}
              >
                <Tv size={17} aria-hidden="true" />
                <span>Tela/TV</span>
              </button>

              <button
                type="button"
                className={`lg-quick-tile${angleSnapEnabled ? " is-active" : ""}`}
                onClick={() => onToggleAngleSnap?.()}
                aria-pressed={angleSnapEnabled}
              >
                <span className={`lg-snap-indicator${angleSnapEnabled ? " is-active" : ""}`} />
                <span>Linha Reta</span>
              </button>

              <button
                type="button"
                className={`lg-quick-tile${audio?.muted ? " is-active" : ""}`}
                disabled={!pcOnline}
                onClick={() => audio?.toggleMute?.()}
              >
                <VolumeX size={17} aria-hidden="true" />
                <span>{audio?.muted ? "Mutado" : "Mudo"}</span>
              </button>

              <button
                type="button"
                className="lg-quick-tile lg-quick-tile--danger"
                disabled={!pcOnline}
                onClick={() => {
                  haptic.heavy();
                  onCloseGameSoft?.();
                }}
              >
                <XSquare size={17} aria-hidden="true" />
                <span>Alt+F4</span>
              </button>
            </div>
          </div>
        </div>

        {/* PÁGINA 4: Telemetria do PC & Projeção de Vídeo */}
        <div className="lg-remote-deck__slide">
          <div className="lg-deck-page lg-deck-page--telemetry">
            <div className="lg-deck-meters">
              <div className="lg-deck-meter">
                <div className="lg-deck-meter__head">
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

              <div className="lg-deck-meter">
                <div className="lg-deck-meter__head">
                  <span>
                    <HardDrive size={13} aria-hidden="true" /> RAM
                  </span>
                  <strong>{stats ? `${stats.ramUsedGB}/${stats.ramTotalGB}G` : "—"}</strong>
                </div>
                <div className="meter-track">
                  <div
                    className="meter-fill meter-fill--ram"
                    style={{ width: `${Math.min(100, stats?.ramPercent || 0)}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="lg-deck-display-row">
              <button
                type="button"
                className={`lg-deck-mini-btn${remoteInfo?.displayMode === "internal" ? " is-active" : ""}`}
                disabled={!pcOnline || remoteInfo?.switching}
                onClick={() => remoteInfo?.switchDisplay?.("internal")}
              >
                <Monitor size={14} aria-hidden="true" />
                <span>Tela PC</span>
              </button>
              <button
                type="button"
                className={`lg-deck-mini-btn${remoteInfo?.displayMode === "external" ? " is-active" : ""}`}
                disabled={!pcOnline || remoteInfo?.switching}
                onClick={() => remoteInfo?.switchDisplay?.("external")}
              >
                <Tv size={14} aria-hidden="true" />
                <span>TV Sala</span>
              </button>
              <button
                type="button"
                className="lg-deck-mini-btn"
                onClick={() => {
                  haptic.tap();
                  onOpenSystemControls?.();
                }}
              >
                <Sliders size={14} aria-hidden="true" />
                <span>{remoteInfo?.displayMode ? displayLabel(remoteInfo.displayMode).split(" ")[0] : "Mais"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 4 pontos indicadores centralizados (idêntico às imagens de referência) */}
      <div className="hub-dots lg-remote-deck__dots" role="tablist" aria-label="Páginas de controle">
        {SLIDE_LABELS.map((label, idx) => {
          const active = activeSlide === idx;
          return (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={label}
              className={`hub-dots__btn${active ? " is-active" : ""}`}
              onClick={() => {
                haptic.tap();
                onSlideChange?.(idx);
              }}
            >
              <span className="hub-dots__dot" aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </section>
  );
}
