-- ============================================================================
-- 013: Abuso do pareamento e limites de armazenamento
-- ----------------------------------------------------------------------------
-- 1) host-pairing "create" não exige login (é o PC sem conta pedindo um código). Sem limite, qualquer um
--    enchia o espaço de 900 mil códigos e o banco com textos sem tamanho. Agora: limite por IP de origem
--    (hash), teto global de códigos pendentes e tamanho máximo de cada campo.
-- 2) Claim de código com o mesmo hostname de um PC já ativo na conta sobrescrevia a linha (IPs, segredo e
--    certificado fixado). Um código forjado com o nome do PC da vítima ("digite 123-456 para suporte")
--    trocava o PC legítimo pelo do atacante na conta. Agora só sobrescreve se for o mesmo PC (mesmo
--    segredo ou mesmo certificado) ou se o PC antigo está sem contato há mais de 24 h.
-- 3) O limite global de força bruta isentava qualquer conta com PC. Como "create" é aberto, bastava a
--    conta descartável parear um código próprio para ficar isenta. A isenção agora exige PC com mais de
--    7 dias na conta.
-- 4) merge_local_game_playtime: datas no futuro limitadas a agora (defesa em profundidade, além da Edge
--    Function) e no máximo 5000 jogos locais por conta.
-- 5) Tabelas graváveis pelo app (REST com o JWT do usuário) ganham limites de tamanho e de linhas por conta.
--    Restrições "not valid": valem para linhas novas/alteradas sem barrar dados antigos.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Códigos de pareamento: origem (hash do IP) e tamanhos
-- ----------------------------------------------------------------------------
alter table public.host_pairing_codes
  add column if not exists creator_ip_hash text;

create index if not exists idx_pairing_creator_ip_time
  on public.host_pairing_codes (creator_ip_hash, created_at desc);
create index if not exists idx_pairing_pending_expires
  on public.host_pairing_codes (expires_at) where status = 'pending';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'host_pairing_codes_field_lengths') then
    alter table public.host_pairing_codes add constraint host_pairing_codes_field_lengths check (
      char_length(hostname) between 1 and 64
      and char_length(lan_ip) <= 45
      and char_length(tailscale_ip) <= 45
      and char_length(mac_address) <= 17
      and char_length(broadcast_ip) <= 45
      and char_length(os_version) <= 64
      and char_length(app_version) <= 32
      and char_length(coalesce(pairing_device_token, '')) <= 128
      and char_length(coalesce(creator_ip_hash, '')) <= 64
      and port between 1 and 65535
    ) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'hosts_field_lengths') then
    alter table public.hosts add constraint hosts_field_lengths check (
      char_length(hostname) between 1 and 64
      and char_length(lan_ip) <= 45
      and char_length(tailscale_ip) <= 45
      and char_length(mac_address) <= 17
      and char_length(broadcast_ip) <= 45
      and char_length(os_version) <= 64
      and char_length(app_version) <= 32
      and port between 1 and 65535
    ) not valid;
  end if;
end;
$$;

