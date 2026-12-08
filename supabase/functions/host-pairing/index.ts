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

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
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
    const hostname = String(payload.hostname || "").trim();
    const hostSecret = String(payload.host_secret || payload.local_secret || "").trim();
    const pairingDeviceToken = String(payload.pairing_device_token || "").trim();
    if (!hostname || !hostSecret) {
      return jsonResponse({ error: "hostname e host_secret são obrigatórios" }, 400);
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
        lan_ip: String(payload.lan_ip || ""),
        tailscale_ip: String(payload.tailscale_ip || ""),
        port: Number(payload.port) || 3060,
        mac_address: String(payload.mac_address || ""),
        broadcast_ip: String(payload.broadcast_ip || ""),
        local_secret: hostSecret,
        host_secret: hostSecret,
        pairing_device_token: pairingDeviceToken || null,
        os_version: String(payload.os_version || "Windows"),
        app_version: String(payload.app_version || ""),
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
      .select("status, claimed_host_id, claimed_by_user_id, expires_at")
      .eq("code", code)
      .eq("poll_token", pollToken)
      .maybeSingle();

    if (error || !data) {
      return jsonResponse({ status: "not_found" }, 404);
    }

    if (data.status === "pending" && new Date(data.expires_at).getTime() < Date.now()) {
      return jsonResponse({ status: "expired" });
    }

    return jsonResponse({
      status: data.status,
      host_id: data.claimed_host_id || null,
      user_id: data.claimed_by_user_id || null,
    });
  }

  // 3. Heartbeat periódico do PC Host (autenticado exclusivamente via host_secret)
  if (action === "heartbeat") {
    const hostId = String(payload.host_id || "").trim();
    const hostSecret = String(payload.host_secret || payload.local_secret || "").trim();
    if (!hostId || !hostSecret) {
      return jsonResponse({ error: "host_id e host_secret são obrigatórios" }, 400);
    }

    const { data, error } = await admin
      .from("hosts")
      .update({
        lan_ip: String(payload.lan_ip || ""),
        tailscale_ip: String(payload.tailscale_ip || ""),
        port: Number(payload.port) || 3060,
        mac_address: String(payload.mac_address || ""),
        broadcast_ip: String(payload.broadcast_ip || ""),
        app_version: String(payload.app_version || ""),
        last_seen_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", hostId)
      .or(`host_secret.eq.${hostSecret},local_secret.eq.${hostSecret}`)
      .select("id, hostname, last_seen_at")
      .maybeSingle();

    if (error || !data) {
      return jsonResponse({ error: "Host não encontrado ou segredo inválido" }, 401);
    }

    return jsonResponse({ success: true, host: data });
  }

  return jsonResponse({ error: "Ação inválida" }, 400);
});
