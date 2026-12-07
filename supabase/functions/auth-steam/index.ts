// Supabase Edge Function: auth-steam
// Login com Steam via OpenID 2.0 + Account Linking (unificação Google <-> Steam no mesmo user_id)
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
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";

  if (!supabaseUrl || !serviceRoleKey) {
    return new Response(JSON.stringify({ error: "Supabase env not configured" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // 1. Inicia o fluxo OpenID redirecionando para a Steam (suporta link_token para vincular à conta Google atual)
  if (action === "start") {
    const requestedRedirect = url.searchParams.get("redirect_to") || DEFAULT_APP_REDIRECT;
    const appRedirect = isAllowedRedirect(requestedRedirect)
      ? requestedRedirect
      : DEFAULT_APP_REDIRECT;

    const linkToken = url.searchParams.get("link_token") || "";
    const callbackUrl = new URL(`${supabaseUrl}/functions/v1/auth-steam`);
    callbackUrl.searchParams.set("action", "callback");
    callbackUrl.searchParams.set("redirect_to", appRedirect);
    if (linkToken) {
      callbackUrl.searchParams.set("link_token", linkToken);
    }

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

  // 2. Callback da Steam: valida assinatura OpenID, faz Account Linking ou login unificado
  if (action === "callback") {
    const requestedRedirect = url.searchParams.get("redirect_to") || DEFAULT_APP_REDIRECT;
    const appRedirect = isAllowedRedirect(requestedRedirect)
      ? requestedRedirect
      : DEFAULT_APP_REDIRECT;
    const linkToken = url.searchParams.get("link_token") || "";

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

    // Modo Account Linking: vincula steam_id64 à conta Google já logada sem criar segundo usuário
    if (linkToken && anonKey) {
      const userClient = createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: `Bearer ${linkToken}` } },
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const { data: currentUserData } = await userClient.auth.getUser();
      const targetUserId = currentUserData?.user?.id;

      if (targetUserId) {
        const { data: owner } = await admin
          .from("profiles")
          .select("user_id")
          .eq("steam_id64", steamId64)
          .maybeSingle();

        if (owner && owner.user_id !== targetUserId) {
          return new Response(
            "Esta conta Steam já está vinculada a outro perfil do GameLauncher.",
            { status: 409 }
          );
        }

        await admin
          .from("profiles")
          .update({ steam_id64: steamId64, updated_at: new Date().toISOString() })
          .eq("user_id", targetUserId);

        const doneUrl = new URL(appRedirect);
        doneUrl.searchParams.set("steam_linked", "1");
        return Response.redirect(doneUrl.toString(), 302);
      }
    }

    // Login unificado: se steam_id64 já está vinculado a uma conta (ex: Google), entra nela!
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
      await admin.auth.admin.createUser({
        email: targetEmail,
        email_confirm: true,
        user_metadata: {
          provider: "steam",
          steam_id64: steamId64,
          name: `Steam ${steamId64.slice(-4)}`,
        },
      });
    }

    const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email: targetEmail,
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
