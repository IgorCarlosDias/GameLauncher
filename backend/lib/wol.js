// Funções puras para Wake-on-LAN (Magic Packet RFC/AMD, detecção de NIC física e cálculo de broadcast).

const VIRTUAL_INTERFACE_PATTERNS = [
  /vethernet/i,
  /\bwsl\b/i,
  /hyper-v/i,
  /virtualbox/i,
  /vboxnet/i,
  /vmware/i,
  /vmnet/i,
  /docker/i,
  /tailscale/i,
  /zerotier/i,
  /radmin/i,
  /hamachi/i,
  /loopback/i,
  /tunnel/i,
  /teredo/i,
  /isatap/i,
  /bluetooth/i,
  /npcap/i,
];

const WIRED_INTERFACE_PATTERNS = [
  /ethernet/i,
  /\beth\d*\b/i,
  /\benp\d+/i,
  /\beno\d+/i,
  /\blan\b/i,
  /realtek/i,
  /intel.*(i21|i22|ethernet|gb)/i,
];

/**
 * Normaliza qualquer representação de endereço MAC ("aa-bb-cc-dd-ee-ff", "AABBCCDDEEFF", etc.)
 * para o formato canônico "AA:BB:CC:DD:EE:FF". Retorna "" se inválido, nulo ou broadcast/zero.
 */
function normalizeMacAddress(raw) {
  const hex = String(raw || "")
    .replace(/[^0-9A-Fa-f]/g, "")
    .toUpperCase();
  if (hex.length !== 12) return "";
  if (hex === "000000000000" || hex === "FFFFFFFFFFFF") return "";
  return hex.match(/.{2}/g).join(":");
}

function ipv4ToInt(ip) {
  const parts = String(ip || "").trim().split(".");
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    acc = ((acc << 8) | n) >>> 0;
  }
  return acc;
}

function intToIpv4(num) {
  return [
    (num >>> 24) & 0xff,
    (num >>> 16) & 0xff,
    (num >>> 8) & 0xff,
    num & 0xff,
  ].join(".");
}

/**
 * Verifica se um endereço IPv4 pertence a uma faixa LAN privada RFC 1918
 * (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16). Exclui loopback, link-local e CGNAT/Tailscale.
 */
function isPrivateLanIpv4(ip) {
  const parts = String(ip || "").trim().split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  if (parts[0] === 10) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  return false;
}

function isVirtualInterfaceName(name) {
  const label = String(name || "").trim();
  if (!label) return false;
  return VIRTUAL_INTERFACE_PATTERNS.some((re) => re.test(label));
}

/**
 * Calcula o endereço IPv4 de broadcast direcionado da sub-rede a partir do IP e máscara
 * (ex: "192.168.0.204" + "255.255.255.0" -> "192.168.0.255").
 */
function computeSubnetBroadcast(ipv4, netmask) {
  const ipInt = ipv4ToInt(ipv4);
  const maskInt = ipv4ToInt(netmask);
  if (ipInt === null || maskInt === null || maskInt === 0 || maskInt === 0xffffffff) {
    return "255.255.255.255";
  }
  const broadcastInt = (ipInt | (~maskInt >>> 0)) >>> 0;
  return intToIpv4(broadcastInt);
}

/**
 * Cria o Magic Packet Wake-on-LAN padrão de 102 bytes:
 * 6 bytes de sincronização (0xFF) seguidos por 16 repetições do MAC de 6 bytes.
 */
function createMagicPacket(macAddress) {
  const normalized = normalizeMacAddress(macAddress);
  if (!normalized) {
    throw new Error("Endereço MAC inválido. Formato esperado: AA:BB:CC:DD:EE:FF");
  }
  const cleanHex = normalized.replace(/:/g, "");
  const macBuffer = Buffer.from(cleanHex, "hex");
  const packet = Buffer.alloc(102);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i++) {
    macBuffer.copy(packet, 6 + i * 6, 0, 6);
  }
  return packet;
}

/**
 * Analisa `os.networkInterfaces()` e seleciona automaticamente a placa de rede física
 * ideal para Wake-on-LAN (ignorando adaptadores virtuais WSL/Hyper-V/Tailscale/Docker e priorizando Ethernet).
 */
function detectWakeOnLanTarget({
  networkInterfaces = {},
  serverIp = "",
  envMac = "",
  envBroadcast = "",
} = {}) {
  const cleanServerIp = String(serverIp || "").trim();
  const explicitMac = normalizeMacAddress(envMac);
  const explicitBroadcast =
    ipv4ToInt(envBroadcast) !== null ? String(envBroadcast).trim() : "";

  const candidates = [];

  for (const [name, entries] of Object.entries(networkInterfaces || {})) {
    if (!Array.isArray(entries)) continue;
    const isVirtual = isVirtualInterfaceName(name);
    const isWired = WIRED_INTERFACE_PATTERNS.some((re) => re.test(name));

    for (const iface of entries) {
      if (!iface || iface.internal) continue;
      const isIpv4 = iface.family === "IPv4" || iface.family === 4;
      if (!isIpv4) continue;

      const mac = normalizeMacAddress(iface.mac);
      const address = String(iface.address || "").trim();
      if (!address) continue;

      const netmask = String(iface.netmask || "255.255.255.0").trim();
      const broadcastIp = computeSubnetBroadcast(address, netmask);
      const isLan = isPrivateLanIpv4(address);

      let score = 0;
      if (mac) score += 20;
      if (!isVirtual) score += 50;
      else score -= 80;
      if (isLan) score += 30;
      if (isWired) score += 25;
      if (cleanServerIp && address === cleanServerIp && isLan) score += 100;

      candidates.push({
        name,
        address,
        netmask,
        mac,
        broadcastIp,
        isVirtual,
        isLan,
        isWired,
        score,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  if (explicitMac) {
    const matched = candidates.find((c) => c.mac === explicitMac);
    const bestLan = matched || candidates.find((c) => c.isLan && !c.isVirtual) || candidates[0];
    return {
      mac: explicitMac,
      broadcastIp: explicitBroadcast || bestLan?.broadcastIp || "255.255.255.255",
      lanIp: bestLan?.address || cleanServerIp || "",
      interfaceName: matched?.name || "Configurado manualmente",
      source: "env",
      candidates: candidates.filter((c) => c.mac && !c.isVirtual),
    };
  }

  const best = candidates.find((c) => c.mac && !c.isVirtual) || candidates.find((c) => c.mac);
  return {
    mac: best?.mac || "",
    broadcastIp: explicitBroadcast || best?.broadcastIp || "255.255.255.255",
    lanIp: best?.address || cleanServerIp || "",
    interfaceName: best?.name || "",
    source: best ? "auto" : "none",
    candidates: candidates.filter((c) => c.mac && !c.isVirtual),
  };
}

module.exports = {
  normalizeMacAddress,
  isPrivateLanIpv4,
  isVirtualInterfaceName,
  computeSubnetBroadcast,
  createMagicPacket,
  detectWakeOnLanTarget,
};
