/**
 * Guia "Como vincular" (3 etapas) da tela de seleção de PC.
 * Regras puras + persistência local, sem React, para serem testadas com node --test.
 */

/** Chave nova e só deste guia: não toca em nenhuma chave de sessão/autenticação existente. */
export const PAIRING_GUIDE_SEEN_KEY = "gl_pairing_guide_seen";
export const PAIRING_GUIDE_STEPS = 3;

/** Página pública da versão mais recente: lista o instalador GameLauncher-Setup-v…-win64.exe. */
export const HOST_DOWNLOAD_URL = "https://github.com/IgorCarlosDias/GameLauncher/releases/latest";
export const HOST_DOWNLOAD_LABEL = "github.com/IgorCarlosDias/GameLauncher/releases";

function defaultStorage() {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null; // WebView com armazenamento bloqueado
  }
}

export function hasSeenPairingGuide(storage = defaultStorage()) {
  try {
    return storage?.getItem(PAIRING_GUIDE_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function markPairingGuideSeen(storage = defaultStorage()) {
  try {
    storage?.setItem(PAIRING_GUIDE_SEEN_KEY, "1");
  } catch {
    // Sem armazenamento: o pior caso é o guia reaparecer no próximo acesso sem PC
  }
}

/**
 * Abre sozinho só no primeiro acesso: conta logada (o campo de código só existe com conta),
 * lista de PCs já carregada (evita piscar o guia para quem tem PC na nuvem) e nenhum PC
 * vinculado ou encontrado na rede local (quem já tem o host instalado não é interrompido).
 */
export function shouldAutoOpenPairingGuide({
  seen = false,
  hasSession = false,
  hostsLoaded = false,
  linkedHostCount = 0,
  lanHostCount = 0,
} = {}) {
  return !seen && hasSession && hostsLoaded && linkedHostCount === 0 && lanHostCount === 0;
}

export function clampStep(step, total = PAIRING_GUIDE_STEPS) {
  const n = Number.isFinite(step) ? Math.trunc(step) : 0;
  return Math.min(Math.max(n, 0), Math.max(total - 1, 0));
}

/**
 * Decide o deslize: +1 (próxima), -1 (anterior) ou 0 (volta ao lugar).
 * Exige gesto predominantemente horizontal e distância mínima, ou um gesto curto e rápido.
 */
export function resolveSwipe({ dx = 0, dy = 0, width = 360, elapsedMs = 0 } = {}) {
  const absX = Math.abs(dx);
  if (absX < 24 || absX < Math.abs(dy) * 1.2) return 0;
  const distanceOk = absX >= Math.max(48, width * 0.18);
  const velocityOk = elapsedMs > 0 && absX / elapsedMs >= 0.45;
  if (!distanceOk && !velocityOk) return 0;
  return dx < 0 ? 1 : -1;
}
