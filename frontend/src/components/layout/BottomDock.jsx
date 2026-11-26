import { useEffect, useRef } from "react";
import { ArrowLeft, Home } from "lucide-react";
import { haptic } from "../../lib/haptics";

function MultitaskIcon({ size = 20 }) {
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
      <rect x="8" y="4" width="12" height="12" rx="2.5" />
      <path d="M16 16v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2" />
    </svg>
  );
}

function RemoteMiniIcon({ size = 20 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="7" y="2.5" width="10" height="19" rx="3" />
      <circle cx="12" cy="7.5" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="10.2" cy="12" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="13.8" cy="12" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="10.2" cy="15.5" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="13.8" cy="15.5" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

const PULL_UP_VELOCITY = 0.42; // px/ms para abrir rapidamente ao deslizar para cima

/**
 * Barra inferior fixa estilo LG ThinQ com suporte a arraste para cima (Pull-Up Drawer):
 * - Alça superior discreta: segure e deslize para cima para revelar o Touchpad & Controle em tempo real
 * - Ações rápidas: Voltar | Início | Multitarefa | Controle (abre o drawer do Touchpad em 1 toque)
 * - Mede dinamicamente sua altura via ResizeObserver para padding exato sem cortes
 */
export default function BottomDock({
  page,
  hasRunningGame,
  drawerState = "collapsed",
  onBack,
  onHome,
  onMultitask,
  onOpenRemote,
  onPullMove,
  onPullEnd,
  onHeightChange,
}) {
  const dockRef = useRef(null);
  const pullRef = useRef({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    lastY: 0,
    lastTime: 0,
    velocityUp: 0,
    pulling: false,
    suppressClickUntil: 0,
  });

  useEffect(() => {
    const el = dockRef.current;
    if (!el || !onHeightChange) return undefined;

    const notify = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 0) onHeightChange(h);
    };

    notify();

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(notify);
      observer.observe(el);
      return () => observer.disconnect();
    }

    window.addEventListener("resize", notify);
    return () => window.removeEventListener("resize", notify);
  }, [onHeightChange]);

  function handlePointerDown(e) {
    if (drawerState !== "collapsed") return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    pullRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastY: e.clientY,
      lastTime: performance.now(),
      velocityUp: 0,
      pulling: false,
      suppressClickUntil: 0,
    };

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Silencioso
    }
  }

  function handlePointerMove(e) {
    const p = pullRef.current;
    if (!p.active || p.pointerId !== e.pointerId) return;

    const dx = e.clientX - p.startX;
    const dyUp = p.startY - e.clientY; // positivo ao arrastar para cima

    if (!p.pulling) {
      // Só inicia puxada se movimento predominante for vertical para cima (> 10px)
      if (dyUp > 10 && dyUp > Math.abs(dx) * 1.15) {
        p.pulling = true;
      } else {
        return;
      }
    }

    const now = performance.now();
    const dt = Math.max(1, now - p.lastTime);
    const instVelUp = (p.lastY - e.clientY) / dt;
    p.velocityUp = p.velocityUp * 0.45 + instVelUp * 0.55;
    p.lastY = e.clientY;
    p.lastTime = now;

    onPullMove?.(Math.max(0, dyUp));
  }

  function finishPull(e) {
    const p = pullRef.current;
    if (!p.active || p.pointerId !== e.pointerId) return;
    p.active = false;
    p.pointerId = null;

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Silencioso
    }

    if (!p.pulling) return;

    p.suppressClickUntil = performance.now() + 260;
    const dyUp = Math.max(0, p.startY - e.clientY);
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;

    let targetState = "collapsed";
    if (p.velocityUp >= PULL_UP_VELOCITY || dyUp > vh * 0.28) {
      targetState = "expanded";
    } else if (dyUp > 72) {
      targetState = "compact";
    }

    if (targetState !== "collapsed") {
      haptic.select();
    }
    onPullEnd?.(targetState);
  }

  function handleClickCapture(e) {
    if (performance.now() < pullRef.current.suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  const isHome = page === "library" && drawerState === "collapsed";
  const isRemoteActive = drawerState !== "collapsed" || page === "remote";

  return (
    <nav
      ref={dockRef}
      className="dock lg-bottom-nav lg-bottom-nav--pullable"
      aria-label="Navegação inferior e acesso ao controle remoto"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPull}
      onPointerCancel={finishPull}
      onClickCapture={handleClickCapture}
    >
      {/* Alça de puxada para cima (idêntica ao quadro 00:03 do LG ThinQ) */}
      <div className="lg-bottom-nav__pull-bar" aria-hidden="true">
        <span className="lg-bottom-nav__grabber" />
      </div>

      <div className="lg-bottom-nav__grid lg-bottom-nav__grid--4">
        <button
          type="button"
          className="lg-bottom-nav__item"
          onClick={() => {
            haptic.tap();
            onBack?.();
          }}
          aria-label="Voltar"
        >
          <span className="lg-bottom-nav__icon">
            <ArrowLeft size={20} strokeWidth={1.9} aria-hidden="true" />
          </span>
          <span className="lg-bottom-nav__label">Voltar</span>
        </button>

        <button
          type="button"
          className={`lg-bottom-nav__item${isHome ? " is-active" : ""}`}
          onClick={() => {
            haptic.tap();
            onHome?.();
          }}
          aria-label="Início"
          aria-current={isHome ? "page" : undefined}
        >
          <span className="lg-bottom-nav__icon">
            <Home size={20} strokeWidth={isHome ? 2.2 : 1.9} aria-hidden="true" />
          </span>
          <span className="lg-bottom-nav__label">Início</span>
        </button>

        <button
          type="button"
          className={`lg-bottom-nav__item${page !== "library" && !isRemoteActive ? " is-active" : ""}`}
          onClick={() => {
            haptic.tap();
            onMultitask?.();
          }}
          aria-label="Multitarefa e alternância de abas"
        >
          <span className="lg-bottom-nav__icon">
            <MultitaskIcon size={19} />
            {hasRunningGame && (
              <span className="tabbar__live" aria-label="Jogo em execução" />
            )}
          </span>
          <span className="lg-bottom-nav__label">Multitarefa</span>
        </button>

        <button
          type="button"
          className={`lg-bottom-nav__item lg-bottom-nav__item--remote${isRemoteActive ? " is-active" : ""}`}
          onClick={() => {
            haptic.select();
            onOpenRemote?.();
          }}
          aria-label="Abrir Controle Remoto e Touchpad (ou deslize para cima)"
          title="Toque ou deslize para cima para abrir o Touchpad"
        >
          <span className="lg-bottom-nav__icon">
            <RemoteMiniIcon size={19} />
          </span>
          <span className="lg-bottom-nav__label">Controle</span>
        </button>
      </div>
    </nav>
  );
}
