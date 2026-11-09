import { useEffect, useRef } from "react";

/** Pilha LIFO de overlays/modais ativos para suporte a Esc e botão Voltar do Android. */
const activeEscapeStack = [];

export function consumeTopEscapeHandler() {
  if (activeEscapeStack.length === 0) return false;
  const top = activeEscapeStack[activeEscapeStack.length - 1];
  if (typeof top?.current === "function") {
    top.current();
    return true;
  }
  return false;
}

/** Fecha com Esc (útil no desktop, teclados Bluetooth e botão físico Voltar no Android). */
export function useEscapeKey(active, onEscape) {
  const cbRef = useRef(onEscape);

  useEffect(() => {
    cbRef.current = onEscape;
  }, [onEscape]);

  useEffect(() => {
    if (!active) return undefined;
    activeEscapeStack.push(cbRef);
    const onKey = (e) => {
      if (e.key === "Escape" && activeEscapeStack[activeEscapeStack.length - 1] === cbRef) {
        cbRef.current?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const idx = activeEscapeStack.lastIndexOf(cbRef);
      if (idx !== -1) activeEscapeStack.splice(idx, 1);
    };
  }, [active]);
}
