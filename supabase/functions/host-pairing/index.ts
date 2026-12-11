// Supabase Edge Function: host-pairing
// Gerencia o vínculo do PC Host via Código de 6 dígitos + Heartbeat do Host
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function generateSixDigitCode(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(100000 + (bytes[0] % 900000));
}

function generateRandomHex(byteLen = 24): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// O segredo do host nunca é guardado em texto puro: o banco só conhece o SHA-256 (hex)
async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPlausibleSecret(secret: string): boolean {
  return secret.length >= 16 && secret.length <= 256;
}

// Nome de exibição do perfil; sem ele, e-mail mascarado (ex.: "ig***@gmail.com"). Nunca o e-mail completo.
// deno-lint-ignore no-explicit-any
async function describeAccount(admin: any, userId: string): Promise<string> {
  try {
    const { data: profile } = await admin
      .from("profiles")
      .select("display_name")
      .eq("user_id", userId)
      .maybeSingle();
    const name = String(profile?.display_name || "").trim();
    if (name) return name.slice(0, 80);

    const { data } = await admin.auth.admin.getUserById(userId);
    const email = String(data?.user?.email || "").trim();
    const at = email.indexOf("@");
    if (at > 0) return `${email.slice(0, Math.min(2, at))}***${email.slice(at)}`.slice(0, 80);
  } catch {
    // Sem nome: o PC mostra um identificador curto
  }
  return "";
}

// ===== Validação dos dados enviados pelo PC (create e heartbeat) =====
// "create" não exige login: sem estes limites, qualquer um gravava textos de qualquer tamanho no banco.
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const MAC_RE = /^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i;
const DEVICE_TOKEN_RE = /^gl_dev_[0-9a-f]{64}$/;

