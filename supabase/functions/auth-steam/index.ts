// Supabase Edge Function: auth-steam
// Login com Steam via OpenID 2.0 integrado ao Supabase Auth
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const STEAM_OPENID_URL = "https://steamcommunity.com/openid/login";
const DEFAULT_APP_REDIRECT = "com.gamelauncher.remote://auth/callback";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function isAllowedRedirect(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    return (
      u.protocol === "com.gamelauncher.remote:" ||
      u.protocol === "com.gamelauncher.app:" ||
      u.hostname === "localhost" ||
      u.hostname === "127.0.0.1" ||
      /^192\.168\.\d{1,3}\.\d{1,3}$/.test(u.hostname) ||
      /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(u.hostname) ||
      /^100\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(u.hostname)
    );
  } catch {
    return false;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "start";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

  if (!supabaseUrl || !serviceRoleKey) {
    return new Response(JSON.stringify({ error: "Supabase env not configured" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // 1. Inicia o fluxo OpenID redirecionando para a Steam
  if (action === "start") {
    const requestedRedirect = url.searchParams.get("redirect_to") || DEFAULT_APP_REDIRECT;
    const appRedirect = isAllowedRedirect(requestedRedirect)
      ? requestedRedirect
      : DEFAULT_APP_REDIRECT;

    const callbackUrl = new URL(`${supabaseUrl}/functions/v1/auth-steam`);
    callbackUrl.searchParams.set("action", "callback");
    callbackUrl.searchParams.set("redirect_to", appRedirect);

    const steamParams = new URLSearchParams({
      "openid.ns": "http://specs.openid.net/auth/2.0",
      "openid.mode": "checkid_setup",
      "openid.return_to": callbackUrl.toString(),
      "openid.realm": `${supabaseUrl}/`,
      "openid.identity": "http://specs.openid.net/auth/2.0/identifier_select",
      "openid.claimed_id": "http://specs.openid.net/auth/2.0/identifier_select",
    });

    return Response.redirect(`${STEAM_OPENID_URL}?${steamParams.toString()}`, 302);
  }

  // 2. Callback da Steam: valida assinatura OpenID e gera sessão Supabase
  if (action === "callback") {
    const requestedRedirect = url.searchParams.get("redirect_to") || DEFAULT_APP_REDIRECT;
    const appRedirect = isAllowedRedirect(requestedRedirect)
      ? requestedRedirect
      : DEFAULT_APP_REDIRECT;

    const verifyParams = new URLSearchParams();
    for (const [k, v] of url.searchParams.entries()) {
      if (k.startsWith("openid.")) {
        verifyParams.set(k, v);
      }
    }
    verifyParams.set("openid.mode", "check_authentication");

    const verifyRes = await fetch(STEAM_OPENID_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: verifyParams.toString(),
    });
    const verifyText = await verifyRes.text();

    if (!verifyText.includes("is_valid:true")) {
      return new Response("Falha na validação OpenID da Steam.", { status: 401 });
    }

    const claimedId = url.searchParams.get("openid.claimed_id") || "";
    const match = claimedId.match(/\/id\/(\d+)$|\/openid\/id\/(\d+)$/);
    const steamId64 = match?.[1] || match?.[2] || "";

    if (!steamId64) {
      return new Response("SteamID64 não encontrado na resposta OpenID.", { status: 400 });
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const steamEmail = `steam_${steamId64}@steam.gamelauncher.local`;

    // Garante que o usuário exista no Supabase Auth
    const { data: existingProfile } = await admin
      .from("profiles")
      .select("user_id")
      .eq("steam_id64", steamId64)
      .maybeSingle();

    if (!existingProfile) {
      await admin.auth.admin.createUser({
        email: steamEmail,
        email_confirm: true,
        user_metadata: {
          provider: "steam",
          steam_id64: steamId64,
          name: `Steam ${steamId64.slice(-4)}`,
        },
      });
    }

    // Gera magic link para criar sessão real no cliente (app Android / web)
    const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email: steamEmail,
      options: { redirectTo: appRedirect },
    });

    if (linkError || !linkData?.properties?.action_link) {
      return new Response(`Erro ao gerar sessão: ${linkError?.message || "desconhecido"}`, {
        status: 500,
      });
    }

    return Response.redirect(linkData.properties.action_link, 302);
  }

  return new Response("Ação inválida", { status: 400 });
});
