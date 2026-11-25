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

/**
 * Barra de navegação inferior fixa estilo Controle LG (3 ações principais):
 * Voltar | Início | Multitarefa
 * Mede sua própria altura dinamicamente para manter o padding-bottom exato sem cortar conteúdo.
 */
export default function BottomDock({
  page,
  hasRunningGame,
  onBack,
  onHome,
  onMultitask,
  onHeightChange,
}) {
  const dockRef = useRef(null);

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

  const isHome = page === "library";

  return (
    <nav ref={dockRef} className="dock lg-bottom-nav" aria-label="Navegação inferior">
      <div className="lg-bottom-nav__grid">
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
            <ArrowLeft size={21} strokeWidth={1.9} aria-hidden="true" />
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
            <Home size={21} strokeWidth={isHome ? 2.2 : 1.9} aria-hidden="true" />
          </span>
          <span className="lg-bottom-nav__label">Início</span>
        </button>

        <button
          type="button"
          className={`lg-bottom-nav__item${!isHome ? " is-active" : ""}`}
          onClick={() => {
            haptic.tap();
            onMultitask?.();
          }}
          aria-label="Multitarefa e alternância de abas"
        >
          <span className="lg-bottom-nav__icon">
            <MultitaskIcon size={20} />
            {hasRunningGame && (
              <span className="tabbar__live" aria-label="Jogo em execução" />
            )}
          </span>
          <span className="lg-bottom-nav__label">Multitarefa</span>
        </button>
      </div>
    </nav>
  );
}
