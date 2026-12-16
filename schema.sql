-- ============================================================================
-- BINGO FAMILIA RAMIREZ · 75 balotas · esquema de Supabase
-- ----------------------------------------------------------------------------
-- Cómo usarlo: Supabase → SQL Editor → New query → pega TODO → Run.
-- Se puede ejecutar varias veces: no borra datos ni duplica objetos.
--
-- Modelo de seguridad
--   · anon solo puede LEER rooms y players (Realtime lo necesita).
--   · Nadie escribe directo en las tablas: no hay políticas de INSERT/UPDATE/
--     DELETE. Toda escritura pasa por las funciones RPC de abajo.
--   · El marcado del cartón es libre. Al cantar bingo la sala pasa a 'checking',
--     el host muestra la verificación y resolve_claim decide: si las balotas
--     salieron, termina; si no, todos siguen jugando.
--   · Las funciones del host exigen el host_token. El token NO está en `rooms`
--     (ahí cualquiera podría leerlo): se guarda solo su hash en un esquema
--     privado que la API no expone.
-- ============================================================================

create extension if not exists pg_cron;

create schema if not exists bingo_private;
revoke all on schema bingo_private from public, anon, authenticated;


-- ============================================================================
-- 1. FUNCIONES DE APOYO (privadas)
-- ============================================================================

