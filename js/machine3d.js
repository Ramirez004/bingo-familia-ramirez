// ============================================================================
// BALOTERA 3D · el modelo, con luces, sombras y reflejos (WebGL con Three.js)
//
// Solo dibuja: las posiciones de las balotas las calcula machine.js. Todo se mide
// en radios de la esfera. En Three.js la y apunta hacia arriba, al revés que en
// machine.js: por eso aparece con signo cambiado.
//
// Para no gastar batería solo dibuja cuando algo se mueve. Si el dispositivo va
// lento baja la calidad por pasos y, si ni así, devuelve el control (onGiveUp).
// ============================================================================

import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.min.js';
import { letterOf } from './bingo.js';
import { prefersReducedMotion } from './ui.js';

const BALL_RADIUS = 0.128;      // el mismo de machine.js
const TUBE_TOP = 1.5;
const FLOOR = -1.5;
const GOLD = 0xffcb4a;
const COLORS = { B: '#1f6bff', I: '#e5262b', N: '#ffffff', G: '#17a650', O: '#ffc61a' };
const BULBS = [0xffc61a, 0xff4b50, 0x3ddb80, 0x5b94ff, 0xfff3d0];

const HUB = new THREE.Vector3(0.58, -1.08, 0.6); // eje de la perilla
const HUB_YAW = 0.38;                            // hacia dónde mira, en radianes
const QUALITY = [                                // de mejor a peor
  { pixels: 2, shadows: true },
  { pixels: 1.5, shadows: true },
  { pixels: 1.25, shadows: false },
  { pixels: 0.9, shadows: false },
];
const SLOW_FRAME = 1 / 34;      // s: por debajo de 34 cuadros por segundo baja la calidad

const UP = new THREE.Vector3(0, 1, 0);
const temp = new THREE.Vector3();
const axis = new THREE.Vector3();
const turn = new THREE.Quaternion();
const FACING = new THREE.Quaternion(); // con el número hacia ti

export class SceneView {
  static async create(parts, { onGiveUp }) {
    // La letra de las balotas se dibuja en una textura: tiene que estar cargada.
    await document.fonts.load('400 40px "Bowlby One"').catch(() => {});
    return new SceneView(parts, onGiveUp);
  }

