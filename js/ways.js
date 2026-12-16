// ============================================================================
// FORMAS DE GANAR · un cartoncito que se llena solo
//
// Muestra, una tras otra, todas las maneras de ganar con las figuras elegidas:
// las 5 filas, las 5 columnas, las 2 diagonales, la X y el cartón lleno. Las
// casillas salen de bingo.js, así que lo que se ve es exactamente la regla.
// ============================================================================

import { LETTERS, PATTERN_LABELS, shuffle, waysToWin } from './bingo.js';
import { el, pause, prefersReducedMotion } from './ui.js';

const DETAILS = {
  row: 'Cualquiera de las 5 filas',
  column: 'Cualquiera de las 5 columnas',
  diagonal: 'Cualquiera de las 2 diagonales',
  x: 'Las 2 diagonales a la vez',
  full: 'Todas las casillas',
};

const CENTER = 12;        // la casilla libre ya viene marcada
const STEP = 130;         // ms entre una marca y la siguiente
const STEP_FULL = 60;     // el cartón lleno tiene 24: va más rápido
const HOLD = 750;         // ms que la figura completa queda en verde
const HOLD_ALONE = 1300;  // si la figura tiene una sola forma, se ve más tiempo
const GAP = 260;          // ms con el cartón vacío antes de la siguiente

export class WaysPreview {
  constructor(root) {
    this.root = root;
    this.patterns = [];
    this.run = 0; // cambia para detener la animación anterior

    const card = el('div', 'ways-card');
    card.setAttribute('aria-hidden', 'true');
    const letters = el('div', 'ways-letters');
    for (const letter of LETTERS) {
      const head = el('span', '', letter);
      head.dataset.letter = letter;
      letters.append(head);
    }
    const grid = el('div', 'ways-grid');
    this.cells = Array.from({ length: 25 }, () => el('i'));
    grid.append(...this.cells);
    card.append(letters, grid);

    this.name = el('strong');
    this.detail = el('span');
    const text = el('p', 'ways-text');
    text.append(this.name, this.detail);
    root.append(card, text);
    this.clear();
  }

  /**
   * Muestra estas figuras en bucle. Con `first` empieza por esa, desde el
   * principio; sin él, si ya se están mostrando las mismas, no interrumpe.
   */
  show(patterns, first = null) {
    const order = Object.keys(PATTERN_LABELS).filter((key) => patterns.includes(key));
    if (!first && this.patterns.join() === order.join()) return;
    this.patterns = order;
    this.play(first ? [first, ...order.filter((key) => key !== first)] : order);
  }

  stop() {
    this.run++;
    this.patterns = [];
  }

  async play(order) {
    const run = ++this.run;
    const isOver = () => run !== this.run;
    while (!isOver()) {
      for (const pattern of order) {
        this.name.textContent = PATTERN_LABELS[pattern];
        this.detail.textContent = DETAILS[pattern];
        for (const cells of waysToWin(pattern)) {
          await this.fill(pattern, cells, isOver);
          if (isOver()) return;
        }
      }
    }
  }

  /** Marca una figura casilla por casilla, la enciende en verde y la borra. */
  async fill(pattern, cells, isOver) {
    this.clear();
    await pause(GAP);
    const isStill = prefersReducedMotion();
    const isFull = pattern === 'full';
    // El lleno se marca en desorden, como pasa de verdad al salir las balotas.
    for (const index of isFull ? shuffle(cells) : cells) {
      if (isOver()) return;
      if (index === CENTER) continue;
      this.cells[index].classList.add('is-marked');
      if (!isStill) await pause(isFull ? STEP_FULL : STEP);
    }
    if (isOver()) return;
    for (const index of cells) this.cells[index].classList.add('is-winning');
    await pause((waysToWin(pattern).length > 1 ? HOLD : HOLD_ALONE) + (isStill ? 1200 : 0));
  }

  clear() {
    this.cells.forEach((cell, index) => { cell.className = index === CENTER ? 'is-marked' : ''; });
  }
}
