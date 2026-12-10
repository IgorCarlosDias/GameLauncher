-- ============================================================================
-- 010: Identidade Steam à prova de sequestro
-- ----------------------------------------------------------------------------
-- 1) profiles.steam_id64 deixa de ser gravável pelo próprio usuário (REST/anon/authenticated).
--    Antes, qualquer conta podia gravar a SteamID de outra pessoa no próprio perfil; quando a
--    vítima entrava com Steam, o "login unificado" a colocava na conta do atacante.
--    Agora só a função auth-steam (service role) grava, depois de a Steam provar a posse.
-- 2) handle_new_user lê steam_id64 de raw_app_meta_data (definido só pelo servidor), não de
--    raw_user_meta_data (enviado pelo cliente no cadastro).
-- 3) steam_link_states: state de uso único para vincular Steam à conta logada (o JWT não vai
--    mais na URL que passa pela Steam).
-- 4) steam_openid_nonces: cada resposta da Steam só é aceita uma vez.
-- ============================================================================

-- 1. profiles: só colunas cosméticas/sincronização são graváveis pelo dono
--    (revoke por coluna não tem efeito enquanto existir grant na tabela inteira)
revoke insert, update on public.profiles from anon, authenticated;
grant update (
  display_name,
  avatar_url,
  steam_visibility_state,
  steam_persona_state,
  steam_library_private,
  steam_last_synced_at,
  updated_at
) on public.profiles to authenticated;

-- O perfil é criado pelo gatilho (security definer); o cliente não insere perfis
drop policy if exists "profiles_insert_own" on public.profiles;

-- 2. Gatilho de cadastro sem confiar em metadados do cliente para a SteamID
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (user_id, display_name, avatar_url, steam_id64)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', split_part(coalesce(new.email, ''), '@', 1)),
    coalesce(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture', ''),
    nullif(trim(coalesce(new.raw_app_meta_data->>'steam_id64', '')), '')
  )
  on conflict (user_id) do nothing;
  return new;
end;
$$;

-- 3. States de vinculação (só service role)
create table if not exists public.steam_link_states (
  state_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_steam_link_states_expires on public.steam_link_states(expires_at);
alter table public.steam_link_states enable row level security;
revoke all on public.steam_link_states from anon, authenticated;

-- 4. Nonces OpenID já usados (só service role; a função apaga os com mais de 24 h)
create table if not exists public.steam_openid_nonces (
  nonce text primary key,
  used_at timestamptz not null default now()
);
create index if not exists idx_steam_openid_nonces_used on public.steam_openid_nonces(used_at);
alter table public.steam_openid_nonces enable row level security;
revoke all on public.steam_openid_nonces from anon, authenticated;
