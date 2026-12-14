// Black Feud (t-BF): placeholder look + red lightning trail.
// No model of his own yet: he is a SkeletonUtils clone of Villain A's loaded GLB (same skeleton, clips, geometry and
// textures, nothing downloaded twice). Only his materials are cloned (once, shared by every Black Feud instance) and
// recoloured: near-black suit, the suit's glow lines turned red, red eyes, no cape.
import * as THREE from 'three';

let kit = null; // source material -> Black Feud material (built once)

function recolour(m) {
  const n = m.name || '';
  if (/^black_feud/i.test(n)) return m; // his own model (assets/black_feud_skinned.glb) is already painted: black armour, red emissive eyes
  if (/cloth/i.test(n)) { m.visible = false; m.transparent = true; m.opacity = 0; return m; } // cape cloth: hidden
  if (/eye/i.test(n)) {
    if (m.color) m.color.setRGB(1, 0.25, 0.22);
    if (m.emissive) { m.emissive.setRGB(1, 0.05, 0.03); m.emissiveIntensity = 1.4; }
    return m;
  }
  if (/head/i.test(n)) { if (m.color) m.color.multiplyScalar(0.8); return m; }
  // body suit (villain_a_mat): black with red energy lines
  // Villain A's suit is metallic (metalness 1 + metal/rough map): the sky reflection stayed blue-grey however dark the base colour was.
  // Drop the metal so the base colour shows, and darken it to near-black. Textures stay shared with Villain A.
  if (m.color) m.color.setRGB(0.018, 0.018, 0.021);
  if ('metalness' in m) m.metalness = 0;
  m.metalnessMap = null; m.envMapIntensity = 0.08; // kill the sky reflection that kept him blue-grey
  if (m.roughness !== undefined) m.roughness = 0.7;
  if (m.emissive) { m.emissive.setRGB(1, 0.06, 0.04); m.emissiveIntensity = 1.5; }
  if ('roughness' in m) m.roughness = Math.min(1, (m.roughness ?? 0.6) * 0.9);
  return m;
}

export function applyBlackFeudLook(scene) {
  const map = kit?.map || new Map();
  scene.traverse(o => {
    if (/cape/i.test(o.name || '')) { o.visible = false; o.userData.forceHidden = true; }
    if (!o.isMesh || !o.material) return;
    const many = Array.isArray(o.material), list = many ? o.material : [o.material];
    const out = list.map(m => { if (!m) return m; if (!map.has(m)) map.set(m, recolour(m.clone())); return map.get(m); }); // textures stay shared
    o.material = many ? out : out[0];
  });
  kit = { map };
  scene.userData.blackFeud = true;
  return scene;
}
export function blackFeudMaterials() { return kit ? [...kit.map.values()] : []; }

// ---------- red lightning trail ----------
// Jagged bolts that stream off his FEET and trail back behind them along the path he actually ran (a short position history, so they
// follow him round corners and up walls), hugging the ground and crackling along it. One additive mesh of camera-facing quads (glow + hot core per segment),
// rebuilt ~30x a second: one draw call, no lights, no post-processing, a few KB of buffers.
const ANCHORS = ['foot.L', 'foot.R', 'toe.L', 'toe.R'];
export const LIGHTNING = { rate: 1 / 30, hist: 0.32, seg: 6,
  sprint: { bolts: 6, len0: 1.6, len1: 3.4, w: 0.035, jit: 0.2, bright: 0.85 },
  double: { bolts: 14, len0: 3.4, len1: 7.5, w: 0.06, jit: 0.32, bright: 1.3 } };
const _q = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _d = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Vector3(), _o = new THREE.Vector3(), _h = new THREE.Vector3();

