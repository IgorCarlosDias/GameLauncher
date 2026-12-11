import React, { useRef, useEffect } from "react";
import { systemApi } from "../../api";
import { wsClient } from "../../hooks/useWebSocket";
import { haptic } from "../../lib/haptics";
import {
  applyAdaptiveAngleSnap,
  createAngleSnapState,
  resetAngleSnapState,
} from "../../lib/touchpadMotion";
import {
  accumulateTouchpadDelta,
  getTouchpadSensitivity,
  touchpadGain,
} from "../../lib/touchpadSensitivity";

// ~100 mensagens de movimento: acima disso a rede não está dando conta e os deltas passam a ser somados
const MOVE_BACKPRESSURE_BYTES = 4096;

/**
 * Superfície do trackpad do SyncRemote PC (somente a área de movimento; botões, rolagem e
 * setas ficam em componentes próprios da tela de Controle).
 * - Movimento via WebSocket com fallback HTTP e corretor de linha reta opcional
 * - Toque curto = clique esquerdo; toque simultâneo com 2 dedos = clique direito
 * - Rastro e guias desenhados em Areia e Terracota
 */
export default function TouchpadCanvas({
  angleSnapEnabled = true,
  pcOnline = true,
  children,
}) {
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
    accum: { x: 0, y: 0 }, // resto fracionário (px do PC) entre eventos consecutivos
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

    const sendX = Math.trunc(state.accum.x);
    const sendY = Math.trunc(state.accum.y);
    if (sendX === 0 && sendY === 0) return;

    // Rede lenta: o socket ainda tem fila. Segura o movimento no acumulador (o próximo envio leva a soma)
    // em vez de empilhar mensagens na memória do celular, o que atrasava o PING e derrubava a conexão.
    if (wsClient.bufferedAmount > MOVE_BACKPRESSURE_BYTES) {
      scheduleMoveFlush();
      return;
    }

    const sentViaWs = wsClient.send({
      action: "MOUSE_MOVE",
      dx: sendX,
      dy: sendY,
    });

    if (sentViaWs) {
      state.accum.x -= sendX;
      state.accum.y -= sendY;
      return;
    }

    if (state.sending) return;
    state.accum.x -= sendX;
    state.accum.y -= sendY;
    state.sending = true;

    systemApi
      .mouseMove(sendX, sendY)
      .catch(() => {})
      .finally(() => {
        state.sending = false;
        if (Math.abs(state.accum.x) >= 1 || Math.abs(state.accum.y) >= 1) {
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
        ctx.strokeStyle = `rgba(184, 74, 50, ${guideAlpha})`;
        if (state.snapLockedAxis === "x") {
          ctx.moveTo(16, state.currentLocalY);
          ctx.lineTo(width - 70, state.currentLocalY);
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
        ctx.strokeStyle = `rgba(184, 74, 50, ${alpha})`;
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

          ctx.strokeStyle = `rgba(245, 242, 236, ${life * 0.42})`;
          ctx.lineWidth = Math.max(1.3, 3.6 * life);
          ctx.stroke();
        }
      }

      // Ponto sutil sob o dedo
      if (state.isTouching) {
        ctx.beginPath();
        ctx.arc(state.currentLocalX, state.currentLocalY, 11, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(245, 242, 236, 0.08)";
        ctx.fill();

        ctx.beginPath();
        ctx.arc(state.currentLocalX, state.currentLocalY, 3.8, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(245, 242, 236, 0.92)";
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

    // Ganho direto do slider, lido do store a cada evento (nunca um valor preso em closure)
    const gain = touchpadGain(getTouchpadSensitivity());
    const { sendX, sendY } = accumulateTouchpadDelta(state.accum, snapped.dx, snapped.dy, gain);
    if (sendX !== 0 || sendY !== 0) {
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
      state.twoFingerTap = false;
      state.isTouching = true;
      state.accum.x = 0;
      state.accum.y = 0;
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
    const state = touchStateRef.current;
    state.lastTouchTime = Date.now();
    const touches = e.targetTouches || e.touches;
    if (touches.length !== 1) return;
    const t = touches[0];
    recordTrailPoint(t.clientX, t.clientY, false);
    accumulatePointerDelta(t.clientX, t.clientY);
  }

  function handleTouchEnd(e) {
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
    state.accum.x = 0;
    state.accum.y = 0;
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
    <div className={`trackpad-surface-wrap${pcOnline ? "" : " is-disabled"}`}>
      <div
        className="touchpad-surface trackpad-surface"
        aria-label="Trackpad: deslize para mover, toque para clicar, toque com dois dedos para clique direito"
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
        <div className="trackpad-hint" aria-hidden="true">
          <span>Deslize para mover</span>
          <span>Toque para clicar · dois dedos para clique direito</span>
        </div>
        <canvas ref={canvasRef} className="touchpad-canvas" />
      </div>
      {/* Controles sobrepostos dentro da caixa do trackpad (ex.: trilho Pg Up / Pg Down) */}
      {children}
    </div>
  );
}
