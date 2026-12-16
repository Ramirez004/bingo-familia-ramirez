// ============================================================================
// PANTALLA DEL ANFITRIÓN
//
// Qué guarda este dispositivo (localStorage):
//   host → { roomId, hostToken }   el token da el control de la sala; el
//                                  servidor solo conoce su hash.
//
// Flujo de una balota:
//   1. el anfitrión gira la perilla (TURNS_NEEDED vueltas)
//   2. se elige el número (crypto) entre los que faltan y empieza la espera
//   3. la balota sube por el tubo, se registra en el servidor y crece al centro
//   4. con la confirmación se enciende el tablero y la ven los jugadores
//
// Flujo de un bingo:
//   1. alguien canta: la sala llega en 'checking' y no se pueden sacar balotas
//   2. se muestra su cartón y se revisa casilla por casilla
//   3. el servidor confirma o no; si no, todos siguen jugando
//   4. con ganador, el anfitrión elige: seguir la misma partida u otra ronda
// ============================================================================

import {
  FREE, LETTERS, PATTERN_LABELS, TOTAL_BALLS, callName, claimedFigure, confirmedMarks, describeMissing,
  dealTables, describePatterns, describeWinners, findWin, letterOf, pickNumber, randomToken,
  remainingNumbers, tableNumber, tableSeed, togglePattern,
} from './bingo.js';
import * as api from './api.js';
import { Crank, radiansToTurns } from './crank.js';
import { hangLights, startSnow } from './festive.js';
import { BallMachine } from './machine.js';
import { qrSvg } from './qr.js';
import * as sound from './sound.js';
import {
  $, ballElement, confetti, el, keepScreenOn, pause, prefersReducedMotion, store, toast,
} from './ui.js';
import { WaysPreview } from './ways.js';

const TURNS_NEEDED = 1;         // vueltas de perilla para que salga una balota
const SUSPENSE = [0.8, 1.2];    // s de espera, al azar dentro de este rango
const REVEAL_HOLD = 1100;       // ms que la balota queda grande en el centro
const WIN_GAP = 3;              // balotas de ventaja del ganador; 0 = sorteo sin condiciones
const OTHER_CONTROL = window.matchMedia('(pointer: coarse)').matches ? 'el botón' : 'ESPACIO';

let session = null;       // { roomId, hostToken }
let room = null;
let players = new Map();  // id → fila de players
let machine = null;
let crank = null;
let stopWatching = null;

let isBusy = false;       // hay una acción del host en curso
let isDrawing = false;    // una balota va de la esfera al centro
let queuedRoom = null;    // cambios que llegaron durante esa animación
let pendingNumber = null; // balota sorteada que no se pudo guardar: se reintenta
let reveal = null;        // balota grande en pantalla
let winnerShown = null;   // id del bingo que ya se celebró

let turned = 0;           // radianes girados para la próxima balota
let checkShown = null;    // id del bingo que se está verificando o se verificó
let isVerdictOpen = false; // "no se confirmó" a la vista, esperando al anfitrión
let playerChanges = 0;    // sube con cada cambio en vivo: descarta listas viejas

// --------------------------------------------------------------- Arranque

async function init() {
  buildBoard();
  renderSound();
  hangLights($('#lights'));
  startSnow($('#snow'), 34);
  $('#fullscreen-button').hidden = !document.documentElement.requestFullscreen;

  session = store.get('host');
  if (session) await resume();
  else showSetup();
}

/** Al recargar la página se retoma la sala donde iba. */
async function resume() {
  try {
    const saved = await api.fetchRoom(session.roomId);
    if (saved && !api.isRoomClosed(saved)) await openRoom(saved);
    else leaveToSetup();
  } catch (error) {
    toast(`${error.message} Reintentando…`, { error: true });
    setTimeout(resume, 4000);
  }
}

function leaveToSetup(message) {
  stopWatching?.();
  stopWatching = null;
  store.remove('host');
  session = room = queuedRoom = pendingNumber = null;
  players = new Map();
  hideReveal();
  closeCheck();
  $('#winner').hidden = true;
  showSetup();
  if (message) toast(message);
}