function cleanText(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function cleanIp(value: unknown): string {
  const ip = String(value ?? "").trim();
  return IPV4_RE.test(ip) ? ip : "";
}

function cleanMac(value: unknown): string {
  const mac = String(value ?? "").trim();
  return MAC_RE.test(mac) ? mac.toUpperCase() : "";
}

function cleanPort(value: unknown): number {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 3060;
}

// Campos de rede/versão comuns a create e heartbeat
function hostFields(payload: Record<string, unknown>) {
  return {
    lan_ip: cleanIp(payload.lan_ip),
    tailscale_ip: cleanIp(payload.tailscale_ip),
    port: cleanPort(payload.port),
    mac_address: cleanMac(payload.mac_address),
    broadcast_ip: cleanIp(payload.broadcast_ip),
    app_version: cleanText(payload.app_version, 32),
  };
}

// IP de origem só como hash (limite de criação de códigos por origem, sem guardar o IP)
async function clientIpHash(req: Request): Promise<string> {
  const forwarded = req.headers.get("x-forwarded-for") || req.headers.get("cf-connecting-ip") || "";
  const ip = forwarded.split(",")[0].trim();
  return ip ? await sha256Hex(`gl-pairing:${ip}`) : "";
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// HTTPS da rede local (migration 012): porta e SHA-256 da chave pública do certificado do PC.
// Os dois vêm juntos e válidos, ou nenhum é gravado (o app continua em HTTP).
function tlsFields(payload: Record<string, unknown>): { tls_port: number | null; tls_spki_sha256: string | null } {
  const port = Number(payload?.tls_port);
  const spki = String(payload?.tls_spki_sha256 || "").trim().toLowerCase();
  if (Number.isInteger(port) && port > 0 && port <= 65535 && /^[0-9a-f]{64}$/.test(spki)) {
    return { tls_port: port, tls_spki_sha256: spki };
  }
  return { tls_port: null, tls_spki_sha256: null };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Supabase env not configured" }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const payload = await req.json().catch(() => ({}));
  const action = String(payload?.action || "").trim();

  // 1. PC Host solicita um código temporário de 6 dígitos
  if (action === "create") {
    const hostname = cleanText(payload.hostname, 64);
    const hostSecret = String(payload.host_secret || payload.local_secret || "").trim();
    const pairingDeviceToken = String(payload.pairing_device_token || "").trim();
    if (!hostname || !hostSecret) {
      return jsonResponse({ error: "hostname e host_secret são obrigatórios" }, 400);
    }
    if (!isPlausibleSecret(hostSecret)) {
      return jsonResponse({ error: "host_secret inválido" }, 400);
    }
    if (pairingDeviceToken && !DEVICE_TOKEN_RE.test(pairingDeviceToken)) {
      return jsonResponse({ error: "pairing_device_token inválido" }, 400);
    }
    const hostSecretHash = await sha256Hex(hostSecret);

    // Limite por origem e teto global de códigos pendentes (o espaço tem só 900 mil códigos)
    const ipHash = await clientIpHash(req);
    const { data: refusal, error: guardErr } = await admin.rpc("host_pairing_create_guard", { p_ip_hash: ipHash });
    if (guardErr) {
      return jsonResponse({ error: "Não foi possível gerar o código agora. Tente novamente." }, 503);
    }
    if (refusal === "rate_limited") {
      return jsonResponse({ error: "Muitos códigos gerados a partir desta rede. Aguarde alguns minutos." }, 429);
    }
    if (refusal) {
      return jsonResponse({ error: "Serviço de pareamento ocupado. Tente novamente em instantes." }, 503);
    }

    // Limpa códigos expirados antigos
    await admin
      .from("host_pairing_codes")
      .delete()
      .lt("expires_at", new Date().toISOString());

    const pollToken = generateRandomHex(24);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateSixDigitCode();
      const { error } = await admin.from("host_pairing_codes").insert({
        code,
        poll_token: pollToken,
        hostname,
        ...hostFields(payload),
        host_secret_hash: hostSecretHash,
        pairing_device_token: pairingDeviceToken || null,
        os_version: cleanText(payload.os_version, 64) || "Windows",
        creator_ip_hash: ipHash || null,
        ...tlsFields(payload),
        expires_at: expiresAt,
      });

      if (!error) {
        return jsonResponse({
          success: true,
          code,
          poll_token: pollToken,
          expires_at: expiresAt,
        });
      }
    }

    return jsonResponse({ error: "Não foi possível gerar código único. Tente novamente." }, 500);
  }

  // 2. PC Host consulta se o usuário já digitou o código no celular
  if (action === "poll") {
    const code = String(payload.code || "").replace(/\D/g, "");
    const pollToken = String(payload.poll_token || "").trim();
    if (code.length !== 6 || !pollToken) {
      return jsonResponse({ error: "code e poll_token são obrigatórios" }, 400);
    }

    const { data, error } = await admin
      .from("host_pairing_codes")
      .select("status, claimed_host_id, claimed_by_user_id, claimed_device_name, claimed_device_install_id, expires_at")
      .eq("code", code)
      .eq("poll_token", pollToken)
      .maybeSingle();

    if (error || !data) {
      return jsonResponse({ status: "not_found" }, 404);
    }

    if (data.status === "pending" && new Date(data.expires_at).getTime() < Date.now()) {
      return jsonResponse({ status: "expired" });
    }

    // Nome legível de quem usou o código, para o PC pedir aprovação quando for outra conta.
    // Só o PC que gerou o código (dono do poll_token) recebe isto.
    let claimedByName = "";
    if (data.status === "claimed" && data.claimed_by_user_id) {
      claimedByName = await describeAccount(admin, data.claimed_by_user_id);
    }

    return jsonResponse({
      status: data.status,
      host_id: data.claimed_host_id || null,
      user_id: data.claimed_by_user_id || null,
      claimed_by_name: claimedByName,
      // Nome amigável e ID de instalação informados pelo celular (migration 009)
      device_name: data.status === "claimed" ? data.claimed_device_name || "" : "",
      device_install_id: data.status === "claimed" ? data.claimed_device_install_id || "" : "",
    });
  }

  // 3. Heartbeat periódico do PC Host (autenticado exclusivamente via host_secret)
  if (action === "heartbeat") {
    const hostId = String(payload.host_id || "").trim();
    const hostSecret = String(payload.host_secret || payload.local_secret || "").trim();
    if (!hostId || !hostSecret) {
      return jsonResponse({ error: "host_id e host_secret são obrigatórios" }, 400);
    }
    if (!UUID_RE.test(hostId) || !isPlausibleSecret(hostSecret)) {
      return jsonResponse({ error: "Host não encontrado ou segredo inválido" }, 401);
    }
    const hostSecretHash = await sha256Hex(hostSecret);

    const { data, error } = await admin
      .from("hosts")
      .update({
        ...hostFields(payload),
        ...tlsFields(payload),
        last_seen_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", hostId)
      .eq("host_secret_hash", hostSecretHash)
      .select("id, hostname, last_seen_at")
      .maybeSingle();

    if (error || !data) {
      return jsonResponse({ error: "Host não encontrado ou segredo inválido" }, 401);
    }

    return jsonResponse({ success: true, host: data });
  }

  return jsonResponse({ error: "Ação inválida" }, 400);
});
