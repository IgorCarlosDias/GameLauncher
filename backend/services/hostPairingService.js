const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const axios = require("axios");
const { protectSecret, unprotectSecret } = require("../lib/secretStore");

const IDENTITY_FILE = path.join(__dirname, "..", "host-identity.json");
const HEARTBEAT_INTERVAL_MS = 30 * 1000;
const POLL_INTERVAL_MS = 3000;
const DEFAULT_SUPABASE_URL = "https://kcsodwqmcadgxsfobhcw.supabase.co";
const DEFAULT_SUPABASE_ANON_KEY = "sb_publishable_qGyfbpTYJ2hFyiYxI6I7XQ_Tb7JXR97";

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}

function generateHostSecret() {
  return "gl_hst_" + crypto.randomBytes(32).toString("hex");
}

function generateDeviceToken() {
  return "gl_dev_" + crypto.randomBytes(32).toString("hex");
}

function detectTailscaleIp() {
  const nets = os.networkInterfaces();
  for (const addrs of Object.values(nets || {})) {
    for (const addr of addrs || []) {
      if (addr.family === "IPv4" && !addr.internal && addr.address.startsWith("100.")) {
        const second = Number(addr.address.split(".")[1]);
        if (second >= 64 && second <= 127) {
          return addr.address;
        }
      }
    }
  }
  return "";
}

function normalizePairedDevices(rawDevices) {
  if (!Array.isArray(rawDevices)) return [];
  return rawDevices
    .filter((d) => d && typeof d === "object" && typeof d.tokenHash === "string" && d.tokenHash.length === 64)
    .map((d) => ({
      id: String(d.id || crypto.randomUUID()),
      name: String(d.name || "Dispositivo Android").slice(0, 80),
      tokenHash: String(d.tokenHash),
      createdAt: String(d.createdAt || new Date().toISOString()),
      lastUsedAt: String(d.lastUsedAt || ""),
    }));
}

function loadHostIdentity(filePath = IDENTITY_FILE) {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object") {
        // Suporte a migração do campo legado localSecret -> hostSecret (nunca reutilizado como device_token)
        const rawHostSecret = parsed.hostSecret || parsed.localSecret || "";
        const plainHostSecret = unprotectSecret(rawHostSecret) || generateHostSecret();
        const loaded = {
          hostId: String(parsed.hostId || ""),
          userId: String(parsed.userId || ""),
          hostname: String(parsed.hostname || os.hostname()),
          hostSecret: plainHostSecret,
          pairedAt: String(parsed.pairedAt || ""),
          pairedDevices: normalizePairedDevices(parsed.pairedDevices),
        };
        if (!parsed.hostSecret || parsed.localSecret) {
          saveHostIdentity(loaded, filePath);
        }
        return loaded;
      }
    }
  } catch {
    // Recria abaixo se corrompido
  }

  const fresh = {
    hostId: "",
    userId: "",
    hostname: os.hostname(),
    hostSecret: generateHostSecret(),
    pairedAt: "",
    pairedDevices: [],
  };
  saveHostIdentity(fresh, filePath);
  return fresh;
}

function saveHostIdentity(identity, filePath = IDENTITY_FILE) {
  const plainHostSecret = String(identity.hostSecret || generateHostSecret());
  const normalized = {
    hostId: String(identity.hostId || ""),
    userId: String(identity.userId || ""),
    hostname: String(identity.hostname || os.hostname()),
    hostSecret: plainHostSecret,
    pairedAt: String(identity.pairedAt || ""),
    pairedDevices: normalizePairedDevices(identity.pairedDevices),
  };

  const toDisk = {
    hostId: normalized.hostId,
    userId: normalized.userId,
    hostname: normalized.hostname,
    hostSecret: protectSecret(normalized.hostSecret),
    pairedAt: normalized.pairedAt,
    pairedDevices: normalized.pairedDevices,
  };

  fs.writeFileSync(filePath, JSON.stringify(toDisk, null, 2), "utf8");
  return normalized;
}

function formatPairingCode(code = "") {
  const clean = String(code).replace(/\D/g, "");
  if (clean.length === 6) {
    return `${clean.slice(0, 3)}-${clean.slice(3)}`;
  }
  return clean;
}

