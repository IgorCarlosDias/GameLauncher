-- ============================================================================
-- GameLauncher — Migration 007: Segredo do PC Host só como hash (SHA-256)
--
-- Antes, host_secret/local_secret ficavam em texto puro em public.hosts e em
-- public.host_pairing_codes, e as Edge Functions montavam o filtro do PostgREST
-- colando o segredo no texto (.or(`host_secret.eq.${secret},...`)), o que permitia
-- injetar condições e autenticar como qualquer host conhecendo só o host_id.
--
-- 1) Nova coluna host_secret_hash (hex do SHA-256) nas duas tabelas
-- 2) Backfill a partir do texto puro existente e limpeza do texto puro
-- 3) claim_host_pairing_code passa a copiar apenas o hash
--
-- Aplicar junto com o deploy das Edge Functions host-pairing e host-sync, que
-- passam a comparar somente host_secret_hash via .eq().
-- Usa sha256() nativo do PostgreSQL (11+), sem depender de pgcrypto.
-- ============================================================================

alter table public.hosts add column if not exists host_secret_hash text;
alter table public.host_pairing_codes add column if not exists host_secret_hash text;

alter table public.hosts alter column local_secret drop not null;
alter table public.host_pairing_codes alter column local_secret drop not null;

update public.hosts
   set host_secret_hash = encode(sha256(convert_to(coalesce(nullif(host_secret, ''), local_secret), 'UTF8')), 'hex')
 where host_secret_hash is null
   and coalesce(nullif(host_secret, ''), local_secret, '') <> '';

update public.host_pairing_codes
   set host_secret_hash = encode(sha256(convert_to(coalesce(nullif(host_secret, ''), local_secret), 'UTF8')), 'hex')
 where host_secret_hash is null
   and coalesce(nullif(host_secret, ''), local_secret, '') <> '';

-- Remove o texto puro depois de gerar o hash
update public.hosts
   set host_secret = null, local_secret = null
 where host_secret_hash is not null;

update public.host_pairing_codes
   set host_secret = null, local_secret = null
 where host_secret_hash is not null;

-- A coluna de hash nunca é exposta a clientes (a 002 já restringe o SELECT por coluna)
revoke select (host_secret_hash) on public.hosts from anon, authenticated;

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

  if v_user_fail_15m >= 10 or v_user_fail_24h >= 30 or v_global_fail_10m >= 300 then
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
