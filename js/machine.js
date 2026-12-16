// ============================================================================
// BALOTERA · bola de nieve con física 3D propia
//
// La esfera contiene exactamente las balotas que faltan por salir, y nieve. Las
// posiciones se calculan aquí, en una esfera de radio 1 (x → derecha, y → abajo,
// z → hacia ti). Quién las dibuja es aparte:
//
//   · FlatView (abajo): con CSS. Aparece de inmediato y funciona en todas partes.
//   · SceneView (machine3d.js): modelo 3D con WebGL. Se carga en segundo plano y
//     reemplaza a la anterior cuando está lista. Si el dispositivo no puede con
//     ella, o no hay internet para bajarla, se queda la primera.
//
// No se mueve sola: drive(velocidad) la conecta con la perilla (crank.js). Con
// la perilla quieta, balotas y nieve se asientan y la simulación se duerme.
//
// Nota: aquí Math.random solo mueve las balotas. El número ganador NO depende
// de esta simulación: lo elige host.js con crypto.getRandomValues.
// ============================================================================

import { ballElement, el, prefersReducedMotion } from './ui.js';

const BALL_RADIUS = 0.128;          // relativo al radio interior de la esfera
const WALL = 1 - BALL_RADIUS;       // hasta dónde llega el centro de una balota
const STEP = 1 / 120;               // paso fijo de la simulación, en segundos
const GRAVITY = 5.2;
const MAX_SPEED = 7;

const MAX_SPIN = 6;                 // giro de la esfera con la perilla a fondo
const MAX_JET = 34;                 // aire a presión con la perilla a fondo
const SUSPENSE_JET = 10;            // burbujeo mientras se espera la balota

const CATCH_TIME = 0.35;            // s hasta la boca del tubo
const RISE_TIME = 0.55;             // s subiendo por el tubo
const FLAKES = 42;

const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));

export class BallMachine {
  /** @param parts  { space, machine, globe, layer, tube, crank, hit }: los elementos de host.html */
  constructor(parts) {
    this.view = new FlatView(parts);
    this.balls = new Map(); // número → balota
    this.flakes = [];
    this.spin = 0;
    this.jet = 0;
    this.targetSpin = 0;
    this.catch = null;      // balota que está saliendo
    this.restTime = 0;      // s que lleva sin que nadie la mueva
    this.isStill = prefersReducedMotion();
    this.lastTime = 0;
    this.backlog = 0;

    if (!this.isStill) this.addFlakes();
    new ResizeObserver(() => this.measure()).observe(parts.space);
    this.measure();
    requestAnimationFrame((time) => this.frame(time));
    this.loadScene(parts);
  }

  measure() {
    this.view.measure();
    this.draw();
  }

  /** Cambia el dibujo por el modelo 3D. Si algo falla, no se nota: sigue el de CSS. */
  async loadScene(parts) {
    const flat = this.view;
    try {
      const { SceneView } = await import('./machine3d.js');
      const scene = await SceneView.create(parts, {
        // Muy lento, o el navegador le quitó la GPU: vuelve el dibujo con CSS.
        onGiveUp: () => { if (this.view === scene) this.setView(flat); },
      });
      this.setView(scene);
    } catch (error) {
      console.info('La balotera 3D no está disponible; se usa la sencilla.', error);
    }
  }

  setView(view) {
    this.view.leave();
    this.view = view;
    for (const ball of this.balls.values()) view.add(ball);
    for (const flake of this.flakes) view.addFlake(flake);
    view.enter();
    view.turnCrank(this.crankAngle ?? 0);
    this.restTime = 0;
    this.measure();
  }

  /** Ángulo de la perilla, en radianes (positivo = sentido del reloj). */
  turnCrank(angle) {
    this.crankAngle = angle;
    this.view.turnCrank(angle);
  }

  /** Conecta la perilla: `speed` en rad/s. */
  drive(speed) {
    this.targetSpin = clamp(speed * 0.72, MAX_SPIN);
    if (speed !== 0) this.restTime = 0;
  }