// ------------------------------------------------------------- Crear la sala

const setupPicker = createPatternPicker($('#setup-patterns'), $('#setup-ways'), (next) => setupPicker.set(next));
const roomPicker = createPatternPicker($('#room-patterns'), $('#room-ways'), async (next) => {
  await act(() => api.setWinPatterns(session, next));
  if (room?.status === 'waiting') roomPicker.ways.show(room.win_patterns); // si no se guardó, vuelve a la anterior
});
setupPicker.set(store.get('patterns') ?? ['row', 'column', 'diagonal']);

function showSetup() {
  $('#host').hidden = true;
  $('#setup').hidden = false;
  roomPicker.ways.stop();
  setupPicker.ways.show(setupPicker.selected);
}

$('#create-button').addEventListener('click', async () => {
  $('#create-button').disabled = true;
  try {
    const hostToken = randomToken();
    const created = await api.createRoom(hostToken, setupPicker.selected);
    session = { roomId: created.id, hostToken };
    store.set('host', session);
    store.set('patterns', setupPicker.selected);
    await openRoom(created);
  } catch (error) {
    toast(error.message, { error: true });
  } finally {
    $('#create-button').disabled = false;
  }
});

/**
 * Botones para elegir con qué se gana, con el cartoncito que muestra cómo.
 * onChange recibe la selección nueva; quien lo usa decide si la aplica con set().
 */
function createPatternPicker(container, waysBox, onChange) {
  const picker = {
    selected: [],
    ways: new WaysPreview(waysBox),
    set(patterns) {
      picker.selected = patterns;
      for (const button of container.children) {
        button.setAttribute('aria-pressed', patterns.includes(button.dataset.pattern));
      }
    },
  };
  for (const [key, label] of Object.entries(PATTERN_LABELS)) {
    const button = el('button', 'pattern', label);
    button.type = 'button';
    button.dataset.pattern = key;
    button.addEventListener('click', () => {
      const next = togglePattern(picker.selected, key);
      // Empieza por la que se acaba de elegir; al quitar una, se ven las que quedan.
      picker.ways.show(next, next.includes(key) ? key : null);
      waysBox.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      if (next.join() !== picker.selected.join()) onChange(next);
    });
    container.append(button);
  }
  return picker;
}

// ---------------------------------------------------------------- La sala

async function openRoom(firstRoom) {
  $('#setup').hidden = true;
  $('#host').hidden = false;
  setupPicker.ways.stop();

  const home = new URL('.', location.href);
  const joinUrl = new URL(`player.html?sala=${firstRoom.code}`, home).href;
  $('#lobby-qr').innerHTML = $('#strip-qr').innerHTML = qrSvg(joinUrl);
  $('#join-url').textContent = (home.host + home.pathname).replace(/\/$/, '');
  $('#lobby-code').textContent = $('#strip-code').textContent = firstRoom.code;

  machine ??= new BallMachine({
    space: $('.machine-space'), machine: $('#machine'), globe: $('#machine-globe'),
    layer: $('#machine-balls'), tube: $('#machine-tube'), crank: $('#crank'), hit: $('#machine-hit'),
  });
  crank ??= new Crank({
    area: $('#crank'), arm: $('#crank-arm'), canTurn, onMove: onCrankMove, onNotch: sound.playNotch,
    onAngle: (angle) => machine.turnCrank(angle),
  });

  room = null;
  winnerShown = checkShown = null;
  setTurned(0);
  applyRoom(firstRoom);
  keepScreenOn();

  stopWatching?.();
  stopWatching = api.watchRoom(session.roomId, {
    onRoom: applyRoom,
    onPlayer: (player) => {
      playerChanges++;
      players.set(player.id, player);
      renderPlayers();
    },
    onPlayerLeft: (id) => {
      playerChanges++;
      if (players.delete(id)) renderPlayers();
    },
    onSync: sync,
    onStatus: (isOnline) => { $('#offline').hidden = isOnline; },
    pollEvery: 4000,
  });
}

