/**
 * Sensibilidade do touchpad virtual (multiplicador do deslocamento do dedo → cursor do PC).
 * Faixa do slider: 0 a 5. O valor 0 é aceito (antes `Number(0) || 2.1` o trocava pelo padrão)
 * e vira a velocidade mínima, para o cursor nunca ficar travado.
 */
export const TOUCHPAD_SENSITIVITY_MIN = 0;
export const TOUCHPAD_SENSITIVITY_MAX = 5;
export const TOUCHPAD_SENSITIVITY_STEP = 0.1;
export const TOUCHPAD_SENSITIVITY_DEFAULT = 2.1;
const MIN_EFFECTIVE_MULTIPLIER = 0.15;

/** Normaliza o valor salvo/recebido para a faixa 0–5 (1 casa decimal); inválido → padrão. */
export function normalizeTouchpadSensitivity(value) {
  if (value === null || value === undefined || value === "") return TOUCHPAD_SENSITIVITY_DEFAULT;
  const n = Number(value);
  if (!Number.isFinite(n)) return TOUCHPAD_SENSITIVITY_DEFAULT;
  const clamped = Math.min(TOUCHPAD_SENSITIVITY_MAX, Math.max(TOUCHPAD_SENSITIVITY_MIN, n));
  return Math.round(clamped * 10) / 10;
}

/** Multiplicador efetivo aplicado ao movimento (0 no slider = velocidade mínima, nunca parado). */
export function touchpadMultiplier(value) {
  return Math.max(MIN_EFFECTIVE_MULTIPLIER, normalizeTouchpadSensitivity(value));
}
