// ============================================================================
// SERVIDOR · todo lo que habla con Supabase pasa por aquí
// ============================================================================

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, isConfigured } from './config.js';

const db = isConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

const REQUEST_TIMEOUT = 10_000;

// ------------------------------------------------------------------- Errores

const MESSAGES = {
  NOT_CONFIGURED: 'Falta conectar Supabase: pon tu URL y tu anon key en js/config.js.',
  NO_SCHEMA: 'Falta instalar o actualizar la base de datos: ejecuta schema.sql en el SQL Editor de Supabase.',
  BAD_KEY: 'Supabase rechazó la clave. Revisa SUPABASE_ANON_KEY en js/config.js.',
  NETWORK: 'No hay conexión con el servidor. Revisa el internet e intenta de nuevo.',
  UNKNOWN: 'Algo falló en el servidor. Intenta de nuevo.',

  ROOM_NOT_FOUND: 'No existe una sala con ese código. Revísalo en la pantalla del anfitrión.',
  ROOM_EXPIRED: 'Esta sala ya se cerró.',
  ROOM_FULL: 'La sala está llena (300 jugadores).',
  GAME_STARTED: 'La partida ya empezó.',
  NAME_TAKEN: 'Ya hay alguien con ese nombre en la sala. Usa otro.',
  INVALID_NAME: 'Escribe un nombre de 1 a 20 letras.',
  FORBIDDEN: 'Este dispositivo no tiene permiso para controlar la sala.',
  NOT_PLAYING: 'La partida no está en curso.',
  ALREADY_CALLED: 'Ese número ya había salido. Saca otra balota.',
};

/** Error con un código estable (para el programa) y un mensaje (para la gente). */
export class BingoError extends Error {
  constructor(code, cause) {
    super(MESSAGES[code] ?? MESSAGES.UNKNOWN, { cause });
    this.code = code;
  }
}

function toBingoError(error) {
  const text = error.message ?? '';
  // Los `raise exception 'CODIGO'` de schema.sql llegan tal cual en message.
  if (/^[A-Z]+(_[A-Z]+)*$/.test(text)) return new BingoError(text, error);
  if (['PGRST202', 'PGRST205', '42P01'].includes(error.code)) return new BingoError('NO_SCHEMA', error);
  if (error.code === '23514' && text.includes('win_patterns')) return new BingoError('NO_SCHEMA', error); // figura nueva
  if (/api key|jwt/i.test(text)) return new BingoError('BAD_KEY', error);
  if (!error.code) return new BingoError('NETWORK', error); // ni siquiera hubo respuesta
  console.error(error);
  return new BingoError('UNKNOWN', error);
}

/** Ejecuta una consulta o RPC y devuelve los datos, o lanza un BingoError. */
async function run(buildQuery) {
  if (!db) throw new BingoError('NOT_CONFIGURED');
  let result;
  try {
    result = await buildQuery(db).abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT));
  } catch (error) {
    throw new BingoError('NETWORK', error);
  }
  if (result.error) throw toBingoError(result.error);
  return result.data;
}

const rpc = (name, args) => run((client) => client.rpc(name, args));

// --------------------------------------------------------------------- Salas

/**
 * ¿El host cerró la sala? (close_room deja expires_at = created_at).
 * El vencimiento de las 4 horas no se calcula aquí porque el reloj del
 * dispositivo puede estar mal: lo decide el servidor con ROOM_EXPIRED.
 */
export const isRoomClosed = (room) => Date.parse(room.expires_at) <= Date.parse(room.created_at);

const firstOrNull = (rows) => rows[0] ?? null;

export const fetchRoom = async (roomId) =>
  firstOrNull(await run((c) => c.from('rooms').select('*').eq('id', roomId).limit(1)));

export const fetchRoomByCode = async (code) =>
  firstOrNull(await run((c) => c.from('rooms').select('*').eq('code', code).limit(1)));

// -------------------------------------------------------------- RPC del host
// `session` = { roomId, hostToken }, guardado en el localStorage del host.

const asHost = (name, session, args = {}) =>
  rpc(name, { p_room_id: session.roomId, p_host_token: session.hostToken, ...args });

export const createRoom = (hostToken, patterns) =>
  rpc('create_room', { p_host_token: hostToken, p_win_patterns: patterns });
export const setWinPatterns = (session, patterns) =>
  asHost('set_win_patterns', session, { p_win_patterns: patterns });
export const removePlayer = (session, playerId) =>
  asHost('remove_player', session, { p_player_id: playerId });