async function sync() {
  if (!session) return;
  const { roomId } = session;
  const changes = playerChanges;
  try {
    const [nextRoom, list] = await Promise.all([api.fetchRoom(roomId), api.fetchPlayers(roomId)]);
    if (session?.roomId !== roomId) return; // cambió de sala mientras tanto
    if (!nextRoom) return leaveToSetup('La sala venció. Crea una nueva.');
    // Si alguien entró o salió mientras llegaba la lista, esta ya es vieja.
    if (changes === playerChanges) players = new Map(list.map((player) => [player.id, player]));
    applyRoom(nextRoom);
    renderPlayers();
  } catch { /* sin red: watchRoom vuelve a intentarlo */ }
}

/** Único punto de entrada de los cambios de la sala. */
function applyRoom(next) {
  if (!session || next.id !== session.roomId) return;
  if (isDrawing) {
    // Encender el tablero ahora arruinaría la sorpresa: se aplica al revelar.
    if (!queuedRoom || next.version > queuedRoom.version) queuedRoom = next;
    if (next.status !== 'playing') machine.cancelExtract(); // cantaron bingo: no hay que esperar
    return;
  }
  if (room && next.version < room.version) return; // mensaje atrasado
  if (room && JSON.stringify(next) === JSON.stringify(room)) return; // consulta de rutina, sin novedades
  if (api.isRoomClosed(next)) return leaveToSetup();

  const isNewRound = room && next.round !== room.round;
  // En el celular la sala de espera y el juego son páginas largas distintas.
  if ((room?.status === 'waiting') !== (next.status === 'waiting')) window.scrollTo(0, 0);
  room = next;
  if (isNewRound) {
    pendingNumber = null;
    setTurned(0);
    hideReveal();
    closeCheck();
    sync(); // trae los cartones nuevos
  }
  render();
}

/** Ejecuta una acción del host y aplica la sala que devuelve el servidor. */
async function act(action) {
  if (isBusy || isDrawing) return;
  isBusy = true;
  renderControls();
  try {
    applyRoom(await action());
  } catch (error) {
    handleError(error);
  } finally {
    isBusy = false;
    if (room) renderControls();
  }
}

function handleError(error) {
  if (['ROOM_EXPIRED', 'ROOM_NOT_FOUND', 'FORBIDDEN'].includes(error.code)) {
    leaveToSetup(`${error.message} Crea una nueva.`);
  } else {
    toast(error.message, { error: true });
  }
}

// ---------------------------------------------------------------- La perilla

/** ¿Se puede mover? Antes de iniciar también: es para jugar con la nieve. */
const canTurn = () =>
  Boolean(room) && ['waiting', 'playing'].includes(room.status) && !isDrawing && !reveal && !isVerdictOpen;

/** ¿Esta vuelta cuenta para sacar una balota? */
const isTurnCounted = () => canDraw() && canTurn() && !isBusy;

/** La llama la perilla en cada cuadro en que se mueve. */
function onCrankMove(speed, delta) {
  machine.drive(speed);
  sound.rattle(Math.min(1, Math.abs(speed) / 9));
  if (!isTurnCounted()) return;

  setTurned(turned + Math.abs(delta));
  if (radiansToTurns(turned) >= TURNS_NEEDED) {
    setTurned(0);
    drawBall();
  }
}

/** Guarda el avance y lo muestra en el botón. */
function setTurned(radians) {
  turned = radians;
  const turns = radiansToTurns(turned);
  $('#main-fill').style.transform = `scaleX(${Math.min(turns / TURNS_NEEDED, 1).toFixed(3)})`;
  if (room?.status === 'playing' && !isDrawing && turns > 0) {
    $('#stage-hint').textContent = TURNS_NEEDED === 1
      ? 'Sigue girando…'
      : `Vuelta ${Math.min(Math.floor(turns) + 1, TURNS_NEEDED)} de ${TURNS_NEEDED}`;
  }
}

