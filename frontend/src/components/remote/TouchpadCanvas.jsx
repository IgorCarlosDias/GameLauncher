import React, { useRef, useEffect, useState, useId } from "react";
import { systemApi } from "../../api";
import { wsClient } from "../../hooks/useWebSocket";
import { haptic } from "../../lib/haptics";
import {
  applyAdaptiveAngleSnap,
  createAngleSnapState,
  resetAngleSnapState,
} from "../../lib/touchpadMotion";

const ANGLE_SNAP_STORAGE_KEY = "gl_touchpad_angle_snap";

function loadAngleSnapPreference() {
  try {
    const saved = window.localStorage.getItem(ANGLE_SNAP_STORAGE_KEY);
    if (saved === "0" || saved === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export default function TouchpadCanvas({ sensitivity = 2.1 }) {
  const rawPatternId = useId();
  const gridPatternId = `touchpad-grid-${rawPatternId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const [angleSnapEnabled, setAngleSnapEnabled] = useState(loadAngleSnapPreference);
  const angleSnapEnabledRef = useRef(angleSnapEnabled);
  angleSnapEnabledRef.current = angleSnapEnabled;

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

  function toggleAngleSnap() {
    haptic.tap();
    setAngleSnapEnabled((prev) => {
      const next = !prev;
      angleSnapEnabledRef.current = next;
      try {
        window.localStorage.setItem(ANGLE_SNAP_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignora indisponibilidade de storage
      }
      if (!next) {
        const state = touchStateRef.current;
        state.snapLockedAxis = null;
        state.snapLockStrength = 0;
        resetAngleSnapState(state.angleSnap, performance.now());
      }
      return next;
    });
  }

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

    // Via WebSocket (fire-and-forget, latência <1ms e sem bloqueio de fila HTTP)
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

    // Fallback HTTP caso o WebSocket esteja reconectando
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
      const trailLifetime = 280;
      const rippleLifetime = 360;

      const state = touchStateRef.current;
      while (state.points.length > 0 && now - state.points[0].time >= trailLifetime) {
        state.points.shift();
      }
      while (state.ripples.length > 0 && now - state.ripples[0].time >= rippleLifetime) {
        state.ripples.shift();
      }

      // Guia pontilhada luminosa discreta quando o corretor de linha reta está ativo no eixo
      if (state.isTouching && state.snapLockedAxis && state.snapLockStrength > 0.35) {
        const guideAlpha = Math.min(0.42, (state.snapLockStrength - 0.35) * 0.65);
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([2, 6]);
        ctx.lineCap = "round";
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = `rgba(6, 182, 212, ${guideAlpha})`;
        if (state.snapLockedAxis === "x") {
          ctx.moveTo(12, state.currentLocalY);
          ctx.lineTo(width - 12, state.currentLocalY);
        } else {
          ctx.moveTo(state.currentLocalX, 12);
          ctx.lineTo(state.currentLocalX, height - 12);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Ondas de clique (ripples)
      for (let i = 0; i < state.ripples.length; i++) {
        const r = state.ripples[i];
        const progress = (now - r.time) / rippleLifetime;
        const radius = 6 + progress * 30;
        const alpha = (1 - progress) * 0.65;
        ctx.beginPath();
        ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(139, 92, 246, ${alpha})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Rastro neon acelerado por GPU (sem shadowBlur de CPU para manter 60/120fps no mobile)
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

          // Camada externa de glow (substitui shadowBlur pesado)
          ctx.strokeStyle = `rgba(139, 92, 246, ${life * 0.24})`;
          ctx.lineWidth = Math.max(3.5, 14 * life);
          ctx.stroke();

          // Camada intermediária neon
          ctx.strokeStyle = `rgba(139, 92, 246, ${life * 0.78})`;
          ctx.lineWidth = Math.max(1.6, 6.5 * life);
          ctx.stroke();

          // Núcleo brilhante
          ctx.strokeStyle = `rgba(196, 181, 253, ${life * 0.95})`;
          ctx.lineWidth = Math.max(0.8, 2.4 * life);
          ctx.stroke();
        }
      }

      // Halo pulsante sob o dedo
      if (state.isTouching) {
        const grad = ctx.createRadialGradient(
          state.currentLocalX,
          state.currentLocalY,
          2,
          state.currentLocalX,
          state.currentLocalY,
          22
        );
        grad.addColorStop(0, "rgba(224, 231, 255, 0.9)");
        grad.addColorStop(0.45, "rgba(139, 92, 246, 0.45)");
        grad.addColorStop(1, "rgba(59, 130, 246, 0)");

        ctx.beginPath();
        ctx.arc(state.currentLocalX, state.currentLocalY, 22, 0, Math.PI * 2);
        ctx.fillStyle = grad;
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
    if (state.points.length > 28) {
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
    // Curva suave de aceleração balística: precisão 1:1 em movimentos curtos e ganho progressivo em deslizes rápidos
    const ballisticFactor = 1 + Math.min(1.25, stepSpeed * 0.028);
    const effectiveSens = baseSens * ballisticFactor;

    state.accumX += snapped.dx * effectiveSens;
    state.accumY += snapped.dy * effectiveSens;

    if (Math.abs(state.accumX) >= 1 || Math.abs(state.accumY) >= 1) {
      scheduleMoveFlush();
    }
  }

  function handleTouchStart(e) {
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
      state.isTouching = true;
      state.accumX = 0;
      state.accumY = 0;
      state.snapLockedAxis = null;
      state.snapLockStrength = 0;
      resetAngleSnapState(state.angleSnap, performance.now());
      recordTrailPoint(t.clientX, t.clientY, true);
    } else if (touches.length === 2) {
      state.moved = true;
    }
  }

  function handleTouchMove(e) {
    const state = touchStateRef.current;
    state.lastTouchTime = Date.now();
    const touches = e.targetTouches || e.touches;
    if (touches.length !== 1) return;
    const t = touches[0];
    recordTrailPoint(t.clientX, t.clientY, false);
    accumulatePointerDelta(t.clientX, t.clientY);
  }

  function handleTouchEnd() {
    const state = touchStateRef.current;
    state.lastTouchTime = Date.now();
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

  // Mouse emulation for desktop testing
  function handleMouseDown(e) {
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
    const state = touchStateRef.current;
    if (!state.mouseDown) return;
    recordTrailPoint(e.clientX, e.clientY, false);
    accumulatePointerDelta(e.clientX, e.clientY);
  }

  function handleMouseUp() {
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
    const state = touchStateRef.current;
    if (Date.now() - state.lastTouchTime < 800) return;
    if (state.moved) return;
    recordTrailPoint(e.clientX, e.clientY, true);
    haptic.tap();
    sendFastClick("left");
  }

  useEffect(() => {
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
  }, []);

  return (
    <div className="touchpad-container">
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
              width="28"
              height="28"
              patternUnits="userSpaceOnUse"
            >
              {/* Linhas pontilhadas horizontal e vertical formando grade interna */}
              <path
                d="M 0 14 H 28 M 14 0 V 28"
                fill="none"
                stroke="rgba(167, 139, 250, 0.26)"
                strokeWidth="1.2"
                strokeDasharray="0.5 3.5"
                strokeDashoffset="-1.75"
                strokeLinecap="round"
              />
              {/* Ponto sutil na interseção de cada célula da grade */}
              <circle cx="14" cy="14" r="1.3" fill="rgba(196, 181, 253, 0.38)" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill={`url(#${gridPatternId})`} />
          {/* Guias centrais discretas para referência visual de linha reta */}
          <line
            x1="0"
            y1="50%"
            x2="100%"
            y2="50%"
            stroke="rgba(167, 139, 250, 0.34)"
            strokeWidth="1.15"
            strokeDasharray="1.5 4.5"
            strokeLinecap="round"
          />
          <line
            x1="50%"
            y1="0"
            x2="50%"
            y2="100%"
            stroke="rgba(167, 139, 250, 0.34)"
            strokeWidth="1.15"
            strokeDasharray="1.5 4.5"
            strokeLinecap="round"
          />
        </svg>

        <canvas ref={canvasRef} className="touchpad-canvas" />

        <div className="touchpad-watermark" aria-hidden="true">
          <span>Deslize para mover o cursor</span>
          <small>Toque curto para clicar</small>
        </div>
      </div>

      <button
        type="button"
        className={`touchpad-snap-toggle ${angleSnapEnabled ? "is-active" : ""}`}
        onClick={toggleAngleSnap}
        aria-pressed={angleSnapEnabled}
        title={
          angleSnapEnabled
            ? "Corretor de linha reta ativado (toque para desativar)"
            : "Corretor de linha reta desativado (toque para ativar)"
        }
      >
        <span className="touchpad-snap-dot" aria-hidden="true" />
        <span>Linha reta</span>
      </button>
    </div>
  );
}