-- Chamada pela Edge Function host-pairing (service role) antes de criar um código.
-- Devolve null quando pode criar, ou o motivo da recusa.
create or replace function public.host_pairing_create_guard(p_ip_hash text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_recent int;
  v_pending int;
begin
  if coalesce(p_ip_hash, '') <> '' then
    select count(*) into v_recent
      from public.host_pairing_codes
     where creator_ip_hash = p_ip_hash
       and created_at > now() - interval '10 minutes';
    if v_recent >= 5 then
      return 'rate_limited';
    end if;
  end if;

  select count(*) into v_pending
    from public.host_pairing_codes
   where status = 'pending'
     and expires_at > now();
  if v_pending >= 20000 then
    return 'busy';
  end if;

  return null;
end;
$$;

revoke all on function public.host_pairing_create_guard(text) from public, anon, authenticated;
grant execute on function public.host_pairing_create_guard(text) to service_role;

-- ----------------------------------------------------------------------------
-- 2 e 3. Claim: isenção do limite global só para contas estabelecidas e sem sobrescrever outro PC
-- ----------------------------------------------------------------------------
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
  v_host_secret_hash text;
  v_device_token text;
  v_user_fail_15m int;
  v_user_fail_24h int;
  v_global_fail_10m int;
  v_has_host boolean;
  v_existing public.hosts%rowtype;
begin
  if v_uid is null then
    raise exception 'Usuário não autenticado';
  end if;

  delete from public.host_pairing_attempts where created_at < now() - interval '2 days';

  select count(*) filter (where created_at > now() - interval '15 minutes'),
         count(*)
    into v_user_fail_15m, v_user_fail_24h
    from public.host_pairing_attempts
   where user_id = v_uid
     and success = false
     and created_at > now() - interval '24 hours';

  select count(*)
    into v_global_fail_10m
    from public.host_pairing_attempts
   where success = false
     and created_at > now() - interval '10 minutes';

  -- Isenção do limite global só para contas com PC há mais de 7 dias: uma conta descartável que pareia
  -- um código criado por ela mesma (create é aberto) não fica isenta.
  select exists(
    select 1 from public.hosts
     where user_id = v_uid
       and created_at < now() - interval '7 days'
  ) into v_has_host;

  if v_user_fail_15m >= 10 or v_user_fail_24h >= 30 or (v_global_fail_10m >= 300 and not v_has_host) then
    return jsonb_build_object(
      'success', false,
      'code', 'PAIRING_RATE_LIMITED',
      'message', 'Muitas tentativas de código inválidas. Aguarde alguns minutos e gere um novo código no PC.'
    );
  end if;

  if length(v_clean_code) <> 6 then
    insert into public.host_pairing_attempts (user_id, success) values (v_uid, false);
    return jsonb_build_object('success', false, 'code', 'PAIRING_INVALID',
      'message', 'Código inválido. Informe os 6 dígitos exibidos no PC.');
  end if;

  select *
    into v_row
    from public.host_pairing_codes
   where code = v_clean_code
   for update;

  if not found or v_row.status <> 'pending' then
    insert into public.host_pairing_attempts (user_id, success) values (v_uid, false);
    return jsonb_build_object('success', false, 'code', 'PAIRING_NOT_FOUND',
      'message', 'Código não encontrado ou já utilizado. Gere um novo código no PC.');
  end if;

  if v_row.expires_at < now() then
    update public.host_pairing_codes
       set status = 'expired',
           pairing_device_token = null
     where code = v_clean_code;
    insert into public.host_pairing_attempts (user_id, success) values (v_uid, false);
    return jsonb_build_object('success', false, 'code', 'PAIRING_EXPIRED',
      'message', 'Código expirado. Gere um novo código no PC.');
  end if;

  v_host_secret_hash := coalesce(
    nullif(v_row.host_secret_hash, ''),
    encode(sha256(convert_to(nullif(coalesce(nullif(v_row.host_secret, ''), v_row.local_secret), ''), 'UTF8')), 'hex')
  );
  if v_host_secret_hash is null then
    insert into public.host_pairing_attempts (user_id, success) values (v_uid, false);
    return jsonb_build_object('success', false, 'code', 'PAIRING_INVALID',
      'message', 'Código inválido. Gere um novo código no PC.');
  end if;
  v_device_token := coalesce(nullif(v_row.pairing_device_token, ''), '');

  -- Mesmo hostname já na conta: só substitui se for o mesmo PC (mesmo segredo ou mesmo certificado)
  -- ou se o PC antigo está sem contato há mais de 24 h. O código continua válido para o PC certo.
  select * into v_existing
    from public.hosts
   where user_id = v_uid
     and hostname = v_row.hostname;
  if found
     and v_existing.host_secret_hash is distinct from v_host_secret_hash
     and (nullif(v_existing.tls_spki_sha256, '') is null
          or nullif(v_existing.tls_spki_sha256, '') is distinct from nullif(v_row.tls_spki_sha256, ''))
     and v_existing.last_seen_at > now() - interval '24 hours' then
    return jsonb_build_object('success', false, 'code', 'PAIRING_HOST_CONFLICT',
      'message', 'Já existe um PC ativo com esse nome na sua conta. Se ele foi reinstalado, remova-o no app e tente de novo.');
  end if;

  insert into public.hosts (
    user_id, hostname, lan_ip, tailscale_ip, port,
    mac_address, broadcast_ip, local_secret, host_secret, host_secret_hash, os_version, app_version,
    tls_port, tls_spki_sha256, last_seen_at, updated_at
  )
  values (
    v_uid, v_row.hostname, v_row.lan_ip, v_row.tailscale_ip, v_row.port,
    v_row.mac_address, v_row.broadcast_ip, null, null, v_host_secret_hash, v_row.os_version, v_row.app_version,
    v_row.tls_port, v_row.tls_spki_sha256, now(), now()
  )
  on conflict (user_id, hostname) do update set
    lan_ip = excluded.lan_ip,
    tailscale_ip = excluded.tailscale_ip,
    port = excluded.port,
    mac_address = excluded.mac_address,
    broadcast_ip = excluded.broadcast_ip,
    local_secret = null,
    host_secret = null,
    host_secret_hash = excluded.host_secret_hash,
    os_version = excluded.os_version,
    app_version = excluded.app_version,
    tls_port = excluded.tls_port,
    tls_spki_sha256 = excluded.tls_spki_sha256,
    last_seen_at = now(),
    updated_at = now()
  returning id into v_host_id;

  update public.host_pairing_codes
     set status = 'claimed',
         claimed_by_user_id = v_uid,
         claimed_host_id = v_host_id,
         pairing_device_token = null,
         host_secret = null,
         local_secret = null
   where code = v_clean_code;

  insert into public.host_pairing_attempts (user_id, success) values (v_uid, true);

  return jsonb_build_object(
    'success', true,
    'host_id', v_host_id,
    'hostname', v_row.hostname,
    'lan_ip', v_row.lan_ip,
    'tailscale_ip', v_row.tailscale_ip,
    'port', v_row.port,
    'mac_address', v_row.mac_address,
    'broadcast_ip', v_row.broadcast_ip,
    'tls_port', v_row.tls_port,
    'tls_spki_sha256', v_row.tls_spki_sha256,
    'device_token', v_device_token
  );
end;
$$;

revoke all on function public.claim_host_pairing_code(text) from public, anon;
grant execute on function public.claim_host_pairing_code(text) to authenticated;

-- ----------------------------------------------------------------------------
-- 4. Merge do tempo de jogo local: datas limitadas a agora e teto de jogos por conta
-- ----------------------------------------------------------------------------
create or replace function public.merge_local_game_playtime(
  p_user_id uuid,
  p_host_id uuid,
  p_rows jsonb
)
returns setof public.local_game_playtime
language plpgsql
security definer
set search_path = public
as $$
declare
  r jsonb;
  v_key text;
  v_name text;
  v_seconds bigint;
  v_last timestamptz;
  v_manual timestamptz;
  cur public.local_game_playtime%rowtype;
  v_new_seconds bigint;
  v_new_manual timestamptz;
  v_new_last timestamptz;
  v_count int;
begin
  if p_user_id is null then
    raise exception 'p_user_id obrigatório';
  end if;

  select count(*) into v_count from public.local_game_playtime where user_id = p_user_id;

  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb))
  loop
    v_key := left(btrim(coalesce(r->>'game_key', '')), 200);
    continue when v_key = '';
    v_name := left(btrim(regexp_replace(coalesce(r->>'name', ''), '[[:cntrl:]]', ' ', 'g')), 200);
    v_seconds := least(greatest(coalesce((r->>'playtime_seconds')::bigint, 0), 0), 360000000);
    -- Relógio adiantado no PC: uma edição manual "no futuro" travaria o valor para sempre
    -- (least() ignora null: o case mantém "sem data" como null)
    v_last := nullif(r->>'last_played_at', '')::timestamptz;
    v_last := case when v_last is null then null else least(v_last, now()) end;
    v_manual := nullif(r->>'manual_edit_at', '')::timestamptz;
    v_manual := case when v_manual is null then null else least(v_manual, now()) end;

    select * into cur
      from public.local_game_playtime t
     where t.user_id = p_user_id and t.game_key = v_key
     for update;

    if not found then
      continue when v_count >= 5000;
      insert into public.local_game_playtime
        (user_id, game_key, name, playtime_seconds, last_played_at, manual_edit_at, source_host_id)
      values
        (p_user_id, v_key, v_name, v_seconds, v_last, v_manual, p_host_id)
      on conflict (user_id, game_key) do nothing;
      v_count := v_count + 1;
      continue;
    end if;

    if v_manual is not null and (cur.manual_edit_at is null or v_manual > cur.manual_edit_at) then
      v_new_seconds := v_seconds;
      v_new_manual := v_manual;
    elsif cur.manual_edit_at is not null and (v_manual is null or v_manual < cur.manual_edit_at) then
      v_new_seconds := cur.playtime_seconds;
      v_new_manual := cur.manual_edit_at;
    else
      v_new_seconds := greatest(cur.playtime_seconds, v_seconds);
      v_new_manual := cur.manual_edit_at;
    end if;

    v_new_last := case
      when v_last is null then cur.last_played_at
      when cur.last_played_at is null then v_last
      else greatest(cur.last_played_at, v_last)
    end;

    if v_new_seconds is distinct from cur.playtime_seconds
       or v_new_manual is distinct from cur.manual_edit_at
       or v_new_last is distinct from cur.last_played_at
       or (v_name <> '' and v_name is distinct from cur.name) then
      update public.local_game_playtime
         set playtime_seconds = v_new_seconds,
             manual_edit_at = v_new_manual,
             last_played_at = v_new_last,
             name = case when v_name <> '' then v_name else cur.name end,
             source_host_id = p_host_id,
             revision = cur.revision + 1,
             updated_at = now()
       where user_id = p_user_id and game_key = v_key;
    end if;
  end loop;

  return query
    select * from public.local_game_playtime t
     where t.user_id = p_user_id
     order by t.game_key
     limit 5000;
