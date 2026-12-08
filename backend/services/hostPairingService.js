const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const axios = require("axios");

const IDENTITY_FILE = path.join(__dirname, "..", "host-identity.json");
const HEARTBEAT_INTERVAL_MS = 30 * 1000;
const POLL_INTERVAL_MS = 3000;
const DEFAULT_SUPABASE_URL = "https://kcsodwqmcadgxsfobhcw.supabase.co";
const DEFAULT_SUPABASE_ANON_KEY = "sb_publishable_qGyfbpTYJ2hFyiYxI6I7XQ_Tb7JXR97";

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

function loadHostIdentity(filePath = IDENTITY_FILE) {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object" && parsed.localSecret) {
        return parsed;
      }
    }
  } catch {
    // Recria abaixo se corrompido
  }

  const fresh = {
    hostId: "",
    userId: "",
    hostname: os.hostname(),
    localSecret: crypto.randomBytes(32).toString("hex"),
    pairedAt: "",
  };
  saveHostIdentity(fresh, filePath);
  return fresh;
}

function saveHostIdentity(identity, filePath = IDENTITY_FILE) {
  const data = {
    hostId: String(identity.hostId || ""),
    userId: String(identity.userId || ""),
    hostname: String(identity.hostname || os.hostname()),
    localSecret: String(identity.localSecret || crypto.randomBytes(32).toString("hex")),
    pairedAt: String(identity.pairedAt || ""),
  };
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
  return data;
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
  let activePairing = null; // { code, pollToken, expiresAt }
  let pollTimer = null;
  let heartbeatTimer = null;
  let lastHeartbeatAt = null;
  let lastHeartbeatError = "";

  function getEdgeFunctionUrl() {
    const cfg = typeof getConfig === "function" ? getConfig() : {};
    const base = String(cfg.supabaseUrl || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).trim().replace(/\/+$/, "");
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
    if (!identity.hostId || !identity.localSecret) return false;
    const edge = getEdgeFunctionUrl();
    if (!edge) return false;

    const snap = typeof getHostSnapshot === "function" ? getHostSnapshot() : {};
    try {
      await axios.post(
        edge.url,
        {
          action: "heartbeat",
          host_id: identity.hostId,
          local_secret: identity.localSecret,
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
        identity = saveHostIdentity(
          {
            ...identity,
            hostId: data.host_id,
            userId: data.user_id || "",
            hostname: os.hostname(),
            pairedAt: new Date().toISOString(),
          },
          identityFile
        );
        activePairing = null;
        stopPolling();
        console.log(`[Pairing] PC vinculado com sucesso! hostId=${identity.hostId}`);
        startHeartbeatLoop();
      } else if (data?.status === "expired" || data?.status === "not_found") {
        activePairing = null;
        stopPolling();
      }
    } catch {
      // Tenta novamente no próximo ciclo
    }
  }

  async function startPairing() {
    const edge = getEdgeFunctionUrl();
    if (!edge) {
      throw new Error("SUPABASE_URL não configurado no servidor.");
    }

    const snap = typeof getHostSnapshot === "function" ? getHostSnapshot() : {};
    const { data } = await axios.post(
      edge.url,
      {
        action: "create",
        hostname: os.hostname(),
        local_secret: identity.localSecret,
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

  function unlinkHost() {
    stopPolling();
    stopHeartbeat();
    activePairing = null;
    identity = saveHostIdentity(
      {
        ...identity,
        hostId: "",
        userId: "",
        pairedAt: "",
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
      activeCode: activePairing ? activePairing.code : "",
      formattedCode: activePairing ? formatPairingCode(activePairing.code) : "",
      expiresAt: activePairing ? activePairing.expiresAt : "",
      lastHeartbeatAt,
      lastHeartbeatError,
    };
  }

  return {
    getIdentity: () => identity,
    getLocalSecret: () => identity.localSecret,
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
  createHostPairingManager,
};
