// ============================================================================
// SERVIDOR · todo lo que habla con Supabase pasa por aquí
// ============================================================================

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, isConfigured } from './config.js';

const db = isConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: {
        worker: true, // el latido sigue aunque la pestaña quede atrás
        heartbeatIntervalMs: 15_000,
        reconnectAfterMs: (tries) => [300, 800, 1500, 3000][Math.min(tries, 4) - 1],
      },
    })
  : null;

// Con un wifi inestable los envíos se pierden cada tanto. Lo que se puede repetir
// sin cambiar el resultado se reintenta varias veces antes de molestar a nadie.
const REQUEST_TIMEOUTS = [5000, 7000, 10_000]; // ms de espera en cada intento
const RETRY_PAUSES = [250, 600, 1200, 2000];

/** Última vez que el servidor respondió algo, por cualquier vía. */
let lastContact = Date.now();
const touch = () => { lastContact = Date.now(); };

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
  DUPLICATE_CARD: 'Alguien tomó esa tabla primero. Elige otra.',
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

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const at = (list, index) => list[Math.min(index, list.length - 1)];

/**
 * Ejecuta una consulta o RPC y devuelve los datos, o lanza un BingoError.
 * `tries` > 1 solo para lo que se puede repetir sin cambiar el resultado.
 */
async function run(buildQuery, tries = 1) {
  if (!db) throw new BingoError('NOT_CONFIGURED');
  for (let attempt = 0; ; attempt++) {
    try {
      return await runOnce(buildQuery, at(REQUEST_TIMEOUTS, tries > 1 ? attempt : 2));
    } catch (error) {
      if (error.code !== 'NETWORK' || attempt + 1 >= tries) throw error;
      await pause(at(RETRY_PAUSES, attempt));
    }
  }
}

async function runOnce(buildQuery, timeout) {
  let result;
  try {
    result = await buildQuery(db).abortSignal(AbortSignal.timeout(timeout));
  } catch (error) {
    throw new BingoError('NETWORK', error);
  }
  const error = result.error && toBingoError(result.error);
  if (error?.code !== 'NETWORK') touch();
  if (error) throw error;
  return result.data;
}

const rpc = (name, args, tries) => run((client) => client.rpc(name, args), tries);

// --------------------------------------------------------------------- Salas

/**
 * ¿El host cerró la sala? (close_room deja expires_at = created_at).
 * El vencimiento de las 4 horas no se calcula aquí porque el reloj del
 * dispositivo puede estar mal: lo decide el servidor con ROOM_EXPIRED.
 */
export const isRoomClosed = (room) => Date.parse(room.expires_at) <= Date.parse(room.created_at);

const firstOrNull = (rows) => rows[0] ?? null;

export const fetchRoom = async (roomId) =>
  firstOrNull(await run((c) => c.from('rooms').select('*').eq('id', roomId).limit(1), 2));

export const fetchRoomByCode = async (code) =>
  firstOrNull(await run((c) => c.from('rooms').select('*').eq('code', code).limit(1), 3));

// -------------------------------------------------------------- RPC del host
// `session` = { roomId, hostToken }, guardado en el localStorage del host.

const asHost = (name, session, args = {}, tries = 1) =>
  rpc(name, { p_room_id: session.roomId, p_host_token: session.hostToken, ...args }, tries);

export const createRoom = (hostToken, patterns) =>
  rpc('create_room', { p_host_token: hostToken, p_win_patterns: patterns }, 3);
export const setWinPatterns = (session, patterns) =>
  asHost('set_win_patterns', session, { p_win_patterns: patterns }, 3);
export const removePlayer = (session, playerId) =>
  asHost('remove_player', session, { p_player_id: playerId }, 3);
export const startGame = (session) => asHost('start_game', session, {}, 4);
export const drawNumber = (session, number) => asHost('draw_number', session, { p_number: number }, 5);
export const resolveClaim = (session) => asHost('resolve_claim', session, {}, 4);
/** Después de un ganador: la misma partida sigue para buscar otro. */
export const continueGame = (session) => asHost('continue_game', session, {}, 4);
// Estas tres no se repiten solas: una segunda vez sí cambiaría algo.
export const newRound = (session, cards) => asHost('new_round', session, { p_cards: cards });
export const resetRoom = (session) => asHost('reset_room', session);
export const closeRoom = (session) => asHost('close_room', session);

// --------------------------------------------------------------- Jugadores

export const fetchPlayers = (roomId) =>
  run((c) => c.from('players').select('*').eq('room_id', roomId).order('joined_at'), 2);

export const fetchPlayer = async (playerId) =>
  firstOrNull(await run((c) => c.from('players').select('*').eq('id', playerId).limit(1), 2));

export const joinRoom = (code, name, card, playerToken) =>
  rpc('join_room', { p_code: code, p_name: name, p_card: card, p_player_token: playerToken }, 3);