  constructor({ space, machine, crank, hit }, onGiveUp) {
    Object.assign(this, { space, machine, crankArea: crank, hit, onGiveUp });
    this.tubeTop = -TUBE_TOP - BALL_RADIUS * 0.4;
    this.isCoarse = window.matchMedia('(pointer: coarse)').matches;
    this.balls = new Map();
    this.needsDraw = true;
    this.quality = this.isCoarse ? 1 : 0;
    this.slow = 0;
    this.yaw = prefersReducedMotion() ? 0 : -0.85; // entra girando y se acomoda
    this.targetYaw = 0;
    this.clock = 0;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'machine-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      onGiveUp();
    });

    this.scene = new THREE.Scene();
    this.scene.environment = studio(this.renderer);
    this.camera = new THREE.PerspectiveCamera(26, 1, 1, 30);
    this.build();

    // En el computador la cámara sigue un poco al mouse: así se aprecia el volumen.
    if (!this.isCoarse && !prefersReducedMotion()) {
      window.addEventListener('pointermove', (event) => {
        this.targetYaw = (0.3 - event.clientX / window.innerWidth) * 0.22;
        this.needsDraw = true;
      }, { passive: true });
    }
  }

  // ------------------------------------------------------------------ Modelo

  build() {
    const { scene } = this;

    const key = new THREE.DirectionalLight(0xfff4e0, 2.6);
    key.position.set(-2.6, 4.2, 4.4);
    key.castShadow = true;
    key.shadow.mapSize.setScalar(this.isCoarse ? 512 : 1024);
    key.shadow.radius = 5;
    key.shadow.bias = -0.0008;
    key.shadow.normalBias = 0.02;
    Object.assign(key.shadow.camera, { left: -2, right: 2, top: 2.2, bottom: -2.2, near: 1, far: 12 });
    const rim = new THREE.DirectionalLight(0x9fd8ff, 1.1);
    rim.position.set(3, 2, -3);
    scene.add(key, rim, new THREE.HemisphereLight(0xe8f6ff, 0x3a6a58, 0.9));
    this.key = key;

    // Sombra sobre la nieve del paisaje, que es de CSS
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 6), new THREE.ShadowMaterial({ color: 0x0b3040, opacity: 0.3 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = FLOOR;
    floor.receiveShadow = true;
    scene.add(floor);

    const gold = new THREE.MeshStandardMaterial({ color: GOLD, metalness: 1, roughness: 0.3, envMapIntensity: 1.25 });
    const red = new THREE.MeshPhysicalMaterial({ color: 0xc9141f, roughness: 0.78, sheen: 1, sheenRoughness: 0.5, sheenColor: 0xff8080 });
    const fur = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, envMapIntensity: 0.75 });
    const leather = new THREE.MeshStandardMaterial({ color: 0x15100c, roughness: 0.42 });

    this.addGlobe(gold);
    this.addBase({ gold, red, fur, leather });
    this.addRing(gold);
    this.addCrank(gold);
  }

  addGlobe(gold) {
    const sphere = new THREE.SphereGeometry(1, 64, 48);

    // Pared del fondo: cielo claro de invierno y nieve, para que se lea cada balota.
    const back = new THREE.Mesh(sphere, new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      vertexShader: `
        varying vec3 vPoint; varying vec3 vNormalView; varying vec3 vView;
        void main() {
          vPoint = position;
          vec4 view = modelViewMatrix * vec4(position, 1.0);
          vNormalView = normalize(normalMatrix * normal);
          vView = normalize(-view.xyz);
          gl_Position = projectionMatrix * view;
        }`,
      fragmentShader: `
        varying vec3 vPoint; varying vec3 vNormalView; varying vec3 vView;
        void main() {
          float facing = abs(dot(vNormalView, vView));
          vec3 sky = mix(vec3(.16, .36, .46), vec3(.50, .74, .84), smoothstep(.0, .8, facing));
          sky = mix(sky, vec3(.78, .92, .97), smoothstep(.75, 1.0, facing) * .6);
          float hill = -.70 + .05 * sin(vPoint.x * 5.0) + .03 * sin(vPoint.x * 11.0 + 1.0);
          vec3 color = mix(vec3(.93, .97, 1.0), sky, smoothstep(hill - .02, hill + .05, vPoint.y));
          gl_FragColor = vec4(color, .94);
          #include <colorspace_fragment>
        }`,
    }));
    back.scale.setScalar(0.995);
    back.renderOrder = -2;

    // Vidrio: casi invisible de frente, brillante en el borde y con dos reflejos.
    const glass = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: `
        varying vec3 vNormalView; varying vec3 vView;
        void main() {
          vec4 view = modelViewMatrix * vec4(position, 1.0);
          vNormalView = normalize(normalMatrix * normal);
          vView = normalize(-view.xyz);
          gl_Position = projectionMatrix * view;
        }`,
      fragmentShader: `
        varying vec3 vNormalView; varying vec3 vView;
        float lamp(vec3 r, vec3 to, vec2 size) { // ventana de luz con esquinas suaves
          vec3 right = normalize(cross(vec3(0., 1., 0.), to)); vec3 up = cross(to, right);
          vec2 p = abs(vec2(dot(r, right), dot(r, up))) / size;
          return step(0., dot(r, to)) * (1. - smoothstep(.75, 1., max(p.x, p.y)));
        }
        void main() {
          vec3 n = normalize(vNormalView); vec3 v = normalize(vView);
          float edge = pow(1. - abs(dot(n, v)), 2.6);
          vec3 r = reflect(-v, n);
          float shine = lamp(r, normalize(vec3(-.62, .62, .48)), vec2(.26, .2)) * .85
                      + lamp(r, normalize(vec3(.75, -.18, .62)), vec2(.07, .3)) * .35;
          gl_FragColor = vec4(mix(vec3(.80, .93, 1.), vec3(1.), shine), clamp(edge * .75 + shine + .03, 0., 1.));
          #include <colorspace_fragment>
        }`,
    });
    const front = new THREE.Mesh(sphere, glass);
    front.scale.setScalar(1.02);
    front.renderOrder = 10;

    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.52, 40, 1, true), glass.clone());
    tube.material.side = THREE.DoubleSide;
    tube.position.y = 1.24;
    tube.renderOrder = 11;

    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.055, 18, 48), gold);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 0.985;
    const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.032, 16, 48), gold);
    mouth.rotation.x = Math.PI / 2;
    mouth.position.y = TUBE_TOP;
    collar.castShadow = mouth.castShadow = true;

    this.scene.add(back, front, tube, collar, mouth);
    this.globe = front;
  }

  addBase({ gold, red, fur, leather }) {
    const profile = [[0.0, -0.78], [0.6, -0.8], [0.66, -0.9], [0.7, -1.06], [0.74, -1.22], [0.78, -1.4], [0.0, -1.42]];
    const body = new THREE.Mesh(new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)).reverse(), 72), red);

    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.712, 0.748, 0.17, 72, 1, true), leather);
    belt.position.y = -1.12;

    const trim = (radius, thickness, y) => {
      const mesh = new THREE.Mesh(fluffy(new THREE.TorusGeometry(radius, thickness, 20, 110)), fur);
      mesh.rotation.x = Math.PI / 2;
      mesh.position.y = y;
      return mesh;
    };
    const top = trim(0.64, 0.085, -0.82);
    const bottom = trim(0.78, 0.105, -1.39);

    // Hebilla: un marco dorado, apenas curvo, con su aguja
    const frame = roundedRect(0.34, 0.28, 0.06);
    frame.holes.push(roundedRect(0.2, 0.14, 0.03));
    const buckle = new THREE.Mesh(new THREE.ExtrudeGeometry(frame, { depth: 0.035, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 3, curveSegments: 8 }), gold);
    buckle.position.set(0, -1.12, 0.715);
    const pin = new THREE.Mesh(new THREE.CapsuleGeometry(0.014, 0.16, 4, 10), gold);
    pin.rotation.z = Math.PI / 2;
    pin.position.set(0.03, -1.12, 0.765);

    for (const mesh of [body, belt, top, bottom, buckle, pin]) {
      mesh.castShadow = mesh.receiveShadow = true;
      this.scene.add(mesh);
    }
  }

  /** Aro con bombillos que gira con la perilla, como la jaula de una balotera. */
  addRing(gold) {
    this.ring = new THREE.Group();
    const hoop = new THREE.Mesh(new THREE.TorusGeometry(1.09, 0.024, 14, 120), gold);
    hoop.castShadow = true;
    this.ring.add(hoop);
    const bulb = new THREE.SphereGeometry(0.04, 16, 12);
    for (let i = 0; i < 20; i++) {
      const color = BULBS[i % BULBS.length];
      const light = new THREE.Mesh(bulb, new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.85, roughness: 0.3 }));
      const angle = (i / 20) * Math.PI * 2;
      light.position.set(Math.cos(angle) * 1.09, Math.sin(angle) * 1.09, 0.03);
      this.ring.add(light);
    }
    this.ring.position.z = -0.12;
    this.scene.add(this.ring);
  }

  addCrank(gold) {
    const reach = this.isCoarse ? 0.58 : 0.5;
    this.reach = reach;
    const mount = new THREE.Group();
    mount.position.copy(HUB);
    mount.rotation.y = HUB_YAW;

    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.34, 24), gold);
    axle.rotation.x = Math.PI / 2;
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.095, 28, 20), gold);
    cap.scale.z = 0.6;
    cap.position.z = 0.17;

    this.arm = new THREE.Group();
    const cane = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.048, reach - 0.06, 8, 24),
      new THREE.MeshPhysicalMaterial({ map: candyStripes(), roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.1 }),
    );
    cane.position.set(0, reach / 2, 0.17);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.16, 16), gold);
    post.rotation.x = Math.PI / 2;
    post.position.set(0, reach, 0.24);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(this.isCoarse ? 0.125 : 0.11, 32, 24), gold);
    knob.position.set(0, reach, 0.36);
    this.arm.add(cane, post, knob);

    for (const mesh of [axle, cap, cane, post, knob]) mesh.castShadow = true;
    mount.add(axle, cap, this.arm);
    this.scene.add(mount);
    this.crankCenter = mount.localToWorld(new THREE.Vector3(0, 0, 0.26));
  }

  // ---------------------------------------------------------- Balotas y nieve

  add(ball) {
    const mesh = new THREE.Mesh(ballGeometry(), new THREE.MeshPhysicalMaterial({
      map: ballTexture(ball.number, this.renderer), roughness: 0.28, clearcoat: 0.7, clearcoatRoughness: 0.12,
    }));
    mesh.castShadow = mesh.receiveShadow = true;
    // Arranca con el número más o menos hacia el frente.
    mesh.quaternion.setFromEuler(new THREE.Euler((Math.random() - 0.5) * 1.1, (Math.random() - 0.5) * 1.1, (Math.random() - 0.5) * 1.6));
    this.scene.add(mesh);
    this.balls.set(ball, mesh);
    this.needsDraw = true;
  }

  remove(ball) {
    const mesh = this.balls.get(ball);
    if (!mesh) return;
    this.scene.remove(mesh);
    mesh.material.map.dispose();
    mesh.material.dispose();
    this.balls.delete(ball);
    this.needsDraw = true;
  }

  addFlake(flake) {
    this.flakeData ??= [];
    this.flakeData.push(flake);
    if (this.snow) this.scene.remove(this.snow);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.flakeData.length * 3), 3));
    this.snow = new THREE.Points(geometry, this.snow?.material ?? new THREE.PointsMaterial({
      color: 0xffffff, size: 0.036, map: softDot(), transparent: true, depthWrite: false,
    }));
    this.snow.frustumCulled = false;
    this.scene.add(this.snow);
  }

  // ------------------------------------------------------------------ Tamaño

  enter() {
    this.space.append(this.canvas);
    this.machine.classList.add('is-3d');
  }

  leave() {
    this.canvas.remove();
    this.machine.classList.remove('is-3d');
    for (const part of [this.crankArea, this.hit]) part.removeAttribute('style');
  }

  measure() {
    const { clientWidth: width, clientHeight: height } = this.space;
    if (!width || !height) return;
    const { pixels, shadows } = QUALITY[this.quality];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, pixels));
    this.renderer.setSize(width, height, false);
    this.renderer.shadowMap.enabled = shadows;
    this.key.castShadow = shadows;

    // La cámara se aleja lo justo para que quepa todo, a lo alto y a lo ancho.
    const aspect = width / height;
    const half = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    this.distance = Math.max(1.66 / half, (this.isCoarse ? 1.36 : 1.3) / (half * aspect)) + 0.75;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.placeCamera(this.yaw);
    this.placeAreas();
    this.needsDraw = true;
  }

  placeCamera(yaw) {
    const target = temp.set(0.04, -0.02, 0);
    this.camera.position.set(Math.sin(yaw) * this.distance, 0.95, Math.cos(yaw) * this.distance);
    this.camera.lookAt(target);
    this.camera.updateMatrixWorld();
  }

  /** Las zonas que se tocan son HTML: se ponen justo encima de lo dibujado. */
  placeAreas() {
    const { clientWidth: width, clientHeight: height } = this.space;
    this.areasYaw = this.yaw;
    const spot = (point, radius) => {
      const center = point.clone().project(this.camera);
      const edge = point.clone().add(new THREE.Vector3(radius, 0, 0)).project(this.camera);
      return {
        x: ((center.x + 1) / 2) * width,
        y: ((1 - center.y) / 2) * height,
        r: ((edge.x - center.x) / 2) * width,
      };
    };
    const put = (element, { x, y, r }, least = 0) => {
      const size = Math.max(r * 2, least);
      Object.assign(element.style, {
        left: `${x - size / 2}px`, top: `${y - size / 2}px`, width: `${size}px`, height: `${size}px`, right: 'auto', bottom: 'auto',
      });
    };
    put(this.crankArea, spot(this.crankCenter, this.reach + 0.17), this.isCoarse ? 116 : 84);
    put(this.hit, spot(new THREE.Vector3(0, 0, 0), 1.02));
  }

  // ------------------------------------------------------------------ Dibujo

  turnCrank(angle) {
    this.arm.rotation.z = -angle;
    this.needsDraw = true;
  }

  draw(machine, elapsed) {
    if (!this.canvas.isConnected || !this.space.clientWidth) return;
    this.clock += elapsed;

    for (const [ball, mesh] of this.balls) {
      mesh.position.set(ball.x, -ball.y, ball.z);
      if (ball.isRising || ball.isCaught) mesh.quaternion.slerp(FACING, Math.min(1, elapsed * 9));
      else roll(mesh, ball, elapsed);
    }
    if (this.snow) {
      const position = this.snow.geometry.attributes.position;
      this.flakeData.forEach((flake, i) => position.setXYZ(i, flake.x, -flake.y, flake.z));
      position.needsUpdate = true;
    }
    this.ring.rotation.z -= machine.spin * elapsed * 0.45;

    // La cámara se acomoda suave y se mece un poco mientras gira la balotera.
    const sway = Math.sin(this.clock * 1.7) * 0.035 * Math.min(1, Math.abs(machine.spin) / 3);
    const goal = this.targetYaw + sway;
    this.yaw += (goal - this.yaw) * Math.min(1, (elapsed || 1 / 60) * 3.2);
    this.needsDraw = Math.abs(goal - this.yaw) > 0.0015;
    this.placeCamera(this.yaw);
    if (Math.abs(this.yaw - this.areasYaw) > 0.02) this.placeAreas();

    this.renderer.render(this.scene, this.camera);
    this.watchSpeed(elapsed);
  }

  /** Si varios cuadros seguidos salen lentos, baja un escalón de calidad. */
  watchSpeed(elapsed) {
    if (!elapsed || document.hidden) return;
    this.slow = this.slow * 0.97 + (elapsed > SLOW_FRAME ? 0.03 : 0);
    if (this.slow < 0.6) return;
    this.slow = 0;
    if (this.quality + 1 < QUALITY.length) {
      this.quality++;
      this.measure();
    } else {
      this.onGiveUp();
    }
  }

  /** Dónde se ve una balota en la pantalla, como un DOMRect. */
  rectOf({ x, y, z = 0 }) {
    const box = this.space.getBoundingClientRect();
    const center = new THREE.Vector3(x, -y, z);
    const side = new THREE.Vector3(BALL_RADIUS, 0, 0).applyQuaternion(this.camera.quaternion).add(center).project(this.camera);
    center.project(this.camera);
    const radius = ((side.x - center.x) / 2) * box.width;
    return {
      left: box.left + ((center.x + 1) / 2) * box.width - radius,
      top: box.top + ((1 - center.y) / 2) * box.height - radius,
      width: radius * 2,
      height: radius * 2,
    };
  }
}

