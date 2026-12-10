// Supabase Edge Function: auth-steam
// Login com Steam via OpenID 2.0 + Account Linking (unificação Google <-> Steam no mesmo user_id)
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const STEAM_OPENID_URL = "https://steamcommunity.com/openid/login";
const OPENID_NS = "http://specs.openid.net/auth/2.0";
const DEFAULT_APP_REDIRECT = "com.gamelauncher.remote://auth/callback";
// SteamID64 de conta individual: 7656119 + 10 dígitos, só no formato oficial do provedor
const STEAM_CLAIMED_ID_RE = /^https:\/\/steamcommunity\.com\/openid\/id\/(7656119\d{10})$/;
const LINK_STATE_TTL_MS = 10 * 60 * 1000;
const REQUIRED_SIGNED_FIELDS = ["op_endpoint", "claimed_id", "identity", "return_to", "response_nonce", "assoc_handle"];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

/** IPv4 de rede privada (RFC 1918) ou da faixa do Tailscale (100.64.0.0/10, CGNAT). */
function isPrivateLanIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return (
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/**
 * Destinos aceitos após o login: os esquemas do app Android, ou a versão web servida pelo
 * próprio PC (localhost ou IP da rede local/Tailscale). Nunca domínios da internet.
 */
function isAllowedRedirect(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (u.username || u.password) return false;
    if (u.protocol === "com.gamelauncher.remote:" || u.protocol === "com.gamelauncher.app:") return true;
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return u.hostname === "localhost" || u.hostname === "127.0.0.1" || isPrivateLanIpv4(u.hostname);
  } catch {
    return false;
  }
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken(bytes = 32): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function textResponse(message: string, status: number): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/** URL de retorno registrada na Steam. A mesma função monta e confere (callback precisa bater exatamente). */
function buildCallbackUrl(supabaseUrl: string, appRedirect: string, linkState: string): URL {
  const callbackUrl = new URL(`${supabaseUrl}/functions/v1/auth-steam`);
  callbackUrl.searchParams.set("action", "callback");
  callbackUrl.searchParams.set("redirect_to", appRedirect);
  if (linkState) callbackUrl.searchParams.set("link_state", linkState);
  return callbackUrl;
}

function buildSteamLoginUrl(supabaseUrl: string, callbackUrl: URL): string {
  const steamParams = new URLSearchParams({
    "openid.ns": OPENID_NS,
    "openid.mode": "checkid_setup",
    "openid.return_to": callbackUrl.toString(),
    "openid.realm": `${supabaseUrl}/`,
    "openid.identity": "http://specs.openid.net/auth/2.0/identifier_select",
    "openid.claimed_id": "http://specs.openid.net/auth/2.0/identifier_select",
  });
  return `${STEAM_OPENID_URL}?${steamParams.toString()}`;
}

/**
 * Confere a asserção OpenID antes de perguntar à Steam se a assinatura vale.
 * Sem isso, uma resposta assinada que a Steam emitiu para OUTRO site (outro return_to/realm)
 * poderia ser reaproveitada aqui para entrar na conta GameLauncher de quem a gerou.
 * Devolve o SteamID64 ou null.
 */
function validateSteamAssertion(params: URLSearchParams, expectedReturnTo: URL): string | null {
  if (params.get("openid.ns") !== OPENID_NS) return null;
  if (params.get("openid.mode") !== "id_res") return null;
  if (params.get("openid.op_endpoint") !== STEAM_OPENID_URL) return null;

  let returnTo: URL;
  try {
    returnTo = new URL(params.get("openid.return_to") || "");
  } catch {
    return null;
  }
  if (returnTo.origin !== expectedReturnTo.origin || returnTo.pathname !== expectedReturnTo.pathname) return null;
  for (const key of ["action", "redirect_to", "link_state"]) {
    if ((returnTo.searchParams.get(key) || "") !== (expectedReturnTo.searchParams.get(key) || "")) return null;
  }

  const signed = (params.get("openid.signed") || "").split(",");
  if (!REQUIRED_SIGNED_FIELDS.every((field) => signed.includes(field))) return null;

  const claimedId = params.get("openid.claimed_id") || "";
  if (claimedId !== params.get("openid.identity")) return null;
  return STEAM_CLAIMED_ID_RE.exec(claimedId)?.[1] ?? null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "start";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Supabase env not configured" }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const resolveRedirect = (raw: string | null) => {
    const requested = raw || DEFAULT_APP_REDIRECT;
    return isAllowedRedirect(requested) ? requested : DEFAULT_APP_REDIRECT;
  };

  // 1. Login com Steam: redireciona para a Steam
  if (action === "start") {
    if (url.searchParams.has("link_token")) {
      // Versões antigas mandavam o JWT na URL (que passava pela Steam). Não aceitamos mais.
      return textResponse("Atualize o GameLauncher para vincular a conta Steam.", 400);
    }
    const appRedirect = resolveRedirect(url.searchParams.get("redirect_to"));
    return Response.redirect(buildSteamLoginUrl(supabaseUrl, buildCallbackUrl(supabaseUrl, appRedirect, "")), 302);
  }

  // 1b. Vincular Steam à conta já logada: POST autenticado devolve a URL da Steam com um state de uso único.
  //     O JWT fica no cabeçalho desta chamada e nunca vai para a URL.
  if (action === "link_start") {
    if (req.method !== "POST") return jsonResponse({ error: "Use POST" }, 405);
    if (!anonKey) return jsonResponse({ error: "Supabase env not configured" }, 500);

    const authHeader = req.headers.get("Authorization") || "";
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    const userId = userData?.user?.id;
    if (userErr || !userId) return jsonResponse({ error: "Sessão inválida ou expirada" }, 401);

    const body = await req.json().catch(() => ({}));
    const appRedirect = resolveRedirect(typeof body?.redirect_to === "string" ? body.redirect_to : null);

    const nowIso = new Date().toISOString();
    await admin.from("steam_link_states").delete().lt("expires_at", nowIso);

    const state = randomToken();
    const { error: insertErr } = await admin.from("steam_link_states").insert({
      state_hash: await sha256Hex(state),
      user_id: userId,
      expires_at: new Date(Date.now() + LINK_STATE_TTL_MS).toISOString(),
    });
    if (insertErr) {
      console.error("[auth-steam] link_start insert:", insertErr.message);
      return jsonResponse({ error: "Não foi possível iniciar a vinculação." }, 500);
    }

    return jsonResponse({ url: buildSteamLoginUrl(supabaseUrl, buildCallbackUrl(supabaseUrl, appRedirect, state)) });
  }

  // 2. Callback da Steam: valida a asserção, a assinatura e o nonce; depois vincula ou entra
  if (action === "callback") {
    const appRedirect = resolveRedirect(url.searchParams.get("redirect_to"));
    const linkState = url.searchParams.get("link_state") || "";
    const expectedReturnTo = buildCallbackUrl(supabaseUrl, appRedirect, linkState);

    const steamId64 = validateSteamAssertion(url.searchParams, expectedReturnTo);
    if (!steamId64) {
      return textResponse("Resposta da Steam inválida para este login.", 401);
    }

    const verifyParams = new URLSearchParams();
    for (const [k, v] of url.searchParams.entries()) {
      if (k.startsWith("openid.")) verifyParams.set(k, v);
    }
    verifyParams.set("openid.mode", "check_authentication");

    const verifyRes = await fetch(STEAM_OPENID_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: verifyParams.toString(),
    });
    const verifyText = await verifyRes.text();
    if (!verifyRes.ok || !/^is_valid:true$/m.test(verifyText)) {
      return textResponse("Falha na validação OpenID da Steam.", 401);
    }

    // Cada resposta da Steam vale uma vez (impede reenvio da mesma URL de retorno)
    const nonce = url.searchParams.get("openid.response_nonce") || "";
    const { error: nonceErr } = await admin.from("steam_openid_nonces").insert({ nonce });
    if (nonceErr) {
      return textResponse("Esta resposta da Steam já foi usada. Entre novamente.", 401);
    }
    await admin
      .from("steam_openid_nonces")
      .delete()
      .lt("used_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());

    // Modo vinculação: o state (uso único, 10 min) diz a qual conta logada a Steam será ligada
    if (linkState) {
      const { data: stateRow } = await admin
        .from("steam_link_states")
        .delete()
        .eq("state_hash", await sha256Hex(linkState))
        .select("user_id, expires_at")
        .maybeSingle();

      const targetUserId = stateRow?.user_id;
      if (!targetUserId || new Date(stateRow.expires_at).getTime() < Date.now()) {
        return textResponse("O pedido de vinculação expirou. Tente vincular a Steam de novo pelo app.", 401);
      }

      const { data: owner } = await admin
        .from("profiles")
        .select("user_id")
        .eq("steam_id64", steamId64)
        .maybeSingle();

      if (owner && owner.user_id !== targetUserId) {
        return textResponse("Esta conta Steam já está vinculada a outro perfil do GameLauncher.", 409);
      }

      const { error: updateErr } = await admin
        .from("profiles")
        .update({ steam_id64: steamId64, updated_at: new Date().toISOString() })
        .eq("user_id", targetUserId);
      if (updateErr) {
        console.error("[auth-steam] link update:", updateErr.message);
        return textResponse("Não foi possível vincular a conta Steam.", 500);
      }

      const doneUrl = new URL(appRedirect);
      doneUrl.searchParams.set("steam_linked", "1");
      return Response.redirect(doneUrl.toString(), 302);
    }

    // Login unificado: se steam_id64 já está vinculado a uma conta (ex: Google), entra nela.
    // steam_id64 só é gravado por esta função (service role), após prova de posse via Steam.
    let targetEmail = `steam_${steamId64}@steam.gamelauncher.local`;
    const { data: existingProfile } = await admin
      .from("profiles")
      .select("user_id")
      .eq("steam_id64", steamId64)
      .maybeSingle();

    if (existingProfile?.user_id) {
      const { data: userLookup } = await admin.auth.admin.getUserById(existingProfile.user_id);
      if (userLookup?.user?.email) {
        targetEmail = userLookup.user.email;
      }
    } else {
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email: targetEmail,
        email_confirm: true,
        // app_metadata: só o servidor define; o gatilho handle_new_user lê steam_id64 daqui
        app_metadata: { provider: "steam", steam_id64: steamId64 },
        user_metadata: { name: `Steam ${steamId64.slice(-4)}` },
      });
      if (createErr && !/already|registered|exists/i.test(createErr.message)) {
        console.error("[auth-steam] createUser:", createErr.message);
        return textResponse("Não foi possível criar a conta.", 500);
      }
      if (created?.user?.id) {
        // Garante o vínculo mesmo que o gatilho rode antes de app_metadata ser gravado
        await admin
          .from("profiles")
          .update({ steam_id64: steamId64, updated_at: new Date().toISOString() })
          .eq("user_id", created.user.id);
      }
    }

    const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email: targetEmail,
      options: { redirectTo: appRedirect },
    });

    if (linkError || !linkData?.properties?.action_link) {
      console.error("[auth-steam] generateLink:", linkError?.message);
      return textResponse("Erro ao gerar sessão. Tente novamente.", 500);
    }

    return Response.redirect(linkData.properties.action_link, 302);
  }

  return textResponse("Ação inválida", 400);
});