-- Hash SHA-256 de un token. sha256() es nativa de Postgres, no pide extensión.
create or replace function bingo_private.hash_token(p_token text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
$$;

-- ¿Es un cartón legal? 5 filas x 5 columnas, cada columna en su rango
-- (B 1-15, I 16-30, N 31-45, G 46-60, O 61-75), sin repetidos y con 0 = FREE
-- en el centro. Impide que alguien envíe un cartón inventado.
create or replace function bingo_private.is_valid_card(p_card jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text;
  v_num  int;
  v_seen int[] := '{}';
begin
  if p_card is null
     or jsonb_typeof(p_card) <> 'array'
     or jsonb_array_length(p_card) <> 5 then
    return false;
  end if;

  for r in 0..4 loop
    if jsonb_typeof(p_card -> r) <> 'array'
       or jsonb_array_length(p_card -> r) <> 5 then
      return false;
    end if;

    for c in 0..4 loop
      v_text := p_card -> r ->> c;
      if v_text is null or v_text !~ '^[0-9]{1,2}$' then
        return false;
      end if;
      v_num := v_text::int;

      if r = 2 and c = 2 then
        if v_num <> 0 then return false; end if;
      elsif v_num < c * 15 + 1 or v_num > c * 15 + 15 or v_num = any (v_seen) then
        return false;
      else
        v_seen := v_seen || v_num;
      end if;
    end loop;
  end loop;

  return true;
end;
$$;

-- Devuelve la figura completada ('row' | 'column' | 'diagonal' | 'x' | 'full')
-- o null si el cartón todavía no gana con las figuras activas.
create or replace function bingo_private.winning_pattern(
  p_card jsonb, p_called int[], p_patterns text[]
)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_hit  boolean[] := array_fill(false, array[25]);
  v_line boolean;
  v_down boolean; -- diagonal \
  v_up   boolean; -- diagonal /
begin
  for r in 0..4 loop
    for c in 0..4 loop
      v_hit[r * 5 + c + 1] :=
        (r = 2 and c = 2) or (p_card -> r ->> c)::int = any (p_called);
    end loop;
  end loop;

  if 'full' = any (p_patterns) and not (false = any (v_hit)) then
    return 'full';
  end if;

  if 'row' = any (p_patterns) then
    for r in 0..4 loop
      v_line := true;
      for c in 0..4 loop v_line := v_line and v_hit[r * 5 + c + 1]; end loop;
      if v_line then return 'row'; end if;
    end loop;
  end if;

  if 'column' = any (p_patterns) then
    for c in 0..4 loop
      v_line := true;
      for r in 0..4 loop v_line := v_line and v_hit[r * 5 + c + 1]; end loop;
      if v_line then return 'column'; end if;
    end loop;
  end if;

  v_down := v_hit[1] and v_hit[7] and v_hit[13] and v_hit[19] and v_hit[25];
  v_up   := v_hit[5] and v_hit[9] and v_hit[13] and v_hit[17] and v_hit[21];

  if 'x' = any (p_patterns) and v_down and v_up then
    return 'x';
  end if;

  if 'diagonal' = any (p_patterns) and (v_down or v_up) then
    return 'diagonal';
  end if;

  return null;
end;
$$;


-- ============================================================================
-- 2. TABLAS
-- ============================================================================

create table if not exists public.rooms (
  id             uuid        primary key default gen_random_uuid(),
  code           text        not null unique
                             check (code ~ '^[A-Z0-9]{4,6}$'),
  -- waiting → playing ⇄ checking (alguien cantó bingo) → finished
  -- Desde finished el host puede volver a playing y buscar otro ganador.
  status         text        not null default 'waiting',
  -- Figuras con las que se gana. La elige el host antes de empezar.
  win_patterns   text[]      not null default array['row', 'column', 'diagonal'],
  called_numbers int[]       not null default '{}'
                             check (cardinality(called_numbers) <= 75),
  current_number int         check (current_number between 1 and 75),
  winner_id      uuid,
  -- Último bingo cantado: { id, player_id, name, marks, called, result,
  -- pattern, missing }. result: 'pending' | 'valid' | 'invalid'.
  claim          jsonb,
  -- Quiénes ya ganaron en esta ronda, en orden: [{ player_id, name, pattern,
  -- called }]. Si el host sigue la partida, ellos ya no pueden cantar.
  winners        jsonb       not null default '[]',
  -- round sube en cada ronda nueva; version sube en cada cambio (los clientes
  -- la usan para descartar mensajes de Realtime que lleguen fuera de orden).
  round          int         not null default 1,
  version        int         not null default 1,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null default now() + interval '4 hours'
);

create table if not exists public.players (
  id        uuid        primary key default gen_random_uuid(),
  room_id   uuid        not null references public.rooms (id) on delete cascade,
  name      text        not null check (char_length(name) between 1 and 20),
  -- Matriz por filas: [[b,i,n,g,o], ...]. El centro (fila 2, col 2) es 0 = FREE.
  card      jsonb       not null check (bingo_private.is_valid_card(card)),
  joined_at timestamptz not null default now()
);

-- Para bases creadas con una versión anterior de este archivo.
alter table public.rooms add column if not exists claim jsonb;
alter table public.rooms add column if not exists winners jsonb not null default '[]';
alter table public.rooms drop constraint if exists rooms_status_check;
alter table public.rooms add constraint rooms_status_check
  check (status in ('waiting', 'playing', 'checking', 'finished'));
alter table public.rooms drop constraint if exists rooms_win_patterns_check;
alter table public.rooms add constraint rooms_win_patterns_check
  check (cardinality(win_patterns) >= 1
         and win_patterns <@ array['row', 'column', 'diagonal', 'x', 'full']);

-- rooms.winner_id apunta a players, que se crea después: por eso va aparte.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'rooms_winner_id_fkey') then
    alter table public.rooms
      add constraint rooms_winner_id_fkey
      foreign key (winner_id) references public.players (id) on delete set null;
  end if;
end;
$$;

-- Hashes de los tokens. Viven en el esquema privado: la API no los ve.
create table if not exists bingo_private.room_secrets (
  room_id         uuid primary key references public.rooms (id) on delete cascade,
  host_token_hash text not null
);

create table if not exists bingo_private.player_secrets (
  player_id  uuid primary key references public.players (id) on delete cascade,
  token_hash text not null
);

alter table bingo_private.room_secrets   enable row level security;
alter table bingo_private.player_secrets enable row level security;


-- ============================================================================
-- 3. ÍNDICES
-- ============================================================================

-- (rooms.code ya tiene índice por ser UNIQUE)
create index        if not exists rooms_expires_at_idx     on public.rooms   (expires_at);
create index        if not exists rooms_winner_id_idx      on public.rooms   (winner_id);
-- No puede haber dos cartones iguales en la misma sala.
create unique index if not exists players_room_card_uniq   on public.players (room_id, card);
-- Ni dos jugadores con el mismo nombre (así el ganador es inconfundible).
create unique index if not exists players_room_name_uniq   on public.players (room_id, lower(name));


-- ============================================================================
-- 4. VERSIÓN AUTOMÁTICA
-- ============================================================================

create or replace function bingo_private.bump_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.version := old.version + 1;
  return new;
end;
$$;

drop trigger if exists rooms_bump_version on public.rooms;
create trigger rooms_bump_version
  before update on public.rooms
  for each row execute function bingo_private.bump_version();


-- ============================================================================
-- 5. ROW LEVEL SECURITY
-- ============================================================================

alter table public.rooms   enable row level security;
alter table public.players enable row level security;

revoke all    on public.rooms, public.players from anon, authenticated;
grant  select on public.rooms, public.players to   anon, authenticated;

drop policy if exists "Cualquiera lee salas" on public.rooms;
create policy "Cualquiera lee salas"
  on public.rooms for select
  to anon, authenticated
  using (true);

drop policy if exists "Cualquiera lee jugadores" on public.players;
create policy "Cualquiera lee jugadores"
  on public.players for select
  to anon, authenticated
  using (true);

-- A propósito NO hay políticas de insert/update/delete: sin política, RLS las
-- niega. Se escribe únicamente con las funciones de las secciones 6 y 7.


-- ============================================================================
-- 6. RPC DEL HOST (todas exigen host_token)
-- ============================================================================

-- Bloquea la fila de la sala y verifica el token. La usan todas las RPC del
-- host; el bloqueo evita carreras (p. ej. sacar balota y cantar bingo a la vez).
create or replace function bingo_private.lock_room_as_host(
  p_room_id uuid, p_host_token text
)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.rooms;
begin
  select * into v_room from public.rooms where id = p_room_id for update;
  if not found then
    raise exception 'ROOM_NOT_FOUND';
  end if;

  if not exists (
    select 1 from bingo_private.room_secrets s
    where s.room_id = p_room_id
      and s.host_token_hash = bingo_private.hash_token(p_host_token)
  ) then
    raise exception 'FORBIDDEN';
  end if;

  if v_room.expires_at <= now() then
    raise exception 'ROOM_EXPIRED';
  end if;

  return v_room;
end;
$$;

-- Crea la sala con un código de 4 caracteres (sin I, O, 0 ni 1: se confunden).
create or replace function public.create_room(
  p_host_token text, p_win_patterns text[]
)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- 32 símbolos
  v_bytes bytea;
  v_code  text;
  v_room  public.rooms;
begin
  if char_length(coalesce(p_host_token, '')) < 32 then
    raise exception 'WEAK_TOKEN';
  end if;

  loop
    -- Los primeros bytes de un UUID v4 son aleatorios; 256 es múltiplo de 32,
    -- así que el módulo no favorece a ningún símbolo.
    v_bytes := uuid_send(gen_random_uuid());
    v_code  := '';
    for i in 0..3 loop
      v_code := v_code || substr(c_alphabet, get_byte(v_bytes, i) % 32 + 1, 1);
    end loop;

    insert into public.rooms (code, win_patterns)
    values (v_code, p_win_patterns)
    on conflict (code) do nothing
    returning * into v_room;

    exit when found;
  end loop;

  insert into bingo_private.room_secrets (room_id, host_token_hash)
  values (v_room.id, bingo_private.hash_token(p_host_token));

  return v_room;
end;
$$;

-- Cambia las figuras ganadoras. Solo antes de que empiece la partida.
create or replace function public.set_win_patterns(
  p_room_id uuid, p_host_token text, p_win_patterns text[]
)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.rooms := bingo_private.lock_room_as_host(p_room_id, p_host_token);
begin
  if v_room.status <> 'waiting' then
    raise exception 'GAME_STARTED';
  end if;

  update public.rooms set win_patterns = p_win_patterns
  where id = p_room_id returning * into v_room;
  return v_room;
end;
$$;

-- Saca a un jugador de la sala. Solo antes de que empiece la partida. Pierde su
-- cartón; si fue un error, puede volver a entrar con el código.
create or replace function public.remove_player(
  p_room_id uuid, p_host_token text, p_player_id uuid
)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.rooms := bingo_private.lock_room_as_host(p_room_id, p_host_token);
begin
  if v_room.status <> 'waiting' then
    raise exception 'GAME_STARTED';
  end if;

  -- Si ya se había salido, no borra nada y no es un error.
  delete from public.players where id = p_player_id and room_id = p_room_id;
  return v_room;
end;
$$;

-- waiting → playing
create or replace function public.start_game(p_room_id uuid, p_host_token text)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.rooms := bingo_private.lock_room_as_host(p_room_id, p_host_token);
begin
  if v_room.status = 'waiting' then
    update public.rooms set status = 'playing'
    where id = p_room_id returning * into v_room;
  end if;
  return v_room;
end;
$$;

-- Registra la balota que sorteó el host. El número lo elige el navegador del host
-- con crypto.getRandomValues; aquí se garantiza que no se repita.
create or replace function public.draw_number(
  p_room_id uuid, p_host_token text, p_number int
)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.rooms := bingo_private.lock_room_as_host(p_room_id, p_host_token);
begin
  if v_room.status <> 'playing' then
    raise exception 'NOT_PLAYING';
  end if;
  if p_number is null or p_number not between 1 and 75 then
    raise exception 'INVALID_NUMBER';
  end if;

  -- Reintento del mismo envío (se cayó la red antes de la respuesta): no es error.
  if p_number is not distinct from v_room.current_number then
    return v_room;
  end if;
  if p_number = any (v_room.called_numbers) then
    raise exception 'ALREADY_CALLED';
  end if;

  update public.rooms
     set called_numbers = called_numbers || p_number,
         current_number = p_number
   where id = p_room_id returning * into v_room;
  return v_room;
end;
$$;

-- Resultado de la verificación. Gana si una figura completa está marcada Y todas
-- sus balotas salieron. Si no, la sala vuelve a 'playing' y nadie pierde nada:
-- ni las marcas de los demás ni las de quien cantó.
create or replace function public.resolve_claim(p_room_id uuid, p_host_token text)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room    public.rooms := bingo_private.lock_room_as_host(p_room_id, p_host_token);
  v_player  public.players;
  v_marks   int[];
  v_missing int[];
  v_pattern text;
begin
  if v_room.status <> 'checking' then
    return v_room; -- ya se resolvió (reintento o segunda pantalla del host)
  end if;

  select * into v_player from public.players
   where id = (v_room.claim ->> 'player_id')::uuid;
  if not found then -- se salió de la sala mientras se verificaba
    update public.rooms set status = 'playing', claim = null
    where id = p_room_id returning * into v_room;
    return v_room;
  end if;

  select coalesce(array_agg(value::text::int order by value::text::int), '{}') into v_marks
    from jsonb_array_elements(v_room.claim -> 'marks');
  select coalesce(array_agg(n order by n), '{}') into v_missing
    from unnest(v_marks) as n where n <> all (v_room.called_numbers);

  v_pattern := bingo_private.winning_pattern(
    v_player.card,
    array(select n from unnest(v_marks) as n where n = any (v_room.called_numbers)),
    v_room.win_patterns);

  update public.rooms
     set status    = case when v_pattern is null then 'playing' else 'finished' end,
         winner_id = case when v_pattern is null then null else v_player.id end,
         winners   = case when v_pattern is null then winners
                     else winners || jsonb_build_array(jsonb_build_object(
                       'player_id', v_player.id,
                       'name', v_player.name,
                       'pattern', v_pattern,
                       'called', cardinality(v_room.called_numbers))) end,
         claim     = claim || jsonb_build_object(
           'result', case when v_pattern is null then 'invalid' else 'valid' end,
           'pattern', v_pattern,
           'missing', to_jsonb(v_missing))
   where id = p_room_id returning * into v_room;
  return v_room;
end;
$$;

-- finished → playing: la misma partida sigue, con las balotas que ya salieron y
-- los mismos cartones, para buscar otro ganador.
create or replace function public.continue_game(p_room_id uuid, p_host_token text)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.rooms := bingo_private.lock_room_as_host(p_room_id, p_host_token);
begin
  if v_room.status = 'finished' then
    update public.rooms set status = 'playing', winner_id = null, claim = null
    where id = p_room_id returning * into v_room;
  end if;
  return v_room;
end;
$$;

-- Nueva ronda: mismos jugadores, cartones nuevos, tablero en cero.
-- p_cards = { "<player_id>": [[...]], ... }. Quien no venga conserva el suyo.
create or replace function public.new_round(
  p_room_id uuid, p_host_token text, p_cards jsonb
)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.rooms := bingo_private.lock_room_as_host(p_room_id, p_host_token);
begin
  begin
    update public.players p
       set card = p_cards -> p.id::text
     where p.room_id = p_room_id
       and jsonb_exists(p_cards, p.id::text);
  exception
    when unique_violation then raise exception 'DUPLICATE_CARD';
    when check_violation  then raise exception 'INVALID_CARD';
  end;

  update public.rooms
     set status = 'waiting', called_numbers = '{}', current_number = null,
         winner_id = null, claim = null, winners = '[]', round = round + 1
   where id = p_room_id returning * into v_room;
  return v_room;
end;
$$;

-- Reiniciar sala: saca a todos los jugadores. El código y el QR no cambian.
create or replace function public.reset_room(p_room_id uuid, p_host_token text)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.rooms := bingo_private.lock_room_as_host(p_room_id, p_host_token);
begin
  delete from public.players where room_id = p_room_id;

  update public.rooms
     set status = 'waiting', called_numbers = '{}', current_number = null,
         winner_id = null, claim = null, winners = '[]', round = round + 1
   where id = p_room_id returning * into v_room;
  return v_room;
end;
$$;

-- Cerrar sala: la marca como vencida y el cron la borra en su próxima pasada.
-- Se usa expires_at = created_at para que los clientes reconozcan el cierre
-- aunque el reloj del celular esté desajustado.
create or replace function public.close_room(p_room_id uuid, p_host_token text)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.rooms := bingo_private.lock_room_as_host(p_room_id, p_host_token);
begin
  update public.rooms set status = 'finished', expires_at = created_at
  where id = p_room_id returning * into v_room;
  return v_room;
end;
$$;


-- ============================================================================
-- 7. RPC DE LOS JUGADORES
-- ============================================================================

-- Entrar a una sala con el código. El cartón lo genera el celular; aquí se
-- valida y se rechaza si ya existe en la sala (el cliente genera otro).
-- Si la respuesta se perdió en el camino y el celular insiste con el mismo token, se
-- le devuelve el mismo jugador.
--
-- Con balotas ya cantadas no se puede entrar: alguien podría armar un cartón a la
-- medida de los números que ya salieron. Tampoco cuando ya hay ganador, porque la
-- partida puede seguir. Esa persona entra en la ronda siguiente.
create or replace function public.join_room(
  p_code text, p_name text, p_card jsonb, p_player_token text
)
returns public.players
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room       public.rooms;
  v_player     public.players;
  v_name       text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_constraint text;
begin
  if char_length(coalesce(p_player_token, '')) < 32 then
    raise exception 'WEAK_TOKEN';
  end if;
  if char_length(v_name) not between 1 and 20 then
    raise exception 'INVALID_NAME';
  end if;

  select * into v_room from public.rooms
   where code = upper(btrim(p_code)) for update;
  if not found then
    raise exception 'ROOM_NOT_FOUND';
  end if;
  if v_room.expires_at <= now() then
    raise exception 'ROOM_EXPIRED';
  end if;
  select p.* into v_player
    from public.players p
    join bingo_private.player_secrets s on s.player_id = p.id
   where p.room_id = v_room.id
     and s.token_hash = bingo_private.hash_token(p_player_token);
  if found then
    return v_player;
  end if;
  -- Antes que GAME_STARTED: quien va a esperar la otra ronda debe saber ya mismo
  -- que el nombre no le sirve.
  if exists (
    select 1 from public.players
    where room_id = v_room.id and lower(name) = lower(v_name)
  ) then
    raise exception 'NAME_TAKEN';
  end if;
  if cardinality(v_room.called_numbers) > 0 then
    raise exception 'GAME_STARTED';
  end if;
  if (select count(*) from public.players where room_id = v_room.id) >= 300 then
    raise exception 'ROOM_FULL';
  end if;

  begin
    insert into public.players (room_id, name, card)
    values (v_room.id, v_name, p_card)
    returning * into v_player;
  exception
    when check_violation then
      raise exception 'INVALID_CARD';
    when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint = 'players_room_name_uniq' then
        raise exception 'NAME_TAKEN';
      end if;
      raise exception 'DUPLICATE_CARD';
  end;

  insert into bingo_private.player_secrets (player_id, token_hash)
  values (v_player.id, bingo_private.hash_token(p_player_token));

  return v_player;
end;
$$;

-- Tomar una tabla. Cada una es de una sola persona: si dos la piden a la vez, el
-- índice único players_room_card_uniq se la da a la primera. Solo antes de empezar.
create or replace function public.choose_card(
  p_player_id uuid, p_player_token text, p_card jsonb
)
returns public.players
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_player public.players;
  v_room   public.rooms;
begin
  select p.* into v_player
    from public.players p
    join bingo_private.player_secrets s on s.player_id = p.id
   where p.id = p_player_id
     and s.token_hash = bingo_private.hash_token(p_player_token);
  if not found then
    raise exception 'FORBIDDEN';
  end if;

  select * into v_room from public.rooms where id = v_player.room_id for update;
  if v_room.expires_at <= now() then
    raise exception 'ROOM_EXPIRED';
  end if;
  if v_room.status <> 'waiting' then
    raise exception 'GAME_STARTED';
  end if;

  begin
    update public.players set card = p_card
    where id = p_player_id returning * into v_player;
  exception
    when unique_violation then raise exception 'DUPLICATE_CARD';
    when check_violation or not_null_violation then raise exception 'INVALID_CARD';
  end;
  return v_player;
end;
$$;

-- ¡BINGO! Pausa la partida para verificar el cartón. p_marks son los números que
-- el jugador marcó a mano: pueden incluir balotas que no han salido, y eso es
-- justo lo que se verifica después. El bloqueo de la fila garantiza que solo se
-- atienda al primero que cante.
-- Devuelve { accepted: bool, reason?: text }.
drop function if exists public.claim_bingo(uuid, text); -- versión anterior
create or replace function public.claim_bingo(
  p_player_id uuid, p_player_token text, p_marks int[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_player public.players;
  v_room   public.rooms;
  v_marks  int[];
begin
  select p.* into v_player
    from public.players p
    join bingo_private.player_secrets s on s.player_id = p.id
   where p.id = p_player_id
     and s.token_hash = bingo_private.hash_token(p_player_token);
  if not found then
    raise exception 'FORBIDDEN';
  end if;

  select * into v_room from public.rooms where id = v_player.room_id for update;
  if v_room.expires_at <= now() then
    raise exception 'ROOM_EXPIRED';
  end if;

  if v_room.status = 'waiting' then
    return jsonb_build_object('accepted', false, 'reason', 'not_playing');
  elsif v_room.status <> 'playing' then
    return jsonb_build_object('accepted', false, 'reason', v_room.status); -- checking | finished
  end if;

  -- Quien ya ganó en esta ronda deja el turno a los demás.
  if v_room.winners @> jsonb_build_array(jsonb_build_object('player_id', p_player_id)) then
    return jsonb_build_object('accepted', false, 'reason', 'already_won');
  end if;

  -- Se relee el cartón ya con la sala bloqueada, por si justo hubo nueva ronda.
  select * into v_player from public.players where id = p_player_id;

  -- Solo cuentan marcas de números que están en su cartón.
  select coalesce(array_agg(n order by n), '{}') into v_marks
    from (select distinct unnest(p_marks) as n) m
   where m.n in (
     select value::text::int
       from jsonb_array_elements(v_player.card) as r(line), jsonb_array_elements(r.line)
      where value::text::int <> 0
   );

  -- Sin una figura marcada no se interrumpe a los demás.
  if bingo_private.winning_pattern(v_player.card, v_marks, v_room.win_patterns) is null then
    return jsonb_build_object('accepted', false, 'reason', 'incomplete');
  end if;

  -- El mismo cartón, con las mismas marcas y balotas, ya se verificó.
  if v_room.claim ->> 'player_id' = p_player_id::text
     and v_room.claim -> 'marks' = to_jsonb(v_marks)
     and (v_room.claim ->> 'called')::int = cardinality(v_room.called_numbers) then
    return jsonb_build_object('accepted', false, 'reason', 'already_checked');
  end if;

  update public.rooms
     set status = 'checking',
         claim = jsonb_build_object(
           'id', gen_random_uuid(),
           'player_id', v_player.id,
           'name', v_player.name,
           'marks', to_jsonb(v_marks),
           'called', cardinality(v_room.called_numbers),
           'result', 'pending')
   where id = v_room.id;

  return jsonb_build_object('accepted', true);
end;
$$;

-- Salir de la sala. El ganador no se borra: el host todavía lo está mostrando.
create or replace function public.leave_room(p_player_id uuid, p_player_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.players p
   using bingo_private.player_secrets s
   where p.id = p_player_id
     and s.player_id = p.id
     and s.token_hash = bingo_private.hash_token(p_player_token)
     and not exists (select 1 from public.rooms r where r.winner_id = p.id);
end;
$$;


-- ============================================================================
-- 8. PERMISOS DE EJECUCIÓN
-- ============================================================================

revoke execute on all functions in schema bingo_private from public, anon, authenticated;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.create_room(text, text[])',
    'public.set_win_patterns(uuid, text, text[])',
    'public.remove_player(uuid, text, uuid)',
    'public.start_game(uuid, text)',
    'public.draw_number(uuid, text, int)',
    'public.resolve_claim(uuid, text)',
    'public.continue_game(uuid, text)',
    'public.new_round(uuid, text, jsonb)',
    'public.reset_room(uuid, text)',
    'public.close_room(uuid, text)',
    'public.join_room(text, text, jsonb, text)',
    'public.choose_card(uuid, text, jsonb)',
    'public.claim_bingo(uuid, text, int[])',
    'public.leave_room(uuid, text)'
  ] loop
    execute format('revoke execute on function %s from public', v_fn);
    execute format('grant execute on function %s to anon, authenticated', v_fn);
  end loop;
end;
$$;


-- ============================================================================
-- 9. REALTIME
-- ============================================================================

do $$
declare
  v_table text;
begin
  foreach v_table in array array['rooms', 'players'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end;
$$;


-- ============================================================================
-- 10. LIMPIEZA AUTOMÁTICA (pg_cron)
-- ============================================================================

-- Borra las salas vencidas; jugadores y tokens caen en cascada.
create or replace function bingo_private.cleanup_expired_rooms()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted int;
begin
  delete from public.rooms where expires_at <= now();
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke execute on function bingo_private.cleanup_expired_rooms() from public, anon, authenticated;

-- Cada 10 minutos. Con el mismo nombre, cron.schedule actualiza la tarea
-- existente en vez de crear otra.
select cron.schedule(
  'bingo-limpiar-salas',
  '*/10 * * * *',
  $$select bingo_private.cleanup_expired_rooms()$$
);

-- Avisa a la API que hay funciones nuevas (evita el error "schema cache").
notify pgrst, 'reload schema';