// ------------------------------------------------------------------- Detalles

/** Gira la balota según avanza, como si rodara. */
function roll(mesh, ball, elapsed) {
  const speed = Math.hypot(ball.vx, ball.vy, ball.vz);
  if (speed < 0.12 || !elapsed) return; // los temblores mínimos de la pila no cuentan
  axis.crossVectors(UP, temp.set(ball.vx, 0, ball.vz));
  axis.z -= ball.vx * 0.4 + ball.vy * 0.25;
  const size = axis.length();
  if (size < 1e-4) return;
  turn.setFromAxisAngle(axis.divideScalar(size), (speed / BALL_RADIUS) * elapsed * 0.45);
  mesh.quaternion.premultiply(turn);
}

let sharedBall = null;
const ballGeometry = () => (sharedBall ??= new THREE.SphereGeometry(BALL_RADIUS, 36, 24));

/** La piel de una balota: su color y cuatro discos blancos con letra y número. */
function ballTexture(number, renderer) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const letter = letterOf(number);
  ctx.fillStyle = COLORS[letter];
  ctx.fillRect(0, 0, 512, 256);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const x of [0, 128, 256, 384, 512]) { // el primero y el último son el mismo
    ctx.beginPath();
    ctx.arc(x, 128, 50, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = letter === 'N' ? '#8fa8a0' : 'rgb(0 0 0 / .18)';
    ctx.stroke();
    ctx.fillStyle = '#10281f';
    ctx.font = '400 21px "Bowlby One", Impact, sans-serif';
    ctx.fillText(letter, x, 101);
    ctx.font = '400 43px "Bowlby One", Impact, sans-serif';
    ctx.fillText(String(number), x, 138);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  return texture;
}

function candyStripes() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#d81f2a';
  for (let x = -128; x < 256; x += 128) { // dos franjas inclinadas que empatan al repetirse
    ctx.beginPath();
    ctx.moveTo(x, 128);
    ctx.lineTo(x + 58, 128);
    ctx.lineTo(x + 186, 0);
    ctx.lineTo(x + 128, 0);
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1, 3);
  return texture;
}