export const startGame = (session) => asHost('start_game', session);
export const drawNumber = (session, number) => asHost('draw_number', session, { p_number: number });
export const resolveClaim = (session) => asHost('resolve_claim', session);
/** Después de un ganador: la misma partida sigue para buscar otro. */
export const continueGame = (session) => asHost('continue_game', session);
export const newRound = (session, cards) => asHost('new_round', session, { p_cards: cards });
export const resetRoom = (session) => asHost('reset_room', session);
export const closeRoom = (session) => asHost('close_room', session);

// --------------------------------------------------------------- Jugadores

export const fetchPlayers = (roomId) =>
  run((c) => c.from('players').select('*').eq('room_id', roomId).order('joined_at'));

export const fetchPlayer = async (playerId) =>
  firstOrNull(await run((c) => c.from('players').select('*').eq('id', playerId).limit(1)));

export const joinRoom = (code, name, card, playerToken) =>
  rpc('join_room', { p_code: code, p_name: name, p_card: card, p_player_token: playerToken });

const asPlayer = (name, session, args = {}) =>
  rpc(name, { p_player_id: session.playerId, p_player_token: session.playerToken, ...args });

/** Canta bingo con los números marcados. La sala queda en verificación. */
export const claimBingo = (session, marks) => asPlayer('claim_bingo', session, { p_marks: marks });
export const leaveRoom = (session) => asPlayer('leave_room', session);

// ------------------------------------------------------------------ Realtime

const RETRY_DELAYS = [1000, 2000, 4000, 8000];
const POLL_INTERVAL = 4000;

/**
 * Escucha una sala en vivo y se recupera sola de los cortes.
 *
 *  onRoom(room)           cambió la sala
 *  onPlayer(player)       entró un jugador o cambió su cartón  (opcional)
 *  onPlayerLeft(id)       se fue un jugador                    (opcional)
 *  onSync()               hay que volver a pedir todo: al conectar, al
 *                         reconectar, al volver de segundo plano
 *  onStatus(isLive)       para mostrar "Reconectando…"
 *
 * Realtime no reenvía lo que pasó durante un corte; por eso cada (re)conexión
 * dispara onSync. Y mientras el canal esté caído se consulta cada 4 segundos,
 * así el juego sigue aunque la red bloquee los WebSockets.
 *
 * Devuelve una función para dejar de escuchar.
 */
export function watchRoom(roomId, { onRoom, onPlayer, onPlayerLeft, onSync, onStatus }) {
  let channel = null;
  let isLive = false;
  let stopped = false;
  let attempt = 0;
  let retryTimer = 0;

  function setLive(value) {
    isLive = value;
    onStatus?.(value);
  }

  function connect() {
    clearTimeout(retryTimer);
    if (channel) db.removeChannel(channel);

    // Nombre único por intento: evita chocar con el canal que se está cerrando.
    const current = db.channel(`room-${roomId}-${Date.now()}`);
    channel = current;

    const changes = (event, table, filter, handler) =>
      current.on('postgres_changes', { event, schema: 'public', table, filter }, handler);

    changes('UPDATE', 'rooms', `id=eq.${roomId}`, ({ new: room }) => onRoom(room));
    if (onPlayer) {
      changes('INSERT', 'players', `room_id=eq.${roomId}`, ({ new: player }) => onPlayer(player));
      changes('UPDATE', 'players', `room_id=eq.${roomId}`, ({ new: player }) => onPlayer(player));
    }
    if (onPlayerLeft) {
      // Realtime no permite filtrar los DELETE y solo envía el id.
      changes('DELETE', 'players', undefined, ({ old }) => onPlayerLeft(old.id));
    }

    current.subscribe((status) => {
      if (stopped || current !== channel) return; // aviso de un canal viejo
      if (status === 'SUBSCRIBED') {
        attempt = 0;
        setLive(true);
        onSync();
      } else {
        // CHANNEL_ERROR, TIMED_OUT o CLOSED
        setLive(false);
        clearTimeout(retryTimer);
        const delay = RETRY_DELAYS[Math.min(attempt++, RETRY_DELAYS.length - 1)];
        retryTimer = setTimeout(connect, delay);
      }
    });
  }

  const pollTimer = setInterval(() => {
    if (!isLive && !document.hidden) onSync();
  }, POLL_INTERVAL);

  // El celular estuvo bloqueado o perdió la red: al volver, ponerse al día.
  const wakeUp = () => {
    if (document.hidden) return;
    onSync();
    if (!isLive) connect();
  };
  document.addEventListener('visibilitychange', wakeUp);
  window.addEventListener('online', wakeUp);

  connect();

  return function stop() {
    stopped = true;
    clearTimeout(retryTimer);
    clearInterval(pollTimer);
    document.removeEventListener('visibilitychange', wakeUp);
    window.removeEventListener('online', wakeUp);
    if (channel) db.removeChannel(channel);
  };
}
