// ============================================================================
// REGLAS DEL JUEGO · azar, cartones y figuras ganadoras
// No toca la pantalla ni la red: son funciones puras.
// ============================================================================

export const LETTERS = ['B', 'I', 'N', 'G', 'O'];
export const TOTAL_BALLS = 75;
export const FREE = 0; // el centro del cartón se guarda como 0

export const PATTERN_LABELS = {
  row: 'Línea',
  column: 'Columna',
  diagonal: 'Diagonal',
  x: 'Letra X',
  full: 'Cartón lleno',
};

/** 1-15 → B, 16-30 → I, 31-45 → N, 46-60 → G, 61-75 → O */
export const letterOf = (number) => LETTERS[Math.floor((number - 1) / 15)];

/** 52 → "G-52" */
export const callName = (number) => `${letterOf(number)}-${number}`;

// ---------------------------------------------------------------------- Azar

/**
 * Entero uniforme en [0, max) con crypto.getRandomValues.
 * Descarta los valores del último tramo incompleto; con solo `% max` los
 * números bajos saldrían un poco más que los altos.
 */
export function randomInt(max) {
  const limit = Math.floor(2 ** 32 / max) * max;
  let value;
  do value = nextRandom();
  while (value >= limit);
  return value % max;
}

// crypto es lento de a un número: se piden de a 512.
const pool = new Uint32Array(512);
let unused = 0;
function nextRandom() {
  if (!unused) {
    crypto.getRandomValues(pool);
    unused = pool.length;
  }
  return pool[--unused];
}

/** Fisher-Yates. Devuelve una copia barajada. */
export function shuffle(items, random = randomInt) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** Token secreto de 64 caracteres hexadecimales (256 bits). */
export function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// ------------------------------------------------------------------- Balotas

/** Números del 1 al 75 que aún no han salido. */
export function remainingNumbers(called) {
  const gone = new Set(called);
  const remaining = [];
  for (let n = 1; n <= TOTAL_BALLS; n++) if (!gone.has(n)) remaining.push(n);
  return remaining;
}

// ------------------------------------------------------------ Tablas numeradas
//
// Cada ronda tiene sus tablas n.º 1, 2, 3… Salen de una semilla (la sala y la
// ronda), así que todos los celulares ven las mismas sin guardarlas en el servidor.
//
// Van en tríos que se reparten los 75 números: dos tablas del mismo trío no tienen
// ningún número en común, y en total cada número está en la misma cantidad de
// tablas. Así ninguna es mejor que otra.

const MIN_TABLES = 120; // las que se ofrecen siempre (múltiplo de 3: van en tríos)
const SPARE_TABLES = 60; // libres que quedan como mínimo, aunque llegue mucha gente
const MAX_TABLES = 360;  // alcanza para los 300 jugadores que caben en una sala

/** Cuántas tablas se ofrecen: siempre sobran, para que el último también escoja. */
export const tableCount = (players) =>
  Math.min(MAX_TABLES, Math.max(MIN_TABLES, Math.ceil((players + SPARE_TABLES) / 12) * 12));

export const tableSeed = (room) => `${room.id}:${room.round}`;

const known = new Map(); // semilla → { cards, numberOf }

/** Todas las tablas de una semilla. Cada una es 5x5 por filas: card[fila][columna]. */
function deck(seed) {
  if (known.has(seed)) return known.get(seed);
  const random = seededRandom(seed);
  const cards = [];
  while (cards.length < MAX_TABLES) {
    const columns = LETTERS.map((_, c) =>
      shuffle(Array.from({ length: 15 }, (_, i) => c * 15 + i + 1), random));
    for (const start of [0, 5, 10]) {
      const card = Array.from({ length: 5 }, (_, r) => columns.map((column) => column[start + r]));
      card[2][2] = FREE;
      cards.push(card);
    }
  }
  const result = { cards, numberOf: new Map(cards.map((card, i) => [JSON.stringify(card), i + 1])) };
  known.clear(); // solo interesa la ronda actual
  known.set(seed, result);
  return result;
}

