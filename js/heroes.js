import * as THREE from 'three';
import { guardCanvas, guarded } from './texguard.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { sonicBoomSound, jetSound, fireBoomSound, whooshSound, windSound } from './audio.js';
import { Particles, surfaceNormalAt } from './effects.js';
import { buildSprintClips } from './sprint.js';
import { LightningTrail } from './blackfeud.js';
// Hero definitions: game-ready GLB models (with primitive fallback), procedural whole-body poses,
// and traversal physics. Capes are part of the GLBs; the old verlet capes stay on the fallback only.
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const GRAV = 32;
// Free-fall terminal velocity & high-altitude acceleration (shared with combat.js MOMENTUM)
export const FALL_PHYSICS = { maxSpeed: 420, boostStart: 35, gravMax: 58 };
const phys = (o) => new THREE.MeshPhysicalMaterial(o);
function mk(geo, mat, x, y, z, parent, sx = 1, sy = 1, sz = 1) { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.scale.set(sx, sy, sz); parent.add(m); return m; }
const SPH = new THREE.SphereGeometry(1, 32, 20);
const cap = (r, l) => new THREE.CapsuleGeometry(r, l, 6, 16);
const rbox = (w, h, d, rad = 0.03) => new RoundedBoxGeometry(w, h, d, 3, Math.min(rad, w / 2.2, h / 2.2, d / 2.2));

// ---------- procedural textures ----------
function canvasTex(w, h, draw, srgb = true) { return guarded(() => { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d', { willReadFrequently: true }), w, h); const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; }); }
function furTextures() {
  const map = canvasTex(512, 512, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#d9701c'); gr.addColorStop(0.5, '#ec8424'); gr.addColorStop(1, '#c45e16'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) { const x = Math.random() * w, y = Math.random() * h, l = 4 + Math.random() * 8, v = Math.random();
      g.strokeStyle = v < 0.5 ? 'rgba(120,45,5,.35)' : 'rgba(255,190,110,.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(x + (Math.random() - .5) * 2, y + l); g.stroke(); }
    g.fillStyle = '#120c08';
    for (let k = 0; k < 14; k++) { const x0 = (k / 14) * w + Math.random() * 10; g.beginPath(); g.moveTo(x0, 0);
      for (let y = 0; y <= h; y += 16) g.lineTo(x0 + Math.sin(y * 0.03 + k) * 14 + 8 * (1 - Math.abs(y / h - 0.5) * 2), y);
      for (let y = h; y >= 0; y -= 16) g.lineTo(x0 + Math.sin(y * 0.03 + k) * 14 - 2, y); g.fill(); }
  });
  const bump = canvasTex(256, 256, (g, w, h) => { g.fillStyle = '#808080'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 7000; i++) { const v = Math.random() * 255 | 0; g.strokeStyle = `rgb(${v},${v},${v})`; const x = Math.random() * w, y = Math.random() * h; g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 3 + Math.random() * 5); g.stroke(); } }, false);
  const strands = canvasTex(256, 256, (g, w, h) => { g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) { const v = 60 + Math.random() * 195 | 0; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(Math.random() * w, Math.random() * h, 1.6, 1.6); } }, false);
  strands.repeat.set(6, 6); bump.repeat.set(3, 3);
  return { map, bump, strands };
}
function carbonTex() { return canvasTex(128, 128, (g, w, h) => { for (let y = 0; y < h; y += 8) for (let x = 0; x < w; x += 8) { const v = ((x + y) / 8) % 2 ? 24 : 34; g.fillStyle = `rgb(${v},${v},${v + 2})`; g.fillRect(x, y, 8, 8); } }); }

// fur shells: stacked, slightly inflated copies with alpha-tested strand noise
function addShells(mesh, tex, layers = 5, len = 0.035) {
  for (let i = 1; i <= layers; i++) {
    const m = new THREE.MeshStandardMaterial({ map: tex.map, alphaMap: tex.strands, alphaTest: 0.25 + 0.6 * i / layers, roughness: 0.95, color: new THREE.Color().setScalar(0.85 + 0.15 * i / layers) });
    const s = new THREE.Mesh(mesh.geometry, m); const k = 1 + len * i / layers / Math.max(mesh.scale.x, 0.05); s.scale.setScalar(k); s.castShadow = false; mesh.add(s);
  }
}
const flameMat = () => new THREE.ShaderMaterial({ uniforms: { t: { value: 0 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  vertexShader: `varying vec2 vUv; uniform float t; void main(){ vUv = uv; vec3 p = position; float k = uv.y * uv.y; p.x += sin(t * 13.0 + position.y * 30.0) * 0.03 * k; p.z += cos(t * 9.0 + position.y * 22.0) * 0.025 * k; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
  fragmentShader: `varying vec2 vUv; uniform float t; void main(){ float n = sin(vUv.y * 16.0 - t * 22.0 + vUv.x * 31.4) * 0.5 + 0.5; float n2 = sin(vUv.y * 7.0 - t * 15.0 - vUv.x * 12.6) * 0.5 + 0.5;
    float a = pow(1.0 - vUv.y, 1.2) * (0.55 + 0.45 * n * n2); vec3 c = mix(vec3(6.0, 4.2, 1.6), vec3(4.0, 0.6, 0.08), smoothstep(0.0, 0.8, vUv.y)); gl_FragColor = vec4(c * a, a); }` });

// ---------- verlet cloth cape, simulated in the hero's body space ----------
class Cloth {
  constructor(parent, { w, h, nx, ny, top, z, mat, bulk }) {
    this.nx = nx; this.ny = ny; this.bulk = bulk; this.geo = new THREE.PlaneGeometry(w, h, nx - 1, ny - 1);
    const N = nx * ny; this.p = new Float32Array(N * 3); this.o = new Float32Array(N * 3); this.pin = new Uint8Array(N); this.rest = [];
    const dx = w / (nx - 1), dy = h / (ny - 1);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i, x = -w / 2 + i * dx, xn = x / (w / 2);
      const topW = 0.55 + 0.45 * j / (ny - 1); // narrower at the shoulders
      this.p.set([x * topW, top - j * dy, z - 0.02 * j - 0.03 * (1 - xn * xn)], k * 3); if (j === 0) this.pin[k] = 1; }
    this.o.set(this.p); this.pins = this.p.slice(0, nx * 3);
    const E = (a, b) => this.rest.push([a, b, Math.hypot(this.p[a * 3] - this.p[b * 3], this.p[a * 3 + 1] - this.p[b * 3 + 1], this.p[a * 3 + 2] - this.p[b * 3 + 2])]);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i; if (i < nx - 1) E(k, k + 1); if (j < ny - 1) E(k, k + nx); if (j < ny - 2) E(k, k + 2 * nx); if (i < nx - 1 && j < ny - 1) E(k, k + nx + 1); }
    this.mesh = new THREE.Mesh(this.geo, mat); this.mesh.frustumCulled = false; this.mesh.castShadow = true; parent.add(this.mesh); this.t = 0; this.write();
  }
  update(dt, g, wind, flutter) {
    const p = this.p, o = this.o, nx = this.nx, b = this.bulk; this.t += dt;
    const SUB = 3, h = dt / SUB;
    for (let s = 0; s < SUB; s++) {
      for (let k = 0; k < p.length / 3; k++) { if (this.pin[k]) continue; const a = k * 3, i = k % nx, j = (k / nx) | 0;
        const vx = (p[a] - o[a]) * 0.985, vy = (p[a + 1] - o[a + 1]) * 0.985, vz = (p[a + 2] - o[a + 2]) * 0.985;
        o[a] = p[a]; o[a + 1] = p[a + 1]; o[a + 2] = p[a + 2];
        const drag = 3.5, fl = Math.sin(this.t * 17 + j * 0.85 - i * 0.35) * flutter * (j / this.ny), fl2 = Math.cos(this.t * 11 + j * 0.6 + i * 0.9) * flutter * 0.35;
        const ax = g.x + drag * (wind.x - vx / h) + fl2, ay = g.y + drag * (wind.y - vy / h), az = g.z + drag * (wind.z - vz / h) + fl;
        p[a] += vx + ax * h * h; p[a + 1] += vy + ay * h * h; p[a + 2] += vz + az * h * h; }
      for (let it = 0; it < 4; it++) for (const [A, B, r] of this.rest) { const a = A * 3, c = B * 3;
        const dx = p[c] - p[a], dy = p[c + 1] - p[a + 1], dz = p[c + 2] - p[a + 2], d = Math.hypot(dx, dy, dz) || 1e-6, f = (d - r) / d;
        if (this.pin[A]) { p[c] -= dx * f; p[c + 1] -= dy * f; p[c + 2] -= dz * f; } else { p[a] += dx * f * 0.5; p[a + 1] += dy * f * 0.5; p[a + 2] += dz * f * 0.5; p[c] -= dx * f * 0.5; p[c + 1] -= dy * f * 0.5; p[c + 2] -= dz * f * 0.5; } }
      // keep the cape behind the back / legs
      for (let k = nx; k < p.length / 3; k++) { const a = k * 3, y = p[a + 1]; const back = y > 0 ? -0.17 * b : -0.11 * b; if (y > -1 && p[a + 2] > back) p[a + 2] = back; }
    }
    this.write();
  }
  write() { this.geo.attributes.position.array.set(this.p); this.geo.attributes.position.needsUpdate = true; this.geo.computeVertexNormals(); }
}

function buildRig(o) {
  const b = o.bulk, M = o.mats; const root = new THREE.Group(); const body = new THREE.Group(); body.position.y = 0.95; root.add(body);
  const r = { root, body, arms: [], legs: [], hands: [], feet: [], furMeshes: [] };
  mk(cap(0.13 * b, 0.1), M.hips, 0, 0.04, 0, body).rotation.z = Math.PI / 2;
  mk(SPH, M.torso, 0, 0.22, 0, body, 0.17 * b, 0.2, 0.13 * b); // abdomen
  r.torso = mk(SPH, M.torso, 0, 0.5, -0.01, body, 0.25 * b, 0.27, 0.16 * b); // chest/lats
  const plate = mk(rbox(0.36 * b, 0.27, 0.1 * b, 0.05), M.chest, 0, 0.52, 0.1 * b, body); plate.rotation.x = -0.12;
  for (const sx of [-1, 1]) { const ab = mk(rbox(0.09 * b, 0.07, 0.05 * b, 0.02), M.chest, sx * 0.05 * b, 0.27, 0.12 * b, body); mk(ab.geometry, M.chest, sx * 0.05 * b, 0.18, 0.115 * b, body); }
  const belt = mk(new THREE.CylinderGeometry(0.19 * b, 0.19 * b, 0.07, 28), M.trim, 0, 0.1, 0, body); belt.scale.z = 0.72;
  mk(rbox(0.1, 0.08, 0.04, 0.015), M.trim, 0, 0.1, 0.14 * b, body); // buckle
  mk(new THREE.CylinderGeometry(0.06 * b, 0.085 * b, 0.16, 16), M.neck || M.head, 0, 0.76, -0.01, body);
  const head = new THREE.Group(); head.position.y = 0.86; body.add(head); r.head = head;
  r.skull = mk(SPH, M.head, 0, 0, 0, head, 0.12 * Math.sqrt(b), 0.135 * Math.sqrt(b), 0.13 * Math.sqrt(b));
  for (const sx of [-1, 1]) {
    const sh = new THREE.Group(); sh.position.set(sx * 0.3 * b, 0.64, 0); body.add(sh);
    mk(SPH, M.shoulder, 0, 0.01, 0, sh, 0.12 * b, 0.1 * b, 0.12 * b);
    mk(rbox(0.2 * b, 0.05, 0.2 * b, 0.02), M.trim, 0, -0.06, 0, sh);
    r.furMeshes.push(mk(cap(0.068 * b, 0.18), M.arm, 0, -0.2, 0, sh));
    r.furMeshes.push(mk(cap(0.06 * b, 0.16), M.fore || M.arm, 0, -0.42, 0.005, sh));
    mk(rbox(0.15 * b, 0.17, 0.15 * b, 0.04), M.glove, 0, -0.5, 0.005, sh);
    mk(SPH, M.glove, 0, -0.64, 0.015, sh, 0.075 * b, 0.07, 0.08 * b);
    const hand = new THREE.Object3D(); hand.position.y = -0.7; sh.add(hand); r.hands.push(hand); r.arms.push(sh);
  }
  for (const sx of [-1, 1]) {
    const hp = new THREE.Group(); hp.position.set(sx * 0.11 * b, 0, 0); body.add(hp);
    mk(cap(0.088 * b, 0.26), M.leg, 0, -0.25, 0, hp);
    mk(rbox(0.12 * b, 0.12, 0.06, 0.03), M.trim, 0, -0.46, 0.07 * b, hp);
    mk(cap(0.07 * b, 0.22), M.leg, 0, -0.62, 0, hp);
    mk(rbox(0.16 * b, 0.28, 0.17 * b, 0.05), M.boot, 0, -0.74, 0.005, hp);
    mk(rbox(0.15 * b, 0.09, 0.27 * b, 0.04), M.boot, 0, -0.9, 0.045, hp);
    const foot = new THREE.Object3D(); foot.position.y = -0.94; hp.add(foot); r.feet.push(foot); r.legs.push(hp);
  }
  r.cape = new Cloth(body, { w: 0.62 * b, h: 1.15, nx: 11, ny: 15, top: 0.7, z: -0.18 * b, mat: M.cape, bulk: b });
  if (M.capeClasp) for (const sx of [-1, 1]) mk(SPH, M.capeClasp, sx * 0.17 * b, 0.68, 0.02, body, 0.045, 0.045, 0.03);
  root.traverse(x => { if (x.isMesh) { x.castShadow = true; x.receiveShadow = true; } });
  return r;
}

function tigerModel() {
  const fur = furTextures();
  const furMat = new THREE.MeshPhysicalMaterial({ map: fur.map, bumpMap: fur.bump, bumpScale: 2, roughness: 0.9, sheen: 1, sheenColor: new THREE.Color(0xffa050), sheenRoughness: 0.45 });
  const suit = phys({ color: 0x1a1a1d, map: carbonTex(), roughness: 0.45, clearcoat: 0.5, clearcoatRoughness: 0.4 });
  const armour = phys({ color: 0x8e1210, metalness: 0.55, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.15 });
  const gold = phys({ color: 0xd8a028, metalness: 1, roughness: 0.28 });
  const black = phys({ color: 0x141416, metalness: 0.6, roughness: 0.35, clearcoat: 1 });
  const m = { torso: suit, chest: armour, trim: gold, hips: suit, head: furMat, neck: furMat, shoulder: armour, arm: furMat, fore: furMat, glove: black, leg: suit, boot: armour,
    cape: phys({ color: 0x8a0c0c, roughness: 0.75, sheen: 1, sheenColor: new THREE.Color(0xff6a50), sheenRoughness: 0.5, side: THREE.DoubleSide }), capeClasp: gold };
  const r = buildRig({ bulk: 1.4, mats: m });
  addShells(r.skull, fur, 5, 0.03); for (const f of r.furMeshes) addShells(f, fur, 4, 0.02);
  const h = r.head; const white = phys({ color: 0xf2ece0, roughness: 0.85, sheen: 1, sheenColor: new THREE.Color(0xffffff) }), nose = phys({ color: 0x1a1210, roughness: 0.4, clearcoat: 1 });
  mk(SPH, white, 0, -0.045, 0.12, h, 0.08, 0.06, 0.07); mk(SPH, white, 0, -0.09, 0.1, h, 0.06, 0.035, 0.05);
  mk(SPH, nose, 0, -0.01, 0.19, h, 0.03, 0.02, 0.02);
  const eye = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.5, 2.6, 0.3) });
  for (const sx of [-1, 1]) {
    const ear = mk(new THREE.ConeGeometry(0.05, 0.11, 12), furMat, sx * 0.105, 0.13, -0.02, h); ear.rotation.z = -sx * 0.45; ear.scale.z = 0.5;
    mk(SPH, eye, sx * 0.055, 0.025, 0.125, h, 0.022, 0.012, 0.01);
    mk(SPH, furMat, sx * 0.095, -0.06, 0.06, h, 0.06, 0.06, 0.05); // cheek ruff
  }
  r.flames = []; r.flameMat = flameMat();
  for (let k = 0; k < 8; k++) { const f = mk(new THREE.ConeGeometry(0.045, 0.24, 10, 4, true), r.flameMat, 0, 0.15 + 0.03 * Math.sin(k / 7 * Math.PI), 0.11 - k * 0.035, h); f.rotation.x = -0.5 - k * 0.04; f.castShadow = false; r.flames.push(f); }
  for (const hand of r.hands) for (let k = -1; k <= 1; k++) { const c = mk(new THREE.ConeGeometry(0.014, 0.09, 8), white, k * 0.045, -0.02, 0.07, hand); c.rotation.x = Math.PI * 0.8; }
  // glowing knuckle seams
  const ember = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 1.2, 0.2) });
  for (const a of r.arms) mk(rbox(0.16, 0.012, 0.012, 0.005), ember, 0, -0.6, 0.12, a);
  return r;
}
function centurionModel() {
  const white = phys({ color: 0xf0f0ec, roughness: 0.38, clearcoat: 0.6, clearcoatRoughness: 0.3, sheen: 0.4, sheenColor: new THREE.Color(0xffffff) });
  const gold = phys({ color: 0xe2b040, metalness: 1, roughness: 0.22, clearcoat: 0.6 });
  const skin = phys({ color: 0xd9a07a, roughness: 0.6, sheen: 0.3, sheenColor: new THREE.Color(0xffd0b0) });
  const m = { torso: white, chest: gold, trim: gold, hips: white, head: skin, neck: skin, shoulder: white, arm: white, fore: white, glove: gold, leg: white, boot: gold,
    cape: phys({ color: 0xf6f4ee, roughness: 0.7, sheen: 1, sheenColor: new THREE.Color(0xfff2d0), sheenRoughness: 0.4, side: THREE.DoubleSide }), capeClasp: gold };
  const r = buildRig({ bulk: 1.05, mats: m });
  const eye = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 2.6, 3.2) });
  for (const sx of [-1, 1]) mk(SPH, eye, sx * 0.04, 0.02, 0.112, r.head, 0.02, 0.009, 0.01);
  mk(new THREE.SphereGeometry(0.128, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2.1), phys({ color: 0x2c1e14, roughness: 0.55, sheen: 1, sheenColor: new THREE.Color(0x8a6040) }), 0, 0.015, -0.012, r.head, 1, 1.05, 1.05);
  mk(SPH, skin, 0, -0.07, 0.07, r.head, 0.07, 0.05, 0.06); // jaw
  return r;
}

export const HERO_DEFS = {
  tiger: { name: 'TEMPER TIGER', height: 2.28, holdGap: 0.21, build: tigerModel, run: 15, sprint: 26, fly: 90, flyBoost: 320, flyAccel: 3.5, turn: 3, tackleSpeed: 210, mass: 1.3,
    capeColor: 0xb01010, style: 'fire' },
  centurion: { name: 'CENTURION', height: 1.83, build: centurionModel, run: 16, sprint: 34, fly: 90, flyBoost: 320, flyAccel: 3.5, turn: 7, style: 'clean', tackleSpeed: 240, mass: 1.0,
    clavLift: 0 }, // shoulder layer: corr_* morph targets in cent_skinned.glb are always driven; clavLift = optional clavicle lift (0 = off, try 0.3)
  // the two villains (enemies; main.js also makes a dedicated playable Villain A character / Villain B ally): Centurion's rig + moves, no beams / roar / specials,
  // 1000 HP each, flying in Ben's reference pose (chest leading, body ~46 deg from vertical, arms swept back)
  villainA: { name: 'VILLAIN A', height: 1.83, build: centurionModel, run: 16, sprint: 34, fly: 90, flyBoost: 320, flyAccel: 3.5, turn: 7, style: 'clean', tackleSpeed: 240, mass: 1.0,
    villain: true, hp: 1000, flyPitch: 0.8, flyHand: 'spread', color: '#d8dce4', thumbTuck: [0.5, 0.3, 0, 0] },
  villainB: { name: 'VILLAIN B', height: 1.83, build: centurionModel, run: 16, sprint: 34, fly: 90, flyBoost: 320, flyAccel: 3.5, turn: 7, style: 'clean', tackleSpeed: 240, mass: 1.0,
    villain: true, hp: 1000, flyPitch: 0.8, flyHand: 'spread', color: '#e8c070', thumbTuck: [0.5, 0.3, 0, 0] },
  // Thrug reuses Villain A's 1.83 m rig with a *proportional* scale-up to Tiger height (no X/Z bulk inflate).
  // Body-shape hook: def.bodyMorph / def.bodyBones or Hero.bodyShapeHooks.villainC (morph targets or bone scales)
  // from /workspace/gideon/thrug_body/ can be dropped in later — do not invent a mesh reshape here.
  // flyPose / flyClip / flyBones / flyHand: hook for a unique flight pose (arms by his sides, slightly bent,
  // one knee slightly bent). Gideon is authoring the exact pose in /workspace/gideon/villain3_pose/. Until a
  // fly_villainC (or flyClip) clip / flyBones map is dropped in, this falls back to Villain A's fly_hover / fly_fast
  // and the 'spread' hand pose. Used whether C is an enemy, a playable hero, or an ally.
  villainC: { name: 'THRUG', height: 2.13, build: centurionModel, run: 16, sprint: 42.5, fly: 168.75, flyBoost: 600, flyAccel: 3.5, turn: 6, style: 'clean', tackleSpeed: 240, mass: 1.3,
    villain: true, hp: 3000, punchPower: 1.5, flyPitch: 1.48, flyHand: 'villainC', thumbTuck: [0.5, 0.3, 0, 0], // flyPitch 1.48: face-down, level
    color: '#d02030', scaleRig: true, tornado: true, flightBoomScale: 1.65, tornadoBoomScale: 2.2, grabSpeed: 3,
    flyPose: 'villainC', flyClip: 'fly_thrug_centurion', flyClipCruiseOnly: true, flyBones: null, // FGD-39: Centurion's arms-ahead cruise pose (was fly_villain3_armsdown)
    bodyMorph: { thrug_muscle: 1 }, bodyBones: null }, // modest Thrug-only body morph in villain_a_skinned.glb (Villain A keeps weight 0)  // SWAT grunt (model by Gideon, /workspace/gideon/swat): a basic human. Villain A's skeleton, bone names and clips with its own
  // low-poly mesh (4.4k tris LOD0 / 1.9k LOD1, one material, one 512 texture shared by every clone). Authored on the 1.83 m rig;
  // scaleRig shrinks it to 1.73 m. On foot only (the AI never flies), punch only (combat.swatInput), 1 HP, his punches do no damage,
  // and mass 1.0 (same as Villain A / B) so he flies just as far as the other enemies when hit (Ben t200u). run / sprint are human speeds (the AI gets x1.09: ~9.3 / 12 m/s).
  swat: { name: 'SWAT', height: 1.73, build: centurionModel, run: 8.5, sprint: 11, fly: 90, flyBoost: 320, flyAccel: 3.5, turn: 7, style: 'clean', tackleSpeed: 60, mass: 1.0,
    villain: true, swat: true, hp: 1, flyPitch: 0.8, flyHand: 'fist', color: '#ff3b3a', scaleRig: true, thumbTuck: [0.5, 0.3, 0, 0] },
};
// Black Feud: playable speedster (no flight). Placeholder body = a recoloured clone of Villain A's GLB (js/blackfeud.js).
// Same run / sprint numbers and sprint cycle as Centurion; LS / B while sprinting = DOUBLE SPRINT (2x the sprint speed again).
// Sprinting into a building runs straight up it (wallRun). Grabs stay on the ground; his 'drive' out of the hold is a run with
// both hands round the enemy's neck instead of the flying tackle. Counter = Centurion's double kick at kickRate x speed.
HERO_DEFS.blackFeud = { name: 'BLACK FEUD', height: 1.83, build: centurionModel, run: 16, sprint: 34, fly: 90, flyBoost: 320, flyAccel: 3.5, turn: 7, style: 'speed', tackleSpeed: 90, mass: 1.0,
  noFly: true, lightning: true, doubleSprint: 2, wallRun: false, /* Ben t293u: Black Feud no longer runs up buildings (was wallRun: true) */ kickRate: 2, carryT: 1.6, punchKbMul: 0.5, /* Ben t251u: his punches knock back half as hard as Villain A's (knockback only, damage unchanged) */ flyHand: 'fist', thumbTuck: [0.5, 0.3, 0, 0], sprintArmSpread: 6, source: 'villainA' };
// Nolan (Ben t336u): playable character + ally. Centurion's design, stats, flight, cape, animations and sounds (same 55-bone
// Centurion rig, assets/nolan_skinned.glb by Gideon: Centurion's suit recoloured, Vertrumite head). No special move (noSpecial:
// RT does nothing, the AI never picks a beam for him) and Thrug's neck-hold toss instead of the spin throw (neckToss).
HERO_DEFS.nolan = { name: 'NOLAN', height: 1.83, build: centurionModel, run: 16, sprint: 34, fly: 90, flyBoost: 320, flyAccel: 3.5, turn: 7, style: 'clean', tackleSpeed: 240, mass: 1.0,
  clavLift: 0, noSpecial: true, neckToss: true };
export const PLAYABLE = ['tiger', 'centurion'];
export const VILLAINS = ['villainA', 'villainB'];

// Super speed (LS / B while flying): top speed = boost top speed x SUPER_MULT
// Flight banking (rad): max roll ~20 deg cruising, ~27 deg at boost speed
// cape flutter (rad): amplitude a0 hovering -> a0+a1 at boost speed (+a2 beyond), frequency f0 -> f0+f1 Hz
export const CAPE = { a0: 0.05, a1: 0.2, a2: 0.08, f0: 1.1, f1: 4.2 };
// finger layer presets (radians): prox/dist = knuckle / finger curl toward the palm, spread = fan, thumb = thumb curl,
// wrist = hand flex (negative = bent back, palm facing away like a thruster)
export const HAND_POSES = {
  fist:    { prox: 1.5, dist: 1.6, spread: 0, thumb: 0.95, wrist: 0 },
  open:    { prox: -0.12, dist: -0.06, spread: 0.24, thumb: -0.3, wrist: -0.85 }, // Tiger flying: fingers splayed, palms pushed back (Endeavor)
  knife:   { prox: 0.02, dist: 0, spread: -0.03, thumb: 0.3, wrist: 0 },         // Centurion flying: flat blade hands, fingers together
  relaxed: { prox: 0.4, dist: 0.5, spread: 0.04, thumb: 0.3, wrist: 0 },
  claw:    { prox: 0.55, dist: 0.95, spread: 0.28, thumb: 0.45, wrist: -0.25 },
  spread:  { prox: 0.06, dist: 0.05, spread: 0.2, thumb: 0.05, wrist: -0.3 },          // villains flying: open hands trailing behind (pose ref)
  // Villain C flight-hand hook: currently a copy of 'spread'. Replace this (and/or drop in flyBones / a fly_c clip)
  // when the unique arms-by-sides pose is ready — do not invent the pose here.
  villainC:{ prox: 0.85, dist: 0.95, spread: 0.02, thumb: 0.45, wrist: 0.08 },         // flying: loose, half-curled fists (arms-down clip)
};
export const BANK = { gain: 0.32, max: 0.35, boostExtra: 0.12, dead: 0.04, rate: 4 };
const SUPER_MULT = 1.45; // 2.5 (800 m/s) -> 1.9 (608) -> 1.45: Ben "slow it by half" = half the bonus over boost -> 464 m/s (boost 320)
// Tiger's flight jets: an open flaring plume (narrow nozzle at the fist/boot, widening behind), base at origin, tail at +Y
const PLUME_GEO = (() => { const g = new THREE.CylinderGeometry(0.3, 0.075, 1, 18, 10, true); g.translate(0, 0.5, 0); return g; })();
// heat: 0 = idle flicker ... 1 = full boost ... ~2.5 = sonic-boom afterburner. Colour runs orange -> yellow -> white-hot with a
// blue core at high heat; the plume swells and roils harder as heat rises. core = 1 for the inner white/blue cone.
const jetMat = (core) => new THREE.ShaderMaterial({ uniforms: { t: { value: 0 }, heat: { value: 0 }, core: { value: core } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
  vertexShader: `varying vec2 vUv; varying float vFac; uniform float t, heat, core; void main(){ vUv = uv; vec3 p = position; float k = uv.y;
    float sw = 1.0 + (0.55 + 0.35 * core) * heat * k * (1.0 - 0.5 * k) + 0.12 * sin(t * 27.0 + k * 13.0 + p.x * 40.0) * k * (0.6 + heat);
    p.xz *= sw; p.x += sin(t * 17.0 + k * 9.0) * 0.035 * k * (1.0 + heat); p.z += cos(t * 13.0 + k * 7.0) * 0.03 * k * (1.0 + heat);
    vec4 mv = modelViewMatrix * vec4(p, 1.0); vec3 n = normalize(normalMatrix * normal); vFac = abs(dot(n, normalize(-mv.xyz))); gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `varying vec2 vUv; varying float vFac; uniform float t, heat, core; void main(){ float y = vUv.y;
    float n = sin(y * 18.0 - t * (24.0 + 14.0 * heat) + vUv.x * 31.4) * 0.5 + 0.5, n2 = sin(y * 7.0 - t * 15.0 - vUv.x * 12.566) * 0.5 + 0.5;
    float a = pow(1.0 - y, 1.1 + core) * (0.5 + 0.5 * n * n2) * pow(vFac, 1.4) * smoothstep(0.0, 0.06, y + 0.02);
    float h = clamp(heat, 0.0, 2.5);
    vec3 hot = mix(vec3(6.0, 3.6, 1.1), vec3(6.5, 5.6, 4.2), smoothstep(0.5, 1.4, h)); hot = mix(hot, vec3(3.6, 4.6, 8.0), smoothstep(1.2, 2.2, h) * core);
    vec3 c = mix(hot, vec3(4.5, 1.2, 0.18), smoothstep(0.05 + 0.2 * h, 0.55 + 0.25 * h, y)); c = mix(c, vec3(2.2, 0.25, 0.04), smoothstep(0.6, 1.0, y));
    a *= (0.75 + 0.4 * min(h, 1.6)) * (core > 0.5 ? 1.3 : 1.0); gl_FragColor = vec4(c * a, a); }` });
const NO_INP = { moveX: 0, moveY: 0, jump: false, jumpPressed: false, jumpReleased: false, boost: 0, descend: 0, cancelPressed: false };
const _v = new THREE.Vector3();
const lerpAng = (a, b, t) => { let d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; return a + d * t; };


// ---------- game-ready GLB models ----------
// Rigged + animated heroes (skeleton, skinned body/cape LOD0+LOD1, mohawk on the head bone, 12 clips).
const SKINNED_FILES = { tiger: './assets/tiger_skinned.glb', centurion: './assets/cent_skinned.glb', villainA: './assets/villain_a_skinned.glb', villainB: './assets/villain_b_skinned.glb', swat: './assets/swat_skinned.glb', blackFeud: './assets/black_feud_skinned.glb', villainC: './assets/thrug_skinned.glb', nolan: './assets/nolan_skinned.glb' };
// Same models with the textures re-encoded as KTX2 / Basis (GPU-compressed: ~1/4 - 1/8 of the texture memory). Built from the files above by
// tools/ktx2/convert_all.sh (the originals are untouched). If one fails to load (no transcoder / unsupported browser) the original is used;
// add ?nokx to the URL to skip them entirely.
const KTX2_DIR = './assets/ktx2/';
const ktx2Url = url => KTX2_DIR + url.split('/').pop();
// Older unrigged LOD models: only loaded if the rigged file fails (or with ?legacy in the URL).
const MODEL_FILES = {
  tiger: [0, 1, 2].map(i => `./assets/tiger_game_lod${i}_meshopt.glb`),
  centurion: [0, 1, 2].map(i => `./assets/cent_game_lod${i}_meshopt.glb`),
  villainA: [0, 1, 2].map(i => `./assets/cent_game_lod${i}_meshopt.glb`), // (no static fallback of their own: Centurion's)
  villainB: [0, 1, 2].map(i => `./assets/cent_game_lod${i}_meshopt.glb`),
  swat: [], // (rigged GLB only: no static fallback; the squad just doesn't spawn if it fails to load)
  blackFeud: [], // (rigged GLB only: if it fails, prepareBlackFeud falls back to the recoloured Villain A clone)
  villainC: [], // (rigged GLB only: if it fails, adoptThrugModel falls back to the Villain A shader clone)
  nolan: [], // (rigged GLB only: if it fails, Nolan stays out of the roster)
};

function prepareMeshes(root) {
  root.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap']) {
        if (m[k]) { m[k].anisotropy = 8; m[k].needsUpdate = true; }
      }
      // Keep baked emissive punchy so bloom can pick up fists, eyes and the mohawk.
      if (m.emissiveMap && m.emissiveIntensity < 1.5) m.emissiveIntensity = 2.5;
    }
  });
}

