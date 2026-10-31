// Funções puras de segurança de rede e autenticação (testáveis isoladamente).
const crypto = require("crypto");

const DEFAULT_SERVER_IP = "192.168.0.204";
const DEFAULT_SUBNET_PREFIX = "192.168.0.";

// Faixa CGNAT usada pelo Tailscale: 100.64.0.0/10 (100.64.x.x – 100.127.x.x)
function isTailscaleIp(ip) {
  const match = String(ip || "").match(/^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (!match) return false;
  const second = parseInt(match[1], 10);
  return second >= 64 && second <= 127;
}

function getAllowedSubnetPrefix(serverIp) {
  const ip = String(serverIp || DEFAULT_SERVER_IP).trim();
  const parts = ip.split(".");
  if (parts.length === 4 && parts[0] !== "127") {
    return `${parts[0]}.${parts[1]}.${parts[2]}.`;
  }
  return DEFAULT_SUBNET_PREFIX;
}

function isAllowedClientIp(rawIp, serverIp) {
  if (!rawIp) return false;
  const cleanIp = String(rawIp).replace(/^::ffff:/i, "").trim();
  if (cleanIp === "127.0.0.1" || cleanIp === "::1" || cleanIp === "localhost") {
    return true;
  }
  const subnetPrefix = getAllowedSubnetPrefix(serverIp);
  return cleanIp.startsWith(subnetPrefix) || cleanIp.startsWith(DEFAULT_SUBNET_PREFIX) || isTailscaleIp(cleanIp);
}

function isAllowedOrigin(origin, serverIp) {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    const host = url.hostname;
    const srvIp = String(serverIp || DEFAULT_SERVER_IP).trim();
    const subnetPrefix = getAllowedSubnetPrefix(serverIp);

    // Se o host pertence à sub-rede autorizada, localhost ou Tailscale, aceita a conexão
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === srvIp ||
      host.startsWith(subnetPrefix) ||
      host.startsWith(DEFAULT_SUBNET_PREFIX) ||
      isTailscaleIp(host) ||
      host.endsWith(".ts.net")
    );
  } catch {
    return false;
  }
}

function verifyTokenTimingSafe(provided, expected) {
  if (!expected) return true;
  if (!provided || typeof provided !== "string") return false;
  const bufA = Buffer.from(provided.trim(), "utf8");
  const bufB = Buffer.from(expected.trim(), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractRequestToken(req) {
  const headers = req?.headers || {};
  const authHeader = String(headers.authorization || "");
  if (/^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, "").trim();
  }
  if (typeof headers["x-api-token"] === "string") {
    return headers["x-api-token"].trim();
  }
  if (typeof req?.query?.token === "string") {
    return req.query.token.trim();
  }
  return "";
}

module.exports = {
  isTailscaleIp,
  getAllowedSubnetPrefix,
  isAllowedClientIp,
  isAllowedOrigin,
  verifyTokenTimingSafe,
  extractRequestToken,
};
