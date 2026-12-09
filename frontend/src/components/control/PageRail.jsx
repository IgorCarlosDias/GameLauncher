import { ChevronsDown, ChevronsUp } from "lucide-react";
import { usePersistentHold } from "../../hooks/useLongPress";
import { haptic } from "../../lib/haptics";
import ScrollPad from "./ScrollPad";

// Mesmo passo de página usado desde o controle anterior (rolagem de 98 por pulso)
const PAGE_STEP = 98;

function usePageHold(enabled, delta, onScroll) {
  const run = () => onScroll?.(delta);
  return usePersistentHold({
    enabled,
    keepAliveMs: 110,
    onDown: () => {
      haptic.tap();
      run();
    },
    onKeepAlive: run,
    onUp: () => {},
    onFallbackClick: () => {
      haptic.tap();
      run();
    },
  });
}

const stop = (e) => e.stopPropagation();

/**
 * Trilho vertical dentro da área do trackpad (borda direita): Pg Up no topo, faixa de rolagem
 * fina no meio e Pg Down embaixo. Segurar Pg Up/Pg Down repete a rolagem de página.
 * Os eventos não chegam à superfície do trackpad, então o cursor não se move.
 */
export default function PageRail({ disabled = false, onScroll }) {
  const up = usePageHold(!disabled, PAGE_STEP, onScroll);
  const down = usePageHold(!disabled, -PAGE_STEP, onScroll);

  return (
    <div
      className="page-rail"
      role="group"
      aria-label="Rolagem de página"
      onTouchStart={stop}
      onTouchMove={stop}
      onTouchEnd={stop}
      onMouseDown={stop}
      onMouseMove={stop}
      onMouseUp={stop}
      onClick={stop}
    >
      <button
        type="button"
        className={`page-rail__key${up.holding ? " is-holding" : ""}`}
        disabled={disabled}
        aria-label="Página acima (Pg Up)"
        {...up.handlers}
      >
        <ChevronsUp size={16} aria-hidden="true" />
        <span>Pg Up</span>
      </button>
      <ScrollPad disabled={disabled} onScroll={onScroll} />
      <button
        type="button"
        className={`page-rail__key${down.holding ? " is-holding" : ""}`}
        disabled={disabled}
        aria-label="Página abaixo (Pg Down)"
        {...down.handlers}
      >
        <span>Pg Dn</span>
        <ChevronsDown size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