  /** Deja en la esfera exactamente estos números. */
  setBalls(numbers) {
    const wanted = new Set(numbers);
    for (const [number, ball] of this.balls) {
      if (!wanted.has(number)) {
        this.view.remove(ball);
        this.balls.delete(number);
      }
    }
    for (const number of wanted) {
      if (this.balls.has(number)) continue;
      this.add(number);
      this.restTime = 0; // que caiga y se acomode
    }

    if (this.isStill) {
      for (let i = 0; i < 240; i++) this.simulate();
      this.draw();
    }
  }

  add(number) {
    const ball = { number, ...randomPoint(WALL), vx: 0, vy: 0, vz: 0, angle: Math.random() * 360 };
    this.balls.set(number, ball);
    this.view.add(ball);
  }

  addFlakes() {
    for (let i = 0; i < FLAKES; i++) {
      const flake = {
        ...randomPoint(0.95), vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0,
        size: 0.010 + Math.random() * 0.014,
        weight: 0.6 + Math.random() * 0.8,  // qué tan rápido cae
        swirl: 0.25 + Math.random() * 0.75, // cuánto la arrastra el giro
      };
      this.flakes.push(flake);
      this.view.addFlake(flake);
    }
  }

  /**
   * Espera `delay` segundos, atrapa la balota `number` y la sube por el tubo.
   * Resuelve con su posición en pantalla (como un DOMRect) justo al salir.
   */
  extract(number, { delay, onRise } = {}) {
    if (!this.balls.has(number)) this.add(number);
    const ball = this.balls.get(number);
    if (this.isStill) {
      return new Promise((resolve) => {
        setTimeout(() => {
          onRise?.();
          const rect = this.view.rectOf({ x: 0, y: this.view.tubeTop, z: 0 });
          this.remove(number);
          resolve(rect);
        }, delay * 1000);
      });
    }
    this.restTime = 0;
    return new Promise((resolve) => {
      this.catch = { ball, time: 0, delay, from: null, onRise, resolve };
    });
  }

  /** Suspende la salida si la balota aún no ha sido atrapada (resuelve con null). */
  cancelExtract() {
    if (!this.catch || this.catch.from) return;
    const { resolve } = this.catch;
    this.catch = null;
    resolve(null);
  }

  remove(number) {
    if (this.balls.has(number)) this.view.remove(this.balls.get(number));
    this.balls.delete(number);
  }

  // ------------------------------------------------------------------- Bucle

  frame(time) {
    requestAnimationFrame((next) => this.frame(next));
    const real = (time - this.lastTime) / 1000;
    // Máximo 50 ms por cuadro: al volver de otra pestaña no hay un salto enorme.
    const elapsed = Math.min(real, 0.05);
    this.lastTime = time;
    if (this.isStill) return;

    // Dormida: todo está asentado y nadie gira la perilla. No gasta batería.
    if (this.restTime > 6) {
      if (this.view.needsDraw) this.view.draw(this, elapsed); // p. ej. se movió la cámara
      return;
    }

    this.backlog += elapsed;
    while (this.backlog >= STEP) {
      this.simulate();
      this.backlog -= STEP;
    }
    if (this.targetSpin === 0 && !this.catch) this.restTime += elapsed;
    for (const flake of this.flakes) this.moveFlake(flake, elapsed);
    // La balota que sale sí va con el reloj: en un celular lento no se demora más.
    if (this.catch) this.moveCaught(real);
    this.draw(elapsed);
  }

  simulate() {
    const targetJet = Math.max(
      (Math.abs(this.targetSpin) / MAX_SPIN) * MAX_JET,
      this.catch && !this.catch.from ? SUSPENSE_JET : 0,
    );
    this.spin += (this.targetSpin - this.spin) * STEP * 6;
    this.jet += (targetJet - this.jet) * STEP * 5;

    const balls = [...this.balls.values()].filter((ball) => !ball.isCaught);
    for (const ball of balls) this.moveBall(ball);
    for (let i = 0; i < balls.length; i++) {
      for (let j = i + 1; j < balls.length; j++) collide(balls[i], balls[j]);
    }
  }

