-- ============================================================================
-- GameLauncher — Migration 003: Campos de Sincronização Steam Centralizada
-- Armazena visibilidade/status do perfil, tempo recente (2 semanas), ícone
-- oficial e controle de cooldown de sincronização, com RLS estrito por user_id.
-- ============================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS steam_visibility_state INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS steam_persona_state INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS steam_library_private BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS steam_last_synced_at TIMESTAMPTZ;

ALTER TABLE public.games
  ADD COLUMN IF NOT EXISTS playtime_2weeks_seconds INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS icon_url TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS is_recent BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_games_user_steam_appid
  ON public.games (user_id, steam_appid)
  WHERE steam_appid IS NOT NULL AND steam_appid <> '';

CREATE INDEX IF NOT EXISTS idx_games_user_recent
  ON public.games (user_id, is_recent)
  WHERE is_recent = true;

-- Garante que RLS permaneça estritamente ativo em todas as tabelas Steam do usuário
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.games ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_achievements ENABLE ROW LEVEL SECURITY;
