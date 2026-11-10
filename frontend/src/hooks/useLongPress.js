import { useEffect, useRef, useState } from "react";
import { haptic } from "../lib/haptics";

/**
 * Toque curto = `onPress` (via click, então rolar a lista nunca dispara).
 * Toque longo = `onLongPress`, com vibração e sem disparar o `onPress` ao soltar.
 */
export function useLongPress({ onPress, onLongPress, delay = 450, tolerance = 10 }) {
  const [holding, setHolding] = useState(false);
  const timerRef = useRef(null);
  const originRef = useRef({ x: 0, y: 0 });
  const firedRef = useRef(false);

  const cancel = () => {
    clearTimeout(timerRef.current);
    timerRef.current = null;
    setHolding(false);
  };

  const handlers = {
    onPointerDown(e) {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      firedRef.current = false;
      originRef.current = { x: e.clientX, y: e.clientY };
      setHolding(true);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        firedRef.current = true;
        setHolding(false);
        haptic.select();
        onLongPress?.();
      }, delay);
    },
    onPointerMove(e) {
      if (!timerRef.current) return;
      const dx = e.clientX - originRef.current.x;
      const dy = e.clientY - originRef.current.y;
      if (dx * dx + dy * dy > tolerance * tolerance) cancel();
    },
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerCancel: cancel,
    onClick(e) {
      if (firedRef.current) {
        firedRef.current = false;
        e.preventDefault();
        return;
      }
      onPress?.(e);
    },
    onContextMenu(e) {
      e.preventDefault();
    },
  };

  return { holding, handlers };
}

/**
 * Persistência de botão pressionado (segurar mantém o comando ativo no host até soltar).
 */
export function usePersistentHold({
  enabled = true,
  onDown,
  onKeepAlive,
  onUp,
  onFallbackClick,
  keepAliveMs = 900,
}) {
  const [holding, setHolding] = useState(false);
  const holdingRef = useRef(false);
  const pointerIdRef = useRef(null);
  const keepAliveTimerRef = useRef(null);
  const suppressClickRef = useRef(false);
  const callbacksRef = useRef({
    enabled,
    onDown,
    onKeepAlive,
    onUp,
    onFallbackClick,
  });

  useEffect(() => {
    callbacksRef.current = {
      enabled,
      onDown,
      onKeepAlive,
      onUp,
      onFallbackClick,
    };
  }, [enabled, onDown, onKeepAlive, onUp, onFallbackClick]);

  const stopHold = (sendUp = true) => {
    if (keepAliveTimerRef.current) {
      clearInterval(keepAliveTimerRef.current);
      keepAliveTimerRef.current = null;
    }
    if (!holdingRef.current) return;
    holdingRef.current = false;
    pointerIdRef.current = null;
    setHolding(false);
    if (sendUp) {
      callbacksRef.current.onUp?.();
    }
  };

  const startHold = (pointerId) => {
    if (!callbacksRef.current.enabled || holdingRef.current) return;
    holdingRef.current = true;
    pointerIdRef.current = pointerId;
    suppressClickRef.current = true;
    setHolding(true);
    haptic.tap();
    callbacksRef.current.onDown?.();

    if (keepAliveTimerRef.current) {
      clearInterval(keepAliveTimerRef.current);
    }
    keepAliveTimerRef.current = setInterval(() => {
      if (holdingRef.current && callbacksRef.current.enabled) {
        callbacksRef.current.onKeepAlive?.();
      }
    }, keepAliveMs);
  };

  useEffect(() => {
    if (!enabled && holdingRef.current) {
      stopHold(true);
    }
  }, [enabled]);

  useEffect(() => {
    const handleWindowBlur = () => stopHold(true);
    const handleVisibilityChange = () => {
      if (document.hidden) stopHold(true);
    };
    window.addEventListener("blur", handleWindowBlur);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("blur", handleWindowBlur);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      stopHold(true);
    };
  }, []);

  const handlers = {
    onPointerDown(e) {
      if (!callbacksRef.current.enabled) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      try {
        e.currentTarget?.setPointerCapture?.(e.pointerId);
      } catch {}
      startHold(e.pointerId);
    },
    onPointerUp(e) {
      if (pointerIdRef.current !== null && e.pointerId !== pointerIdRef.current) return;
      try {
        if (e.currentTarget?.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {}
      stopHold(true);
    },
    onPointerCancel(e) {
      if (pointerIdRef.current !== null && e.pointerId !== pointerIdRef.current) return;
      stopHold(true);
    },
    onLostPointerCapture(e) {
      if (pointerIdRef.current !== null && e.pointerId !== pointerIdRef.current) return;
      stopHold(true);
    },
    onPointerLeave(e) {
      try {
        if (e.currentTarget?.hasPointerCapture?.(e.pointerId)) return;
      } catch {}
      if (pointerIdRef.current !== null && e.pointerId !== pointerIdRef.current) return;
      stopHold(true);
    },
    onClick(e) {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        e.preventDefault();
        return;
      }
      if (!callbacksRef.current.enabled) return;
      callbacksRef.current.onFallbackClick?.(e);
    },
    onContextMenu(e) {
      e.preventDefault();
    },
  };

  return { holding, handlers };
}
