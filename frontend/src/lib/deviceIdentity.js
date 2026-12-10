/**
 * Identidade amigável deste aparelho para o PC (lista de aparelhos vinculados no executável).
 *
 * Nome: o personalizado do Android (Configurações → Sobre o telefone, ex.: "Galaxy S23 do Igor")
 * via @capacitor/device; se o sistema restringir ou devolver algo genérico, usa fabricante +
 * modelo; no navegador, o modelo do user-agent; por fim "Dispositivo Android".
 *
 * ID de instalação: UUID aleatório guardado no aparelho. Permite ao PC atualizar o mesmo
 * registro quando este celular parear de novo, em vez de duplicar a linha.
 */
export const DEVICE_NAME_MAX = 60;
export const DEVICE_NAME_FALLBACK = "Dispositivo Android";
const INSTALL_ID_KEY = "gl_device_install_id";

// Nomes que não identificam nada para o usuário
const GENERIC_NAMES = new Set(["", "android", "localhost", "unknown", "generic", "device", "phone", "web"]);

/** Remove caracteres de controle/invisíveis, normaliza espaços e limita o tamanho. */
export function sanitizeDeviceName(raw) {
  const text = String(raw ?? "")
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  return Array.from(text).slice(0, DEVICE_NAME_MAX).join("").trim();
}

function isGeneric(name) {
  return GENERIC_NAMES.has(name.toLowerCase());
}

function capitalize(word) {
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

/** "samsung" + "SM-S918B" → "Samsung SM-S918B" (sem repetir a marca se o modelo já a contém). */
export function buildModelName(manufacturer, model) {
  const m = sanitizeDeviceName(model);
  const brand = sanitizeDeviceName(manufacturer);
  if (!m) return brand && !isGeneric(brand) ? capitalize(brand) : "";
  if (!brand || isGeneric(brand) || m.toLowerCase().startsWith(brand.toLowerCase())) return m;
  return sanitizeDeviceName(`${capitalize(brand)} ${m}`);
}

/** Modelo a partir do user-agent do Android ("Android 14; SM-S918B Build/…"). */
export function modelFromUserAgent(ua) {
  const match = /Android [\d.]+;\s*([^;)]+?)(?:\s+Build\/[^;)]*)?[;)]/i.exec(String(ua || ""));
  const model = sanitizeDeviceName(match?.[1]);
  return model && !isGeneric(model) && model.toUpperCase() !== "K" ? model : "";
}

/** Escolhe o melhor nome disponível a partir do Device.getInfo() e do user-agent. */
export function pickDeviceName(info, userAgent) {
  const custom = sanitizeDeviceName(info?.name);
  if (custom && !isGeneric(custom)) return custom;
  const model = buildModelName(info?.manufacturer, info?.model);
  if (model && !isGeneric(model)) return model;
  return modelFromUserAgent(userAgent) || DEVICE_NAME_FALLBACK;
}

let cachedName = null;

/** Nome amigável deste aparelho (nunca lança; sempre devolve algo exibível). */
export async function getDeviceName() {
  if (cachedName) return cachedName;
  let info = null;
  try {
    const { Device } = await import("@capacitor/device");
    info = await Device.getInfo();
  } catch {
    info = null; // plugin ausente (web) ou permissão negada pelo sistema
  }
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  cachedName = pickDeviceName(info, ua);
  return cachedName;
}

/** UUID estável desta instalação do app (novo após limpar dados/reinstalar). */
export function getDeviceInstallId() {
  try {
    const storage = typeof window !== "undefined" ? window.localStorage : null;
    const existing = storage?.getItem(INSTALL_ID_KEY);
    if (existing && /^[0-9a-f-]{36}$/i.test(existing)) return existing;
    const id = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : null;
    if (id) storage?.setItem(INSTALL_ID_KEY, id);
    return id || "";
  } catch {
    return "";
  }
}
