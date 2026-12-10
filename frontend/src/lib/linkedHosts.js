import {
  DEFAULT_API_PORT,
  NativeSecureStorage,
  clearServerConfig,
  getServerConfig,
  isNativeApp,
  setApiToken,
  setServerConfig,
} from "../api/client";
import { normalizeMac, setWolConfig, syncLearnedWolConfig } from "./wol";
import { canPinTls, hasTlsPin, normalizeTlsPort, normalizeTlsSpki, pinHostCertificate } from "./tlsPin";

export const LINKED_HOSTS_STORAGE_KEY = "gamelauncher_linked_hosts_v1";
export const ACTIVE_HOST_STORAGE_KEY = "gamelauncher_active_host_v1";
const HOST_TOKENS_STORAGE_KEY = "gamelauncher_host_tokens_v1";

/*
 * Tokens de dispositivo por PC ({ [profileKey]: { [hostId]: token } }).
 * Nunca vão para localStorage/IndexedDB junto com a lista de PCs:
 * - Android (Capacitor): Android Keystore via SecureStoragePlugin
 * - Web: sessionStorage (mesma política do token ativo em api/client.js)
 */
let hostTokens = {};

function persistHostTokens() {
  if (typeof window === "undefined") return;
  const payload = JSON.stringify(hostTokens);
  try {
    if (isNativeApp()) {
      NativeSecureStorage.set({ key: HOST_TOKENS_STORAGE_KEY, value: payload }).catch(() => {});
    } else {
      window.sessionStorage.setItem(HOST_TOKENS_STORAGE_KEY, payload);
    }
  } catch {
    // Silencioso
  }
}

