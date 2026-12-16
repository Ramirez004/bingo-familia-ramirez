// ============================================================================
// PIEZAS DE PANTALLA COMPARTIDAS · balotas, avisos, confeti, memoria local
// ============================================================================

import { letterOf } from './bingo.js';

export const $ = (selector, root = document) => root.querySelector(selector);

export const prefersReducedMotion = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Crea un elemento. El texto va por textContent: los nombres nunca son HTML. */
export function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = text;
  return node;
}

/** Una balota. El tamaño lo da la variable CSS --s del contenedor. */
export function ballElement(number) {
  const ball = el('div', 'ball');
  ball.dataset.letter = letterOf(number);
  const face = el('span', 'ball-face');
  face.append(el('span', 'ball-letter', letterOf(number)), el('span', 'ball-number', String(number)));
  ball.append(face);
  return ball;
}

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// -------------------------------------------------------------------- Avisos

let toastTimer = 0;

/** Mensaje breve en la parte baja de la pantalla. */
export function toast(message, { error = false } = {}) {
  const box = $('#toast');
  box.textContent = message;
  box.classList.toggle('is-error', error);
  box.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('is-visible'), error ? 6000 : 3500);
}

// ------------------------------------------------------------- Memoria local
// En modo privado estricto localStorage puede fallar: el juego sigue, solo que
// sin recuperar la sesión al recargar.

export const store = {
  get(key) {
    try {
      return JSON.parse(localStorage.getItem(`bingo.${key}`));
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`bingo.${key}`, JSON.stringify(value));
    } catch { /* sin almacenamiento */ }
  },
  remove(key) {
    try {
      localStorage.removeItem(`bingo.${key}`);
    } catch { /* sin almacenamiento */ }
  },
};

// --------------------------------------------------------- Pantalla encendida

/** Evita que el dispositivo se duerma durante el juego (si el navegador deja). */
export function keepScreenOn() {
  if (!('wakeLock' in navigator)) return;
  const request = () => {
    if (!document.hidden) navigator.wakeLock.request('screen').catch(() => {});
  };
  document.addEventListener('visibilitychange', request); // se pierde al ocultar
  request();
}

// ------------------------------------------------------------------- Confeti

const CONFETTI_COLORS = ['#ffffff', '#ffc61a', '#17a650', '#ffffff', '#1f6bff'];

/**
 * Lluvia de confeti solo con transform y opacity (no provoca reflow).
 * Cada papelito se borra al terminar.
 */
export function confetti(container, pieces = 140) {
  if (prefersReducedMotion()) return;
  const { width, height } = container.getBoundingClientRect();
  const random = (min, max) => min + Math.random() * (max - min);

  for (let i = 0; i < pieces; i++) {
    const piece = el('i', 'confetti');
    piece.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
    if (i % 3 === 0) piece.style.borderRadius = '50%';
    container.append(piece);

    // Sale de dos cañones en las esquinas de abajo, sube y cae girando.
    const side = i % 2 ? 1 : -1;
    const startX = side > 0 ? -20 : width + 20;
    const peakX = startX + side * random(0.1, 0.75) * width;
    const endX = peakX + side * random(0, 0.15) * width;
    const spin = () => `rotate3d(${Math.random()}, 1, ${Math.random()}, ${random(360, 1400)}deg)`;

    piece.animate(
      [
        {
          transform: `translate3d(${startX}px, ${height}px, 0) rotate3d(1, 1, 0, 0deg)`,
          opacity: 1,
          easing: 'cubic-bezier(.12,.7,.4,1)',
        },
        {
          transform: `translate3d(${peakX}px, ${random(-0.05, 0.5) * height}px, 0) ${spin()}`,
          opacity: 1,
          offset: 0.3,
          easing: 'cubic-bezier(.4,0,.8,.6)',
        },
        { transform: `translate3d(${endX}px, ${height + 40}px, 0) ${spin()}`, opacity: 1 },
      ],
      { duration: random(2600, 5200), delay: random(0, 700), fill: 'backwards' },
    ).finished.then(() => piece.remove(), () => piece.remove());
  }
}
