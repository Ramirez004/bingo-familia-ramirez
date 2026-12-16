// ============================================================================
// SONIDO · sintetizado con Web Audio, sin archivos
// ============================================================================

import { store } from './ui.js';

let context = null;
let enabled = store.get('sound') ?? true;
let lastRattle = 0;

export const isSoundOn = () => enabled;

export function toggleSound() {
  enabled = !enabled;
  store.set('sound', enabled);
  if (!enabled) context?.suspend(); // corta también lo que ya estaba programado
  return enabled;
}

/** El navegador solo deja crear audio tras un gesto: se crea al primer uso. */
function audio() {
  if (!enabled) return null;
  context ??= new AudioContext();
  if (context.state === 'suspended') context.resume();
  return context;
}

/** Una nota con ataque corto y caída exponencial. */
function tone({ from, to = from, at = 0, length = 0.2, type = 'sine', volume = 0.2 }) {
  const ctx = audio();
  if (!ctx) return;
  const start = ctx.currentTime + at;
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(from, start);
  oscillator.frequency.exponentialRampToValueAtTime(to, start + length);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  oscillator.connect(gain).connect(ctx.destination);
  oscillator.start(start);
  oscillator.stop(start + length + 0.02);
}

/** Un golpe de cascabel: varios parciales agudos y desafinados entre sí. */
function sleighBell(at, volume) {
  for (const partial of [3950, 5210, 6480]) {
    tone({ from: partial * (0.98 + Math.random() * 0.04), at, length: 0.13, volume: volume * 0.5 });
  }
}

// --------------------------------------------------------------- La balotera

/** Diente del engranaje de la perilla. */
export const playNotch = () => tone({ from: 190, to: 90, length: 0.05, type: 'square', volume: 0.06 });

/** Golpeteo de balotas. Se llama en cada cuadro; `level` va de 0 a 1. */
export function rattle(level) {
  const now = performance.now();
  if (now - lastRattle < 40 || Math.random() > level) return;
  lastRattle = now;
  const pitch = 700 + Math.random() * 1500;
  tone({ from: pitch, to: pitch * 0.6, length: 0.045, type: 'triangle', volume: 0.04 + Math.random() * 0.07 });
}

/** Cascabeles que se aceleran mientras se espera la balota. */
export function playSuspense(seconds) {
  let at = 0;
  while (at < seconds) {
    const progress = at / seconds;
    sleighBell(at, 0.04 + progress * 0.08);
    at += 0.14 - progress * 0.06;
  }
}

/** La balota sube por el tubo. */
export const playRise = () => tone({ from: 220, to: 1100, length: 0.22, volume: 0.12 });

/** La balota queda a la vista. */
export function playReveal() {
  tone({ from: 784, length: 0.35, type: 'triangle', volume: 0.22 });
  tone({ from: 1175, at: 0.11, length: 0.55, type: 'triangle', volume: 0.22 });
  sleighBell(0.11, 0.1);
}

// ------------------------------------------------------------ La verificación

/** Alguien cantó bingo: dos campanazos de atención. */
export function playClaim() {
  for (const at of [0, 0.28]) {
    tone({ from: 988, at, length: 0.5, type: 'triangle', volume: 0.24 });
    tone({ from: 1976, at, length: 0.3, volume: 0.08 });
  }
}

/** Resultado de una casilla. */
export function playCheck(isCalled) {
  if (isCalled) tone({ from: 880, to: 1320, length: 0.16, type: 'triangle', volume: 0.18 });
  else tone({ from: 220, to: 110, length: 0.4, type: 'sawtooth', volume: 0.12 });
}

/** Bingo confirmado: el coro de Jingle Bells (1857, dominio público). */
export function playWin() {
  const [C, D, E, G] = [523, 587, 659, 784];
  const beat = 0.19;
  const melody = [
    [E, 1], [E, 1], [E, 2], [E, 1], [E, 1], [E, 2],
    [E, 1], [G, 1], [C, 1.5], [D, 0.5], [E, 4],
  ];
  let at = 0;
  for (const [note, beats] of melody) {
    const length = Math.max(0.2, beats * beat);
    tone({ from: note, at, length, type: 'triangle', volume: 0.22 });
    tone({ from: note * 2, at, length: length * 0.7, volume: 0.07 });
    for (let i = 0; i < beats; i++) sleighBell(at + i * beat, 0.08);
    at += beats * beat;
  }
}
