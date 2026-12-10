/**
 * Sensibilidade do touchpad virtual, aplicada 100% no app (client-side).
 *
 * O slider (0 a 5) vira um fator de ganho multiplicado direto nos deltas do dedo (dx/dy)
 * antes do envio ao PC. O host move o cursor por posição absoluta, então a velocidade do
 * mouse e a "precisão aprimorada" do Windows não interferem e nunca são alteradas.
 *
 * O valor fica num store em memória + localStorage: o handler do touchpad lê o valor atual a
 * cada movimento (sem closure obsoleta), o slider vale na hora e persiste entre sessões mesmo
 * com o PC desligado. O PC recebe uma cópia para manter os aparelhos em sincronia.
 */
export const TOUCHPAD_SENSITIVITY_MIN = 0;
export const TOUCHPAD_SENSITIVITY_MAX = 5;
export const TOUCHPAD_SENSITIVITY_STEP = 0.1;
export const TOUCHPAD_SENSITIVITY_DEFAULT = 2.1;

/** Ganho no slider 0 (mínimo ainda controlável) e no slider 5 (alcance máximo). */
export const TOUCHPAD_GAIN_MIN = 0.25;
export const TOUCHPAD_GAIN_MAX = 6;

const STORAGE_KEY = "gl_touchpad_sensitivity";
const PENDING_KEY = "gl_touchpad_sensitivity_pending";

/** Normaliza o valor salvo/recebido para a faixa 0–5 (1 casa decimal); inválido → padrão. */
export function normalizeTouchpadSensitivity(value) {
  if (value === null || value === undefined || value === "") return TOUCHPAD_SENSITIVITY_DEFAULT;
  const n = Number(value);
  if (!Number.isFinite(n)) return TOUCHPAD_SENSITIVITY_DEFAULT;
  const clamped = Math.min(TOUCHPAD_SENSITIVITY_MAX, Math.max(TOUCHPAD_SENSITIVITY_MIN, n));
  return Math.round(clamped * 10) / 10;
}

/**
 * Fator de ganho linear: 0 → 0,25× · 2,1 (padrão) → 2,67× · 5 → 6×.
 * Cada passo do slider muda o alcance do cursor; nenhum trecho é "zona morta".
 */
export function touchpadGain(value) {
  const v = normalizeTouchpadSensitivity(value);
  return TOUCHPAD_GAIN_MIN + (v / TOUCHPAD_SENSITIVITY_MAX) * (TOUCHPAD_GAIN_MAX - TOUCHPAD_GAIN_MIN);
}

/**
 * Soma o delta do dedo × ganho ao resto fracionário anterior e devolve só a parte inteira
 * a enviar; o resto fica guardado em `accum` para o próximo evento (movimentos lentos não
 * se perdem nem travam).
 */
export function accumulateTouchpadDelta(accum, dx, dy, gain) {
  accum.x += dx * gain;
  accum.y += dy * gain;
  const sendX = Math.trunc(accum.x);
  const sendY = Math.trunc(accum.y);
  return { sendX, sendY };
}

// ===== Store (memória + localStorage) =====

function storage() {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readStored() {
  const raw = storage()?.getItem(STORAGE_KEY);
  return raw === null || raw === undefined ? TOUCHPAD_SENSITIVITY_DEFAULT : normalizeTouchpadSensitivity(raw);
}

let current = readStored();
const listeners = new Set();

/** Valor atual (lido pelo handler do touchpad a cada movimento). */
export function getTouchpadSensitivity() {
  return current;
}

/** Há alteração local ainda não confirmada pelo PC? */
export function isTouchpadSensitivityPending() {
  return storage()?.getItem(PENDING_KEY) === "1";
}

/**
 * Atualiza o valor na hora e persiste no aparelho.
 * `fromHost: true` = valor confirmado pelo PC (limpa a pendência de sincronização).
 */
export function setTouchpadSensitivity(value, { fromHost = false } = {}) {
  const next = normalizeTouchpadSensitivity(value);
  const s = storage();
  try {
    s?.setItem(STORAGE_KEY, String(next));
    if (fromHost) s?.removeItem(PENDING_KEY);
    else if (next !== current) s?.setItem(PENDING_KEY, "1");
  } catch {
    // Armazenamento indisponível: segue só em memória.
  }
  if (next === current) return;
  current = next;
  listeners.forEach((fn) => fn());
}

export function markTouchpadSensitivitySynced() {
  try {
    storage()?.removeItem(PENDING_KEY);
  } catch {
    // ignore
  }
}

export function subscribeTouchpadSensitivity(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