/** Empuja la perilla mientras se mantenga presionado `target`. */
function holdToTurn(target) {
  target.addEventListener('pointerdown', (event) => {
    if (event.button === 0 && room?.status === 'playing') crank.push(true);
  });
  target.addEventListener('contextmenu', (event) => event.preventDefault()); // toque largo
}
for (const type of ['pointerup', 'pointercancel']) {
  window.addEventListener(type, () => crank?.push(false));
}

// ----------------------------------------------------------- Sacar una balota

async function drawBall() {
  if (!remainingNumbers(room.called_numbers).length) return;

  const hasWon = new Set((room.winners ?? []).map((winner) => winner.player_id));
  const number = pendingNumber ?? pickNumber({
    called: room.called_numbers,
    cards: [...players.values()].filter((player) => !hasWon.has(player.id)).map((player) => player.card),
    patterns: room.win_patterns,
    gap: WIN_GAP,
  });
  pendingNumber = number;
  isDrawing = true;
  renderControls();

  const delay = SUSPENSE[0] + Math.random() * (SUSPENSE[1] - SUSPENSE[0]);
  sound.playSuspense(delay);
  const exit = await machine.extract(number, { delay, onRise: sound.playRise });

  // Alguien cantó bingo mientras la balota subía: esa balota ya no cuenta.
  if (queuedRoom && queuedRoom.status !== 'playing') {
    const ended = queuedRoom;
    isDrawing = false;
    queuedRoom = pendingNumber = null;
    return applyRoom(ended);
  }

  const saving = api.drawNumber(session, number);
  const growing = showReveal(number, exit);
  try {
    const saved = await saving;
    await growing;
    pendingNumber = null;
    isDrawing = false;
    sound.playReveal();
    $('#announcer').textContent = `${letterOf(number)}, ${number}`;
    const newest = queuedRoom && queuedRoom.version > saved.version ? queuedRoom : saved;
    queuedRoom = null;
    applyRoom(newest);
    if (reveal) reveal.timer = setTimeout(landReveal, REVEAL_HOLD);
  } catch (error) {
    // No quedó guardada: la balota vuelve a la esfera.
    isDrawing = false;
    queuedRoom = null;
    hideReveal();
    if (error.code !== 'NETWORK') pendingNumber = null;
    if (error.code !== 'NOT_PLAYING') handleError(error); // NOT_PLAYING: cantaron justo antes
    if (room) render();
    sync();
  }
}

/** La balota crece desde la boca del tubo hasta el centro de la pantalla. */
function showReveal(number, from) {
  hideReveal();
  const ball = ballElement(number);
  $('#reveal-ball').replaceChildren(ball);
  $('#reveal').hidden = false;
  reveal = { number, ball, timer: 0 };

  const shade = $('.reveal-shade').animate({ opacity: [0, 1] }, { duration: 150, fill: 'forwards' });
  reveal.shade = shade;
  if (prefersReducedMotion()) return Promise.resolve();

  const start = transformTo(ball, from);
  return ball.animate(
    [
      { transform: `${start} rotate(-40deg)`, easing: 'cubic-bezier(.2,.7,.3,1)' },
      { transform: 'translate3d(0, 0, 0) scale(1.06) rotate(4deg)', offset: 0.78, easing: 'ease-in-out' },
      { transform: 'none' },
    ],
    { duration: 420 },
  ).finished.catch(() => {});
}

/** La balota grande vuela hasta su lugar en el historial. */
async function landReveal() {
  if (!reveal || reveal.isLanding) return;
  const current = reveal;
  current.isLanding = true;
  clearTimeout(current.timer);

  const target = $('#history .ball');
  if (target && !prefersReducedMotion()) {
    current.shade.reverse();
    await current.ball.animate(
      [{ transform: 'none' }, { transform: transformTo(current.ball, target.getBoundingClientRect()) }],
      { duration: 260, easing: 'cubic-bezier(.5,0,.2,1)', fill: 'forwards' },
    ).finished.catch(() => {});
  }
  if (reveal === current) hideReveal();
}