end;
$$;

revoke all on function public.merge_local_game_playtime(uuid, uuid, jsonb) from public;
revoke all on function public.merge_local_game_playtime(uuid, uuid, jsonb) from anon, authenticated;
grant execute on function public.merge_local_game_playtime(uuid, uuid, jsonb) to service_role;

-- ----------------------------------------------------------------------------
-- 5. Limites nas tabelas graváveis pelo app
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'games_field_lengths') then
    alter table public.games add constraint games_field_lengths check (
      char_length(name) between 1 and 200
      and char_length(executable) <= 260
      and char_length(genre) <= 100
      and char_length(cover_url) <= 2048
      and steam_appid ~ '^[0-9]{0,10}$'
      and playtime_seconds >= 0
    ) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'play_sessions_sane') then
    alter table public.play_sessions add constraint play_sessions_sane check (
      ended_at >= started_at
      and duration_seconds between 0 and 2592000
    ) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'game_achievements_field_lengths') then
    alter table public.game_achievements add constraint game_achievements_field_lengths check (
      char_length(api_name) between 1 and 200
      and char_length(display_name) <= 200
    ) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'game_saves_field_lengths') then
    alter table public.game_saves add constraint game_saves_field_lengths check (
      char_length(storage_path) between 1 and 512
      and char_length(sha256) <= 64
      and size_bytes between 0 and 104857600
    ) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'user_settings_field_lengths') then
    alter table public.user_settings add constraint user_settings_field_lengths check (
      char_length(upload_folder) <= 260
    ) not valid;
  end if;
