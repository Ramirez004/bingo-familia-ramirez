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
  const buffer = new Uint32Array(1);
  do crypto.getRandomValues(buffer);
  while (buffer[0] >= limit);
  return buffer[0] % max;
}

/** Fisher-Yates. Devuelve una copia barajada. */
export function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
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

// ------------------------------------------------------------------ Cartones

/**
 * Cartón 5x5 por filas: card[fila][columna]. Cada columna toma 5 números
 * distintos de sus 15 posibles, en orden aleatorio.
 */
export function generateCard() {
  const columns = LETTERS.map((_, c) => {
    const range = Array.from({ length: 15 }, (_, i) => c * 15 + i + 1);
    return shuffle(range).slice(0, 5);
  });
  const card = Array.from({ length: 5 }, (_, r) => columns.map((column) => column[r]));
  card[2][2] = FREE;
  return card;
}

/** Cartones para varios jugadores a la vez, todos distintos entre sí. */
export function generateUniqueCards(playerIds) {
  const used = new Set();
  const cards = {};
  for (const id of playerIds) {
    let card, key;
    do {
      card = generateCard();
      key = JSON.stringify(card);
    } while (used.has(key));
    used.add(key);
    cards[id] = card;
  }
  return cards;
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
