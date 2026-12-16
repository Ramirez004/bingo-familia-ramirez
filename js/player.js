// ============================================================================
// PANTALLA DEL JUGADOR
//
// Qué guarda este celular (localStorage):
//   player → { playerId, playerToken, roomId, code, name }  para volver a entrar
//   marks  → { playerId, round, numbers }                   lo que has marcado
// El cartón NO se guarda aquí: siempre se lee del servidor.
//
// El marcado es libre, como en un cartón de papel: se puede marcar cualquier
// casilla. Al cantar bingo las marcas van al servidor y se verifican en la
// pantalla del anfitrión contra las balotas que salieron.
// ============================================================================

import {
  FREE, callName, confirmedMarks, describeMissing, describePatterns, findWin, generateCard,
  randomToken,
} from './bingo.js';
import * as api from './api.js';
import { hangLights, startSnow } from './festive.js';
import { $, ballElement, confetti, el, keepScreenOn, store, toast } from './ui.js';

const views = ['loading', 'join', 'queue', 'game'];

let session = null;       // identidad guardada
let player = null;        // fila de players (incluye el cartón)
let room = null;          // fila de rooms
let winnerName = '';      // quién ganó la ronda
let marks = new Set();    // números marcados en esta ronda
let shownNumber = null;   // última balota dibujada, para animarla una sola vez
let stopWatching = null;

function showView(name) {
  for (const view of views) $(`#view-${view}`).hidden = view !== name;
}

function stopWatch() {
  stopWatching?.();
  stopWatching = null;
}

// ------------------------------------------------------------------- Entrada

async function init() {
  const code = normalizeCode(new URLSearchParams(location.search).get('sala') ?? '');
  const saved = store.get('player');

  // Un QR de otra sala manda sobre la sesión guardada.
  if (saved && (!code || code === saved.code)) {
    session = saved;
    await resume();
  } else {
    showJoin({ code });
  }
}

const normalizeCode = (text) => text.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);

function showJoin({ code = '', notice = '' } = {}) {
  stopWatch();
  $('#join-code').value = code;
  $('#join-name').value = store.get('name') ?? '';
  $('#join-notice').textContent = notice;
  $('#join-notice').hidden = !notice;
  showJoinError('');
  showView('join');
  if (!notice) $(code ? '#join-name' : '#join-code').focus();
}

function showJoinError(message) {
  $('#join-error').textContent = message;
  $('#join-error').hidden = !message;
}

$('#join-code').addEventListener('input', (event) => {
  event.target.value = normalizeCode(event.target.value);
});

$('#join-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = normalizeCode($('#join-code').value);
  const name = $('#join-name').value.trim().replace(/\s+/g, ' ');
  if (code.length < 4) return showJoinError('El código tiene al menos 4 letras o números.');
  if (!name) return showJoinError('Escribe tu nombre para que te anuncien si ganas.');

  showJoinError('');
  $('#join-button').disabled = true;
  store.set('name', name);
  try {
    await join(code, name);
  } catch (error) {
    if (error.code === 'GAME_STARTED') await waitForNextRound(code, name);
    else showJoinError(error.message);
  } finally {
    $('#join-button').disabled = false;
  }
});

/** Genera el cartón aquí y lo registra. Si ya existe en la sala, genera otro. */
async function join(code, name) {
  const playerToken = randomToken();
  for (let attempt = 1; ; attempt++) {
    try {
      player = await api.joinRoom(code, name, generateCard(), playerToken);
      break;
    } catch (error) {
      if (error.code !== 'DUPLICATE_CARD' || attempt === 5) throw error;
    }
  }
  session = { playerId: player.id, playerToken, roomId: player.room_id, code, name: player.name };
  store.set('player', session);
  await resume(); // mismo camino que al recargar: si falla la red, reintenta solo
}