end;
$$;

-- Nome do perfil aparece no diálogo de aprovação de outro PC ("Conta X quer acesso"): quebras de linha e
-- caracteres de direção (RLO) montavam um texto enganoso. Normaliza em vez de recusar, para não quebrar
-- cadastros (o gatilho de novo usuário também grava display_name).
create or replace function public.sanitize_profile_display_name()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.display_name is not null then
    new.display_name := left(btrim(regexp_replace(
      regexp_replace(regexp_replace(new.display_name, '[‎‏‪-‮⁦-⁩]', '', 'g'),
                     '[[:cntrl:]]', ' ', 'g'),
      '\s+', ' ', 'g')), 80);
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_sanitize_display_name on public.profiles;
create trigger profiles_sanitize_display_name before insert or update of display_name on public.profiles
  for each row execute function public.sanitize_profile_display_name();

-- Teto de linhas por conta nas inserções feitas pelo app (o service role das Edge Functions tem seus próprios limites)
create or replace function public.enforce_user_row_cap()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit int := coalesce(nullif(tg_argv[0], '')::int, 10000);
  v_count int;
begin
  if coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;
  execute format('select count(*) from %I.%I where user_id = $1', tg_table_schema, tg_table_name)
    into v_count using new.user_id;
  if v_count >= v_limit then
    raise exception 'Limite de % registros por conta atingido em %', v_limit, tg_table_name
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_user_row_cap() from public, anon, authenticated;

drop trigger if exists games_row_cap on public.games;
create trigger games_row_cap before insert on public.games
  for each row execute function public.enforce_user_row_cap('20000');

drop trigger if exists play_sessions_row_cap on public.play_sessions;
create trigger play_sessions_row_cap before insert on public.play_sessions
  for each row execute function public.enforce_user_row_cap('200000');

drop trigger if exists game_achievements_row_cap on public.game_achievements;
create trigger game_achievements_row_cap before insert on public.game_achievements
  for each row execute function public.enforce_user_row_cap('100000');

drop trigger if exists game_saves_row_cap on public.game_saves;
create trigger game_saves_row_cap before insert on public.game_saves
  for each row execute function public.enforce_user_row_cap('2000');
