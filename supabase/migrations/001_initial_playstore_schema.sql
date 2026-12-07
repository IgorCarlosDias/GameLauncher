-- ============================================================================
-- GameLauncher - Fase 1: Schema Multi-usuário (Play Store Ready)
-- Inclui: profiles, hosts, host_pairing_codes (código de 6 dígitos),
--         games, play_sessions, game_achievements, game_saves, user_settings
--         + Row Level Security (RLS) + RPCs de pareamento e exclusão de conta
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. PROFILES (vinculado ao auth.users - Google OAuth / Steam OpenID)
-- ----------------------------------------------------------------------------
create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  avatar_url text not null default '',
  steam_id64 text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
  on public.profiles for select
  using (auth.uid() = user_id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  with check (auth.uid() = user_id);

-- Cria perfil automaticamente ao registrar novo usuário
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
    nullif(trim(coalesce(new.raw_user_meta_data->>'steam_id64', '')), '')
  )
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ----------------------------------------------------------------------------
-- 2. HOSTS (PCs vinculados à conta do usuário pelo hostname)
-- ----------------------------------------------------------------------------
create table if not exists public.hosts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  hostname text not null,
  lan_ip text not null default '',
  tailscale_ip text not null default '',
  port integer not null default 3060,
  mac_address text not null default '',
  broadcast_ip text not null default '',
  local_secret text not null,
  os_version text not null default 'Windows',
  app_version text not null default '',
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, hostname)
);

create index if not exists idx_hosts_user_id on public.hosts(user_id);
create index if not exists idx_hosts_last_seen on public.hosts(last_seen_at desc);

alter table public.hosts enable row level security;

drop policy if exists "hosts_own_all" on public.hosts;
create policy "hosts_own_all"
  on public.hosts for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 3. HOST PAIRING CODES (Código de 6 dígitos gerado pelo PC Host)
--    Tabela acessada apenas via Edge Function (service_role) e RPC claim
-- ----------------------------------------------------------------------------
create table if not exists public.host_pairing_codes (
  code char(6) primary key,
  poll_token text not null,
  hostname text not null,
  lan_ip text not null default '',
  tailscale_ip text not null default '',
  port integer not null default 3060,
  mac_address text not null default '',
  broadcast_ip text not null default '',
  local_secret text not null,
  os_version text not null default 'Windows',
  app_version text not null default '',
  status text not null default 'pending' check (status in ('pending', 'claimed', 'expired')),
  claimed_by_user_id uuid references auth.users(id) on delete cascade,
  claimed_host_id uuid references public.hosts(id) on delete set null,
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  created_at timestamptz not null default now()
);

create index if not exists idx_pairing_expires_at on public.host_pairing_codes(expires_at);

alter table public.host_pairing_codes enable row level security;
-- Sem policies diretas: acesso apenas via Edge Function (service_role) e RPC SECURITY DEFINER

-- RPC chamada pelo App Android autenticado para reivindicar o código de 6 dígitos
create or replace function public.claim_host_pairing_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_clean_code text := regexp_replace(coalesce(p_code, ''), '\D', '', 'g');
  v_row public.host_pairing_codes%rowtype;
  v_host_id uuid;
