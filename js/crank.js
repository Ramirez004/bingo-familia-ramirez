// ============================================================================
// PERILLA · la manivela que mueve la balotera
//
// Se puede girar de dos formas:
//   · arrastrándola en círculos con el dedo o el mouse (gira pegada al dedo)
//   · empujándola con push(true), p. ej. mientras se mantiene ESPACIO
// Al soltarla sigue girando por inercia y se frena sola.
// ============================================================================

const FULL_TURN = Math.PI * 2;
const PUSH_SPEED = 15;          // rad/s al mantener presionado (~2.4 vueltas/s)
const FRICTION = 3;             // qué tan rápido se frena al soltarla
const RELEASE_SPEED = 9;        // tope al soltarla: un latigazo da ~media vuelta, no una entera
const NOTCH = FULL_TURN / 12;   // cada cuánto suena un "clac"

export class Crank {
  /**
   * @param {HTMLElement} area  zona que se agarra; su centro es el eje
   * @param {HTMLElement} arm   brazo que rota
   * @param {() => boolean} canTurn              ¿se puede mover ahora?
   * @param {(speed, delta) => void} onMove      en cada cuadro con movimiento
   * @param {() => void} onNotch                 cada diente del engranaje
   * @param {(angle) => void} onAngle            para dibujarla en otra parte (3D)
   */
  constructor({ area, arm, canTurn, onMove, onNotch, onAngle }) {
    Object.assign(this, { area, arm, canTurn, onMove, onNotch, onAngle });
    this.angle = 0.8;      // en reposo queda asomada hacia afuera
    this.speed = 0;        // rad/s, positivo = sentido del reloj
    this.isPushed = false;
    this.drag = null;      // { pointerId, angle, pending }
    this.lastTime = 0;

    arm.style.transform = `rotate(${this.angle}rad)`;
    onAngle?.(this.angle);
    area.addEventListener('pointerdown', (event) => this.grab(event));
    area.addEventListener('pointermove', (event) => this.follow(event));
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      area.addEventListener(type, () => this.release());
    }
    window.addEventListener('blur', () => this.push(false));
    requestAnimationFrame((time) => this.frame(time));
  }

  /** Empuja la perilla mientras sea true. */
  push(isPushed) {
    this.isPushed = isPushed && this.canTurn();
  }

  // ----------------------------------------------------------------- Arrastre

  grab(event) {
    if (!this.canTurn()) return;
    event.preventDefault();
    this.area.setPointerCapture(event.pointerId);
    this.area.classList.add('is-grabbed');
    this.drag = { pointerId: event.pointerId, angle: this.pointerAngle(event), pending: 0 };
  }

  /** En un celular lento un solo evento trae varios puntos: se siguen todos. */
  follow(event) {
    if (this.drag?.pointerId !== event.pointerId) return;
    const trail = event.getCoalescedEvents?.() ?? [];
    for (const point of trail.length ? trail : [event]) this.trace(point);
  }

  trace(point) {
    const angle = this.pointerAngle(point);
    if (angle === null) return;
    if (this.drag.angle !== null) {
      // Diferencia por el camino corto: pasar de 359° a 1° son 2°, no -358°.
      let delta = angle - this.drag.angle;
      if (delta > Math.PI) delta -= FULL_TURN;
      if (delta < -Math.PI) delta += FULL_TURN;
      this.drag.pending += delta;
    }
    this.drag.angle = angle;
  }

  release() {
    if (!this.drag) return;
    this.drag = null;
    this.speed = Math.max(-RELEASE_SPEED, Math.min(RELEASE_SPEED, this.speed));
    this.area.classList.remove('is-grabbed');
  }

  /** Ángulo del dedo respecto al eje, o null si está encima (no sería confiable). */
  pointerAngle(event) {
    const box = this.area.getBoundingClientRect();
    const x = event.clientX - (box.left + box.width / 2);
    const y = event.clientY - (box.top + box.height / 2);
    return Math.hypot(x, y) < box.width * 0.08 ? null : Math.atan2(y, x);
  }

  // ------------------------------------------------------------------- Bucle

  frame(time) {
    requestAnimationFrame((next) => this.frame(next));
    const elapsed = Math.min((time - this.lastTime) / 1000, 0.05);
    this.lastTime = time;
    if (elapsed <= 0) return;

    // Bloqueada (la balota ya viene): no recibe fuerza, solo se frena.
    if (!this.canTurn()) {
      this.isPushed = false;
      if (this.drag) this.release();
    }

    let delta;
    if (this.drag) {
      delta = this.drag.pending;
      this.drag.pending = 0;
      this.speed += (delta / elapsed - this.speed) * Math.min(1, elapsed * 12);
    } else {
      if (this.isPushed) this.speed += (PUSH_SPEED - this.speed) * Math.min(1, elapsed * 14);
      else this.speed *= Math.exp(-FRICTION * elapsed);
      delta = this.speed * elapsed;
    }

    const isMoving = Math.abs(this.speed) > 0.06 || delta !== 0 && this.drag !== null;
    if (!isMoving) {
      if (this.speed !== 0) {
        this.speed = 0;
        this.onMove(0, 0); // último aviso: quedó quieta
      }
      return;
    }

    const notchBefore = Math.floor(this.angle / NOTCH);
    this.angle += delta;
    this.arm.style.transform = `rotate(${this.angle.toFixed(4)}rad)`;
    this.onAngle?.(this.angle);
    if (Math.floor(this.angle / NOTCH) !== notchBefore) this.onNotch?.();
    this.onMove(this.speed, delta);
  }
}

export const radiansToTurns = (radians) => radians / FULL_TURN;
