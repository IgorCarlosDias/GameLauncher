-- 012: HTTPS na rede local com certificado próprio do PC (C8).
--
-- O PC gera um certificado autoassinado e publica o SHA-256 da chave pública (SPKI) e a porta HTTPS
-- pelo host-pairing (create e heartbeat, autenticados pelo segredo do PC). O app lê esses dados da
-- própria linha em public.hosts (RLS: só o dono) e só aceita, naquele IP:porta, o certificado cuja
-- chave pública bate com a fixada. Quem está no mesmo Wi-Fi não consegue se passar pelo PC.

alter table public.hosts
  add column if not exists tls_port integer,
  add column if not exists tls_spki_sha256 text;

alter table public.host_pairing_codes
  add column if not exists tls_port integer,
  add column if not exists tls_spki_sha256 text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'hosts_tls_check') then
    alter table public.hosts add constraint hosts_tls_check check (
      (tls_port is null and tls_spki_sha256 is null)
      or (tls_port between 1 and 65535 and tls_spki_sha256 ~ '^[0-9a-f]{64}$')
    );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'host_pairing_codes_tls_check') then
    alter table public.host_pairing_codes add constraint host_pairing_codes_tls_check check (
      (tls_port is null and tls_spki_sha256 is null)
      or (tls_port between 1 and 65535 and tls_spki_sha256 ~ '^[0-9a-f]{64}$')
    );
  end if;
end;
$$;

-- hosts usa permissão de leitura por coluna (segredos ficam de fora): libera só as duas novas.
-- A RLS (hosts_select_own) continua limitando às linhas do próprio usuário.
grant select (tls_port, tls_spki_sha256) on public.hosts to authenticated;

-- Claim: igual à 011, copiando também a porta HTTPS e a impressão digital do certificado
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
    'tls_port', v_row.tls_port,
    'tls_spki_sha256', v_row.tls_spki_sha256,
    'device_token', v_device_token
  );
end;
$$;

revoke all on function public.claim_host_pairing_code(text) from public, anon;
grant execute on function public.claim_host_pairing_code(text) to authenticated;
