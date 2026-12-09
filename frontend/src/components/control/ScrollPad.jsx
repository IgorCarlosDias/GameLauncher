import { useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { haptic } from "../../lib/haptics";

const SCROLL_STEP_PX = 9; // pixels de arrasto por pulso de rolagem
const SCROLL_DELTA_PER_TICK = 48; // delta enviado ao Windows por pulso
const TAP_SCROLL_DELTA = 110;
const MAX_NUDGE = 14; // deslocamento visual máximo do marcador

/**
 * Faixa de rolagem central da barra de botões do trackpad (como a área entre os botões de um
 * notebook): arraste para cima/baixo para rolar continuamente; toque na metade de cima ou de
 * baixo para um passo. Isola os eventos para não mover o cursor.
 */
export default function ScrollPad({ disabled = false, onScroll }) {
  const ref = useRef(null);
  const [nudge, setNudge] = useState(0);
  const [active, setActive] = useState(false);
  const drag = useRef({ on: false, id: null, startY: 0, lastY: 0, acc: 0, moved: false });

  const stop = (e) => e.stopPropagation();

  function onDown(e) {
    e.stopPropagation();
    if (disabled) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    try {
      ref.current?.setPointerCapture?.(e.pointerId);
    } catch {
      // Sem pointer capture: segue sem ele
    }
    drag.current = { on: true, id: e.pointerId, startY: e.clientY, lastY: e.clientY, acc: 0, moved: false };
    setActive(true);
  }

  function onMove(e) {
    e.stopPropagation();
    const st = drag.current;
    if (!st.on || st.id !== e.pointerId || disabled) return;
    const dy = e.clientY - st.lastY;
    st.lastY = e.clientY;
    if (Math.abs(e.clientY - st.startY) > 4) st.moved = true;
    setNudge(Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, e.clientY - st.startY)));
    st.acc += dy;
    while (Math.abs(st.acc) >= SCROLL_STEP_PX) {
      const dir = st.acc > 0 ? -1 : 1; // arrastar para baixo rola para baixo (delta negativo)
      st.acc -= (st.acc > 0 ? 1 : -1) * SCROLL_STEP_PX;
      onScroll?.(dir * SCROLL_DELTA_PER_TICK);
    }
  }

  function onEnd(e) {
    e.stopPropagation();
    const st = drag.current;
    if (!st.on || st.id !== e.pointerId) return;
    const el = ref.current;
    try {
      if (el?.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
    } catch {
      // Silencioso
    }
    if (!st.moved && el && !disabled) {
      const rect = el.getBoundingClientRect();
      const up = e.clientY - rect.top < rect.height / 2;
      haptic.tap();
      onScroll?.(up ? TAP_SCROLL_DELTA : -TAP_SCROLL_DELTA);
    }
    st.on = false;
    st.id = null;
    setActive(false);
    setNudge(0);
  }

  return (
    <div
      ref={ref}
      className={`scroll-pad${active ? " is-active" : ""}${disabled ? " is-disabled" : ""}`}
      role="slider"
      aria-label="Rolagem: arraste para cima ou para baixo"
      aria-orientation="vertical"
      aria-valuemin={-MAX_NUDGE}
      aria-valuemax={MAX_NUDGE}
      aria-valuenow={Math.round(nudge)}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onEnd}
      onPointerCancel={onEnd}
      onTouchStart={stop}
      onTouchMove={stop}
      onTouchEnd={stop}
      onMouseDown={stop}
      onClick={stop}
    >
      <ChevronUp size={14} aria-hidden="true" />
      <span className="scroll-pad__grip" style={{ transform: `translate3d(0, ${nudge}px, 0)` }} aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <ChevronDown size={14} aria-hidden="true" />
    </div>
  );
}