/** La partida ya va andando: espera en vivo y entra sola en la próxima ronda. */
async function waitForNextRound(code, name) {
  const target = await api.fetchRoomByCode(code).catch(() => null);
  if (!target) return showJoinError('No se pudo entrar. Intenta de nuevo.');

  showView('queue');
  let joining = false;

  const onRoom = async (next) => {
    if (api.isRoomClosed(next)) return showJoin({ notice: 'La sala se cerró.' });
    $('#queue-count').textContent = next.called_numbers.length;
    $('#queue-ball').replaceChildren(
      ...(next.current_number ? [ballElement(next.current_number)] : []),
    );
    // También con ganador: la partida puede seguir con las mismas balotas.
    if (joining || next.called_numbers.length > 0) return;

    joining = true;
    try {
      await join(code, name);
    } catch (error) {
      joining = false;
      if (error.code === 'NETWORK') setTimeout(sync, 2000);
      else if (error.code !== 'GAME_STARTED') showJoin({ code, notice: error.message });
    }
  };

  const sync = async () => {
    const next = await api.fetchRoom(target.id).catch(() => undefined);
    if (next) onRoom(next);
    else if (next === null) showJoin({ notice: 'La sala ya no existe.' });
  };

  stopWatch();
  stopWatching = api.watchRoom(target.id, { onRoom, onSync: sync });
  onRoom(target);
}

$('#queue-cancel').addEventListener('click', () => showJoin());

// --------------------------------------------------------------- Reconexión

/** Al recargar: recupera el cartón del servidor y las marcas del celular. */
async function resume() {
  showView('loading');
  try {
    const [savedPlayer, savedRoom] = await Promise.all([
      api.fetchPlayer(session.playerId),
      api.fetchRoom(session.roomId),
    ]);
    if (!savedRoom || api.isRoomClosed(savedRoom)) return forget('La sala en la que estabas ya se cerró.');
    if (!savedPlayer) return forget('Ya no estás en la sala. Entra de nuevo.', session.code);
    player = savedPlayer;
    await enterGame(savedRoom);
  } catch (error) {
    // Sin red no se borra la sesión: se sigue intentando.
    $('#view-loading p').textContent = `${error.message} Reintentando…`;
    setTimeout(resume, 3000);
  }
}

/** Olvida la sesión y vuelve al formulario. */
function forget(notice, code = '') {
  store.remove('player');
  store.remove('marks');
  session = player = room = null;
  history.replaceState(null, '', location.pathname);
  showJoin({ code, notice });
}

// ------------------------------------------------------------------- Partida

async function enterGame(firstRoom) {
  stopWatch();
  history.replaceState(null, '', `?sala=${session.code}`);
  room = firstRoom;
  shownNumber = room.current_number;
  loadMarks();
  await loadWinner();

  $('#game-name').textContent = player.name;
  $('#game-code').textContent = session.code;
  renderCard();
  render();
  showView('game');
  keepScreenOn();

  stopWatching = api.watchRoom(session.roomId, {
    onRoom: applyRoom,
    onPlayerLeft: (id) => { if (id === session?.playerId) sync(); },
    onSync: sync,
    onStatus: (isLive) => { $('#offline').hidden = isLive; },
  });
}

async function sync() {
  if (!session) return;
  const { roomId, playerId } = session;
  try {
    let [next, me] = await Promise.all([api.fetchRoom(roomId), api.fetchPlayer(playerId)]);
    // Sin mi fila: ¿me eliminaron o reiniciaron la sala? Lo dice la ronda, leída después.
    if (!me) next = await api.fetchRoom(roomId);
    if (session?.playerId !== playerId) return; // salió mientras tanto

    if (!next) forget('La sala en la que estabas ya se cerró.');
    else if (!me && next.round === room.round && !api.isRoomClosed(next)) {
      forget('El anfitrión te sacó de la sala. Si fue un error, entra de nuevo.', session.code);
    } else await applyRoom(next);
  } catch { /* sin red: watchRoom vuelve a intentarlo */ }
}

/**
 * Único punto de entrada de los cambios de la sala, vengan de donde vengan.
 * Van en fila: un cambio espera a que termine de aplicarse el anterior.
 */
let updates = Promise.resolve();
function applyRoom(next) {
  updates = updates.then(() => applyRoomNow(next)).catch(console.error);
  return updates;
}