function createHostPairingManager({
  identityFile = IDENTITY_FILE,
  getConfig,
  getHostSnapshot,
} = {}) {
  let identity = loadHostIdentity(identityFile);
  let activePairing = null; // { code, pollToken, pendingDeviceToken, pendingDeviceName, expiresAt }
  let pollTimer = null;
  let heartbeatTimer = null;
  let lastHeartbeatAt = null;
  let lastHeartbeatError = "";

  function getEdgeFunctionUrl() {
    const cfg = typeof getConfig === "function" ? getConfig() : {};
    const base = String(cfg.supabaseUrl || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL)
      .trim()
      .replace(/\/+$/, "");
    const anonKey = String(cfg.supabaseKey || process.env.SUPABASE_KEY || DEFAULT_SUPABASE_ANON_KEY).trim();
    if (!base) return null;
    return {
      url: `${base}/functions/v1/host-pairing`,
      anonKey,
    };
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  async function sendHeartbeatOnce() {
    if (!identity.hostId || !identity.hostSecret) return false;
    const edge = getEdgeFunctionUrl();
    if (!edge) return false;

    const snap = typeof getHostSnapshot === "function" ? getHostSnapshot() : {};
    try {
      await axios.post(
        edge.url,
        {
          action: "heartbeat",
          host_id: identity.hostId,
          host_secret: identity.hostSecret,
          // Campo legado mantido apenas para compatibilidade com Edge Function não atualizada
          local_secret: identity.hostSecret,
          lan_ip: snap.lanIp || "",
          tailscale_ip: snap.tailscaleIp || detectTailscaleIp(),
          port: Number(snap.port) || 3060,
          mac_address: snap.mac || "",
          broadcast_ip: snap.broadcastIp || "",
          app_version: snap.version || "",
        },
        {
          timeout: 8000,
          headers: edge.anonKey ? { apikey: edge.anonKey, Authorization: `Bearer ${edge.anonKey}` } : {},
        }
      );
      lastHeartbeatAt = new Date().toISOString();
      lastHeartbeatError = "";
      return true;
    } catch (err) {
      lastHeartbeatError = err?.response?.data?.error || err?.message || "Erro de heartbeat";
      return false;
    }
  }

  function startHeartbeatLoop() {
    stopHeartbeat();
    if (!identity.hostId) return;
    sendHeartbeatOnce().catch(() => {});
    heartbeatTimer = setInterval(() => {
      sendHeartbeatOnce().catch(() => {});
    }, HEARTBEAT_INTERVAL_MS);
  }

  async function pollOnce() {
    if (!activePairing) {
      stopPolling();
      return;
    }
    const edge = getEdgeFunctionUrl();
    if (!edge) {
      stopPolling();
      return;
    }

    try {
      const { data } = await axios.post(
        edge.url,
        {
          action: "poll",
          code: activePairing.code,
          poll_token: activePairing.pollToken,
        },
        {
          timeout: 8000,
          headers: edge.anonKey ? { apikey: edge.anonKey, Authorization: `Bearer ${edge.anonKey}` } : {},
        }
      );

      if (data?.status === "claimed" && data.host_id) {
        const nextUserId = String(data.user_id || "");
        const userChanged = Boolean(identity.userId && nextUserId && identity.userId !== nextUserId);
        const deviceEntry = {
          id: crypto.randomUUID(),
          name: String(data.device_name || activePairing.pendingDeviceName || "Dispositivo Pareado").slice(0, 80),
          tokenHash: hashToken(activePairing.pendingDeviceToken),
          createdAt: new Date().toISOString(),
          lastUsedAt: "",
        };

        // Se outro usuário assumiu este PC, revoga imediatamente todos os dispositivos do dono anterior
        const baseDevices = userChanged ? [] : identity.pairedDevices;

        identity = saveHostIdentity(
          {
            ...identity,
            hostId: data.host_id,
            userId: nextUserId,
            hostname: os.hostname(),
            pairedAt: new Date().toISOString(),
            pairedDevices: [...baseDevices, deviceEntry],
          },
          identityFile
        );
        activePairing = null;
        stopPolling();
        console.log(`[Pairing] Dispositivo vinculado com sucesso! hostId=${identity.hostId} devices=${identity.pairedDevices.length}`);
        startHeartbeatLoop();
      } else if (data?.status === "expired" || data?.status === "not_found") {
        activePairing = null;
        stopPolling();
      }
    } catch {
      // Tenta novamente no próximo ciclo
    }
  }

  async function startPairing({ deviceName = "Dispositivo Android" } = {}) {
    const edge = getEdgeFunctionUrl();
    if (!edge) {
      throw new Error("SUPABASE_URL não configurado no servidor.");
    }

    const pendingDeviceToken = generateDeviceToken();
    const snap = typeof getHostSnapshot === "function" ? getHostSnapshot() : {};
    const { data } = await axios.post(
      edge.url,
      {
        action: "create",
        hostname: os.hostname(),
        host_secret: identity.hostSecret,
        // Enviado de forma transitória para host_pairing_codes e entregue UMA vez ao dispositivo que reivindicar o código
        pairing_device_token: pendingDeviceToken,
        // Compatibilidade transitória caso a Edge Function ainda espere local_secret
        local_secret: identity.hostSecret,
        lan_ip: snap.lanIp || "",
        tailscale_ip: snap.tailscaleIp || detectTailscaleIp(),
        port: Number(snap.port) || 3060,
        mac_address: snap.mac || "",
        broadcast_ip: snap.broadcastIp || "",
        os_version: `Windows ${os.release()}`,
        app_version: snap.version || "",
      },
      {
        timeout: 10000,
        headers: edge.anonKey ? { apikey: edge.anonKey, Authorization: `Bearer ${edge.anonKey}` } : {},
      }
    );

    if (!data?.code || !data?.poll_token) {
      throw new Error(data?.error || "Resposta inválida da Edge Function host-pairing.");
    }

    activePairing = {
      code: String(data.code),
      pollToken: String(data.poll_token),
      pendingDeviceToken,
      pendingDeviceName: String(deviceName || "Dispositivo Android").slice(0, 80),
      expiresAt: data.expires_at,
    };

    stopPolling();
    pollTimer = setInterval(() => {
      pollOnce().catch(() => {});
    }, POLL_INTERVAL_MS);

    return {
      code: activePairing.code,
      formattedCode: formatPairingCode(activePairing.code),
      expiresAt: activePairing.expiresAt,
      hostname: os.hostname(),
    };
  }

  function verifyDeviceToken(candidateToken) {
    if (!candidateToken || typeof candidateToken !== "string") return false;
    const trimmed = candidateToken.trim();
    if (!trimmed) return false;

    const candidateHashBuf = Buffer.from(hashToken(trimmed), "hex");
    for (const dev of identity.pairedDevices) {
      if (!dev.tokenHash || dev.tokenHash.length !== 64) continue;
      const storedBuf = Buffer.from(dev.tokenHash, "hex");
      if (storedBuf.length === candidateHashBuf.length && crypto.timingSafeEqual(candidateHashBuf, storedBuf)) {
        dev.lastUsedAt = new Date().toISOString();
        return true;
      }
    }
    return false;
  }

  function issueLocalDeviceToken(name = "Dispositivo Local") {
    const token = generateDeviceToken();
    const deviceEntry = {
      id: crypto.randomUUID(),
      name: String(name || "Dispositivo Local").slice(0, 80),
      tokenHash: hashToken(token),
      createdAt: new Date().toISOString(),
      lastUsedAt: "",
    };
    identity = saveHostIdentity(
      {
        ...identity,
        pairedDevices: [...identity.pairedDevices, deviceEntry],
      },
      identityFile
    );
    return {
      id: deviceEntry.id,
      name: deviceEntry.name,
      token,
      createdAt: deviceEntry.createdAt,
    };
  }

  function listDevices() {
    return identity.pairedDevices.map((d) => ({
      id: d.id,
      name: d.name,
      createdAt: d.createdAt,
      lastUsedAt: d.lastUsedAt,
    }));
  }

  function revokeDevice(deviceId) {
    const id = String(deviceId || "").trim();
    const before = identity.pairedDevices.length;
    const remaining = identity.pairedDevices.filter((d) => d.id !== id);
    if (remaining.length === before) {
      return { success: false, removed: 0 };
    }
    identity = saveHostIdentity(
      {
        ...identity,
        pairedDevices: remaining,
      },
      identityFile
    );
    return { success: true, removed: before - remaining.length };
  }

  function revokeAllDevices() {
    const count = identity.pairedDevices.length;
    identity = saveHostIdentity(
      {
        ...identity,
        pairedDevices: [],
      },
      identityFile
    );
    return { success: true, revokedCount: count };
  }

  function unlinkHost() {
    stopPolling();
    stopHeartbeat();
    activePairing = null;
    // Rotaciona hostSecret e revoga todos os device_tokens imediatamente
    identity = saveHostIdentity(
      {
        ...identity,
        hostId: "",
        userId: "",
        pairedAt: "",
        hostSecret: generateHostSecret(),
        pairedDevices: [],
      },
      identityFile
    );
    return { success: true };
  }

  function getStatus() {
    return {
      paired: Boolean(identity.hostId),
      hostId: identity.hostId || "",
      userId: identity.userId || "",
      hostname: identity.hostname || os.hostname(),
      pairedAt: identity.pairedAt || "",
      pairedDevicesCount: identity.pairedDevices.length,
      devices: listDevices(),
      activeCode: activePairing ? activePairing.code : "",
      formattedCode: activePairing ? formatPairingCode(activePairing.code) : "",
      expiresAt: activePairing ? activePairing.expiresAt : "",
      lastHeartbeatAt,
      lastHeartbeatError,
    };
  }

  return {
    getIdentity: () => ({
      hostId: identity.hostId,
      userId: identity.userId,
      hostname: identity.hostname,
      pairedAt: identity.pairedAt,
      pairedDevicesCount: identity.pairedDevices.length,
    }),
    getHostSecret: () => identity.hostSecret,
    verifyDeviceToken,
    issueLocalDeviceToken,
    listDevices,
    revokeDevice,
    revokeAllDevices,
    getStatus,
    startPairing,
    unlinkHost,
    startHeartbeatLoop,
    stopHeartbeat,
    stopPolling,
  };
}

module.exports = {
  detectTailscaleIp,
  loadHostIdentity,
  saveHostIdentity,
  formatPairingCode,
  hashToken,
  createHostPairingManager,
};
