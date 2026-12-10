import { Capacitor } from "@capacitor/core";
import { Keyboard } from "@capacitor/keyboard";

/**
 * Foca o campo e abre o teclado do celular.
 * No Android a WebView nem sempre abre o teclado com `focus()` sem um toque do usuário
 * (é o caso quando o pedido vem do PC), então no app nativo também chamamos Keyboard.show().
 */
export function focusAndShowKeyboard(input) {
  if (!input) return;
  try {
    input.focus({ preventScroll: true });
    const len = input.value?.length ?? 0;
    input.setSelectionRange?.(len, len);
  } catch {
    // Silencioso
  }
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android") {
    Keyboard.show().catch(() => {});
  }
}
