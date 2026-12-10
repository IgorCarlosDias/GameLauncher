import { Capacitor, registerPlugin } from "@capacitor/core";

/**
 * HTTPS na rede local com certificado próprio do PC (C8).
 *
 * O PC publica no Supabase a porta HTTPS e o SHA-256 da chave pública (SPKI) do seu certificado
 * autoassinado. O app lê esses dados da conta (nunca da rede local) e os fixa no lado nativo:
 * a WebView só aceita, naquele IP:porta, o certificado com essa chave. Na versão web não há como
 * fixar certificado, então ela continua no endereço HTTP de sempre.
 */
const TlsPin = registerPlugin("TlsPin");

const SPKI_RE = /^[0-9a-f]{64}$/;

export function normalizeTlsSpki(value) {
  const spki = String(value || "").trim().toLowerCase();
  return SPKI_RE.test(spki) ? spki : "";
}

export function normalizeTlsPort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? String(port) : "";
}

/** O host tem porta HTTPS e impressão digital válidas vindas da conta. */
export function hasTlsPin(host) {
  return Boolean(normalizeTlsPort(host?.tlsPort) && normalizeTlsSpki(host?.tlsSpki));
}

/** Só o app Android com o plugin nativo consegue validar o certificado fixado. */
export function canPinTls() {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("TlsPin");
  } catch {
    return false;
  }
}

/** Endereços (LAN e Tailscale) em que o certificado do PC deve ser aceito. */
export function tlsPinTargets(host) {
  if (!hasTlsPin(host)) return [];
  const port = Number(normalizeTlsPort(host.tlsPort));
  const sha256 = normalizeTlsSpki(host.tlsSpki);
  const ips = [host.lanIp, host.tailscaleIp]
    .map((ip) => String(ip || "").trim())
    .filter((ip, i, all) => ip && all.indexOf(ip) === i);
  return ips.map((ip) => ({ host: ip, port, sha256 }));
}

/** Grava o pin no lado nativo para cada endereço do PC. Falhas não derrubam a seleção do PC. */
export async function pinHostCertificate(host) {
  if (!canPinTls()) return false;
  const targets = tlsPinTargets(host);
  if (targets.length === 0) return false;
  try {
    await Promise.all(targets.map((t) => TlsPin.setPin(t)));
    return true;
  } catch {
    return false;
  }
}
