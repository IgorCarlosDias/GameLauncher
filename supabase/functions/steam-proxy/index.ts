// Supabase Edge Function: steam-proxy
// Proxy autenticado para a Steam Web API usando a STEAM_API_KEY do servidor
// e o steam_id64 do usuário logado (isolado por auth.uid()).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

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
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const steamApiKey = Deno.env.get("STEAM_API_KEY") || "";

  if (!supabaseUrl || !supabaseAnonKey) {
    return jsonResponse({ error: "Supabase env não configurado" }, 500);
  }
  if (!steamApiKey) {
    return jsonResponse({ error: "STEAM_API_KEY não configurada nos Secrets do Supabase" }, 503);
  }

  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return jsonResponse({ error: "Token de usuário ausente" }, 401);
  }

  // Cliente com o JWT do usuário para respeitar RLS automaticamente
  const userClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user) {
    return jsonResponse({ error: "Sessão inválida ou expirada" }, 401);
  }

  const userId = userData.user.id;
  const { data: profile } = await userClient
    .from("profiles")
    .select("steam_id64, display_name, avatar_url")
    .eq("user_id", userId)
    .maybeSingle();

  const steamId64 = String(profile?.steam_id64 || "").trim();
  if (!steamId64) {
    return jsonResponse({ error: "Conta Steam ainda não vinculada a este perfil." }, 400);
  }

  const payload = await req.json().catch(() => ({}));
  const action = String(payload?.action || "profile").trim();

  try {
    // 1. Perfil Steam (nome + avatar) e atualização automática em public.profiles
    if (action === "profile") {
      const url = `https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v0002/?key=${encodeURIComponent(
        steamApiKey
      )}&steamids=${encodeURIComponent(steamId64)}`;
      const res = await fetch(url);
      const data = await res.json();
      const player = data?.response?.players?.[0];
      if (!player) {
        return jsonResponse({ error: "Perfil Steam não encontrado." }, 404);
      }

      const displayName = String(player.personaname || profile?.display_name || "");
      const avatarUrl = String(player.avatarfull || player.avatarmedium || profile?.avatar_url || "");

      await userClient
        .from("profiles")
        .update({
          display_name: displayName,
          avatar_url: avatarUrl,
          updated_at: new Date().toISOString(),
        })
        .eq("user_id", userId);

      return jsonResponse({
        success: true,
        profile: {
          steam_id64: steamId64,
          display_name: displayName,
          avatar_url: avatarUrl,
        },
      });
    }

    // 2. Jogos da biblioteca Steam e tempo jogado
    if (action === "owned_games") {
      const url = `https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/?key=${encodeURIComponent(
        steamApiKey
      )}&steamid=${encodeURIComponent(steamId64)}&include_appinfo=1&include_played_free_games=1&format=json`;
      const res = await fetch(url);
      const data = await res.json();
      return jsonResponse({
        success: true,
        games: data?.response?.games || [],
      });
    }

    // 3. Conquistas de um jogo específico
    if (action === "achievements") {
      const appId = String(payload?.appid || "").replace(/\D/g, "");
      if (!appId) {
        return jsonResponse({ error: "appid obrigatório" }, 400);
      }

      const url = `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/?key=${encodeURIComponent(
        steamApiKey
      )}&steamid=${encodeURIComponent(steamId64)}&appid=${encodeURIComponent(appId)}&l=brazilian`;
      const res = await fetch(url);
      const data = await res.json();

      if (!data?.playerstats?.success) {
        return jsonResponse({
          success: false,
          error: data?.playerstats?.error || "Conquistas indisponíveis (verifique se o perfil Steam está público).",
        });
      }

      return jsonResponse({
        success: true,
        gameName: data.playerstats.gameName || "",
        achievements: data.playerstats.achievements || [],
      });
    }

    return jsonResponse({ error: "Ação inválida" }, 400);
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : "Erro ao consultar Steam Web API" },
      500
    );
  }
});