async function applyRoomNow(next) {
  if (!session || next.id !== room.id || next.version < room.version) return; // atrasado
  if (api.isRoomClosed(next)) return forget('El anfitrión cerró la sala. ¡Gracias por jugar!');

  const newRound = next.round !== room.round;
  const justFinished = next.status === 'finished' && room.status !== 'finished';
  const isContinued = !newRound && room.status === 'finished' && next.status === 'playing';

  if (newRound) {
    // Ronda nueva = cartón nuevo. Si ya no existo, el host reinició la sala.
    let fresh;
    try {
      fresh = await api.fetchPlayer(session.playerId);
    } catch {
      return; // `room` no cambió: el próximo sync lo reintenta
    }
    if (!session) return;
    if (!fresh) return forget('El anfitrión reinició la sala. Entra de nuevo.', session.code);
    player = fresh;
  }

  room = next;
  if (newRound) {
    loadMarks();
    renderCard();
    toast('Ronda nueva: tienes un cartón nuevo.');
  }
  await loadWinner();
  if (!session) return; // salió de la sala mientras tanto
  render();
  if (justFinished && room.winner_id === player.id) confetti(document.body, 110);
  if (isContinued && !hasWon()) toast('¡El juego sigue! Todavía puedes ganar.');
}

const isMyClaim = () => room.claim?.player_id === player.id;

/** ¿Ya gané en esta ronda? Si la partida sigue, les toca a los demás. */
const hasWon = () => (room.winners ?? []).some((winner) => winner.player_id === player.id);

async function loadWinner() {
  if (!room.winner_id) winnerName = '';
  else if (room.winner_id === player.id) winnerName = player.name;
  else winnerName = (await api.fetchPlayer(room.winner_id).catch(() => null))?.name ?? 'Otro jugador';
}

// --------------------------------------------------------------------- Marcas

function loadMarks() {
  const saved = store.get('marks');
  const isSameCard = saved?.playerId === player.id && saved.round === room.round;
  marks = new Set(isSameCard ? saved.numbers : []);
}

const saveMarks = () =>
  store.set('marks', { playerId: player.id, round: room.round, numbers: [...marks] });

$('#card-grid').addEventListener('click', (event) => {
  const cell = event.target.closest('.cell');
  const number = Number(cell?.dataset.number);
  if (!number || room.status === 'finished') return;
  if (room.status === 'waiting') return toast('Podrás marcar cuando empiece la partida.');

  if (!marks.delete(number)) marks.add(number);
  saveMarks();
  render();
});

// ------------------------------------------------------------------- ¡BINGO!

const CLAIM_REFUSED = {
  checking: 'Alguien cantó primero. Si no se confirma, canta de nuevo.',
  finished: 'Alguien cantó bingo primero.',
  already_won: 'Ya ganaste esta ronda. Ahora juegan los demás.',
  already_checked: 'Ese cartón ya se verificó. Espera otra balota o corrige tus marcas.',
  incomplete: 'Todavía no tienes una figura completa.',
  not_playing: 'La partida todavía no empieza.',
};

$('#bingo-button').addEventListener('click', async (event) => {
  if (room.status === 'waiting') return toast('La partida todavía no empieza.');

  // Sin una figura marcada no se interrumpe a los demás.
  if (!findWin(player.card, marks, room.win_patterns)) {
    return toast(`Todavía no tienes marcado ${describePatterns(room.win_patterns)}.`);
  }

  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await api.claimBingo(session, [...marks]);
    if (!result.accepted) toast(CLAIM_REFUSED[result.reason] ?? 'No se pudo cantar. Intenta de nuevo.');
    await sync();
  } catch (error) {
    toast(error.message, { error: true });
  } finally {
    if (room) render(); // deja el botón según el estado de la sala
  }
});