export class LightningTrail {
  constructor(scene, maxSeg = 240) {
    this.max = maxSeg; this.n = 0; this.level = 0; this.t = 0; this.regenT = 0; this.hist = []; this.anchors = []; this.visible = true; this.stats = { segs: 0, regen: 0, rise: 0, footStart: 0 };
    this.pos = new Float32Array(maxSeg * 12); this.col = new Float32Array(maxSeg * 12);
    const idx = new Uint16Array(maxSeg * 6);
    for (let i = 0; i < maxSeg; i++) { const v = i * 4, o = i * 6; idx[o] = v; idx[o + 1] = v + 1; idx[o + 2] = v + 2; idx[o + 3] = v + 2; idx[o + 4] = v + 1; idx[o + 5] = v + 3; }
    const g = new THREE.BufferGeometry();
    this.pa = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage); this.ca = new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.pa); g.setAttribute('color', this.ca); g.setIndex(new THREE.BufferAttribute(idx, 1)); g.setDrawRange(0, 0);
    this.mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false, toneMapped: false });
    this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = 6; this.mesh.name = 'blackFeudLightning'; this.mesh.visible = false;
    scene.add(this.mesh);
  }
  setVisible(v) { this.visible = v; if (!v) this.mesh.visible = false; }
  bindBones(B) { this.anchors = B ? ANCHORS.map(n => B(n)).filter(Boolean) : []; }
  // target: 0 off, 1 sprint, 2 double sprint (fractions blend). centre = his hips in world space. viewer: the camera.
  update(dt, target, hero, viewer) {
    this.t += dt;
    this.level += (target - this.level) * Math.min(1, dt * (target > this.level ? 14 : 6));
    if (this.level < 0.03) this.level = 0;
    const c = _c.copy(hero.pos); // feet-level path (ground, or the wall face while wall-running)
    this.hist.unshift({ p: c.clone(), t: this.t });
    while (this.hist.length > 2 && this.t - this.hist[this.hist.length - 1].t > LIGHTNING.hist) this.hist.pop();
    if (!this.visible || this.level <= 0) { this.mesh.visible = false; this.n = 0; return; }
    this.mesh.visible = true;
    this.regenT -= dt; if (this.regenT > 0) return;
    this.regenT = 0; this.stats.regen++; // rebuild every frame: at sprint speed a 30 Hz rebuild left the bolt start up to ~2-4 m behind the feet
    this.build(hero, viewer);
  }
  histAt(age, out) { // position along the recent path, 'age' seconds ago (clamped to the oldest sample)
    const H = this.hist; if (!H.length) return out.set(0, 0, 0);
    const t = this.t - age;
    for (let i = 0; i < H.length - 1; i++) { const a = H[i], b = H[i + 1]; if (b.t <= t) { const u = (a.t - t) / Math.max(1e-5, a.t - b.t); return out.copy(a.p).lerp(b.p, Math.min(1, Math.max(0, u))); } }
    return out.copy(H[H.length - 1].p);
  }
  build(hero, viewer) {
    const L = this.level, k = Math.min(1, Math.max(0, L - 1)); // 0 = sprint, 1 = double sprint
    const S = LIGHTNING.sprint, D = LIGHTNING.double, lerp = (x, y) => x + (y - x) * k;
    const bolts = Math.round(lerp(S.bolts, D.bolts) * Math.min(1, L)), seg = LIGHTNING.seg, w = lerp(S.w, D.w), jit = lerp(S.jit, D.jit), bright = lerp(S.bright, D.bright) * Math.min(1, L);
    const sp = Math.max(1, hero.vel.length()), cam = viewer?.position || _h.set(0, 50, 0);
    hero.rig?.root?.updateMatrixWorld(true);
    const centre = this.histAt(0, _h.clone());
    this.n = 0; this.stats.rise = 0; this.stats.footStart = 0; const gy = hero.pos.y;
    for (let b = 0; b < bolts; b++) {
      const bone = this.anchors.length ? this.anchors[(Math.random() * this.anchors.length) | 0] : null;
      const start = bone ? bone.getWorldPosition(_s) : _s.copy(centre).add(_o.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5));
      const off = _o.copy(start).sub(centre); // keep the limb offset while following the path back
      const len = lerp(S.len0, D.len0) + Math.random() * (lerp(S.len1, D.len1) - lerp(S.len0, D.len0));
      const ageMax = Math.min(LIGHTNING.hist, len / sp);
      let prev = _a.copy(start); this.stats.footStart = Math.max(this.stats.footStart, start.y - gy);
      for (let i = 1; i <= seg; i++) {
        const u = i / seg;
        const p = this.histAt(ageMax * u, _b); p.x += off.x; p.z += off.z; p.y += off.y * (1 - u) + 0.04 + u * 0.1; // starts at the foot, settles onto the path he ran
        if (ageMax < 0.02) p.addScaledVector(_d.copy(hero.vel).normalize(), -len * u); // standing / slow: still trail backwards
        const j = jit * (0.35 + u) ;
        p.x += (Math.random() - 0.5) * 2 * j; p.y += Math.random() * j * 0.9; p.z += (Math.random() - 0.5) * 2 * j; // crackles upward off the ground, never through it
        this.stats.rise = Math.max(this.stats.rise, p.y - gy);
        const fade = (1 - u * 0.75) * (0.6 + Math.random() * 0.4) * bright;
        this.quad(prev, p, cam, w * 3.2 * (1 - u * 0.5), 0.42 * fade, 0.02 * fade, 0.02 * fade); // red glow
        this.quad(prev, p, cam, w * (1 - u * 0.6), 1.0 * fade, 0.32 * fade, 0.28 * fade); // hot core
        if (k > 0.5 && i === 3 && Math.random() < 0.5) { // double sprint: forked branches
          const q = _q.set((Math.random() - 0.5) * 1.2, (Math.random() - 0.3) * 1.0, (Math.random() - 0.5) * 1.2).add(p);
          this.quad(p, q, cam, w * 0.6, 0.9 * fade, 0.12 * fade, 0.1 * fade);
        }
        prev = _a.copy(p);
      }
    }
    for (let i = this.n * 12; i < this.max * 12; i++) this.col[i] = 0;
    this.pa.needsUpdate = true; this.ca.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, this.n * 6); this.stats.segs = this.n;
  }
  quad(a, b, cam, w, r, g, bl) {
    if (this.n >= this.max) return;
    const dir = _d.copy(b).sub(a); const view = _s.copy(cam).sub(a);
    const side = dir.cross(view); const l = side.length(); if (l < 1e-6) return; side.multiplyScalar(w / l);
    const o = this.n * 12, P = this.pos, C = this.col;
    P[o] = a.x + side.x; P[o + 1] = a.y + side.y; P[o + 2] = a.z + side.z;
    P[o + 3] = a.x - side.x; P[o + 4] = a.y - side.y; P[o + 5] = a.z - side.z;
    P[o + 6] = b.x + side.x; P[o + 7] = b.y + side.y; P[o + 8] = b.z + side.z;
    P[o + 9] = b.x - side.x; P[o + 10] = b.y - side.y; P[o + 11] = b.z - side.z;
    for (let v = 0; v < 4; v++) { C[o + v * 3] = r; C[o + v * 3 + 1] = g; C[o + v * 3 + 2] = bl; }
    this.n++;
  }
  dispose() { this.mesh.parent?.remove(this.mesh); this.mesh.geometry.dispose(); this.mat.dispose(); }
}