function collectMohawks(root) {
  const named = [];
  root.traverse(o => { if (/mohawk/i.test(o.name || '')) named.push(o); });
  // Prefer the top-most "Mohawk" node so we scale the already-transformed meshopt pivot.
  const nodes = named.filter(o => !named.includes(o.parent));
  const mats = [];
  for (const n of nodes) {
    n.userData.baseScale = n.scale.clone();
    n.traverse(o => {
      if (!o.isMesh) return;
      if ([].concat(o.material).some(m => m && (m.transparent || m.alphaTest > 0))) o.castShadow = false; // fire cards (alpha-blended or alpha-tested): no card-shaped shadows
      const list = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of list) if (m && !mats.includes(m)) { m.userData.baseEmissive = m.emissiveIntensity || 3; mats.push(m); }
    });
  }
  return { nodes, mats };
}

function attachPointsFromModel(source, parent) {
  parent.updateMatrixWorld(true);
  const inv = parent.matrixWorld.clone().invert();
  const xs = [], ys = [], zs = [];
  const v = new THREE.Vector3();
  source.traverse(o => {
    if (!o.isMesh || /mohawk/i.test(o.name || '')) return;
    const attr = o.geometry?.attributes?.position; if (!attr) return;
    o.updateMatrixWorld(true);
    for (let i = 0; i < attr.count; i++) {
      v.fromBufferAttribute(attr, i).applyMatrix4(o.matrixWorld).applyMatrix4(inv);
      xs.push(v.x); ys.push(v.y); zs.push(v.z);
    }
  });
  const mk = (x, y, z, name) => { const p = new THREE.Object3D(); p.name = name; p.position.set(x, y, z); parent.add(p); return p; };
  if (!ys.length) {
    const h = 1.8;
    return { hands: [mk(-0.35, h * 0.55, 0.05, 'handL'), mk(0.35, h * 0.55, 0.05, 'handR')], feet: [mk(-0.15, 0.05, 0.05, 'footL'), mk(0.15, 0.05, 0.05, 'footR')] };
  }
  const n = ys.length;
  const minY = Math.min(...ys), maxY = Math.max(...ys), h = Math.max(0.1, maxY - minY);
  const footCut = minY + Math.min(0.14, h * 0.08);
  const foot = { L: [], R: [] };
  for (let i = 0; i < n; i++) if (ys[i] <= footCut) (xs[i] < 0 ? foot.L : foot.R).push(i);
  const lowestMean = (idx, fallback) => {
    if (!idx.length) return fallback;
    const cut = minY + 0.05;
    const low = idx.filter(i => ys[i] <= cut);
    const use = low.length ? low : idx;
    let x = 0, y = 0, z = 0;
    for (const i of use) { x += xs[i]; y += ys[i]; z += zs[i]; }
    return [x / use.length, y / use.length, z / use.length];
  };
  const y0 = 0.4 * h, y1 = 0.72 * h;
  const mid = { L: [], R: [] };
  for (let i = 0; i < n; i++) if (ys[i] >= y0 && ys[i] <= y1) (xs[i] < 0 ? mid.L : mid.R).push(i);
  const extremeMean = (idx, sign, fallback) => {
    if (!idx.length) return fallback;
    let maxA = 0;
    for (const i of idx) maxA = Math.max(maxA, Math.abs(xs[i]));
    const thr = maxA * 0.92;
    const ext = idx.filter(i => Math.abs(xs[i]) >= thr);
    const use = ext.length ? ext : idx;
    let x = 0, y = 0, z = 0;
    for (const i of use) { x += xs[i]; y += ys[i]; z += zs[i]; }
    return [x / use.length, y / use.length, z / use.length];
  };
  const fL = lowestMean(foot.L, [-0.18, 0.04, 0.04]), fR = lowestMean(foot.R, [0.18, 0.04, 0.04]);
  const hL = extremeMean(mid.L, -1, [-0.4, minY + h * 0.55, 0]), hR = extremeMean(mid.R, 1, [0.4, minY + h * 0.55, 0]);
  return {
    hands: [mk(hL[0], hL[1], hL[2], 'handL'), mk(hR[0], hR[1], hR[2], 'handR')],
    feet: [mk(fL[0], fL[1], fL[2], 'footL'), mk(fR[0], fR[1], fR[2], 'footR')],
  };
}

export async function preloadHeroModels(onProgress, renderer) {
  try {
    if (MeshoptDecoder.ready) await MeshoptDecoder.ready;
  } catch (e) { console.warn('MeshoptDecoder.ready failed', e); }
  const manager = new THREE.LoadingManager();
  manager.onProgress = (url, loaded, total) => { onProgress?.(loaded / Math.max(1, total), url); };
  const loader = new GLTFLoader(manager);
  loader.setMeshoptDecoder(MeshoptDecoder);
  let ktx2 = null; // Basis transcoder (vendored in js/vendor/basis, no CDN); needs the renderer to know which GPU formats exist
  const useKtx2 = !!renderer && !/[?&]nokx\b/.test(location.search);
  if (useKtx2) { try { ktx2 = new KTX2Loader(manager).setTranscoderPath('./js/vendor/basis/').detectSupport(renderer); loader.setKTX2Loader(ktx2); } catch (e) { console.warn('KTX2Loader unavailable', e); ktx2 = null; } }
  const loadGltf = (url) => new Promise((resolve, reject) => { loader.load(url, resolve, undefined, reject); });
  const keys = Object.keys(MODEL_FILES);
  const legacy = typeof location !== 'undefined' && /[?&]legacy\b/.test(location.search);
  const result = {};
  // 1) rigged models
  if (!legacy) {
    const loadSkinned = key => ktx2
      ? loadGltf(ktx2Url(SKINNED_FILES[key])).catch(e => { console.warn('KTX2 model failed, using the WebP original:', key, e); return loadGltf(SKINNED_FILES[key]); })
      : loadGltf(SKINNED_FILES[key]);
    await Promise.all(keys.map(key => loadSkinned(key).then(gltf => {
      if (!gltf.animations?.length) throw new Error('no animations in ' + SKINNED_FILES[key]);
      prepareMeshes(gltf.scene);
      result[key] = { skinned: gltf };
    }).catch(e => console.warn('Rigged model failed, falling back to static LODs:', SKINNED_FILES[key], e))));
  }
  // 2) fallback: static LOD models for any hero whose rigged file did not load
  const need = keys.filter(k => !result[k]);
  const slots = Object.fromEntries(need.map(k => [k, []]));
  const jobs = [];
  for (const key of need) {
    MODEL_FILES[key].forEach((url, i) => {
      jobs.push(loadGltf(url).then(gltf => {
        prepareMeshes(gltf.scene);
        slots[key][i] = gltf.scene;
      }).catch(e => {
        console.warn('Failed to load', url, e);
        if (i === 0) slots[key].failed = true;
      }));
    });
  }
  await Promise.all(jobs);
  for (const key of need) {
    const scenes = (slots[key] || []).filter(Boolean);
    result[key] = (!slots[key].failed && scenes.length) ? scenes : null;
  }
  ktx2?.dispose?.(); // frees the transcoder workers (textures are already decoded)
  onProgress?.(1, 'done');
  return result;
}

// Centurion fly_fast local rotations (first key), body + arms + legs; finger bones are left to the hand layer.
const CENT_FLY_FAST_Q = Object.fromEntries(Object.entries({
  'chest': [-0.27833, 0.00000, 0.00000, 0.96049],
  'foot.L': [0.02051, 0.35026, 0.01474, 0.93631],
  'foot.R': [0.02112, -0.29298, -0.01386, 0.95578],
  'forearm.L': [-0.00391, -0.12262, -0.03455, 0.99184],
  'forearm.R': [-0.00623, 0.05765, 0.03421, 0.99773],
  'hand.L': [0.02222, 0.85333, -0.00024, -0.52089],
  'hand.R': [-0.02185, 0.73504, 0.00409, 0.67766],
  'head': [-0.42375, 0.00000, 0.00000, 0.90578],
  'hips': [0.70642, 0.00000, 0.00000, 0.70779],
  'neck': [0.02362, 0.00000, 0.00000, 0.99972],
  'root': [0.70711, 0.00000, 0.00000, -0.70711],
  'shin.L': [0.00900, -0.05274, 0.00864, 0.99853],
  'shin.R': [0.00482, 0.03769, -0.00815, 0.99924],
  'shoulder.L': [-0.37406, -0.50923, -0.43708, 0.64009],
  'shoulder.R': [-0.38213, 0.50326, 0.42867, 0.64572],
  'spine': [0.03961, 0.00000, 0.00000, 0.99922],
  'thigh.L': [0.99584, 0.01019, 0.08646, -0.02692],
  'thigh.R': [0.99623, -0.01001, -0.08035, -0.03104],
  'toe.L': [0.04404, 0.39339, -0.18238, 0.90003],
  'toe.R': [0.01624, -0.39977, 0.19148, 0.89625],
  'upper_arm.L': [0.50188, -0.35750, -0.22749, 0.75403],
  'upper_arm.R': [0.48091, 0.41304, 0.27104, 0.72433],
  'upper_chest': [0.08997, 0.00000, 0.00000, 0.99594],
}).map(([n, q]) => [n.replace(/\./g, ''), q])); // loaded clips name bones without the dot (upper_armL)
function buildThrugCenturionFlyClip(src) {
  const clip = src.clone(); clip.name = 'fly_thrug_centurion';
  for (const tr of clip.tracks) {
    const i = tr.name.lastIndexOf('.'); const bone = tr.name.slice(0, i), prop = tr.name.slice(i + 1);
    const q = prop === 'quaternion' && CENT_FLY_FAST_Q[bone];
    if (q) for (let k = 0; k < tr.values.length; k += 4) tr.values.set(q, k);
  }
  return clip;
}
const SKIN_LOOPS = new Set(['idle', 'run', 'run_sprint', 'air', 'fly_hover', 'fly_fast', 'fly_boost', 'tackle', 'fall', 'down', 'sprint_super', 'leg_grabbed_hang']);
// clips whose playhead is driven from game state (attack timers, knockback, get-up progress)
const SKIN_DRIVEN = new Set(['blast', 'punch', 'hit', 'getup', 'crouch', 'counter_kick', 'counter_slam', 'land_boom', 'leg_grab_spin', 'leg_counter_curl_punch']);
// rival AI moves a little faster than the player on the same hero (run / sprint / flight / boost / tackle)
export const AI_SPEED = 1.09;
// the player's grab (tackle) is quicker than the villains' (Ben): harder launch, faster drive and turn-in to contact,
// shorter arm wind-up, quicker settle into the choke hold. Villain grab timing is unchanged.
export const PLAYER_GRAB = { launch: 0.9, speed: 1.3, accel: 22, armT: 0.07, settle: 14 };
// grounded super sprint (LS click on the ground): multiple of run speed
// villain sonic boom on boost: cooldown (s), audio reference distance (m: half volume at ~ref)
export const VBOOM = { cd: 4, ref: 60 };
export const SPRINT = { mult: 3.5, accel: 3.2, stopT: 0.22, boomR: 14 };
// Black Feud's vertical wall-run: sprinting into a building face (moving into it at > minInto m/s) taller than minH runs straight up it at
// the current sprint speed (>= minSpeed); he vaults onto the roof at the top. Jump (A) or pulling the stick away kicks off the wall.
export const WALLRUN = { minInto: 8, minH: 2.5, minSpeed: 24, stick: 2, vault: 6, kickOff: 14, kickUp: 11, blend: 12 };
// superhero 'boom' landing: stop dead, then a short recovery before control returns
export const LANDING = { min: 0.3, max: 0.5, full: 70, softMax: 16 };
// impact speed -> 'momentum' speed fed to the crater/dust scaling (heavier heroes hit harder)
export const momentumSpeed = (speed, mass = 1) => speed * (0.6 + 0.4 * mass);
const AI_KEYS = ['run', 'sprint', 'fly', 'flyBoost', 'tackleSpeed'];
const CHASE_KEYS = ['run', 'sprint', 'fly']; // the chase bonus leaves flyBoost / tackle alone so boosting away still escapes
export const MAX_HP = 3000; // each hero's health (bars and HP numbers show /3000)
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _ax = new THREE.Vector3(), _qI = new THREE.Quaternion();
const _coilUp = new THREE.Vector3(), _coilFront = new THREE.Vector3();
const _cq = new THREE.Quaternion(), _cp = new THREE.Quaternion(), _cd = new THREE.Quaternion(), _cv = new THREE.Vector3(), _cv2 = new THREE.Vector3(), _cf = new THREE.Vector3(), _cr = new THREE.Vector3(), _cu = new THREE.Vector3(), _c1 = new THREE.Vector3(), _c2 = new THREE.Vector3(), _c3 = new THREE.Vector3(), _c4 = new THREE.Vector3();
// ---------- ragdoll joint layer ----------
// Each driven bone gets a 3-DOF offset rotation (bone-local rotation vector) on top of the clip pose, integrated as a
// damped pendulum: gravity, the body's linear/angular acceleration and spin (centrifugal) swing it, a weak spring pulls
// it back toward the pose, and per-joint limits keep it human (elbows/knees are one-way hinges, spine stays modest).
// lim = [xMin, xMax, yMin, yMax, zMin, zMax] in radians; k = spring, c = damping, len = bone reach (m)
const RAG_JOINTS = [
  ['spine', [-0.4, 0.4, -0.3, 0.3, -0.3, 0.3], 30, 5, 0.25],
  ['chest', [-0.3, 0.3, -0.25, 0.25, -0.25, 0.25], 30, 5, 0.2],
  ['upper_chest', [-0.25, 0.25, -0.2, 0.2, -0.2, 0.2], 30, 5, 0.2],
  ['neck', [-0.5, 0.5, -0.6, 0.6, -0.4, 0.4], 14, 4, 0.15],
  ['head', [-0.45, 0.45, -0.5, 0.5, -0.35, 0.35], 14, 4, 0.2],
  ['upper_arm.L', [-1.5, 1.5, -0.7, 0.7, -1.4, 1.4], 3, 2.2, 0.3],
  ['upper_arm.R', [-1.5, 1.5, -0.7, 0.7, -1.4, 1.4], 3, 2.2, 0.3],
  ['forearm.L', 'elbow', 4, 2.4, 0.28],
  ['forearm.R', 'elbow', 4, 2.4, 0.28],
  ['thigh.L', [-1.0, 1.0, -0.35, 0.35, -0.6, 0.6], 6, 3, 0.42],
  ['thigh.R', [-1.0, 1.0, -0.35, 0.35, -0.6, 0.6], 6, 3, 0.42],
  ['shin.L', 'knee', 6, 3, 0.42],
  ['shin.R', 'knee', 6, 3, 0.42],
];
const lockedHitReact = h => !!(h.grabbedBy || h.legGrabbedBy || h.slammedBy || h.finishedBy);
const RAG_CLOTH = ['cape_L1', 'cape_L2', 'cape_L3', 'cape_L4', 'cape_M1', 'cape_M2', 'cape_M3', 'cape_M4', 'cape_R1', 'cape_R2', 'cape_R3', 'cape_R4', 'tail1', 'tail2', 'tail3'];
const _rq = new THREE.Quaternion(), _rqi = new THREE.Quaternion(), _rd = new THREE.Vector3(), _rp = new THREE.Vector3(), _rr = new THREE.Vector3(), _ra = new THREE.Vector3(), _rt = new THREE.Vector3(), _rg = new THREE.Vector3(), _rw = new THREE.Vector3(), _rdw = new THREE.Vector3(), _rhip = new THREE.Vector3(), _rf1 = new THREE.Vector3(), _rf2 = new THREE.Vector3(), _rf3 = new THREE.Vector3();
function buildRagdoll(B, root, clips) {
  const animated = new Set(); for (const c of Object.values(clips)) for (const t of c.tracks) animated.add(t.name.split('.').slice(0, -1).join('.').replace(/[.\s]/g, ''));
  root.updateMatrixWorld(true);
  const toRoot = (bone, local) => root.worldToLocal(bone.localToWorld(local.clone()));
  const joints = [];
  const add = (name, lim, k, c, len, cloth) => {
    const bone = B(name); if (!bone) return;
    let L = lim;
    if (lim === 'elbow' || lim === 'knee') { // find the hinge axis/sign from the rest pose: knees fold the foot back (-Z), elbows bring the hand forward (+Z)
      const want = lim === 'knee' ? -1 : 1, q0 = bone.quaternion.clone(), tip = new THREE.Vector3(0, len, 0);
      let best = null;
      for (const ax of ['x', 'z']) for (const sg of [1, -1]) {
        const e = new THREE.Vector3(); e[ax] = 1; bone.quaternion.copy(q0).multiply(new THREE.Quaternion().setFromAxisAngle(e, 0.5 * sg)); bone.updateMatrixWorld(true);
        const z = toRoot(bone, tip).z; if (!best || z * want > best.z * want) best = { ax, sg, z };
      }
      bone.quaternion.copy(q0); bone.updateMatrixWorld(true);
      const max = lim === 'knee' ? 2.1 : 2.3, s = 0.12;
      L = best.ax === 'x' ? (best.sg > 0 ? [0, max, -s, s, -s, s] : [-max, 0, -s, s, -s, s]) : (best.sg > 0 ? [-s, s, -s, s, 0, max] : [-s, s, -s, s, -max, 0]);
      L.hinge = best.ax + (best.sg > 0 ? '+' : '-');
    }
    // Hit reactions: firmer limbs that still swing, without folding elbows/knees or twisting on a bounce.
    let hitLim = null, hitK = k, hitC = c;
    if (!cloth && (name.startsWith('upper_arm') || name.startsWith('forearm') || name.startsWith('thigh') || name.startsWith('shin'))) {
      if (lim === 'elbow' || lim === 'knee') {
        const max = lim === 'elbow' ? 0.48 : 0.42;
        hitLim = [0, 1, 2].flatMap(i => {
          const hinge = Math.max(Math.abs(L[i * 2]), Math.abs(L[i * 2 + 1])) > 1;
          if (!hinge) return [-0.10, 0.10];
          return L[i * 2 + 1] > 0.12 ? [0, max] : [-max, 0];
        });
        hitK = lim === 'elbow' ? 8 : 12; hitC = lim === 'elbow' ? 3.6 : 4.4;
      } else if (name.startsWith('upper_arm')) {
        hitLim = [-0.65, 0.65, -0.30, 0.30, -0.60, 0.60]; hitK = 6; hitC = 3.2;
      } else {
        hitLim = [-0.50, 0.50, -0.22, 0.22, -0.35, 0.35]; hitK = 11; hitC = 4.2;
      }
    }
    joints.push({ name, bone, lim: L, k, c, len, cloth: !!cloth, hitLim, hitK, hitC, th: new THREE.Vector3(), w: new THREE.Vector3(), rest: animated.has(name.replace(/[.\s]/g, '')) ? null : bone.quaternion.clone() });
  };
  for (const [n, l, k, c, len] of RAG_JOINTS) add(n, l, k, c, len);
  for (const n of RAG_CLOTH) add(n, n.startsWith('tail') ? [-1.0, 1.0, -0.8, 0.8, -1.0, 1.0] : [-1.4, 1.2, -0.25, 0.25, -0.5, 0.5], 3, 1.6, n.startsWith('tail') ? 0.14 : 0.34, true);
  return { joints, hips: B('hips'), prevVel: new THREE.Vector3(), prevW: new THREE.Vector3(), active: false, w: 0 };
}

// ---------- player beam moves: Centurion eye beam / Tiger roar blast ----------
// Emitters come from the skinned body itself: head-weighted vertices in the bind pose give the face front/height.
function headPoints(scene, headBone, root) {
  root.updateMatrixWorld(true);
  let body = null; scene.traverse(o => { if (o.isSkinnedMesh && !/lod1|cape/i.test(o.name) && (!body || o.geometry.attributes.position.count > body.geometry.attributes.position.count)) body = o; });
  const pts = [];
  if (body) {
    const hi = body.skeleton.bones.indexOf(headBone), g = body.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, pos = g.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i += 1) {
      let w = 0; for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === hi) w += sw.getComponent(i, k);
      if (w < 0.6) continue;
      v.fromBufferAttribute(pos, i); body.applyBoneTransform(i, v); body.localToWorld(v); root.worldToLocal(v); pts.push(v.clone());
    }
  }
  let y0 = Infinity, y1 = -Infinity, x1 = 0; for (const p of pts) { y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); x1 = Math.max(x1, Math.abs(p.x)); }
  return { pts, y0, y1, x1, ok: pts.length > 30 };
}
const frontAt = (pts, x, y, dy, dx) => { let best = null; for (const p of pts) if (Math.abs(p.y - y) < dy && Math.abs(p.x - x) < dx && (!best || p.z > best.z)) best = p; return best; };
function emitterOn(headBone, root, p, name) { const o = new THREE.Object3D(); o.name = name; headBone.add(o); o.position.copy(headBone.worldToLocal(root.localToWorld(p.clone()))); return o; }
function findEyes(scene, headBone, root) {
  // authored emitters (eye_emit_L/R empties on the head bone, placed in the sculpted eye sockets) win over the vertex heuristic
  const named = ['eye_emit_R', 'eye_emit_L'].map(n => scene.getObjectByName(n));
  if (named.every(Boolean)) {
    root.updateMatrixWorld(true);
    return named.map(o => root.worldToLocal(o.getWorldPosition(new THREE.Vector3()))).sort((a, b) => a.x - b.x).map(p => emitterOn(headBone, root, p, 'eye'));
  }
  const H = headPoints(scene, headBone, root), out = [];
  if (H.ok) {
    const ey = H.y0 + 0.5 * (H.y1 - H.y0), ex = H.x1 * 0.36;
    for (const sx of [-1, 1]) { const best = frontAt(H.pts, sx * ex, ey, 0.025, 0.02); if (best) out.push(new THREE.Vector3(best.x, best.y, best.z + 0.004)); }
  }
  if (out.length !== 2) { // fallback: offsets from the head bone
    const hp = headBone.getWorldPosition(new THREE.Vector3()); root.worldToLocal(hp);
    out.length = 0; for (const sx of [-1, 1]) out.push(new THREE.Vector3(hp.x + sx * 0.033, hp.y + 0.08, hp.z + 0.1));
  }
  return out.map(p => emitterOn(headBone, root, p, 'eye'));
}
function findMouth(scene, headBone, root) {
  const H = headPoints(scene, headBone, root); let p = null;
  if (H.ok) { const best = frontAt(H.pts, 0, H.y0 + 0.27 * (H.y1 - H.y0), 0.03, 0.025); if (best) p = new THREE.Vector3(best.x, best.y, best.z + 0.01); }
  if (!p) { p = headBone.getWorldPosition(new THREE.Vector3()); root.worldToLocal(p); p.y += 0.03; p.z += 0.12; }
  return emitterOn(headBone, root, p, 'mouth');
}
// Pose specs are model-space offsets from the reference (idle) pose, applied parent-first:
//   rot: pitch about model X (+ = forward) · axis+ang: any model-space axis · dir: aim the bone's +Y along a model-space direction · twist: about the bone's own axis
const EYE_BEAM_POSE = [
  ['spine', { rot: -0.1 }], ['chest', { rot: -0.05 }], ['upper_chest', { rot: -0.04 }],
  ['shoulder.L', { rot: -0.08 }], ['shoulder.R', { rot: -0.08 }],
  ['neck', { rot: 0.24 }], ['head', { rot: -0.14 }],
  ['upper_arm.L', { dir: [0.2, -1, -0.24] }], ['upper_arm.R', { dir: [-0.2, -1, -0.24] }],
  ['forearm.L', { dir: [0.12, -1, -0.34] }], ['forearm.R', { dir: [-0.12, -1, -0.34] }],
  ['hand.L', { dir: [0.06, -1, -0.15] }], ['hand.R', { dir: [-0.06, -1, -0.15] }],
];
// Tiger roar: wind-up (head rears back, chest pulls up, arms drawn back) ...
const ROAR_WINDUP_POSE = [
  ['spine', { rot: -0.16 }], ['chest', { rot: -0.1 }], ['upper_chest', { rot: -0.08 }],
  ['shoulder.L', { axis: [0.2, 0, 1], ang: 0.12 }], ['shoulder.R', { axis: [0.2, 0, -1], ang: 0.12 }],
  ['neck', { rot: -0.18 }], ['head', { rot: -0.38 }],
  ['upper_arm.L', { dir: [0.75, -0.55, -0.38] }], ['upper_arm.R', { dir: [-0.75, -0.55, -0.38] }],
  ['forearm.L', { dir: [0.7, -0.4, 0.2], twist: -0.4 }], ['forearm.R', { dir: [-0.7, -0.4, 0.2], twist: 0.4 }],
  ['hand.L', { dir: [0.45, -0.75, 0.45] }], ['hand.R', { dir: [-0.45, -0.75, 0.45] }],
];
// ... then the roar: chest out, head snapped forward, shoulders hunched, arms out to the sides / slightly forward,
// claws tensed (no finger bones: wrists curled down/in + forearms twisted), legs braced wide with bent knees
const ROAR_POSE = [
  ['spine', { rot: -0.1 }], ['chest', { rot: -0.09 }], ['upper_chest', { rot: -0.09 }],
  ['shoulder.L', { axis: [0.5, 0, 1], ang: 0.24 }], ['shoulder.R', { axis: [0.5, 0, -1], ang: 0.24 }],
  ['neck', { rot: 0.36 }], ['head', { rot: -0.06 }],
  ['upper_arm.L', { dir: [0.86, -0.3, 0.42] }], ['upper_arm.R', { dir: [-0.86, -0.3, 0.42] }],
  ['forearm.L', { dir: [0.5, -0.12, 0.86], twist: -0.55 }], ['forearm.R', { dir: [-0.5, -0.12, 0.86], twist: 0.55 }],
  ['hand.L', { dir: [0.15, -0.8, 0.6], twist: -0.3 }], ['hand.R', { dir: [-0.15, -0.8, 0.6], twist: 0.3 }],
  ['thigh.L', { dir: [0.3, -1, 0.16] }], ['thigh.R', { dir: [-0.3, -1, 0.16] }],
  ['shin.L', { dir: [0.22, -1, -0.12] }], ['shin.R', { dir: [-0.22, -1, -0.12] }],
];
// Build an additive clip: keyframe 0 = reference pose; frames = [poseIndex (-1 = reference), weight] at times[]
function buildPoseClip(B, root, name, poses, times, frames) {
  root.updateMatrixWorld(true);
  const rootQi = root.getWorldQuaternion(new THREE.Quaternion()).invert();
  const modelQ = b => rootQi.clone().multiply(b.getWorldQuaternion(new THREE.Quaternion()));
  const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0);
  const bones = new Map(); // bone -> { q0, targets[] }
  for (const spec of poses) for (const [n] of spec) { const b = B(n); if (b && !bones.has(b)) bones.set(b, { q0: b.quaternion.clone(), T: [] }); }
  poses.forEach((spec, pi) => {
    for (const [n, s] of spec) {
      const b = B(n); if (!b) continue;
      const qm = modelQ(b); let offM;
      if (s.rot !== undefined) offM = new THREE.Quaternion().setFromAxisAngle(X, s.rot);
      else if (s.axis) offM = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...s.axis).normalize(), s.ang);
      else offM = new THREE.Quaternion().setFromUnitVectors(Y.clone().applyQuaternion(qm), new THREE.Vector3(...s.dir).normalize());
      const offL = qm.clone().invert().multiply(offM).multiply(qm); // model-space rotation expressed in the bone's frame
      if (s.twist) offL.multiply(new THREE.Quaternion().setFromAxisAngle(Y, s.twist));
      const T = b.quaternion.clone().multiply(offL);
      b.quaternion.copy(T); b.updateMatrixWorld(true); bones.get(b).T[pi] = T; // children are posed relative to the new parent pose
    }
    for (const [b, e] of bones) { b.quaternion.copy(e.q0); } root.updateMatrixWorld(true);
  });
  const tracks = [];
  for (const [b, e] of bones) {
    const vals = [];
    for (const [pi, k] of frames) { const T = pi >= 0 && e.T[pi] ? e.T[pi] : e.q0; const q = e.q0.clone().slerp(T, k); vals.push(q.x, q.y, q.z, q.w); }
    tracks.push(new THREE.QuaternionKeyframeTrack(b.name + '.quaternion', times, vals));
  }
  const clip = new THREE.AnimationClip(name, times[times.length - 1], tracks);
  THREE.AnimationUtils.makeClipAdditive(clip, 0);
  return clip;
}
// per hero: emitter-glow colour, clip, and how the clip time maps to the action (intro, then loop [start, start+period))
const BEAM_MOVES = {
  clean: { clip: 'eye_beam', poses: [EYE_BEAM_POSE], times: [0, 0.12, 0.3, 0.45, 0.6], frames: [[-1, 1], [0, 1], [0, 0.9], [0, 1], [0, 0.9]], loop: [0.12, 0.48] },
  fire: { clip: 'roar_blast', poses: [ROAR_WINDUP_POSE, ROAR_POSE], times: [0, 0.13, 0.24, 0.46, 0.68], frames: [[-1, 1], [0, 1], [1, 1], [1, 0.88], [1, 1]], loop: [0.24, 0.44] },
};
const _hb = new THREE.Vector3(), _hf = new THREE.Vector3(), _hq = new THREE.Quaternion(), _hq2 = new THREE.Quaternion();
const _jq = new THREE.Quaternion(), _jup = new THREE.Vector3(0, 1, 0), _jp = new THREE.Vector3(), _jv = new THREE.Vector3();
// jet particle colours: yellow, red tail, white-hot, blue core, ember start/end, heat-haze start/end
const _jc = [[3.2, 1.5, 0.3], [2.0, 0.25, 0.03], [3.6, 3.0, 2.2], [1.6, 2.4, 4.2], [1.8, 0.5, 0.07], [0.3, 0.04, 0.0], [0.3, 0.15, 0.06], [0.05, 0.035, 0.03]].map(c => new THREE.Color(...c));

const _fq = new THREE.Quaternion();
// finger bones added by tools/rig/fingers.py: index/middle/ring/pinky/thumb 1-2 per hand + palm_L/R marker empties.
// Axes are derived per bone from the palm marker so the layer doesn't depend on Blender bone roll.
const _sq1 = new THREE.Quaternion(), _sq2 = new THREE.Quaternion(), _sq3 = new THREE.Quaternion(), _sq4 = new THREE.Quaternion(), _sqI = new THREE.Quaternion(), _sv1 = new THREE.Vector3(), _sv2 = new THREE.Vector3();
// shoulder layer setup (called at load, bones in the bind pose): corrective morph indices + rest directions for the clavicle lift
function buildShoulderLayer(B, lod0, root, def) {
  const uc = B('upper_chest'), arm = B('hips') && B('hips').parent; if (!uc || !arm) return null;
  const meshes = lod0.filter(m => m.morphTargetDictionary && ['up', 'fwd', 'side'].every(n => ('corr_' + n + '_L') in m.morphTargetDictionary && ('corr_' + n + '_R') in m.morphTargetDictionary));
  const lift = def.clavLift || 0; if (!meshes.length && !lift) return null;
  root.updateMatrixWorld(true);
  const armQ = arm.getWorldQuaternion(new THREE.Quaternion()), armInv = armQ.clone().invert();
  const S = { uc, arm, meshes, lift, ucRel: armInv.clone().multiply(uc.getWorldQuaternion(new THREE.Quaternion())), sides: {} };
  for (const sd of ['L', 'R']) {
    const ua = B('upper_arm.' + sd), fa = B('forearm.' + sd), sh = B('shoulder.' + sd), hand = B('hand.' + sd); if (!ua || !fa || !sh || !hand) return null;
    const restUA = new THREE.Vector3(0, 1, 0).applyQuaternion(ua.getWorldQuaternion(new THREE.Quaternion())).applyQuaternion(armInv).normalize();
    S.sides[sd] = { ua, fa, sh, chain: [ua, fa, hand], dirs: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], restUA,
      idx: meshes.length ? ['up', 'fwd', 'side'].map(n => meshes[0].morphTargetDictionary['corr_' + n + '_' + sd]) : null };
  }
  // every LOD0 mesh carrying the morphs must use the same indices (only cent_body does)
  S.meshes = meshes.filter(m => ['L', 'R'].every(sd => ['up', 'fwd', 'side'].every((n, j) => m.morphTargetDictionary['corr_' + n + '_' + sd] === S.sides[sd].idx[j])));
  return S;
}
function buildHands(B, scene, A, k) {
  const sides = {}; let v2 = false;
  for (const sd of ['L', 'R']) {
    const hand = B('hand.' + sd), palm = scene.getObjectByName('palm_' + sd);
    if (!hand || !palm || !B('index1.' + sd)) return null;
    const pl = palm.position.clone();                                  // palm marker in hand-bone space
    const palmN = pl.clone().setY(0).normalize();                       // out of the palm, perpendicular to the hand axis
    const fingers = [];
    const idx = B('index1.' + sd).position, mid = B('middle1.' + sd).position, side = idx.clone().sub(mid);
    ['index', 'middle', 'ring', 'pinky', 'thumb'].forEach((nm, j) => {
      let pq = new THREE.Quaternion(); // hand-space rotation of the parent chain
      for (const seg of [1, 2]) {
        const b = B(nm + seg + '.' + sd); if (!b) continue;
        const rest = b.quaternion.clone(); pq = pq.clone().multiply(rest);
        const inv = pq.clone().invert(), p = palmN.clone().applyQuaternion(inv), y = new THREE.Vector3(0, 1, 0);
        p.addScaledVector(y, -p.dot(y)).normalize();
        const curl = y.clone().cross(p).normalize();                    // +angle curls the finger toward the palm
        const sideL = side.clone().applyQuaternion(inv), sgn = Math.sign(p.clone().cross(y).dot(sideL)) || 1;
        const fan = nm === 'thumb' ? 0 : sgn * (1.5 - j) / 1.5;         // index toward the thumb, pinky away
        const ws = Math.sign(p.clone().cross(y).dot(sideL)) || 1;
        const wrap = p.clone().multiplyScalar(-ws);                     // +angle swings the thumb across the fingers (toward the pinky)
        fingers.push({ bone: b, rest, seg, curl, palm: p, fan, wrap, thumb: nm === 'thumb' });
      }
    });
    const wristAx = new THREE.Vector3(0, 1, 0).cross(palmN).normalize();  // +flex toward the palm, - bends the hand back
    const jet = new THREE.Object3D(); jet.name = 'jet' + sd; hand.add(jet);
    const fistPos = new THREE.Vector3(0, 0.07 * k, 0), palmPos = pl.clone(); jet.position.copy(fistPos);
    sides[sd] = { hand, palm, palmN, palmPos, fistPos, fingers, wristAx, jet };
    if (pl.length() < 0.15 * k) v2 = true; // a real palm-centre marker (tools/rig/cent_hands): realistic hands v2
  }
  return { sides, v2, w: { fist: 0, open: 0, knife: 0, relaxed: 1, claw: 0, spread: 0, villainC: 0 }, q: { prox: 0, dist: 0, spread: 0, thumb: 0, wrist: 0 } };
}