  moveBall(ball) {
    // Chorro de aire desde el fondo: fuerte en el centro, nulo arriba.
    const fromAxis = ball.x * ball.x + ball.z * ball.z;
    const lift = this.jet * Math.exp(-fromAxis * 5) * Math.max(0, ball.y + 0.75);
    const shake = this.jet * 0.35;

    ball.vx += (Math.random() - 0.5) * shake * STEP * 8;
    ball.vz += (Math.random() - 0.5) * shake * STEP * 8;
    ball.vy += (GRAVITY - lift) * STEP;

    // El aire arrastra las balotas en el sentido del giro. Sin giro, las frena.
    const drag = 0.55 * STEP;
    ball.vx += (-this.spin * ball.y - ball.vx) * drag;
    ball.vy += (this.spin * ball.x - ball.vy) * drag;

    const speed = Math.hypot(ball.vx, ball.vy, ball.vz);
    if (speed > MAX_SPEED) {
      const brake = MAX_SPEED / speed;
      ball.vx *= brake; ball.vy *= brake; ball.vz *= brake;
    }

    ball.x += ball.vx * STEP;
    ball.y += ball.vy * STEP;
    ball.z += ball.vz * STEP;
    // Rueda al avanzar; los temblores mínimos de la pila no cuentan.
    if (speed > 0.12) ball.angle += (ball.vx / BALL_RADIUS) * STEP * 57.3 * 0.6;

    // Pared de vidrio: rebota y además empuja en el sentido del giro.
    const distance = Math.hypot(ball.x, ball.y, ball.z);
    if (distance > WALL) {
      const nx = ball.x / distance, ny = ball.y / distance, nz = ball.z / distance;
      ball.x = nx * WALL; ball.y = ny * WALL; ball.z = nz * WALL;

      const outward = ball.vx * nx + ball.vy * ny + ball.vz * nz;
      if (outward > 0) {
        const bounce = (outward > 0.4 ? 1.55 : 1) * outward;
        ball.vx -= bounce * nx; ball.vy -= bounce * ny; ball.vz -= bounce * nz;
      }
      const grip = 0.03;
      ball.vx += (-this.spin * ball.y - ball.vx) * grip;
      ball.vy += (this.spin * ball.x - ball.vy) * grip;
      ball.vz -= ball.vz * grip;
    }
  }

  /** La nieve no choca: flota con el aire y cae despacio hasta el fondo. */
  moveFlake(flake, elapsed) {
    // Cada copo lleva su propia ráfaga, que cambia de a poco: así se dispersan.
    const gust = this.jet * 0.11;
    for (const axis of ['wx', 'wy', 'wz']) {
      flake[axis] += (Math.random() - 0.5) * gust * Math.sqrt(elapsed) * 9;
      flake[axis] *= Math.exp(-2.2 * elapsed);
    }
    const follow = Math.min(1, elapsed * 3.2);
    const spin = this.spin * flake.swirl;
    flake.vx += (-spin * flake.y + flake.wx - flake.x * gust * 0.5 - flake.vx) * follow;
    flake.vy += (spin * flake.x + flake.wy - flake.y * gust * 0.5 + 0.3 * flake.weight - flake.vy) * follow;
    flake.vz += (flake.wz - flake.z * gust * 0.5 - flake.vz) * follow;
    flake.x += flake.vx * elapsed;
    flake.y += flake.vy * elapsed;
    flake.z += flake.vz * elapsed;

    const distance = Math.hypot(flake.x, flake.y, flake.z);
    if (distance > 0.97) {
      const back = 0.97 / distance;
      flake.x *= back; flake.y *= back; flake.z *= back;
    }
  }

  /** Guion de la balota elegida: espera → va a la boca → sube por el tubo. */
  moveCaught(elapsed) {
    const { ball, delay } = this.catch;
    const time = (this.catch.time += elapsed);
    if (time < delay) return;

    const mouthY = -WALL;
    if (!this.catch.from) {
      this.catch.from = { x: ball.x, y: ball.y, z: ball.z };
      ball.isCaught = true; // deja de chocar con las demás
    }
    const { from } = this.catch;

    if (time < delay + CATCH_TIME) {
      const t = easeInOut((time - delay) / CATCH_TIME);
      ball.x = from.x * (1 - t);
      ball.z = from.z * (1 - t);
      ball.y = from.y + (mouthY - from.y) * t;
      return;
    }

    if (!this.catch.isRising) {
      this.catch.isRising = true;
      this.catch.onRise?.();
    }
    ball.isRising = true;
    const t = Math.min((time - delay - CATCH_TIME) / RISE_TIME, 1);
    ball.x = Math.sin(t * 22) * 0.012 * (1 - t); // roza las paredes del tubo
    ball.z = 0;
    ball.y = mouthY + (this.view.tubeTop - mouthY) * t * t;

    if (t === 1) {
      const { resolve } = this.catch;
      this.catch = null;
      this.draw();
      const rect = this.view.rectOf(ball);
      this.remove(ball.number);
      resolve(rect);
    }
  }