/** Las primeras `count` tablas: la n.º 1 está en la posición 0. */
export const tables = (seed, count) => deck(seed).cards.slice(0, count);

/** Qué número de tabla es este cartón, o null si no es de esta ronda. */
export const tableNumber = (seed, card) => deck(seed).numberOf.get(JSON.stringify(card)) ?? null;

/** Reparte al azar tablas distintas: { id: cartón }. */
export function dealTables(seed, playerIds) {
  const free = shuffle(tables(seed, tableCount(playerIds.length)));
  return Object.fromEntries(playerIds.map((id, i) => [id, free[i]]));
}

/** Azar repetible: la misma semilla da siempre la misma secuencia (xmur3 + sfc32). */
function seededRandom(seed) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  const mix = () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
  let [a, b, c, d] = [mix(), mix(), mix(), mix()];
  return (max) => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return Math.floor(((t >>> 0) / 2 ** 32) * max);
  };
}

// --------------------------------------------------------- Figuras ganadoras

const cell = (r, c) => r * 5 + c;
const FIVE = [0, 1, 2, 3, 4];

/** Todas las figuras posibles, como listas de casillas 0-24. */
const FIGURES = [
  { pattern: 'full', cells: Array.from({ length: 25 }, (_, i) => i) },
  ...FIVE.map((r) => ({ pattern: 'row', cells: FIVE.map((c) => cell(r, c)) })),
  ...FIVE.map((c) => ({ pattern: 'column', cells: FIVE.map((r) => cell(r, c)) })),
  // Las dos diagonales; la casilla del centro es de ambas.
  { pattern: 'x', cells: [0, 6, 12, 18, 24, 4, 8, 16, 20] },
  { pattern: 'diagonal', cells: FIVE.map((i) => cell(i, i)) },
  { pattern: 'diagonal', cells: FIVE.map((i) => cell(i, 4 - i)) },
];

/** Las formas de completar una figura: 'row' → 5 listas de casillas. */
export const waysToWin = (pattern) =>
  FIGURES.filter((figure) => figure.pattern === pattern).map((figure) => figure.cells);

/**
 * Qué figuras quedan elegidas al tocar una. Siempre queda al menos una.
 * Dos parejas no van juntas, porque la segunda siempre se completa antes:
 * "cartón lleno" con cualquier otra, y "letra X" con "diagonal".
 */
export function togglePattern(selected, key) {
  if (key === 'full') return ['full'];
  const rival = { x: 'diagonal', diagonal: 'x' }[key];
  const others = selected.filter((item) => ![key, rival, 'full'].includes(item));
  const next = selected.includes(key) ? others : [...others, key];
  return next.length ? next : [key];
}

/**
 * Primera figura completa del cartón, o null.
 * `hits` es un Set con los números que cuentan (marcados y/o cantados).
 * La misma regla está en schema.sql (winning_pattern): allá es la que decide.
 */
export function findWin(card, hits, patterns) {
  const numbers = card.flat();
  const isHit = (i) => numbers[i] === FREE || hits.has(numbers[i]);
  return (
    FIGURES.find(({ pattern, cells }) => patterns.includes(pattern) && cells.every(isHit)) ?? null
  );
}

// ---------------------------------------------------------- Un solo ganador

/**
 * Elige la próxima balota. Es al azar, con una condición: que no ganen dos casi a
 * la vez. Se baraja un orden completo para todas las que faltan; si en ese orden
 * el siguiente ganador no le saca `gap` balotas de ventaja a los demás, se
 * descarta y se baraja otro. De los que sirven, se usa la primera balota.
 *
 * Todos los órdenes válidos siguen siendo igual de probables y ninguna tabla tiene
 * preferencia. Con gap = 0 es un sorteo sin condiciones.
 *
 * `cards` son las tablas que todavía pueden ganar (sin las que ya ganaron).
 */
