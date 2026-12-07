import { DEFAULT_API_PORT } from "../api/client";

const PROBE_TIMEOUT_MS = 650;
const BATCH_SIZE = 32;

function extractSubnetPrefix(host = "") {
  const match = String(host || "").trim().match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/);
  return match ? match[1] : "";
}

async function probeHost(ip, port, signal) {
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
 * Descobre servidores GameLauncher na rede local sem exigir digitação manual de IP.
 * Prioriza o último host conhecido e sua sub-rede, depois varre as sub-redes LAN comuns.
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

  // 1. Tenta primeiro o último host configurado (instantâneo se o IP não mudou)
  if (preferredHost) {
    const direct = await probeHost(preferredHost, port, signal);
    if (direct) {
      register(direct);
      return Array.from(foundMap.values());
    }
  }

  // 2. Monta lista de sub-redes candidatas (sub-rede do último IP primeiro, depois comuns)
  const subnets = [];
  const preferredSubnet = extractSubnetPrefix(preferredHost);
  if (preferredSubnet) subnets.push(preferredSubnet);

  const webSubnet =
    typeof window !== "undefined" ? extractSubnetPrefix(window.location?.hostname) : "";
  if (webSubnet && !subnets.includes(webSubnet)) subnets.push(webSubnet);

  for (const fallback of ["192.168.0", "192.168.1", "10.0.0"]) {
    if (!subnets.includes(fallback)) subnets.push(fallback);
  }

  const candidates = [];
  for (const subnet of subnets) {
    for (let i = 1; i <= 254; i += 1) {
      const ip = `${subnet}.${i}`;
      if (ip !== preferredHost) candidates.push(ip);
    }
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

    // Se já encontrou ao menos um servidor na sub-rede prioritária, encerra rápido
    if (foundMap.size > 0) break;
  }

  return Array.from(foundMap.values());
}
