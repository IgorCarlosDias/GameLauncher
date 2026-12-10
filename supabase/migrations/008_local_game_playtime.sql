-- ============================================================================
-- GameLauncher — Migration 008: Tempo de jogo de jogos locais (não Steam) por conta
--
-- Tabela própria, separada de public.games (que é da sincronização Steam):
-- a Steam nunca lê/escreve aqui e o host nunca toca nas linhas Steam.
--
-- Chave: (user_id, game_key). game_key é derivado do nome original do atalho no PC
-- ("name:<nome normalizado>"), estável entre reinstalações e trocas de pasta.
--
-- Regra de merge (idêntica no host C# — GameLauncher.Core.Services.PlaytimeMerge):
--   1. A edição manual mais recente (manual_edit_at) define a base: um valor com edição
--      manual mais nova substitui o atual, mesmo que seja MENOR (usuário corrigiu o tempo).
--   2. Valor baseado numa edição manual mais antiga que a da nuvem é descartado.
--   3. Mesma base (mesma edição manual ou nenhuma): vence o MAIOR tempo — sessões só somam,
--      então um snapshot antigo nunca apaga tempo jogado.
--
-- Escrita somente via Edge Function host-sync (service_role) após validar host_id +
-- hash do host_secret; o usuário autenticado só lê as próprias linhas (RLS).
-- ============================================================================

create table if not exists public.local_game_playtime (
  user_id uuid not null references auth.users(id) on delete cascade,
  game_key text not null check (char_length(game_key) between 1 and 200),
  name text not null default '' check (char_length(name) <= 200),
  playtime_seconds bigint not null default 0
    check (playtime_seconds >= 0 and playtime_seconds <= 360000000),
  last_played_at timestamptz,
  manual_edit_at timestamptz,
  source_host_id uuid references public.hosts(id) on delete set null,
  revision bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, game_key)
);

alter table public.local_game_playtime enable row level security;

drop policy if exists "local_game_playtime_select_own" on public.local_game_playtime;
create policy "local_game_playtime_select_own"
  on public.local_game_playtime for select
  using (auth.uid() = user_id);
-- Sem políticas de insert/update/delete: apenas service_role (host-sync) escreve.

-- ----------------------------------------------------------------------------
-- merge_local_game_playtime: aplica a regra acima linha a linha, de forma atômica
-- (SELECT ... FOR UPDATE), e devolve o estado final de TODAS as linhas do usuário
-- para o host hidratar o SQLite local na mesma ida e volta.
-- p_rows: [{ game_key, name, playtime_seconds, last_played_at, manual_edit_at }]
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
begin
  if p_user_id is null then
    raise exception 'p_user_id obrigatório';
  end if;

  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb))
  loop
    v_key := left(btrim(coalesce(r->>'game_key', '')), 200);
    continue when v_key = '';
    v_name := left(btrim(coalesce(r->>'name', '')), 200);
    v_seconds := least(greatest(coalesce((r->>'playtime_seconds')::bigint, 0), 0), 360000000);
    v_last := nullif(r->>'last_played_at', '')::timestamptz;
    v_manual := nullif(r->>'manual_edit_at', '')::timestamptz;

    select * into cur
      from public.local_game_playtime t
     where t.user_id = p_user_id and t.game_key = v_key
     for update;

    if not found then
      insert into public.local_game_playtime
        (user_id, game_key, name, playtime_seconds, last_played_at, manual_edit_at, source_host_id)
      values
        (p_user_id, v_key, v_name, v_seconds, v_last, v_manual, p_host_id)
      on conflict (user_id, game_key) do nothing;
      continue;
    end if;

    if v_manual is not null and (cur.manual_edit_at is null or v_manual > cur.manual_edit_at) then
      v_new_seconds := v_seconds;                                   -- edição manual mais nova
      v_new_manual := v_manual;
    elsif cur.manual_edit_at is not null and (v_manual is null or v_manual < cur.manual_edit_at) then
      v_new_seconds := cur.playtime_seconds;                        -- base antiga: descarta
      v_new_manual := cur.manual_edit_at;
    else
      v_new_seconds := greatest(cur.playtime_seconds, v_seconds);   -- mesma base: maior tempo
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
