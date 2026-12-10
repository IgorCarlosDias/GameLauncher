-- ============================================================================
-- 011: Endurecimento de RLS e do pareamento
-- ----------------------------------------------------------------------------
-- 1) hosts: o dono só lê e remove os próprios PCs. Criação/alteração só pelo servidor
--    (claim_host_pairing_code, host-pairing e host-sync, com service role/security definer).
--    Antes, "for all" deixava o usuário reescrever host_secret_hash, IPs e MAC da linha.
-- 2) Tabelas legadas da v1.x (game_sessions, games_playtime, launcher_meta) não têm user_id
--    e estavam legíveis/graváveis por QUALQUER usuário logado. Nenhuma versão atual as usa:
--    ficam fechadas para anon/authenticated (dados preservados, acessíveis só pelo service role).
-- 3) Limite global de falhas do pareamento não bloqueia quem já tem PC vinculado.
-- 4) Políticas do bucket game-saves versionadas (iguais às de produção: pasta = auth.uid()).
-- ============================================================================

-- 1. hosts
drop policy if exists "hosts_own_all" on public.hosts;
drop policy if exists "hosts_select_own" on public.hosts;
drop policy if exists "hosts_delete_own" on public.hosts;
create policy "hosts_select_own" on public.hosts
  for select to authenticated using (auth.uid() = user_id);
create policy "hosts_delete_own" on public.hosts
  for delete to authenticated using (auth.uid() = user_id);
revoke insert, update on public.hosts from anon, authenticated;

-- 2. Tabelas legadas sem dono por linha
do $$
declare
  t text;
begin
  foreach t in array array['game_sessions', 'games_playtime', 'launcher_meta'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists %I on public.%I', 'Allow authenticated all ' || t, t);
      execute format('alter table public.%I enable row level security', t);
      execute format('revoke all on public.%I from anon, authenticated', t);
    end if;
  end loop;
end;
$$;

-- 3. Pareamento: limite global sem travar quem já tem PC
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
begin
  if v_uid is null then
    raise exception 'Usuário não autenticado';
  end if;

  -- Limpeza oportunista do histórico de tentativas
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

  -- O limite global (várias contas chutando códigos) não trava quem já tem PC vinculado:
  -- um ataque com contas descartáveis não impede os usuários existentes de parear.
  select exists(select 1 from public.hosts where user_id = v_uid) into v_has_host;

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
    -- Mesma mensagem para "não existe" e "já usado" para não revelar códigos válidos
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

  -- Códigos criados antes da 007 podem ainda ter o segredo em texto puro: converte para hash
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

  insert into public.hosts (
    user_id, hostname, lan_ip, tailscale_ip, port,
    mac_address, broadcast_ip, local_secret, host_secret, host_secret_hash, os_version, app_version, last_seen_at, updated_at
  )
  values (
    v_uid, v_row.hostname, v_row.lan_ip, v_row.tailscale_ip, v_row.port,
    v_row.mac_address, v_row.broadcast_ip, null, null, v_host_secret_hash, v_row.os_version, v_row.app_version, now(), now()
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
    last_seen_at = now(),
    updated_at = now()
  returning id into v_host_id;

  -- Limpa o device_token transitório imediatamente após entrega única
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
    'device_token', v_device_token
  );
end;
$$;

revoke all on function public.claim_host_pairing_code(text) from public, anon;
grant execute on function public.claim_host_pairing_code(text) to authenticated;

-- 4. Storage: backups de save só na pasta do próprio usuário (<user_id>/...)
drop policy if exists "Allow authenticated select own game saves" on storage.objects;
drop policy if exists "Allow authenticated insert own game saves" on storage.objects;
drop policy if exists "Allow authenticated update own game saves" on storage.objects;
drop policy if exists "Allow authenticated delete own game saves" on storage.objects;

create policy "Allow authenticated select own game saves" on storage.objects
  for select to authenticated
  using (bucket_id = 'game-saves' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Allow authenticated insert own game saves" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'game-saves' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Allow authenticated update own game saves" on storage.objects
  for update to authenticated
  using (bucket_id = 'game-saves' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'game-saves' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Allow authenticated delete own game saves" on storage.objects
  for delete to authenticated
  using (bucket_id = 'game-saves' and (storage.foldername(name))[1] = auth.uid()::text);
