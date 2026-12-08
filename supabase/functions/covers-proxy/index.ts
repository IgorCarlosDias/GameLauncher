// Supabase Edge Function: covers-proxy
// Busca capas verticais 600x900 em alta resolução via SteamGridDB usando a
// STEAMGRIDDB_API_KEY armazenada exclusivamente nos Secrets do Supabase,
// com cache persistente em public.game_covers_cache.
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

function normalizeNameKey(name: string): string {
  return String(name || "")
    .toLowerCase()
    .replace(/[™®©:–—\-_'".!?()\[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildCacheKey(name: string, steamId?: string): string {
  const cleanId = String(steamId || "").replace(/\D/g, "");
  if (cleanId) return `steam:${cleanId}`;
  return `name:${normalizeNameKey(name)}`;
}

function buildSteamCdnCover(steamId: string): string {
  return `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${steamId}/library_600x900_2x.jpg`;
}

async function querySteamGridDb(
  apiKey: string,
  name: string,
  steamId?: string
): Promise<{ coverUrl: string; steamgriddbGameId: number | null; source: string } | null> {
  const headers = { Authorization: `Bearer ${apiKey}` };
  const cleanId = String(steamId || "").replace(/\D/g, "");

  // 1. Tenta buscar diretamente pelo AppID da Steam (mais preciso)
  if (cleanId) {
    try {
      const res = await fetch(
        `https://www.steamgriddb.com/api/v2/grids/steam/${cleanId}?dimensions=600x900&types=static&limit=1`,
        { headers }
      );
      if (res.ok) {
        const json = await res.json();
        const first = Array.isArray(json?.data) ? json.data[0] : null;
        if (first?.url) {
          return {
            coverUrl: String(first.url),
            steamgriddbGameId: Number(first.game_id) || null,
            source: "steamgriddb",
          };
        }
      }
    } catch {
      // Segue para busca por nome / fallback Steam CDN
    }
  }

  // 2. Busca por nome no autocomplete do SteamGridDB
  const cleanName = String(name || "").trim();
  if (cleanName) {
    try {
      const searchRes = await fetch(
        `https://www.steamgriddb.com/api/v2/search/autocomplete/${encodeURIComponent(cleanName)}`,
        { headers }
      );
      if (searchRes.ok) {
        const searchJson = await searchRes.json();
        const gameMatch = Array.isArray(searchJson?.data) ? searchJson.data[0] : null;
        if (gameMatch?.id) {
          const gridRes = await fetch(
            `https://www.steamgriddb.com/api/v2/grids/game/${gameMatch.id}?dimensions=600x900&types=static&limit=1`,
            { headers }
          );
          if (gridRes.ok) {
            const gridJson = await gridRes.json();
            const first = Array.isArray(gridJson?.data) ? gridJson.data[0] : null;
            if (first?.url) {
              return {
                coverUrl: String(first.url),
                steamgriddbGameId: Number(gameMatch.id) || null,
                source: "steamgriddb",
              };
            }
          }
        }
      }
    } catch {
      // Segue para fallback Steam CDN
    }
  }

  if (cleanId) {
    return {
      coverUrl: buildSteamCdnCover(cleanId),
      steamgriddbGameId: null,
      source: "steam_cdn",
    };
  }

  return null;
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
  const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const sgdbKey = Deno.env.get("STEAMGRIDDB_API_KEY") || "";

  if (!supabaseUrl || !supabaseAnonKey) {
    return jsonResponse({ error: "Supabase env não configurado" }, 500);
  }

  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return jsonResponse({ error: "Token de usuário ausente" }, 401);
  }

  const userClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user) {
    return jsonResponse({ error: "Sessão inválida" }, 401);
  }

  const adminClient = supabaseServiceKey
    ? createClient(supabaseUrl, supabaseServiceKey, { auth: { autoRefreshToken: false, persistSession: false } })
    : userClient;

  const payload = await req.json().catch(() => ({}));
  const inputList: { id?: string | number; name?: string; steamId?: string }[] = Array.isArray(payload?.games)
    ? payload.games.slice(0, 30)
    : payload?.name || payload?.steamId
      ? [{ id: payload.id, name: payload.name, steamId: payload.steamId }]
      : [];

  const keys = inputList
    .map((g) => ({
      item: g,
      key: buildCacheKey(String(g.name || ""), String(g.steamId || "")),
    }))
    .filter((x) => x.key && x.key !== "name:");

  if (keys.length === 0) {
    return jsonResponse({ success: true, covers: {} });
  }

  // 1. Consulta cache persistente no Supabase
  const uniqueKeys = [...new Set(keys.map((k) => k.key))];
  const { data: cachedRows } = await adminClient
    .from("game_covers_cache")
    .select("cache_key, cover_url, source")
    .in("cache_key", uniqueKeys);

  const cachedMap = new Map<string, { coverUrl: string; source: string }>();
  for (const row of cachedRows || []) {
    if (row.cache_key && row.cover_url) {
      cachedMap.set(row.cache_key, { coverUrl: row.cover_url, source: row.source || "cache" });
    }
  }

  const results: Record<string, { coverUrl: string; source: string }> = {};
  const toUpsert: Record<string, unknown>[] = [];

  for (const { item, key } of keys) {
    const outKey = String(item.id ?? key);
    const hit = cachedMap.get(key);
    if (hit) {
      results[outKey] = hit;
      continue;
    }

    if (!sgdbKey) {
      const cleanId = String(item.steamId || "").replace(/\D/g, "");
      if (cleanId) {
        results[outKey] = { coverUrl: buildSteamCdnCover(cleanId), source: "steam_cdn" };
      }
      continue;
    }

    const resolved = await querySteamGridDb(sgdbKey, String(item.name || ""), String(item.steamId || ""));
    if (resolved) {
      results[outKey] = { coverUrl: resolved.coverUrl, source: resolved.source };
      toUpsert.push({
        cache_key: key,
        game_name: String(item.name || ""),
        steam_appid: String(item.steamId || "").replace(/\D/g, ""),
        steamgriddb_game_id: resolved.steamgriddbGameId,
        cover_url: resolved.coverUrl,
        source: resolved.source,
        updated_at: new Date().toISOString(),
      });
    }
  }

  if (toUpsert.length > 0 && supabaseServiceKey) {
    await adminClient.from("game_covers_cache").upsert(toUpsert, { onConflict: "cache_key" });
  }

  return jsonResponse({
    success: true,
    covers: results,
    sgdbConfigured: Boolean(sgdbKey),
  });
});
