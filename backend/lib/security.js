// Funções puras de segurança de rede, perímetro e autenticação (testáveis isoladamente).
const crypto = require("crypto");
const os = require("os");

const DEFAULT_FRONTEND_PORT = "8060";

function ipv4ToInt(ip) {
  const match = String(ip || "").trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const parts = match.slice(1).map((n) => parseInt(n, 10));
  if (parts.some((n) => n < 0 || n > 255)) return null;
  return (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0);
}

function isIpInCidr(clientIp, networkIp, netmask) {
  const c = ipv4ToInt(clientIp);
  const n = ipv4ToInt(networkIp);
  const m = ipv4ToInt(netmask);
  if (c === null || n === null || m === null) return false;
  return ((c & m) >>> 0) === ((n & m) >>> 0);
}

// Faixa CGNAT usada pelo Tailscale: 100.64.0.0/10 (100.64.x.x – 100.127.x.x)
function isTailscaleIp(ip) {
  const match = String(ip || "").trim().match(/^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (!match) return false;
  const second = parseInt(match[1], 10);
  return second >= 64 && second <= 127;
}

function isPrivateIpv4(ip) {
  const n = ipv4ToInt(ip);
  if (n === null) return false;
  const a = (n >>> 24) & 255;
  const b = (n >>> 16) & 255;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isValidWolBroadcastIp(ip) {
  const clean = String(ip || "").trim();
  if (!clean) return false;
  if (clean === "255.255.255.255") return true;
  return isPrivateIpv4(clean);
}

function isLoopbackIp(rawIp) {
  const cleanIp = String(rawIp || "").replace(/^::ffff:/i, "").trim();
  return cleanIp === "127.0.0.1" || cleanIp === "::1" || cleanIp === "localhost";
}

/**
 * Coleta as interfaces IPv4 ativas do host (LAN + Tailscale) com suas máscaras reais.
 */
function getActiveIpv4Interfaces(networkInterfaces = os.networkInterfaces()) {
  const list = [];
  for (const [name, addrs] of Object.entries(networkInterfaces || {})) {
    for (const addr of addrs || []) {
      if (addr.family === "IPv4" && !addr.internal && addr.address && addr.netmask) {
        list.push({
          name,
          address: addr.address,
          netmask: addr.netmask,
          isTailscale: isTailscaleIp(addr.address),
        });
      }
    }
  }
  return list;
}

/**
 * Retorna os endereços de bind seletivo (evita 0.0.0.0 em interfaces públicas):
 * 127.0.0.1 + IP LAN configurado/ativo + IP Tailscale ativo (deduplicados).
 */
function getSelectiveBindAddresses(serverIp, networkInterfaces = os.networkInterfaces()) {
  const targets = new Set(["127.0.0.1"]);
  const active = getActiveIpv4Interfaces(networkInterfaces);

  const cleanServerIp = String(serverIp || "").trim();
  const hasExplicitOnHost = active.some((i) => i.address === cleanServerIp);
  if (hasExplicitOnHost) {
    targets.add(cleanServerIp);
  } else {
    const lanIface = active.find((i) => !i.isTailscale && isPrivateIpv4(i.address));
    if (lanIface) targets.add(lanIface.address);
  }

  for (const iface of active) {
    if (iface.isTailscale) {
      targets.add(iface.address);
    }
  }

  return Array.from(targets);
}

function getAllowedSubnetPrefix(serverIp) {
  const ip = String(serverIp || "").trim();
  const parts = ip.split(".");
  if (parts.length === 4 && parts[0] !== "127") {
    return `${parts[0]}.${parts[1]}.${parts[2]}.`;
  }
  return "";
}

/**
 * Valida se o IP do cliente pertence a:
 * - Loopback (127.0.0.1 / ::1)
 * - Mesma sub-rede calculada pela máscara real (netmask) das interfaces LAN ativas do host
 * - Tailscale (restrito a ALLOWED_TAILSCALE_IPS quando configurado, ou exigindo interface Tailscale ativa no host)
 */
function isAllowedClientIp(rawIp, serverIp, options = {}) {
  if (!rawIp) return false;
  const cleanIp = String(rawIp).replace(/^::ffff:/i, "").trim();
  if (isLoopbackIp(cleanIp)) return true;

  const nets = options.networkInterfaces || os.networkInterfaces();
  const activeIfaces = getActiveIpv4Interfaces(nets);

  // 1. Sub-rede real calculada pela netmask das interfaces LAN do host
  const lanIfaces = activeIfaces.filter((i) => !i.isTailscale && isPrivateIpv4(i.address));
  if (lanIfaces.length > 0) {
    for (const iface of lanIfaces) {
      if (isIpInCidr(cleanIp, iface.address, iface.netmask)) {
        return true;
      }
    }
  } else if (serverIp && ipv4ToInt(serverIp) !== null && !isLoopbackIp(serverIp)) {
    // Fallback /24 baseado exclusivamente no serverIp informado (ex.: testes unitários isolados)
    if (isIpInCidr(cleanIp, serverIp, "255.255.255.0")) {
      return true;
    }
  }

  // 2. Tailscale: exige ACL explícita (ALLOWED_TAILSCALE_IPS) ou interface Tailscale ativa no host
  if (isTailscaleIp(cleanIp)) {
    const rawAcl =
      options.allowedTailscaleIps !== undefined
        ? options.allowedTailscaleIps
        : process.env.ALLOWED_TAILSCALE_IPS || "";
    const aclList = String(rawAcl)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (aclList.length > 0) {
      return aclList.includes(cleanIp);
    }
    const hostHasTailscale = activeIfaces.some((i) => i.isTailscale);
    return hostHasTailscale || Boolean(options.allowTailscaleWithoutIface);
  }

  return false;
}

/**
 * Allowlist exata de origens CORS / WebSocket (sem startsWith nem wildcard *.ts.net).
 */
function buildAllowedOrigins(serverIp, options = {}) {
  const allowed = new Set([
    "capacitor://localhost",
    "http://localhost",
    "https://localhost",
    "http://127.0.0.1",
    "https://127.0.0.1",
  ]);

  const fePort = String(options.frontendPort || process.env.FRONTEND_PORT || DEFAULT_FRONTEND_PORT).trim();
  const apiPort = String(options.apiPort || process.env.PORT || "3060").trim();

  const hosts = new Set(["localhost", "127.0.0.1"]);
  const cleanSrv = String(serverIp || "").trim();
  if (cleanSrv && !isLoopbackIp(cleanSrv)) hosts.add(cleanSrv);

  const nets = options.networkInterfaces || os.networkInterfaces();
  for (const iface of getActiveIpv4Interfaces(nets)) {
    hosts.add(iface.address);
  }

  const magicDns = String(options.magicDnsHost || process.env.TAILSCALE_MAGICDNS_HOST || "").trim();
  if (magicDns) hosts.add(magicDns);

  for (const h of hosts) {
    allowed.add(`http://${h}`);
    allowed.add(`https://${h}`);
    if (fePort) {
      allowed.add(`http://${h}:${fePort}`);
      allowed.add(`https://${h}:${fePort}`);
    }
    if (apiPort) {
      allowed.add(`http://${h}:${apiPort}`);
      allowed.add(`https://${h}:${apiPort}`);
    }
  }

  const extra = String(options.extraOrigins || process.env.EXTRA_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  for (const orig of extra) {
    allowed.add(orig);
  }

  return allowed;
}

function isAllowedOrigin(origin, serverIp, options = {}) {
  if (!origin) return Boolean(options.allowEmptyOrigin);
  try {
    const parsed = new URL(origin);
    const normalized = `${parsed.protocol}//${parsed.host}`;
    const allowlist = buildAllowedOrigins(serverIp, options);
    return allowlist.has(normalized);
  } catch {
    return false;
  }
}

/**
 * Comparação em tempo constante FAIL-CLOSED: nunca autoriza quando expected está vazio/inválido.
 */
function verifyTokenTimingSafe(provided, expected) {
  if (!expected || typeof expected !== "string" || !expected.trim()) return false;
  if (!provided || typeof provided !== "string" || !provided.trim()) return false;
  const bufA = Buffer.from(provided.trim(), "utf8");
  const bufB = Buffer.from(expected.trim(), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Extrai token Bearer exclusivamente de cabeçalhos HTTP (nunca de query string ?token=).
 */
function extractRequestToken(req) {
  const headers = req?.headers || {};
  const authHeader = String(headers.authorization || "");
  if (/^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, "").trim();
  }
  if (typeof headers["x-api-token"] === "string") {
    return headers["x-api-token"].trim();
  }
  return "";
}

function isAllowedSupabaseUrl(rawUrl) {
  const clean = String(rawUrl || "").trim();
  if (!clean) return true; // vazio = limpar configuração
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== "https:") return false;
    return parsed.hostname.endsWith(".supabase.co") || parsed.hostname.endsWith(".supabase.in");
  } catch {
    return false;
  }
}

function maskIpForLog(rawIp) {
  const clean = String(rawIp || "").replace(/^::ffff:/i, "").trim();
  if (!clean) return "unknown";
  if (isLoopbackIp(clean)) return "127.0.0.1";
  const parts = clean.split(".");
  if (parts.length === 4) {
    return `${parts[0]}.${parts[1]}.x.${parts[3]}`;
  }
  return clean.slice(0, 6) + "***";
}

function maskTokenForLog(token) {
  const clean = String(token || "").trim();
  if (!clean) return "<vazio>";
  if (clean.length <= 8) return "***";
  return `${clean.slice(0, 4)}***${clean.slice(-4)}`;
}

module.exports = {
  ipv4ToInt,
  isIpInCidr,
  isTailscaleIp,
  isPrivateIpv4,
  isValidWolBroadcastIp,
  isLoopbackIp,
  getActiveIpv4Interfaces,
  getSelectiveBindAddresses,
  getAllowedSubnetPrefix,
  isAllowedClientIp,
  buildAllowedOrigins,
  isAllowedOrigin,
  verifyTokenTimingSafe,
  extractRequestToken,
  isAllowedSupabaseUrl,
  maskIpForLog,
  maskTokenForLog,
};