function softDot() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext('2d');
  const glow = ctx.createRadialGradient(16, 16, 2, 16, 16, 15);
  glow.addColorStop(0, '#ffffff');
  glow.addColorStop(0.6, 'rgb(255 255 255 / .9)');
  glow.addColorStop(1, 'rgb(255 255 255 / 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(canvas);
}

/** Ribete de peluche: un aro con la superficie irregular. */
function fluffy(geometry) {
  const position = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  for (let i = 0; i < position.count; i++) {
    const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
    const bump = 0.011 * (Math.sin(x * 38 + y * 23) + Math.sin(y * 41 - z * 35) + Math.sin(z * 47 + x * 29));
    position.setXYZ(i, x + normal.getX(i) * bump, y + normal.getY(i) * bump, z + normal.getZ(i) * bump);
  }
  geometry.computeVertexNormals();
  return geometry;
}

function roundedRect(width, height, radius) {
  const [x, y] = [width / 2, height / 2];
  const shape = new THREE.Shape();
  shape.moveTo(-x + radius, -y);
  shape.lineTo(x - radius, -y);
  shape.quadraticCurveTo(x, -y, x, -y + radius);
  shape.lineTo(x, y - radius);
  shape.quadraticCurveTo(x, y, x - radius, y);
  shape.lineTo(-x + radius, y);
  shape.quadraticCurveTo(-x, y, -x, y - radius);
  shape.lineTo(-x, -y + radius);
  shape.quadraticCurveTo(-x, -y, -x + radius, -y);
  return shape;
}

/** Lo que reflejan el oro y las balotas: un cuarto oscuro con paneles de luz. */
function studio(renderer) {
  const room = new THREE.Scene();
  room.add(new THREE.Mesh(new THREE.BoxGeometry(12, 12, 12), new THREE.MeshBasicMaterial({ color: 0x8a7a63, side: THREE.BackSide })));
  const panel = (color, power, [x, y, z], [w, h]) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide }));
    mesh.position.set(x, y, z);
    mesh.lookAt(0, 0, 0);
    room.add(mesh);
  };
  panel(0xffffff, 7, [-3.5, 4.5, 3], [3.4, 2.4]);
  panel(0xfff0cf, 5, [4.5, 1.5, 3.5], [1.8, 5]);
  panel(0xffffff, 3, [-5, -0.5, 1], [2, 5]);
  panel(0xcfeaff, 3, [0, 5.6, -2], [6, 2]);
  panel(0xffffff, 2.2, [0, -5.5, 2], [9, 5]);
  const generator = new THREE.PMREMGenerator(renderer);
  const { texture } = generator.fromScene(room, 0.03);
  generator.dispose();
  return texture;
}