const NECK_TOSS_DUR = 0.36; // matches NECK_TOSS.dur in combat.js (kept local to avoid an import cycle)

// Thrug headbutt counter timing. The pose is procedural because Thrug has no counter_slam clip.
export const HEADBUTT = { hitAt: 0.32, windAt: 0.19, recoverAt: 0.35, endAt: 0.72 };
const hbClamp = x => Math.max(0, Math.min(1, x));
const hbSmooth = x => { x = hbClamp(x); return x * x * (3 - 2 * x); };
export function headbuttStrike(t) {
  const u = hbClamp((t - HEADBUTT.windAt) / (HEADBUTT.hitAt - HEADBUTT.windAt));
  return u * u * (2 - u); // accelerating snap into the impact
}
function headbuttPhase(t) {
  if (t < HEADBUTT.windAt) return { back: hbSmooth(t / HEADBUTT.windAt), strike: 0 };
  if (t < HEADBUTT.hitAt) { const e = headbuttStrike(t); return { back: 1 - e, strike: e }; }
  return { back: 0, strike: 1 - hbSmooth((t - HEADBUTT.recoverAt) / (HEADBUTT.endAt - HEADBUTT.recoverAt)) };
}

// Cache forehead and face contact points from the actual skinned head, including Tiger's muzzle.
function headbuttSurface(h) {
  const A = h.anim, head = A?.B?.('head');
  if (!head) return null;
  if (A.headbuttSurface) return A.headbuttSurface;
  const up = (A.headUpLocal || new THREE.Vector3(0, 1, 0)).clone();
  const fw = (A.headForwardLocal || new THREE.Vector3(0, 0, 1)).clone();
  const side = new THREE.Vector3().crossVectors(up, fw).normalize();
  const pts = [];
  for (const m of A.lod0 || []) {
    if (!m.isSkinnedMesh || /lod1|cape/i.test(m.name) || m.userData.forceHidden) continue;
    const hi = m.skeleton.bones.indexOf(head); if (hi < 0) continue;
    const g = m.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, pos = g.attributes.position;
    if (!si || !sw || !pos) continue;
    const toBone = new THREE.Matrix4().multiplyMatrices(m.skeleton.boneInverses[hi], m.bindMatrix);
    for (let i = 0; i < pos.count; i++) {
      let w = 0;
      for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === hi) w += sw.getComponent(i, k);
      if (w < 0.6) continue;
      const p = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(toBone);
      if (Number.isFinite(p.x + p.y + p.z)) pts.push(p);
    }
  }
  let forehead = new THREE.Vector3(0, .15, .14), face = new THREE.Vector3(0, .12, .15);
  if (pts.length > 10) {
    let y0 = Infinity, y1 = -Infinity;
    for (const p of pts) { const y = p.dot(up); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const span = Math.max(.01, y1 - y0), tol = span * .10;
    const pick = (fraction, widest = false) => {
      const y = y0 + span * fraction;
      let best = null, score = -Infinity;
      for (const p of pts) {
        const dy = Math.abs(p.dot(up) - y), dx = Math.abs(p.dot(side));
        if (dx > span * .16) continue;
        if (!widest && dy > tol) continue;
        if (widest && (p.dot(up) < y0 + span * .35 || p.dot(up) > y0 + span * .75)) continue;
        const sc = p.dot(fw) - (widest ? .12 * dy : 0);
        if (sc > score) { score = sc; best = p; }
      }
      return best;
    };
    forehead = (pick(.67) || pts[0]).clone();
    // Human targets meet forehead to forehead; Tiger receives the strike on the front of his muzzle.
    face = (h.def.style === 'fire' ? pick(.40, true) : pick(.64))?.clone() || forehead.clone();
    forehead.addScaledVector(side, -forehead.dot(side));
    face.addScaledVector(side, -face.dot(side));
  }
  A.headbuttSurface = { head, forehead, face, up, fw };
  return A.headbuttSurface;
}
const TH = {
  body: new THREE.Quaternion(), q: new THREE.Quaternion(), p: new THREE.Quaternion(), d: new THREE.Quaternion(),
  target: new THREE.Quaternion(), local: new THREE.Quaternion(),
  dir: new THREE.Vector3(), palm: new THREE.Vector3(), x: new THREE.Vector3(),
  m: new THREE.Matrix4(), foot: new THREE.Quaternion(),
};

const _thCapes = ['cape_L1', 'cape_M1', 'cape_R1'];
const _thEuler = new THREE.Euler(0, 0, 0, 'YXZ'), _thY = new THREE.Vector3(0, 1, 0);
const ARM_KEYS_L = ['upper_arm.L', 'forearm.L', 'hand.L', 'thigh.L', 'shin.L', 'foot.L'];
const ARM_KEYS_R = ['upper_arm.R', 'forearm.R', 'hand.R', 'thigh.R', 'shin.R', 'foot.R'];

