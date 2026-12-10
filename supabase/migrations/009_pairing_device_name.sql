-- ============================================================================
-- GameLauncher — Migration 009: Nome do aparelho no pareamento
--
-- O celular informa o nome amigável (ex.: "Galaxy S23 do Igor") e um ID de instalação
-- ao usar o código de 6 dígitos. O PC recebe ambos no "poll" da Edge Function host-pairing
-- e mostra o nome na lista de aparelhos vinculados; o ID de instalação evita duplicar a
-- linha quando o mesmo celular pareia de novo.
--
-- Compatível: apps antigos continuam chamando claim_host_pairing_code(p_code) (sem nome);
-- a nova sobrecarga de 3 argumentos reaproveita exatamente a mesma validação.
-- ============================================================================

alter table public.host_pairing_codes
  add column if not exists claimed_device_name text,
  add column if not exists claimed_device_install_id text;

create or replace function public.claim_host_pairing_code(
  p_code text,
  p_device_name text,
  p_device_install_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
  v_clean_code text := regexp_replace(coalesce(p_code, ''), '\D', '', 'g');
  v_name text;
  v_install text;
begin
  -- Mesma validação, rate limit e criação do host da versão original
  v_result := public.claim_host_pairing_code(p_code);

  if coalesce((v_result->>'success')::boolean, false) then
    -- Sem caracteres de controle, espaços normalizados, até 60 caracteres
    v_name := left(btrim(regexp_replace(
      regexp_replace(regexp_replace(coalesce(p_device_name, ''), '[<>]', '', 'g'), '[[:cntrl:]]', ' ', 'g'),
      '\s+', ' ', 'g')), 60);
    v_install := case
      when coalesce(p_device_install_id, '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then lower(p_device_install_id)
      else null
    end;

    -- Mesma transação do claim: o PC nunca vê o código "claimed" sem o nome
    update public.host_pairing_codes
       set claimed_device_name = nullif(v_name, ''),
           claimed_device_install_id = v_install
     where code = v_clean_code
       and status = 'claimed'
       and claimed_by_user_id = auth.uid();
  end if;

  return v_result;
end;
$$;

revoke all on function public.claim_host_pairing_code(text, text, text) from public, anon;
grant execute on function public.claim_host_pairing_code(text, text, text) to authenticated;