begin
  if v_uid is null then
    raise exception 'Usuário não autenticado';
  end if;

  if length(v_clean_code) <> 6 then
    raise exception 'Código inválido. Informe os 6 dígitos exibidos no PC.';
  end if;

  select *
    into v_row
    from public.host_pairing_codes
   where code = v_clean_code
   for update;

  if not found then
    raise exception 'Código não encontrado. Gere um novo código no PC.';
  end if;

  if v_row.status <> 'pending' then
    raise exception 'Este código já foi utilizado.';
  end if;

  if v_row.expires_at < now() then
    update public.host_pairing_codes set status = 'expired' where code = v_clean_code;
    raise exception 'Código expirado. Gere um novo código no PC.';
  end if;

  insert into public.hosts (
    user_id, hostname, lan_ip, tailscale_ip, port,
    mac_address, broadcast_ip, local_secret, os_version, app_version, last_seen_at, updated_at
  )
  values (
    v_uid, v_row.hostname, v_row.lan_ip, v_row.tailscale_ip, v_row.port,
    v_row.mac_address, v_row.broadcast_ip, v_row.local_secret, v_row.os_version, v_row.app_version, now(), now()
  )
  on conflict (user_id, hostname) do update set
    lan_ip = excluded.lan_ip,
    tailscale_ip = excluded.tailscale_ip,
    port = excluded.port,
    mac_address = excluded.mac_address,
    broadcast_ip = excluded.broadcast_ip,
    local_secret = excluded.local_secret,
    os_version = excluded.os_version,
    app_version = excluded.app_version,
    last_seen_at = now(),
    updated_at = now()
  returning id into v_host_id;

  update public.host_pairing_codes
     set status = 'claimed',
         claimed_by_user_id = v_uid,
         claimed_host_id = v_host_id
   where code = v_clean_code;

  return jsonb_build_object(
    'success', true,
    'host_id', v_host_id,
    'hostname', v_row.hostname,
    'lan_ip', v_row.lan_ip,
    'tailscale_ip', v_row.tailscale_ip,
    'port', v_row.port,
    'mac_address', v_row.mac_address
  );
end;
$$;

grant execute on function public.claim_host_pairing_code(text) to authenticated;

-- ----------------------------------------------------------------------------
-- 4. GAMES, PLAY SESSIONS, ACHIEVEMENTS, SAVES & SETTINGS
-- ----------------------------------------------------------------------------
create table if not exists public.games (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  host_id uuid references public.hosts(id) on delete cascade,
  name text not null,
  executable text not null default '',
  genre text not null default '',
  cover_url text not null default '',
  steam_appid text not null default '',
  playtime_seconds integer not null default 0,
  last_played_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_games_user_host on public.games(user_id, host_id);
alter table public.games enable row level security;

drop policy if exists "games_own_all" on public.games;
create policy "games_own_all"
  on public.games for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists public.play_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  host_id uuid references public.hosts(id) on delete set null,
  game_id uuid references public.games(id) on delete cascade,
  started_at timestamptz not null,
  ended_at timestamptz not null,
  duration_seconds integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists idx_play_sessions_user on public.play_sessions(user_id, started_at desc);
alter table public.play_sessions enable row level security;

drop policy if exists "play_sessions_own_all" on public.play_sessions;
create policy "play_sessions_own_all"
  on public.play_sessions for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists public.game_achievements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  game_id uuid not null references public.games(id) on delete cascade,
  api_name text not null,
  display_name text not null default '',
  unlocked boolean not null default false,
  unlock_time timestamptz,
  unique (user_id, game_id, api_name)
);

alter table public.game_achievements enable row level security;

drop policy if exists "game_achievements_own_all" on public.game_achievements;
create policy "game_achievements_own_all"
  on public.game_achievements for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists public.game_saves (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  host_id uuid references public.hosts(id) on delete set null,
  game_id uuid references public.games(id) on delete cascade,
  storage_path text not null,
  sha256 text not null default '',
  size_bytes bigint not null default 0,
  created_at timestamptz not null default now()
);

alter table public.game_saves enable row level security;

drop policy if exists "game_saves_own_all" on public.game_saves;
create policy "game_saves_own_all"
  on public.game_saves for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  touchpad_sensitivity numeric(3,1) not null default 2.1,
  volume_step integer not null default 3,
  auto_backup_saves boolean not null default true,
  max_save_backups_per_game integer not null default 5,
  upload_folder text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.user_settings enable row level security;

drop policy if exists "user_settings_own_all" on public.user_settings;
create policy "user_settings_own_all"
  on public.user_settings for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 5. EXCLUSÃO DE CONTA (Requisito obrigatório Google Play Store)
-- ----------------------------------------------------------------------------
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Usuário não autenticado';
  end if;
  delete from auth.users where id = v_uid;
end;
$$;

grant execute on function public.delete_my_account() to authenticated;
