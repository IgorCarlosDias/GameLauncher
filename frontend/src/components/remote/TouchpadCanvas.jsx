import React, { useRef, useEffect, useState, useId } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  MousePointer,
  Volume2,
  VolumeX,
} from "lucide-react";
import { systemApi } from "../../api";
import { wsClient } from "../../hooks/useWebSocket";
import { haptic } from "../../lib/haptics";
import LgScrollWheel from "./LgScrollWheel";
import {
  applyAdaptiveAngleSnap,
  createAngleSnapState,
  resetAngleSnapState,
} from "../../lib/touchpadMotion";

function DirectionalToggleIcon({ size = 20 }) {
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
      <path d="M9.5 6.5 12 4l2.5 2.5" />
      <path d="M9.5 17.5 12 20l2.5-2.5" />
      <path d="M6.5 9.5 4 12l2.5 2.5" />
      <path d="M17.5 9.5 20 12l-2.5 2.5" />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Superfície de Touchpad estilo LG Magic Remote:
 * - Retângulo escuro minimalista (#0d0e10) com cantos bem arredondados
 * - Topo esquerdo: botão de Mudo (Volume)
 * - Canto inferior esquerdo: alterna entre Touchpad (cursor livre) e D-Pad (↑↓←→ + OK)
 * - Borda direita: roda vertical de rolagem estilo LG (LgScrollWheel)
 * - Suporta WebSocket ultrarrápido (<1ms), corretor de linha reta, toque curto = clique esquerdo
 *   e toque simultâneo com 2 dedos = clique direito
 */
export default function TouchpadCanvas({
  sensitivity = 2.1,
  angleSnapEnabled = true,
  pcOnline = true,
  muted = false,
  onToggleMute,
  onScroll,
  onSendKey,
}) {
  const rawPatternId = useId();
  const gridPatternId = `touchpad-grid-${rawPatternId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const [padMode, setPadMode] = useState("touchpad"); // 'touchpad' | 'dpad'

  const angleSnapEnabledRef = useRef(angleSnapEnabled);
  useEffect(() => {
    angleSnapEnabledRef.current = angleSnapEnabled;
    if (!angleSnapEnabled) {
      const state = touchStateRef.current;
      state.snapLockedAxis = null;
      state.snapLockStrength = 0;
      resetAngleSnapState(state.angleSnap, performance.now());
    }
  }, [angleSnapEnabled]);

  const canvasRef = useRef(null);
  const ctxRef = useRef(null);
  const rectRef = useRef({ left: 0, top: 0, width: 300, height: 220, dpr: 1 });

  const touchStateRef = useRef({
    lastX: 0,
    lastY: 0,
    startX: 0,
    startY: 0,
    startTime: 0,
    lastTouchTime: 0,
    moved: false,
    twoFingerTap: false,
    twoFingerStartTime: 0,
    accumX: 0,
    accumY: 0,
    sending: false,
    moveRafId: null,
    isTouching: false,
    mouseDown: false,
    currentLocalX: 0,
    currentLocalY: 0,
    points: [],
    ripples: [],
    animFrameId: null,
    angleSnap: createAngleSnapState(),
    snapLockedAxis: null,
    snapLockStrength: 0,
  });

  function updateCanvasMetrics() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    rectRef.current = {
      left: rect.left,
      top: rect.top,
      width: rect.width || 300,
      height: rect.height || 220,
      dpr,
    };

    const targetW = Math.round(rectRef.current.width * dpr);
    const targetH = Math.round(rectRef.current.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      ctxRef.current =
        canvas.getContext("2d", { alpha: true, desynchronized: true }) || canvas.getContext("2d");
    } else if (!ctxRef.current) {
      ctxRef.current =
        canvas.getContext("2d", { alpha: true, desynchronized: true }) || canvas.getContext("2d");
    }
  }

  function flushTouchpadMove() {
    const state = touchStateRef.current;
    state.moveRafId = null;

    const sendX = Math.trunc(state.accumX);
    const sendY = Math.trunc(state.accumY);
    if (sendX === 0 && sendY === 0) return;

    const sentViaWs = wsClient.send({
      action: "MOUSE_MOVE",
      dx: sendX,
      dy: sendY,
    });

    if (sentViaWs) {
      state.accumX -= sendX;
      state.accumY -= sendY;
      return;
    }

    if (state.sending) return;
    state.accumX -= sendX;
    state.accumY -= sendY;
    state.sending = true;

    systemApi
      .mouseMove(sendX, sendY)
      .catch(() => {})
      .finally(() => {
        state.sending = false;
        if (Math.abs(state.accumX) >= 1 || Math.abs(state.accumY) >= 1) {
          scheduleMoveFlush();
        }
      });
  }

  function scheduleMoveFlush() {
    const state = touchStateRef.current;
    if (state.moveRafId !== null) return;
    state.moveRafId = requestAnimationFrame(flushTouchpadMove);
  }

  function sendFastClick(button = "left") {
    if (wsClient.send({ action: "MOUSE_CLICK", button })) {
      return;
    }
    systemApi.mouseClick(button).catch(() => {});
  }

  function startTrailAnimation() {
    if (touchStateRef.current.animFrameId) return;

    const renderFrame = () => {
      const canvas = canvasRef.current;
      if (!canvas) {
        touchStateRef.current.animFrameId = null;
        return;
      }

      if (!ctxRef.current) {
        updateCanvasMetrics();
      }
      const ctx = ctxRef.current;
      if (!ctx) {
        touchStateRef.current.animFrameId = null;
        return;
      }

      const { width, height, dpr } = rectRef.current;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const now = performance.now();
      const trailLifetime = 260;
      const rippleLifetime = 340;

      const state = touchStateRef.current;
      while (state.points.length > 0 && now - state.points[0].time >= trailLifetime) {
        state.points.shift();
      }
      while (state.ripples.length > 0 && now - state.ripples[0].time >= rippleLifetime) {
        state.ripples.shift();
      }

      // Guia pontilhada discreta (bronze fosco) quando o corretor de linha reta está ativo
      if (state.isTouching && state.snapLockedAxis && state.snapLockStrength > 0.35) {
        const guideAlpha = Math.min(0.42, (state.snapLockStrength - 0.35) * 0.62);
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([3, 6]);
        ctx.lineCap = "round";
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = `rgba(212, 148, 62, ${guideAlpha})`;
        if (state.snapLockedAxis === "x") {
          ctx.moveTo(16, state.currentLocalY);
          ctx.lineTo(width - 48, state.currentLocalY);
        } else {
          ctx.moveTo(state.currentLocalX, 16);
          ctx.lineTo(state.currentLocalX, height - 16);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Ripples de toque (titânio discreto, zero neon)
      for (let i = 0; i < state.ripples.length; i++) {
        const r = state.ripples[i];
        const progress = (now - r.time) / rippleLifetime;
        const radius = 6 + progress * 22;
        const alpha = (1 - progress) * 0.42;
        ctx.beginPath();
        ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(212, 148, 62, ${alpha})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Rastro tátil discreto
      const pts = state.points;
      if (pts.length > 1) {
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        for (let i = 1; i < pts.length; i++) {
          const prev = pts[i - 1];
          const curr = pts[i];
          const age = (now - curr.time) / trailLifetime;
          const life = Math.max(0, 1 - age);

          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(curr.x, curr.y);

          ctx.strokeStyle = `rgba(216, 220, 230, ${life * 0.42})`;
          ctx.lineWidth = Math.max(1.3, 3.6 * life);
          ctx.stroke();
        }
      }

      // Ponto sutil sob o dedo
      if (state.isTouching) {
        ctx.beginPath();
        ctx.arc(state.currentLocalX, state.currentLocalY, 11, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
        ctx.fill();

        ctx.beginPath();
        ctx.arc(state.currentLocalX, state.currentLocalY, 3.8, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(241, 242, 244, 0.9)";
        ctx.fill();
      }

      ctx.restore();

      if (state.isTouching || state.points.length > 0 || state.ripples.length > 0) {
        state.animFrameId = requestAnimationFrame(renderFrame);
      } else {
        state.animFrameId = null;
      }
    };

    touchStateRef.current.animFrameId = requestAnimationFrame(renderFrame);
  }

  function recordTrailPoint(clientX, clientY, addRipple = false) {
    const { left, top } = rectRef.current;
    const x = clientX - left;
    const y = clientY - top;
    const now = performance.now();

    const state = touchStateRef.current;
    state.currentLocalX = x;
    state.currentLocalY = y;
    state.points.push({ x, y, time: now });
    if (state.points.length > 26) {
      state.points.shift();
    }
    if (addRipple) {
      state.ripples.push({ x, y, time: now });
    }
    startTrailAnimation();
  }

  function accumulatePointerDelta(clientX, clientY) {
    const state = touchStateRef.current;
    const rawDx = clientX - state.lastX;
    const rawDy = clientY - state.lastY;
    state.lastX = clientX;
    state.lastY = clientY;

    if (rawDx === 0 && rawDy === 0) return;

    const totalDistFromStart = Math.hypot(clientX - state.startX, clientY - state.startY);
    if (totalDistFromStart > 4.5) {
      state.moved = true;
    }

    const snapped = applyAdaptiveAngleSnap(
      state.angleSnap,
      rawDx,
      rawDy,
      performance.now(),
      { enabled: angleSnapEnabledRef.current }
    );
    state.snapLockedAxis = snapped.lockedAxis;
    state.snapLockStrength = snapped.lockStrength;

    const baseSens = Number(sensitivity) || 2.1;
    const stepSpeed = Math.hypot(snapped.dx, snapped.dy);
    const ballisticFactor = 1 + Math.min(1.25, stepSpeed * 0.028);
    const effectiveSens = baseSens * ballisticFactor;

    state.accumX += snapped.dx * effectiveSens;
    state.accumY += snapped.dy * effectiveSens;

    if (Math.abs(state.accumX) >= 1 || Math.abs(state.accumY) >= 1) {
      scheduleMoveFlush();
    }
  }

  function handleTouchStart(e) {
    if (padMode !== "touchpad") return;
    updateCanvasMetrics();
    const state = touchStateRef.current;
    state.lastTouchTime = Date.now();
    const touches = e.targetTouches || e.touches;
    if (touches.length === 1) {
      const t = touches[0];
      state.lastX = t.clientX;
      state.lastY = t.clientY;
      state.startX = t.clientX;
      state.startY = t.clientY;
      state.startTime = Date.now();
      state.moved = false;
      state.twoFingerTap = false;
      state.isTouching = true;
      state.accumX = 0;
      state.accumY = 0;
      state.snapLockedAxis = null;
      state.snapLockStrength = 0;
      resetAngleSnapState(state.angleSnap, performance.now());
      recordTrailPoint(t.clientX, t.clientY, true);
    } else if (touches.length === 2) {
      state.moved = true;
      state.twoFingerTap = true;
      state.twoFingerStartTime = Date.now();
    }
  }

  function handleTouchMove(e) {
    if (padMode !== "touchpad") return;
    const state = touchStateRef.current;
    state.lastTouchTime = Date.now();
    const touches = e.targetTouches || e.touches;
    if (touches.length !== 1) return;
    const t = touches[0];
    recordTrailPoint(t.clientX, t.clientY, false);
    accumulatePointerDelta(t.clientX, t.clientY);
  }

  function handleTouchEnd(e) {
    if (padMode !== "touchpad") return;
    const state = touchStateRef.current;
    state.lastTouchTime = Date.now();
    const remaining = (e.targetTouches || e.touches || []).length;

    if (remaining === 0 && state.twoFingerTap) {
      state.twoFingerTap = false;
      state.isTouching = false;
      if (Date.now() - state.twoFingerStartTime < 300) {
        haptic.select();
        sendFastClick("right");
      }
      return;
    }

    if (remaining > 0) return;

    state.isTouching = false;
    state.snapLockedAxis = null;
    state.snapLockStrength = 0;
    resetAngleSnapState(state.angleSnap, performance.now());
    startTrailAnimation();
    flushTouchpadMove();
    const elapsed = Date.now() - state.startTime;
    if (!state.moved && elapsed < 260) {
      state.ripples.push({
        x: state.currentLocalX,
        y: state.currentLocalY,
        time: performance.now(),
      });
      startTrailAnimation();
      haptic.tap();
      sendFastClick("left");
    }
  }

  function handleMouseDown(e) {
    if (padMode !== "touchpad") return;
    const state = touchStateRef.current;
    if (Date.now() - state.lastTouchTime < 800) return;
    updateCanvasMetrics();
    state.mouseDown = true;
    state.isTouching = true;
    state.lastX = e.clientX;
    state.lastY = e.clientY;
    state.startX = e.clientX;
    state.startY = e.clientY;
    state.moved = false;
    state.accumX = 0;
    state.accumY = 0;
    state.snapLockedAxis = null;
    state.snapLockStrength = 0;
    resetAngleSnapState(state.angleSnap, performance.now());
    recordTrailPoint(e.clientX, e.clientY, true);
  }

  function handleMouseMove(e) {
    if (padMode !== "touchpad") return;
    const state = touchStateRef.current;
    if (!state.mouseDown) return;
    recordTrailPoint(e.clientX, e.clientY, false);
    accumulatePointerDelta(e.clientX, e.clientY);
  }

  function handleMouseUp() {
    if (padMode !== "touchpad") return;
    const state = touchStateRef.current;
    if (!state.mouseDown) return;
    state.mouseDown = false;
    state.isTouching = false;
    state.snapLockedAxis = null;
    state.snapLockStrength = 0;
    resetAngleSnapState(state.angleSnap, performance.now());
    startTrailAnimation();
    flushTouchpadMove();
  }

  function handleClick(e) {
    if (padMode !== "touchpad") return;
    const state = touchStateRef.current;
    if (Date.now() - state.lastTouchTime < 800) return;
    if (state.moved) return;
    recordTrailPoint(e.clientX, e.clientY, true);
    haptic.tap();
    sendFastClick("left");
  }

  useEffect(() => {
    if (padMode !== "touchpad") return undefined;
    updateCanvasMetrics();
    const canvas = canvasRef.current;
    let observer = null;
    if (canvas && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => updateCanvasMetrics());
      observer.observe(canvas);
    } else {
      window.addEventListener("resize", updateCanvasMetrics);
    }

    const touchState = touchStateRef.current;
    return () => {
      if (observer) {
        observer.disconnect();
      } else {
        window.removeEventListener("resize", updateCanvasMetrics);
      }
      if (touchState.animFrameId) {
        cancelAnimationFrame(touchState.animFrameId);
      }
      if (touchState.moveRafId) {
        cancelAnimationFrame(touchState.moveRafId);
      }
    };
  }, [padMode]);

  function stopOverlayPropagation(e) {
    e.stopPropagation();
  }

  return (
    <div className="touchpad-container lg-touchpad">
      {padMode === "touchpad" ? (
        <div
          className="touchpad-surface"
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onClick={handleClick}
        >
          <svg className="touchpad-grid" aria-hidden="true">
            <defs>
              <pattern
                id={gridPatternId}
                width="32"
                height="32"
                patternUnits="userSpaceOnUse"
              >
                <circle cx="16" cy="16" r="0.85" fill="rgba(255, 255, 255, 0.055)" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill={`url(#${gridPatternId})`} />
          </svg>

          <div className="gl-touchpad-watermark" aria-hidden="true">
            <span className="gl-touchpad-watermark__cross" />
          </div>

          <canvas ref={canvasRef} className="touchpad-canvas" />
        </div>
      ) : (
        /* Modo D-Pad Direcional (alternado pelo ícone inferior esquerdo, como no LG ThinQ) */
        <div className="lg-pad-dpad-stage" role="group" aria-label="Controle Direcional">
          <div className="lg-pad-dpad">
            <button
              type="button"
              className="lg-pad-dpad__btn lg-pad-dpad__up"
              disabled={!pcOnline}
              onClick={() => onSendKey?.("up")}
              aria-label="Cima"
            >
              <ChevronUp size={26} />
            </button>
            <button
              type="button"
              className="lg-pad-dpad__btn lg-pad-dpad__left"
              disabled={!pcOnline}
              onClick={() => onSendKey?.("left")}
              aria-label="Esquerda"
            >
              <ChevronLeft size={26} />
            </button>
            <button
              type="button"
              className="lg-pad-dpad__btn lg-pad-dpad__ok"
              disabled={!pcOnline}
              onClick={() => onSendKey?.("enter", "Enter")}
              aria-label="Confirmar (OK / Enter)"
            >
              OK
            </button>
            <button
              type="button"
              className="lg-pad-dpad__btn lg-pad-dpad__right"
              disabled={!pcOnline}
              onClick={() => onSendKey?.("right")}
              aria-label="Direita"
            >
              <ChevronRight size={26} />
            </button>
            <button
              type="button"
              className="lg-pad-dpad__btn lg-pad-dpad__down"
              disabled={!pcOnline}
              onClick={() => onSendKey?.("down")}
              aria-label="Baixo"
            >
              <ChevronDown size={26} />
            </button>
          </div>
        </div>
      )}

      {/* Canto Superior Esquerdo: Mudo / Volume (idêntico às 3 imagens de referência) */}
      <button
        type="button"
        className={`lg-pad-corner-btn lg-pad-corner-btn--top-left${muted ? " is-muted" : ""}`}
        disabled={!pcOnline}
        onPointerDown={stopOverlayPropagation}
        onTouchStart={stopOverlayPropagation}
        onMouseDown={stopOverlayPropagation}
        onClick={(e) => {
          e.stopPropagation();
          onToggleMute?.();
        }}
        aria-label={muted ? "Ativar som do PC" : "Silenciar som do PC"}
        title={muted ? "Ativar som (Mudo ativo)" : "Silenciar PC"}
      >
        {muted ? <VolumeX size={21} strokeWidth={1.9} /> : <Volume2 size={21} strokeWidth={1.9} />}
      </button>

      {/* Canto Inferior Esquerdo: Alternador Touchpad ↔ D-Pad (idêntico às 3 imagens de referência) */}
      <button
        type="button"
        className={`lg-pad-corner-btn lg-pad-corner-btn--bottom-left${padMode === "dpad" ? " is-active" : ""}`}
        onPointerDown={stopOverlayPropagation}
        onTouchStart={stopOverlayPropagation}
        onMouseDown={stopOverlayPropagation}
        onClick={(e) => {
          e.stopPropagation();
          haptic.select();
          setPadMode((prev) => (prev === "touchpad" ? "dpad" : "touchpad"));
        }}
        aria-label={padMode === "touchpad" ? "Alternar para setas direcionais" : "Alternar para touchpad"}
        title={padMode === "touchpad" ? "Alternar para modo direcional (D-Pad)" : "Voltar para modo Touchpad"}
      >
        {padMode === "touchpad" ? <DirectionalToggleIcon size={21} /> : <MousePointer size={19} strokeWidth={1.9} />}
      </button>

      {/* Borda Direita: Barra Vertical de Rolagem Estilo LG */}
      <LgScrollWheel disabled={!pcOnline} onScroll={onScroll} />
    </div>
  );
}
