-- ============================================================================
-- GameLauncher — Migration 006: Rate limit no claim do código de pareamento
-- O código tem 6 dígitos (900 mil combinações) e vale 10 minutos. Sem limite,
-- qualquer usuário autenticado podia testar códigos em sequência.
--
-- 1) Tabela host_pairing_attempts (sem acesso direto: RLS ligado e sem policies)
-- 2) claim_host_pairing_code passa a:
--    - bloquear após 10 falhas por usuário em 15 min (e 30 em 24 h)
--    - bloquear globalmente após 300 falhas em 10 min (defesa contra várias contas)
--    - devolver {success:false, code, message} em vez de RAISE nas falhas de código,
--      pois RAISE desfaria o registro da tentativa junto com a transação.
-- ============================================================================

create table if not exists public.host_pairing_attempts (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  success boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists host_pairing_attempts_user_time_idx
  on public.host_pairing_attempts (user_id, created_at desc);
create index if not exists host_pairing_attempts_fail_time_idx
  on public.host_pairing_attempts (created_at desc) where success = false;

alter table public.host_pairing_attempts enable row level security;
revoke all on public.host_pairing_attempts from anon, authenticated;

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
  v_host_secret text;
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

  v_host_secret := coalesce(nullif(v_row.host_secret, ''), v_row.local_secret);
  v_device_token := coalesce(nullif(v_row.pairing_device_token, ''), '');

  insert into public.hosts (
    user_id, hostname, lan_ip, tailscale_ip, port,
    mac_address, broadcast_ip, local_secret, host_secret, os_version, app_version, last_seen_at, updated_at
  )
  values (
    v_uid, v_row.hostname, v_row.lan_ip, v_row.tailscale_ip, v_row.port,
    v_row.mac_address, v_row.broadcast_ip, v_host_secret, v_host_secret, v_row.os_version, v_row.app_version, now(), now()
  )
  on conflict (user_id, hostname) do update set
    lan_ip = excluded.lan_ip,
    tailscale_ip = excluded.tailscale_ip,
    port = excluded.port,
    mac_address = excluded.mac_address,
    broadcast_ip = excluded.broadcast_ip,
    local_secret = excluded.local_secret,
    host_secret = excluded.host_secret,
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
         pairing_device_token = null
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
