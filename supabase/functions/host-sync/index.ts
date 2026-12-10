// Supabase Edge Function: host-sync
// Sincroniza jogos, tempo de jogo e saves estritamente sob o user_id dono do host_id
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// O banco só guarda o SHA-256 (hex) do segredo do host; comparação sempre via .eq(), nunca filtro montado por texto
async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ===== Tempo de jogo de jogos locais =====
const MAX_PLAYTIME_ROWS = 500;
const MAX_SYNC_GAMES = 5000;
const MAX_PLAYTIME_SECONDS = 360_000_000; // 100.000 h
// Relógio do PC adiantado: datas no futuro viram "agora" (não ficam travadas à frente
// de edições legítimas feitas depois em outro aparelho).

type PlaytimeRow = {
  game_key: string;
  name: string;
  playtime_seconds: number;
  last_played_at: string | null;
  manual_edit_at: string | null;
};

function sanitizeIso(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || ms < Date.UTC(2000, 0, 1)) return null;
  return new Date(Math.min(ms, Date.now())).toISOString();
}

function sanitizePlaytimeRow(raw: unknown): PlaytimeRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const key = typeof r.game_key === "string" ? r.game_key.trim() : "";
  if (!key || key.length > 200) return null;
  const seconds = Math.floor(Number(r.playtime_seconds));
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return {
    game_key: key,
    name: typeof r.name === "string" ? r.name.trim().slice(0, 200) : "",
    playtime_seconds: Math.min(seconds, MAX_PLAYTIME_SECONDS),
    last_played_at: sanitizeIso(r.last_played_at),
    manual_edit_at: sanitizeIso(r.manual_edit_at),
  };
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

  const payload = await req.json().catch(() => ({}));
  const hostId = String(payload?.host_id || "").trim();
  const hostSecret = String(payload?.host_secret || payload?.local_secret || "").trim();
  const action = String(payload?.action || "").trim();

  if (!hostId || !hostSecret) {
    return jsonResponse({ error: "host_id e host_secret são obrigatórios" }, 401);
  }
  if (!UUID_RE.test(hostId) || hostSecret.length < 16 || hostSecret.length > 256) {
    return jsonResponse({ error: "Host não autorizado ou segredo inválido" }, 401);
  }
  const hostSecretHash = await sha256Hex(hostSecret);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // Valida o host e resolve o user_id dono exclusivamente no servidor (evita cruzamento entre usuários)
  const { data: hostRow, error: hostErr } = await admin
    .from("hosts")
    .select("id, user_id, hostname")
    .eq("id", hostId)
    .eq("host_secret_hash", hostSecretHash)
    .maybeSingle();

  if (hostErr || !hostRow?.user_id) {
    return jsonResponse({ error: "Host não autorizado ou segredo inválido" }, 401);
  }

  const userId = hostRow.user_id;

  // 1. Sincronizar biblioteca de jogos e tempo jogado do usuário
  if (action === "sync_games") {
    const games = Array.isArray(payload?.games) ? payload.games : [];
    if (games.length > MAX_SYNC_GAMES) {
      return jsonResponse({ error: `Máximo de ${MAX_SYNC_GAMES} jogos por envio` }, 400);
    }
    const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
    const rows = games
      .filter((g: Record<string, unknown>) => g && typeof g.name === "string" && g.name.trim())
      .map((g: Record<string, unknown>) => ({
        user_id: userId,
        host_id: hostId,
        name: text(g.name, 200),
        executable: text(g.executable, 260),
        genre: text(g.genre, 100),
        steam_appid: /^\d{1,10}$/.test(text(g.steam_appid, 10)) ? text(g.steam_appid, 10) : "",
        playtime_seconds: Math.min(Math.max(0, Math.floor(Number(g.playtime_seconds) || 0)), MAX_PLAYTIME_SECONDS),
        last_played_at: g.last_played_at && !Number.isNaN(Date.parse(String(g.last_played_at)))
          ? new Date(String(g.last_played_at)).toISOString()
          : null,
        updated_at: new Date().toISOString(),
      }));

    if (rows.length > 0) {
      // Remove registros antigos deste host para substituir pelo snapshot atualizado
      await admin.from("games").delete().eq("user_id", userId).eq("host_id", hostId);
      const { error: insertErr } = await admin.from("games").insert(rows);
      if (insertErr) {
        console.error("[host-sync] sync_games insert:", insertErr.message);
        return jsonResponse({ error: "Falha ao sincronizar a biblioteca" }, 500);
      }
    }

    return jsonResponse({ success: true, synced: rows.length, user_id: userId });
  }

  // 1b. Tempo de jogo de jogos locais (não Steam): merge por conta + devolve o estado final
  //     para o host hidratar o SQLite. Tabela própria (local_game_playtime), sem tocar em
  //     public.games, que pertence à sincronização Steam.
  if (action === "sync_local_playtime") {
    const input = Array.isArray(payload?.rows) ? payload.rows : [];
    if (input.length > MAX_PLAYTIME_ROWS) {
      return jsonResponse({ error: `Máximo de ${MAX_PLAYTIME_ROWS} jogos por envio` }, 400);
    }
    const rows = input
      .map(sanitizePlaytimeRow)
      .filter((r: PlaytimeRow | null): r is PlaytimeRow => r !== null);

    const { data, error } = await admin.rpc("merge_local_game_playtime", {
      p_user_id: userId,
      p_host_id: hostId,
      p_rows: rows,
    });
    if (error) {
      return jsonResponse({ error: "Falha ao sincronizar tempo de jogo" }, 500);
    }

    const out = (Array.isArray(data) ? data : []).map((r: Record<string, unknown>) => ({
      game_key: r.game_key,
      name: r.name,
      playtime_seconds: Number(r.playtime_seconds) || 0,
      last_played_at: r.last_played_at ?? null,
      manual_edit_at: r.manual_edit_at ?? null,
      revision: Number(r.revision) || 0,
      updated_at: r.updated_at ?? null,
    }));
    return jsonResponse({ success: true, accepted: rows.length, rows: out });
  }

  // 2. Registrar metadados de backup de save isolado por user_id/host_id
  if (action === "register_save") {
    const storagePath = String(payload?.storage_path || "").trim();
    if (
      !storagePath ||
      storagePath.length > 512 ||
      !storagePath.startsWith(`${userId}/`) ||
      storagePath.split("/").some((seg) => seg === "" || seg === "." || seg === "..") ||
      /[\\\x00-\x1f]/.test(storagePath)
    ) {
      return jsonResponse({ error: "storage_path inválido para este usuário" }, 400);
    }

    const { error: saveErr } = await admin.from("game_saves").insert({
      user_id: userId,
      host_id: hostId,
      storage_path: storagePath,
      sha256: /^[0-9a-f]{64}$/i.test(String(payload?.sha256 || "")) ? String(payload.sha256).toLowerCase() : "",
      size_bytes: Math.min(Math.max(0, Math.floor(Number(payload?.size_bytes) || 0)), 10 * 1024 * 1024),
    });

    if (saveErr) {
      console.error("[host-sync] register_save insert:", saveErr.message);
      return jsonResponse({ error: "Falha ao registrar o backup" }, 500);
    }

    return jsonResponse({ success: true });
  }

  return jsonResponse({ error: "Ação inválida" }, 400);
});
