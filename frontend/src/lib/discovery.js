import { DEFAULT_API_PORT, isNativeApp } from "../api/client";

const PROBE_TIMEOUT_MS = 500;
const BATCH_SIZE = 8;
const BATCH_DELAY_MS = 25;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractSubnetPrefix(host = "") {
  const match = String(host || "").trim().match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/);
  return match ? match[1] : "";
}

async function probeHost(ip, port, signal) {
  if (!ip) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      return null;
    }
    signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    const url = `http://${ip}:${port}/discover`;
    const res = await fetch(url, {
      method: "GET",
      mode: "cors",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.service !== "gamelauncher") return null;
    return {
      ip: data.ip || ip,
      port: String(data.port || port),
      protocol: "http:",
      hostname: data.hostname || ip,
      version: data.version || "",
      requiresAuth: Boolean(data.requiresAuth),
      localToken: data.localToken || "",
      wol: data.wol || null,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/**
 * Descobre servidores GameLauncher na rede local de forma leve (sem travar UI/RAM).
 * 1. Testa instantaneamente o host atual do navegador, o último host conhecido e loopback.
 * 2. Somente se nenhum responder, varre a sub-rede local em lotes pequenos (8 por vez).
 */
export async function discoverLocalServers({
  preferredHost = "",
  port = DEFAULT_API_PORT || "3060",
  signal,
  onFound,
  onProgress,
} = {}) {
  const foundMap = new Map();
  const register = (server) => {
    if (!server) return;
    const key = `${server.ip}:${server.port}`;
    if (!foundMap.has(key)) {
      foundMap.set(key, server);
      onFound?.(server, Array.from(foundMap.values()));
    }
  };

  // 1. Testes diretos instantâneos (~5ms): host atual da página, último IP salvo e localhost
  const directCandidates = [];
  const webHost = typeof window !== "undefined" ? String(window.location?.hostname || "").trim() : "";
  if (webHost) directCandidates.push(webHost);
  if (preferredHost && !directCandidates.includes(preferredHost)) directCandidates.push(preferredHost);
  if (isNativeApp() && !directCandidates.includes("10.0.2.2")) directCandidates.push("10.0.2.2");
  if (!directCandidates.includes("127.0.0.1")) directCandidates.push("127.0.0.1");

  for (const host of directCandidates) {
    if (signal?.aborted) return [];
    const direct = await probeHost(host, port, signal);
    if (direct) {
      register(direct);
      onProgress?.({ scanned: 1, total: 1, percent: 100 });
      return Array.from(foundMap.values());
    }
  }

  // No navegador web, não varre 254 IPs (evita travamento/RAM do browser)
  if (!isNativeApp()) {
    onProgress?.({ scanned: 1, total: 1, percent: 100 });
    return Array.from(foundMap.values());
  }

  // 2. Varredura leve apenas no APK Android na sub-rede prioritária (máx. 254 IPs, 8 por lote)
  const targetSubnet =
    extractSubnetPrefix(webHost) ||
    extractSubnetPrefix(preferredHost) ||
    "192.168.0";

  const candidates = [];
  for (let i = 1; i <= 254; i += 1) {
    const ip = `${targetSubnet}.${i}`;
    if (!directCandidates.includes(ip)) candidates.push(ip);
  }

  let scanned = 0;
  const total = candidates.length;

  for (let i = 0; i < total; i += BATCH_SIZE) {
    if (signal?.aborted) break;
    const batch = candidates.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(batch.map((ip) => probeHost(ip, port, signal)));
    scanned += batch.length;
    onProgress?.({ scanned, total, percent: Math.min(100, Math.round((scanned / total) * 100)) });

    for (const item of results) {
      if (item) register(item);
    }

    if (foundMap.size > 0) break;
    await sleep(BATCH_DELAY_MS);
  }

  return Array.from(foundMap.values());
}
