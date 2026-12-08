-- ============================================================================
-- GameLauncher — Migration 004: Cache Centralizado de Capas SteamGridDB
-- Armazena capas verticais 600x900 resolvidas pela Edge Function covers-proxy
-- sem expor STEAMGRIDDB_API_KEY no .exe nem no .apk.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.game_covers_cache (
  cache_key TEXT PRIMARY KEY,
  game_name TEXT NOT NULL DEFAULT '',
  steam_appid TEXT NOT NULL DEFAULT '',
  steamgriddb_game_id BIGINT,
  cover_url TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'steamgriddb',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.game_covers_cache ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can read cached covers" ON public.game_covers_cache;
CREATE POLICY "Authenticated users can read cached covers"
  ON public.game_covers_cache
  FOR SELECT
  TO authenticated
  USING (true);
