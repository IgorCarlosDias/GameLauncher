import { useRef, useState } from "react";
import { haptic } from "../../lib/haptics";

const MAX_OFFSET_RATIO = 0.28; // deslocamento máximo visual do bloco preto dentro da trilha cinza
const SCROLL_STEP_PX = 9; // pixels de arrasto por pulso de scroll
const SCROLL_DELTA_PER_TICK = 48; // delta enviado ao Windows por pulso
const TAP_SCROLL_DELTA = 110;

/**
 * Barra vertical de rolagem estilo roda física do controle LG ThinQ:
 * - Trilha cinza vertical arredondada na lateral direita do touchpad
 * - Bloco interno preto com linha divisória central que desliza com o dedo e retorna suavemente ao centro
 * - Isola completamente eventos de toque/mouse para não interferir no cursor do touchpad
 */
export default function LgScrollWheel({ disabled = false, onScroll }) {
  const trackRef = useRef(null);
  const [thumbOffset, setThumbOffset] = useState(0);
  const [dragging, setDragging] = useState(false);

  const dragRef = useRef({
    active: false,
    pointerId: null,
    startY: 0,
    lastY: 0,
    accumPx: 0,
    moved: false,
  });

  function stopBubble(e) {
    e.stopPropagation();
  }

  function handlePointerDown(e) {
    e.stopPropagation();
    if (disabled) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    const el = trackRef.current;
    if (el && typeof el.setPointerCapture === "function") {
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Ignora se pointer capture não suportado
      }
    }

    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startY: e.clientY,
      lastY: e.clientY,
      accumPx: 0,
      moved: false,
    };
    setDragging(true);
  }

  function handlePointerMove(e) {
    e.stopPropagation();
    const state = dragRef.current;
    if (!state.active || state.pointerId !== e.pointerId || disabled) return;

    const dy = e.clientY - state.lastY;
    state.lastY = e.clientY;
    if (Math.abs(e.clientY - state.startY) > 4) {
      state.moved = true;
    }

    // Move o bloco preto proporcionalmente dentro da trilha
    const trackHeight = trackRef.current?.clientHeight || 180;
    const maxOffset = Math.max(18, trackHeight * MAX_OFFSET_RATIO);
    const totalDy = e.clientY - state.startY;
    const clamped = Math.max(-maxOffset, Math.min(maxOffset, totalDy));
    setThumbOffset(clamped);

    // Acumula movimento e dispara scroll contínuo (arrastar para cima = rolar para cima = delta positivo)
    state.accumPx += dy;
    while (Math.abs(state.accumPx) >= SCROLL_STEP_PX) {
      const dir = state.accumPx > 0 ? -1 : 1; // baixo -> -delta (scroll down), cima -> +delta (scroll up)
      state.accumPx -= (state.accumPx > 0 ? 1 : -1) * SCROLL_STEP_PX;
      onScroll?.(dir * SCROLL_DELTA_PER_TICK);
    }
  }

  function handlePointerEnd(e) {
    e.stopPropagation();
    const state = dragRef.current;
    if (!state.active || state.pointerId !== e.pointerId) return;

    const el = trackRef.current;
    if (el && typeof el.releasePointerCapture === "function") {
      try {
        if (el.hasPointerCapture(e.pointerId)) {
          el.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Silencioso
      }
    }

    // Toque simples sem arrastar: metade superior rola para cima, metade inferior rola para baixo
    if (!state.moved && el && !disabled) {
      const rect = el.getBoundingClientRect();
      const relY = e.clientY - rect.top;
      const isTopHalf = relY < rect.height / 2;
      haptic.tap();
      onScroll?.(isTopHalf ? TAP_SCROLL_DELTA : -TAP_SCROLL_DELTA);
    }

    state.active = false;
    state.pointerId = null;
    setDragging(false);
    setThumbOffset(0);
  }

  return (
    <div
      ref={trackRef}
      className={`lg-scroll-wheel${dragging ? " is-dragging" : ""}${disabled ? " is-disabled" : ""}`}
      role="slider"
      aria-label="Roda de rolagem vertical do mouse"
      aria-orientation="vertical"
      aria-valuemin={-100}
      aria-valuemax={100}
      aria-valuenow={Math.round(thumbOffset)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onTouchStart={stopBubble}
      onTouchMove={stopBubble}
      onTouchEnd={stopBubble}
      onMouseDown={stopBubble}
      onClick={stopBubble}
    >
      <div
        className="lg-scroll-wheel__thumb"
        style={{ transform: `translate3d(0, ${thumbOffset}px, 0)` }}
        aria-hidden="true"
      >
        <span className="lg-scroll-wheel__divider" />
      </div>
    </div>
  );
}
