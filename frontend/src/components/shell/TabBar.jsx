import { useEffect, useRef } from "react";
import { haptic } from "../../lib/haptics";
import { NAV_TABS } from "../layout/navTabs";

/**
 * Barra de abas inferior (mobile). Quatro destinos com rótulo, indicador fino em Terracota
 * na aba ativa e marcador discreto quando há jogo em execução. Mede a própria altura para
 * que o conteúdo reserve o espaço exato (variável --dock-measured).
 */
export default function TabBar({ page, onNavigate, hasRunningGame, onHeightChange }) {
  const barRef = useRef(null);

  useEffect(() => {
    const el = barRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const report = () => onHeightChange?.(Math.round(el.getBoundingClientRect().height));
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeightChange]);

  return (
    <nav ref={barRef} className="tab-bar" aria-label="Navegação principal">
      {NAV_TABS.map(({ id, label, Icon }) => {
        const active = page === id;
        return (
          <button
            key={id}
            type="button"
            className={`tab-bar__item${active ? " is-active" : ""}`}
            aria-current={active ? "page" : undefined}
            onClick={() => {
              if (active) return;
              haptic.tap();
              onNavigate(id);
            }}
          >
            <span className="tab-bar__icon">
              <Icon size={21} strokeWidth={active ? 2.2 : 1.8} aria-hidden="true" />
              {id === "library" && hasRunningGame ? (
                <i className="tab-bar__badge" aria-label="Jogo em execução" />
              ) : null}
            </span>
            <span className="tab-bar__label">{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