function hideReveal() {
  if (reveal) {
    clearTimeout(reveal.timer);
    reveal.shade.cancel();
    reveal = null;
  }
  $('#reveal').hidden = true;
  $('#reveal-ball').replaceChildren();
  $('#history').classList.remove('is-landing');
}

/** transform que hace coincidir `node` con el rectángulo `rect`. */
function transformTo(node, rect) {
  const own = node.getBoundingClientRect();
  const dx = rect.left + rect.width / 2 - (own.left + own.width / 2);
  const dy = rect.top + rect.height / 2 - (own.top + own.height / 2);
  return `translate3d(${dx}px, ${dy}px, 0) scale(${Math.min(rect.width, rect.height) / own.width})`;
}

// ---------------------------------------------------------------- Controles

async function startNewRound() {
  const isMidGame = room.status === 'playing' && room.called_numbers.length > 0
    && room.called_numbers.length < TOTAL_BALLS;
  if (isMidGame && !(await ask({
    title: '¿Empezar otra ronda?',
    text: 'La partida actual termina y todos eligen una tabla nueva.',
    yes: 'Nueva ronda',
  }))) return;

  await act(async () => {
    const list = await api.fetchPlayers(session.roomId);
    const next = { id: room.id, round: room.round + 1 };
    return api.newRound(session, dealTables(tableSeed(next), list.map((player) => player.id)));
  });
}

/** Ya hubo ganador, pero se siguen sacando balotas para buscar otro. */
const continueGame = () => act(() => api.continueGame(session));

$('#main-button').addEventListener('click', (event) => {
  if (room.status === 'waiting') act(() => api.startGame(session));
  else if (room.status === 'finished') continueGame();
  else if (!canDraw()) startNewRound();
  else if (event.detail === 0) crank.push(true); // Enter o lector de pantalla: gira sola
});
holdToTurn($('#main-button'));
holdToTurn($('#machine-hit'));
$('#reveal').addEventListener('click', () => { if (!isDrawing) landReveal(); });
$('#check-continue').addEventListener('click', closeCheck);
$('#round-button').addEventListener('click', startNewRound);
$('#winner-continue').addEventListener('click', continueGame);
$('#winner-round').addEventListener('click', startNewRound);
$('#winner-board').addEventListener('click', () => { $('#winner').hidden = true; });

$('#lobby-names').addEventListener('click', async (event) => {
  const player = players.get(event.target.closest('button')?.dataset.player);
  if (!player || !(await ask({
    title: `¿Eliminar a ${player.name}?`,
    text: 'Pierde su cartón. Si fue un error, puede volver a entrar con el código.',
    yes: 'Eliminar',
  }))) return;
  await act(async () => {
    const next = await api.removePlayer(session, player.id);
    playerChanges++;
    players.delete(player.id);
    renderPlayers();
    return next;
  });
});

$('#reset-button').addEventListener('click', async () => {
  if (await ask({
    title: '¿Reiniciar la sala?',
    text: 'Salen todos los jugadores y se borran las balotas cantadas. El código y el QR siguen iguales.',
    yes: 'Reiniciar sala',
  })) act(() => api.resetRoom(session));
});

$('#close-button').addEventListener('click', async () => {
  if (await ask({
    title: '¿Cerrar la sala?',
    text: 'La partida termina para todos y el código deja de funcionar.',
    yes: 'Cerrar sala',
  })) act(() => api.closeRoom(session));
});

$('#sound-button').addEventListener('click', () => { sound.toggleSound(); renderSound(); });

$('#fullscreen-button').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
});

const canDraw = () =>
  room?.status === 'playing' && room.called_numbers.length < TOTAL_BALLS;

