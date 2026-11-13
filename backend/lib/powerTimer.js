// Utilitários puros para cálculo, validação e formatação de temporizadores de desligamento (Sleep Timer).

const MIN_SLEEP_TIMER_SEC = 5;
const MAX_SLEEP_TIMER_SEC = 7 * 24 * 3600; // 7 dias (168 horas)

function parsePositiveNumber(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : NaN;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim().replace(",", ".");
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

/**
 * Extrai e valida o tempo em segundos a partir do payload da requisição (`/system/power`).
 * Aceita `delaySeconds` / `seconds` / `timerSec` ou `delayMinutes` / `minutes`.
 */
function resolveSleepTimerSeconds(payload = {}) {
  const body = payload && typeof payload === "object" ? payload : {};

  let rawSeconds = null;
  const rawSecField = body.delaySeconds ?? body.seconds ?? body.timerSec;
  const parsedSec = parsePositiveNumber(rawSecField);

  if (parsedSec !== null) {
    if (Number.isNaN(parsedSec)) {
      return { valid: false, error: "Informe um tempo numérico válido para o Sleep." };
    }
    rawSeconds = Math.round(parsedSec);
  } else {
    const rawMinField = body.delayMinutes ?? body.minutes;
    const parsedMin = parsePositiveNumber(rawMinField);
    if (parsedMin === null) {
      return { valid: false, error: "Informe o tempo para programar o Sleep." };
    }
    if (Number.isNaN(parsedMin)) {
      return { valid: false, error: "Informe um tempo numérico válido para o Sleep." };
    }
    rawSeconds = Math.round(parsedMin * 60);
  }

  if (rawSeconds <= 0) {
    return { valid: false, error: "O tempo do Sleep deve ser maior que zero." };
  }
  if (rawSeconds < MIN_SLEEP_TIMER_SEC) {
    return {
      valid: false,
      error: `O tempo mínimo para programar o Sleep é de ${MIN_SLEEP_TIMER_SEC} segundos.`,
    };
  }
  if (rawSeconds > MAX_SLEEP_TIMER_SEC) {
    return {
      valid: false,
      error: "O tempo máximo para programar o Sleep é de 7 dias (168 horas).",
    };
  }

  return { valid: true, seconds: rawSeconds };
}

/**
 * Cria o estado serializável de um desligamento/reinício agendado.
 */
function createPowerSchedule({ action, delaySec, now = Date.now() }) {
  const safeDelay = Math.max(1, Math.round(Number(delaySec) || 0));
  return {
    active: true,
    action: String(action || "shutdown"),
    delaySec: safeDelay,
    scheduledAt: now,
    targetAt: now + safeDelay * 1000,
  };
}

/**
 * Retorna um snapshot atualizado com `remainingSec` se a programação ainda estiver ativa,
 * ou `null` se já tiver expirado/não existir.
 */
function getActiveScheduleSnapshot(schedule, now = Date.now()) {
  if (!schedule || !schedule.active || !Number.isFinite(schedule.targetAt)) {
    return null;
  }
  if (now >= schedule.targetAt) {
    return null;
  }
  return {
    active: true,
    action: schedule.action,
    delaySec: schedule.delaySec,
    scheduledAt: schedule.scheduledAt,
    targetAt: schedule.targetAt,
    remainingSec: Math.max(0, Math.ceil((schedule.targetAt - now) / 1000)),
  };
}

/**
 * Formata uma duração em segundos para leitura humana em pt-BR (ex: "45s", "30 min", "1h 30 min").
 */
function formatPowerDurationPt(totalSeconds) {
  const total = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (total < 60) return `${total}s`;

  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  const parts = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0) parts.push(`${mins} min`);
  if (secs > 0) parts.push(`${secs}s`);
  return parts.join(" ");
}

module.exports = {
  MIN_SLEEP_TIMER_SEC,
  MAX_SLEEP_TIMER_SEC,
  resolveSleepTimerSeconds,
  createPowerSchedule,
  getActiveScheduleSnapshot,
  formatPowerDurationPt,
};
