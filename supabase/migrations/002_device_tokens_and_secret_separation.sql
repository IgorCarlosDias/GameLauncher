-- ============================================================================
-- GameLauncher — Migração 002: Separação host_secret vs device_token
-- ============================================================================
-- Objetivo:
--   1. Impedir que clientes autenticados leiam host_secret / local_secret da tabela public.hosts.
--   2. Entregar um device_token individual UMA ÚNICA VEZ no claim do código de 6 dígitos
--      e limpar o valor transitório da tabela host_pairing_codes imediatamente após o claim.

alter table public.hosts
  add column if not exists host_secret text;

update public.hosts
   set host_secret = coalesce(host_secret, local_secret)
 where host_secret is null;

alter table public.host_pairing_codes
  add column if not exists host_secret text,
  add column if not exists pairing_device_token text;

-- Revoga leitura direta das colunas de segredo para clientes PostgREST (anon / authenticated)
revoke select on public.hosts from anon, authenticated;
grant select (
  id,
  user_id,
  hostname,
  lan_ip,
  tailscale_ip,
  port,
  mac_address,
  broadcast_ip,
  os_version,
  app_version,
  last_seen_at,
  created_at,
  updated_at
) on public.hosts to authenticated;

-- Atualiza RPC de claim para retornar o device_token único e limpar o token transitório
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
    update public.host_pairing_codes
       set status = 'expired',
           pairing_device_token = null
     where code = v_clean_code;
    raise exception 'Código expirado. Gere um novo código no PC.';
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

grant execute on function public.claim_host_pairing_code(text) to authenticated;