// Mantener ESPACIO gira la perilla. Si el foco llegó a otro botón con el teclado
// (Tab), ahí ESPACIO sigue siendo "pulsar ese botón".
function isCrankKey(event) {
  if (event.code !== 'Space' || $('#confirm').open || room?.status !== 'playing') return false;
  const focused = document.activeElement?.closest('button, a, input');
  return !focused || focused.id === 'main-button';
}
document.addEventListener('keydown', (event) => {
  if (!isCrankKey(event)) return;
  event.preventDefault();
  if (event.repeat) return;
  if (isVerdictOpen) closeCheck();
  else if (reveal && !isDrawing) landReveal(); // cierra la balota grande
  else crank.push(true);
});
document.addEventListener('keyup', (event) => {
  if (event.code === 'Space') crank?.push(false);
  if (isCrankKey(event)) event.preventDefault();
});
// Tras un clic o toque, el botón suelta el foco para no capturar ESPACIO.
document.addEventListener('click', (event) => {
  if (event.detail > 0) event.target.closest('button')?.blur();
});

/** Confirmación propia: confirm() sacaría al navegador de pantalla completa. */
function ask({ title, text, yes }) {
  const dialog = $('#confirm');
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  $('#confirm-yes').textContent = yes;
  dialog.returnValue = 'no';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
  });
}

// ------------------------------------------------------------------- Dibujo

/** Crea las 75 casillas una sola vez; después solo cambian de clase. */
function buildBoard() {
  for (const [row, letter] of LETTERS.entries()) {
    const head = el('span', 'board-letter', letter);
    head.dataset.letter = letter;
    $('#board').append(head);
    for (let i = 1; i <= 15; i++) {
      const number = row * 15 + i;
      const cell = el('span', 'board-cell', String(number));
      cell.dataset.letter = letter;
      cell.dataset.number = number;
      $('#board').append(cell);
    }
  }
}

function render() {
  const called = room.called_numbers;
  const isWaiting = room.status === 'waiting';

  $('#host').dataset.status = room.status;
  $('#lobby').hidden = !isWaiting;
  $('#live').hidden = isWaiting;
  $('#strip-join').hidden = isWaiting;

  machine.setBalls(remainingNumbers(called));

  const isCalled = new Set(called);
  for (const cell of $('#board').querySelectorAll('.board-cell')) {
    const number = Number(cell.dataset.number);
    cell.classList.toggle('is-called', isCalled.has(number));
    cell.classList.toggle('is-current', number === room.current_number);
  }
  $('#board').setAttribute('aria-label',
    called.length ? `Números cantados: ${called.map(callName).join(', ')}` : 'Aún no sale ninguna balota');

  // Historial: la última primero. Mientras la balota grande está en pantalla, su
  // lugar se guarda vacío para que aterrice ahí.
  $('#history').replaceChildren(
    ...called.slice(-5).reverse().map((number) => {
      const item = el('li');
      item.append(ballElement(number), el('span', 'history-name', callName(number)));
      return item;
    }),
  );
  $('#history').classList.toggle('is-landing', Boolean(reveal));
  $('#counter').textContent = called.length;

  roomPicker.set(room.win_patterns);
  if (!isWaiting) roomPicker.ways.stop();
  else if (!isBusy) roomPicker.ways.show(room.win_patterns);
  $('#strip-patterns').textContent = `Gana: ${describePatterns(room.win_patterns)}`;
  $('#strip-winners').textContent = describeWinners(room.winners ?? []);

  renderPlayers();
  renderControls();
  renderCheck();
  renderWinner();
}

