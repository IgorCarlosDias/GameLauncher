import { useEffect, useRef } from "react";
import QuickBar from "./QuickBar";
import { NAV_TABS } from "./navTabs";
import { haptic } from "../../lib/haptics";

/**
 * Barra inferior fixa mobile (100% opaca, z-50): controle de volume + navegação por abas.
 * Mede sua própria altura dinamicamente para manter o padding-bottom exato no conteúdo principal.
 */
export default function BottomDock({ page, onNavigate, pc, audio, hasRunningGame, onHeightChange }) {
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

  return (
    <nav ref={dockRef} className="dock" aria-label="Navegação principal">
      <QuickBar pc={pc} audio={audio} />

      <div className="tabbar" role="tablist">
        {NAV_TABS.map(({ id, label, Icon }) => {
          const active = page === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`tabbar__item${active ? " is-active" : ""}`}
              onClick={() => {
                if (!active) {
                  haptic.tap();
                  onNavigate(id);
                }
              }}
            >
              <span className="tabbar__icon">
                <Icon size={21} strokeWidth={active ? 2.4 : 1.9} aria-hidden="true" />
                {id === "library" && hasRunningGame && (
                  <span className="tabbar__live" aria-label="Jogo em execução" />
                )}
              </span>
              <span className="tabbar__label">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
