import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Power, Settings } from "lucide-react";
import { SERVER_HOST } from "../../api";
import { useDelayedUnmount } from "../../hooks/useDelayedUnmount";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { haptic } from "../../lib/haptics";
import RemotePage from "../../pages/RemotePage";

function InputPlugIcon({ size = 17 }) {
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

const COMPACT_RATIO = 0.42; // deslocamento vertical (42% da altura do sheet) no estado recolhido/meio-painel
const FLICK_VELOCITY_THRESHOLD = 0.48; // px/ms para disparo rápido por flick

/**
 * Drawer / Bottom-Sheet deslizante estilo LG ThinQ para o Touchpad Virtual & Controle:
 * - Estados: "expanded" (tela quase cheia), "compact" (meio-painel flutuante), "collapsed" (recolhido na barra inferior)
 * - Acompanha o dedo em tempo real (translate3d) ao arrastar pela alça/cabeçalho superior
 *   ou ao puxar para cima pela barra inferior recolhida (`externalPullOffset`)
 * - Isola completamente gestos da área do Touchpad, ScrollWheel e Carrossel para evitar cliques acidentais
 */
export default function RemoteDrawer({
  state = "collapsed", // 'expanded' | 'compact' | 'collapsed'
  externalPullOffset = null, // número >= 0 (distância puxada para cima a partir da base enquanto collapsed)
  onStateChange,
  pc,
  audio,
  remoteInfo,
  sensitivity,
  onCloseGameSoft,
  onOpenPower,
  onOpenInputs,
  onOpenSettings,
  appUpdate,
}) {
  const sheetRef = useRef(null);
  const [dragging, setDragging] = useState(false);
  const [dragTranslateY, setDragTranslateY] = useState(null);
  const [sheetHeight, setSheetHeight] = useState(() =>
    typeof window !== "undefined" ? Math.round(window.innerHeight * 0.94) : 760
  );

  const dragRef = useRef({
    active: false,
    pointerId: null,
    startY: 0,
    startBaseY: 0,
    lastY: 0,
    lastTime: 0,
    velocityY: 0,
    moved: false,
    suppressClickUntil: 0,
  });

  const isVisible = state !== "collapsed" || externalPullOffset !== null;
  const isInteractiveOpen = state !== "collapsed";
  // Mantém o conteúdo e a visibilidade ativos durante os 320ms da animação de saída
  const keepRendered = useDelayedUnmount(isVisible, 320);

  // Mede altura real do drawer para snap preciso em qualquer tamanho de tela
  useEffect(() => {
    const updateHeight = () => {
      const h = sheetRef.current?.getBoundingClientRect().height;
      if (h && h > 100) {
        setSheetHeight(h);
      } else if (typeof window !== "undefined") {
        setSheetHeight(Math.round(window.innerHeight * 0.94));
      }
    };
    updateHeight();
    window.addEventListener("resize", updateHeight);
    return () => window.removeEventListener("resize", updateHeight);
  }, [isVisible]);

  // Trava scroll do conteúdo de fundo enquanto o drawer estiver aberto
  useEffect(() => {
    if (!isInteractiveOpen) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isInteractiveOpen]);

  // Tecla Esc / Botão Voltar do Android recolhe suavemente o drawer
  const collapseDrawer = useCallback(() => {
    onStateChange?.("collapsed");
  }, [onStateChange]);

  useEscapeKey(isInteractiveOpen, collapseDrawer);

  // Calcula o translateY de repouso para cada estado
  const getRestingY = useCallback(
    (targetState) => {
      if (targetState === "expanded") return 0;
      if (targetState === "compact") return Math.round(sheetHeight * COMPACT_RATIO);
      return sheetHeight + 24;
    },
    [sheetHeight]
  );

  // Calcula translateY atual (arraste interno > puxada externa da barra inferior > estado de repouso)
  let currentY = getRestingY(state);
  const isExternallyPulling = state === "collapsed" && externalPullOffset !== null;
  if (dragging && dragTranslateY !== null) {
    currentY = dragTranslateY;
  } else if (isExternallyPulling) {
    currentY = Math.max(0, sheetHeight - Math.max(0, externalPullOffset));
  }

  // Opacidade do backdrop acompanha suavemente a posição vertical do drawer (0..1)
  const openProgress = Math.max(0, Math.min(1, 1 - currentY / Math.max(1, sheetHeight)));

  function handleDragPointerDown(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;

    const baseY = getRestingY(state);
    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startY: e.clientY,
      startBaseY: baseY,
      lastY: e.clientY,
      lastTime: performance.now(),
      velocityY: 0,
      moved: false,
      suppressClickUntil: 0,
    };

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Silencioso
    }
  }

  function handleDragPointerMove(e) {
    const d = dragRef.current;
    if (!d.active || d.pointerId !== e.pointerId) return;

    const dy = e.clientY - d.startY;
    if (!d.moved && Math.abs(dy) > 7) {
      d.moved = true;
      setDragging(true);
    }
    if (!d.moved) return;

    const now = performance.now();
    const dt = Math.max(1, now - d.lastTime);
    const instVel = (e.clientY - d.lastY) / dt;
    // Suavização exponencial de velocidade para detecção confiável de flick
    d.velocityY = d.velocityY * 0.45 + instVel * 0.55;
    d.lastY = e.clientY;
    d.lastTime = now;

    const rawNextY = d.startBaseY + dy;
    // Resistência elástica suave acima do topo (overscroll rubber-band)
    const clampedY =
      rawNextY < 0
        ? Math.round(rawNextY * 0.22)
        : Math.min(sheetHeight + 24, rawNextY);

    setDragTranslateY(clampedY);
  }

  function finishDrag(e) {
    const d = dragRef.current;
    if (!d.active || d.pointerId !== e.pointerId) return;
    d.active = false;
    d.pointerId = null;

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Silencioso
    }

    if (!d.moved) {
      setDragging(false);
      setDragTranslateY(null);
      return;
    }

    // Impede disparo de clique acidental em botões do cabeçalho logo após arrastar
    d.suppressClickUntil = performance.now() + 260;

    const finalY = Math.max(0, dragTranslateY ?? d.startBaseY);
    const vy = d.velocityY;
    const compactY = sheetHeight * COMPACT_RATIO;
    const ratio = finalY / Math.max(1, sheetHeight);

    let nextState = state;

    if (vy > FLICK_VELOCITY_THRESHOLD) {
      // Flick rápido para baixo: se já estava compacto ou arrastou forte, recolhe tudo
      nextState = state === "compact" || vy > 0.9 || ratio > 0.26 ? "collapsed" : "compact";
    } else if (vy < -FLICK_VELOCITY_THRESHOLD) {
      // Flick rápido para cima: expande totalmente
      nextState = "expanded";
    } else if (state === "expanded") {
      if (ratio > 0.52) {
        nextState = "collapsed";
      } else if (ratio > 0.19) {
        nextState = "compact";
      } else {
        nextState = "expanded";
      }
    } else if (state === "compact") {
      if (finalY < compactY - 58) {
        nextState = "expanded";
      } else if (finalY > compactY + 68) {
        nextState = "collapsed";
      } else {
        nextState = "compact";
      }
    }

    setDragging(false);
    setDragTranslateY(null);

    if (nextState !== state) {
      haptic.tap();
      onStateChange?.(nextState);
    }
  }

  function handleHeaderClickCapture(e) {
    if (performance.now() < dragRef.current.suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  const host = pc?.info?.serverIp || SERVER_HOST || "Configurar IP";
  const powerState = pc?.waking
    ? "waking"
    : pc?.online
      ? "online"
      : pc?.checking
        ? "checking"
        : "offline";

  const isCompact = state === "compact" && !dragging && !isExternallyPulling;
  const noTransition = dragging || isExternallyPulling;
  const compactOffsetPx = Math.round(sheetHeight * COMPACT_RATIO);

  return (
    <div
      className={`remote-drawer-root${keepRendered ? " is-visible" : ""}${isInteractiveOpen ? " is-open" : ""}`}
      aria-hidden={!isInteractiveOpen}
    >
      {/* Backdrop translúcido que acompanha a abertura em tempo real */}
      <div
        className={`remote-drawer-backdrop${noTransition ? " is-dragging" : ""}`}
        style={{ opacity: isVisible ? openProgress : 0 }}
        onClick={() => {
          if (isInteractiveOpen) {
            haptic.tap();
            onStateChange?.("collapsed");
          }
        }}
      />

      {/* Camada Deslizante do Controle Remoto & Touchpad */}
      <section
        ref={sheetRef}
        className={`remote-drawer-sheet${noTransition ? " is-dragging" : ""}${isCompact ? " is-compact" : ""}`}
        style={{
          transform: `translate3d(0, ${currentY}px, 0)`,
          "--drawer-compact-pad": `${compactOffsetPx}px`,
        }}
        role="dialog"
        aria-modal={isInteractiveOpen}
        aria-label="Touchpad Virtual e Controle Remoto"
      >
        {/* Zona Superior Arrastável: Alça (Handle) + Cabeçalho LG (Energia · Entradas · Ajustes) */}
        <div
          className="remote-drawer__drag-zone"
          onPointerDown={handleDragPointerDown}
          onPointerMove={handleDragPointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onClickCapture={handleHeaderClickCapture}
        >
          <button
            type="button"
            className="remote-drawer__handle-btn"
            onClick={() => {
              haptic.tap();
              if (state === "expanded") {
                onStateChange?.("compact");
              } else if (state === "compact") {
                onStateChange?.("expanded");
              }
            }}
            aria-label={
              state === "expanded"
                ? "Arraste para baixo para recolher o Touchpad"
                : "Arraste ou toque para expandir o Touchpad"
            }
            title="Arraste para recolher ou expandir"
          >
            <span className="remote-drawer__grabber" aria-hidden="true" />
          </button>

          <div className="lg-header__bar remote-drawer__bar">
            <button
              type="button"
              className={`lg-power-btn lg-power-btn--${powerState}`}
              onClick={() => {
                haptic.select();
                onOpenPower?.();
              }}
              aria-label={pc?.online ? "Energia do PC (Online)" : "Ligar PC via Wake-on-LAN"}
              title={pc?.online ? `PC Online (${host})` : `PC Offline (${host})`}
            >
              <Power size={20} strokeWidth={2.2} aria-hidden="true" />
              <span className={`lg-power-btn__dot lg-power-btn__dot--${powerState}`} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="lg-inputs-pill"
              onClick={() => {
                haptic.tap();
                onOpenInputs?.();
              }}
              aria-label="Entradas de vídeo, áudio e conexão"
            >
              <InputPlugIcon size={17} />
              <span className="lg-inputs-pill__label">Entradas</span>
              <ChevronDown size={16} strokeWidth={2.1} className="lg-inputs-pill__chevron" aria-hidden="true" />
            </button>

            <div className="remote-drawer__right-actions">
              <button
                type="button"
                className="lg-icon-circle lg-icon-circle--subtle"
                onClick={() => {
                  haptic.tap();
                  onStateChange?.(state === "expanded" ? "collapsed" : "expanded");
                }}
                aria-label={state === "expanded" ? "Recolher painel do Touchpad" : "Expandir painel do Touchpad"}
                title={state === "expanded" ? "Recolher" : "Expandir"}
              >
                {state === "expanded" ? (
                  <ChevronDown size={20} strokeWidth={2} aria-hidden="true" />
                ) : (
                  <ChevronUp size={20} strokeWidth={2} aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                className="lg-icon-circle"
                onClick={() => {
                  haptic.tap();
                  onStateChange?.("collapsed");
                  onOpenSettings?.();
                }}
                aria-label="Abrir configurações"
              >
                <Settings size={20} strokeWidth={1.9} aria-hidden="true" />
                {appUpdate?.hasUpdate && <span className="lg-icon-circle__badge" aria-hidden="true" />}
              </button>
            </div>
          </div>
        </div>

        {/* Corpo do Touchpad & Rockers (isolado do gesto de arraste da alça) */}
        <div className="remote-drawer__body">
          {keepRendered && (
            <RemotePage
              audio={audio}
              remoteInfo={remoteInfo}
              onCloseGameSoft={onCloseGameSoft}
              onOpenPower={onOpenPower}
              pcOnline={pc?.online}
              sensitivity={sensitivity}
              compactMode={isCompact}
              inDrawer
            />
          )}
        </div>
      </section>
    </div>
  );
}