function renderControls() {
  const isWaiting = room.status === 'waiting';
  const isOut = room.called_numbers.length === TOTAL_BALLS;
  const main = $('#main-button');

  const isFinished = room.status === 'finished';
  $('#main-label').textContent = isWaiting ? 'Iniciar partida'
    : isFinished ? 'Seguir jugando'
    : isOut && !isDrawing ? 'Nueva ronda'
    : 'Girar la perilla';
  main.disabled = isBusy || isDrawing || room.status === 'checking';

  $('#crank').classList.toggle('is-ready', canDraw() && !isDrawing);

  const hint = $('#stage-hint');
  hint.classList.toggle('is-final', isOut && room.status === 'playing');
  if (isWaiting) {
    hint.textContent = players.size ? `${countPlayers()} en la sala. Inicia cuando estén todos.`
      : 'Inicia cuando todos tengan su cartón.';
  }
  else if (isFinished) hint.textContent = 'Sigan con las mismas balotas o empiecen otra ronda.';
  else if (isDrawing) hint.textContent = 'Ya viene la balota…';
  else if (isOut) hint.textContent = '¡Salieron las 75 balotas! Quien tenga bingo todavía puede cantarlo.';
  else {
    const turn = TURNS_NEEDED === 1 ? 'Gira la perilla' : `Dale ${TURNS_NEEDED} vueltas a la perilla`;
    hint.textContent = `${turn} o mantén presionado ${OTHER_CONTROL}.`;
  }

  // "Nueva ronda" no se repite cuando ya es el botón principal.
  $('#round-button').hidden = isWaiting || !(canDraw() || isFinished);
  // Cerrar la sala en plena partida sería un accidente caro: primero hay que terminarla.
  $('#close-button').hidden = ['playing', 'checking'].includes(room.status);
  for (const id of ['#round-button', '#reset-button', '#close-button', '#winner-round', '#winner-continue']) {
    $(id).disabled = isBusy || isDrawing;
  }
}

const countPlayers = () => (players.size === 1 ? '1 jugador' : `${players.size} jugadores`);

function renderPlayers() {
  $('#lobby-count').textContent = players.size ? `${countPlayers()} en la sala` : 'Todavía no entra nadie';
  $('#strip-count').textContent = countPlayers();
  if (room?.status === 'waiting') renderControls(); // también dice cuántos hay

  // Solo se agregan o quitan los que cambian: así cada nombre aparece animado una vez.
  const list = $('#lobby-names');
  const present = new Map([...list.children].map((item) => [item.dataset.id, item]));
  for (const [id, item] of present) if (!players.has(id)) item.remove();
  for (const player of players.values()) {
    const table = room ? tableNumber(tableSeed(room), player.card) : null;
    if (present.has(player.id)) {
      $('small', present.get(player.id)).textContent = table ?? '';
      continue;
    }
    const item = el('li');
    item.dataset.id = player.id;
    const remove = el('button', 'remove');
    remove.type = 'button';
    remove.dataset.player = player.id;
    remove.setAttribute('aria-label', `Eliminar a ${player.name}`);
    item.append(el('span', '', player.name), el('small', '', table ? String(table) : ''), remove);
    list.append(item);
  }
}

function renderSound() {
  const isOn = sound.isSoundOn();
  $('#sound-button').setAttribute('aria-pressed', isOn);
  $('#sound-button span').textContent = isOn ? 'Sonido' : 'Sin sonido';
}

// ------------------------------------------------- Verificación de un bingo

/**
 * Muestra el cartón de quien cantó y revisa su figura casilla por casilla.
 * El veredicto lo da el servidor (resolve_claim); aquí se calcula la misma regla
 * solo para saber qué casillas mostrar.
 */
