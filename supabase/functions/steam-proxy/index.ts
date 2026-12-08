// Supabase Edge Function: steam-proxy
// Proxy autenticado centralizado para a Steam Web API usando a STEAM_API_KEY do servidor
// e o steam_id64 do usuário logado (isolado por auth.uid() / RLS).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const PRIVATE_PROFILE_GUIDE =
  "Conta Steam vinculada, mas sua lista de jogos está privada na Steam. Para importar sua biblioteca automaticamente, abra a Steam > Perfil > Editar Perfil > Configurações de Privacidade e defina 'Detalhes dos jogos' como Público, depois toque em Sincronizar novamente.";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function buildSteamCoverUrl(appid: number | string): string {
  return `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900_2x.jpg`;
}

function buildSteamIconUrl(appid: number | string, iconHash: string): string {
  const clean = String(iconHash || "").trim();
  if (!clean) return "";
  return `https://media.steampowered.com/steamcommunity/public/images/apps/${appid}/${clean}.jpg`;
}

const SYNC_COOLDOWN_SECONDS = 60;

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

  // Cliente com o JWT do usuário para respeitar RLS automaticamente (isolado por auth.uid())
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
    .select("steam_id64, display_name, avatar_url, steam_last_synced_at, steam_library_private")
    .eq("user_id", userId)
    .maybeSingle();

  const steamId64 = String(profile?.steam_id64 || "").trim();
  if (!steamId64) {
    return jsonResponse({ error: "Conta Steam ainda não vinculada a este perfil." }, 400);
  }

  const payload = await req.json().catch(() => ({}));
  const action = String(payload?.action || "profile").trim();

  async function fetchAndUpdateProfile() {
    const url = `https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v0002/?key=${encodeURIComponent(
      steamApiKey
    )}&steamids=${encodeURIComponent(steamId64)}`;
    const res = await fetch(url);
    const data = await res.json();
    const player = data?.response?.players?.[0];
    if (!player) return null;

    const displayName = String(player.personaname || profile?.display_name || "");
    const avatarUrl = String(player.avatarfull || player.avatarmedium || profile?.avatar_url || "");
    const visibilityState = Number(player.communityvisibilitystate) || 0;
    const personaState = Number(player.personastate) || 0;
    const isPublic = visibilityState === 3;

    await userClient
      .from("profiles")
      .update({
        display_name: displayName,
        avatar_url: avatarUrl,
        steam_visibility_state: visibilityState,
        steam_persona_state: personaState,
        updated_at: new Date().toISOString(),
      })
      .eq("user_id", userId);

    return {
      steam_id64: steamId64,
      display_name: displayName,
      avatar_url: avatarUrl,
      visibility_state: visibilityState,
      persona_state: personaState,
      is_public: isPublic,
    };
  }

  try {
    // 1. Perfil Steam (nome + avatar) e atualização automática em public.profiles
    if (action === "profile") {
      const updatedProfile = await fetchAndUpdateProfile();
      if (!updatedProfile) {
        return jsonResponse({ error: "Perfil Steam não encontrado." }, 404);
      }
      return jsonResponse({
        success: true,
        profile: updatedProfile,
      });
    }

    // 2. Sincronização completa da biblioteca (perfil + jogos + recentes + tempo + capas públicas)
    //    Chamada automaticamente logo após vincular a Steam ou sob demanda pelo usuário (com cooldown de 60s).
    if (action === "sync_library") {
      const force = Boolean(payload?.force);
      if (!force && profile?.steam_last_synced_at) {
        const elapsedSec = Math.floor((Date.now() - new Date(profile.steam_last_synced_at).getTime()) / 1000);
        if (elapsedSec >= 0 && elapsedSec < SYNC_COOLDOWN_SECONDS) {
          const remaining = SYNC_COOLDOWN_SECONDS - elapsedSec;
          return jsonResponse({
            success: true,
            cached: true,
            cooldownRemainingSeconds: remaining,
            isPrivateProfile: Boolean(profile.steam_library_private),
            message: `Biblioteca já sincronizada recentemente. Aguarde ${remaining}s para atualizar novamente.`,
          });
        }
      }

      const updatedProfile = await fetchAndUpdateProfile();
      const nowIso = new Date().toISOString();

      const ownedUrl = `https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/?key=${encodeURIComponent(
        steamApiKey
      )}&steamid=${encodeURIComponent(steamId64)}&include_appinfo=1&include_played_free_games=1&format=json`;
      const recentUrl = `https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/v0001/?key=${encodeURIComponent(
        steamApiKey
      )}&steamid=${encodeURIComponent(steamId64)}&count=20&format=json`;

      const [ownedRes, recentRes] = await Promise.all([fetch(ownedUrl), fetch(recentUrl).catch(() => null)]);
      const ownedData = await ownedRes.json().catch(() => ({}));
      const recentData = recentRes ? await recentRes.json().catch(() => ({})) : {};
      const rawResponse = ownedData?.response || {};
      const rawGames = Array.isArray(rawResponse.games) ? rawResponse.games : null;
      const rawRecent = Array.isArray(recentData?.response?.games) ? recentData.response.games : [];

      const recentByAppId = new Map<string, number>();
      for (const rg of rawRecent) {
        const rid = String(rg?.appid || "").trim();
        if (rid) recentByAppId.set(rid, Math.max(0, Math.round((Number(rg.playtime_2weeks) || 0) * 60)));
      }

      // Perfil privado ou detalhes de jogos ocultos: trata de forma graciosa sem quebrar o vínculo
      const isPrivateProfile =
        !rawGames ||
        (rawGames.length === 0 && rawResponse.game_count === undefined && updatedProfile?.is_public === false) ||
        (rawGames.length === 0 && rawResponse.game_count === undefined);

      if (isPrivateProfile) {
        await userClient
          .from("profiles")
          .update({ steam_library_private: true, steam_last_synced_at: nowIso, updated_at: nowIso })
          .eq("user_id", userId);

        return jsonResponse({
          success: true,
          profile: updatedProfile,
          isPrivateProfile: true,
          importedCount: 0,
          recentCount: 0,
          achievementsSynced: 0,
          message: PRIVATE_PROFILE_GUIDE,
        });
      }

      await userClient
        .from("profiles")
        .update({ steam_library_private: false, steam_last_synced_at: nowIso, updated_at: nowIso })
        .eq("user_id", userId);

      // Carrega jogos já existentes deste usuário (por steam_appid) para fazer upsert limpo sem duplicar
      const { data: existingRows } = await userClient
        .from("games")
        .select("id, steam_appid, playtime_seconds")
        .eq("user_id", userId)
        .neq("steam_appid", "");

      const existingByAppId = new Map<string, { id: string; playtime_seconds: number }>();
      for (const row of existingRows || []) {
        if (row.steam_appid) {
          existingByAppId.set(String(row.steam_appid), {
            id: row.id,
            playtime_seconds: Number(row.playtime_seconds) || 0,
          });
        }
      }

      const toInsert: Record<string, unknown>[] = [];
      const toUpdate: { id: string; patch: Record<string, unknown> }[] = [];

      for (const g of rawGames) {
        const appIdStr = String(g?.appid || "").trim();
        const name = String(g?.name || "").trim();
        if (!appIdStr || !name) continue;

        const playtimeSeconds = Math.max(0, Math.round((Number(g.playtime_forever) || 0) * 60));
        const playtime2WeeksSeconds =
          recentByAppId.get(appIdStr) ?? Math.max(0, Math.round((Number(g.playtime_2weeks) || 0) * 60));
        const isRecent = recentByAppId.has(appIdStr) || playtime2WeeksSeconds > 0;
        const lastPlayedAt =
          Number(g.rtime_last_played) > 0
            ? new Date(Number(g.rtime_last_played) * 1000).toISOString()
            : null;
        const coverUrl = buildSteamCoverUrl(appIdStr);
        const iconUrl = buildSteamIconUrl(appIdStr, String(g.img_icon_url || ""));

        const existing = existingByAppId.get(appIdStr);
        if (existing) {
          toUpdate.push({
            id: existing.id,
            patch: {
              name,
              cover_url: coverUrl,
              icon_url: iconUrl,
              playtime_seconds: Math.max(existing.playtime_seconds, playtimeSeconds),
              playtime_2weeks_seconds: playtime2WeeksSeconds,
              is_recent: isRecent,
              ...(lastPlayedAt ? { last_played_at: lastPlayedAt } : {}),
              updated_at: nowIso,
            },
          });
        } else {
          toInsert.push({
            user_id: userId,
            name,
            steam_appid: appIdStr,
            cover_url: coverUrl,
            icon_url: iconUrl,
            playtime_seconds: playtimeSeconds,
            playtime_2weeks_seconds: playtime2WeeksSeconds,
            is_recent: isRecent,
            last_played_at: lastPlayedAt,
            updated_at: nowIso,
          });
        }
      }

      let insertedGames: { id: string; steam_appid: string }[] = [];
      if (toInsert.length > 0) {
        // Insere em lotes de 200 para evitar limites de payload
        for (let i = 0; i < toInsert.length; i += 200) {
          const batch = toInsert.slice(i, i + 200);
          const { data: ins } = await userClient
            .from("games")
            .insert(batch)
            .select("id, steam_appid");
          if (Array.isArray(ins)) {
            insertedGames = insertedGames.concat(ins);
          }
        }
      }

      for (const item of toUpdate) {
        await userClient
          .from("games")
          .update(item.patch)
          .eq("id", item.id)
          .eq("user_id", userId);
      }

      // Mapa completo appId -> game_id para importar conquistas dos jogos mais jogados
      const gameIdByAppId = new Map<string, string>();
      for (const [k, v] of existingByAppId.entries()) gameIdByAppId.set(k, v.id);
      for (const ins of insertedGames) gameIdByAppId.set(String(ins.steam_appid), ins.id);

      let achievementsSynced = 0;
      const topPlayed = [...rawGames]
        .filter((g) => Number(g?.playtime_forever) > 0 && g?.appid)
        .sort((a, b) => (Number(b.playtime_forever) || 0) - (Number(a.playtime_forever) || 0))
        .slice(0, 5);

      for (const g of topPlayed) {
        const appIdStr = String(g.appid);
        const gameId = gameIdByAppId.get(appIdStr);
        if (!gameId) continue;

        try {
          const achUrl = `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/?key=${encodeURIComponent(
            steamApiKey
          )}&steamid=${encodeURIComponent(steamId64)}&appid=${encodeURIComponent(appIdStr)}&l=brazilian`;
          const achRes = await fetch(achUrl);
          const achData = await achRes.json().catch(() => ({}));
          const list = achData?.playerstats?.success ? achData.playerstats.achievements : null;
          if (!Array.isArray(list) || list.length === 0) continue;

          const achRows = list.map((a: Record<string, unknown>) => ({
            user_id: userId,
            game_id: gameId,
            api_name: String(a.apiname || ""),
            display_name: String(a.name || a.apiname || ""),
            unlocked: Number(a.achieved) === 1,
            unlock_time:
              Number(a.unlocktime) > 0
                ? new Date(Number(a.unlocktime) * 1000).toISOString()
                : null,
          })).filter((r: { api_name: string }) => r.api_name);

          if (achRows.length > 0) {
            await userClient
              .from("game_achievements")
              .upsert(achRows, { onConflict: "user_id,game_id,api_name" });
            achievementsSynced += achRows.length;
          }
        } catch {
          // Jogo sem conquistas ou stats privados — ignora silenciosamente
        }
      }

      return jsonResponse({
        success: true,
        profile: updatedProfile,
        isPrivateProfile: false,
        importedCount: toInsert.length + toUpdate.length,
        insertedCount: toInsert.length,
        updatedCount: toUpdate.length,
        achievementsSynced,
        message: `Biblioteca Steam sincronizada (${toInsert.length + toUpdate.length} jogos).`,
      });
    }

    // 3. Jogos da biblioteca Steam e tempo jogado (consulta direta)
    if (action === "owned_games") {
      const url = `https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/?key=${encodeURIComponent(
        steamApiKey
      )}&steamid=${encodeURIComponent(steamId64)}&include_appinfo=1&include_played_free_games=1&format=json`;
      const res = await fetch(url);
      const data = await res.json();
      const games = Array.isArray(data?.response?.games) ? data.response.games : [];
      const isPrivateProfile = !Array.isArray(data?.response?.games) && data?.response?.game_count === undefined;
      return jsonResponse({
        success: true,
        isPrivateProfile,
        games,
      });
    }

    // 4. Conquistas e estatísticas sob demanda de um jogo específico (com persistência em public.game_achievements)
    if (action === "achievements") {
      const appId = String(payload?.appid || "").replace(/\D/g, "");
      if (!appId) {
        return jsonResponse({ error: "appid obrigatório" }, 400);
      }

      const achUrl = `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v0001/?key=${encodeURIComponent(
        steamApiKey
      )}&steamid=${encodeURIComponent(steamId64)}&appid=${encodeURIComponent(appId)}&l=brazilian`;
      const statsUrl = `https://api.steampowered.com/ISteamUserStats/GetUserStatsForGame/v0002/?key=${encodeURIComponent(
        steamApiKey
      )}&steamid=${encodeURIComponent(steamId64)}&appid=${encodeURIComponent(appId)}`;

      const [achRes, statsRes] = await Promise.all([fetch(achUrl), fetch(statsUrl).catch(() => null)]);
      const data = await achRes.json().catch(() => ({}));
      const statsData = statsRes ? await statsRes.json().catch(() => ({})) : {};

      if (!data?.playerstats?.success) {
        return jsonResponse({
          success: false,
          error: data?.playerstats?.error || "Conquistas indisponíveis (verifique se 'Detalhes dos jogos' está público na Steam).",
        });
      }

      const list = Array.isArray(data.playerstats.achievements) ? data.playerstats.achievements : [];
      const unlockedCount = list.filter((a: Record<string, unknown>) => Number(a.achieved) === 1).length;

      // Persiste conquistas vinculadas ao user_id + game_id (se o jogo existir em public.games)
      const { data: cloudGame } = await userClient
        .from("games")
        .select("id")
        .eq("user_id", userId)
        .eq("steam_appid", appId)
        .maybeSingle();

      if (cloudGame?.id && list.length > 0) {
        const achRows = list
          .map((a: Record<string, unknown>) => ({
            user_id: userId,
            game_id: cloudGame.id,
            api_name: String(a.apiname || ""),
            display_name: String(a.name || a.apiname || ""),
            unlocked: Number(a.achieved) === 1,
            unlock_time:
              Number(a.unlocktime) > 0
                ? new Date(Number(a.unlocktime) * 1000).toISOString()
                : null,
          }))
          .filter((r: { api_name: string }) => r.api_name);

        if (achRows.length > 0) {
          await userClient
            .from("game_achievements")
            .upsert(achRows, { onConflict: "user_id,game_id,api_name" });
        }
      }

      return jsonResponse({
        success: true,
        appid: appId,
        gameName: data.playerstats.gameName || "",
        total: list.length,
        unlocked: unlockedCount,
        achievements: list,
        stats: Array.isArray(statsData?.playerstats?.stats) ? statsData.playerstats.stats : [],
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