export function pickNumber({ called, cards, patterns, gap }) {
  const remaining = remainingNumbers(called);
  const lines = cards.map((card) => {
    const numbers = card.flat();
    return patterns.flatMap(waysToWin).map((cells) => cells.map((i) => numbers[i]).filter((n) => n !== FREE));
  });
  for (let margin = gap; margin > 0; margin--) {
    for (let attempt = 0; attempt < 150; attempt++) {
      const order = shuffle(remaining);
      if (hasLoneWinner([...called, ...order], called.length, lines, margin)) return order[0];
    }
  }
  return remaining[randomInt(remaining.length)];
}

/** En este orden, ¿el próximo en completar le saca `margin` balotas a los demás? */
function hasLoneWinner(order, past, lines, margin) {
  const turn = new Uint8Array(TOTAL_BALLS + 1);
  order.forEach((number, i) => { turn[number] = i + 1; });

  let previous = -Infinity; // la última que ya se completó y aún no ha cantado
  let first = Infinity;
  let second = Infinity;
  for (const ways of lines) {
    let end = Infinity; // turno en que esta tabla completa su primera figura
    for (const numbers of ways) {
      let last = 0;
      for (const number of numbers) if (turn[number] > last) last = turn[number];
      if (last < end) end = last;
    }
    if (end <= past) previous = Math.max(previous, end);
    else if (end < first) [first, second] = [end, first];
    else if (end < second) second = end;
  }
  if (first === Infinity) return true; // ya todas completaron
  return second - first >= margin && first - previous >= margin;
}

/**
 * Números que valen en un bingo cantado: los que el jugador marcó Y ya salieron.
 * `claim` es rooms.claim.
 */
export const confirmedMarks = (claim, called) =>
  new Set(claim.marks.filter((number) => called.includes(number)));

/**
 * Figura que se muestra al verificar: de las que el jugador marcó completas, la
 * que tiene menos balotas sin salir. Si es un bingo de verdad, no le falta ninguna.
 * Devuelve { pattern, cells, missing } con los números que faltan.
 */
export function claimedFigure(card, claim, called, patterns) {
  const numbers = card.flat();
  const isMarked = (i) => numbers[i] === FREE || claim.marks.includes(numbers[i]);
  return FIGURES
    .filter(({ pattern, cells }) => patterns.includes(pattern) && cells.every(isMarked))
    .map((figure) => ({
      ...figure,
      missing: figure.cells.map((i) => numbers[i]).filter((n) => n !== FREE && !called.includes(n)),
    }))
    .sort((a, b) => a.missing.length - b.missing.length)[0] ?? null;
}

const joinWith = (words, last) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} ${last} ${words.at(-1)}`;

/** ['row','column','diagonal'] → "línea, columna o diagonal" */
export const describePatterns = (patterns) =>
  joinWith(
    Object.keys(PATTERN_LABELS)
      .filter((key) => patterns.includes(key))
      .map((key) => PATTERN_LABELS[key][0].toLowerCase() + PATTERN_LABELS[key].slice(1)),
    'o',
  );

/** [5, 20] → "No han salido B-5 e I-20". Si son muchas, solo la cantidad. */
export function describeMissing(numbers) {
  if (numbers.length > 5) return `No han salido ${numbers.length} de las marcadas`;
  const names = joinWith(numbers.map(callName), letterOf(numbers.at(-1)) === 'I' ? 'e' : 'y');
  return `${numbers.length === 1 ? 'No ha salido' : 'No han salido'} ${names}`;
}

/** [{ name: 'Ana' }, { name: 'Luis' }] → "Ya ganaron Ana y Luis". Si son muchos, la cantidad. */
export function describeWinners(winners) {
  if (!winners.length) return '';
  if (winners.length > 3) return `Ya ganaron ${winners.length} jugadores`;
  const names = winners.map((winner) => winner.name);
  const last = /^h?i(?!e)/i.test(names.at(-1)) ? 'e' : 'y';
  return `${names.length === 1 ? 'Ya ganó' : 'Ya ganaron'} ${joinWith(names, last)}`;
}