// ---------- RT: red lightning beam from both palms ----------
// Same beam as Centurion's (combat.eyeBeamStep decides aim / hit / damage); this is only the visual: from each palm a jagged,
// flickering main bolt (glow + white-hot core) plus a thinner wilder strand and an occasional fork, all converging on the
// beam end, with a small starburst where it lands. One additive mesh (one draw call), rebuilt every frame so it flickers.
const _p0 = new THREE.Vector3(), _p1 = new THREE.Vector3(), _u = new THREE.Vector3(), _v = new THREE.Vector3(), _w = new THREE.Vector3(), _dir = new THREE.Vector3(), _sd = new THREE.Vector3(), _vw = new THREE.Vector3();
export class BoltBeam {
  constructor(scene, maxQuad = 200) {
    this.max = maxQuad; this.n = 0; this.stats = { quads: 0, frames: 0 };
    this.pos = new Float32Array(maxQuad * 12); this.col = new Float32Array(maxQuad * 12);
    const idx = new Uint16Array(maxQuad * 6);
    for (let i = 0; i < maxQuad; i++) { const v = i * 4, o = i * 6; idx[o] = v; idx[o + 1] = v + 1; idx[o + 2] = v + 2; idx[o + 3] = v + 2; idx[o + 4] = v + 1; idx[o + 5] = v + 3; }
    const g = new THREE.BufferGeometry();
    this.pa = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage); this.ca = new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.pa); g.setAttribute('color', this.ca); g.setIndex(new THREE.BufferAttribute(idx, 1)); g.setDrawRange(0, 0);
    this.mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false, toneMapped: false });
    this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = 7; this.mesh.name = 'blackFeudBolt'; this.mesh.visible = false;
    scene.add(this.mesh);
  }
  hide() { this.mesh.visible = false; this.n = 0; }
  quad(a, b, cam, w, r, g, bl) {
    if (this.n >= this.max) return;
    const dir = _dir.copy(b).sub(a), view = _vw.copy(cam).sub(a), side = dir.cross(view), l = side.length(); if (l < 1e-6) return; side.multiplyScalar(w / l);
    const o = this.n * 12, P = this.pos, C = this.col;
    P[o] = a.x + side.x; P[o + 1] = a.y + side.y; P[o + 2] = a.z + side.z; P[o + 3] = a.x - side.x; P[o + 4] = a.y - side.y; P[o + 5] = a.z - side.z;
    P[o + 6] = b.x + side.x; P[o + 7] = b.y + side.y; P[o + 8] = b.z + side.z; P[o + 9] = b.x - side.x; P[o + 10] = b.y - side.y; P[o + 11] = b.z - side.z;
    for (let v = 0; v < 4; v++) { C[o + v * 3] = r; C[o + v * 3 + 1] = g; C[o + v * 3 + 2] = bl; }
    this.n++;
  }
  // palms: [Vector3, Vector3]; end: where the beam stops; grow 0..1 (beam length easing in)
  update(palms, end, cam, grow = 1, t = 0) {
    this.n = 0; this.stats.frames++;
    const fl = 0.8 + 0.4 * Math.random();
    for (let h = 0; h < palms.length; h++) {
      const a = palms[h], len = a.distanceTo(end) * grow; if (len < 0.05) continue;
      const dir = _u.copy(end).sub(a).normalize(), perp1 = _v.crossVectors(dir, Math.abs(dir.y) > 0.95 ? _w.set(1, 0, 0) : _w.set(0, 1, 0)).normalize(), perp2 = _w.crossVectors(dir, perp1).normalize();
      const seg = Math.max(6, Math.min(14, Math.round(len / 1.4)));
      for (let strand = 0; strand < 2; strand++) {
        const amp = (strand ? 0.55 : 0.28) * Math.min(1.6, 0.5 + len * 0.05), wid = strand ? 0.5 : 1;
        let prev = _p0.copy(a);
        for (let i = 1; i <= seg; i++) {
          const k = i / seg, env = Math.sin(Math.PI * Math.min(1, k)) * 0.85 + 0.15 * k, j1 = (Math.random() - 0.5) * 2 * amp * env, j2 = (Math.random() - 0.5) * 2 * amp * env;
          _p1.copy(a).addScaledVector(dir, len * k).addScaledVector(perp1, j1).addScaledVector(perp2, j2);
          if (i === seg) _p1.copy(a).addScaledVector(dir, len); // all bolts converge exactly on the target
          this.quad(prev, _p1, cam, (strand ? 0.1 : 0.2) * fl, 0.85 * fl, 0.03, 0.03);        // red glow
          if (!strand) this.quad(prev, _p1, cam, 0.05 * fl, 1.0, 0.62 * fl, 0.58 * fl);       // white-hot core
          if (!strand && i > 2 && i < seg - 1 && Math.random() < 0.22) { // fork
            _sd.copy(_p1).addScaledVector(perp1, (Math.random() - 0.5) * 1.8).addScaledVector(perp2, (Math.random() - 0.5) * 1.8).addScaledVector(dir, 0.6 + Math.random());
            this.quad(_p1, _sd, cam, 0.06, 0.9 * fl, 0.1, 0.08);
          }
          prev = _p0.copy(_p1);
        }
      }
    }
    // starburst at the target
    if (grow > 0.9) for (let i = 0; i < 5; i++) { _sd.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(0.7 + Math.random() * 1.1).add(end); this.quad(end, _sd, cam, 0.07, 1, 0.3 * fl, 0.25 * fl); }
    for (let i = this.n * 12; i < this.max * 12; i++) this.col[i] = 0;
    this.pa.needsUpdate = true; this.ca.needsUpdate = true; this.mesh.geometry.setDrawRange(0, this.n * 6); this.stats.quads = this.n; this.mesh.visible = this.n > 0;
  }
  dispose() { this.mesh.parent?.remove(this.mesh); this.mesh.geometry.dispose(); this.mat.dispose(); }
}
