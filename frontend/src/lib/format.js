/** HH:MM:SS (ou MM:SS) para cronômetros. */
export function formatTimer(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hrs > 0 ? `${String(hrs).padStart(2, "0")}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** "12h 30m" / "45m". Retorna null abaixo de 1 minuto. */
export function formatPlayTime(seconds) {
  if (!seconds || seconds < 60) return null;
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hrs > 0) return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  return `${mins}m`;
}

/** Segundos -> dígitos "HHMM" (horas com no mínimo 2 dígitos) para a caixa de edição 00:00h. */
export function playTimeToDigits(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  return `${String(hrs).padStart(2, "0")}${String(mins).padStart(2, "0")}`;
}

/** Dígitos digitados -> texto exibido no padrão "00:00h" (os 2 últimos dígitos são os minutos). */
export function formatPlayTimeDigits(digits) {
  const clean = String(digits || "").replace(/\D/g, "").replace(/^0+(?=\d{4})/, "");
  const padded = clean.padStart(4, "0");
  return `${padded.slice(0, -2)}:${padded.slice(-2)}h`;
}

/** Dígitos "HHMM" -> segundos. Retorna null quando os minutos passam de 59. */
export function playTimeDigitsToSeconds(digits) {
  const padded = String(digits || "").replace(/\D/g, "").padStart(4, "0");
  const hrs = Number(padded.slice(0, -2));
  const mins = Number(padded.slice(-2));
  if (!Number.isFinite(hrs) || mins > 59) return null;
  return hrs * 3600 + mins * 60;
}

/** Versão para listas: nunca retorna vazio. */
export function formatPlayTimeDetailed(seconds) {
  if (!seconds || seconds <= 0) return "0m";
  return formatPlayTime(seconds) || "<1m";
}

export function formatDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

/** Segundos decorridos desde `startedAt` (ISO). */
export function secondsSince(startedAt, now = Date.now()) {
  if (!startedAt) return 0;
  const diff = Math.floor((now - new Date(startedAt).getTime()) / 1000);
  return diff > 0 ? diff : 0;
}

/** Formata bytes em KB / MB / GB legíveis. */
export function formatBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b <= 0) return "0 B";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Formata duração em segundos para leitura amigável em pt-BR ("45s", "30 min", "1h 30 min"). */
export function formatPowerDurationPt(totalSeconds) {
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

/** Formata o horário previsto de execução ("23:48", "00:15 (amanhã)", "23:18 (14/11)"). */
export function formatTargetClockTime(targetMs, nowMs = Date.now()) {
  const target = new Date(targetMs);
  if (Number.isNaN(target.getTime())) return "—";
  const timeStr = target.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const now = new Date(nowMs);
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  if (sameDay) return timeStr;

  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const isTomorrow =
    target.getFullYear() === tomorrow.getFullYear() &&
    target.getMonth() === tomorrow.getMonth() &&
    target.getDate() === tomorrow.getDate();
  if (isTomorrow) return `${timeStr} (amanhã)`;

  const dateStr = target.toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
  });
  return `${timeStr} (${dateStr})`;
}