function parseTokenMap(raw) {
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function getHostToken(profileKey, hostId) {
  if (!hostId) return "";
  return String(hostTokens?.[profileKey]?.[hostId] || "").trim();
}

function setHostToken(profileKey, hostId, token) {
  const clean = String(token || "").trim();
  if (!hostId) return false;
  const current = getHostToken(profileKey, hostId);
  if (clean === current) return false;
  if (!hostTokens[profileKey]) hostTokens[profileKey] = {};
  if (clean) {
    hostTokens[profileKey][hostId] = clean;
  } else {
    delete hostTokens[profileKey][hostId];
  }
  return true;
}

/** Remove tokens de uma lista antes de gravar em localStorage/IndexedDB, movendo-os para o cofre. */
function extractTokens(profileKey, hosts) {
  let changed = false;
  const stripped = (Array.isArray(hosts) ? hosts : []).map((h) => {
    if (!h || typeof h !== "object") return h;
    const { deviceToken, device_token: legacyToken, ...rest } = h;
    const token = String(deviceToken || legacyToken || "").trim();
    if (token && rest.id) {
      changed = setHostToken(profileKey, rest.id, token) || changed;
    }
    return rest;
  });
  return { stripped, changed };
}

function withToken(profileKey, host) {
  const token = getHostToken(profileKey, host?.id);
  return token ? { ...host, deviceToken: token } : host;
}

const IDB_NAME = "gamelauncher-profile-hosts-v1";
const IDB_STORE = "profiles";

let idbPromise = null;

function openHostsIdb() {
  if (typeof window === "undefined" || !window.indexedDB) {
    return Promise.resolve(null);
  }
  if (idbPromise) return idbPromise;

  idbPromise = new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return idbPromise;
}

async function readIdbProfile(profileKey) {
  try {
    const db = await openHostsIdb();
    if (!db) return null;
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(profileKey);
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function writeIdbProfile(profileKey, hosts) {
  try {
    const { stripped, changed } = extractTokens(profileKey, hosts);
    if (changed) persistHostTokens();
    const db = await openHostsIdb();
    if (!db) return;
    await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const store = tx.objectStore(IDB_STORE);
      store.put(stripped, profileKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Silencioso: localStorage continua sendo a fonte síncrona principal
  }
}

export function getProfileKey(session) {
  const userId = String(session?.user?.id || "").trim();
  return userId ? `user:${userId}` : "local";
}

function readAllProfilesMap() {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(LINKED_HOSTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeAllProfilesMap(map) {
  if (typeof window === "undefined") return;
  try {
    let tokensChanged = false;
    const safeMap = {};
    for (const [profileKey, hosts] of Object.entries(map || {})) {
      const { stripped, changed } = extractTokens(profileKey, hosts);
      safeMap[profileKey] = stripped;
      tokensChanged = tokensChanged || changed;
    }
    if (tokensChanged) persistHostTokens();
    window.localStorage.setItem(LINKED_HOSTS_STORAGE_KEY, JSON.stringify(safeMap));
  } catch {
    // Ignora quota/storage restrito
  }
}

function cleanStr(val) {
  return String(val ?? "").trim();
}

function deriveHostId(raw) {
  const explicitId = cleanStr(raw?.id);
  if (explicitId) return explicitId;

  const mac = normalizeMac(raw?.macAddress || raw?.mac_address || raw?.mac);
  if (mac) return `mac:${mac}`;

  const ip = cleanStr(raw?.lanIp || raw?.lan_ip || raw?.tailscaleIp || raw?.tailscale_ip || raw?.ip || raw?.host);
  const port = cleanStr(raw?.port || DEFAULT_API_PORT);
  if (ip) return `host:${ip}:${port}`;

  return `host:${Date.now()}`;
}

export function normalizeLinkedHost(raw = {}, fallback = {}) {
  const macAddress =
    normalizeMac(raw.macAddress || raw.mac_address || raw.mac || raw.wol?.mac) ||
    normalizeMac(fallback.macAddress) ||
    "";

  const lanIp = cleanStr(raw.lanIp ?? raw.lan_ip ?? raw.ip) || cleanStr(fallback.lanIp);
  const tailscaleIp =
    cleanStr(raw.tailscaleIp ?? raw.tailscale_ip) || cleanStr(fallback.tailscaleIp);
  const broadcastIp =
    cleanStr(raw.broadcastIp ?? raw.broadcast_ip ?? raw.wol?.broadcastIp) ||
    cleanStr(fallback.broadcastIp);
  const port = cleanStr(raw.port) || cleanStr(fallback.port) || DEFAULT_API_PORT;
  const looksLikeTailscaleHttps =
    /\.ts\.net$/i.test(lanIp) || /\.ts\.net$/i.test(tailscaleIp);
  const protocol =
    raw.protocol === "https:" || fallback.protocol === "https:" || looksLikeTailscaleHttps
      ? "https:"
      : "http:";
  const hostname =
    cleanStr(raw.hostname || raw.name) ||
    cleanStr(fallback.hostname) ||
    lanIp ||
    tailscaleIp ||
    "PC Vinculado";
  const deviceToken =
    cleanStr(raw.deviceToken ?? raw.device_token) ||
    cleanStr(fallback.deviceToken);
  const appVersion =
    cleanStr(raw.appVersion ?? raw.app_version ?? raw.version) ||
    cleanStr(fallback.appVersion);
  const lastSeenAt =
    cleanStr(raw.lastSeenAt ?? raw.last_seen_at) || cleanStr(fallback.lastSeenAt);

  const rawStatus = cleanStr(raw.lastStatus ?? raw.status).toLowerCase();
  const lastStatus =
    rawStatus === "online" || rawStatus === "offline"
      ? rawStatus
      : fallback.lastStatus === "online" || fallback.lastStatus === "offline"
        ? fallback.lastStatus
        : "offline";

  const source =
    cleanStr(raw.source) || cleanStr(fallback.source) || "local";

  const wolPort = Number(raw.wolPort ?? raw.wol?.port ?? fallback.wolPort) || 9;

  // Certificado do PC (HTTPS na rede local): só a conta na nuvem informa. Quando a origem traz o
  // campo (pareamento ou lista da nuvem), ele vale, mesmo vazio; descobertas na rede não o trazem
  // e mantêm o que já estava salvo.
  const rawHasTls = "tlsSpki" in raw || "tls_spki_sha256" in raw;
  const tlsSpki = rawHasTls
    ? normalizeTlsSpki(raw.tlsSpki ?? raw.tls_spki_sha256)
    : normalizeTlsSpki(fallback.tlsSpki);
  const tlsPort = tlsSpki
    ? normalizeTlsPort(rawHasTls ? raw.tlsPort ?? raw.tls_port : fallback.tlsPort)
    : "";

  const id =
    cleanStr(raw.id) ||
    cleanStr(fallback.id) ||
    deriveHostId({ macAddress, lanIp, tailscaleIp, port });

  return {
    id,
    hostname,
    macAddress,
    lanIp,
    tailscaleIp,
    broadcastIp,
    port,
    protocol,
    tlsPort: tlsSpki && tlsPort ? tlsPort : "",
    tlsSpki: tlsSpki && tlsPort ? tlsSpki : "",
    wolPort,
    deviceToken,
    appVersion,
    lastStatus,
    lastSeenAt,
    source,
    updatedAt: new Date().toISOString(),
  };
}

function isSameHost(existing, incoming) {
  if (!existing || !incoming) return false;
  if (existing.id && incoming.id && existing.id === incoming.id) return true;

  const macA = normalizeMac(existing.macAddress);
  const macB = normalizeMac(incoming.macAddress || incoming.mac_address || incoming.mac || incoming.wol?.mac);
  if (macA && macB && macA === macB) return true;

  const ipA = cleanStr(existing.lanIp);
  const ipB = cleanStr(incoming.lanIp ?? incoming.lan_ip ?? incoming.ip);
  const portA = cleanStr(existing.port || DEFAULT_API_PORT);
  const portB = cleanStr(incoming.port || DEFAULT_API_PORT);
  if (ipA && ipB && ipA === ipB && portA === portB) return true;

  const tsA = cleanStr(existing.tailscaleIp);
  const tsB = cleanStr(incoming.tailscaleIp ?? incoming.tailscale_ip);
  if (tsA && tsB && tsA === tsB && portA === portB) return true;

  return false;
}

function sortLinkedHosts(hosts) {
  return [...hosts].sort((a, b) => {
    if (a.lastStatus === "online" && b.lastStatus !== "online") return -1;
    if (b.lastStatus === "online" && a.lastStatus !== "online") return 1;
    const tA = a.lastSeenAt ? new Date(a.lastSeenAt).getTime() : 0;
    const tB = b.lastSeenAt ? new Date(b.lastSeenAt).getTime() : 0;
    if (tA !== tB) return tB - tA;
    return String(a.hostname || "").localeCompare(String(b.hostname || ""));
  });
}

function saveProfileHosts(profileKey, hosts) {
  const sorted = sortLinkedHosts(hosts);
  const map = readAllProfilesMap();
  map[profileKey] = sorted;
  writeAllProfilesMap(map);
  writeIdbProfile(profileKey, sorted);
  return sorted;
}

export function getLinkedHosts(profileKey = "local") {
  const map = readAllProfilesMap();
  const list = Array.isArray(map[profileKey]) ? map[profileKey] : [];
  return sortLinkedHosts(list.map((h) => normalizeLinkedHost(withToken(profileKey, h))));
}

/**
 * Hidrata PCs vinculados do IndexedDB caso o localStorage esteja vazio ou desatualizado,
 * sem nunca apagar máquinas já cadastradas localmente.
 */
export async function hydrateLinkedHosts(profileKey = "local") {
  await waitForLinkedHostTokens();
  const localHosts = getLinkedHosts(profileKey);
  const idbHosts = await readIdbProfile(profileKey);
  if (!idbHosts || idbHosts.length === 0) {
    if (localHosts.length > 0) {
      writeIdbProfile(profileKey, localHosts);
    }
    return localHosts;
  }

  let merged = [...localHosts];
  for (const item of idbHosts) {
    const idx = merged.findIndex((h) => isSameHost(h, item));
    if (idx >= 0) {
      merged[idx] = normalizeLinkedHost(merged[idx], item);
    } else {
      merged.push(normalizeLinkedHost(item));
    }
  }
  return saveProfileHosts(profileKey, merged);
}

export function upsertLinkedHost(profileKey = "local", hostInput) {
  if (!hostInput) return getLinkedHosts(profileKey);
  const existing = getLinkedHosts(profileKey);
  const idx = existing.findIndex((h) => isSameHost(h, hostInput));

  if (idx >= 0) {
    const merged = normalizeLinkedHost(hostInput, existing[idx]);
    // Preserva ID da nuvem quando uma descoberta LAN atualiza um host já vinculado na nuvem
    if (existing[idx].source === "cloud" && hostInput.source !== "cloud" && existing[idx].id) {
      merged.id = existing[idx].id;
      merged.source = "cloud";
    }
    existing[idx] = merged;
  } else {
    existing.push(normalizeLinkedHost(hostInput));
  }

  return saveProfileHosts(profileKey, existing);
}

/**
 * Mescla hosts retornados pelo Supabase no perfil local sem remover hosts offline
 * ou cadastrados localmente.
 */
export function syncCloudLinkedHosts(profileKey = "local", cloudHosts = [], isOnlineFn) {
  const existing = getLinkedHosts(profileKey);
  const list = [...existing];

  for (const ch of cloudHosts || []) {
    const online = typeof isOnlineFn === "function" ? Boolean(isOnlineFn(ch.last_seen_at)) : false;
    const normalizedInput = {
      id: ch.id,
      hostname: ch.hostname,
      lanIp: ch.lan_ip,
      tailscaleIp: ch.tailscale_ip,
      broadcastIp: ch.broadcast_ip,
      port: ch.port || DEFAULT_API_PORT,
      tlsPort: ch.tls_port ?? "",
      tlsSpki: ch.tls_spki_sha256 ?? "",
      macAddress: ch.mac_address,
      appVersion: ch.app_version,
      lastSeenAt: ch.last_seen_at,
      lastStatus: online ? "online" : "offline",
      source: "cloud",
    };

    const idx = list.findIndex((h) => isSameHost(h, normalizedInput));
    if (idx >= 0) {
      const merged = normalizeLinkedHost(normalizedInput, list[idx]);
      merged.id = ch.id || merged.id;
      merged.source = "cloud";
      list[idx] = merged;
    } else {
      list.push(normalizeLinkedHost(normalizedInput));
    }
  }

  const saved = saveProfileHosts(profileKey, list);
  // Deixa os certificados fixados antes de qualquer conexão com esses PCs
  for (const h of saved || []) {
    if (hasTlsPin(h)) void pinHostCertificate(h);
  }
  return saved;
}

/**
 * Atualiza o status online dos hosts encontrados via descoberta LAN sem apagar
 * máquinas que estiverem desligadas/fora de alcance.
 */
export function syncLanDiscoveryHosts(profileKey = "local", lanServers = []) {
  const existing = getLinkedHosts(profileKey);
  if (!lanServers || lanServers.length === 0) return existing;

  const list = [...existing];
  const nowIso = new Date().toISOString();

  for (const srv of lanServers) {
    const input = {
      hostname: srv.hostname,
      lanIp: srv.ip,
      port: srv.port || DEFAULT_API_PORT,
      protocol: srv.protocol || "http:",
      macAddress: srv.wol?.mac || "",
      broadcastIp: srv.wol?.broadcastIp || "",
      wolPort: srv.wol?.port || 9,
      appVersion: srv.version || "",
      lastStatus: "online",
      lastSeenAt: nowIso,
      source: "lan",
    };

    const idx = list.findIndex((h) => isSameHost(h, input));
    if (idx >= 0) {
      const merged = normalizeLinkedHost(input, list[idx]);
      if (list[idx].source === "cloud") {
        merged.id = list[idx].id;
        merged.source = "cloud";
      }
      list[idx] = merged;
    }
  }

  return saveProfileHosts(profileKey, list);
}

/**
 * Atualiza apenas o status (online/offline) e metadados aprendidos de um host já vinculado,
 * sem jamais removê-lo da lista.
 */
export function updateLinkedHostStatus(profileKey = "local", matcher, patch = {}) {
  const existing = getLinkedHosts(profileKey);
  const idx = existing.findIndex((h) => isSameHost(h, matcher));
  if (idx < 0) return existing;

  const updated = normalizeLinkedHost(
    {
      ...patch,
      id: existing[idx].id,
      source: existing[idx].source,
    },
    existing[idx]
  );
  existing[idx] = updated;
  return saveProfileHosts(profileKey, existing);
}

export function removeLinkedHost(profileKey = "local", hostId) {
  if (!hostId) return getLinkedHosts(profileKey);
  const existing = getLinkedHosts(profileKey).filter((h) => h.id !== hostId);
  if (setHostToken(profileKey, hostId, "")) persistHostTokens();
  if (getActiveLinkedHostId(profileKey) === hostId) {
    setActiveLinkedHostId(profileKey, "");
  }
  return saveProfileHosts(profileKey, existing);
}

export function getActiveLinkedHostId(profileKey = "local") {
  if (typeof window === "undefined") return "";
  try {
    const raw = window.localStorage.getItem(ACTIVE_HOST_STORAGE_KEY);
    if (!raw) return "";
    const map = JSON.parse(raw);
    return cleanStr(map?.[profileKey]);
  } catch {
    return "";
  }
}

export function setActiveLinkedHostId(profileKey = "local", hostId) {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(ACTIVE_HOST_STORAGE_KEY);
    const map = raw ? JSON.parse(raw) : {};
    if (hostId) {
      map[profileKey] = hostId;
    } else {
      delete map[profileKey];
    }
    window.localStorage.setItem(ACTIVE_HOST_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Silencioso
  }
}

export function getActiveLinkedHost(profileKey = "local") {
  const hosts = getLinkedHosts(profileKey);
  const activeId = getActiveLinkedHostId(profileKey);
  if (activeId) {
    const byId = hosts.find((h) => h.id === activeId);
    if (byId) return byId;
  }
  const cfg = getServerConfig();
  if (cfg.host) {
    const byCfg = hosts.find(
      (h) =>
        (h.lanIp === cfg.host || h.tailscaleIp === cfg.host) &&
        (String(h.port || DEFAULT_API_PORT) === String(cfg.port || DEFAULT_API_PORT) ||
          (h.tlsPort && String(h.tlsPort) === String(cfg.port)))
    );
    if (byCfg) return byCfg;
  }
  return null;
}

export function resolveHostTargetIp(host) {
  return cleanStr(host?.lanIp || host?.lan_ip || host?.tailscaleIp || host?.tailscale_ip);
}

/**
 * Seleciona um PC vinculado (esteja online ou offline), aplicando endereço, porta,
 * token e configuração de Wake-on-LAN específicos daquela máquina.
 */
export function selectLinkedHost(profileKey = "local", host) {
  if (!host) return null;
  const incoming = normalizeLinkedHost(host);
  const saved = upsertLinkedHost(profileKey, incoming) || [];
  // Usa o registro mesclado: uma descoberta na rede mantém o certificado que veio da nuvem
  const normalized = saved.find((h) => isSameHost(h, incoming)) || incoming;
  setActiveLinkedHostId(profileKey, normalized.id);

  const targetIp = resolveHostTargetIp(normalized);
  if (targetIp) {
    // PC com certificado fixado: HTTPS/WSS na porta própria, sem voltar para HTTP
    const useTls = canPinTls() && hasTlsPin(normalized);
    if (useTls) void pinHostCertificate(normalized);
    setServerConfig({
      protocol: useTls ? "https:" : normalized.protocol || "http:",
      host: targetIp,
      port: String(useTls ? normalized.tlsPort : normalized.port || DEFAULT_API_PORT),
    });
  }

  if (normalized.deviceToken) {
    setApiToken(normalized.deviceToken, { remember: true });
  }

  if (normalized.macAddress) {
    setWolConfig({
      mac: normalized.macAddress,
      broadcastIp: normalized.broadcastIp || "",
      port: normalized.wolPort || 9,
      source: "auto",
    });
  } else {
    syncLearnedWolConfig({ mac: "", broadcastIp: "" });
  }

  return normalized;
}

/**
 * Limpa estado de conexão ativo (IP/porta do host, token no Keystore/sessionStorage e MAC WoL)
 * ao deslogar ou trocar de usuário, impedindo vazamento de host entre contas no mesmo dispositivo.
 */
export function clearActiveHostRuntimeState() {
  clearServerConfig();
  setApiToken("", { remember: false });
  setWolConfig({ mac: "" });
}

/*
 * Inicialização do cofre de tokens:
 * 1) migra tokens legados gravados em texto puro no localStorage (versões <= 1.37.6);
 * 2) no Android, mescla com o que já está no Keystore; na Web, com o sessionStorage.
 */
const linkedHostTokensReady = (async () => {
  if (typeof window === "undefined") return;
  let migrated = false;
  try {
    const raw = window.localStorage.getItem(LINKED_HOSTS_STORAGE_KEY);
    if (raw && /"device_?[tT]oken"\s*:\s*"[^"]+"/.test(raw)) {
      writeAllProfilesMap(readAllProfilesMap());
      migrated = true;
    }
  } catch {
    // Silencioso
  }

  let stored = {};
  try {
    if (isNativeApp()) {
      const res = await NativeSecureStorage.get({ key: HOST_TOKENS_STORAGE_KEY });
      stored = parseTokenMap(res?.value);
    } else {
      stored = parseTokenMap(window.sessionStorage.getItem(HOST_TOKENS_STORAGE_KEY));
    }
  } catch {
    stored = {};
  }

  // Tokens em memória (migrados ou recebidos agora) têm prioridade sobre os armazenados
  for (const [profileKey, byHost] of Object.entries(stored)) {
    if (!byHost || typeof byHost !== "object") continue;
    for (const [hostId, token] of Object.entries(byHost)) {
      if (!getHostToken(profileKey, hostId)) setHostToken(profileKey, hostId, token);
    }
  }
  if (migrated) persistHostTokens();
})();

/** Resolve quando os tokens por PC foram carregados do Keystore/sessionStorage. */
export function waitForLinkedHostTokens() {
  return linkedHostTokensReady;
}