const asPlayer = (name, session, args = {}, tries = 1) =>
  rpc(name, { p_player_id: session.playerId, p_player_token: session.playerToken, ...args }, tries);

/** Toma una tabla. Si otra persona la tomó antes, lanza DUPLICATE_CARD. */
export const chooseCard = (session, card) => asPlayer('choose_card', session, { p_card: card }, 3);
/** Canta bingo con los números marcados. La sala queda en verificación. */
export const claimBingo = (session, marks) => asPlayer('claim_bingo', session, { p_marks: marks }, 4);
export const leaveRoom = (session) => asPlayer('leave_room', session);

// ------------------------------------------------------------------ En vivo

const SILENCE_LIMIT = 9000;   // ms sin ninguna respuesta para avisar "sin conexión"
const FAST_POLL = 1500;       // ms entre consultas mientras el canal en vivo esté caído
const REBUILD_AFTER = 15_000; // ms caído para descartar el canal y abrir otro

/**
 * Escucha una sala y se recupera sola de los cortes. Usa dos caminos a la vez:
 *
 *   · Realtime (WebSocket): los cambios llegan al instante.
 *   · Consultas normales cada `pollEvery` ms, por si se perdió algún aviso. Si el
 *     canal en vivo se cae, pasan a ser muy seguidas y el juego casi no lo nota.
 *
 *  onRoom(room)           cambió la sala
 *  onPlayer(player)       entró un jugador o cambió su tabla  (opcional)
 *  onPlayerLeft(id)       se fue un jugador                   (opcional)
 *  onSync()               hay que volver a pedir todo
 *  onStatus(isOnline)     false solo si el servidor no responde por NINGÚN camino
 *
 * Que el WebSocket parpadee no es estar sin conexión: no se le avisa a nadie.
 * Devuelve una función para dejar de escuchar.
 */
export function watchRoom(roomId, { onRoom, onPlayer, onPlayerLeft, onSync, onStatus, pollEvery = 5000 }) {
  let channel = null;
  let isLive = false;
  let downSince = Date.now();
  let isOnline = null;
  let isSyncing = false;
  let lastSync = 0;
  let stopped = false;

  async function sync() {
    if (isSyncing || stopped) return;
    isSyncing = true;
    lastSync = Date.now();
    try { await onSync(); } finally { isSyncing = false; }
  }

  function connect() {
    const previous = channel;
    // Nombre único por intento: evita chocar con el canal que se está cerrando.
    const current = db.channel(`room-${roomId}-${Date.now()}`);
    channel = current;
    downSince = Date.now();

    const changes = (event, table, filter, handler) =>
      current.on('postgres_changes', { event, schema: 'public', table, filter }, (change) => {
        if (stopped) return;
        touch();
        handler(change);
      });

    changes('UPDATE', 'rooms', `id=eq.${roomId}`, ({ new: room }) => onRoom(room));
    if (onPlayer) {
      changes('INSERT', 'players', `room_id=eq.${roomId}`, ({ new: player }) => onPlayer(player));
      changes('UPDATE', 'players', `room_id=eq.${roomId}`, ({ new: player }) => onPlayer(player));
    }
    if (onPlayerLeft) {
      // Realtime no permite filtrar los DELETE y solo envía el id.
      changes('DELETE', 'players', undefined, ({ old }) => onPlayerLeft(old.id));
    }

    // Tras un corte la librería reabre el canal sola y vuelve a avisar SUBSCRIBED.
    current.subscribe((status) => {
      if (stopped || current !== channel) return; // aviso de un canal viejo
      if (status === 'SUBSCRIBED') {
        isLive = true;
        touch();
        sync(); // lo que pasó durante el corte no se reenvía
      } else if (isLive) {
        isLive = false;
        downSince = Date.now();
        sync();
      }
    });
    if (previous) db.removeChannel(previous);
  }

  function tick() {
    const now = Date.now();
    const silence = now - lastContact;
    const online = silence < (navigator.onLine === false ? 3000 : SILENCE_LIMIT);
    if (online !== isOnline) {
      isOnline = online;
      onStatus?.(online);
    }
    if (now - lastSync >= (isLive ? pollEvery : FAST_POLL)) sync();
    if (!isLive && now - downSince > REBUILD_AFTER) connect();
  }

  // El dispositivo estuvo bloqueado o perdió la red: al volver, ponerse al día ya.
  const wakeUp = () => { if (!document.hidden) sync(); };
  document.addEventListener('visibilitychange', wakeUp);
  window.addEventListener('online', wakeUp);

  touch();
  connect();
  const timer = setInterval(tick, 500);
  tick();

  return function stop() {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', wakeUp);
    window.removeEventListener('online', wakeUp);
    if (channel) db.removeChannel(channel);
  };
}
