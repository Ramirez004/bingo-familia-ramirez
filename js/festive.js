// ============================================================================
// ADORNOS · guirnalda de luces y nieve. Solo decoración: nada del juego depende
// de este archivo.
// ============================================================================

import { LETTERS } from './bingo.js';
import { el, prefersReducedMotion } from './ui.js';

const SVG = 'http://www.w3.org/2000/svg';

/**
 * Cuelga una guirnalda a lo ancho de `container`. Los bombillos usan los cinco
 * colores de las balotas, en el orden B-I-N-G-O. Se rehace si cambia el ancho.
 */
export function hangLights(container) {
  const draw = () => {
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (!width || !height) return;

    const swags = Math.max(2, Math.round(width / (height * 5.2)));
    const span = width / swags;
    const sag = height * 0.52;
    const perSwag = Math.max(3, Math.round(span / (height * 0.95)));

    // Cada tramo es una parábola entre dos puntos de apoyo.
    let wire = 'M0 0';
    const bulbs = [];
    for (let s = 0; s < swags; s++) {
      const left = s * span;
      wire += ` Q${left + span / 2} ${sag * 2} ${left + span} 0`;
      for (let b = 0; b < perSwag; b++) {
        const t = (b + 0.5) / perSwag;
        const index = s * perSwag + b;
        const bulb = el('i', 'bulb');
        bulb.dataset.letter = LETTERS[index % 5];
        bulb.style.left = `${left + span * t}px`;
        bulb.style.top = `${sag * 4 * t * (1 - t)}px`;
        bulb.style.rotate = `${(t - 0.5) * 28}deg`;
        bulb.style.animationDelay = `${-(index % 3) * 0.8}s`;
        bulbs.push(bulb);
      }
    }

    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', wire);
    svg.append(path);
    container.replaceChildren(svg, ...bulbs);
  };
  new ResizeObserver(draw).observe(container);
}

/** Nieve que cae dentro de `container`, animada solo con transform. */
export function startSnow(container, count) {
  if (prefersReducedMotion()) return;
  for (let i = 0; i < count; i++) {
    const depth = Math.random(); // 0 = lejos, 1 = cerca
    const flake = el('i', 'flake');
    flake.style.left = `${Math.random() * 100}%`;
    flake.style.setProperty('--size', `${(3 + depth * 6).toFixed(1)}px`);
    flake.style.setProperty('--drift', `${((Math.random() - 0.5) * 120).toFixed(0)}px`);
    flake.style.opacity = (0.35 + depth * 0.5).toFixed(2);
    const duration = 16 - depth * 8;
    flake.style.animationDuration = `${duration.toFixed(1)}s`;
    flake.style.animationDelay = `${(-Math.random() * duration).toFixed(1)}s`;
    container.append(flake);
  }
}
