const dgram = require("dgram");
const os = require("os");

const DISCOVERY_UDP_PORT = Number(process.env.DISCOVERY_UDP_PORT || 3061);
const DISCOVERY_PROBE_PREFIX = "GAMELAUNCHER_DISCOVER";

function buildDiscoveryPayload({ port, version, requiresAuth, localToken = "", wol = {}, serverIp = "" }) {
  return {
    service: "gamelauncher",
    hostname: os.hostname(),
    version: String(version || "1.0.0"),
    ip: wol?.lanIp || serverIp || "127.0.0.1",
    port: Number(port) || 3060,
    requiresAuth: Boolean(requiresAuth),
    localToken: String(localToken || ""),
    wol: {
      mac: wol?.mac || "",
      broadcastIp: wol?.broadcastIp || "",
      port: Number(wol?.port) || 9,
    },
  };
}

function startDiscoveryResponder(getPayload) {
  let socket = null;
  try {
    socket = dgram.createSocket({ type: "udp4", reuseAddr: true });

    socket.on("error", (err) => {
      console.warn(`[Discovery] Aviso UDP porta ${DISCOVERY_UDP_PORT}: ${err.message}`);
      try {
        socket.close();
      } catch {}
    });

    socket.on("message", (msg, rinfo) => {
      const text = String(msg || "").trim();
      if (!text.startsWith(DISCOVERY_PROBE_PREFIX)) return;

      try {
        const payload = typeof getPayload === "function" ? getPayload() : {};
        const buf = Buffer.from(JSON.stringify(payload), "utf8");
        socket.send(buf, 0, buf.length, rinfo.port, rinfo.address, () => {});
      } catch {
        // Silencioso
      }
    });

    socket.bind(DISCOVERY_UDP_PORT, "0.0.0.0", () => {
      try {
        socket.setBroadcast(true);
      } catch {}
      console.log(`[Discovery] Escutando descoberta automática UDP na porta ${DISCOVERY_UDP_PORT}`);
    });
  } catch (err) {
    console.warn(`[Discovery] Falha ao iniciar UDP discovery: ${err.message}`);
  }

  return {
    port: DISCOVERY_UDP_PORT,
    close() {
      try {
        socket?.close();
      } catch {}
    },
  };
}

module.exports = {
  DISCOVERY_UDP_PORT,
  DISCOVERY_PROBE_PREFIX,
  buildDiscoveryPayload,
  startDiscoveryResponder,
};