async function renderCheck() {
  if (room.status === 'finished') return closeCheck();
  if (room.status !== 'checking') {
    if (!isVerdictOpen) closeCheck();
    return;
  }
  const { claim } = room;
  if (checkShown === claim.id) return;
  checkShown = claim.id;
  isVerdictOpen = false;
  setTurned(0);
  hideReveal();
  const isStale = () => checkShown !== claim.id || room?.status !== 'checking';

  const claimant = players.get(claim.player_id)
    ?? (await api.fetchPlayer(claim.player_id).catch(() => null));
  if (isStale()) return;
  if (!claimant) return resolveClaim(isStale); // se salió de la sala

  const called = room.called_numbers;
  const figure = claimedFigure(claimant.card, claim, called, room.win_patterns);
  if (!figure) return resolveClaim(isStale);
  const { missing } = figure;

  const numbers = claimant.card.flat();
  const cells = numbers.map((number) => {
    const cell = el('span', '', number === FREE ? 'FREE' : String(number));
    if (number === FREE || claim.marks.includes(number)) cell.classList.add('is-marked');
    return cell;
  });
  $('#check-card').replaceChildren(...cells);
  $('#check-name').textContent = claim.name;
  $('#check-detail').textContent = 'Revisemos si salieron todas sus balotas.';
  $('#check-verdict').textContent = '';
  $('#check').dataset.result = 'pending';
  $('#check-continue').hidden = true;
  $('#check').hidden = false;
  sound.playClaim();
  await pause(1600);

  // Una línea se revisa con calma; un cartón lleno, más rápido.
  const stepTime = figure.cells.length > 5 ? 190 : 620;
  for (const index of figure.cells) {
    if (isStale()) return;
    const number = numbers[index];
    const isCalled = !missing.includes(number);
    cells[index].classList.add(isCalled ? 'is-right' : 'is-wrong');
    if (number !== FREE) {
      $('#check-detail').textContent = `${callName(number)} ${isCalled ? 'sí salió' : 'no ha salido'}`;
    }
    sound.playCheck(isCalled);
    await pause(stepTime);
  }
  await pause(500);
  if (isStale()) return;

  if (missing.length) {
    isVerdictOpen = true; // el aviso se queda aunque la sala vuelva a 'playing'
    $('#check').dataset.result = 'invalid';
    $('#check-verdict').textContent = 'Todavía no es bingo';
    $('#check-detail').textContent =
      `${describeMissing(missing)}. El juego sigue para todos, también para ${claim.name}.`;
  } else {
    $('#check').dataset.result = 'valid';
    $('#check-verdict').textContent = '¡Bingo confirmado!';
    $('#check-detail').textContent = 'Todas sus balotas salieron.';
    sound.playReveal();
    await pause(1500);
  }
  await resolveClaim(isStale);
  $('#check-continue').hidden = !isVerdictOpen;
}

/** Pide el veredicto. Sin red insiste: la partida está en pausa hasta tenerlo. */
async function resolveClaim(isStale) {
  while (!isStale()) {
    try {
      return applyRoom(await api.resolveClaim(session));
    } catch (error) {
      if (error.code !== 'NETWORK') return handleError(error);
      toast(`${error.message} Reintentando…`, { error: true });
      await pause(3000);
    }
  }
}

function closeCheck() {
  isVerdictOpen = false;
  $('#check').hidden = true;
}

// ------------------------------------------------------------------ Ganador

async function renderWinner() {
  if (room.status !== 'finished' || !room.winner_id) {
    $('#winner').hidden = true;
    return;
  }
  const bingo = room.claim?.id ?? room.round;
  if (winnerShown === bingo) return; // ya se celebró; el host pudo cerrarlo
  winnerShown = bingo;

  const winner = players.get(room.winner_id)
    ?? (await api.fetchPlayer(room.winner_id).catch(() => null));
  if (!room || room.status !== 'finished') return;
  hideReveal();

  $('#winner-name').textContent = winner?.name ?? 'Tenemos ganador';
  const called = new Set(room.called_numbers);
  const hits = room.claim ? confirmedMarks(room.claim, room.called_numbers) : called;
  const win = winner && findWin(winner.card, hits, room.win_patterns);
  const place = room.winners?.length ?? 1;
  const table = winner && tableNumber(tableSeed(room), winner.card);
  $('#winner-detail').textContent =
    `${table ? `Tabla ${table} · ` : ''}${place > 1 ? `${place}.º bingo · ` : ''}${win ? `${PATTERN_LABELS[win.pattern]} en ` : ''}${called.size} balotas`;
  $('#winner-card').replaceChildren(
    ...(winner?.card.flat() ?? []).map((number, index) => {
      const cell = el('span', '', number === FREE ? 'FREE' : String(number));
      if (number === FREE || hits.has(number)) cell.classList.add('is-hit');
      if (win?.cells.includes(index)) cell.classList.add('is-winning');
      return cell;
    }),
  );

  $('#winner').hidden = false;
  sound.playWin();
  confetti($('#winner'), 170);
}

init();
