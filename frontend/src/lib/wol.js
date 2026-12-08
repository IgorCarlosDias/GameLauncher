import { registerPlugin } from "@capacitor/core";
import { getServerConfig, isNativeApp, systemApi } from "../api";

export const WOL_CONFIG_STORAGE_KEY = "gamelauncher_wol_config";

const NativeWol = registerPlugin("Wol");

/**
 * Normaliza endereço MAC para "AA:BB:CC:DD:EE:FF" ou retorna "" se inválido.
 */
export function normalizeMac(raw) {
  const hex = String(raw || "")
    .replace(/[^0-9A-Fa-f]/g, "")
    .toUpperCase();
  if (hex.length !== 12) return "";
  if (hex === "000000000000" || hex === "FFFFFFFFFFFF") return "";
  return hex.match(/.{2}/g).join(":");
}

/**
 * Formata progressivamente a digitação de um endereço MAC no campo de texto (AA:BB:CC:DD:EE:FF).
 */
export function formatMacInput(raw) {
  const hex = String(raw || "")
    .replace(/[^0-9A-Fa-f]/g, "")
    .toUpperCase()
    .slice(0, 12);
  if (!hex) return "";
  return hex.match(/.{1,2}/g).join(":");
}

export function getWolConfig() {
  if (typeof window === "undefined") {
    return { mac: "", broadcastIp: "", port: 9, source: "none" };
  }
  try {
    const raw = window.localStorage.getItem(WOL_CONFIG_STORAGE_KEY);
    if (!raw) return { mac: "", broadcastIp: "", port: 9, source: "none" };
    const parsed = JSON.parse(raw);
    const mac = normalizeMac(parsed?.mac);
    if (!mac) return { mac: "", broadcastIp: "", port: 9, source: "none" };
    return {
      mac,
      broadcastIp: String(parsed?.broadcastIp || "").trim(),
      port: Number(parsed?.port) || 9,
      source: parsed?.source === "manual" ? "manual" : "auto",
    };
  } catch {
    return { mac: "", broadcastIp: "", port: 9, source: "none" };
  }
}

export function hasWolMac() {
  return Boolean(getWolConfig().mac);
}

export function setWolConfig({ mac, broadcastIp = "", port = 9, source = "manual" } = {}) {
  if (typeof window === "undefined") return getWolConfig();
  const normalized = normalizeMac(mac);
  try {
    if (!normalized) {
      window.localStorage.removeItem(WOL_CONFIG_STORAGE_KEY);
      return { mac: "", broadcastIp: "", port: 9, source: "none" };
    }
    const payload = {
      mac: normalized,
      broadcastIp: String(broadcastIp || "").trim(),
      port: Number(port) || 9,
      source: source === "manual" ? "manual" : "auto",
    };
    window.localStorage.setItem(WOL_CONFIG_STORAGE_KEY, JSON.stringify(payload));
    return payload;
  } catch {
    return getWolConfig();
  }
}

/**
 * Memoriza automaticamente o MAC físico e IP de broadcast informados pelo PC Host
 * (sem sobrescrever caso o usuário tenha fixado manualmente outro endereço MAC).
 */
export function syncLearnedWolConfig({ mac, broadcastIp = "" } = {}) {
  const normalized = normalizeMac(mac);
  if (!normalized) return null;

  const current = getWolConfig();
  if (current.source === "manual" && current.mac && current.mac !== normalized) {
    return current;
  }

  return setWolConfig({
    mac: normalized,
    broadcastIp: broadcastIp || current.broadcastIp || "",
    port: current.port || 9,
    source: current.source === "manual" ? "manual" : "auto",
  });
}

/**
 * Dispara o pacote Wake-on-LAN:
 * - No APK Android: envia UDP Broadcast direto pela placa Wi-Fi nativa do celular (funciona com o PC 100% desligado).
 * - Na Web: aciona o endpoint HTTP / relay configurado.
 * Aceita `targetOverride` ({ mac, broadcastIp, hostIp, port }) para acordar qualquer PC vinculado diretamente.
 */
export async function triggerWakeOnLan(targetOverride = null) {
  const storedCfg = getWolConfig();
  const overrideMac = targetOverride?.mac ? normalizeMac(targetOverride.mac) : "";
  const wolCfg = {
    mac: overrideMac || storedCfg.mac,
    broadcastIp: String(targetOverride?.broadcastIp ?? storedCfg.broadcastIp ?? "").trim(),
    port: Number(targetOverride?.port) || storedCfg.port || 9,
  };

  if (isNativeApp()) {
    if (!wolCfg.mac) {
      const err = new Error(
        "Endereço MAC do PC ainda não memorizado. Conecte ao PC ligado uma vez ou informe o MAC na tela de conexão."
      );
      err.code = "MISSING_WOL_MAC";
      throw err;
    }

    const serverCfg = getServerConfig();
    const targetHostIp = String(targetOverride?.hostIp || serverCfg.host || "").trim();
    const res = await NativeWol.sendMagicPacket({
      mac: wolCfg.mac,
      broadcastIp: wolCfg.broadcastIp || "",
      hostIp: targetHostIp,
      port: wolCfg.port || 9,
    });

    if (import.meta.env.VITE_WOL_RELAY_URL) {
      systemApi.wake({ mac: wolCfg.mac, broadcastIp: wolCfg.broadcastIp }).catch(() => {});
    }

    return {
      success: true,
      mode: "native_udp",
      mac: res?.mac || wolCfg.mac,
      packetsSent: res?.packetsSent || 0,
      targets: res?.targets || [],
    };
  }

  const payload = wolCfg.mac
    ? { mac: wolCfg.mac, broadcastIp: wolCfg.broadcastIp || undefined }
    : undefined;
  const webRes = await systemApi.wake(payload);
  return {
    success: true,
    mode: "http",
    mac: webRes?.mac || wolCfg.mac || "",
  };
}
