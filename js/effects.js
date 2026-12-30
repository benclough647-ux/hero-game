import * as THREE from 'three';
import { guardCanvas, guarded } from './texguard.js';
import { Destruction } from './destruction.js';
// Pooled particle systems (HDR fire for bloom, dust puffs) + expanding shockwave rings.
function softTexture(kind) { return guarded(() => softTexture0(kind)); }
function softTexture0(kind) {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d', { willReadFrequently: true });
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  if (kind === 'fire') { gr.addColorStop(0, '#fff'); gr.addColorStop(0.25, 'rgba(255,255,255,.75)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); }
  else { gr.addColorStop(0, 'rgba(255,255,255,.9)'); gr.addColorStop(0.5, 'rgba(255,255,255,.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); }
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  if (kind !== 'fire') for (let i = 0; i < 40; i++) { g.fillStyle = 'rgba(0,0,0,.06)'; g.beginPath(); g.arc(16 + Math.random() * 32, 16 + Math.random() * 32, 4 + Math.random() * 6, 0, 7); g.fill(); }
  return new THREE.CanvasTexture(c);
}
export class Particles {
  constructor(scene, max, opts) {
    this.embers = !!opts.embers;
    this.max = max; this.i = 0; this.drag = opts.drag ?? 2.5; this.fadeColor = opts.additive;
    this.pos = new Float32Array(max * 3); this.col = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3); this.life = new Float32Array(max); this.maxLife = new Float32Array(max);
    this.c0 = new Float32Array(max * 3); this.c1 = new Float32Array(max * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.mat = new THREE.PointsMaterial({ size: opts.size, map: softTexture(opts.additive ? 'fire' : 'smoke'), vertexColors: true, transparent: true, depthWrite: false,
      blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending, opacity: opts.opacity ?? 1 });
    if (this.embers) {
      this.alpha = new Float32Array(max);
      g.setAttribute('emberAlpha', new THREE.BufferAttribute(this.alpha, 1));
      this.mat.onBeforeCompile = shader => {
        shader.vertexShader = 'attribute float emberAlpha; varying float vEmberAlpha;\n' + shader.vertexShader.replace('void main() {', 'void main() {\n vEmberAlpha = emberAlpha;');
        shader.fragmentShader = 'varying float vEmberAlpha;\n' + shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.a *= vEmberAlpha;');
      };
      this.mat.customProgramCacheKey = () => 'reentry-ember-alpha';
    }
    this.points = new THREE.Points(g, this.mat); this.points.frustumCulled = false; scene.add(this.points);
    for (let k = 0; k < max; k++) this.pos[k * 3 + 1] = -9999;
  }
  emit(p, v, life, c0, c1) {
    const k = this.i; this.i = (this.i + 1) % this.max; const o = k * 3;
    this.pos[o] = p.x; this.pos[o + 1] = p.y; this.pos[o + 2] = p.z; this.vel[o] = v.x; this.vel[o + 1] = v.y; this.vel[o + 2] = v.z;
    this.life[k] = this.maxLife[k] = life; this.c0.set([c0.r, c0.g, c0.b], o); this.c1.set([c1.r, c1.g, c1.b], o);
  }
  update(dt, accY = 0) {
    const dr = 1 - this.drag * dt;
    for (let k = 0; k < this.max; k++) {
      if (this.life[k] <= 0) continue; const o = k * 3;
      this.life[k] -= dt; const t = 1 - Math.max(0, this.life[k]) / this.maxLife[k];
      this.vel[o] *= dr; this.vel[o + 1] = this.vel[o + 1] * dr + accY * dt; this.vel[o + 2] *= dr;
      this.pos[o] += this.vel[o] * dt; this.pos[o + 1] += this.vel[o + 1] * dt; this.pos[o + 2] += this.vel[o + 2] * dt;
      const f = this.fadeColor ? (1 - t) * (1 - t) : Math.min(1, (1 - t) * 1.6);
      if (this.embers) {
        this.alpha[k] = 1 - t;
        for (let a = 0; a < 3; a++) this.col[o + a] = this.c0[o + a] * (1 - t) + this.c1[o + a] * t;
        if (this.life[k] <= 0) this.pos[o + 1] = -9999;
        continue;
      }
      for (let a = 0; a < 3; a++) this.col[o + a] = (this.c0[o + a] * (1 - t) + this.c1[o + a] * t) * f;
      if (this.life[k] <= 0) this.pos[o + 1] = -9999;
    }
    this.points.geometry.attributes.position.needsUpdate = true; this.points.geometry.attributes.color.needsUpdate = true;
    if (this.embers) this.points.geometry.attributes.emberAlpha.needsUpdate = true;
  }
}
function crackTexture() { return guarded(crackTexture0); }
function crackTexture0() {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d', { willReadFrequently: true });
  const gr = g.createRadialGradient(64, 64, 4, 64, 64, 62); gr.addColorStop(0, 'rgba(0,0,0,.85)'); gr.addColorStop(0.45, 'rgba(10,8,6,.5)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128); g.strokeStyle = 'rgba(0,0,0,.95)'; g.lineCap = 'round';
  for (let k = 0; k < 11; k++) { let x = 64, y = 64, a = k / 11 * Math.PI * 2 + Math.random() * 0.4; g.lineWidth = 3; g.beginPath(); g.moveTo(x, y);
    for (let s = 0; s < 6; s++) { a += (Math.random() - 0.5) * 0.9; x += Math.cos(a) * 9; y += Math.sin(a) * 9; g.lineTo(x, y); g.lineWidth = Math.max(0.6, 3 - s * 0.5); } g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const V = new THREE.Vector3(), P = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
// vapour-cone texture: bright, streaky rim fading towards the apex (cone uv.y: 0 = rim, 1 = apex)
function vaporTexture() { return guarded(vaporTexture0); }
function vaporTexture0() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 128; const g = c.getContext('2d', { willReadFrequently: true });
  for (let x = 0; x < 256; x++) { const n = 0.55 + 0.45 * Math.random();
    const gr = g.createLinearGradient(0, 128, 0, 0); gr.addColorStop(0, `rgba(255,255,255,${0.95 * n})`); gr.addColorStop(0.25, `rgba(255,255,255,${0.55 * n})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(x, 0, 1, 128); }
  const t = new THREE.CanvasTexture(c); t.wrapS = THREE.RepeatWrapping; return t;
}
// speed streaks: thin additive lines flowing past the hero while in super speed
class Streaks {
  constructor(scene, n = 110) {
    this.n = n; this.pos = new Float32Array(n * 6); this.col = new Float32Array(n * 6); this.s = []; this.k = 0;
    for (let i = 0; i < n; i++) this.s.push(this.spawn({}, true));
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.lines.frustumCulled = false; this.lines.visible = false; scene.add(this.lines);
    this.u = new THREE.Vector3(); this.w = new THREE.Vector3(); this.d = new THREE.Vector3(); this.a = new THREE.Vector3(); this.c = new THREE.Color();
  }
  spawn(o, any) { o.th = Math.random() * Math.PI * 2; o.r = 2.2 + Math.random() * 9; o.z = any ? (Math.random() * 2 - 1) * 45 : 45; o.b = 0.4 + Math.random() * 0.6; return o; }
  update(dt, center, vel, target, tint) {
    this.k += (target - this.k) * Math.min(1, dt * 4);
    if (this.k < 0.01) { this.lines.visible = false; return; }
    this.lines.visible = true;
    const sp = vel.length(); this.d.copy(vel).divideScalar(sp || 1); if (sp < 1) this.d.set(0, 0, 1);
    this.u.crossVectors(this.d, Math.abs(this.d.y) > 0.9 ? V.set(1, 0, 0) : UP).normalize(); this.w.crossVectors(this.d, this.u);
    const len = 4 + Math.min(14, sp * 0.015), flow = 120 + sp * 0.25;
    for (let i = 0; i < this.n; i++) {
      const s = this.s[i]; s.z -= flow * dt; if (s.z < -45) this.spawn(s, false);
      this.a.copy(center).addScaledVector(this.d, s.z).addScaledVector(this.u, Math.cos(s.th) * s.r).addScaledVector(this.w, Math.sin(s.th) * s.r);
      const o = i * 6; this.pos[o] = this.a.x; this.pos[o + 1] = this.a.y; this.pos[o + 2] = this.a.z;
      this.pos[o + 3] = this.a.x - this.d.x * len; this.pos[o + 4] = this.a.y - this.d.y * len; this.pos[o + 5] = this.a.z - this.d.z * len;
      const fade = this.k * s.b * 0.55 * Math.min(1, (45 - Math.abs(s.z)) / 12);
      this.col[o] = tint.r * fade; this.col[o + 1] = tint.g * fade; this.col[o + 2] = tint.b * fade; this.col[o + 3] = this.col[o + 4] = this.col[o + 5] = 0;
    }
    this.lines.geometry.attributes.position.needsUpdate = true; this.lines.geometry.attributes.color.needsUpdate = true;
  }
}
// Sleek bow-shock shell: nose at +Y, trailing skirt towards -Y.
function makeReentryGeo(radius, length, noseY) {
  const pts = [], N = 12;
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    const r = Math.max(0.015, radius * Math.sin(Math.min(1, u / 0.42) * Math.PI * 0.5) * (u > 0.42 ? 1 - 0.38 * (u - 0.42) / 0.58 : 1));
    pts.push(new THREE.Vector2(r, noseY - length * u));
  }
  return new THREE.LatheGeometry(pts, 20);
}
function makeReentryMat(layer) {
  return new THREE.ShaderMaterial({
    uniforms: { t: { value: 0 }, intensity: { value: 0 }, layer: { value: layer } },
    transparent: true, depthWrite: false, blending: THREE.NormalBlending, side: THREE.DoubleSide,
    vertexShader: `varying vec2 vUv; varying float vRim; uniform float t;
      void main(){ vUv = uv; vec3 p = position; float a = uv.x * 6.2831853;
        float w = 1.0 + uv.y * uv.y * 0.10 * sin(a * 5.0 - uv.y * 12.0 + t * 19.0);
        p.xz *= w; vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vRim = 1.0 - abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz)));
        gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec2 vUv; varying float vRim; uniform float t; uniform float intensity; uniform float layer;
      void main(){ float u = vUv.y; float a = vUv.x * 6.2831853;
        float flame = 0.5 + 0.5 * sin(a * 5.0 + u * 13.0 - t * 17.0);
        float flame2 = 0.5 + 0.5 * sin(a * 9.0 - u * 19.0 + t * 23.0);
        float tail = 1.0 - smoothstep(0.48 + 0.16 * flame, 1.0, u);
        float rim = pow(clamp(vRim, 0.0, 1.0), 1.65);
        float nose = (1.0 - smoothstep(0.0, 0.20, u)) * 0.12;
        float alpha = (0.012 + 0.68 * rim + nose) * tail * (0.64 + 0.22 * flame + 0.14 * flame2) * intensity * layer;
        vec3 c = mix(vec3(1.0, 0.25, 0.008), vec3(1.0, 0.09, 0.002), smoothstep(0.05, 0.48, u));
        c = mix(c, vec3(0.72, 0.025, 0.002), smoothstep(0.45, 0.95, u));
        c = mix(c, vec3(1.0, 0.40, 0.025), (1.0 - smoothstep(0.0, 0.16, u)) * rim * 0.65);
        gl_FragColor = vec4(c, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
}
// Normal of the terrain at an impact. Building roofs are flat; terrain comes from the same height field as collisions.
export function surfaceNormalAt(city, p) {
  const n = new THREE.Vector3(0, 1, 0);
  if (!city || !p) return n;
  const x = p.x, z = p.z;
  const ground = city.groundAt ? city.groundAt(x, z) : city.heightAt?.(x, z);
  if (city.groundAt && Number.isFinite(ground) && p.y > ground + 0.25) return n; // building roof
  if (typeof city.normalAt === 'function') {
    const v = city.normalAt(x, z);
    if (v && [v.x, v.y, v.z].every(Number.isFinite) && v.lengthSq() > 1e-8) return n.copy(v).normalize();
  }
  const height = city.groundAt ? (a, b) => city.groundAt(a, b) : (a, b) => city.heightAt(a, b);
  const d = 0.75;
  const dx = (height(x + d, z) - height(x - d, z)) / (2 * d);
  const dz = (height(x, z + d) - height(x, z - d)) / (2 * d);
  if (!Number.isFinite(dx) || !Number.isFinite(dz)) return n;
  return n.set(-dx, 1, -dz).normalize();
}
export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.fire = new Particles(scene, 3500, { additive: true, size: 0.45 });
    this.dust = new Particles(scene, 900, { size: 3.2, opacity: 0.6, drag: 2.2 });
    this.debris = new Particles(scene, 700, { size: 0.9, opacity: 1, drag: 0.4 });
    this.spark = new Particles(scene, 900, { additive: true, size: 0.7, drag: 3 });
    // one shared combat light (pre-created so no shader recompiles mid-fight)
    this.light = new THREE.PointLight(0xffc070, 0, 60, 1.6); scene.add(this.light); this.lightT = 0;
    // pooled crack/scorch decals for cosmetic building damage
    this.decalTex = crackTexture(); this.decals = []; this.decalI = 0;
    this.decalGeo = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < 18; i++) { const m = new THREE.Mesh(this.decalGeo, new THREE.MeshStandardMaterial({ map: this.decalTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, roughness: 1, color: 0x222222 }));
      m.visible = false; m.renderOrder = 2; scene.add(m); this.decals.push(m); }
    this.rings = []; this.ringGeo = new THREE.RingGeometry(0.8, 1, 64); this.ringGeo.rotateX(-Math.PI / 2);
    this.booms = []; this.vaporTex = vaporTexture();
    this.coneGeo = new THREE.ConeGeometry(1, 1, 48, 1, true); this.coneGeo.translate(0, -0.5, 0); // apex at origin, opening towards -Y
    this.streaks = new Streaks(scene); this.streakTint = new THREE.Color(1.4, 1.5, 1.7);
    this.destruction = new Destruction(scene);
    // Pooled atmospheric re-entry bow-shock shells (shared geometry + pre-created materials, zero per-frame allocations)
    this.reentryOuterGeo = makeReentryGeo(1.02, 2.85, 1.20);
    this.reentryCoreGeo = makeReentryGeo(0.84, 2.30, 1.08);
    this.reentryPool = [];
    for (let i = 0; i < 6; i++) {
      const group = new THREE.Group(); group.visible = false; group.frustumCulled = false; group.renderOrder = 7;
      const outer = new THREE.Mesh(this.reentryOuterGeo, makeReentryMat(1)); outer.frustumCulled = false; outer.renderOrder = 7;
      const core = new THREE.Mesh(this.reentryCoreGeo, makeReentryMat(0.38)); core.frustumCulled = false; core.renderOrder = 7.1;
      group.add(outer, core); scene.add(group);
      this.reentryPool.push({ group, outer, core, owner: null, active: false, spin: i * 1.1 });
    }
    this.reentryEmbers = new Particles(scene, 700, { additive: false, embers: true, size: 0.32, opacity: 0.92, drag: 0.8 });
    this.reentryEmbers.points.visible = false;
    this.reentryEmbers.points.renderOrder = 7.2;
    this.reentryEmberT = 0;
    this._reDir = new THREE.Vector3(); this._reU = new THREE.Vector3(); this._reW = new THREE.Vector3();
    this._reP = new THREE.Vector3(); this._reV = new THREE.Vector3();
    this._reC0 = new THREE.Color(1.0, 0.16, 0.004); this._reC1 = new THREE.Color(0.48, 0.012, 0.001);
    this._reE0 = new THREE.Color(1.0, 0.065, 0.002); this._reE1 = new THREE.Color(0.35, 0.006, 0.001);
  }
  shockwave(p, color = 0xffffff, maxR = 25) {
    const m = new THREE.Mesh(this.ringGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false }));
    m.position.copy(p); m.position.y += 0.3; this.scene.add(m); this.rings.push({ m, t: 0, maxR });
    this.lastShock = { maxR, kind: 'ring' };
  }
  // Surface impact: preserve the original flat-ground ring exactly; tilt the ring to match slopes and walls.
  shockwaveSurface(p, normal, color = 0xffffff, maxR = 25) {
    const n = normal && normal.lengthSq() > 1e-6 ? normal.clone().normalize() : UP;
    if (n.y >= 0.9995) { this.shockwave(p, color, maxR); return; }
    this.shockwaveOriented(p.clone().addScaledVector(n, 0.3), n, color, maxR, 0.6, 0.6);
  }
  // ring expanding in the plane perpendicular to dir
  shockwaveOriented(p, dir, color = 0xffffff, maxR = 40, dur = 0.6, opacity = 0.75) {
    const m = new THREE.Mesh(this.ringGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false }));
    m.position.copy(p); m.quaternion.setFromUnitVectors(UP, dir); this.scene.add(m); this.rings.push({ m, t: 0, maxR, dur, op: opacity });
    this.lastShock = { maxR, kind: 'oriented' };
  }
  // Sonic boom: vapour cone around the hero, perpendicular shock rings, radial vapour (and fire for Tiger), flash
  sonicBoom(pos, dir, { fire = false, follow = null, scale = 1 } = {}) {
    const d = dir.clone().normalize();
    const k = scale || 1;
    const mat = new THREE.MeshBasicMaterial({ map: this.vaporTex, color: fire ? 0xff9a58 : 0xffffff, transparent: true, opacity: fire ? 0.7 : 0.85, side: THREE.DoubleSide, depthWrite: false });
    const cone = new THREE.Mesh(this.coneGeo, mat); cone.frustumCulled = false;
    cone.quaternion.setFromUnitVectors(V.set(0, -1, 0), d.clone().negate()); // apex leads, rim trails behind
    cone.position.copy(pos); this.scene.add(cone);
    this.booms.push({ m: cone, t: 0, dur: 0.75, d, follow, off: 2.2, k });
    if (fire) { const fm = new THREE.MeshBasicMaterial({ map: this.vaporTex, color: new THREE.Color(2.6, 0.75, 0.1), transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
      const fc = new THREE.Mesh(this.coneGeo, fm); fc.frustumCulled = false; fc.quaternion.copy(cone.quaternion); fc.position.copy(pos); this.scene.add(fc);
      this.booms.push({ m: fc, t: 0, dur: 0.6, d, follow, off: 1.4, k: 0.8 }); }
    this.shockwaveOriented(pos, d, fire ? 0xffb070 : 0xffffff, 70 * k, 0.7, 0.8);
    this.shockwaveOriented(P.copy(pos).addScaledVector(d, -6 * k), d, 0xdfe8f0, 40 * k, 0.9, 0.45);
    this.lastBoom = { scale: k, ring: 70 * k, ring2: 40 * k, pushR: 22 * k };
    const u = new THREE.Vector3().crossVectors(d, Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP).normalize(), w = new THREE.Vector3().crossVectors(d, u);
    const c0 = new THREE.Color(0xf4f8ff), c1 = new THREE.Color(0xaab4c0), f0 = new THREE.Color(5, 2.6, 0.6), f1 = new THREE.Color(2.2, 0.3, 0.03);
    for (let i = 0; i < 160; i++) { const a = Math.random() * Math.PI * 2, s = (35 + Math.random() * 55) * k;
      V.copy(u).multiplyScalar(Math.cos(a) * s).addScaledVector(w, Math.sin(a) * s).addScaledVector(d, -Math.random() * 25);
      P.copy(pos).addScaledVector(u, Math.cos(a) * 2).addScaledVector(w, Math.sin(a) * 2);
      this.dust.emit(P, V, 0.5 + Math.random() * 0.6, c0, c1);
      if (fire) this.fire.emit(P, V.multiplyScalar(0.8), 0.35 + Math.random() * 0.4, f0, f1);
      else if (i % 2) this.spark.emit(P, V.multiplyScalar(0.7), 0.2 + Math.random() * 0.2, c0, c1); }
    this.flash(pos, fire ? 0xff8030 : 0xdde8ff, 90, 0.4);
  }
  // Tiger's super-speed ignition: expanding fireball, fire rings, flying embers, smoke and a big flash
  fireExplosion(pos, dir, follow = null) {
    const d = dir.clone().normalize();
    if (!this.fbGeo) this.fbGeo = new THREE.SphereGeometry(1, 24, 16);
    for (const [col, dur, R, op] of [[new THREE.Color(2.4, 0.62, 0.07), 0.55, 9, 0.85], [new THREE.Color(1.5, 0.22, 0.02), 0.85, 14, 0.55]]) {
      const m = new THREE.Mesh(this.fbGeo, new THREE.MeshBasicMaterial({ map: this.vaporTex, color: col, transparent: true, opacity: op, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      m.position.copy(pos); m.frustumCulled = false; this.scene.add(m); this.fireballs = this.fireballs || []; this.fireballs.push({ m, t: 0, dur, R, op, follow, off: pos.clone().sub(follow || pos) });
    }
    this.shockwaveOriented(pos, d, 0xff7a20, 85, 0.8, 0.9);
    this.shockwaveOriented(P.copy(pos).addScaledVector(d, -3), d, 0xffc040, 55, 0.6, 0.8);
    this.shockwave(P.copy(pos).setY(pos.y - 1.1), 0xff6010, 45);
    const f0 = new THREE.Color(3.2, 1.1, 0.15), f1 = new THREE.Color(1.6, 0.16, 0.02), e0 = new THREE.Color(4, 1.3, 0.2), e1 = new THREE.Color(1.2, 0.12, 0.01), s0 = new THREE.Color(0x4a3a30), s1 = new THREE.Color(0x201a16);
    for (let i = 0; i < 700; i++) { // fireball body
      V.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize().multiplyScalar(20 + Math.random() * 45);
      this.fire.emit(pos, V, 0.35 + Math.random() * 0.5, f0, f1); }
    for (let i = 0; i < 260; i++) { // embers flung far, with long life
      V.set(Math.random() * 2 - 1, Math.random() * 1.6 - 0.4, Math.random() * 2 - 1).normalize().multiplyScalar(60 + Math.random() * 90).addScaledVector(d, -20);
      this.spark.emit(pos, V, 0.6 + Math.random() * 0.9, e0, e1); }
    for (let i = 0; i < 70; i++) { V.set(Math.random() * 2 - 1, Math.random() * 1.2, Math.random() * 2 - 1).normalize().multiplyScalar(10 + Math.random() * 18); this.dust.emit(pos, V, 1.2 + Math.random() * 1.2, s0, s1); }
    this.flash(pos, 0xff5a10, 140, 0.6);
  }
  // mini Tiger flight explosion (air-punch impact): same fireball / rings / embers as fireExplosion, scaled down, Xbox-light
  fireExplosionMini(pos, dir, k = 0.35) {
    const d = dir.clone().normalize();
    if (!this.fbGeo) this.fbGeo = new THREE.SphereGeometry(1, 24, 16);
    this.fireballs = this.fireballs || [];
    for (const [col, dur, R, op] of [[new THREE.Color(2.6, 0.7, 0.08), 0.32, 9 * k, 0.9], [new THREE.Color(1.5, 0.22, 0.02), 0.5, 14 * k, 0.55]]) {
      const m = new THREE.Mesh(this.fbGeo, new THREE.MeshBasicMaterial({ map: this.vaporTex, color: col, transparent: true, opacity: op, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      m.position.copy(pos); m.scale.setScalar(1); m.frustumCulled = false; this.scene.add(m); this.fireballs.push({ m, t: 0, dur, R, op, follow: null, off: null });
    }
    this.shockwaveOriented(pos, d, 0xff7a20, 85 * k, 0.45, 0.85);
    this.shockwaveOriented(P.copy(pos).addScaledVector(d, -1), d, 0xffc040, 55 * k, 0.4, 0.7);
    const f0 = new THREE.Color(3.2, 1.1, 0.15), f1 = new THREE.Color(1.6, 0.16, 0.02), e0 = new THREE.Color(4, 1.3, 0.2), e1 = new THREE.Color(1.2, 0.12, 0.01), s0 = new THREE.Color(0x4a3a30), s1 = new THREE.Color(0x201a16);
    for (let i = 0; i < 90; i++) { V.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize().multiplyScalar((20 + Math.random() * 45) * k * 1.4).addScaledVector(d, 6);
      this.fire.emit(pos, V, 0.25 + Math.random() * 0.3, f0, f1); }
    for (let i = 0; i < 36; i++) { V.set(Math.random() * 2 - 1, Math.random() * 1.6 - 0.4, Math.random() * 2 - 1).normalize().multiplyScalar((60 + Math.random() * 90) * k).addScaledVector(d, 12);
      this.spark.emit(pos, V, 0.4 + Math.random() * 0.5, e0, e1); }
    for (let i = 0; i < 10; i++) { V.set(Math.random() * 2 - 1, Math.random() * 1.2, Math.random() * 2 - 1).normalize().multiplyScalar(4 + Math.random() * 7); this.dust.emit(pos, V, 0.8 + Math.random() * 0.8, s0, s1); }
    this.flash(pos, 0xff5a10, 70, 0.3);
  }
  speedLines(dt, center, vel, on, fire) { this.streakTint.setRGB(fire ? 1.8 : 1.4, fire ? 1.1 : 1.5, fire ? 0.6 : 1.7); this.streaks.update(dt, center, vel, on ? 1 : 0, this.streakTint); }
  dustBurst(p, n = 60, speed = 25) {
    const c0 = new THREE.Color(0xc8bfae), c1 = new THREE.Color(0x77706a);
    for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, s = speed * (0.3 + Math.random() * 0.7);
      V.set(Math.cos(a) * s, 0.5 + Math.random() * 3, Math.sin(a) * s); P.copy(p); P.y += 0.3; this.dust.emit(P, V, 0.9 + Math.random() * 1.1, c0, c1); }
  }

  // building hit: crack decal on the wall face, chunks of concrete, dust and sparks
  impact(p, normal, power = 1, scorch = false) {
    const m = this.decals[this.decalI % this.decals.length]; this.decalI = (this.decalI + 1) % this.decals.length;
    m.visible = true; m.position.copy(p).addScaledVector(normal, 0.06); m.lookAt(P.copy(m.position).add(normal));
    m.rotateZ(Math.random() * 6.28); const sc = (scorch ? 3 : 4) + 6 * Math.min(1, power); m.scale.set(sc, sc, 1);
    m.material.color.setHex(scorch ? 0x111111 : 0x2a2a2a);
    const c0 = new THREE.Color(0x9a958c), c1 = new THREE.Color(0x5a5650), n = Math.round(30 + 90 * Math.min(1, power));
    for (let i = 0; i < n; i++) { V.copy(normal).multiplyScalar(6 + Math.random() * 22 * power).add(P.set((Math.random() - 0.5) * 16, Math.random() * 12, (Math.random() - 0.5) * 16));
      this.debris.emit(p, V, 1.2 + Math.random() * 1.2, c0, c1); }
    const s0 = new THREE.Color(5, 3.6, 1.4), s1 = new THREE.Color(2, 0.5, 0.1);
    for (let i = 0; i < n * 0.6; i++) { V.copy(normal).multiplyScalar(5 + Math.random() * 25).add(P.set((Math.random() - 0.5) * 30, (Math.random() - 0.3) * 20, (Math.random() - 0.5) * 30)); this.spark.emit(p, V, 0.25 + Math.random() * 0.35, s0, s1); }
    const d = new THREE.Color(0xc8bfae), d1 = new THREE.Color(0x77706a);
    for (let i = 0; i < 8 + 18 * power; i++) { V.copy(normal).multiplyScalar(3 + Math.random() * 10).add(P.set((Math.random() - 0.5) * 12, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 12)); this.dust.emit(p, V, 1 + Math.random() * 1.5, d, d1); }
    this.flash(p, 0xffb060, 40 * power + 20, 0.35);
  }
  // crash into a wall/ground at speed: lingering dust plume, debris chunks, persistent crater
  crash(p, normal, speed, kind = 'wall', dustScale = 1) { return this.destruction.crash(p, normal, speed, kind, dustScale); } // -> impact power (0 = nothing)
  crashShake(pw) { return this.destruction.crashShake(pw); }
  flash(p, color, intensity, dur = 0.25) { this.light.position.copy(p); this.light.color.setHex(color); this.light.intensity = Math.max(this.light.intensity, intensity * 8); this.lightT = dur; this.lightDur = dur; }
  // Cheap swirling gale (additive particles + a couple of spinning rings). No post-processing. Used by Villain C's tornado punch.
  // Cheap blood spray + a small ground decal. Xbox-safe: no post-processing, small particle pool.
  blood(p, dir) {
    if (!this.bloodPts) {
      this.bloodPts = new Particles(this.scene, 260, { size: 0.5, opacity: 1, drag: 1.6, additive: false });
      this.bloodC0 = new THREE.Color(0.75, 0.02, 0.03); this.bloodC1 = new THREE.Color(0.28, 0.0, 0.01);
      this.bloodV = new THREE.Vector3(); this.bloodP = new THREE.Vector3();
    }
    const d = dir && dir.lengthSq() > 1e-6 ? dir.clone().normalize() : new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < 36; i++) {
      this.bloodV.copy(d).multiplyScalar(3 + Math.random() * 11);
      this.bloodV.x += (Math.random() - 0.5) * 8; this.bloodV.y += 2 + Math.random() * 8; this.bloodV.z += (Math.random() - 0.5) * 8;
      this.bloodPts.emit(p, this.bloodV, 0.3 + Math.random() * 0.35, this.bloodC0, this.bloodC1);
    }
    // postage-stamp decal on the nearest "ground" under the hit (reuses the crack decal pool if present)
    if (this.decals && this.decalI != null) {
      const m = this.decals[this.decalI % this.decals.length]; this.decalI = (this.decalI + 1) % this.decals.length;
      m.position.set(p.x, Math.max(0.02, p.y - 1.2), p.z); m.rotation.x = -Math.PI / 2; m.scale.setScalar(0.7 + Math.random() * 0.5);
      if (m.material) { m.material.color.setHex(0x5a0000); m.material.opacity = 0.7; m.material.transparent = true; }
      m.visible = true;
    }
    this.lastBlood = { x: p.x, y: p.y, z: p.z };
  }
  // Bigger, longer blood burst for a killed SWAT (Ben t200u): ~2.5x the droplets of blood(), larger drops (own pool, 1.0 m vs 0.5 m),
  // faster / wider spray and ~2.5x the lifetime (0.8-1.6 s vs 0.3-0.65 s), plus a bigger ground stain. Fixed 720-particle pool created
  // on the first SWAT death (8 deaths = 720 droplets at most), one extra draw call, no post-processing: Xbox-safe.
  swatBlood(p, dir) {
    if (!this.swatBloodPts) {
      this.swatBloodPts = new Particles(this.scene, 720, { size: 1.0, opacity: 1, drag: 1.1, additive: false });
      this.bloodC0 ??= new THREE.Color(0.75, 0.02, 0.03); this.bloodC1 ??= new THREE.Color(0.28, 0.0, 0.01);
      this.bloodV ??= new THREE.Vector3();
    }
    const d = dir && dir.lengthSq() > 1e-6 ? dir.clone().normalize() : new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < 90; i++) {
      this.bloodV.copy(d).multiplyScalar(4 + Math.random() * 15);
      this.bloodV.x += (Math.random() - 0.5) * 12; this.bloodV.y += 3 + Math.random() * 11; this.bloodV.z += (Math.random() - 0.5) * 12;
      this.swatBloodPts.emit(p, this.bloodV, 0.8 + Math.random() * 0.8, this.bloodC0, this.bloodC1);
    }
    if (this.decals && this.decalI != null) { // bigger stain (1.8-2.6 m vs 0.7-1.2 m)
      const m = this.decals[this.decalI % this.decals.length]; this.decalI = (this.decalI + 1) % this.decals.length;
      m.position.set(p.x, Math.max(0.02, p.y - 1.2), p.z); m.rotation.x = -Math.PI / 2; m.scale.setScalar(1.8 + Math.random() * 0.8);
      if (m.material) { m.material.color.setHex(0x5a0000); m.material.opacity = 0.8; m.material.transparent = true; }
      m.visible = true;
    }
    this.lastBlood = { x: p.x, y: p.y, z: p.z };
  }
  vortex(center, radius = 16, strength = 1, dt = 1 / 60) {
    if (!this.gale) this.gale = new Particles(this.scene, 320, { additive: true, size: 0.85, drag: 0.15 });
    if (!this.galeC0) { this.galeC0 = new THREE.Color(0.75, 0.88, 1.2); this.galeC1 = new THREE.Color(0.25, 0.4, 0.7); this.galeV = new THREE.Vector3(); this.galeP = new THREE.Vector3(); }
    const n = 10;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, y = (Math.random() - 0.25) * 5, r = radius * (0.25 + Math.random() * 0.85);
      this.galeP.set(center.x + Math.cos(a) * r, center.y + y, center.z + Math.sin(a) * r);
      this.galeV.set(-Math.sin(a), 0.35 + Math.random() * 0.5, Math.cos(a)).multiplyScalar(10 + 10 * strength);
      this.galeV.x -= Math.cos(a) * 4; this.galeV.z -= Math.sin(a) * 4; // inward suck
      this.gale.emit(this.galeP, this.galeV, 0.22 + Math.random() * 0.22, this.galeC0, this.galeC1);
    }
  }
  // Atmospheric re-entry bow-shock: translucent fiery rim and orange/red embers along -velDir.
  setReentry(owner, pos, vel, intensity, dt = 1 / 60) {
    let rig = null, free = null;
    for (let i = 0; i < this.reentryPool.length; i++) {
      const r = this.reentryPool[i];
      if (r.owner === owner) rig = r;
      if (!r.active && !free) free = r;
    }
    const spdSq = vel ? vel.lengthSq() : 0;
    if (!intensity || intensity <= 0.01 || spdSq < 1) {
      if (rig) { rig.group.visible = false; rig.owner = null; rig.active = false; }
      return;
    }
    if (!rig) {
      if (!free) return;
      rig = free;
    }
    rig.owner = owner; rig.active = true;
    const d = this._reDir.copy(vel).normalize();
    rig.group.position.copy(pos);
    if (d.y < -0.999) rig.group.quaternion.set(1, 0, 0, 0);
    else rig.group.quaternion.setFromUnitVectors(UP, d);
    rig.spin += dt * (5 + 7 * intensity);
    const flick = 0.92 + 0.08 * Math.sin(rig.spin * 3.7) * Math.cos(rig.spin * 2.1);
    const body = owner?.def?.height ? THREE.MathUtils.clamp(owner.def.height / 1.83, 0.85, 1.8) : 1;
    const sc = body * (0.92 + 0.08 * intensity);
    rig.group.scale.set(sc, sc * (0.96 + 0.08 * intensity), sc);
    rig.outer.rotation.y = rig.spin;
    rig.core.rotation.y = -rig.spin * 1.45;
    let nearCam = 1;
    if (this.viewer) {
      const dist = this.viewer.position.distanceTo(pos);
      nearCam = THREE.MathUtils.clamp((dist - 1.5) / 3.5, 0.15, 1);
    }
    rig.outer.material.uniforms.t.value = rig.spin;
    rig.core.material.uniforms.t.value = rig.spin + 1.7;
    rig.outer.material.uniforms.intensity.value = Math.min(1, intensity) * flick * nearCam;
    rig.core.material.uniforms.intensity.value = Math.min(1, intensity) * flick * nearCam;
    rig.group.visible = true;
    const ref = Math.abs(d.y) < 0.9 ? UP : this._reW.set(1, 0, 0);
    const u = this._reU.crossVectors(d, ref).normalize();
    const w = this._reW.crossVectors(d, u).normalize();
    const n = Math.max(1, Math.round((3 + 7 * intensity) * Math.min(2, dt * 60)));
    const speed = Math.sqrt(spdSq);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, rad = (0.45 + Math.random() * 0.48) * body;
      this._reP.copy(pos).addScaledVector(d, (0.15 - Math.random() * 1.5) * body)
        .addScaledVector(u, Math.cos(a) * rad).addScaledVector(w, Math.sin(a) * rad);
      this._reV.copy(d).multiplyScalar(Math.min(speed * 0.72, 330))
        .addScaledVector(u, Math.cos(a) * (2 + Math.random() * 4))
        .addScaledVector(w, Math.sin(a) * (2 + Math.random() * 4));
      this.reentryEmbers.emit(this._reP, this._reV, 0.10 + Math.random() * 0.16,
        i % 3 === 0 ? this._reE0 : this._reC0, i % 3 === 0 ? this._reE1 : this._reC1);
    }
    this.reentryEmberT = 0.3;
    this.reentryEmbers.points.visible = true;
  }
  clearReentry(owner) {
    if (!this.reentryPool) return;
    for (const r of this.reentryPool) {
      if (!owner || r.owner === owner) { r.group.visible = false; r.owner = null; r.active = false; }
    }
  }
  reentryImpact(pos, normal, intensity = 1, fire = true, rings = true) {
    const k = Math.max(0.4, Math.min(1.4, intensity));
    const n = normal && normal.lengthSq() > 1e-6 ? normal.clone().normalize() : UP.clone();
    // Momentum fire is gated by combat; the impact rings remain dusty white and expand to twice the size.
    if (rings) {
      this.shockwaveOriented(pos.clone().addScaledVector(n, 0.35), n, 0xe8e2d0, 2 * (42 + 34 * k), 0.65, 0.9);
      if (n.y >= 0.9995) this.shockwave(pos.clone().setY(Math.max(0.15, pos.y)), 0xd8d0c0, 2 * (34 + 28 * k));
      else this.shockwaveSurface(pos, n, 0xd8d0c0, 2 * (34 + 28 * k));
    }
    if (!fire) return;
    this.flash(pos, 0xff7218, 125 * k, 0.42);
    const nF = Math.round(90 * k), nE = Math.round(60 * k);
    for (let i = 0; i < nF; i++) {
      this._reV.set(Math.random() * 2 - 1, Math.random() * 1.4 - 0.2, Math.random() * 2 - 1).normalize().multiplyScalar(14 + Math.random() * 34 * k).addScaledVector(n, 10 * k);
      this.fire.emit(pos, this._reV, 0.32 + Math.random() * 0.42, this._reC0, this._reC1);
    }
    for (let i = 0; i < nE; i++) {
      this._reV.set(Math.random() * 2 - 1, Math.random() * 1.5 - 0.2, Math.random() * 2 - 1).normalize().multiplyScalar(24 + Math.random() * 58 * k).addScaledVector(n, 14 * k);
      this.spark.emit(pos, this._reV, 0.4 + Math.random() * 0.6, this._reE0, this._reE1);
    }
  }
  update(dt) {
    if (this.reentryEmbers.points.visible) {
      this.reentryEmbers.update(dt, 0);
      this.reentryEmberT -= dt;
      if (this.reentryEmberT <= 0) this.reentryEmbers.points.visible = false;
    }
    this.debris.update(dt, -30); this.spark.update(dt, -12); this.destruction.update(dt);
    if (this.gale) this.gale.update(dt, 2);
    if (this.bloodPts) this.bloodPts.update(dt, -18);
    if (this.swatBloodPts) this.swatBloodPts.update(dt, -14);

    if (this.lightT > 0) { this.lightT -= dt; if (this.lightT <= 0) this.light.intensity = 0; else this.light.intensity *= Math.exp(-dt * 5 / this.lightDur); }
    this.fire.update(dt, 6); this.dust.update(dt, 0.8);
    this.booms = this.booms.filter(b => { b.t += dt / b.dur; const e = 1 - Math.pow(1 - Math.min(1, b.t), 3), k = b.k || 1;
      if (b.follow && b.t < 0.45) b.m.position.copy(b.follow).addScaledVector(b.d, b.off);
      const r = (1.2 + 5.5 * e) * k, l = (3 + 18 * e) * k; b.m.scale.set(r, l, r); let op = 0.6 * Math.pow(1 - Math.min(1, b.t), 1.5);
      if (this.viewer) { // camera inside the cone (chase view): thin it out so it doesn't white out the screen
        const rel = P.subVectors(this.viewer.position, b.m.position), along = -rel.dot(b.d), radial = rel.addScaledVector(b.d, along).length();
        if (along > 0 && along < l && radial < r * along / l + 1) op *= 0.3; }
      b.m.material.opacity = op;
      if (b.t >= 1) { this.scene.remove(b.m); b.m.material.dispose(); return false; } return true; });
    if (this.fireballs) this.fireballs = this.fireballs.filter(b => { b.t += dt / b.dur; const e = 1 - Math.pow(1 - Math.min(1, b.t), 3);
      if (b.follow && b.t < 0.3) b.m.position.copy(b.follow).add(b.off);
      b.m.scale.setScalar(1 + b.R * e); b.m.material.opacity = b.op * Math.pow(1 - Math.min(1, b.t), 1.6);
      if (b.t >= 1) { this.scene.remove(b.m); b.m.material.dispose(); return false; } return true; });
    this.rings = this.rings.filter(r => { r.t += dt / (r.dur || 0.6); const s = 1 + r.t * r.maxR; r.m.scale.set(s, 1, s); r.m.material.opacity = (r.op || 0.6) * (1 - r.t);
      if (r.t >= 1) { this.scene.remove(r.m); r.m.material.dispose(); return false; } return true; });
  }
}