export class Hero {
  static legacyRun = typeof location !== "undefined" && /[?&]oldrun\b/.test(location.search); // ?oldrun: the pre-t164u retargeted run clip (review / revert)
  static bodyShapeHooks = {}; // key -> { morphs, bones } for a later Thrug-only body shape; empty until dropped in
  constructor(key, scene, effects) {
    this.key = key; this.def = HERO_DEFS[key]; this.fx = effects; this.scene = scene;
    this.rig = this.def.build(); this.rig.root.scale.setScalar(this.def.height / 1.83);
    this.rig.root.rotation.order = 'YXZ'; this.rig.body.rotation.order = 'YXZ';
    this.useGLB = false; this.useSkin = false; this.anim = null; this.landSquash = 1; this.leapStretch = 1; this.qualityName = 'High';
    scene.add(this.rig.root);
    this.pos = V(0, 0, 0); this.vel = V(); this.state = 'ground'; this.yaw = 0; this.bank = 0; this.flyBlend = 0; this.charge = 0; this.phase = 0; this.t = 0;
    this.heldJump = 0; this.sprintT = 0;
    // combat state
    this.hp = this.def.hp ?? MAX_HP; this.maxHp = this.def.hp ?? MAX_HP; this.invulnT = 0; this.slammedBy = null; this.knockT = 0; this.action = null; this.cd = { blast: 0, tackle: 0, punch: 0, dodge: 0, recover: 0, tornado: 0 };
    this.ragdoll = null; this.grabbedBy = null; this.grabbing = null; this.ko = false; this.aim = V(0, 0, 1); this.shoulders = null;
    this.hitReact = { active: false, w: 0, peak: 0, t: 0, dur: 0.55, dx: 0, dy: 0, dz: 1, seed: 0, rag: false, control: false };
    this.arm = { rx: 0, rz: 0, lx: 0, lz: 0 }; this.upright = 0; this.lastHitT = -99;
    this.superSpeed = false; this.superT = 0; this.superIdle = 0; this.boomKick = 0; this.visibleFlag = true;
    if (this.def.style === 'fire') { // world-space flame jets that follow the hand/foot anchors
      this.jetMat = jetMat(0); this.jetCoreMat = jetMat(1); this.jets = []; this.jetCores = []; this.jetI = 0; this.jetLen = 0; this.jetRate = 0; this.boostBlend = 0;
      for (let i = 0; i < 4; i++) {
        const m = new THREE.Mesh(PLUME_GEO, this.jetMat), c = new THREE.Mesh(PLUME_GEO, this.jetCoreMat);
        for (const x of [m, c]) { x.frustumCulled = false; x.castShadow = false; x.visible = false; scene.add(x); }
        m.renderOrder = 3; c.renderOrder = 4; this.jets.push(m); this.jetCores.push(c);
      }
      // hand-attached flame: particles simulated in the hero's own frame (a group that follows this.pos every frame), so the
      // plume stays glued to the palms at any flight speed; a lighter world-space trail is shed behind it
      this.jetGroup = new THREE.Group(); this.jetGroup.name = 'jetGroup'; scene.add(this.jetGroup);
      this.jetPts = new Particles(this.jetGroup, 1600, { additive: true, size: 0.42, drag: 1.2 });
      this.jetDbg = { palm: [0, 0], mesh: [0, 0], spawn: [0, 0], n: 0 };
    }
    if (this.def.style === 'fire') { this.glow = new THREE.PointLight(0xff6020, 0, 30, 1.5); this.rig.body.add(this.glow); this.glow.position.y = 0.4; }
  }
  forceFly() { // used by the AI to get airborne without button sequences
    if (this.def.noFly) return; // Black Feud never flies
    if (this.state === 'fly') return;
    if (this.def.style === 'fire') { if (this.state === 'ground') { this.vel.y = 30; this.fireBurst(this.pos, 40, 12); } this.startFly(); }
    else { if (this.state === 'ground') this.takeOff(); else this.state = 'fly'; }
  }
  setVisible(v) { this.rig.root.visible = v; this.visibleFlag = v; this.lightning?.setVisible(v); if (this.glow) this.glow.visible = v; if (this.jetGroup) this.jetGroup.visible = v; if (!v && this.jets) for (const j of [...this.jets, ...this.jetCores]) j.visible = false; }
  // LS while flying: sonic boom, then super speed until you stop flying, let go of the stick, slow down, or press LS again
  get mv() { // movement stats: the rival AI gets AI_SPEED x the player's numbers
    if (this.isPlayer !== false) return this.def;
    const cm = this.chaseMul || 1; // pursuit bonus while chasing a fleeing player (combat.aiInput, PURSUIT): cruise speeds only, never boost
    if (!this._aiDef || this._aiDef.base !== this.def || this._aiDef.cm !== cm) { const m = { ...this.def, base: this.def, cm }; for (const k of AI_KEYS) m[k] = this.def[k] * AI_SPEED * (CHASE_KEYS.includes(k) ? cm : 1); this._aiDef = m; }
    return this._aiDef;
  }
  startSprint() { // grounded super sprint: a small boom on activation
    this.superSprint = true; this.sprintIdle = 0; this.sprintTrailT = 0; this.sprintFoot = 0;
    const fire = this.def.style === 'fire', f = V(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.vel.x += f.x * this.mv.run * 1.2; this.vel.z += f.z * this.mv.run * 1.2;
    this.fx.shockwave(this.pos, fire ? 0xff7020 : 0xe8e2d0, SPRINT.boomR); this.fx.dustBurst(this.pos, 45, 16);
    if (fire) this.fireBurst(this.pos, 40, 10);
    this.boomKick = 0.6; Hero.onCrash?.(this.pos, 0.22); whooshSound(fire);
  }
  endSprint() { this.superSprint = false; this.doubleSprint = false; }
  startDoubleSprint() { // Black Feud: second press while sprinting doubles the speed again (red crack + boom)
    this.doubleSprint = true; this.sprintIdle = 0; this.doubleSprints = (this.doubleSprints || 0) + 1;
    const f = V(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.vel.x += f.x * this.mv.run * 1.5; this.vel.z += f.z * this.mv.run * 1.5;
    this.fx.shockwave(this.pos, 0xff2018, SPRINT.boomR * 1.3); this.fx.dustBurst(this.pos, 50, 20);
    this.boomKick = 0.8; Hero.onCrash?.(this.pos, 0.3); whooshSound(false);
  }
  sprintMult() { return SPRINT.mult * (this.doubleSprint ? (this.def.doubleSprint || 2) : 1); }
  sprintTrail(dt, hs) { // dust trail (+ Tiger's burning footprints)
    if (hs < 12) return;
    this.sprintTrailT -= dt;
    if (this.sprintTrailT <= 0) {
      this.sprintTrailT = 0.035; const b = V(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      this.fx.dustBurst(this.pos.clone().addScaledVector(b, 0.8), 3, 2.5 + hs * 0.05);
    }
    if (this.def.style === 'fire') {
      this.sprintFoot += dt * hs / 2.6;
      if (this.sprintFoot >= 1) {
        this.sprintFoot -= 1; this.footSide = -(this.footSide || 1);
        const r = V(Math.cos(this.yaw), 0, -Math.sin(this.yaw)), fp = this.pos.clone().addScaledVector(r, 0.22 * this.footSide); fp.y += 0.05;
        const v = V(), c0 = new THREE.Color(5, 3, 0.9), c1 = new THREE.Color(3, 0.35, 0.04);
        for (let i = 0; i < 7; i++) { v.set((Math.random() - 0.5) * 1.2, 0.6 + Math.random() * 1.6, (Math.random() - 0.5) * 1.2); this.fx.fire.emit(fp, v, 0.7 + Math.random() * 0.6, c0, c1); }
        this.footprints = (this.footprints || 0) + 1;
      }
    }
  }
  boomScale() { return (this.isPlayer && this.def.tornado) ? (this.def.flightBoomScale || 1.65) : 1; }
  notifyBoom() { const k = this.boomScale(), pushR = 22 * k; Hero.onBoom?.(this.pos, pushR, this, k); return k; }
  sonicBoom(cam) {
    const fire = this.def.style === 'fire';
    const dir = this.vel.lengthSq() > 25 ? this.vel.clone().normalize() : (cam?.forward ? cam.forward.clone() : new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw)));
    this.superSpeed = true; this.superT = 0; this.superIdle = 0; this.boomKick = 1; this.jetKick = 1;
    this.vel.addScaledVector(dir, this.def.flyBoost * 0.6);
    this.fx.sonicBoom(this.pos.clone().add(new THREE.Vector3(0, 0.4, 0)), dir, { fire, follow: this.pos, scale: this.boomScale() }); this.notifyBoom();
    if (fire) { // Temper Tiger: the jets ignite into a huge fireball on top of the sonic boom
      this.fireBurst(this.pos, 120, 30);
      this.fx.fireExplosion?.(this.pos.clone().add(new THREE.Vector3(0, 1.1, 0)), dir, this.pos);
      Hero.onCrash?.(this.pos, this.isPlayer ? 0.9 : 0.6); fireBoomSound();
    }
    sonicBoomSound(fire);
  }
  endSuper() { this.superSpeed = false; this.superIdle = 0; }
  // impact boom (flying ram contact / tackle driven out of the choke hold): the sonic-boom rings + vapour cone + boom
  // (Centurion) or the flame burst + fireball + whoomp (Tiger), without the super-speed kick
  impactBoom(dir) {
    const fire = this.def.style === 'fire'; dir = dir && dir.lengthSq() > 1e-6 ? dir.clone().normalize() : new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const p = this.pos.clone().add(new THREE.Vector3(0, 0.9, 0)).addScaledVector(dir, 0.8);
    this.impactBooms = (this.impactBooms || 0) + 1; this.boomKick = 1; this.jetKick = 1;
    if (fire) { this.fireBurst(this.pos, 110, 28); this.fx.fireExplosion?.(p, dir, this.pos); fireBoomSound(); }
    else this.fx.sonicBoom(p, dir, { fire: false, follow: this.pos, scale: this.boomScale() }); this.notifyBoom();
    sonicBoomSound(fire); Hero.onCrash?.(this.pos, this.isPlayer ? 0.8 : 0.5);
  }
  // villains: the same shockwave ring + vapour cone + boom when they kick into boost flight (no super speed: gameplay unchanged);
  // the sound is attenuated by the distance to the camera
  villainBoom() {
    const dir = this.vel.lengthSq() > 25 ? this.vel.clone().normalize() : new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.fx.sonicBoom(this.pos.clone().add(new THREE.Vector3(0, 0.4, 0)), dir, { fire: false, follow: this.pos, scale: this.boomScale() }); this.notifyBoom();
    const cam = this.fx.viewer, d = cam ? cam.position.distanceTo(this.pos) : 0, vol = 1 / (1 + Math.pow(d / VBOOM.ref, 1.5));
    this.boomCount = (this.boomCount || 0) + 1; this.lastBoom = { d, vol };
    sonicBoomSound(false, vol);
  }

  // Swap the primitive fallback for loaded LOD meshes. Safe to call once; no-ops if levels are missing.
  adoptModels(levels) {
    if (levels && levels.skinned) return this.adoptSkinned(levels.skinned);
    if (!levels || !levels[0]) return false;
    const root = this.rig.root;
    if (this.glow && this.glow.parent) this.glow.parent.remove(this.glow);
    while (root.children.length) root.remove(root.children[0]);
    root.scale.set(1, 1, 1); // GLBs are already in metres, origin at the feet, facing +Z

    const hipH = this.def.height * 0.52;
    const squash = new THREE.Group(); squash.name = 'squash';
    const body = new THREE.Group(); body.name = 'body'; body.position.y = hipH; body.rotation.order = 'YXZ';
    const model = new THREE.Group(); model.name = 'model'; model.position.y = -hipH;
    const lod = new THREE.LOD(); lod.name = 'heroLod';
    const lodObjects = levels.slice();
    model.add(lod);
    body.add(model); squash.add(body); root.add(squash);
    root.rotation.order = 'YXZ';

    this.rig = { root, squash, body, model, lod, lodObjects, mohawks: { nodes: [], mats: [] }, hands: [], feet: [], arms: [], legs: [], head: model, cape: null };
    this.useGLB = true; this.hipH = hipH;
    this.applyLodLevels();
    const pts = attachPointsFromModel(lodObjects[0], model);
    this.rig.hands = pts.hands; this.rig.feet = pts.feet;
    const mohawks = { nodes: [], mats: [] };
    for (const s of lodObjects) {
      const m = collectMohawks(s);
      mohawks.nodes.push(...m.nodes); mohawks.mats.push(...m.mats);
    }
    this.rig.mohawks = mohawks;
    // split arms: shoulder pivots per LOD (R = character's right hand, on -X since models face +Z)
    const sh = { R: [], L: [] };
    for (const s of lodObjects) s.traverse(o => { if (/_shoulderL$/.test(o.name)) sh.R.push(o); else if (/_shoulderR$/.test(o.name)) sh.L.push(o); });
    if (sh.R.length && sh.L.length) {
      this.shoulders = sh;
      const fists = [];
      for (const side of [sh.R[0], sh.L[0]]) {
        const m = side.children.find(c => c.isMesh) || side.children[0];
        let pt = V(0, -0.6, 0.05);
        if (m && m.geometry) { m.geometry.computeBoundingBox(); m.updateMatrix(); const b = m.geometry.boundingBox.clone().applyMatrix4(m.matrix); const c = b.getCenter(V()); pt = V(c.x, b.min.y + 0.1, c.z + 0.02); }
        const f = new THREE.Object3D(); f.name = 'fist'; f.position.copy(pt); side.add(f); fists.push(f);
      }
      this.rig.hands = fists; this.fists = fists;
    }
    if (this.def.style === 'fire') {
      if (!this.glow) this.glow = new THREE.PointLight(0xff6020, 0, 30, 1.5);
      body.add(this.glow); this.glow.position.set(0, 0.15, 0.12);
    }
    return true;
  }
  // Rigged model: skeleton + AnimationMixer. The body group still carries whole-body pitch/bank/ragdoll rotation.
  adoptSkinned(gltf) {
    const scene = gltf.scene, root = this.rig.root;
    if (this.glow && this.glow.parent) this.glow.parent.remove(this.glow);
    while (root.children.length) root.remove(root.children[0]);
    root.scale.set(1, 1, 1); root.rotation.order = 'YXZ';
    const hipH = this.def.height * 0.52;
    const squash = new THREE.Group(); squash.name = 'squash';
    const body = new THREE.Group(); body.name = 'body'; body.position.y = hipH; body.rotation.order = 'YXZ';
    const model = new THREE.Group(); model.name = 'model'; model.position.y = -hipH;
    model.add(scene); body.add(model); squash.add(body); root.add(squash);
    const bones = {}, lod0 = [], lod1 = [];
    scene.traverse(o => {
      if (o.isBone) bones[o.name.replace(/[.\s]/g, '')] = o;
      if (o.isMesh) {
        o.frustumCulled = false; // skinned bounds don't follow the pose (flight, ragdoll)
        if (/mohawk/i.test(o.name || '') || /mohawk/i.test(o.parent?.name || '')) return;
        if (o.userData.forceHidden) { o.visible = false; return; }
        if (o.userData.keepVisible) return; // decals stay visible at both LODs
        (/_lod1$/i.test(o.name) ? lod1 : lod0).push(o);
      }
    });
    const B = n => bones[n.replace(/[.\s]/g, '')];
    if (!B('hips') || !B('hand.R')) { console.warn('Rigged model is missing bones, using fallback'); return false; }
    const mixer = new THREE.AnimationMixer(scene);
    const clips = Object.fromEntries(gltf.animations.map(c => [c.name, c]));
    if (clips.getup) { const c = clips.getup.clone(); c.name = 'crouch'; clips.crouch = c; }
    // Thrug (FGD-39): cruise flight in Centurion's pose, arms out ahead past the head, legs straight back.
    // Built from his own arms-down clip (same held-pose layout, fingers / translations kept) with Centurion's
    // fly_fast body + arm rotations (first key; the tiny leg sway and cape tracks are dropped so it stays still).
    if (this.key === 'villainC' && clips.fly_villain3_armsdown) clips.fly_thrug_centurion = buildThrugCenturionFlyClip(clips.fly_villain3_armsdown);
    // clean athletic run + sprint (t164u), keyframed from this rig's bind pose; ?oldrun keeps the old retargeted clip
    if (clips.run && !Hero.legacyRun) {
      const sc = buildSprintClips(scene, B, clips.run, { armSpread: this.def.sprintArmSpread ?? (this.def.style === 'fire' || this.def.scaleRig ? 11 : 6), straightWrists: this.key === 'villainC' }); // Thrug: straight wrists in run + run_sprint (Ben t295u)
      if (sc) { clips.run = sc.run; clips.run_sprint = sc.run_sprint; }
    }
    const actions = {}, w = {};
    for (const [name, clip] of Object.entries(clips)) {
      const a = mixer.clipAction(clip);
      a.setLoop(SKIN_LOOPS.has(name) ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      a.clampWhenFinished = true; a.enabled = true; a.play(); a.setEffectiveWeight(name === 'idle' ? 1 : 0);
      if (SKIN_DRIVEN.has(name)) a.setEffectiveTimeScale(0);
      actions[name] = a; w[name] = name === 'idle' ? 1 : 0;
    }
    const attach = (bone, x, y, z, name) => { const o = new THREE.Object3D(); o.name = name; o.position.set(x, y, z); bone.add(o); return o; };
    const k = this.def.height / 1.83;
    // bone local +Y runs along the bone (Blender convention), so the fist sits a little past the wrist
    const fists = [attach(B('hand.R'), 0, 0.07 * k, 0, 'fistR'), attach(B('hand.L'), 0, 0.07 * k, 0, 'fistL')];
    const feet = [attach(B('toe.L') || B('foot.L'), 0, 0, 0, 'footL'), attach(B('toe.R') || B('foot.R'), 0, 0, 0, 'footR')];
    this.rig = { root, squash, body, model, lod: null, lodObjects: [scene], mohawks: collectMohawks(scene), hands: fists, feet, arms: [], legs: [], head: B('head') || model, cape: null };
    this.fists = fists; this.shoulders = null;
    this.anim = { mixer, actions, w, B, bones: [...new Set(Object.values(bones))], lod0, lod1, upperArmR: B('upper_arm.R'), lowNow: null };
    if (this.def.style === 'fire') { // flight thrusters: fists (aimed along the forearms) + boot soles (aimed along the shins)
      const sole = s => attach(B('foot.' + s) || B('toe.' + s), 0, 0.02 * k, 0, 'sole' + s);
      this.jetSrc = [[fists[0], B('forearm.R')], [fists[1], B('forearm.L')], [sole('L'), B('shin.L')], [sole('R'), B('shin.R')]];
    }
    this.anim.hand = buildHands(B, scene, this.anim, k);
    if (this.jetSrc && this.anim.hand) { this.jetSrc[0][0] = this.anim.hand.sides.R.jet; this.jetSrc[1][0] = this.anim.hand.sides.L.jet; }
    this.anim.shoulder = buildShoulderLayer(B, lod0, root, this.def); // corrective shoulder morphs (+ optional clavicle lift); null when the GLB has none
    mixer.update(0); this.anim.rag = buildRagdoll(B, root, clips);
    const BM = (this.def.villain || this.def.noSpecial) ? null : BEAM_MOVES[this.def.style]; // villains have no beams (nor Nolan: no special move)
    if (BM && B('head')) {
      const head = B('head'), fire = this.def.style === 'fire';
      if (fire) this.mouth = findMouth(scene, head, root); else this.eyes = findEyes(scene, head, root);
      const glowMat = new THREE.MeshBasicMaterial({ color: fire ? new THREE.Color(8, 3, 0.6) : new THREE.Color(4, 5, 6), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
      const sph = new THREE.SphereGeometry(1, 10, 8);
      this.eyeGlows = (fire ? [this.mouth] : this.eyes).map(e => { const m = new THREE.Mesh(sph, glowMat); m.scale.setScalar(0.012); m.renderOrder = 5; m.frustumCulled = false; e.add(m); return m; });
      this.eyeGlowMat = glowMat; this.eyeGlow = 0; this.glowSize = fire ? 0.04 : 0.03;
      const clip = buildPoseClip(B, root, BM.clip, BM.poses, BM.times, BM.frames), act = mixer.clipAction(clip);
      act.blendMode = THREE.AdditiveAnimationBlendMode; act.setLoop(THREE.LoopRepeat, Infinity); act.play(); act.setEffectiveTimeScale(0); act.setEffectiveWeight(0);
      this.anim.beamAct = act; this.anim.beamW = 0; this.anim.beamLoop = BM.loop; this.anim.beamClip = BM.clip;
      root.updateMatrixWorld(true); // face direction in the head bone's frame (model faces +Z)
      this.anim.faceLocal = new THREE.Vector3(0, 0, 1).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion())).applyQuaternion(head.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize();
    }
    // Bind-space head axes, independent of the animation playing when the model is adopted.
    {
      const hb = B('head');
      const m = lod0.find(o => o.isSkinnedMesh && o.skeleton.bones.includes(hb));
      if (m) {
        const hi = m.skeleton.bones.indexOf(hb);
        const bind = new THREE.Matrix4().copy(m.bindMatrix).invert().multiply(new THREE.Matrix4().copy(m.skeleton.boneInverses[hi]).invert());
        // Map mesh bind space into the model through the mesh's current transform.
        root.updateMatrixWorld(true);
        const meshToModel = new THREE.Matrix4().copy(model.matrixWorld).invert().multiply(m.matrixWorld);
        const boneToModel = meshToModel.multiply(bind);
        const q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
        boneToModel.decompose(p, q, sc); q.invert();
        this.anim.headUpLocal = new THREE.Vector3(0, 1, 0).applyQuaternion(q).normalize();
        this.anim.headForwardLocal = new THREE.Vector3(0, 0, 1).applyQuaternion(q).normalize();
      }
    }
    this.useGLB = true; this.useSkin = true; this.hipH = hipH;
    if (this.def.style === 'fire') {
      if (!this.glow) this.glow = new THREE.PointLight(0xff6020, 0, 30, 1.5);
      body.add(this.glow); this.glow.position.set(0, 0.15, 0.12);
    }
    mixer.update(0);
    if (this.def.scaleRig) {
      // Proportional scale-up only (same X/Y/Z). A bulk/X-Z inflate made Thrug look puffy — do not bring that back.
      const sc = this.def.height / 1.83;
      model.scale.setScalar(sc);
    }
    this.applyBodyShape();
    return true;
  }
  // choose clip weights from game state, crossfade, then add aim offsets on top of the pose
  animateSkin(dt, hs, fb) {
    const A = this.anim, act = this.action, rd = this.ragdoll, acts = A.actions;
    const tgt = {}; for (const n in acts) tgt[n] = 0;
    const has = n => !!acts[n];
    const drive = (n, t) => { const a = acts[n]; if (a) a.time = THREE.MathUtils.clamp(t, 0, a.getClip().duration - 1e-3); };
    let over = null, overW = 0;
    if (rd) {
      if (rd.getUp > 0 && has('getup')) { tgt.getup = 1; drive('getup', Math.min(1, rd.getUp) * acts.getup.getClip().duration); }
      else { const fl = Math.min(1, rd.flail) * 0.35; tgt.fall = fl; tgt.down = 1 - fl; } // mostly the limp pose: the joint layer does the flailing
    } else {
      if (this.state === 'ground' || this.wallRun) {
        const run = Math.min(1, hs / 6); tgt.idle = 1 - run; tgt.run = run;
        if (has('run')) acts.run.setEffectiveTimeScale(THREE.MathUtils.clamp(hs / (this.def.style === 'fire' ? 13 : 15), 0.7, 1.7));
        if (has('run_sprint')) { // run -> sprint form as speed rises from run to boost-sprint speed; both loops share one clock
          const mv = this.mv || this.def, s = THREE.MathUtils.smoothstep(hs, mv.run * 1.02, mv.run + (mv.sprint - mv.run) * 0.6);
          tgt.run = run * (1 - s); tgt.run_sprint = run * s;
          acts.run_sprint.time = acts.run.time; acts.run_sprint.setEffectiveTimeScale(acts.run.getEffectiveTimeScale());
        }
        if (this.superSprint && has('sprint_super') && !(has('run_sprint') && !Hero.legacyRun)) { // grounded super sprint: every character keeps the new athletic run_sprint, like Black Feud (FGD-45); the older sprint_super clip only when ?oldrun is set
          const sr = THREE.MathUtils.clamp((hs - 8) / 18, 0, 1); tgt.idle *= 1 - sr; tgt.run *= 1 - sr; if (tgt.run_sprint) tgt.run_sprint *= 1 - sr; tgt.sprint_super = sr;
          acts.sprint_super.setEffectiveTimeScale(THREE.MathUtils.clamp(hs / 34, 0.8, 1.9));
        }
        if (this.doubleSprint && this.key === 'blackFeud' && !act) { // Black Feud double sprint: running animation 6x his usual running speed (Ben, 28 Dec)
          const usual = THREE.MathUtils.clamp(this.def.run / (this.def.style === 'fire' ? 13 : 15), 0.7, 1.7); // his normal-run cadence (hs = run speed)
          const ts6 = usual * 6;
          if (has('run')) acts.run.setEffectiveTimeScale(ts6);
          if (has('run_sprint')) acts.run_sprint.setEffectiveTimeScale(ts6);
          if (has('sprint_super')) acts.sprint_super.setEffectiveTimeScale(ts6); // ?oldrun only
        }
        if (this.charge > 0 && has('crouch')) { const c = Math.min(1, this.charge * 2); tgt.idle *= 1 - c; tgt.run *= 1 - c; if (tgt.run_sprint) tgt.run_sprint *= 1 - c; tgt.crouch = c; drive('crouch', 0.42); }
      } else if (this.state === 'air') tgt.air = 1;
      else if (act && (act.beam || act.type === 'tornado')) { tgt.fly_hover = 1; } // beam / tornado in flight: stand upright in hover stance
      else if (has('fly_boost')) { const bz = this.boostBlend; tgt.fly_hover = 1 - fb; tgt.fly_fast = fb * (1 - bz); tgt.fly_boost = fb * bz; } // Tiger: hover -> cruise -> full burn
      else { tgt.fly_hover = 1 - fb; tgt.fly_fast = fb; }
      this.remapFlyClips(tgt, has);
      const hold = act && act.type === 'tackle' && act.mode && act.mode !== 'drive';
      if (act && act.type === 'counter' && has(act.clip)) { over = act.clip; overW = 1; drive(act.clip, act.t); } // grab counter (kick / slam / leg-grab curl punch), flip included
      else if (act && act.type === 'tornado' && act.uppercut && has('uppercut')) { over = 'uppercut'; overW = 1; drive('uppercut', act.uppercutT); } // Thrug tornado uppercut finisher
      else if (act && act.type === 'leggrab' && has('leg_grab_spin')) { over = 'leg_grab_spin'; overW = 1; drive('leg_grab_spin', act.t); } // rival: seize the leg, giant swing, fling
      else if (this.legGrabbedBy && has('leg_grabbed_hang')) { over = 'leg_grabbed_hang'; overW = 1; }
      else if (this.state === 'ground' && this.landT > 0 && has('land_boom')) { over = 'land_boom'; overW = 1; drive('land_boom', (1 - this.landT / (this.landDur || 0.4)) * acts.land_boom.getClip().duration); } // superhero landing
      else if (this.flip && has('crouch')) { over = 'crouch'; overW = 0.85; drive('crouch', 0.42); } // tucked during the backflip
      else if (this.grabbedBy && has('fall')) { over = 'fall'; overW = 0.35; }
      else if (hold) { over = null; }
      else if (act && act.beam) { over = null; } // eye beam: locomotion/flight base + additive upper-body clip
      else if (act && has(act.type) && !(this.def.noFly && act.type === 'tackle')) { // (Black Feud's grab lunge / neck carry is a run: no flying tackle clip)
        over = act.type; overW = 1;
        if (act.type === 'punch') drive('punch', (act.pending || act.telegraph > 0) ? 0.04 : (act.swingT !== undefined && this.isPlayer !== true ? act.swingT : act.t) * 1.6);       // fist lands ~0.16 s (game hit window); villains hold a wind-up during the 1.2 s telegraph
        else if (act.type === 'blast') drive('blast', act.t);           // hand up by ~0.12 s, blast fires at 0.14 s
        else if (act.type === 'tackle') { if (act.pending || act.telegraph > 0) { drive('tackle', 0.02); acts.tackle.timeScale = 0; } else { if (act.t < dt * 1.5) acts.tackle.time = 0; acts.tackle.timeScale = this.isPlayer === true ? 1.8 : (this.key === 'villainC' && !this.playable && !this.isPlayer ? 2 : 1); } } // player: snappier reach; enemy Thrug tackle clip 2x (Ben t283u)
      } else if (this.knockT > 0 && has('hit')) { over = 'hit'; overW = 1; drive('hit', (0.45 - this.knockT) / 0.45 * acts.hit.getClip().duration); }
      if (over) { for (const n in tgt) tgt[n] *= 1 - overW; tgt[over] = overW; }
    }
    const rate = over || rd ? 16 : 8;
    let sum = 0;
    for (const n in acts) { A.w[n] += ((tgt[n] || 0) - A.w[n]) * Math.min(1, dt * rate); if (A.w[n] < 1e-3) A.w[n] = 0; sum += A.w[n]; }
    for (const n in acts) acts[n].setEffectiveWeight(sum > 0 ? A.w[n] / sum : (n === 'idle' ? 1 : 0));
    if (A.beamAct) { // eye_beam additive layer
      const on = !rd && act && act.beam ? 1 : 0; A.beamW += (on - A.beamW) * Math.min(1, dt * 12);
      A.beamAct.setEffectiveWeight(A.beamW < 1e-3 ? 0 : A.beamW);
      const [l0, lp] = A.beamLoop, bt = act && act.beam ? act.t : l0 + lp; A.beamAct.time = bt < l0 ? bt : l0 + ((bt - l0) % lp);
    }
    const hbSpine = this.headbuttSpine;
    if (hbSpine) {
      if (hbSpine.b.position.equals(hbSpine.last)) hbSpine.b.position.copy(hbSpine.pos);
      this.headbuttSpine = null;
    }
    A.mixer.update(dt);
    // three's PropertyMixer only writes a bone when the blended clip value CHANGES, so a held pose (driven clip at a fixed
    // time, end of a clamped clip) leaves last frame's procedural edits (wrist flex, arm aim, choke, ragdoll offsets) in the
    // bone and they compound every frame -> spinning hands / twisting arms. Restore the clip pose for bones the mixer skipped.
    const BQ = A.boneBase || (A.boneBase = A.bones.map(b => ({ b, base: b.quaternion.clone(), last: new THREE.Quaternion(NaN, NaN, NaN, NaN) })));
    if (!Hero.debugOld) for (const e of BQ) { if (e.b.quaternion.equals(e.last)) e.b.quaternion.copy(e.base); else e.base.copy(e.b.quaternion); } // Hero.debugOld: tests reproduce the old bugs
    this.tigerSprintArmPose(dt, rd, act);
    this.capeFlutter(dt, rd);
    if (A.beamAct && A.beamW > 0.01) this.trackHead(A.beamW * (act?.beam && act.t < A.beamLoop[0] ? 0.2 : 1)); // light tracking during the wind-up so the head can rear back
    if (this.eyeGlowMat) { const gl = this.eyeGlow || 0; this.eyeGlowMat.opacity = Math.min(1, gl * 1.2); for (const m of this.eyeGlows) m.scale.setScalar(0.01 + this.glowSize * gl * (0.85 + 0.15 * Math.sin(this.t * 40))); }
    this.chokePose(dt);
    this.stompPose(dt);
    this.tackledPose(dt);
    this.tacklerPose(dt);
    this.hitTrailPose(dt);
    if (A.rag) this.ragdollJoints(dt, A.rag);
    if (this.def.lightning) this.boltPose(dt);
    // aim the striking arm at the target (pitch), compensating for whole-body lean
    if (!rd && act && !act.beam && (act.type === 'blast' || act.type === 'punch') && A.upperArmR) {
      const k = A.w[act.type] / Math.max(sum, 1e-3);
      const pitch = Math.asin(THREE.MathUtils.clamp(this.aim.y, -1, 1)) + this.rig.body.rotation.x;
      const bone = act.type === 'punch' && this.punchingLeft() ? (A.B('upper_arm.L') || A.upperArmR) : A.upperArmR;
      this.rig.root.updateMatrixWorld(true);
      this.rig.body.getWorldQuaternion(_q1); _ax.set(1, 0, 0).applyQuaternion(_q1);
      bone.parent.getWorldQuaternion(_q2);
      const qw = new THREE.Quaternion().setFromAxisAngle(_ax, -THREE.MathUtils.clamp(pitch, -1.3, 1.3) * k);
      bone.quaternion.premultiply(_q2.clone().invert().multiply(qw).multiply(_q2));
    }
    if (!rd && this.smPunchW > 0.01) this.supermanPose(this.smPunchW, this.smStrike || 0);
    else if (!rd && this.lungeW > 0.01 && (this.def.noFly || this.def.swat)) this.supermanPose(this.lungeW, 1);
    if (A.shoulder) this.shoulderLayer(A.shoulder);
    if (A.hand) this.handLayer(dt, rd, act, tgt, sum);
    if (!rd && this.state === 'fly' && !(act && (act.type === 'punch' || act.type === 'tackle' || act.type === 'leggrab' || act.type === 'tornado')))
      this.applyFlyPoseHook();
    if (this.headbutt) this.headbuttPose(dt, false);
    if (this.slammedBy || rd?.headbuttVisual) this.headbuttVictimPose();
    if (this.key === 'tiger') this.tigerHoverPose(dt);
    this.braceTackledLimbs();
    this.archTackledTorso();
    for (const e of BQ) e.last.copy(e.b.quaternion); // what we left in each bone (compared after the next mixer update)
    // LOD: swap to the decimated meshes (same skeleton) when the camera is far
    if (A.lod1.length) {
      const cam = Hero.viewer; const d = cam ? cam.position.distanceTo(this.pos) : 0;
      const low = this.qualityName === 'Low' ? d > 7 : d > 16;
      if (low !== A.lowNow) {
        A.lowNow = low;
        for (const m of A.lod0) if (!m.userData.forceHidden && !m.userData.keepVisible) m.visible = !low;
        for (const m of A.lod1) if (!m.userData.forceHidden && !m.userData.keepVisible) m.visible = low;
      }
    }
  }
  // Temper Tiger hovering (Ben t396u): slightly hunched, arms back and out, flexed claws, coiled knees.
  // Only his slow idle hover; every other character and every combat / fast-flight / ground pose is unchanged.
  tigerHoverPose(dt) {
    if (this.key !== 'tiger' || !this.anim?.B) return;
    const A = this.anim, B = A.B, hr = this.hitReact;
    const busy = !!(this.action || this.ragdoll || this.ko || this.flip || this.wallRun || this.charge > 0 ||
      this.grabbing || this.legGrabbing || this.grabbedBy || this.legGrabbedBy || this.slammedBy || this.finishedBy ||
      this.knockT > 0 || this.stompFollow > 0 || (hr && (hr.active || hr.w > 0.01)) ||
      (this.smPunchW || 0) > 0.05 || (this.holdW || 0) > 0.15 || (this.tacklerW || 0) > 0.05 ||
      (this.tackledW || 0) > 0.05 || (this.stompW || 0) > 0.05 || (this.dangleW || 0) > 0.05 ||
      (A.rag && A.rag.active && A.rag.w > 0.05));
    let target = 0;
    if (this.state === 'fly' && !busy && !this.superSpeed) {
      target = 1 - THREE.MathUtils.smoothstep(this.vel.length(), 3, 20);
      target *= 1 - THREE.MathUtils.smoothstep(this.flyBlend || 0, 0.65, 1);
    }
    // Ease in and out: linear phase through a smoothstep, so transitions start and finish without a pop.
    let phase = this.tigerHoverPhase || 0;
    const duration = target < phase ? (busy || this.state !== 'fly' ? 0.20 : 0.38) : 0.45;
    const step = Math.max(0, dt) / duration;
    phase = target > phase ? Math.min(target, phase + step) : Math.max(target, phase - step);
    this.tigerHoverPhase = phase;
    const w = phase * phase * (3 - 2 * phase);
    this.tigerHoverW = w;
    if (w <= 0) return;
    const D = Math.PI / 180;
    this.rig.root.updateMatrixWorld(true);
    this.rig.body.getWorldQuaternion(TH.body);

    // Rotate in the character's body frame: +X pitches the upper body forward (and sends hanging limbs backward).
    const rot = (name, x, y, z) => {
      const b = B(name); if (!b) return;
      _thEuler.set(x * D * w, y * D * w, z * D * w, 'YXZ');
      TH.d.setFromEuler(_thEuler);
      TH.d.premultiply(TH.body);
      TH.d.multiply(TH.p.copy(TH.body).invert());
      b.getWorldQuaternion(TH.q).premultiply(TH.d);
      b.parent.getWorldQuaternion(TH.p);
      b.quaternion.copy(TH.p.invert().multiply(TH.q));
      b.updateMatrixWorld(true);
    };
    const direction = (fwd, up, side) => TH.dir.set(side, up, fwd).normalize().applyQuaternion(TH.body);
    const aim = (name, fwd, up, side, amount = 1) => {
      this.aimBone(B(name), direction(fwd, up, side), w * amount);
    };

    const flex = Math.sin(this.t * 2.6);
    rot('spine', 7 + flex * 0.4, 0, 0);
    rot('chest', 8 + flex * 0.4, 0, 0);
    rot('upper_chest', 8, 0, 0);
    rot('neck', -6, 0, 0);
    rot('head', -8, 0, 0);

    // Keep the cape hanging naturally instead of flaring back with the forward torso lean.
    for (const c of _thCapes) rot(c, -19, 0, 0);

    for (let i = 0; i < 2; i++) {
      const sd = i === 0 ? 'L' : 'R', k = i === 0 ? 1 : -1;
      const arm = i === 0 ? ARM_KEYS_L : ARM_KEYS_R;
      // Upper arms slightly back and outward; elbows bend naturally forward, keeping the hands near / behind the hips.
      aim(arm[0], -0.48, -0.79, 0.38 * k, 0.95);
      aim(arm[1], -0.20, -0.93, 0.30 * k, 0.95);

      const S = A.hand?.sides[sd], hand = B(arm[2]);
      if (hand && S) {
        // Claws point down and slightly back, palms face mostly inward: a tense, non-twisted wrist.
        TH.dir.set(0.18 * k, -0.97, -0.12).normalize().applyQuaternion(TH.body);
        TH.palm.set(-0.78 * k, 0.05, 0.62).normalize().applyQuaternion(TH.body);
        TH.palm.addScaledVector(TH.dir, -TH.palm.dot(TH.dir)).normalize();
        TH.x.crossVectors(TH.dir, TH.palm).normalize();
        TH.m.makeBasis(TH.x, TH.dir, TH.palm);
        TH.target.setFromRotationMatrix(TH.m);
        // local hand basis: X = Y cross palm, Y = fingers, Z = palm normal
        TH.x.set(0, 1, 0).cross(S.palmN).normalize();
        TH.m.makeBasis(TH.x, _thY, S.palmN);
        TH.local.setFromRotationMatrix(TH.m);
        TH.target.multiply(TH.local.invert());
        hand.getWorldQuaternion(TH.q).slerp(TH.target, w);
        hand.parent.getWorldQuaternion(TH.p);
        hand.quaternion.copy(TH.p.invert().multiply(TH.q));
        hand.updateMatrixWorld(true);

        for (const F of S.fingers) {
          const c = F.thumb ? (F.seg === 1 ? 0.16 : 0.40) : (F.seg === 1 ? 0.30 : 0.82 + 0.08 * flex);
          TH.d.copy(F.rest).multiply(TH.q.setFromAxisAngle(F.curl, c));
          if (F.seg === 1) TH.d.multiply(TH.q.setFromAxisAngle(F.palm, F.fan * 0.30));
          F.bone.quaternion.slerp(TH.d, w);
        }
        hand.updateMatrixWorld(true);
      }

      const foot = B(arm[5]);
      if (foot) foot.getWorldQuaternion(TH.foot);
      if (i === 0) {
        aim(arm[3], 0.39, -0.91, 0.14);
        aim(arm[4], -0.31, -0.95, 0.04);
      } else {
        aim(arm[3], 0.22, -0.97, -0.14);
        aim(arm[4], -0.39, -0.92, -0.04);
      }
      if (foot) {
        // Keep the feet relaxed and pointing mostly down.
        foot.getWorldQuaternion(TH.q);
        foot.parent.getWorldQuaternion(TH.p);
        foot.quaternion.copy(TH.p.invert().multiply(TH.q.slerp(TH.foot, 0.65)));
        foot.updateMatrixWorld(true);
      }
    }
  }

  // Temper Tiger grounded super sprint (Ben t307u): legs keep the new run_sprint cycle, the arms take his flying pose
  // (both arms swept back, open palms) from his fly_fast clip, eased in/out. Other characters untouched.
  tigerSprintArmPose(dt, rd, act) {
    if (this.key !== 'tiger' || !this.anim) return;
    const A = this.anim;
    const want = this.superSprint && this.state === 'ground' && !rd && !act && !this.grabbedBy ? 1 : 0;
    this.tigerArmW = (this.tigerArmW || 0) + (want - (this.tigerArmW || 0)) * Math.min(1, dt * 9);
    if (this.tigerArmW < 1e-3) { this.tigerArmW = 0; return; }
    if (!A.tigerFlyArms) {
      const clip = A.actions.fly_fast?.getClip() || A.actions.fly_boost?.getClip(); if (!clip) return;
      A.tigerFlyArms = [];
      for (const tr of clip.tracks) {
        if (!tr.name.endsWith('.quaternion')) continue;
        const node = tr.name.slice(0, -'.quaternion'.length);
        if (!/^(shoulder|upper_arm|forearm|hand)[LR]$/.test(node)) continue;
        const b = A.B(node); if (b) A.tigerFlyArms.push({ b, q: new THREE.Quaternion().fromArray(tr.values, 0).normalize() });
      }
    }
    for (const e of A.tigerFlyArms) e.b.quaternion.slerp(e.q, this.tigerArmW);
  }
  // Superman punch (Ben t367u): procedural wind-up -> strike, all fliers except Black Feud and SWAT.
  // Wind-up (flying in): ~50 deg forward lean, left arm straight at the target, right fist cocked high behind the shoulder,
  // left knee driven forward, right leg stretched back. Strike: right arm snaps straight out, left arm pulls back to the hip,
  // legs scissor (right knee forward, left leg back). strike = 0 wind-up, 1 full extension.
  selectPunchSide(act) {
    if (!act || act.type !== 'punch' || this.def.noFly || this.def.swat || this.key === 'blackFeud') return;
    if (!act.smPunchSide) {
      this.smPunchSide = this.smPunchSide === 'R' ? 'L' : 'R';
      act.smPunchSide = this.smPunchSide;
    }
    this.smPunchSide = act.smPunchSide;
  }
  punchingLeft() {
    return this.smPunchSide === 'L' && !this.def.noFly && !this.def.swat && this.key !== 'blackFeud';
  }
  punchFireSource() {
    const side = this.punchingLeft() ? 'L' : 'R';
    const hand = this.anim?.hand?.sides?.[side];
    return hand ? hand.jet : this.anim?.B?.('hand.' + side);
  }
  supermanPunchStep(dt) {
    const act = this.action;
    const eligible = !this.def.noFly && !this.def.swat && !this.ragdoll && !this.ko && !this.grabbedBy && !this.flip;
    const punching = eligible && !!act && act.type === 'punch';
    const S = this.smPunch || (this.smPunch = { w: 0, strike: 0, hold: 0, act: null, struck: false, burst: false });
    if (punching) {
      if (S.act !== act) { S.act = act; S.strike = 0; S.hold = 0; S.struck = false; S.burst = false; this.selectPunchSide(act); }
      const tele = !!act.pending || act.telegraph > 0;
      let wantStrike = false;
      if (!tele) {
        if (act.dash) {
          wantStrike = act.dash.left < 13; // hold the Superman wind-up through the approach, snap in the last few metres
        } else {
          const pt = act.swingT !== undefined && this.isPlayer !== true ? act.swingT : act.t;
          wantStrike = !!act.done || !!act.dashed || pt >= 0.08;
        }
      }
      if (wantStrike) S.struck = true;
      const tgtS = S.struck ? 1 : 0;
      S.strike += (tgtS - S.strike) * Math.min(1, dt * (tgtS ? 22 : 10));
      S.hold = 0.28;
      S.w += (1 - S.w) * Math.min(1, dt * 28);
    } else {
      S.hold = Math.max(0, (S.hold || 0) - dt);
      const fade = S.hold > 0 && eligible && S.struck ? 0 : 1;
      if (fade) S.w = Math.max(0, S.w - dt * 7);
      if (S.w < 0.001) { S.w = 0; S.strike = 0; S.struck = false; S.act = null; }
    }
    this.smPunchW = S.w;
    this.smStrike = S.strike;
  }
  supermanPose(w, strike = 0) {
    const B = this.anim.B; if (!B) return;
    const a = _c1.copy(this.aim); if (a.lengthSq() < 1e-6) a.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); a.normalize();
    this.rig.root.updateMatrixWorld(true);
    const Rt = _cr.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw)), U = _cu.set(0, 1, 0);
    const S = strike * strike * (3 - 2 * strike);
    const left = this.punchingLeft(), mirror = left ? -1 : 1;
    const lead = left ? 'R' : 'L', punch = left ? 'L' : 'R';
    const mix = (out, ax, ay, az, bx, by, bz) => {
      out.set(0, 0, 0).addScaledVector(a, ax * (1 - S) + bx * S).addScaledVector(U, ay * (1 - S) + by * S).addScaledVector(Rt, (az * (1 - S) + bz * S) * mirror);
      if (out.lengthSq() < 1e-8) out.copy(a);
      return out;
    };
    // torso twist: right shoulder loaded back in the wind-up, then driven through on the strike
    const coiled = !this.def.noFly && !this.def.swat && this.key !== 'blackFeud';
    if (coiled) {
      // Rotate around the actual torso axis: draw the striking shoulder back, then drive it forward.
      this.rig.body.getWorldQuaternion(_cq);
      const axis = _c4.set(0, 1, 0).applyQuaternion(_cq).normalize();
      const rotate = (n, angle) => {
        const b = B(n); if (!b) return;
        b.getWorldQuaternion(_cq);
        _cq.premultiply(_cd.setFromAxisAngle(axis, angle));
        b.parent.getWorldQuaternion(_cp);
        b.quaternion.copy(_cp.invert().multiply(_cq));
        b.updateMatrixWorld(true);
      };
      for (const [n, back, k] of [['spine', 0.20, 0.45], ['chest', 0.28, 0.35], ['upper_chest', 0.36, 0.25]])
        rotate(n, (-back * (1 - S) + 0.38 * k * S) * w * mirror);
      rotate('shoulder.' + punch, -0.30 * (1 - S) * w * mirror);
      rotate('shoulder.' + lead, 0.12 * (1 - S) * w * mirror);
    } else {
      const tw = (0.42 * (1 - S) - 0.38 * S) * w;
      for (const [n, k] of [['spine', 0.45], ['chest', 0.35], ['upper_chest', 0.25]]) {
        const b = B(n); if (!b) continue;
        b.quaternion.multiply(_cd.setFromAxisAngle(_cv.set(0, 1, 0), tw * k));
      }
      B('spine')?.updateMatrixWorld(true);
    }
    // lead arm L: straight forward at the target -> pulled back to the left hip
    this.aimBone(B('upper_arm.' + lead), mix(_c3, 1.0, -0.02, -0.04, -0.35, -0.75, -0.3), w);
    this.aimBone(B('forearm.' + lead), mix(_c3, 1.0, -0.04, -0.02, -0.7, -0.35, -0.18), w);
    this.aimBone(B('hand.' + lead), mix(_c3, 1.0, -0.02, 0, -0.75, -0.25, -0.12), w * 0.9);
    // striking arm R: cocked back and high behind the shoulder -> full extension along the aim
    if (coiled) {
      // Elbow pulled behind the ribs; forearm folds up beside the shoulder, then snaps straight forward.
      this.rig.body.getWorldQuaternion(_cq);
      const up = _coilUp.set(0, 1, 0).applyQuaternion(_cq).normalize();
      const front = _coilFront.set(0, 0, 1).applyQuaternion(_cq).normalize();
      const coil = (back, lift, out, bx, by, bz) => {
        _c2.copy(up).multiplyScalar(back).addScaledVector(front, lift).addScaledVector(Rt, out * mirror).normalize();
        _c3.set(0, 0, 0).addScaledVector(a, bx).addScaledVector(U, by).addScaledVector(Rt, bz * mirror).normalize();
        return _c3.multiplyScalar(S).addScaledVector(_c2, 1 - S);
      };
      this.aimBone(B('upper_arm.' + punch), coil(-0.80, -0.35, 0.48, 1.0, 0.02, 0.02), w);
      this.aimBone(B('forearm.' + punch), coil(0.10, 0.88, 0.30, 1.0, 0.0, 0), w);
      this.aimBone(B('hand.' + punch), coil(0.10, 0.88, 0.30, 1.0, 0, 0), w * 0.9);
    } else {
      this.aimBone(B('upper_arm.' + punch), mix(_c3, -0.85, 0.55, 0.28, 1.0, 0.02, 0.02), w);
      this.aimBone(B('forearm.' + punch), mix(_c3, -0.35, 0.92, 0.08, 1.0, 0.0, 0), w);
      this.aimBone(B('hand.' + punch), mix(_c3, 0.05, 0.9, 0.05, 1.0, 0, 0), w * 0.9);
    }
    // legs scissor: wind-up left knee forward / right leg back; strike right knee forward / left leg back
    this.aimBone(B('thigh.' + lead), mix(_c3, 0.82, -0.42, -0.08, -0.88, -0.38, -0.06), w);
    this.aimBone(B('shin.' + lead), mix(_c3, -0.22, -0.96, -0.04, -0.96, -0.18, -0.04), w);
    this.aimBone(B('foot.' + lead), mix(_c3, -0.35, -0.9, 0, -0.95, -0.2, 0), w * 0.75);
    this.aimBone(B('thigh.' + punch), mix(_c3, -0.86, -0.4, 0.08, 0.84, -0.4, 0.08), w);
    this.aimBone(B('shin.' + punch), mix(_c3, -0.96, -0.16, 0.04, -0.2, -0.96, 0.04), w);
    this.aimBone(B('foot.' + punch), mix(_c3, -0.95, -0.18, 0, -0.32, -0.9, 0), w * 0.75);
    // head stays on the target along the punch line (tip the face up out of the forward lean)
    this.aimBone(B('neck'), _c2.copy(U).addScaledVector(a, 0.35), w * 0.75);
    this.aimBone(B('head'), _c2.copy(U).addScaledVector(a, 0.55), w * 0.7);
  }
  // Temper Tiger: striking right fist consumed in a blazing fireball through the Superman-punch wind-up and strike (Ben t370u).
  // Adapted from the held air-punch fire fist (8866431): additive core + outer shell + light flame particles, no post-processing.
  tigerPunchFire(dt) {
    if (this.def.style !== 'fire' || this.def.swat) return;
    const w = this.smPunchW || 0, S = this.smStrike || 0;
    const M = this.punchBall;
    this.punchBurst = Math.max(0, (this.punchBurst || 0) - dt * 2.4);
    if (w < 0.02 || this.visibleFlag === false) {
      if (M) { M.core.visible = false; M.outer.visible = false; if (M.halo) M.halo.visible = false; }
      return;
    }
    if (!this.punchBall) {
      const g = new THREE.SphereGeometry(1, 16, 12);
      const mk = (col, op) => {
        const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: op, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
        m.frustumCulled = false; m.castShadow = false; m.visible = false; m.renderOrder = 5; this.scene.add(m); return m;
      };
      this.punchBall = {
        core: mk(new THREE.Color(4.6, 2.2, 0.45), 0.95),
        outer: mk(new THREE.Color(2.8, 0.62, 0.06), 0.78),
        halo: mk(new THREE.Color(1.8, 0.28, 0.03), 0.28),
        c0: new THREE.Color(5.4, 3.2, 0.9), c1: new THREE.Color(3.1, 0.38, 0.04)
      };
    }
    const ball = this.punchBall;
    const src = this.punchFireSource();
    if (!src) return;
    src.getWorldPosition(_c1);
    const fl = 0.9 + 0.1 * Math.sin(this.t * 37) + 0.05 * Math.sin(this.t * 53);
    const burst = this.punchBurst || 0;
    // Big enough that the fist sits inside the fireball (held radius 0.22 read as a small lick).
    const r = 0.36 * w * fl * (1 + 0.22 * S) * (1 + 0.28 * burst);
    ball.core.visible = ball.outer.visible = ball.halo.visible = true;
    ball.core.position.copy(_c1); ball.outer.position.copy(_c1); ball.halo.position.copy(_c1);
    ball.core.scale.setScalar(r * 0.48); ball.outer.scale.setScalar(r); ball.halo.scale.setScalar(r * 1.22);
    ball.core.material.opacity = 0.98 * w; ball.outer.material.opacity = 0.84 * w; ball.halo.material.opacity = 0.26 * w;
    ball.outer.rotation.set(this.t * 3.2, this.t * 5.1, this.t * 1.4);
    ball.halo.rotation.set(-this.t * 2.1, this.t * 3.6, 0);
    const low = this.qualityName === 'Low' ? 0.5 : 1;
    this._pbAcc = (this._pbAcc || 0) + dt * 220 * w * low; // still a couple of sprites a frame on Low
    const n = Math.floor(this._pbAcc); this._pbAcc -= n;
    for (let i = 0; i < n; i++) {
      const spread = 0.35 + r * 0.55;
      _c2.set((Math.random() - 0.5) * spread * 2, 1.6 + Math.random() * 3.4, (Math.random() - 0.5) * spread * 2).addScaledVector(this.vel, 0.35);
      _c3.copy(_c1).add(_c4.set((Math.random() - 0.5) * r * 0.7, (Math.random() - 0.35) * r * 0.6, (Math.random() - 0.5) * r * 0.7));
      this.fx.fire.emit(_c3, _c2, 0.2 + Math.random() * 0.22, ball.c0, ball.c1);
    }
  }
  // Impact burst for Temper Tiger's fireball fist. Called from the punch hit so it lands on contact.
  tigerPunchImpact(pos, dir) {
    if (this.def.style !== 'fire' || this.def.swat) return;
    this.punchBurst = 1;
    const src = this.punchFireSource();
    let p = pos || this.pos;
    if (src) {
      this.rig.root.updateMatrixWorld(true);
      const fist = src.getWorldPosition(new THREE.Vector3());
      if (this.punchBall) {
        this.punchBall.core.position.copy(fist);
        this.punchBall.outer.position.copy(fist);
        if (this.punchBall.halo) this.punchBall.halo.position.copy(fist);
      }
      if (!pos) p = fist;
    }
    if (this.fx.fireExplosionMini) this.fx.fireExplosionMini(p, dir || this.aim, 0.26);
    else {
      this.fx.flash?.(p, 0xff7020, 120, 0.32);
      const c0 = this.punchBall?.c0 || new THREE.Color(5, 3, 0.9), c1 = this.punchBall?.c1 || new THREE.Color(3, 0.35, 0.04);
      for (let i = 0; i < 48; i++) {
        _c2.set((Math.random() - 0.5) * 14, (Math.random() - 0.2) * 12, (Math.random() - 0.5) * 14);
        this.fx.fire.emit(p, _c2, 0.24 + Math.random() * 0.22, c0, c1);
      }
    }
  }
  // shoulder layer (after the clips, choke and arm aims, before the fingers). (a) optional clavicle lift: the shoulder bone
  // takes clavLift of the upper arm's swing above its rest direction (scaled by how far it is raised), and the arm chain is
  // re-aimed so the upper arm / forearm / hand keep the directions the clip and aims gave them. (b) corrective morph targets
  // corr_{up,fwd,side}_{L,R}: influences from the upper-arm direction in the upper_chest frame, rest-aligned to the armature
  // node (hips.parent), which keeps Blender's Z-up axes: +Z up, -Y forward, +X = character's left. Same formulas as
  // tools/poselib.py (rhythm / drivers) used to fit them.
  shoulderLayer(S) {
    const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    this.rig.root.updateMatrixWorld(true);
    S.arm.getWorldQuaternion(_sq1); // armature frame
    if (S.lift > 0) for (const sd of ['L', 'R']) {
      const E = S.sides[sd];
      E.ua.getWorldQuaternion(_sq2); const cur = _sv1.set(0, 1, 0).applyQuaternion(_sq2); // upper-arm axis (world)
      const curA = _sv2.copy(cur).applyQuaternion(_sq3.copy(_sq1).invert());                // ... in the armature frame
      const up = curA.z - E.restUA.z; if (up <= 0) continue;
      for (const [k, b] of E.chain.entries()) { b.getWorldQuaternion(_sq2); E.dirs[k].set(0, 1, 0).applyQuaternion(_sq2); }
      _sq4.setFromUnitVectors(E.restUA, curA.normalize()); _sq4.slerp(_sqI, 1 - S.lift * Math.min(1, up / 1.2)); // part of the swing
      _sq4.premultiply(_sq1).multiply(_sq3.copy(_sq1).invert());                              // armature -> world rotation
      E.sh.getWorldQuaternion(_sq2); _sq2.premultiply(_sq4); E.sh.parent.getWorldQuaternion(_sq3); E.sh.quaternion.copy(_sq3.invert().multiply(_sq2)); E.sh.updateMatrixWorld(true);
      for (const [k, b] of E.chain.entries()) this.aimBone(b, E.dirs[k], 1);
    }
    if (!S.meshes.length) return;
    S.uc.getWorldQuaternion(_sq2); _sq2.invert().premultiply(S.ucRel);                       // world -> rest-aligned chest frame
    for (const sd of ['L', 'R']) {
      const E = S.sides[sd];
      const d = E.ua.getWorldPosition(_sv1); d.subVectors(E.fa.getWorldPosition(_sv2), d).applyQuaternion(_sq2).normalize();
      const up = d.z, fwd = -d.y, out = d.x * (sd === 'L' ? 1 : -1);
      const su = ss(0.15, 0.95, up), sf = ss(0.3, 0.95, fwd) * (1 - su), sl = ss(-0.35, 0, up) * ss(0.5, 0.95, out) * (1 - su);
      for (const m of S.meshes) { const I = m.morphTargetInfluences, x = E.idx; I[x[0]] = su; I[x[1]] = sf; I[x[2]] = sl; }
    }
  }
  // finger layer (after the clips, choke and arm aim): blends hand presets by state.
  // Tiger: open thruster palms in flight, fists for punches / tackles / grabs / counters / on the ground.
  // Centurion: flat knife hands in cruise / fast flight, relaxed when hovering or standing, fists for strikes and grabs.
  handLayer(dt, rd, act, tgt, sum) {
    const H = this.anim.hand, fire = this.def.style === 'fire', P = HAND_POSES, W = H.w;
    const strike = act && !act.beam && (act.type === 'punch' || act.type === 'tackle' || act.type === 'counter' || act.type === 'blast' || (act.type === 'tornado' && act.uppercut));
    const fast = this.anim.w.fly_fast + (this.anim.w.fly_boost || 0) + (this.def.flyClip ? this.anim.w[this.def.flyClip] || 0 : 0); // remapped cruise clip counts as fast flight
    let want;
    if (rd || this.ko) want = 'relaxed';
    else if (this.grabbedBy) want = 'claw';               // clawing at the choking arm
    else if (strike || this.grabbing || this.holdW > 0.3) want = 'fist';
    else if (act && act.beam) want = fire ? 'claw' : 'fist';
    else if (fire && this.superSprint && this.state === 'ground' && (this.tigerArmW || 0) > 0.05) want = 'open'; // Tiger super sprint: open thruster palms like in flight (Ben t307u)
    else if (this.state === 'fly') want = fire ? 'open' : (fast > 0.35 ? (this.def.flyHand || 'knife') : H.v2 ? 'fist' : 'relaxed'); // v2 hands: blade in flight, fist when hovering
    else if (this.state === 'air') want = fire || H.v2 ? 'fist' : 'relaxed'; // jumping / falling: Tiger keeps his fists (open palms only while flying); v2 hands (Centurion, villains) clench
    else want = fire || H.v2 ? 'fist' : 'relaxed';
    const k = Math.min(1, dt * (want === 'fist' ? 18 : 9));
    for (const n in W) W[n] += ((n === want ? 1 : 0) - W[n]) * k;
    const q = H.q; for (const f in q) { let v = 0; for (const n in W) v += W[n] * P[n][f]; q[f] = v; }
    this.handOpen = W.open; this.handFist = W.fist; this.handKnife = W.knife; this.handPose = want;
    const TT = H.v2 && this.def.thumbTuck; // villains with the v2 fist GLBs only (Centurion's approved tuck and Tiger don't set it)
    for (const sd of ['L', 'R']) {
      const S = H.sides[sd];
      for (const F of S.fingers) {
        const c = F.thumb ? (q.thumb - (H.v2 ? 0.3 * W.knife : 0)) * (F.seg === 1 ? 0.6 : 1) : (F.seg === 1 ? q.prox : q.dist); // v2 hands: blade thumb stays flat along the index
        F.bone.quaternion.copy(F.rest).multiply(_fq.setFromAxisAngle(F.curl, c));
        if (F.seg === 1) F.bone.quaternion.multiply(_fq.setFromAxisAngle(F.palm, F.fan * q.spread));
        if (F.thumb && TT && W.fist > 0.001) { // thumbTuck [wrap1, wrap2, curl1, curl2] (rad at a full fist): thumb folds across the curled fingers
          F.bone.quaternion.multiply(_fq.setFromAxisAngle(F.curl, TT[F.seg + 1] * W.fist)).multiply(_fq.setFromAxisAngle(F.wrap, TT[F.seg - 1] * W.fist));
        }
      }
      if (q.wrist) S.hand.quaternion.multiply(_fq.setFromAxisAngle(S.wristAx, q.wrist));
      S.jet.position.lerpVectors(S.fistPos, S.palmPos, W.open); // thruster: palm centre when open, past the knuckles when fisted
    }
  }
  // procedural cape flutter layered over the clips while flying: amplitude and frequency grow with speed, gentle when
  // hovering, settles on the ground; skipped while the ragdoll / cloth layer owns the cape bones
  capeFlutter(dt, rd) {
    const A = this.anim;
    if (!A.capes) { A.capes = []; for (const n of RAG_CLOTH) { if (!n.startsWith('cape')) continue; const b = A.B(n); if (b) A.capes.push({ b, ch: n[5], i: +n[6] - 1 }); } A.capeW = 0; A.capePh = 0; }
    if (!A.capes.length) return;
    const sp = this.vel.length(), fly = this.state === 'fly', k = fly ? sp / this.def.flyBoost : this.state === 'air' ? 0.4 * Math.min(1, sp / 60) : 0;
    const want = rd || (A.rag && A.rag.active) ? 0 : fly || this.state === 'air' ? 1 : 0;
    A.capeW += (want - A.capeW) * Math.min(1, dt * 3);
    const kk = Math.min(1.5, k), freq = CAPE.f0 + CAPE.f1 * Math.min(1.2, kk);
    A.capePh += dt * Math.PI * 2 * freq; A.capeAmp = (CAPE.a0 + CAPE.a1 * Math.min(1, kk) + CAPE.a2 * Math.max(0, kk - 1)) * A.capeW;
    if (A.capeW < 0.01 || rd || (A.rag && A.rag.active)) return;
    const off = { L: 0, M: 0.45, R: 0.9 };
    for (const c of A.capes) {
      const a = A.capeAmp * (0.45 + 0.3 * c.i) * (Math.sin(A.capePh - c.i * 1.15 + off[c.ch]) + 0.35 * Math.sin(2.3 * A.capePh - c.i * 1.7 + off[c.ch] * 2));
      c.b.quaternion.multiply(_rq.setFromAxisAngle(_rt.set(1, 0, 0), a));
    }
  }
  // Ben t413u: only the victim being driven by a flying tackle or Black Feud's grab run braces their limbs.
  // Original spring state is retained so releasing into a ragdoll keeps the existing knockback reaction.
  tackleBrace() {
    const g = this.grabbedBy, ga = g && g.action;
    if (this.ragdoll || this.ko || !ga || ga.type !== 'tackle' || ga.mode !== 'drive' ||
        this.faceSlamPitch !== undefined || this.slammedBy || this.legGrabbedBy) return 0;
    const w = g.def.noFly ? (this.dangleW || 0) : (this.tackledW || 0);
    return w * w * (3 - 2 * w);
  }
  ragdollJoints(dt, R) {
    const rd = this.ragdoll, root = this.rig.root, hr = this.hitReact;
    const brace = this.tackleBrace();
    if (!rd && this.hitRecovery) {
      // Fade out the existing spring offsets without injecting new airflow forces into the recovery flip.
      if (R.active) for (const j of R.joints) {
        if (j.rest) j.bone.quaternion.copy(j.rest);
        const ang = j.th.length() * R.w;
        if (ang > 1e-5) j.bone.quaternion.multiply(_rq.setFromAxisAngle(_rt.copy(j.th).normalize(), ang));
      }
      return;
    }
    const hitActive = !rd && ((hr && hr.w > 0.01) || (this.tackledW || 0) > 0.05);
    const clothOnly = !rd && !hitActive && this.action?.type === 'tackle' && !!this.action.mode && this.action.mode !== 'drive';
    const hitTarget = hitActive ? Math.max(hr ? hr.w : 0, (this.tackledW || 0) * 0.7) : 0;
    const target = rd ? (rd.getUp > 0 ? Math.pow(1 - Math.min(1, rd.getUp), 2) : 1) : clothOnly ? 1 : hitTarget;
    R.w += (target - R.w) * Math.min(1, dt * (rd || hitActive ? 16 : 7));
    if (!rd && !hitActive && R.w < 0.01) { if (R.active) { for (const j of R.joints) { j.th.set(0, 0, 0); j.w.set(0, 0, 0); if (j.rest) j.bone.quaternion.copy(j.rest); } R.active = false; } return; }
    if (!R.active) { R.active = true; R.prevVel.copy(this.vel); R.prevW.set(0, 0, 0); for (const j of R.joints) { j.th.set(0, 0, 0); j.w.set(0, 0, 0); } }
    root.updateMatrixWorld(true);
    // body motion in world space: linear acceleration, spin and spin-up (all felt by the limbs as inertial forces)
    const h = Math.max(dt, 1e-3);
    const acc = _ra.copy(this.vel).sub(R.prevVel).divideScalar(h); R.prevVel.copy(this.vel);
    if (acc.length() > 900) acc.setLength(900);
    root.getWorldQuaternion(_rq);
    const wB = _rw.copy(rd ? rd.av : _rt.set(0, 0, 0)).applyQuaternion(_rq);
    const dW = _rdw.copy(wB).sub(R.prevW).divideScalar(h); R.prevW.copy(wB); if (dW.length() > 400) dW.setLength(400);
    const resting = rd && rd.rest > 0.1, floorY = rd?.floor ?? this.pos.y;
    const spd = this.vel.length();
    const trailFlow = (rd && rd.rest <= 0 && rd.getUp <= 0) || hitActive ? Math.min(1, spd / 26 + (hr ? hr.w * 0.45 : 0)) : 0;
    const seed = hr ? hr.seed : 0;
    if (hr && hr.control && !rd && hr.w <= 0.01 && !hr.active) hr.control = false;
    const controlled = !!hr && hr.control && !lockedHitReact(this);
    R.hips.getWorldPosition(_rhip);
    const n = dt > 1 / 45 ? 2 : 1, sdt = dt / n;
    const yawF = _rf1.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    for (let ji = 0; ji < R.joints.length; ji++) {
      const j = R.joints[ji];
      if (clothOnly && !j.cloth) { if (j.th.lengthSq() > 0) { j.th.multiplyScalar(Math.exp(-dt * 8)); const a = j.th.length() * R.w; if (a > 1e-4) j.bone.quaternion.multiply(_rq.setFromAxisAngle(_rt.copy(j.th).normalize(), a)); } continue; }
      if (hitActive && j.cloth) continue; // capeFlutter owns cloth during non-ragdoll hitReact
      if (j.rest) j.bone.quaternion.copy(j.rest); // un-animated (cloth) bones: start from their bind pose
      j.bone.getWorldQuaternion(_rq); _rqi.copy(_rq).invert();
      const d = _rd.set(0, 1, 0).applyQuaternion(_rq);
      j.bone.getWorldPosition(_rp);
      const r = _rr.copy(_rp).sub(_rhip).addScaledVector(d, j.len * 0.5);
      // effective acceleration at the limb's centre (inertial frame of the tumbling body)
      const g = _rg.set(0, -32, 0).sub(acc);
      _rf2.crossVectors(wB, r); g.sub(_rf3.crossVectors(wB, _rf2)); g.sub(_rf3.crossVectors(dW, r));
      // airflow drag & loose cross-axis flutter during hit-trail / ragdoll flight (keeps forearms, shins & head whipping loosely)
      if (!j.cloth && trailFlow > 0.05) {
        const drag = (j.name.startsWith('forearm') || j.name.startsWith('shin') ? 1.15 : j.name === 'head' || j.name === 'neck' ? 0.65 : 0.75) * trailFlow;
        g.addScaledVector(this.vel, -0.85 * drag);
        const ph = this.t * (11.5 + (ji % 5) * 2.1) + seed + ji * 1.37;
        const flAmp = (6 + Math.min(22, spd * 0.42)) * drag;
        g.x += Math.sin(ph) * flAmp;
        g.y += Math.cos(ph * 1.17 + 0.8) * flAmp * 0.85;
        g.z += Math.sin(ph * 0.89 + 2.1) * flAmp;
      }
      if (j.cloth) g.addScaledVector(this.vel, -1.5).add(_rt.set(0, -10, 0)); // cloth also feels the air rushing past
      if (j.cloth && clothOnly) g.addScaledVector(yawF, -38 - 14 * Math.sin(this.t * 5.3 + j.len * 9)).add(_rt.set(Math.sin(this.t * 3.1) * 8, 10 + 6 * Math.sin(this.t * 4.7 + j.th.x), 0)); // dramatic billow while holding
      const alphaW = _rt.crossVectors(d, g).multiplyScalar(1.5 / j.len);
      // limbs can't sink into the floor: push the tip back up and damp
      const tipY = _rp.y + d.y * j.len; let cdamp = 0;
      if (tipY < floorY + 0.06) { alphaW.add(_rg.crossVectors(d, _rp.set(0, (floorY + 0.06 - tipY) * 900, 0)).multiplyScalar(1 / j.len)); cdamp = 10; }
      const aL = alphaW.applyQuaternion(_rqi);
      const firm = controlled && j.hitLim;
      const c = (firm ? j.hitC : j.c) + cdamp + (resting ? 9 : 0), k = (firm ? j.hitK : j.k) * (resting ? 1.5 : 1);
      // Keep light hits from being thrown backward by the sudden change in velocity.
      if (controlled && !rd && !j.cloth && (j.name === 'spine' || j.name === 'chest' || j.name === 'upper_chest' || j.name === 'neck' || j.name === 'head')) aL.multiplyScalar(0.15);
      for (let s = 0; s < n; s++) {
        j.w.x += (aL.x - k * j.th.x - c * j.w.x) * sdt; j.w.y += (aL.y - k * j.th.y - c * j.w.y) * sdt; j.w.z += (aL.z - k * j.th.z - c * j.w.z) * sdt;
        if (j.w.length() > 30) j.w.setLength(30);
        j.th.addScaledVector(j.w, sdt);
        const L = firm ? j.hitLim : j.lim; // joint limits: inelastic stop with a little bounce
        if (j.th.x < L[0]) { j.th.x = L[0]; if (j.w.x < 0) j.w.x *= -0.15; } else if (j.th.x > L[1]) { j.th.x = L[1]; if (j.w.x > 0) j.w.x *= -0.15; }
        if (j.th.y < L[2]) { j.th.y = L[2]; if (j.w.y < 0) j.w.y *= -0.15; } else if (j.th.y > L[3]) { j.th.y = L[3]; if (j.w.y > 0) j.w.y *= -0.15; }
        if (j.th.z < L[4]) { j.th.z = L[4]; if (j.w.z < 0) j.w.z *= -0.15; } else if (j.th.z > L[5]) { j.th.z = L[5]; if (j.w.z > 0) j.w.z *= -0.15; }
      }
      if (controlled && !rd && !j.cloth && (j.name === 'spine' || j.name === 'chest' || j.name === 'upper_chest' || j.name === 'neck' || j.name === 'head') && j.th.lengthSq() > 0.10 * 0.10) {
        j.th.setLength(0.10); j.w.multiplyScalar(0.5);
      }
      let ang = j.th.length() * R.w;
      if (brace > 0 && this.grabbedBy.def.noFly && !j.cloth && (j.name.startsWith('upper_arm') || j.name.startsWith('forearm') || j.name.startsWith('thigh') || j.name.startsWith('shin'))) {
        // Hold the limbs close to the carried pose, retaining 30% of the airflow flutter and steering sway.
        ang *= 1 - 0.7 * brace;
      }
      if (ang > 1e-5) j.bone.quaternion.multiply(_rq.setFromAxisAngle(_rt.copy(j.th).divideScalar(j.th.length()), ang));
    }
  }
  // eye beam: neck + head turn the face toward the beam's aim point (clamped)
  trackHead(w) {
    const A = this.anim, head = A.B('head'), neck = A.B('neck'); if (!head || !A.faceLocal) return;
    const tgt = this.beamTarget; if (!tgt) return;
    this.rig.root.updateMatrixWorld(true);
    for (const [bone, k] of [[neck, 0.4], [head, 0.6]]) {
      if (!bone) continue;
      head.getWorldPosition(_hb); head.getWorldQuaternion(_hq);
      const face = _hf.copy(A.faceLocal).applyQuaternion(_hq), to = _hb.subVectors(tgt, _hb).normalize();
      let ang = face.angleTo(to); if (ang < 1e-3) continue;
      const lim = Math.min(ang, 0.9) / ang;
      _hq2.setFromUnitVectors(face, to).slerp(_qI, 1 - lim * k * w);
      bone.getWorldQuaternion(_hq); _hq.premultiply(_hq2); bone.parent.getWorldQuaternion(_cp); bone.quaternion.copy(_cp.invert().multiply(_hq)); bone.updateMatrixWorld(true);
    }
  }
  mouthPosition(out) { if (!this.mouth) return null; this.rig.root.updateMatrixWorld(true); return this.mouth.getWorldPosition(out); }
  eyePositions(out) { if (!this.eyes) return null; this.rig.root.updateMatrixWorld(true); return this.eyes.map((e, i) => e.getWorldPosition(out[i])); }
  // ---- choke hold posing on the skinned rig (attacker: arm up gripping the throat, other fist cocked; victim: dangling, clawing) ----
  aimBone(bone, dir, w = 1) {
    if (!bone || w <= 0) return;
    bone.getWorldQuaternion(_cq); const cur = _cv.set(0, 1, 0).applyQuaternion(_cq);
    _cd.setFromUnitVectors(cur, _cv2.copy(dir).normalize()); if (w < 1) _cd.slerp(_qI, 1 - w);
    _cq.premultiply(_cd); bone.parent.getWorldQuaternion(_cp); bone.quaternion.copy(_cp.invert().multiply(_cq)); bone.updateMatrixWorld(true);
  }
  // Black Feud RT: both arms thrust out along the aim, palms forward (the red lightning leaves his palms)
  boltPose(dt) {
    const A = this.anim, act = this.action; if (!A) return;
    const on = !this.ragdoll && act && act.type === 'blast' && act.beam && !act.pending ? 1 : 0;
    this.boltW = THREE.MathUtils.clamp((this.boltW || 0) + (on ? dt * 14 : -dt * 8), 0, 1); const w = this.boltW; if (w <= 0) return;
    const e = w * w * (3 - 2 * w), B = A.B, Rt = _cr.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw)), a = _c1.copy(this.aim).normalize();
    this.rig.root.updateMatrixWorld(true);
    for (const [side, k] of [['L', -1], ['R', 1]]) {
      const d = _c2.copy(a).addScaledVector(Rt, 0.07 * k).normalize();
      this.aimBone(B('upper_arm.' + side), d, e); this.aimBone(B('forearm.' + side), d, e); this.aimBone(B('hand.' + side), d, e * 0.9);
    }
  }
  chokePose(dt) {
    const A = this.anim; if (!A) return;
    const B = A.B, act = this.action, t = this.t;
    const F = _cf.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)), Rt = _cr.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw)), U = _cu.set(0, 1, 0);
    const hold = act && act.type === 'tackle' && act.mode && act.mode !== 'drive' && this.grabbing;
    this.holdW = THREE.MathUtils.clamp((this.holdW || 0) + (hold || (act && act.mode === 'punch' && act.strikeT !== undefined) || (act && act.mode === 'backhand') ? dt * (this.isPlayer === true ? PLAYER_GRAB.settle : 7) : (Hero.debugOld ? -dt * 5 : -dt * 2.5)), 0, 1);
    const att = Hero.debugOld ? this.holdW : this.holdW * this.holdW * (3 - 2 * this.holdW); // smoothstep: no lurch at either end of the blend
    const live = hold || (act && act.type === 'tackle' && (act.mode === 'punch' || act.mode === 'backhand'));
    if (att > 0 && !live && this._chokeLast && !Hero.debugOld) { // fading out after the hold / charged punch ends: ease out of the LAST pose,
      const L = this._chokeLast; this.rig.root.updateMatrixWorld(true); // not the default grip (that snapped the arms ~145 deg)
      this.aimBone(B('upper_arm.R'), L.grip, att); this.aimBone(B('forearm.R'), L.grip, att); this.aimBone(B('hand.R'), L.grip, att * 0.8);
      this.aimBone(B('upper_arm.L'), L.up, att); this.aimBone(B('forearm.L'), L.fo, att);
    } else if (att > 0) {
      this.rig.root.updateMatrixWorld(true);
      const spin = act?.mode === 'spin', thrug = this.key === 'villainC' || !!this.def.neckToss /* Nolan: Thrug's one-handed throat hold + neck toss */, bh = act?.mode === 'backhand', toss = thrug && act?.mode === 'toss' && !!this.grabbing;
      // gripping arm (right): extended up and forward at the victim's throat.
      // Thrug's hold is a locked-out one-handed throat grab (free arm clearly away from the neck) so he reads stronger.
      let grip = thrug
        ? _c1.copy(F).multiplyScalar(spin ? 1.0 : 1.08).addScaledVector(U, spin ? 0.28 : 0.78).addScaledVector(Rt, 0.06)
        : _c1.copy(F).multiplyScalar(spin ? 0.95 : 0.9).addScaledVector(U, spin ? 0.22 : 0.55).addScaledVector(Rt, 0.04);
      if (toss) { // neck-hold side toss (Ben): the straight right arm keeps the victim by the neck in front, gathers slightly across the body,
        // then the straight arm swings out to Thrug's right; the victim leaves along that right-hand direction.
        const u = Math.min(1, (act.tossT || 0) / NECK_TOSS_DUR), W = 0.38, sm = x => x * x * (3 - 2 * x);
        const hold = [1.08, 0.06, 0.78], gather = [0.98, -0.22, 0.72], side = [0.12, 1.3, 0.22]; // [forward, right, up]
        const k = u < W ? sm(u / W) : sm((u - W) / (1 - W)), a0 = u < W ? hold : gather, a1 = u < W ? gather : side;
        grip = _c1.copy(F).multiplyScalar(a0[0] + (a1[0] - a0[0]) * k).addScaledVector(Rt, a0[1] + (a1[1] - a0[1]) * k).addScaledVector(U, a0[2] + (a1[2] - a0[2]) * k);
      }
      this.aimBone(B('upper_arm.R'), grip, att); this.aimBone(B('forearm.R'), grip, att); this.aimBone(B('hand.R'), grip, att * 0.8);
      // free arm (left): elbow back, fist cocked by the shoulder; charges further back; then the strike.
      // Thrug: arm hangs free at his side while he holds, then a horizontal backhand swipe with that free hand.
      const c = act?.charge || 0, s = act?.strikeT !== undefined ? Math.min(1, act.strikeT / 0.09) : 0;
      let up, fo;
      if (thrug && bh) {
        const c = act.charge || 0, hitAt = act.hitAt || 0.12;
        const s = act.strikeT !== undefined ? Math.min(1, act.strikeT / hitAt) : 0;
        const wind = _c2.copy(F).multiplyScalar(-0.35 - 0.35 * c).addScaledVector(U, 0.15 + 0.1 * c).addScaledVector(Rt, -0.85 - 0.25 * c);
        const sw = _c3.copy(F).multiplyScalar(0.55).addScaledVector(U, 0.25).addScaledVector(Rt, 0.85);
        up = wind.normalize().lerp(sw.clone().normalize(), s);
        fo = _c4.copy(F).multiplyScalar(-0.1 + 0.8 * s).addScaledVector(U, 0.2).addScaledVector(Rt, -0.7 - 0.2 * c + 1.7 * s).normalize();
      } else if (thrug) {
        up = _c2.copy(F).multiplyScalar(-0.05).addScaledVector(U, -0.95).addScaledVector(Rt, -0.65); // hanging free, clearly not on the throat
        fo = _c3.copy(F).multiplyScalar(0.05).addScaledVector(U, -0.35).addScaledVector(Rt, -0.4);
      } else {
        up = _c2.copy(F).multiplyScalar(-0.55 - 0.45 * c).addScaledVector(U, -0.55 + 0.15 * c).addScaledVector(Rt, -0.45);
        fo = _c3.copy(F).multiplyScalar(0.45).addScaledVector(U, 0.85).addScaledVector(Rt, 0.12);
        if (s > 0) { const st = _c4.copy(F).addScaledVector(U, 0.3).addScaledVector(Rt, 0.18).normalize(); up.normalize().lerp(st, s); fo.normalize().lerp(st, s); }
      }
      this.aimBone(B('upper_arm.L'), up, att); this.aimBone(B('forearm.L'), fo, att);
      const L = this._chokeLast || (this._chokeLast = { grip: new THREE.Vector3(), up: new THREE.Vector3(), fo: new THREE.Vector3() });
      L.grip.copy(grip); L.up.copy(up); L.fo.copy(fo);
      const sp = B('spine'); if (sp && c > 0) sp.quaternion.multiply(_cd.setFromAxisAngle(_cv.set(0, 1, 0), -0.35 * c * (1 - s) + 0.25 * s)); // twist into the punch
    }
    // Black Feud's neck carry: both arms out in front, hands closing round the victim's neck
    if (this.def.noFly) {
      const carry = !!(act && act.type === 'tackle' && act.mode === 'drive' && this.grabbing);
      this.carryW = THREE.MathUtils.clamp((this.carryW || 0) + (carry ? dt * 14 : -dt * 6), 0, 1);
      const cw = this.carryW * this.carryW * (3 - 2 * this.carryW);
      if (cw > 0) {
        this.rig.root.updateMatrixWorld(true);
        for (const [side, k] of [['L', -1], ['R', 1]]) {
          this.aimBone(B('upper_arm.' + side), _c2.copy(F).multiplyScalar(0.95).addScaledVector(U, 0.22).addScaledVector(Rt, 0.16 * k), cw);
          this.aimBone(B('forearm.' + side), _c2.copy(F).multiplyScalar(0.85).addScaledVector(U, 0.2).addScaledVector(Rt, -0.42 * k), cw);
          this.aimBone(B('hand.' + side), _c2.copy(F).multiplyScalar(0.5).addScaledVector(Rt, -0.8 * k), cw * 0.8);
        }
      }
    }
    // victim dangling by the throat
    const g = this.grabbedBy, gm = g?.action?.mode, dangle = g && gm && (gm !== 'drive' || !!g.def.noFly);
    this.dangleW = THREE.MathUtils.clamp((this.dangleW || 0) + (dangle ? dt * 7 : -dt * 6), 0, 1);
    const w = this.dangleW; if (w <= 0) return;
    this.rig.root.updateMatrixWorld(true);
    const spinOut = gm === 'spin' ? Math.min(1.2, Math.abs(g.action.spinRate || 0) * 0.08) : 0;
    const Fv = F, out = _c4.copy(Fv).multiplyScalar(-spinOut); // legs fly outward while being spun
    const sway = this.tackleBrace() > 0 && g?.def.noFly ? 0.3 : 1;
    const sw = Math.sin(t * 2.4) * 0.12 * sway, sw2 = Math.sin(t * 2.4 + 1.3) * 0.12 * sway, cl = Math.sin(t * 9) * 0.12 * sway;
    for (const [side, k] of [['L', -1], ['R', 1]]) {
      const so = _c1.copy(Rt).multiplyScalar(k); // outward on this side
      this.aimBone(B('upper_arm.' + side), _c2.copy(Fv).multiplyScalar(0.6).addScaledVector(U, 0.45 + cl * k).addScaledVector(so, 0.35), w);
      this.aimBone(B('forearm.' + side), _c2.copy(U).multiplyScalar(0.55).addScaledVector(Fv, 0.15).addScaledVector(so, -0.85), w); // hands claw at the arm under the chin
      this.aimBone(B('thigh.' + side), _c2.set(0, -1, 0).addScaledVector(Fv, 0.1 + (k < 0 ? sw : sw2)).add(out).addScaledVector(so, 0.05), w);
      this.aimBone(B('shin.' + side), _c2.set(0, -1, 0).addScaledVector(Fv, -0.08 + (k < 0 ? sw2 : sw) * 0.6).add(out), w);
    }
    this.aimBone(B('neck'), _c2.copy(U).addScaledVector(Fv, -0.35), w * 0.8); // head forced back
  }
  // ---- universal hit-reaction impulse (Ben t364u/t365u/t366u) ----
  // Triggered whenever a character is punched, countered, blasted, or hit in any way.
  // Sets up the crunched C-curve + forward-trailing pose blend and injects an asymmetric double-pendulum
  // angular-velocity impulse into the skeleton's ragdoll springs (zero per-frame allocations).
  // Mid-air recovery: quickly release the knocked-back pose so the tucked backflip is visible.
  beginHitRecovery(blend = null) {
    const hr = this.hitReact, R = this.anim?.rag;
    this.ragBlend = blend;
    this.hitRecovery = { t: 0, hitW: hr?.w || 0, ragW: R?.w || 0, tackledW: this.tackledW || 0 };
    if (hr) { hr.active = false; hr.peak = 0; hr.t = 0; }
  }
  finishHitRecovery() {
    this.hitRecovery = null;
    const hr = this.hitReact, R = this.anim?.rag;
    if (hr) { hr.active = false; hr.w = 0; hr.peak = 0; hr.t = 0; hr.rag = false; hr.control = false; }
    this.tackledW = 0;
    if (R) {
      R.w = 0; R.active = false;
      R.prevVel.copy(this.vel); R.prevW.set(0, 0, 0);
      for (const j of R.joints) { j.th.set(0, 0, 0); j.w.set(0, 0, 0); if (j.rest) j.bone.quaternion.copy(j.rest); }
    }
  }
  triggerHitReact(dir, intensity = 0.85, isRagdoll = false) {
    if (this.finishedBy || this.grabbedBy || this.legGrabbedBy || this.slammedBy) return;
    this.hitRecovery = null; // a new hit takes over from the current pose
    const hr = this.hitReact;
    let dx = dir ? dir.x : -Math.sin(this.yaw);
    let dy = dir ? dir.y : 0;
    let dz = dir ? dir.z : -Math.cos(this.yaw);
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-4) { dx /= len; dy /= len; dz /= len; }
    else { dx = -Math.sin(this.yaw); dy = 0; dz = -Math.cos(this.yaw); }
    const peak = THREE.MathUtils.clamp(intensity, 0.38, 1.0);
    hr.active = true;
    hr.t = 0;
    hr.peak = Math.max(hr.peak * 0.4, peak);
    hr.dur = isRagdoll ? (0.68 + 0.32 * peak) : (0.38 + 0.18 * peak);
    hr.dx = dx; hr.dy = dy; hr.dz = dz;
    hr.rag = !!isRagdoll;
    hr.control = true;
    hr.seed = (hr.seed + 2.39996) % 6.283185;
    hr.w = Math.max(hr.w, peak * 0.55); // immediate snap on the impact frame

    // inject asymmetric velocity-driven ragdoll spring whip into limbs, torso & head
    const R = this.anim?.rag;
    if (R) {
      if (!R.active) {
        R.active = true; R.prevVel.copy(this.vel); R.prevW.set(0, 0, 0);
        for (let i = 0; i < R.joints.length; i++) { R.joints[i].th.set(0, 0, 0); R.joints[i].w.set(0, 0, 0); }
      }
      R.w = Math.max(R.w, 0.72 * peak);
      const s = hr.seed, sn = Math.sin(s), cs = Math.cos(s), imp = (8 + 14 * peak);
      for (let i = 0; i < R.joints.length; i++) {
        const j = R.joints[i], nm = j.name;
        if (j.cloth) continue;
        if (nm === 'spine' || nm === 'chest' || nm === 'upper_chest') {
          j.w.x += imp * 0.42; j.w.y += sn * imp * 0.25; j.w.z += cs * imp * 0.2;
        } else if (nm === 'neck' || nm === 'head') {
          j.w.x += imp * 0.65; j.w.y += cs * imp * 0.45; j.w.z += sn * imp * 0.38;
        } else if (nm === 'upper_arm.L') {
          j.w.x += imp * (0.75 + 0.35 * sn); j.w.y += imp * 0.3 * cs; j.w.z -= imp * (0.55 + 0.3 * cs);
        } else if (nm === 'upper_arm.R') {
          j.w.x += imp * (0.75 - 0.35 * sn); j.w.y -= imp * 0.3 * cs; j.w.z += imp * (0.55 - 0.3 * cs);
        } else if (nm === 'forearm.L') {
          // double-pendulum lag: opposite initial whip so forearm lags behind upper arm then snaps forward
          j.w.x -= imp * (0.95 + 0.35 * cs); j.w.z -= imp * (0.4 + 0.25 * sn);
        } else if (nm === 'forearm.R') {
          j.w.x -= imp * (0.95 - 0.35 * cs); j.w.z += imp * (0.4 - 0.25 * sn);
        } else if (nm === 'thigh.L') {
          j.w.x += imp * (0.65 + 0.3 * cs); j.w.z -= imp * (0.28 + 0.2 * sn);
        } else if (nm === 'thigh.R') {
          j.w.x += imp * (0.65 - 0.3 * cs); j.w.z += imp * (0.28 - 0.2 * sn);
        } else if (nm === 'shin.L') {
          j.w.x -= imp * (0.85 + 0.3 * sn); j.w.z -= imp * 0.18 * cs;
        } else if (nm === 'shin.R') {
          j.w.x -= imp * (0.85 - 0.3 * sn); j.w.z += imp * 0.18 * cs;
        }
      }
    }
  }
  // Shared crunched C-curve + forward-bowed head + forward-trailing limbs equilibrium pose
  // F = direction toward impact/attacker (opposite to backward propulsion), U = torso plane up, Rt = F x U
  applyCrunchedTrailPose(B, F, U, Rt, e, seed = 0, loose = true, braced = false) {
    const t = this.t;
    const fl = Math.sin(t * 9.2 + seed) * 0.08, fl2 = Math.sin(t * 7.8 + seed + 2.1) * 0.08;
    if (loose && !this.ragdoll && !this.hitRecovery && this.hitReact?.w > 0) {
      // Light recoil: hold a forward C-curve while the rest of the reaction recovers.
      const l = Math.min(1, e * 1.6), le = l * l * (3 - 2 * l), lh = this.hitReact;
      const fade = lh.active ? 1 : Math.min(1, lh.w / 0.25);
      const tW = Math.max(e, le * fade);
      this.aimBone(B('spine'), _c2.copy(U).multiplyScalar(0.98).addScaledVector(F, 0.16), tW * 0.9);
      this.aimBone(B('chest'), _c2.copy(U).multiplyScalar(0.84).addScaledVector(F, 0.54), tW * 0.94);
      this.aimBone(B('upper_chest'), _c2.copy(U).multiplyScalar(0.72).addScaledVector(F, 0.69), tW * 0.95);
      this.aimBone(B('neck'), _c2.copy(U).multiplyScalar(0.70).addScaledVector(F, 0.71), tW * 0.92);
      this.aimBone(B('head'), _c2.copy(U).multiplyScalar(0.64).addScaledVector(F, 0.77), tW * 0.92);
    } else {
    // Deep folded C-curve around the impact point: open enough to read cleanly (not a tight fetal ball),
    // with chest/upper_chest crunched forward around the hit and head bowed forward trailing with the limbs (Ben t366u)
    this.aimBone(B('spine'), _c2.copy(U).multiplyScalar(0.97).addScaledVector(F, 0.16), e * 0.76);
    this.aimBone(B('chest'), _c2.copy(U).multiplyScalar(0.78).addScaledVector(F, 0.62), e * 0.84);
    this.aimBone(B('upper_chest'), _c2.copy(U).multiplyScalar(0.64).addScaledVector(F, 0.77), e * 0.86);
    // Forward-bowed head (Ben t366u): bowed slightly forward toward F, trailing with the arms & legs rather than tipped back
    this.aimBone(B('neck'), _c2.copy(U).multiplyScalar(0.66).addScaledVector(F, 0.75).addScaledVector(Rt, fl * 0.45), e * (loose ? 0.76 : 0.85));
    this.aimBone(B('head'), _c2.copy(U).multiplyScalar(0.56).addScaledVector(F, 0.83).addScaledVector(Rt, fl2 * 0.55), e * (loose ? 0.74 : 0.85));
    }
    // Arms & legs extended clearly forward into the rush of air (forearms & shins weighted looser so ragdoll springs whip them freely)
    const asym = Math.sin(seed) * 0.16;
    const armW = loose ? e * 0.94 : e, foreW = loose ? e * 0.91 : e, legW = loose ? e * 0.93 : e, shinW = loose ? e * 0.91 : e;
    for (const [side, k] of [['L', -1], ['R', 1]]) {
      const so = _c4.copy(Rt).multiplyScalar(k), f = (k < 0 ? fl : fl2) * (braced ? 0.3 : 1), a = k < 0 ? asym : -asym;
      this.aimBone(B('upper_arm.' + side), _c1.copy(F).multiplyScalar(0.92).addScaledVector(so, 0.44 + a * 0.35).addScaledVector(U, 0.18 + f + a * 0.38), armW);
      this.aimBone(B('forearm.' + side), _c1.copy(F).multiplyScalar(0.97).addScaledVector(so, 0.38 + a * 0.30).addScaledVector(U, 0.12 + f * 0.85 + a * 0.30), foreW);
      this.aimBone(B('hand.' + side), _c1.copy(F).multiplyScalar(0.99).addScaledVector(so, 0.22), foreW * 0.82);
      this.aimBone(B('thigh.' + side), _c1.copy(F).multiplyScalar(0.80).addScaledVector(U, -0.58 + f + a * 0.4).addScaledVector(so, 0.20 + a * 0.2), legW);
      this.aimBone(B('shin.' + side), _c1.copy(F).multiplyScalar(0.83).addScaledVector(U, -0.54 + f * 0.85 + a * 0.35).addScaledVector(so, 0.16), shinW);
      this.aimBone(B('foot.' + side), _c1.copy(F).multiplyScalar(0.84).addScaledVector(U, -0.54), shinW * 0.8);
    }
  }
  // ---- universal hit-reaction trail pose (blends with ragdollJoints on top!) ----
  hitTrailPose(dt) {
    const A = this.anim, hr = this.hitReact;
    if (!A || !A.B || !hr) return;
    const rd = this.ragdoll;
    const locked = !!this.grabbedBy || !!this.legGrabbedBy || !!this.slammedBy || !!this.finishedBy;
    if (!rd && this.hitRecovery) {
      if (hr.w <= 0) return;
    } else {
    let targetW = 0;
    if (!locked && hr.active) {
      hr.t += dt;
      if (rd) {
        // Active during the airborne rocket-backwards phase; smoothly fades out after bouncing/slowing or when getting up
        const spd = this.vel.length();
        const airborne = rd.rest <= 0 && rd.getUp <= 0;
        const speedK = THREE.MathUtils.clamp((spd - 4) / 20, 0, 1);
        const bounceFade = rd.bounces > 0 ? Math.max(0, 1 - rd.bounces * 0.55) : 1;
        const timeFade = hr.t < hr.dur ? 1 : Math.max(0, 1 - (hr.t - hr.dur) / 0.35);
        targetW = airborne ? hr.peak * Math.max(speedK * 0.85, timeFade * 0.9) * bounceFade : 0;
        if (rd.holdAirPose && !rd.hitGround && !this.tossHeld) targetW = hr.peak * 0.9;
        if (targetW < 0.02 && hr.t > 0.25) hr.active = false;
      } else {
        // Non-ragdoll hit (ray, fire, beam push, light hit): crisp recoil C-crunch + whip, then smooth recovery
        const u = hr.t / Math.max(hr.dur, 0.15);
        if (u < 1) targetW = hr.peak * (1 - u * u * 0.85);
        else { targetW = 0; hr.active = false; }
      }
    } else if (locked) {
      hr.active = false;
    }
    const rate = targetW > hr.w ? 24 : 7.5;
    hr.w += (targetW - hr.w) * Math.min(1, dt * rate);
    }
    if (hr.w < 0.008) { if (!this.hitRecovery || rd) hr.w = 0; return; }
    if ((this.tackledW || 0) > 0.5) return; // tackledPose owns the frame while actively carried
    const e = hr.w * hr.w * (3 - 2 * hr.w);
    this.rig.root.updateMatrixWorld(true);
    // F = forward toward impact (opposite to knockback/flight velocity)
    const spd = this.vel.length();
    const F = _cf.set(-hr.dx, -hr.dy * 0.45, -hr.dz);
    if (rd && rd.holdAirPose && !rd.hitGround && !this.tossHeld) {
      // Keep arms and legs forward toward the attacker throughout the airborne flight, including the fall.
      F.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    } else if (rd && spd > 6) {
      _c1.copy(this.vel).multiplyScalar(-1 / spd);
      _c1.y *= 0.45;
      if (_c1.lengthSq() > 1e-4) F.lerp(_c1.normalize(), 0.55);
    }
    if (F.lengthSq() < 1e-4) F.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    F.normalize();
    // Derive U from the body's own world up orthogonalized against F so the C-curve never fights pelvis orientation
    this.rig.body.getWorldQuaternion(_rq);
    const U = _cu.set(0, 1, 0);
    if (rd) U.applyQuaternion(_rq);
    U.addScaledVector(F, -U.dot(F));
    if (U.lengthSq() < 0.05) U.set(0, 1, 0).addScaledVector(F, -F.y);
    if (U.lengthSq() < 1e-4) U.set(0, 1, 0);
    U.normalize();
    const Rt = _cr.crossVectors(F, U).normalize();
    this.applyCrunchedTrailPose(A.B, F, U, Rt, e, hr.seed, true);
  }
  // ---- tackled victim (Ben t355u + t366u): being driven / rammed backwards, deep C-curve crunch with head, arms and legs trailing forward ----
  tackledPose(dt) {
    const A = this.anim; if (!A || !A.B) return;
    const g = this.grabbedBy, ga = g && g.action;
    const on = !this.ragdoll && !this.ko && !!ga && ga.type === 'tackle' && ga.mode === 'drive' && !g.def.noFly
      && this.faceSlamPitch === undefined && !this.slammedBy && !this.legGrabbedBy;
    this.tackledW = THREE.MathUtils.clamp((this.tackledW || 0) + (on ? dt * 12 : -dt * 7), 0, 1);
    const w = this.tackledW; if (w <= 0) return;
    const e = w * w * (3 - 2 * w), B = A.B;
    this.rig.root.updateMatrixWorld(true);
    const F = _cf.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)), Rt = _cr.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw)), U = _cu.set(0, 1, 0);
    this.applyCrunchedTrailPose(B, F, U, Rt, e, 0.7, false, on);
  }
  // Final limb-only brace: reduce both flutter and the sway carried through the victim's torso during turns.
  // Spring simulation itself is unchanged, preserving the original reaction when the victim is released.
  braceTackledLimbs() {
    if (!this.grabbedBy || this.grabbedBy.def.noFly) return;
    const brace = this.tackleBrace();
    if (brace <= 0) return;
    const B = this.anim.B, t = this.t, seed = 0.7;
    this.rig.root.updateMatrixWorld(true);
    const F = _cf.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)), Rt = _cr.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw)), U = _cu.set(0, 1, 0);
    const fl = Math.sin(t * 9.2 + seed) * 0.08 * 0.3, fl2 = Math.sin(t * 7.8 + seed + 2.1) * 0.08 * 0.3;
    const asym = Math.sin(seed) * 0.16, w = 0.7 * brace;
    for (const [side, k] of [['L', -1], ['R', 1]]) {
      const so = _c4.copy(Rt).multiplyScalar(k), f = k < 0 ? fl : fl2, a = k < 0 ? asym : -asym;
      this.aimBone(B('upper_arm.' + side), _c1.copy(F).multiplyScalar(0.92).addScaledVector(so, 0.44 + a * 0.35).addScaledVector(U, 0.18 + f + a * 0.38), w);
      this.aimBone(B('forearm.' + side), _c1.copy(F).multiplyScalar(0.97).addScaledVector(so, 0.38 + a * 0.30).addScaledVector(U, 0.12 + f * 0.85 + a * 0.30), w);
      this.aimBone(B('thigh.' + side), _c1.copy(F).multiplyScalar(0.80).addScaledVector(U, -0.58 + f + a * 0.4).addScaledVector(so, 0.20 + a * 0.2), w);
      this.aimBone(B('shin.' + side), _c1.copy(F).multiplyScalar(0.83).addScaledVector(U, -0.54 + f * 0.85 + a * 0.35).addScaledVector(so, 0.16), w);
    }
  }
  // Ben t416u: fold the victim's midsection around the flying tackler's shoulder.
  // Preserve the approved limb directions and leave both characters' gameplay positions unchanged.
  archTackledTorso() {
    const g = this.grabbedBy;
    if (!g || g.def.noFly || this.headbutt) return;
    const w = this.tackleBrace();
    if (w <= 0) return;
    const B = this.anim.B, G = g.anim?.B;
    const hips = B('hips'), spine = B('spine'), chest = B('chest'), upper = B('upper_chest');
    if (!hips || !spine || !chest || !upper || !G) return;
    const sL = G('upper_arm.L'), sR = G('upper_arm.R');
    if (!sL || !sR) return;

    const T = this._tackleArch || (this._tackleArch = {
      shoulder: new THREE.Vector3(), belly: new THREE.Vector3(), target: new THREE.Vector3(),
      delta: new THREE.Vector3(), dir: new THREE.Vector3(), parent: new THREE.Quaternion(),
      limbs: ['upper_arm.L', 'forearm.L', 'hand.L', 'upper_arm.R', 'forearm.R', 'hand.R',
        'thigh.L', 'shin.L', 'foot.L', 'thigh.R', 'shin.R', 'foot.R']
        .map(n => ({ b: B(n), q: new THREE.Quaternion() })).filter(x => x.b)
    });
    this.rig.root.updateMatrixWorld(true);
    g.rig.root.updateMatrixWorld(true);
    for (const l of T.limbs) l.b.getWorldQuaternion(l.q);

    const F = _cf.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)), U = _cu.set(0, 1, 0);
    // Lower back leads away from the tackler to the belly; the upper body curls back over the shoulder.
    const bend = (bone, forward, up) => this.aimBone(bone, T.dir.copy(F).multiplyScalar(forward).addScaledVector(U, up), w);
    bend(hips, -0.45, 0.89);
    bend(spine, -0.30, 0.95);
    bend(chest, 0.42, 0.91);
    if (g.key === 'tiger') {
      // Temper Tiger flies with his head higher; keep the victim's upper body in front of his muzzle.
      bend(upper, 0.62, 0.78);
      bend(B('neck'), 0.65, 0.76);
      bend(B('head'), 0.60, 0.80);
    } else {
      bend(upper, 0.91, 0.41);
      bend(B('neck'), 0.98, 0.20);
      bend(B('head'), 0.98, 0.18);
    }

    // Restore the exact approved arm and leg orientation after bending the torso.
    for (const l of T.limbs) {
      l.b.parent.getWorldQuaternion(T.parent);
      l.b.quaternion.copy(T.parent.invert().multiply(l.q));
      l.b.updateMatrixWorld(true);
    }

    // Visual-only alignment. Animate resets the root to the gameplay position on the next frame.
    sL.getWorldPosition(T.shoulder);
    T.shoulder.add(sR.getWorldPosition(T.dir)).multiplyScalar(0.5);
    T.shoulder.add(g.pos).sub(g.rig.root.position);
    const k = (g.def.height || 1.83) / 1.83, vk = (this.def.height || 1.83) / 1.83;
    spine.getWorldPosition(T.belly);
    T.belly.lerp(chest.getWorldPosition(T.dir), 0.65);
    T.target.copy(T.shoulder).addScaledVector(F, -(0.23 * k + 0.19 * vk + (g.key === 'tiger' ? 0.08 : 0)));
    T.delta.subVectors(T.target, T.belly);
    // Keep the existing lateral position; only align height and forward contact.
    const RtX = -Math.cos(this.yaw), RtZ = Math.sin(this.yaw);
    const lateral = T.delta.x * RtX + T.delta.z * RtZ;
    T.delta.x -= lateral * RtX; T.delta.z -= lateral * RtZ;
    T.delta.x = THREE.MathUtils.clamp(T.delta.x, -0.6, 0.6);
    T.delta.z = THREE.MathUtils.clamp(T.delta.z, -0.6, 0.6);
    T.delta.y = THREE.MathUtils.clamp(T.delta.y, -0.25, 0.65);
    this.rig.root.position.copy(this.pos).addScaledVector(T.delta, w);
    this.rig.root.updateMatrixWorld(true);
  }
  // ---- flying tackler arm wrap (Ben t358u): the attacker's arms come in closer and wrap round the victim's sides ----
  // Only the flying drive / ram carry (not the hold, choke, leg grab, stomp, or Black Feud's grounded neck carry).
  // The victim is placed by carryStep AFTER this pose runs, so at speed the victim's bones lag a frame behind; the chest
  // target is therefore rebuilt from the attacker's own position, yaw and the carry spacing / height, and stored as an
  // offset so the ease-out after release stays attached to the attacker.
  tacklerPose(dt) {
    const A = this.anim; if (!A || !A.B) return;
    const act = this.action, V = this.grabbing;
    const on = !this.ragdoll && !this.ko && !this.def.noFly && !!V && !V.ragdoll && !!act && act.type === 'tackle' && act.mode === 'drive'
      && !this.legGrabbing && V.faceSlamPitch === undefined;
    this.tacklerW = THREE.MathUtils.clamp((this.tacklerW || 0) + (on ? dt * 12 : -dt * 7), 0, 1);
    const w = this.tacklerW; if (w <= 0) return;
    const e = w * w * (3 - 2 * w), B = A.B;
    this.rig.root.updateMatrixWorld(true);
    const F = _cf.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)), Rt = _cr.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw)), U = _cu.set(0, 1, 0);
    const L = this._tacklerLast || (this._tacklerLast = { fwd: 0.95, up: 0.7, half: 0.2, depth: 0.2 });
    if (on) {
      const LIFT = { centurion: [-0.45, -0.7], nolan: [-0.45, -0.7], villainC: [-0.4, -0.75], villainA: [0.1, -0.3], villainB: [0.1, -0.3] };
      const lt = LIFT[this.key] || [0.1, 0.1];
      const lift = act.ram ? lt[1] : lt[0];
      L.fwd = !act.ram && (this.key === 'tiger' || this.key === 'villainA' || this.key === 'villainB') ? 0.75 : 0.95;
      const vh = (V.def && V.def.height) || 1.83;
      L.up = lift + 1.16 * vh / 1.83; // victim chest above the victim's root ~1.16 m at 1.83 m tall
      L.depth = THREE.MathUtils.clamp(0.19 * vh / 1.83, 0.16, 0.34);
      let span = 0.45;
      const sL = V.anim && V.anim.B && V.anim.B('upper_arm.L'), sR = V.anim && V.anim.B && V.anim.B('upper_arm.R');
      if (sL && sR) span = sL.getWorldPosition(_c2).distanceTo(sR.getWorldPosition(_c3));
      L.half = THREE.MathUtils.clamp(span * 0.40, 0.16, 0.36);
      L.ram = !!act.ram;
    }
    const drop = 0;
    const chest = new THREE.Vector3().copy(this.pos).addScaledVector(F, L.fwd).addScaledVector(U, L.up);
    for (const [side, k] of [['L', -1], ['R', 1]]) {
      const ua = B('upper_arm.' + side), fa = B('forearm.' + side), ha = B('hand.' + side);
      if (!ua || !fa) continue;
      const so = _c4.copy(Rt).multiplyScalar(k);
      // elbow: just outside the victim's side, at the ribs, near the victim's front surface
      const elbow = _c2.copy(chest).addScaledVector(so, -L.half * 0.15).addScaledVector(F, -L.depth * 0.35).addScaledVector(U, -0.03 - drop);
      this.aimBone(ua, _c1.copy(elbow).sub(ua.getWorldPosition(_c3)), e);
      // forearm: wraps inward round the side toward the victim's back
      const hand = _c3.copy(chest).addScaledVector(so, -L.half * 0.08).addScaledVector(F, L.depth * 0.9).addScaledVector(U, -0.07 - drop);
      this.aimBone(fa, _c1.copy(hand).sub(fa.getWorldPosition(_c2)), e);
      if (ha) this.aimBone(ha, _c1.copy(hand).sub(fa.getWorldPosition(_c2)), e * 0.85);
    }
  }
  // ---- face slam = aerial stomp (Ben t300u) ----
  // attacker: upright, descending onto the victim with the right leg bent (knee raised, foot driving down) as if stepping on them,
  //           left leg trailing slightly bent for balance, arms out / up for balance.
  // victim:   on their back, horizontal, arms thrown up in a guard in front of the face/chest, legs trailing upward as they fall.
  stompPose(dt) {
    const A = this.anim; if (!A || !A.B) return;
    const B = A.B, act = this.action;
    const att = !this.ragdoll && ((act && act.type === 'tackle' && act.mode === 'slam' && this.grabbing) || this.stompFollow > 0);
    const vic = !this.ragdoll && this.grabbedBy && this.faceSlamPitch !== undefined;
    this.stompW = THREE.MathUtils.clamp((this.stompW || 0) + (att ? dt * 16 : -dt * 7), 0, 1);
    this.stompVW = THREE.MathUtils.clamp((this.stompVW || 0) + (vic ? dt * 14 : -dt * 5), 0, 1);
    if (this.stompFollow > 0 && !this.ragdoll) this.stompFollow -= dt;
    const w = this.stompW * this.stompW * (3 - 2 * this.stompW), vw = this.stompVW * this.stompVW * (3 - 2 * this.stompVW);
    if (w <= 0 && vw <= 0) return;
    const F = _cf.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)), Rt = _cr.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw)), U = _cu.set(0, 1, 0);
    this.rig.root.updateMatrixWorld(true);
    if (w > 0) {
      const dive = att && act?.slam && act.slam.t >= 0.12 ? 1 : 0; // wind-up: knee comes up; dive: foot drives down
      // stomping leg (right): thigh lifted forward and up, shin folded down so the sole faces the victim
      this.aimBone(B('thigh.R'), _c1.copy(F).multiplyScalar(0.75).addScaledVector(U, 0.55 + 0.2 * (1 - dive)).addScaledVector(Rt, 0.12), w);
      this.aimBone(B('shin.R'), _c1.copy(U).multiplyScalar(-1).addScaledVector(F, 0.18 - 0.1 * dive), w);
      this.aimBone(B('foot.R'), _c1.copy(U).multiplyScalar(-0.55).addScaledVector(F, 0.8), w * 0.8);
      // balance leg (left): hanging, slightly bent back
      this.aimBone(B('thigh.L'), _c1.copy(U).multiplyScalar(-0.9).addScaledVector(F, -0.3).addScaledVector(Rt, -0.15), w);
      this.aimBone(B('shin.L'), _c1.copy(U).multiplyScalar(-0.8).addScaledVector(F, -0.6), w);
      // arms out to the sides and a little up, balancing
      for (const [side, k] of [['L', -1], ['R', 1]]) {
        const so = _c4.copy(Rt).multiplyScalar(k);
        this.aimBone(B('upper_arm.' + side), _c1.copy(so).multiplyScalar(0.85).addScaledVector(U, 0.35 - 0.25 * dive).addScaledVector(F, -0.2), w);
        this.aimBone(B('forearm.' + side), _c1.copy(so).multiplyScalar(0.7).addScaledVector(U, 0.55).addScaledVector(F, 0.25), w);
      }
      const sp = B('spine'); if (sp) sp.quaternion.multiply(_cd.setFromAxisAngle(_cv.set(1, 0, 0), 0.12 * w));
    }
    if (vw > 0) {
      // body is laid on its back (rotation.x = -PI/2): world up is the body's local +Z (face side). Pose limbs toward world up.
      const g = this.grabbedBy, t = this.t, fl = Math.sin(t * 11) * 0.12, fl2 = Math.sin(t * 9 + 1.7) * 0.12;
      const Fw = _c3.copy(F); // attacker's forward
      for (const [side, k] of [['L', -1], ['R', 1]]) {
        const so = _c4.copy(Rt).multiplyScalar(k), f = k < 0 ? fl : fl2;
        // arms: up in front of the face / chest, guarding (hands toward the stomping foot)
        this.aimBone(B('upper_arm.' + side), _c1.copy(U).multiplyScalar(1.0).addScaledVector(so, 0.35).addScaledVector(Fw, 0.1 + f), vw);
        this.aimBone(B('forearm.' + side), _c1.copy(U).multiplyScalar(1.0).addScaledVector(so, -0.15).addScaledVector(Fw, 0.1 - f), vw);
        this.aimBone(B('hand.' + side), _c1.copy(U).multiplyScalar(1.0), vw * 0.8);
        // legs: trailing upward as they are driven down, knees a little bent
        this.aimBone(B('thigh.' + side), _c1.copy(U).multiplyScalar(0.85 + f * 0.4).addScaledVector(Fw, -0.45).addScaledVector(so, 0.18), vw);
        this.aimBone(B('shin.' + side), _c1.copy(U).multiplyScalar(1.0).addScaledVector(Fw, -0.12 - f * 0.4).addScaledVector(so, 0.1), vw);
      }
      this.aimBone(B('neck'), _c1.copy(Fw).multiplyScalar(-1).addScaledVector(U, 0.25), vw * 0.7); // face tipped up toward the sky / the stomper
      this.aimBone(B('head'), _c1.copy(Fw).multiplyScalar(-1).addScaledVector(U, 0.35), vw * 0.6);
    }
  }
  // Hook for a later Thrug-only body shape (morph targets and/or per-bone scales) from /workspace/gideon/thrug_body/.
  // Leave def.bodyMorph / def.bodyBones / Hero.bodyShapeHooks[key] null until that work is dropped in. No mesh reshape here.
  applyBodyShape() {
    const hook = (Hero.bodyShapeHooks && Hero.bodyShapeHooks[this.key]) || {};
    const morphs = this.def.bodyMorph || hook.morphs;
    const bones = this.def.bodyBones || hook.bones;
    if (morphs && this.rig?.root) {
      this.rig.root.traverse(o => {
        if (!o.morphTargetDictionary || !o.morphTargetInfluences) return;
        for (const [name, w] of Object.entries(morphs)) {
          const i = o.morphTargetDictionary[name];
          if (i != null) o.morphTargetInfluences[i] = w;
        }
      });
    }
    if (bones && this.anim?.B) {
      for (const [name, sc] of Object.entries(bones)) {
        const b = this.anim.B(name); if (!b || sc == null) continue;
        if (typeof sc === 'number') b.scale.setScalar(sc);
        else b.scale.set(sc.x ?? 1, sc.y ?? 1, sc.z ?? 1);
      }
    }
  }
  // Per-character flight pose hook (Villain C): if a dedicated clip (flyClip / fly_flyPose / fly_flyPose_hover|fast)
  // was dropped onto the mixer, use it in place of Villain A's fly_hover / fly_fast. Otherwise leave A's clips.
  remapFlyClips(tgt, has) {
    const tag = this.def.flyPose, prefix = this.def.flyClip;
    if (!tag && !prefix) return;
    const hover = (prefix && has(prefix + '_hover') && (prefix + '_hover'))
      || (prefix && has(prefix) && (this.def.flyClipCruiseOnly ? 'fly_hover' : prefix)) // cruise-only clip: hover stays fly_hover
      || (tag && has('fly_' + tag + '_hover') && ('fly_' + tag + '_hover'))
      || (tag && has('fly_' + tag) && ('fly_' + tag));
    if (!hover) return;
    const fast = (prefix && has(prefix + '_fast') && (prefix + '_fast'))
      || (tag && has('fly_' + tag + '_fast') && ('fly_' + tag + '_fast'))
      || (this.def.flyClipCruiseOnly && prefix && has(prefix) && prefix)
      || hover;
    const h = tgt.fly_hover || 0, f = tgt.fly_fast || 0, b = tgt.fly_boost || 0;
    tgt.fly_hover = 0; tgt.fly_fast = 0;
    tgt[hover] = (tgt[hover] || 0) + h + (fast === hover ? f : 0);
    if (fast !== hover) tgt[fast] = (tgt[fast] || 0) + f;
    const boost = prefix && has(prefix + '_boost') ? prefix + '_boost' : (tag && has('fly_' + tag + '_boost') ? 'fly_' + tag + '_boost' : null);
    if (b && boost) { tgt.fly_boost = 0; tgt[boost] = (tgt[boost] || 0) + b; }
  }
  // Optional per-bone rotation offsets (def.flyBones or Hero.flyPoseHooks[key]) applied after the clip + hands.
  // Leave flyBones null until the authored pose is dropped in; missing bones are ignored.
  applyFlyPoseHook() {
    const bones = this.def.flyBones || Hero.flyPoseHooks?.[this.key];
    if (!bones || !this.anim?.B) return;
    for (const [name, rot] of Object.entries(bones)) {
      const b = this.anim.B(name); if (!b || !rot) continue;
      if (rot.x) b.rotation.x += rot.x;
      if (rot.y) b.rotation.y += rot.y;
      if (rot.z) b.rotation.z += rot.z;
    }
  }
  // Remove this instance from the scene and dispose unique materials / textures / effects.
  // Shared geometry and textures (the Villain A source C still uses) must be listed in keepGeometry / keepTextures.
  disposeInstance({ keepGeometry = new Set(), keepTextures = new Set(), keepMaterials = new Set() } = {}) {
    if (this.lightning) { this.lightning.dispose(); this.lightning = null; }
    this.silence?.(); this.setVisible(false); this.parked = true; this.disposed = true;
    this.action = null; this.anim?.mixer?.stopAllAction?.();
    const root = this.rig?.root;
    if (root?.parent) root.parent.remove(root);
    const seenT = new Set(), seenG = new Set(), seenM = new Set();
    const TEX = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap', 'lightMap'];
    root?.traverse(o => {
      if (o.isSkinnedMesh && o.skeleton) o.skeleton.dispose(); // per-instance bone texture (the only GPU data a clone owns)
      const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      for (const m of mats) {
        if (!m || seenM.has(m)) continue; seenM.add(m);
        for (const k of TEX) {
          const t = m[k]; if (!t || seenT.has(t)) continue; seenT.add(t);
          if (!keepTextures.has(t)) t.dispose();
        }
        if (!keepMaterials.has(m)) m.dispose?.(); // shared materials stay alive (and keep their compiled program) for the other instances
      }
      if (o.geometry && !seenG.has(o.geometry)) {
        seenG.add(o.geometry);
        if (!keepGeometry.has(o.geometry)) o.geometry.dispose();
      }
    });
    if (this.jets) for (const j of [...this.jets, ...this.jetCores]) { this.scene.remove(j); j.geometry = j.geometry; }
    if (this.jetGroup) this.scene.remove(this.jetGroup);
  }
  setQuality(preset) { this.qualityName = preset?.name || 'High'; this.applyLodLevels(); }
  applyLodLevels() {
    if (!this.useGLB || this.useSkin || !this.rig.lod) return;
    const lod = this.rig.lod, objs = this.rig.lodObjects;
    for (const l of lod.levels.slice()) { lod.remove(l.object); }
    lod.levels.length = 0;
    const low = this.qualityName === 'Low';
    if (low) {
      lod.addLevel(objs[1] || objs[0], 0);
      if (objs[2]) lod.addLevel(objs[2], 16);
    } else {
      lod.addLevel(objs[0], 0);
      if (objs[1]) lod.addLevel(objs[1], 12);
      if (objs[2]) lod.addLevel(objs[2], 28);
    }
  }
  get speed() { return this.vel.length(); }
  get modeLabel() { return { ground: 'On foot', air: 'Airborne', fly: this.def.style === 'fire' ? 'Fire flight' : 'Flying' }[this.state] + (this.superSpeed ? ' – SUPER SPEED' : '') + (this.charge > 0 ? ' – charging leap' : ''); }

  update(dt, inp, cam, city) {
    if (!this._prevPos) this._prevPos = this.pos.clone();
    else this._prevPos.copy(this.pos);
    const d = this.mv, fire = d.style === 'fire', bf = !!d.noFly; this.t += dt;
    if (bf && this.state === 'fly') { this.state = 'air'; this.fromJump = false; } // Black Feud: anything that would put him in flight (counter, recover, respawn) just leaves him airborne
    const steerInp = this.knockT > 0 ? NO_INP : inp;
    const stun = this.knockT > 0; if (stun) { this.knockT -= dt; inp = NO_INP; }
    else if ((this.grabbing && !this.action?.ram) || this.action?.type === 'counter') inp = NO_INP; // counter: scripted; choke hold / drive: the stick and B pick grab options instead (combat.chokeStep). Tackle steering reverted (Ben 28 Dec): the drive out of the hold no longer takes the stick
    else if (this.isPlayer && this.grabbing && this.action?.ram) inp = { ...inp, moveX: 0, moveY: 0, boost: 0, descend: 0, jump: false, jumpPressed: false }; // Tackle steering reverted (Ben 28 Dec): ram carry ignores the stick (B still lets go)
    const fwd = cam.flatForward, right = cam.right;
    const wish = V().addScaledVector(fwd, inp.moveY).addScaledVector(right, inp.moveX);
    const prevYaw = this.yaw;

    if (this.landT > 0 && this.state !== 'ground') this.landT = 0; // took off again (forced flight, knockback): recovery over
    if (this.wallRun && (stun || this.ragdoll || this.grabbedBy || this.legGrabbedBy || this.slammedBy || this.ko || this.action || !this.superSprint)) this.endWallRun(false);
    if (this.wallRun) { // Black Feud running straight up a building face
      const w = this.wallRun, into = -(wish.x * w.nx + wish.z * w.nz);
      if (inp.jumpPressed || (into < -0.5 && wish.lengthSq() > 0.25)) this.endWallRun(true); // A / pull away: kick off the wall
      else {
        w.t += dt; w.speed += (d.run * this.sprintMult() - w.speed) * Math.min(1, dt * SPRINT.accel);
        this.vel.set(-w.nx * WALLRUN.stick, Math.max(WALLRUN.minSpeed, w.speed), -w.nz * WALLRUN.stick);
        this.state = 'air'; this.fromJump = false; this.charge = 0;
        this.yaw = Math.atan2(-w.nx, -w.nz); w.climbed = this.pos.y - w.y0;
      }
    } else if (this.state === 'ground' && this.landT > 0) { // boom landing: planted, no steps or slide until the recovery ends
      this.landT -= dt; this.vel.set(0, 0, 0); this.charge = 0;
    } else if (this.state === 'ground') {
      if (this.superSprint) { // stops on releasing the stick, jumping or attacking
        if (wish.lengthSq() < 0.04) this.sprintIdle += dt; else this.sprintIdle = 0;
        if (this.sprintIdle > SPRINT.stopT || this.action || inp.jumpPressed || this.charge > 0) this.endSprint();
      }
      const tgt = wish.clone().multiplyScalar(this.superSprint ? d.run * this.sprintMult() : inp.boost > 0.3 ? d.sprint : d.run);
      if (this.charge > 0) tgt.multiplyScalar(0.15);
      const k = Math.min(1, dt * (this.superSprint ? SPRINT.accel : 10));
      this.vel.x += (tgt.x - this.vel.x) * k; this.vel.z += (tgt.z - this.vel.z) * k;
      this.vel.y = 0;
      if (this.superSprint) this.sprintTrail(dt, Math.hypot(this.vel.x, this.vel.z));
      if (fire) { // Temper Tiger: hold to charge a huge leap, release to launch
        if (inp.jump) this.charge = Math.min(1, this.charge + dt / 1.1);
        if (inp.jumpReleased && this.charge > 0) this.leap();
      } else if (inp.jumpPressed) { // Centurion: jump; keep holding to take off with force
        this.vel.y = 13; this.state = 'air'; this.heldJump = 0; this.fromJump = true;
      }
    } else {
      if (this.state === 'air') {
        const fallSpd = Math.max(0, -this.vel.y);
        const gEff = fallSpd > FALL_PHYSICS.boostStart
          ? GRAV + (FALL_PHYSICS.gravMax - GRAV) * THREE.MathUtils.clamp((fallSpd - FALL_PHYSICS.boostStart) / 40, 0, 1)
          : GRAV;
        this.vel.y -= gEff * dt;
        if (this.vel.y < -FALL_PHYSICS.maxSpeed) this.vel.y = -FALL_PHYSICS.maxSpeed;
        this.vel.x += wish.x * dt * 12; this.vel.z += wish.z * dt * 12; // slight air control
        if (inp.jump && this.fromJump) this.heldJump += dt; else this.fromJump = false;
        if (bf) { /* no flight: jump is just a jump */ }
        else if (!fire && this.fromJump && this.heldJump > 0.18) this.takeOff();
        else if (inp.jumpPressed || (fire && inp.jump && !this.fromJump && this.vel.y < 5)) this.startFly();
      } else if (stun) this.vel.multiplyScalar(Math.exp(-dt * 1.2));
      else this.flyUpdate(dt, inp, cam);
      if (inp.cancelPressed && this.state === 'fly') this.state = 'air';
    }
    if (inp.superPressed && !stun) {
      if (this.superSpeed) this.endSuper(); else if (this.state === 'fly') this.sonicBoom(cam);
      else if (this.state === 'ground' && !(this.landT > 0)) {
        if (this.superSprint && d.doubleSprint && !this.doubleSprint) this.startDoubleSprint(); // Black Feud: sprint -> double sprint -> stop
        else if (this.superSprint) this.endSprint(); else if (!this.action) this.startSprint();
      }
    }
    if (this.superSprint && this.state !== 'ground' && !bf) this.endSprint(); // (Black Feud keeps his sprint up a wall / over a vault; a hard landing ends it)
    if (this.superSpeed) {
      this.superT += dt;
      if (this.state !== 'fly' || this.grabbedBy || (this.superT > 0.8 && this.vel.length() < d.flyBoost * 0.5)) this.endSuper();
    }

    // combat movement overrides: tackle dash / carrying a grabbed enemy, punch lunge
    const act = this.action;
    const holding = act && act.type === 'tackle' && act.mode && act.mode !== 'drive';
    if (holding && !stun && (bf || this.groundOnly)) { // Black Feud: the hold is on his feet (no hover)
      const k = Math.exp(-dt * 7); this.vel.x *= k; this.vel.z *= k;
    } else if (holding && !stun) { // choke hold: hover in place (a little lift so the victim dangles clear of the ground)
      if (this.state !== 'fly') this.state = 'fly';
      this.vel.multiplyScalar(Math.exp(-dt * 7));
      const fl = city.heightAt(this.pos.x, this.pos.z, 0.5); if (this.pos.y < fl + 1.0) this.vel.y = Math.max(this.vel.y, (fl + 1.0 - this.pos.y) * 4);
    } else if (this.isPlayer && this.grabbing && act && act.type === 'tackle' && act.mode === 'drive' && !bf && !this.groundOnly && (act.ram ? this.state === 'fly' : !stun)) {
      // Ben t392u: freely steer a flying carry, always at full super-flight speed.
      this.state = 'fly';
      const dir = act.carryDir || (act.carryDir = (act.ramDir0 || this.aim).clone());
      let yaw = Math.atan2(dir.x, dir.z), pitch = Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1));
      const wrap = v => Math.atan2(Math.sin(v), Math.cos(v));
      let camYaw = null, camPitch = 0;
      if (cam.forward && cam.forward.lengthSq() > 1e-8) {
        camYaw = Math.atan2(cam.forward.x, cam.forward.z);
        camPitch = Math.asin(THREE.MathUtils.clamp(cam.forward.y, -1, 1));
        if (!act.steerCam) act.steerCam = { yaw: act.steerStartYaw ?? camYaw, pitch: act.steerStartPitch ?? camPitch };
        yaw += wrap(camYaw - act.steerCam.yaw);
        pitch += camPitch - act.steerCam.pitch;
        act.steerCam.yaw = camYaw; act.steerCam.pitch = camPitch;
      }
      const mx = THREE.MathUtils.clamp(steerInp.moveX || 0, -1, 1);
      yaw -= mx * 2.4 * dt; // +moveX turns toward screen right
      if ((steerInp.moveY || 0) > 0.2 && camYaw !== null && Math.abs(mx) < 0.2) {
        const k = 1 - Math.exp(-dt * 2.0 * Math.min(1, steerInp.moveY));
        yaw += wrap(camYaw - yaw) * k;
        pitch += camPitch * k - pitch * k;
      }
      pitch += ((steerInp.jump ? 1 : 0) - THREE.MathUtils.clamp(steerInp.descend || 0, 0, 1)) * 1.8 * dt;
      pitch = THREE.MathUtils.clamp(pitch, -1.25, 1.25);
      dir.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).normalize();
      this.aim.copy(dir);
      const top = this.topTackleSpeed();
      act.carrySpeed = top;
      if (act.ram) act.ramSpeed = top;
      this.ramHome = null;
      this.vel.copy(dir).multiplyScalar(top);
    } else if (this.isPlayer && this.key === 'blackFeud' && this.grabbing && act && act.type === 'tackle' && act.mode === 'drive' && !act.ram && !stun) {
      // Ben t409u: steer Black Feud's neck-carry run like the flying carry, always at his full double-sprint speed.
      const dir = act.carryDir || (act.carryDir = V(Math.sin(this.yaw), 0, Math.cos(this.yaw)));
      let yaw = Math.hypot(dir.x, dir.z) > 1e-6 ? Math.atan2(dir.x, dir.z) : this.yaw;
      const wrap = v => Math.atan2(Math.sin(v), Math.cos(v));
      let camYaw = null;
      const cf = cam.flatForward && cam.flatForward.lengthSq() > 1e-8 ? cam.flatForward : cam.forward;
      if (cf && Math.hypot(cf.x, cf.z) > 1e-8) {
        camYaw = Math.atan2(cf.x, cf.z);
        if (!act.steerCam) act.steerCam = { yaw: act.steerStartYaw ?? camYaw, pitch: 0 };
        yaw += wrap(camYaw - act.steerCam.yaw);
        act.steerCam.yaw = camYaw;
      }
      const mx = THREE.MathUtils.clamp((steerInp.moveX || 0) + (steerInp.arrowX || 0), -1, 1);
      const my = THREE.MathUtils.clamp((steerInp.moveY || 0) + (steerInp.arrowY || 0), -1, 1);
      yaw -= mx * 2.4 * dt; // +moveX turns toward screen right
      if (my > 0.2 && camYaw !== null && Math.abs(mx) < 0.2) {
        const k = 1 - Math.exp(-dt * 2.0 * Math.min(1, my));
        yaw += wrap(camYaw - yaw) * k;
      }
      dir.set(Math.sin(yaw), 0, Math.cos(yaw));
      this.aim.copy(dir);
      const top = this.topGrabRunSpeed();
      act.carrySpeed = top; act.bfSpd = top;
      this.vel.x = dir.x * top; this.vel.z = dir.z * top;
      this.yaw = Math.atan2(dir.x, dir.z);
    } else if ((bf || this.groundOnly) && act && act.type === 'tackle' && !act.ram && !act.pending && !(act.telegraph > 0) && !stun) {
      // Black Feud: the grab lunge and the neck-carry drive are runs along the ground (no flight)
      const pg = this.isPlayer === true && !this.grabbing, spd = this.grabbing ? act.carrySpeed : d.tackleSpeed * (pg ? PLAYER_GRAB.speed : 1);
      const src = this.grabbing ? act.carryDir : this.aim; _v.set(src.x, 0, src.z); if (_v.lengthSq() < 1e-6) _v.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); _v.normalize().multiplyScalar(spd);
      const k = Math.min(1, dt * (this.grabbing ? 12 : pg ? PLAYER_GRAB.accel : 9));
      if (act.bfSpd === undefined) act.bfSpd = Math.hypot(this.vel.x, this.vel.z);
      act.bfSpd += (spd - act.bfSpd) * k; _v.setLength(act.bfSpd); this.vel.x = _v.x; this.vel.z = _v.z; // (overrides the stick run so he really reaches dash / carry speed)
      if (this.grabbing) this.yaw = Math.atan2(_v.x, _v.z);
    } else if (act && act.type === 'tackle' && !act.ram && !act.pending && !(act.telegraph > 0) && !stun) { // (a flying ram: you keep flying it yourself) // (wind-up: hold still)
      if (this.state !== 'fly') { this.state = 'fly'; if (this.vel.y < 4) this.vel.y = 4; }
      const pg = this.isPlayer === true && !this.grabbing, spd = this.grabbing ? act.carrySpeed : d.tackleSpeed * (pg ? PLAYER_GRAB.speed : 1);
      const dir = this.grabbing ? act.carryDir : this.aim;
      this.vel.lerp(_v.copy(dir).multiplyScalar(spd), Math.min(1, dt * (this.grabbing ? 12 : pg ? PLAYER_GRAB.accel : act.homing ? 15 : 9))); // homing tackles follow the re-aimed direction tightly
    }
    // punch dash: drive straight at the target at dash speed (combat.dashStep re-aims and ends it)
    if (act && act.type === 'punch' && act.dash && !stun) {
      if (this.state === 'ground' && this.aim.y > 0.3) { this.state = 'air'; this.fromJump = false; this.pos.y += 0.05; }
      act.dash.used = Math.min(act.dash.speed, act.dash.cap); this.vel.copy(this.aim).multiplyScalar(act.dash.used);
      if (this.state === 'ground') this.vel.y = 0;
    }
    // lock-on dodge (combat.startDodge / dodgeStep): a flat, very fast sidestep around the target, on the ground or in the air
    if (this.dodge && this.dodge.v) { this.vel.copy(this.dodge.v); this.vel.y = 0; }
    // integrate with substeps for robust collisions
    const steps = Math.max(1, Math.ceil(this.vel.length() * dt / 0.8));
    let floor = 0;
    for (let i = 0; i < steps; i++) {
      this.pos.addScaledVector(this.vel, dt / steps);
      const px = this.pos.x, pz = this.pos.z, pvx = this.vel.x, pvz = this.vel.z;
      floor = city.collide(this.pos, this.vel, 0.35 * (fire ? 1.53 : 1));
      const cdx = this.pos.x - px, cdz = this.pos.z - pz, cd = Math.hypot(cdx, cdz);
      if (cd > 1e-4) { // slammed into a building face at speed: dust plume, debris, crater
        const nx = cdx / cd, nz = cdz / cd, into = -(pvx * nx + pvz * nz);
        if (bf && !this._wallHit) this._wallHit = { nx, nz, into, hs: Math.hypot(pvx, pvz) };
        const wallRunHit = bf && (this.wallRun || (d.wallRun && this.superSprint && this.state === 'ground' && into > WALLRUN.minInto)); // a wall-run, not a crash
        if (into > 60 && !wallRunHit && this.t - (this.lastCrashT ?? -9) > 0.35) {
          this.lastCrashT = this.t; const r = 0.35 * (fire ? 1.53 : 1);
          const hp = V(this.pos.x - nx * r, this.pos.y + 1.0, this.pos.z - nz * r), n = V(nx, 0, nz);
          const pw = this.fx.crash(hp, n, momentumSpeed(into, d.mass), 'wall', Hero.crashDustScale?.(this, into) || 1); this.fx.impact(hp, n, Math.min(2, into / 100), false); Hero.onCrash?.(hp, this.fx.crashShake(pw));
        }
      }
      if (this.pos.y <= floor) {
        this.pos.y = floor;
        if (this.vel.y < 0) {
          if (this.state === 'air' || (this.state === 'fly' && (inp.descend > 0.2 || this.vel.y < -8))) this.land(city);
          this.vel.y = 0;
        }
      }
    }
    if (bf) this.wallRunStep(city);
    if (this.state === 'ground' && this.pos.y > floor + 0.4) { this.state = 'air'; this.fromJump = false; }
    if (this.state === 'ground') this.pos.y = floor;

    // facing
    const hs = this.wallRun ? Math.abs(this.vel.y) : Math.hypot(this.vel.x, this.vel.z);
    if (this.wallRun) { /* facing set by the wall-run */ }
    else if (holding && act.mode === 'spin') this.yaw += act.spinRate * dt;
    else if (holding) this.yaw = lerpAng(this.yaw, cam.yawFacing, Math.min(1, dt * 6)); // aim the hold (and the throw / punch) with the camera
    else if (!act && !this.ragdoll && this.hitReact?.active && !this.hitReact.rag && !lockedHitReact(this) && Math.hypot(this.hitReact.dx, this.hitReact.dz) > 0.1)
      this.yaw = lerpAng(this.yaw, Math.atan2(-this.hitReact.dx, -this.hitReact.dz), Math.min(1, dt * 24)); // light hit: keep facing the impact while recoiling backwards
    else if (act && act.type !== 'tackle' && Math.hypot(this.aim.x, this.aim.z) > 0.1) this.yaw = lerpAng(this.yaw, Math.atan2(this.aim.x, this.aim.z), Math.min(1, dt * 18));
    else if (this.state === 'fly') { if (this.vel.length() > 3) this.yaw = lerpAng(this.yaw, Math.atan2(this.vel.x, this.vel.z), Math.min(1, dt * d.turn)); else this.yaw = lerpAng(this.yaw, cam.yawFacing, dt * 3); }
    else if (hs > 1) this.yaw = lerpAng(this.yaw, Math.atan2(this.vel.x, this.vel.z), Math.min(1, dt * 10));
    const yawRate = (((this.yaw - prevYaw + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI) / Math.max(dt, 1e-4);
    // flight banking: roll into turns (left turn = roll left), proportional to the smoothed yaw rate, more at boost speed;
    // none when hovering still, on the ground, or while a move/grab holds the body upright
    this.yawRateF = (this.yawRateF || 0) + (THREE.MathUtils.clamp(yawRate, -6, 6) - (this.yawRateF || 0)) * Math.min(1, dt * 7);
    const bsp = this.vel.length(), bMove = THREE.MathUtils.clamp((bsp - 4) / 16, 0, 1), bFast = THREE.MathUtils.clamp((bsp - d.fly) / (d.flyBoost - d.fly), 0, 1);
    const bMax = BANK.max + BANK.boostExtra * bFast, yr = Math.abs(this.yawRateF) < BANK.dead ? 0 : this.yawRateF - Math.sign(this.yawRateF) * BANK.dead;
    const bankT = this.state === 'fly' && !this.ragdoll ? THREE.MathUtils.clamp(-yr * BANK.gain * (1 + 1.5 * bFast), -bMax, bMax) * bMove : 0;
    this.bank += (bankT - this.bank) * Math.min(1, dt * BANK.rate);
    this.animate(dt, hs);
  }
  // Black Feud wall-run: start on a fast head-on hit with a tall face, vault over the top edge.
  wallRunStep(city) {
    const h = this._wallHit; this._wallHit = null;
    if (!this.wallRun) {
      if (!h || !this.def.wallRun || !this.superSprint || this.state !== 'ground' || this.action || this.ko || h.into < WALLRUN.minInto) return;
      if (this.isPlayer === false && !this.climbOk) return; // the AI only climbs when its target is up there (combat.allyInput sets climbOk)
      const top = city.heightAt(this.pos.x - h.nx * 0.9, this.pos.z - h.nz * 0.9);
      if (top < this.pos.y + WALLRUN.minH) return;
      this.wallRun = { nx: h.nx, nz: h.nz, top, y0: this.pos.y, t: 0, speed: Math.max(WALLRUN.minSpeed, h.hs), climbed: 0 };
      this.wallRuns = (this.wallRuns || 0) + 1; this.state = 'air'; this.fromJump = false; this.landT = 0;
      this.vel.set(-h.nx * WALLRUN.stick, this.wallRun.speed, -h.nz * WALLRUN.stick);
      this.fx.dustBurst(this.pos, 24, 8); this.fx.shockwave(this.pos.clone().setY(this.pos.y + 0.2), 0xff2018, 6);
      return;
    }
    const w = this.wallRun; w.top = city.heightAt(this.pos.x - w.nx * 0.9, this.pos.z - w.nz * 0.9);
    if (w.top <= this.pos.y + 0.25) { // over the top edge: vault onto the roof and keep running
      this.pos.y = Math.max(this.pos.y, w.top + 0.05); this.pos.x -= w.nx * 0.6; this.pos.z -= w.nz * 0.6;
      const s = Math.max(18, w.speed * 0.6); this.vel.set(-w.nx * s, WALLRUN.vault, -w.nz * s);
      this.wallRun = null; this.lastWallRun = { climbed: +(this.pos.y - w.y0).toFixed(1), t: +w.t.toFixed(2), vault: true }; this.wallVaults = (this.wallVaults || 0) + 1;
    }
  }
  endWallRun(kick) {
    const w = this.wallRun; if (!w) return; this.wallRun = null;
    this.lastWallRun = { climbed: +(this.pos.y - w.y0).toFixed(1), t: +w.t.toFixed(2), vault: false, kick };
    if (kick) { this.vel.set(w.nx * WALLRUN.kickOff, WALLRUN.kickUp, w.nz * WALLRUN.kickOff); this.yaw = Math.atan2(w.nx, w.nz); }
    else this.vel.y = Math.min(this.vel.y, 4);
    this.state = 'air';
  }
  leap() {
    const c = this.charge; this.charge = 0;
    const dir = Math.hypot(this.vel.x, this.vel.z) > 0.5 ? V(this.vel.x, 0, this.vel.z).normalize() : V(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.vel.y = 14 + 62 * c; this.vel.x = dir.x * (10 + 70 * c); this.vel.z = dir.z * (10 + 70 * c);
    this.state = 'air'; this.fromJump = true; this.heldJump = 0; this.leapStretch = 1.16 + 0.14 * c;
    if (c > 0.4) { this.fx.shockwave(this.pos, 0xff7020, 10 + 25 * c); this.fireBurst(this.pos, 80 * c, 14); this.fx.dustBurst(this.pos, 40, 20); }
  }
  takeOff() { // Centurion: forceful launch, dust + shockwave on the ground only, then clean flight
    this.state = 'fly'; this.fromJump = false;
    const nearGround = this.pos.y < 20;
    this.vel.y = 70; this.vel.x *= 0.5; this.vel.z *= 0.5;
    if (nearGround) { const g = this.pos.clone(); g.y -= Math.min(this.pos.y, 3); this.fx.shockwave(g, 0xe8e2d0, 30); this.fx.dustBurst(g, 120, 35); }
  }
  startFly() { this.freeFallT = 0; this.state = 'fly'; this.fromJump = false; if (this.def.style === 'fire') this.fireBurst(this.pos, 40, 10); }
  land(city = null) { // superhero 'boom' landing: plant on the spot (no slide / run-out steps), impact scaled by momentum
    const impact = Math.max(0, -this.vel.y), hs = Math.hypot(this.vel.x, this.vel.z), wasFly = this.state === 'fly'; this.state = 'ground';
    const preMul = this.momentumMul || 1, preReentry = this.reentry || 0;
    const preFire = !this.disposed && !this.parked && (!!this.momentumFireX3 || (!wasFly && (this.freeFallT || 0) >= 3 - 1e-6));
    this.reentry = 0; this.momentumMul = 1; this.momentumHits = 0; this.momentumFireX3 = false; this.freeFallT = 0; this.fx?.clearReentry?.(this);
    const sp = Math.hypot(impact, hs * 0.5), mom = momentumSpeed(sp, this.def.mass);
    this.landSquash = Math.max(0.72, 1 - Math.min(0.28, impact / 90)); this.leapStretch = 1;
    this.sprintT = 0; this.charge = 0;
    const boom = wasFly || impact > LANDING.softMax; // from flight or a real fall: boom landing. A hop / stepping off a ledge: soft landing, keep walking
    if (boom) {
      this.vel.set(0, 0, 0); this.endSprint();
      const f = THREE.MathUtils.clamp(sp / LANDING.full, 0, 1);
      this.landDur = this.landT = LANDING.min + (LANDING.max - LANDING.min) * f;
    } else { this.vel.y = 0; const c = Math.min(1, (this.superSprint ? this.mv.run * this.sprintMult() : this.mv.sprint) / Math.max(hs, 1e-3)); this.vel.x *= c; this.vel.z *= c; }
    this.lastLanding = { impact, hs, mom, boom, dur: boom ? this.landDur : 0, t: this.t };
    const g = this.pos.clone();
    const surfaceN = surfaceNormalAt(city && typeof city.heightAt === 'function' ? city : null, g);
    const fallDustScale = !wasFly && impact > 100 ? (Hero.crashDustScale?.(this, 0, true, preReentry, impact) || 1) : 1;
    if (mom > 14) this.fx.shockwaveSurface(g, surfaceN, fallDustScale > 1 ? 0xe8e2d0 : this.def.style === 'fire' ? 0xff7020 : 0xe8e2d0, fallDustScale * Math.min(46, 4 + mom * 0.32)); // impact ring
    const pw = this.fx.crash(g, surfaceN.clone(), mom, 'ground', fallDustScale); // dust + debris + crater, all scaled continuously
    if (pw) Hero.onCrash?.(g, this.fx.crashShake(pw));
    if (!wasFly && impact > 100) Hero.onHardFall?.(this, impact, preMul, preReentry, preFire);
    else if (preFire && impact > 0) Hero.onLandingFire?.(this, impact);
  }
  fireBurst(p, n, s) {
    const v = V(), c0 = new THREE.Color(5, 3, 0.9), c1 = new THREE.Color(3, 0.35, 0.04);
    for (let i = 0; i < n; i++) { v.set((Math.random() - 0.5) * s * 2, Math.random() * s * 0.5, (Math.random() - 0.5) * s * 2); this.fx.fire.emit(p, v, 0.4 + Math.random() * 0.5, c0, c1); }
  }
  topTackleSpeed() { return this.mv.flyBoost * SUPER_MULT; }
  topGrabRunSpeed() { return this.mv.run * SPRINT.mult * (this.def.doubleSprint || 1); }
  flyUpdate(dt, inp, cam) {
    const d = this.mv;
    const dir = V().addScaledVector(cam.forward, inp.moveY).addScaledVector(cam.right, inp.moveX);
    dir.y += (inp.jump ? 1 : 0) - inp.descend;
    const len = Math.min(1, dir.length()); if (len > 0) dir.normalize();
    // lock-on ram home (combat.planRamHome): pull the wish direction toward the locked target while approaching
    if (this.isPlayer && Hero.ramPlanner) Hero.ramPlanner(this);
    if (this.ramHome && len > 0 && this.ramHome.lengthSq() > 1e-6) {
      dir.lerp(this.ramHome, 1 - Math.exp(-dt * (this.ramHomeTurn || 18)));
      if (dir.lengthSq() > 1e-8) dir.normalize();
    }
    if (this.superSpeed) { if (len < 0.2) { if ((this.superIdle += dt) > 0.35) this.endSuper(); } else this.superIdle = 0; }
    if (this.def.villain) { // boost kicked in (rising edge, moving, cooldown): sonic boom
      this.boomCd = Math.max(0, (this.boomCd || 0) - dt);
      if (inp.boost > 0.5 && !(this.prevBoost > 0.5) && len > 0.2 && this.boomCd <= 0 && this.visibleFlag !== false) { this.villainBoom(); this.boomCd = VBOOM.cd; }
      this.prevBoost = inp.boost;
    }
    const top = this.superSpeed ? d.flyBoost * SUPER_MULT : d.fly + (d.flyBoost - d.fly) * inp.boost;
    const spd = top * len;
    const tgt = dir.multiplyScalar(spd);
    const a = Math.min(1, dt * d.flyAccel * (len > 0 ? (this.superSpeed ? 0.8 : 1) : 0.8));
    this.vel.lerp(tgt, a);
    // flyAccel alone cannot turn at top / super speed in time; close the remaining heading error while ram-homing
    if (this.ramHome && len > 0) this.vel.lerp(tgt, 1 - Math.exp(-dt * (this.ramHomeTurn || 18)));
    if (d.style === 'fire' && len === 0) this.vel.y -= 2 * dt;
  }
  animate(dt, hs) {
    if (this.hitRecovery && !this.ragdoll) {
      const f = this.hitRecovery;
      f.t += dt;
      const u = Math.min(1, f.t / 0.12);
      if (u >= 1 - 1e-6) this.finishHitRecovery();
      else {
        const k = 1 - u * u * (3 - 2 * u);
        if (this.hitReact) this.hitReact.w = f.hitW * k;
        if (this.anim?.rag) this.anim.rag.w = f.ragW * k;
        this.tackledW = f.tackledW * k;
      }
    }
    const r = this.rig, fly = this.state === 'fly', fire = this.def.style === 'fire', sp = this.vel.length();
    this.flyBlend += ((fly ? Math.min(1, sp / 25) : 0) - this.flyBlend) * Math.min(1, dt * 4);
    const fb = this.flyBlend;
    if (fire) { // 0 = cruising ... 1 = full burn (boost speed and above, or the sonic boom); drives the fly_boost clip + body pitch
      const bt = fly ? (this.superSpeed ? 1 : THREE.MathUtils.clamp((sp - 120) / (this.def.flyBoost - 160), 0, 1)) : 0;
      this.boostBlend += (bt - this.boostBlend) * Math.min(1, dt * 3);
    }
    this.jetKick = Math.max(0, (this.jetKick || 0) - dt * 1.1); // sonic-boom afterburner spike (boomKick is consumed by the camera)
    const climb = fly && sp > 1 ? Math.asin(THREE.MathUtils.clamp(this.vel.y / sp, -1, 1)) : 0;
    this.landSquash += (1 - this.landSquash) * Math.min(1, dt * 8);
    this.leapStretch += (1 - this.leapStretch) * Math.min(1, dt * 5);
    r.root.position.copy(this.pos); r.root.rotation.y = this.yaw;
    if (this.superSpeed && (this.ragdoll || this.state !== 'fly')) this.endSuper();
    if (this.ragdoll && this.useGLB) { this.animateRagdoll(dt); if (this.useSkin) this.animateSkin(dt, 0, 0); return; }

    if (this.useGLB) {
      const run = this.state === 'ground' ? Math.min(1, hs / 8) : 0;
      const breath = this.state === 'ground' && run < 0.15 ? 1 + Math.sin(this.t * 2.4) * 0.015 : 1;
      const crouch = 1 - this.charge * 0.2;
      const sy = Math.max(0.7, this.landSquash * this.leapStretch * crouch * breath);
      const sxz = 1 / Math.sqrt(sy);
      r.squash.scale.set(sxz, sy, sxz);
      const airStretch = this.state === 'air' && this.vel.y > 8 ? THREE.MathUtils.clamp(this.vel.y / 80, 0, 0.12) : 0;
      r.squash.scale.y += airStretch;
      // Flight: Centurion nearly horizontal (80–90°), Tiger a shallower lean (60–70°). Bank with turns.
      const flyPitch = fire ? 0.45 + 0.15 * this.boostBlend : (this.def.flyPitch ?? 1.48); // Tiger: near-upright jet stance (~26 deg lean cruising, ~34 deg at full burn)
      const runLean = this.useSkin ? 0 : run * 0.2; // the run clip already leans into the sprint
      const chargeLean = this.charge * 0.5;
      const act = this.action;
      const hold = act && act.type === 'tackle' && act.mode && act.mode !== 'drive', grabbed = !!this.grabbedBy && this.grabbedBy.action?.mode && (this.grabbedBy.action.mode !== 'drive' || !!this.grabbedBy.def.noFly);
      this.upright += (((act && (act.type !== 'tackle' || hold)) || grabbed || this.flip ? 1 : 0) - this.upright) * Math.min(1, dt * 10);
      const tackleLean = act && act.type === 'tackle' && !hold ? (this.state === 'fly' ? 0.25 : this.def.noFly ? 0.12 : 0.6) : 0;
      r.body.rotation.x = fb * (fire ? Math.max(0.05, flyPitch - climb * 0.35) : flyPitch - climb * 0.7) * (1 - (act && act.type === 'tornado' ? 1.0 : 0.75) * this.upright) + chargeLean + runLean + tackleLean;
      r.body.rotation.z = this.bank * (1 - this.upright);
      if (this.dangleW > 0) r.body.rotation.x = r.body.rotation.x * (1 - this.dangleW) - 0.12 * this.dangleW; // dangling: slight lean back from the throat
      if (this.hitReact?.w > 0 && !this.grabbedBy && !this.slammedBy && !this.legGrabbedBy && !this.finishedBy) {
        const hw = this.hitReact.w;
        if (!this.hitReact.rag) {
          const b = Math.min(1, hw * 1.5), q = b * b * (3 - 2 * b);
          r.body.rotation.x += (-0.26 - r.body.rotation.x) * q;
          r.body.rotation.z *= 1 - q;
        } else r.body.rotation.x = r.body.rotation.x * (1 - hw * 0.7) - 0.36 * hw;
      }
      if (this.slammedBy && this.slamPitch) { r.body.rotation.x = this.slamPitch; r.body.rotation.z = 0; } // swung over Tiger's head by the wrists (combat.slamCarry)
      if (this.legGrabbedBy && this.legAlpha !== undefined) { r.body.rotation.x = this.legAlpha; r.body.rotation.z = 0; } // held by the ankle: laid out along the giant swing (combat.legSwingStep)
      if (this.faceSlamPitch !== undefined && this.grabbedBy) { r.body.rotation.x = this.faceSlamPitch; r.body.rotation.z = 0; } // face slam = stomp: laid out on their back, horizontal under the stomping foot
      if (this.slamLean) r.body.rotation.x += this.slamLean; // ...by the attacker coming down onto them
      r.body.rotation.y = 0;
      // Superman punch lunge: stretch out along the dash (pitch the body toward the aim), eased in/out
      this.supermanPunchStep(dt);
      const lng = act && act.type === 'punch' && act.lunge && !act.done && !act.pending && !(act.telegraph > 0) ? 1 : 0;
      this.lungeW = (this.lungeW || 0) + (lng - (this.lungeW || 0)) * Math.min(1, dt * (lng ? 14 : 7));
      const sm = this.smPunchW || 0;
      if (sm > 0.001) { // ~50 deg heroic flight-lunge, not a flat plank
        const lp = 0.90 + 0.08 * (this.smStrike || 0);
        r.body.rotation.x += (lp - r.body.rotation.x) * sm; r.body.rotation.z *= 1 - sm;
      } else if (this.lungeW > 0.001 && (this.def.noFly || this.def.swat)) {
        const lp = THREE.MathUtils.clamp(Math.acos(THREE.MathUtils.clamp(this.aim.y, -1, 1)), 0.3, this.state === 'ground' ? 1.2 : 1.5);
        r.body.rotation.x += (lp - r.body.rotation.x) * this.lungeW; r.body.rotation.z *= 1 - this.lungeW;
      }
      if (this.def.wallRun) { // Black Feud wall-run: body laid back 90 deg so his feet are on the wall and his head points up it
        this.wallW = (this.wallW || 0) + ((this.wallRun ? 1 : 0) - (this.wallW || 0)) * Math.min(1, dt * WALLRUN.blend); if (this.wallW < 1e-3) this.wallW = 0;
        if (this.wallW > 0) { r.body.rotation.x = r.body.rotation.x * (1 - this.wallW) - Math.PI / 2 * this.wallW; r.body.rotation.z *= 1 - this.wallW; }
      }
      const bz = r.body.rotation.z, bx = r.body.rotation.x; // bank: roll about the travel axis AFTER the pitch (Rz * Rx), so a near-horizontal Centurion rolls instead of swivelling
      if (Math.abs(bz) > 1e-4 && !this.flip) r.body.quaternion.setFromAxisAngle(_ax.set(0, 0, 1), bz).multiply(_q2.setFromAxisAngle(_ax.set(1, 0, 0), bx));
      r.body.position.y = this.hipH;
      if (this.wallW > 0 || r.body.position.z) { r.body.position.z = (0.35 - this.hipH) * (this.wallW || 0); r.body.position.y = this.hipH + (0.6 - this.hipH) * (this.wallW || 0); }
      if (this.flip) { // recovery backflip: unwind the tumble, full backwards rotation, end upright
        const f = this.flip; f.t += dt; const u = Math.min(1, f.t / f.dur), e = u * u * (3 - 2 * u);
        _q1.copy(f.q0).slerp(_qI, Math.min(1, f.t / 0.16));
        r.body.quaternion.copy(_q1).multiply(_q2.setFromAxisAngle(_ax.set(1, 0, 0), -Math.PI * 2 * e));
        if (u >= 1) {
          this.flip = null; r.body.rotation.set(0, 0, 0);
          if (this.hitRecovery) this.finishHitRecovery();
        }
      }
      if (this.ragBlend) { // grabbed out of a ragdoll tumble (combat.grab): ease from the tumble pose into the held pose
        const b = this.ragBlend; b.t += dt; const u = Math.min(1, b.t / b.dur), e = u * u * (3 - 2 * u);
        r.body.quaternion.copy(_q1.copy(b.q).slerp(r.body.quaternion, e)); r.body.position.y = b.y + (this.hipH - b.y) * e;
        if (u >= 1 || this.ragdoll) this.ragBlend = null;
      }
      if (this.useSkin) this.animateSkin(dt, hs, fb); else this.animateArms(dt, run, fb, r.body.rotation.x);
      if (this.def.noFly) this.lightningFx(dt);
      if (fire) this.fireFx(dt, fly); else this.windAudio(fly);
      this.animateMohawk();
      return;
    }

    r.body.rotation.x = fb * (Math.PI / 2 - climb) + (this.charge * 0.5);
    r.body.rotation.z = this.bank;
    r.body.position.y = 0.95 - this.charge * 0.25;
    // limb animation (primitive fallback only)
    this.phase += dt * (hs * 0.9 + 1);
    const run = this.state === 'ground' ? Math.min(1, hs / 8) : 0, sw = Math.sin(this.phase) * run;
    const airPose = this.state === 'air' ? 1 : 0;
    let aL, aR, lL, lR, aZ = 0;
    if (fire) { // tiger flight: arms swept back, palms jetting fire; legs straight jetting
      aL = sw * 1.1 - airPose * 0.6 + fb * 0.35; aR = -sw * 1.1 - airPose * 0.6 + fb * 0.35; aZ = fb * 0.35 + airPose * 0.5;
    } else { // centurion: Man-of-Steel pose – right fist forward, left arm along body
      aL = sw * 0.9 - airPose * 0.3 + fb * 0.1; aR = -sw * 0.9 - airPose * 0.3 - fb * (Math.PI - 0.15); aZ = airPose * 0.2;
    }
    lL = -sw * 1.0 + airPose * 0.5 - this.charge * 0.9; lR = sw * 1.0 - airPose * 0.3 - this.charge * 0.9;
    const L = (o, v) => o.rotation.x += (v - o.rotation.x) * Math.min(1, dt * 12);
    L(r.arms[0], aL); L(r.arms[1], aR); L(r.legs[0], lL * (1 - fb) + fb * 0.05); L(r.legs[1], lR * (1 - fb) - fb * (fire ? 0.05 : 0.25));
    r.arms[0].rotation.z = -aZ; r.arms[1].rotation.z = fire ? aZ : aZ * (1 - fb);
    // cloth cape: gravity + relative wind in body space, flutter grows with speed
    r.body.updateMatrixWorld(); const sc = r.root.scale.x; r.body.getWorldQuaternion(this._q || (this._q = new THREE.Quaternion())).invert();
    const g = V(0, -9.8 / sc, 0).applyQuaternion(this._q);
    const wind = this.vel.clone().multiplyScalar(-1 / sc); const wl = wind.length(); if (wl > 30) wind.multiplyScalar(30 / wl); wind.applyQuaternion(this._q);
    r.cape.update(Math.min(dt, 1 / 30), g, wind, Math.min(60, 4 + sp * 0.5));
    r.head.rotation.x = -fb * 1.1;
    if (fire) this.fireFx(dt, fly); else this.windAudio(fly);
  }

  // ---- Thrug headbutt counter: cock back, snap the upper body forward, recover ----
  headbuttPose(dt = 0, refresh = false) {
    const S = this.headbutt, A = this.anim;
    if (!S || !A?.B) return;
    const r = this.rig;
    if (this.ragdoll || this.ko || this.grabbedBy || this.legGrabbedBy) {
      this.headbutt = null; this.headbuttW = 0;
      return;
    }
    if (this.action === S.act) S.t = S.act.t;
    else {
      if (!refresh) S.t += dt;
      // Interrupted by another move: fade out rather than overriding the new move.
      if (this.action || !S.act.done) {
        if (!refresh) S.fade = Math.max(0, S.fade - dt / .15);
      }
    }
    if (S.t >= HEADBUTT.endAt || S.fade <= 0) {
      if (refresh && S.saved && S.saved.anim === A) this.restoreHeadbuttBase();
      this.headbutt = null; this.headbuttW = 0;
      return;
    }
    const B = A.B;
    const names = ['spine', 'chest', 'upper_chest', 'neck', 'head',
      'upper_arm.L', 'forearm.L', 'hand.L', 'upper_arm.R', 'forearm.R', 'hand.R'];
    if (refresh && S.saved && S.saved.anim === A) this.restoreHeadbuttBase();
    else {
      S.saved = { anim: A, bodyQ: r.body.quaternion.clone(), bodyPos: r.body.position.clone(),
        bones: names.map(n => B(n)).filter(Boolean).map(b => ({ b, q: b.quaternion.clone() })) };
    }
    const t = this.action === S.act && S.act.done && S.t < HEADBUTT.hitAt ? HEADBUTT.hitAt : S.t;
    const ph = headbuttPhase(t), back = ph.back * S.fade, strike = ph.strike * S.fade;
    const envelope = t < HEADBUTT.windAt ? hbSmooth(t / HEADBUTT.windAt) :
      t <= HEADBUTT.recoverAt ? 1 : 1 - hbSmooth((t - HEADBUTT.recoverAt) / (HEADBUTT.endAt - HEADBUTT.recoverAt));
    const w = envelope * S.fade;
    this.headbuttW = w;
    if (w <= 0) return;

    r.root.updateMatrixWorld(true);
    const Rt = new THREE.Vector3(-Math.cos(this.yaw), 0, Math.sin(this.yaw));

    const F = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw)), U = new THREE.Vector3(0, 1, 0);

    // Keep the legs braced: most of the drive comes from the spine, chest and neck.
    const total = back + strike;
    const mixAngle = (b, f) => total > 1e-6 ? (b * back + f * strike) / total : 0;
    const bodyTarget = new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), mixAngle(-.12, .10));
    // Blend toward an upright base, then apply the small body lean.
    const baseBody = r.body.quaternion.clone();
    r.body.quaternion.copy(baseBody).slerp(bodyTarget, w);
    // A short upper-body lunge adds forward drive without moving the feet out of the braced stance.
    r.root.updateMatrixWorld(true);
    const spine = B('spine');
    if (spine && S.saved) {
      S.saved.spine = { b: spine, pos: spine.position.clone(), last: spine.position.clone() };
      const k = this.def.height / 1.83;
      const offset = F.clone().multiplyScalar(.12 * k * strike);
      offset.y = .20 * k * (S.lift || 0) * w;
      spine.position.copy(spine.parent.worldToLocal(spine.getWorldPosition(new THREE.Vector3()).add(offset)));
      S.saved.spine.last = spine.position.clone();
      this.headbuttSpine = S.saved.spine;
    }
    r.root.updateMatrixWorld(true);

    // Pose the upper chain toward consistent world directions so hover/run clips cannot undo the strike.
    const aim = (n, angle, weight = w) => {
      const b = B(n); if (!b) return;
      const dir = new THREE.Vector3().copy(U).multiplyScalar(Math.cos(angle)).addScaledVector(F, Math.sin(angle));
      this.aimBone(b, dir, weight);
    };

    const lift = S.lift || 0;
    aim('spine', mixAngle(-.16, .46 - .18 * lift));
    aim('chest', mixAngle(-.27, .66 - .22 * lift));
    aim('upper_chest', mixAngle(-.36, .80 - .24 * lift));
    aim('neck', mixAngle(-.52, 1.08 - .26 * lift));

    const surface = headbuttSurface(this);
    const head = B('head');
    if (head && surface) {
      const ha = mixAngle(-.62, .30);
      this.setHeadbuttHead(surface, F, ha, w);
    }

    // Both hands reach toward the held target, elbows bent, pulling it in.
    for (const sd of ['L', 'R']) {
      const sign = sd === 'R' ? 1 : -1;
      const upper = new THREE.Vector3().copy(F).multiplyScalar(.78 - .12 * back).addScaledVector(U, -.38 + .12 * strike).addScaledVector(Rt, sign * .30).normalize();
      const fore = new THREE.Vector3().copy(F).multiplyScalar(.82).addScaledVector(U, .40 + .12 * strike).addScaledVector(Rt, -sign * .12).normalize();
      this.aimBone(B('upper_arm.' + sd), upper, w * .85);
      this.aimBone(B('forearm.' + sd), fore, w * .85);
      this.aimBone(B('hand.' + sd), fore, w * .65);
    }
    r.root.updateMatrixWorld(true);
    this.recordHeadbuttBones();
  }
  restoreHeadbuttBase() {
    const S = this.headbutt, A = this.anim;
    if (!S?.saved || S.saved.anim !== A) return;
    this.rig.body.quaternion.copy(S.saved.bodyQ);
    this.rig.body.position.copy(S.saved.bodyPos);
    for (const e of S.saved.bones) e.b.quaternion.copy(e.q);
    if (S.saved.spine) { S.saved.spine.b.position.copy(S.saved.spine.pos); this.headbuttSpine = null; }
    this.rig.root.updateMatrixWorld(true);
    this.recordHeadbuttBones();
  }
  recordHeadbuttBones() {
    if (this.anim?.boneBase) for (const e of this.anim.boneBase) e.last.copy(e.b.quaternion);
  }
  setHeadbuttHead(surface, forward, angle, w) {
    const head = surface.head;
    const f = new THREE.Vector3().copy(forward).multiplyScalar(Math.cos(angle));
    f.y -= Math.sin(angle);
    const u = new THREE.Vector3().copy(forward).multiplyScalar(Math.sin(angle));
    u.y += Math.cos(angle);
    const x = new THREE.Vector3().crossVectors(u, f).normalize();
    const lx = new THREE.Vector3().crossVectors(surface.up, surface.fw).normalize();
    const world = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, u, f));
    const local = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(lx, surface.up, surface.fw));
    const target = world.multiply(local.invert());
    const pq = head.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
    head.quaternion.slerp(pq.multiply(target), w);
    head.updateMatrixWorld(true);
  }
  // Keep the countered target upright and facing Thrug, ready to receive the forehead strike.
  headbuttVictimPose() {
    const attacker = this.slammedBy?.key === 'villainC' ? this.slammedBy :
      (this.ragdoll?.headbuttVisual?.attacker || null);
    if (!attacker) return;
    const S = attacker.headbutt;
    if (!S || S.target !== this) return;
    if (!this.ragdoll?.headbuttVisual && (this.action || this.slammedBy !== attacker)) return;
    const r = this.rig;
    let w = hbSmooth(S.t / .10);
    if (this.ragdoll?.headbuttVisual) w = 1;
    this.yaw = attacker.yaw + Math.PI;
    r.root.rotation.y = this.yaw;
    r.body.quaternion.slerp(new THREE.Quaternion(), w);
    r.body.position.y += (this.hipH - r.body.position.y) * w;
    r.root.updateMatrixWorld(true);
    const F = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw)), U = new THREE.Vector3(0, 1, 0);
    const B = this.anim.B;
    this.aimBone(B('neck'), new THREE.Vector3().copy(U).addScaledVector(F, .04), w);
    const surface = headbuttSurface(this);
    if (surface) this.setHeadbuttHead(surface, F, 0, w);
    r.root.updateMatrixWorld(true);
  }
  headbuttContactPoints(tgt) {
    const a = headbuttSurface(this), b = headbuttSurface(tgt);
    if (!a || !b || !this.useSkin || !tgt.useSkin) return null;
    this.rig.root.position.copy(this.pos);
    tgt.rig.root.position.copy(tgt.pos);
    this.rig.root.updateMatrixWorld(true); tgt.rig.root.updateMatrixWorld(true);
    return { a: a.head.localToWorld(a.forehead.clone()), b: b.head.localToWorld(b.face.clone()) };
  }

  // Black Feud: red lightning off his body while sprinting (more on double sprint, some during the neck carry)
  lightningFx(dt) {
    if (!this.lightning) { this.lightning = new LightningTrail(this.scene); this.lightning.setVisible(this.visibleFlag !== false); }
    if (this.anim && this.lightning.boundTo !== this.anim) { this.lightning.bindBones(this.anim.B); this.lightning.boundTo = this.anim; }
    const sp = this.wallRun ? Math.abs(this.vel.y) : Math.hypot(this.vel.x, this.vel.z), act = this.action;
    let lv = 0;
    if (!this.ragdoll && !this.ko && !this.grabbedBy) {
      if (this.superSprint && sp > 10) lv = this.doubleSprint ? 2 : 1;
      else if (act?.type === 'tackle' && (act.mode === 'drive' || !act.mode) && sp > 30) lv = 1.4;
      else if (act?.type === 'tackle' && act.mode === 'drive' && this.grabbing && sp > 4) lv = 1.4; // Ben t299u: grab sprint (neck carry run) keeps his red lightning even at run pace (the player's steered carry settles near 16 m/s)
    }
    if (Hero.lightningForce !== undefined) lv = Hero.lightningForce;
    this.lightning.update(dt, lv, this, Hero.viewer);
  }
  animateArms(dt, run, fb, bodyPitch) {
    const sh = this.shoulders; if (!sh) return;
    this.phase += dt * (Math.hypot(this.vel.x, this.vel.z) * 0.55 + 1);
    const fire = this.def.style === 'fire', fly = this.state === 'fly', air = this.state === 'air' ? 1 : 0;
    const sw = Math.sin(this.phase) * run * 0.5;
    let rx = sw, lx = -sw, ro = 0.05 + air * 0.35, lo = 0.05 + air * 0.35;
    if (fly) {
      if (fire) { rx = lx = 0.35 * fb; ro = lo = 0.05 + 0.3 * fb; }
      else { rx = -2.95 * fb; ro = 0.02; lx = 0.12 * fb; lo = 0.06; } // Centurion: right fist forward in flight
    }
    if (this.charge > 0) { rx = lx = 0.5 * this.charge; ro = lo = 0.2 * this.charge; }
    const a = this.action;
    if (a) {
      const k = a.t / a.dur, aimPitch = Math.asin(THREE.MathUtils.clamp(this.aim.y, -1, 1));
      const forward = -(Math.PI / 2 + aimPitch + bodyPitch);
      if (a.type === 'blast' && a.beam) { rx = lx = -0.25; ro = 0.2; lo = 0.2; }
      else if (a.type === 'blast') { const up = Math.min(1, a.t / 0.12) * (k > 0.8 ? (1 - k) / 0.2 : 1); rx = rx + (forward - rx) * up; ro = -0.08 * up; lx = 0.25; lo = 0.15; }
      else if (a.type === 'punch') {
        if (a.t < 0.13) { rx = 0.7 * (a.t / 0.13); ro = 0.25; } else { const e = Math.min(1, (a.t - 0.13) / 0.06) * (k > 0.75 ? (1 - k) / 0.25 : 1); rx = 0.7 + (forward - 0.7) * e; ro = -0.12 * e; }
        lx = 0.35; lo = 0.2;
      } else if (a.type === 'tackle') { const up = Math.min(1, a.t / (this.isPlayer === true ? PLAYER_GRAB.armT : 0.15)); rx = lx = -2.85 * up; ro = lo = -0.12 * up; }
    }
    const L = (o, v, s) => o + (v - o) * Math.min(1, dt * s), A = this.arm, sp = a ? 30 : 12;
    A.rx = L(A.rx, rx, sp); A.lx = L(A.lx, lx, sp); A.rz = L(A.rz, ro, sp); A.lz = L(A.lz, lo, sp);
    this.applyArms();
  }
  applyArms() {
    const sh = this.shoulders, A = this.arm; if (!sh) return;
    for (const o of sh.R) { o.rotation.x = A.rx; o.rotation.z = -A.rz; }
    for (const o of sh.L) { o.rotation.x = A.lx; o.rotation.z = A.lz; }
  }
  animateRagdoll(dt) {
    const r = this.rig, rd = this.ragdoll;
    r.squash.scale.set(1, 1, 1);
    r.body.quaternion.copy(rd.q);
    // keep the body resting on the ground when lying down (pivot is at the hips)
    const up = _v.set(0, 1, 0).applyQuaternion(rd.q).y;
    r.body.position.y = this.hipH * (0.32 + 0.68 * Math.max(0, up));
    const fl = Math.min(1, rd.flail);
    const A = this.arm, t = this.t;
    A.rx = Math.sin(t * 13.1) * 1.6 * fl - 1.2 * fl; A.lx = Math.sin(t * 11.3 + 1.7) * 1.6 * fl - 1.0 * fl;
    A.rz = 0.6 + Math.sin(t * 9.7) * 0.8 * fl; A.lz = 0.6 + Math.sin(t * 10.9 + 0.6) * 0.8 * fl;
    if (rd.getUp > 0) { const e = Math.min(1, rd.getUp); A.rx *= 1 - e; A.lx *= 1 - e; A.rz *= 1 - e; A.lz *= 1 - e; }
    if (!this.useSkin) this.applyArms();
    if (this.def.style === 'fire') this.fireFx(dt, false);
    this.animateMohawk();
  }
  animateMohawk() {
    const mh = this.rig.mohawks; if (!mh || !mh.nodes.length) return;
    const t = this.t;
    for (let i = 0; i < mh.nodes.length; i++) {
      const n = mh.nodes[i], b = n.userData.baseScale || n.scale;
      const flicker = 0.08 * Math.sin(t * 17 + i) + 0.05 * Math.sin(t * 29 + i * 1.7);
      const wave = 0.14 * Math.sin(t * 22 + i * 2) + 0.04 * Math.sin(t * 7.5), flare = this.eyeGlow || 0; // roar: mohawk flares up
      n.scale.set(b.x * (1 + flicker) * (1 + 0.25 * flare), b.y * (1 + wave) * (1 + 0.8 * flare), b.z * (1 + flicker * 0.8) * (1 + 0.25 * flare));
      n.rotation.z = Math.sin(t * 11 + i) * 0.06;
      n.rotation.x = Math.sin(t * 8.5 + i * 0.6) * 0.04;
    }
    for (const m of mh.mats) {
      const base = m.userData.baseEmissive || 3;
      m.emissiveIntensity = base * (0.82 + 0.28 * Math.sin(t * 14) + 0.1 * Math.sin(t * 31)) * (1 + 2.2 * (this.eyeGlow || 0));
    }
  }
  fireFx(dt, fly) {
    const r = this.rig, fx = this.fx.fire, w = V(), v = V();
    // primitive fallback: shader-flame mohawk flicker
    if (!this.useGLB && r.flameMat) {
      r.flameMat.uniforms.t.value = this.t; r.flames.forEach((f, i) => { const s = 0.8 + Math.sin(this.t * 20 + i * 2) * 0.3 + Math.random() * 0.2; f.scale.set(1, s, 1); });
    }
    const yel = new THREE.Color(3.2, 1.5, 0.3), red = new THREE.Color(2.0, 0.25, 0.03), wht = new THREE.Color(3.4, 2.8, 1.8);
    if (!this.useGLB && r.head && Math.random() < 0.5) { r.head.localToWorld(w.set(0, 0.2, 0)); fx.emit(w, v.set(0, 3, 0).add(this.vel), 0.25, yel, red); }
    if (this.charge > 0) for (const h of [...r.hands, ...r.feet]) { h.getWorldPosition(w); fx.emit(w, v.set((Math.random() - .5) * 3, 2 + Math.random() * 3, (Math.random() - .5) * 3), 0.35, yel, red); }
    const tigerRunJet = this.key === 'tiger' && this.superSprint && this.state === 'ground' && !this.action; // Ben t307u: hand propulsion flames while super sprinting on the ground
    const jet = !this.ragdoll && (fly || (this.state === 'air' && this.vel.y > 6) || tigerRunJet);
    // jet intensity: rises continuously with speed, peaks hard on the sonic boom / super speed, gentle flicker when hovering
    const sp = this.vel.length(), spN = sp / this.def.flyBoost;
    const want = jet ? 0.22 + 0.78 * Math.min(1, spN) + 0.5 * THREE.MathUtils.clamp(spN - 1, 0, 1.5) + (this.superSpeed ? 0.6 : 0) + 1.2 * (this.jetKick || 0) : 0;
    this.jetI += (want - this.jetI) * Math.min(1, dt * (want > this.jetI ? 10 + 25 * (this.jetKick || 0) : 4)); // the boom slams the jets open instantly
    const I = this.jetI, flick = 1 + (0.1 + 0.12 * Math.max(0, 0.6 - I)) * Math.sin(this.t * 23) + 0.06 * Math.sin(this.t * 41.7) + 0.05 * Math.random();
    if (this.glow) {
      this.glow.intensity += ((jet ? (22 + 55 * I) * flick : this.charge * 30) - this.glow.intensity) * Math.min(1, dt * 8);
      this.glow.distance = 30 + 18 * Math.min(2, I); this.glow.color.setRGB(1, 0.38 + 0.3 * Math.min(1, I / 2), 0.12 + 0.45 * THREE.MathUtils.clamp(I - 1, 0, 1));
    }
    this.jetAudio(I * (jet ? 1 : 0));
    // jet direction: opposite to travel (straight down when hovering), steered by the limb it comes out of
    const back = this.vel.clone(); if (sp > 3) back.multiplyScalar(-1 / sp); else back.set(0, -1, 0);
    const anchors = [...r.hands, ...r.feet], src = this.useSkin && this.jetSrc, dirs = this._jd || (this._jd = [V(), V(), V(), V()]);
    for (let i = 0; i < 4; i++) {
      const d = dirs[i];
      if (src && src[i][1]) {
        src[i][1].getWorldQuaternion(_jq); d.set(0, 1, 0).applyQuaternion(_jq);
        const S = i < 2 && this.anim?.hand?.sides[i ? 'L' : 'R'], o = S ? this.handOpen || 0 : 0;
        if (o > 0.01) { S.hand.getWorldQuaternion(_jq); _jv.copy(S.palmN).applyQuaternion(_jq); d.multiplyScalar(1 - o).addScaledVector(_jv, o); } // open hand: fire out of the palm
        d.addScaledVector(back, 0.3 + 0.9 * Math.min(1, sp / 220)).normalize();
      }
      else d.copy(back);
    }
    // Ben t417u: hovering Temper Tiger's hand propulsion fires straight down to hold him up.
    // Hands only (indices 0, 1); follows the existing hover blend, including its fade into flight or combat.
    const hoverJet = this.key === 'tiger' && this.state === 'fly' && !this.ragdoll && !this.superSpeed ? (this.tigerHoverW || 0) : 0;
    if (hoverJet > 0) {
      for (let i = 0; i < 2; i++) {
        const d = dirs[i];
        if (hoverJet >= 1) d.set(0, -1, 0);
        else {
          d.set(d.x * (1 - hoverJet), d.y * (1 - hoverJet) - hoverJet, d.z * (1 - hoverJet));
          if (d.lengthSq() < 1e-8) d.set(1, 0, 0); else d.normalize(); // guard against exactly opposing directions
        }
      }
    }
    // hand thrusters come out of the palm marker when the hand is open (fist position when clenched), updated every frame
    // after the mixer + procedural layers (fireFx runs after animateSkin)
    if (src && this.anim?.hand) for (const sd of ['R', 'L']) { const S = this.anim.hand.sides[sd]; S.jet.position.lerpVectors(S.fistPos, S.palmPos, Math.min(1, (this.handOpen || 0) * 1.25)); }
    this.tigerPunchFire(dt);
    if (this.jetGroup) { this.jetGroup.position.copy(this.pos); this.jetGroup.visible = this.visibleFlag; this.jetGroup.updateMatrixWorld(true); this.jetPts.update(dt, 3); }
    if (tigerRunJet && I > 0.25 && this.visibleFlag && this.anim?.hand) { // propulsion shockwave rings shed behind the palms (existing oriented-ring FX)
      this.tigerShockT = (this.tigerShockT ?? 0) - dt;
      if (this.tigerShockT <= 0) {
        this.tigerShockT = 0.22;
        for (const sd of ['R', 'L']) { const S = this.anim.hand.sides[sd]; const p = S.jet.getWorldPosition(new THREE.Vector3());
          const d = dirs[sd === 'R' ? 0 : 1];
          this.fx.shockwaveOriented?.(p.clone().addScaledVector(d, 0.9), d, 0xffb070, 3.2, 0.32, 0.55); }
      }
    } else this.tigerShockT = 0;
    if (this.jets) {
      const show = this.visibleFlag && (jet || this.charge > 0.05);
      for (const M of [this.jetMat, this.jetCoreMat]) { M.uniforms.t.value = this.t; M.uniforms.heat.value = jet ? I : 0.1; }
      this.jetLen = 0;
      for (let i = 0; i < this.jets.length; i++) {
        const m = this.jets[i], c = this.jetCores[i], a = src ? src[i][0] : anchors[i];
        if (!show || !a || (tigerRunJet && i >= 2)) { m.visible = c.visible = false; continue; } // ground super sprint: hand jets only, no boot jets
        a.getWorldPosition(m.position); c.position.copy(m.position); m.visible = c.visible = true;
        m.quaternion.setFromUnitVectors(_jup, jet ? dirs[i] : _jup); c.quaternion.copy(m.quaternion);
        const fl = flick * (0.92 + 0.12 * Math.sin(this.t * 31 + i * 1.7) + 0.06 * Math.random()), foot = i < 2 ? 1 : 0.75;
        const len = jet ? (0.7 + 3.4 * I) * foot : 0.35 + this.charge * 0.4, rad = jet ? (0.8 + 0.35 * Math.min(2, I)) * foot : 0.6;
        m.scale.set(rad * fl, len * fl, rad * fl); c.scale.set(rad * 0.42 * fl, len * (0.45 + 0.08 * Math.min(2, I)) * fl, rad * 0.42 * fl);
        this.jetLen = Math.max(this.jetLen, len);
      }
    }
    if (!jet) { this.jetRate = 0; return; }
    // particle jets, pushed out along each thruster + trail; denser, faster and hotter with intensity
    const low = this.qualityName === 'Low' ? 0.5 : 1, rate = Math.min(700, 50 + 250 * I) * low; this.jetRate = rate * 4;
    this._jAcc = (this._jAcc || 0) + rate * dt; const n = Math.floor(this._jAcc); this._jAcc -= n;
    const blu = _jc[3], hotP = THREE.MathUtils.clamp(0.15 + 0.3 * I, 0, 0.8);
    const JD = this.jetDbg; if (JD) JD.n = 0;
    for (let k = 0; k < 4; k++) {
      const h = src ? src[k][0] : anchors[k]; if (!h) continue; h.getWorldPosition(_jp); const d = dirs[k], foot = k < 2 ? 1 : 0.7;
      if (tigerRunJet && k >= 2) continue; // ground super sprint: no boot flames
      if (JD && k < 2 && src) { const S = this.anim?.hand?.sides[k ? 'L' : 'R']; if (S) { S.palm.getWorldPosition(_jv); JD.palm[k] = _jp.distanceTo(_jv); JD.mesh[k] = this.jets[k].visible ? this.jets[k].position.distanceTo(_jv) : -1; } }
      for (let i = 0; i < n * foot; i++) {
        const s = (12 + 24 * I) * (0.7 + 0.6 * Math.random()), sprd = 1.5 + 1.8 * I, r0 = Math.random(), life = (0.12 + Math.random() * 0.22) * (0.8 + 0.25 * Math.min(2, I));
        const c0 = r0 < hotP * 0.35 && I > 1.2 ? blu : r0 < hotP ? _jc[2] : _jc[0];
        v.copy(d).multiplyScalar(s).add(_jv.set((Math.random() - .5) * sprd, (Math.random() - .5) * sprd, (Math.random() - .5) * sprd));
        if (this.jetPts && i % 4 !== 3) { // attached core: spawned exactly at the thruster in the hero frame, no velocity lag
          w.copy(_jp).sub(this.pos); this.jetPts.emit(w, v, life * 0.8, c0, _jc[1]);
          if (JD && k < 2) { JD.spawn[k] = w.add(this.jetGroup.position).distanceTo(_jp); JD.n++; }
        } else fx.emit(w.copy(_jp), v.addScaledVector(this.vel, 1), life * 0.6, c0, _jc[1]); // world trail shed behind, starting at the hand
      }
      // embers: a few long-lived sparks shed from the plume
      if (Math.random() < dt * (3 + 14 * I) * foot) {
        w.copy(_jp).addScaledVector(d, Math.random() * 0.6 * (0.55 + 3.1 * I));
        v.copy(d).multiplyScalar(4 + 6 * Math.random()).add(_jv.set((Math.random() - .5) * 6, 1 + Math.random() * 4, (Math.random() - .5) * 6));
        if (hoverJet > 0 && k < 2) v.lerp(_jv.set(0, -Math.max(4, v.length()), 0), hoverJet);
        v.addScaledVector(this.vel, 0.9);
        this.fx.spark.emit(w, v, 0.5 + Math.random() * 0.6, _jc[4], _jc[5]);
      }
      // heat shimmer: faint dim haze rising off the plume (no smoke)
      if (low > 0.5 && Math.random() < dt * (2 + 10 * I)) {
        w.copy(_jp).addScaledVector(d, (0.3 + Math.random()) * (0.55 + 3.1 * I) * 0.6);
        v.set((Math.random() - .5) * 2, 2 + Math.random() * 3, (Math.random() - .5) * 2);
        if (hoverJet > 0 && k < 2) v.lerp(_jv.set(0, -Math.max(4, v.length()), 0), hoverJet);
        fx.emit(w, v.addScaledVector(this.vel, 0.7), 0.4 + Math.random() * 0.4, _jc[6], _jc[7]);
      }
    }
  }
  // Flight wind: Centurion or Thrug, only when you are the hero being controlled (Hero.audioHero / combat.player).
  // Reuses Centurion's synthesised windSound; volume + pitch follow flight speed.
  // Ally or enemy Thrug, Tiger, and villains A/B stay silent, like every other non-player flyer. Playable Villain A / B
  // (the dedicated _playableVert bodies) get the same wind when you control them; enemy A / B never do.
  usesFlightWind() {
    return this.visibleFlag && this.def.style !== 'fire' && (this.key === 'centurion' || this.key === 'nolan' || this.key === 'villainC' || !!this._playableVert);
  }
  windAudio(fly) {
    // isPlayer !== false is a safety net so a stale audioHero after a swap cannot let ally/enemy Thrug drive the loop.
    const mine = this.usesFlightWind() && Hero.audioHero === this && this.isPlayer !== false;
    const k = mine && fly && !this.ragdoll && !this.ko ? this.vel.length() / this.def.flyBoost : 0;
    this.windLevel = k;
    if (k < 0.004) { if (this.windSnd) this.windSnd.set(0); return; }
    if (!this.windSnd) { this.windSnd = windSound(); if (!this.windSnd) return; }
    this.windSnd.set(k);
  }
  silence() { this.jetSnd?.set(0); this.windSnd?.set(0); this.windLevel = 0; }
  // looping flame roar for the hero you control; volume/brightness follow the jet intensity
  jetAudio(level) {
    const mine = Hero.audioHero === this && this.visibleFlag;
    if (!mine || level < 0.01) { if (this.jetSnd) this.jetSnd.set(0); return; }
    if (!this.jetSnd) { this.jetSnd = jetSound(); if (!this.jetSnd) return; }
    this.jetSnd.set(level);
  }
}