$('#leave-button').addEventListener('click', async () => {
  const button = $('#leave-button');
  // Doble toque para confirmar: evita perder el cartón por accidente.
  if (button.dataset.armed !== 'yes') {
    button.dataset.armed = 'yes';
    button.textContent = '¿Salir y perder el cartón?';
    setTimeout(() => {
      button.dataset.armed = '';
      button.textContent = 'Salir';
    }, 3000);
    return;
  }
  stopWatch();
  await api.leaveRoom(session).catch(() => {});
  forget('Saliste de la sala.');
});

// -------------------------------------------------------------------- Dibujo

/** Crea las 25 casillas. Solo cuando cambia el cartón. */
function renderCard() {
  const cells = player.card.flat().map((number) => {
    const cell = el('button', 'cell', number === FREE ? 'FREE' : String(number));
    cell.type = 'button';
    if (number === FREE) {
      cell.classList.add('cell-free', 'is-marked');
      cell.setAttribute('aria-label', 'Casilla libre');
    } else {
      cell.dataset.number = number;
    }
    return cell;
  });
  $('#card-grid').replaceChildren(...cells);
}

/** Refresca todo lo que depende de la sala y de las marcas. */
function render() {
  const called = room.called_numbers;
  const isWinner = room.winner_id === player.id;
  $('#view-game').dataset.status = isFreshRejection() ? 'rejected' : room.status;

  // Última balota y las cuatro anteriores
  if (room.current_number !== shownNumber || !$('#call-ball').firstChild) {
    shownNumber = room.current_number;
    $('#call-ball').replaceChildren(...(shownNumber ? [ballElement(shownNumber)] : []));
  }
  $('#call-recent').replaceChildren(
    ...called.slice(-5, -1).reverse().map((number) => {
      const item = el('li');
      item.append(ballElement(number));
      return item;
    }),
  );

  const text = $('#call-text');
  text.textContent = shownNumber ? callName(shownNumber) : callMessage();
  text.classList.toggle('is-long', !shownNumber);

  // Casillas
  const win = isWinner
    ? findWin(player.card, room.claim ? confirmedMarks(room.claim, called) : new Set(called), room.win_patterns)
    : null;
  // Tras un bingo que no se confirmó, se señalan las marcas que aún no salen.
  const wrong = new Set(isFreshRejection() && isMyClaim() ? room.claim.missing : []);
  [...$('#card-grid').children].forEach((cell, index) => {
    const number = Number(cell.dataset.number);
    if (number) {
      const isMarked = marks.has(number);
      cell.classList.toggle('is-marked', isMarked);
      cell.classList.toggle('is-wrong', isMarked && wrong.has(number));
      cell.setAttribute('aria-pressed', isMarked);
      cell.setAttribute('aria-label', callName(number));
    }
    cell.classList.toggle('is-winning', Boolean(win?.cells.includes(index)));
  });

  $('#game-hint').textContent = hintMessage(isWinner);
  $('#bingo-button').disabled = room.status === 'checking' || hasWon();
}

/** ¿El último bingo no se confirmó y todavía no ha salido otra balota? */
const isFreshRejection = () =>
  room.status === 'playing' && room.claim?.result === 'invalid'
  && room.claim.called === room.called_numbers.length;

function callMessage() {
  return room.status === 'waiting' ? 'Esperando a que empiece la partida' : '¡Ya va a salir la primera balota!';
}

function hintMessage(isWinner) {
  if (room.status === 'checking') {
    return isMyClaim() ? '¡Cantaste bingo! Verificando tu cartón…' : `Verificando el cartón de ${room.claim.name}…`;
  }
  if (isFreshRejection()) {
    return isMyClaim()
      ? `Todavía no es bingo. ${describeMissing(room.claim.missing)}.`
      : `El bingo de ${room.claim.name} no se confirmó. ¡Sigue el juego!`;
  }
  if (room.status !== 'finished') {
    return hasWon() ? '¡Ya ganaste! Ahora juegan los demás.' : `Se gana con ${describePatterns(room.win_patterns)}`;
  }
  return isWinner
    ? '¡Ganaste! Tu nombre está en la pantalla del anfitrión.'
    : `¡Bingo de ${winnerName}! Espera: el juego puede seguir.`;
}

hangLights($('#lights'));
startSnow($('#snow'), 16);
init();