  draw(elapsed = 0) {
    this.view.draw(this, elapsed);
  }
}

/**
 * El dibujo con CSS: cada balota es un elemento que se mueve con translate3d().
 * Solo cambia `transform`, que la GPU compone sin recalcular el diseño de la página.
 */
class FlatView {
  constructor({ globe, layer, tube }) {
    this.globe = globe;
    this.layer = layer;
    this.tube = tube;
    this.balls = new Map();
    this.flakes = new Map();
    this.needsDraw = false;
  }

  measure() {
    const diameter = this.globe.clientWidth;
    this.scale = (diameter / 2) * 0.955 || 1; // radio interior, descontando el vidrio
    this.layer.style.setProperty('--s', `${(this.scale * BALL_RADIUS * 2).toFixed(1)}px`);
    this.tubeTop = -(diameter / 2 + this.tube.clientHeight) / this.scale;
  }

  add(ball) {
    const node = ballElement(ball.number);
    this.layer.append(node);
    this.balls.set(ball, node);
  }

  remove(ball) {
    this.balls.get(ball)?.remove();
    this.balls.delete(ball);
  }

  addFlake(flake) {
    const node = el('i', 'globe-flake');
    node.style.setProperty('--size', flake.size.toFixed(4));
    this.layer.append(node);
    this.flakes.set(flake, node);
  }

  draw() {
    const { scale } = this;
    const place = (node, { x, y, z }) => {
      node.style.transform =
        `translate3d(${(x * scale).toFixed(2)}px, ${(y * scale).toFixed(2)}px, ${(z * scale).toFixed(2)}px)`;
    };
    for (const [ball, node] of this.balls) {
      place(node, ball);
      node.firstChild.style.transform = `rotate(${ball.angle.toFixed(1)}deg)`;
    }
    for (const [flake, node] of this.flakes) place(node, flake);
  }

  rectOf({ x, y }) {
    const globe = this.globe.getBoundingClientRect();
    const size = this.scale * BALL_RADIUS * 2;
    return {
      left: globe.left + globe.width / 2 + x * this.scale - size / 2,
      top: globe.top + globe.height / 2 + y * this.scale - size / 2,
      width: size,
      height: size,
    };
  }

  turnCrank() {} // la perilla de CSS la mueve crank.js
  enter() {}

  leave() {
    this.layer.replaceChildren();
    this.balls.clear();
    this.flakes.clear();
  }
}

/** Punto al azar dentro de una esfera de radio `reach`. */
function randomPoint(reach) {
  const [x, y, z] = [Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5];
  const size = (Math.cbrt(Math.random()) * reach) / Math.hypot(x, y, z);
  return { x: x * size, y: y * size, z: z * size };
}

const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/** Choque entre dos balotas iguales: las separa e intercambia el impulso. */
function collide(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const reach = BALL_RADIUS * 2;
  const squared = dx * dx + dy * dy + dz * dz;
  if (squared >= reach * reach || squared === 0) return;

  const distance = Math.sqrt(squared);
  const nx = dx / distance, ny = dy / distance, nz = dz / distance;
  const push = (reach - distance) / 2;
  a.x -= nx * push; a.y -= ny * push; a.z -= nz * push;
  b.x += nx * push; b.y += ny * push; b.z += nz * push;

  const closing = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny + (a.vz - b.vz) * nz;
  if (closing <= 0) return;
  // Los golpes rebotan; los roces suaves no, para que la pila se quede quieta.
  const impulse = closing * (closing > 0.4 ? 0.85 : 0.5);
  a.vx -= impulse * nx; a.vy -= impulse * ny; a.vz -= impulse * nz;
  b.vx += impulse * nx; b.vy += impulse * ny; b.vz += impulse * nz;
}
