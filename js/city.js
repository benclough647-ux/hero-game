import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { roadTexture, pavingTexture, grassTexture, countrysideTexture, worldDetail } from './citytex.js';
import { facadeMaterial } from './facade.js';
// Procedural coastal city, GTA-style street detail: textured asphalt with markings/crossings/manholes/drains, raised
// kerbed pavements with paving slabs, buildings with per-face window layouts (glass / concrete / brick / stucco),
// shopfronts + awnings, cornices, parapet walls, rooftop plant rooms / AC units / water tanks / masts, street lamps,
// traffic lights, benches, bins, hydrants and trees. Plain beige sand dunes all around the city and in the old river
// channel (under the bridges). Exposes heightAt(), collide() (both include the dunes) and groundAt() for hero physics. Every collision box top matches the visible surface
// (roof deck, parapet, kerb), so heroes stand exactly on what they see.
export const BLOCK = 80, ROAD = 18, GRID = 40; // 40x40 blocks = 3.2km square
export const HALF = GRID * BLOCK / 2;
export const RIVER_I = 30;
export const RIVER_X0 = -HALF + RIVER_I * BLOCK + ROAD, RIVER_X1 = -HALF + (RIVER_I + 1) * BLOCK;
export const SW = 2.2, KERB = 0.15; // pavement strip inside the road band, kerb height
const SAND_E = 15000; // the terrain reaches the horizon (fog hides the far edge)
export const OUTER_RING = 480; // sparse outer city edge: from the city square out to HALF + OUTER_RING
const GRASS_END = 1150;        // grassy countryside until here (distance outside the city square), mountains beyond

// Outer terrain: one low-poly height grid over everything outside the city square + the river channel (was plain beige
// sand dunes). Layout by distance d outside the city square:
//   d < OUTER_RING      flat at street level: sparse outer city edge (wider roads, fewer / lower buildings)
//   OUTER_RING..~1150   rolling grassy countryside (gentle hills)
//   beyond              mountainous: ridged ranges, terraced cliff bands / escarpments, rocky cliff faces
// groundAt() interpolates the SAME triangles, so feet match the mesh.
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function hash2(ix, iz) { let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) | 0; n = Math.imul(n ^ (n >>> 13), 1274126177); n ^= n >>> 16; return (n >>> 0) / 4294967296; }
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z); let fx = x - ix, fz = z - iz; fx = fx * fx * (3 - 2 * fx); fz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return (a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz;
}
function fbm(x, z) { return 0.55 * vnoise(x, z) + 0.28 * vnoise(x * 2.03 + 5.2, z * 2.03 + 1.3) + 0.17 * vnoise(x * 4.1 + 9.7, z * 4.1 + 4.4); }
function ridged(x, z) { // 0..1, sharp crests
  let s = 0, amp = 0.5, f = 1, norm = 0;
  for (let o = 0; o < 4; o++) { let n = 1 - Math.abs(2 * vnoise(x * f, z * f) - 1); n *= n; s += n * amp; norm += amp; amp *= 0.5; f *= 2.07; }
  return s / norm;
}
// terracing: flat benches separated by steep risers (cliff bands)
function terrace(h, step, riser) { const t = h / step, i = Math.floor(t), f = t - i; return (i + sstep(1 - riser, 1, f)) * step; }
function duneFn(x, z) {
  if (inCity(x, z)) return 0; // river bed inside the city stays flat
  const d = Math.max(Math.abs(x), Math.abs(z)) - HALF; if (d <= OUTER_RING) return 0;
  // countryside: rolling hills, fading in from the outer ring
  const g = sstep(OUTER_RING, OUTER_RING + 260, d);
  let h = g * (1.5 + 13 * fbm(x * 0.0016 + 3.3, z * 0.0016 + 7.7) + 3.5 * fbm(x * 0.0051 + 1.1, z * 0.0051 + 2.9));
  // mountains: the range starts with a cliff escarpment (a steep wall 60-160 m high along a wandering line), then
  // stepped plateaus / cliff bands climbing to ridged peaks
  const wob = 260 * (fbm(x * 0.0009 + 13.1, z * 0.0009 + 4.2) - 0.5) + 70 * (fbm(x * 0.0031 + 1.7, z * 0.0031 + 9.3) - 0.5);
  const e = d + wob; // distance warped so the cliff line wanders in and out
  const m = sstep(GRASS_END, GRASS_END + 70, e);
  if (m > 0) {
    const wx = x + 180 * (fbm(x * 0.0007 + 11, z * 0.0007 + 5) - 0.5), wz = z + 180 * (fbm(x * 0.0007 + 2, z * 0.0007 + 8) - 0.5);
    const rg = ridged(wx * 0.00085, wz * 0.00085);
    const mass = 0.45 + 0.55 * fbm(x * 0.00045 + 21, z * 0.00045 + 13);
    const wall = 70 + 90 * fbm(x * 0.0006 + 51, z * 0.0006 + 27); // escarpment height varies along the line
    let mh = wall + Math.pow(rg, 1.25) * 460 * mass + 30 * fbm(x * 0.0023 + 4, z * 0.0023 + 6);
    // cliff bands above the wall
    const step = 55 + 20 * fbm(x * 0.0009 + 31, z * 0.0009 + 17);
    mh = terrace(mh, step, 0.1);
    const top = sstep(GRASS_END + 70, GRASS_END + 900, e); // ground keeps rising behind the escarpment
    h = h * (1 - m) + m * (mh * (0.8 + 0.2 * top)) + 25 * top * fbm(x * 0.0012 + 7, z * 0.0012 + 2);
  }
  return h;
}
function sandTicks() {
  const t = new Set([RIVER_X0, RIVER_X1, -HALF, HALF]);
  const FINE = HALF + 3600; // 40 m cells out past the mountain belt so cliff edges stay crisp
  for (let v = -FINE; v <= FINE; v += 40) t.add(v);
  for (let v = FINE, st = 52; v < SAND_E; st *= 1.3, v += st) { t.add(Math.min(v, SAND_E)); t.add(-Math.min(v, SAND_E)); }
  t.add(SAND_E); t.add(-SAND_E); return [...t].sort((a, b) => a - b);
}
const inCity = (x, z) => x > -HALF + 1e-3 && x < HALF - 1e-3 && z > -HALF + 1e-3 && z < HALF - 1e-3;
const isRiver = x => x > RIVER_X0 - 1e-3 && x < RIVER_X1 + 1e-3;

function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// quad on y with world-space UVs (u = x/BLOCK) so the street grid lines up anywhere
function landQuad(x0, x1, z0, z1, mat, y = 0) {
  const g = new THREE.BufferGeometry();
  const P = [x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1];
  const U = [(x0 + HALF) / BLOCK, (z0 + HALF) / BLOCK, (x1 + HALF) / BLOCK, (z0 + HALF) / BLOCK, (x1 + HALF) / BLOCK, (z1 + HALF) / BLOCK, (x0 + HALF) / BLOCK, (z1 + HALF) / BLOCK];
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3)); g.setIndex([0, 2, 1, 0, 3, 2]);
  const m = new THREE.Mesh(g, mat); m.receiveShadow = true; return m;
}

// tiny geometry builder for the merged pavement / kerb / grass surfaces (world-space UVs)
class GB {
  constructor(uvScale) { this.p = []; this.n = []; this.u = []; this.i = []; this.s = uvScale; }
  top(x0, x1, z0, z1, y) { if (x1 - x0 < 0.01 || z1 - z0 < 0.01) return; const b = this.p.length / 3, s = this.s;
    this.p.push(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1); this.n.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
    this.u.push(x0 / s, z0 / s, x1 / s, z0 / s, x1 / s, z1 / s, x0 / s, z1 / s); this.i.push(b, b + 2, b + 1, b, b + 3, b + 2); }
  // vertical face along x (nz = +-1) or along z (nx = +-1)
  side(x0, z0, x1, z1, y0, y1, nx, nz) { const b = this.p.length / 3, s = this.s, L = Math.hypot(x1 - x0, z1 - z0) / s;
    this.p.push(x0, y0, z0, x1, y0, z1, x1, y1, z1, x0, y1, z0); for (let k = 0; k < 4; k++) this.n.push(nx, 0, nz);
    this.u.push(0, y0 / s, L, y0 / s, L, y1 / s, 0, y1 / s);
    const flip = (nx * (z1 - z0) - nz * (x1 - x0)) < 0; // keep the face pointing outwards
    if (flip) this.i.push(b, b + 1, b + 2, b, b + 2, b + 3); else this.i.push(b, b + 2, b + 1, b, b + 3, b + 2); }
  ring(ox0, ox1, oz0, oz1, ix0, ix1, iz0, iz1, y) { this.top(ox0, ox1, oz0, iz0, y); this.top(ox0, ox1, iz1, oz1, y); this.top(ox0, ix0, iz0, iz1, y); this.top(ix1, ox1, iz0, iz1, y); }
  mesh(mat) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2)); g.setIndex(this.i); g.computeBoundingSphere(); const m = new THREE.Mesh(g, mat); m.receiveShadow = true; return m; }
}

// merged, vertex-coloured street furniture models (original, built from primitives). Arm / face points +z.
function colored(geo, hex) { const g = geo.index ? geo.toNonIndexed() : geo; const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let k = 0; k < n; k++) c.toArray(a, k * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); if (g.attributes.uv) g.deleteAttribute('uv'); return g; }
function at(geo, x, y, z, rx = 0, ry = 0, rz = 0) { geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz); geo.translate(x, y, z); return geo; }
function furnitureModels() {
  const POLE = 0x2f3437, M = {};
  const cyl = (r0, r1, h, seg = 6) => new THREE.CylinderGeometry(r0, r1, h, seg, 1, true);
  const lens = (w, d) => { const g = new THREE.PlaneGeometry(w, d); return g; };
  M.lamp = mergeGeometries([
    colored(at(cyl(0.07, 0.11, 8), 0, 4, 0), POLE),
    colored(at(cyl(0.16, 0.2, 0.5), 0, 0.25, 0), POLE),
    colored(at(cyl(0.045, 0.045, 2.4, 4), 0, 7.85, 1.15, Math.PI / 2 + 0.12), POLE),
    colored(at(new THREE.BoxGeometry(0.34, 0.14, 0.75), 0, 7.95, 2.35), 0x3a3f43),
    colored(at(lens(0.26, 0.6), 0, 7.875, 2.35, Math.PI / 2), 0xfff4d8),
  ]);
  M.signal = mergeGeometries([
    colored(at(cyl(0.09, 0.12, 6.2), 0, 3.1, 0), 0x2b2e30),
    colored(at(cyl(0.06, 0.07, 5.5, 4), 0, 5.9, 2.75, Math.PI / 2), 0x2b2e30),
    colored(at(new THREE.BoxGeometry(0.38, 1.05, 0.3), 0, 5.35, 4.9), 0x111214),
    colored(at(lens(0.2, 0.2), 0, 5.7, 5.06), 0x5a0c08), colored(at(lens(0.2, 0.2), 0, 5.37, 5.06), 0x4a3405), colored(at(lens(0.2, 0.2), 0, 5.04, 5.06), 0x2bd46a),
    colored(at(new THREE.BoxGeometry(0.34, 0.95, 0.28), 0, 3.0, 0.22), 0x111214),
    colored(at(lens(0.22, 0.22), 0, 2.85, 0.37), 0xd9d6c8),
    colored(at(new THREE.BoxGeometry(0.22, 0.32, 0.18), 0.18, 1.1, 0), 0xd2b23a), // crossing button box
  ]);
  M.bench = mergeGeometries([
    colored(at(new THREE.BoxGeometry(1.8, 0.06, 0.45), 0, 0.45, 0), 0x6d4c33), colored(at(new THREE.BoxGeometry(1.8, 0.4, 0.05), 0, 0.72, -0.22, -0.15), 0x6d4c33),
    ...[-0.8, 0.8].map(x => colored(at(new THREE.BoxGeometry(0.06, 0.45, 0.45), x, 0.225, 0), 0x222426)),
  ]);
  M.bin = mergeGeometries([colored(at(cyl(0.28, 0.25, 0.95, 7), 0, 0.475, 0), 0x1f3a2c), colored(at(new THREE.CylinderGeometry(0.3, 0.3, 0.06, 7, 1), 0, 0.98, 0), 0x1a1c1d)]);
  M.hydrant = mergeGeometries([colored(at(new THREE.CylinderGeometry(0.13, 0.15, 0.7, 8), 0, 0.35, 0), 0xb3241b), colored(at(new THREE.SphereGeometry(0.14, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2), 0, 0.7, 0), 0xb3241b), colored(at(new THREE.CylinderGeometry(0.05, 0.05, 0.38, 6), 0, 0.48, 0, 0, 0, Math.PI / 2), 0xc9c4b8)]);
  M.tank = mergeGeometries([ // NYC-style timber water tank on a steel stand
    ...[[-1.1, -1.1], [1.1, -1.1], [-1.1, 1.1], [1.1, 1.1]].map(([x, z]) => colored(at(new THREE.BoxGeometry(0.2, 2, 0.2), x, 1, z), 0x2c2a28)),
    colored(at(new THREE.BoxGeometry(2.6, 0.15, 2.6), 0, 2.05, 0), 0x2c2a28),
    colored(at(cyl(1.65, 1.65, 3.0, 10), 0, 3.6, 0), 0x6a5240), colored(at(cyl(1.68, 1.68, 0.1, 10), 0, 2.6, 0), 0x2c2a28),
    colored(at(cyl(1.68, 1.68, 0.1, 10), 0, 4.6, 0), 0x2c2a28),
    colored(at(new THREE.ConeGeometry(1.85, 1.0, 10, 1, true), 0, 5.6, 0), 0x4a3d33),
  ]);
  M.mast = mergeGeometries([colored(at(cyl(0.06, 0.18, 1, 5), 0, 0.5, 0), 0x9a9da0), colored(at(cyl(0.4, 0.4, 0.04, 6), 0, 0.7, 0), 0x9a9da0)]);
  M.vent = mergeGeometries([colored(at(cyl(0.22, 0.22, 0.8, 6), 0, 0.4, 0), 0x8b8d8f), colored(at(new THREE.ConeGeometry(0.34, 0.25, 6, 1, true), 0, 0.92, 0), 0x6e7072)]);
  return M;
}

export class City {
  constructor(scene) {
    this.scene = scene; this.blocks = []; this.chunks = []; this.detail = []; this.shadowCasters = []; this.propMeshes = []; this.detailDist = 600;
    const r = rng(1337), r2 = rng(90210);
    const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0); { const ix = box.index.array; box.setIndex([...ix.slice(0, 18), ...ix.slice(24)]); box.clearGroups(); } // no bottom face (never visible)
    const bMat = facadeMaterial();
    const propMat = worldDetail(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 }), { grain: 0.1, grainScale: 3, tone: 0.18, toneScale: 0.4, rough: 0.1 });
    const furnMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.35, side: THREE.DoubleSide });
    const rtex = roadTexture(BLOCK, ROAD, SW);
    const streetMat = worldDetail(new THREE.MeshStandardMaterial({ map: rtex, roughness: 0.88 }), { grain: 0.16, grainScale: 7, tone: 0.1, toneScale: 0.03, rough: 0.12 });
    const paveMat = worldDetail(new THREE.MeshStandardMaterial({ map: pavingTexture(), roughness: 0.85 }), { grain: 0.08, grainScale: 6, tone: 0.14, toneScale: 0.08, rough: 0.1 });
    const kerbMat = worldDetail(new THREE.MeshStandardMaterial({ color: 0xa6a39c, roughness: 0.75 }), { grain: 0.12, grainScale: 8, tone: 0.12, toneScale: 0.2 });
    const gt = grassTexture(); const parkMat = worldDetail(new THREE.MeshStandardMaterial({ map: gt, roughness: 0.95 }), { grain: 0.1, grainScale: 2, tone: 0.25, toneScale: 0.06 });
    this.mats = { bMat, propMat, furnMat, streetMat, paveMat, kerbMat, parkMat };
    // ground textures and how to redraw them (repairTextures: a GPU reset can wipe a GPU-backed canvas)
    this.texRedraw = [[streetMat, () => roadTexture(BLOCK, ROAD, SW)], [paveMat, () => pavingTexture()], [parkMat, () => grassTexture()]];
    // tame the sky IBL on matte city surfaces (it washed everything out light blue); glass keeps more for reflections
    for (const mm of [propMat, streetMat, paveMat, kerbMat, parkMat]) mm.envMapIntensity = 0.5; bMat.envMapIntensity = 0.8; furnMat.envMapIntensity = 0.6;
    // city ground (two sides of the old river channel); everything else is sand
    scene.add(landQuad(-HALF, RIVER_X0, -HALF, HALF, streetMat), landQuad(RIVER_X1, HALF, -HALF, HALF, streetMat));
    this.buildSand(scene);
    this.buildOuterRing(scene);
    this.buildOuterTrees(scene);
    // bridges across the river at every street row
    this.bridges = [];
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x5a5d61, roughness: 0.6, metalness: 0.4 });
    for (let j = 0; j < GRID; j++) {
      const z0 = -HALF + j * BLOCK; this.bridges.push([z0, z0 + ROAD]);
      const deck = landQuad(RIVER_X0, RIVER_X1, z0, z0 + ROAD, streetMat, 0.02); scene.add(deck);
      const under = new THREE.Mesh(new THREE.BoxGeometry(RIVER_X1 - RIVER_X0, 1.6, ROAD), deckMat); under.position.set((RIVER_X0 + RIVER_X1) / 2, -0.8, z0 + ROAD / 2); scene.add(under);
      for (const dz of [0.3, ROAD - 0.3]) { const rail = new THREE.Mesh(new THREE.BoxGeometry(RIVER_X1 - RIVER_X0, 1.1, 0.3), deckMat); rail.position.set((RIVER_X0 + RIVER_X1) / 2, 0.55, z0 + dz); scene.add(rail); }
    }

    const trees = [];
    const CH = 8, DCH = 4; const chunkData = new Map(), detailData = new Map();
    const getChunk = (i, j) => { const key = (i / CH | 0) + ',' + (j / CH | 0); if (!chunkData.has(key)) chunkData.set(key, { list: [], props: [], tanks: [], masts: [], vents: [], ci: i / CH | 0, cj: j / CH | 0 }); return chunkData.get(key); };
    const getDetail = (i, j) => { const key = (i / DCH | 0) + ',' + (j / DCH | 0); if (!detailData.has(key)) detailData.set(key, { lamp: [], signal: [], bench: [], bin: [], hydrant: [], awn: [], ci: i / DCH | 0, cj: j / DCH | 0 }); return detailData.get(key); };
    this.landmarkSpots = [];
    const PAL = [ // per style colour sets
      [0x6f8ea6, 0x5b867f, 0x8f826c, 0x9aa3ab, 0x46607a, 0x7a8f9c], // glass tints
      [0xbdb6a8, 0xa9a69f, 0xd2cab9, 0x939089, 0xc7b99d, 0xe0dbd0], // concrete
      [0x8e4c37, 0x9f5d42, 0x71402f, 0xab7a5c, 0x5e3d32, 0xb38d6c], // brick
      [0xddd1b6, 0xcdbda1, 0xe4dbc8, 0xbcab8f, 0xcbbcab, 0xaab4a9], // stucco
    ];
    const pave = new GB(3), kerb = new GB(1), grass = new GB(6);
    const cellsOf = (b, fn) => { for (let i = Math.floor((b.minX + HALF) / BLOCK); i <= Math.floor((b.maxX + HALF) / BLOCK); i++) for (let j = Math.floor((b.minZ + HALF) / BLOCK); j <= Math.floor((b.maxZ + HALF) / BLOCK); j++) if (i >= 0 && j >= 0 && i < GRID && j < GRID) fn(i, j); };
    const paveBoxes = [];
    const tc = new THREE.Color();

    for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) {
      const x0 = -HALF + i * BLOCK + ROAD, z0 = -HALF + j * BLOCK + ROAD, size = BLOCK - ROAD;
      const blk = { b: [] }; this.blocks.push(blk);
      const cx = x0 + size / 2, cz = z0 + size / 2;
      if (i === RIVER_I) { blk.water = true; continue; }
      // raised pavement slab with granite kerbs around every block (top = KERB, matching its collision box)
      const ox0 = x0 - SW, ox1 = Math.min(x0 + size + SW, HALF), oz0 = z0 - SW, oz1 = Math.min(z0 + size + SW, HALF), K = 0.3;
      paveBoxes.push({ minX: ox0, maxX: ox1, minZ: oz0, maxZ: oz1, top: KERB, pave: true });
      kerb.ring(ox0, ox1, oz0, oz1, ox0 + K, ox1 - K, oz0 + K, oz1 - K, KERB);
      kerb.side(ox0, oz0, ox1, oz0, 0, KERB, 0, -1); kerb.side(ox1, oz1, ox0, oz1, 0, KERB, 0, 1); kerb.side(ox0, oz1, ox0, oz0, 0, KERB, -1, 0); kerb.side(ox1, oz0, ox1, oz1, 0, KERB, 1, 0);
      const D = getDetail(i, j);
      // street furniture along the four kerbs: lamps every ~24 m, traffic signals at the corners, benches / bins / hydrants
      const sides = [ // [start, end, fixed, axis('x' runs along x), yaw so the arm points at the road]
        [ox0, ox1, oz0 + 0.55, 'x', Math.PI], [ox0, ox1, oz1 - 0.55, 'x', 0], [oz0, oz1, ox0 + 0.55, 'z', -Math.PI / 2], [oz0, oz1, ox1 - 0.55, 'z', Math.PI / 2]];
      for (const [a0, a1, f, ax, yaw] of sides) {
        if ((ax === 'x' && f > HALF - 1) || (ax === 'z' && f > HALF - 1)) continue;
        const L = a1 - a0, n = Math.max(1, Math.round((L - 14) / 24));
        for (let k = 0; k <= n; k++) { const s = a0 + 7 + (L - 14) * k / n; D.lamp.push(ax === 'x' ? [s, f, yaw] : [f, s, yaw]); }
        for (let k = 0; k < 3; k++) { const s = a0 + 12 + r2() * (L - 24), pick = r2(), f2 = f + (yaw === Math.PI || yaw === -Math.PI / 2 ? 0.7 : -0.7);
          const list = pick < 0.35 ? D.bench : pick < 0.75 ? D.bin : D.hydrant; const ff = list === D.hydrant ? f : f2;
          list.push(ax === 'x' ? [s, ff, yaw] : [ff, s, yaw]); }
      }
      D.signal.push([ox0 + 0.6, oz0 + 0.6, Math.PI], [ox1 - 0.6, oz0 + 0.6, Math.PI / 2], [ox1 - 0.6, oz1 - 0.6, 0], [ox0 + 0.6, oz1 - 0.6, -Math.PI / 2]);
      // street trees along the north pavement of many blocks
      if (r() < 0.45) for (const tx of [11.5, 18, 37.7, 44.1, 50.5]) trees.push([x0 + tx, z0 - 1.05, 0.8 + r() * 0.3]); // between the lamps
      const d = Math.hypot(i - GRID / 2, j - GRID / 2.6) / (GRID / 2);
      if ((i === 20 && j === 16) || (i === 8 && j === 8) || (i === 34 && j === 12) || (i === 14 && j === 30)) { this.landmarkSpots.push({ i, j, cx, cz, size, blk }); pave.top(ox0 + K, ox1 - K, oz0 + K, oz1 - K, KERB); continue; }
      const waterfront = j === GRID - 1;
      if (waterfront || r() < 0.06 || (i >= 22 && i <= 24 && j >= 4 && j <= 7)) { // park / promenade
        const gx0 = x0 + 1.2, gx1 = x0 + size - 1.2, gz0 = z0 + 1.2, gz1 = Math.min(z0 + size - 1.2, oz1 - K - 0.5);
        pave.ring(ox0 + K, ox1 - K, oz0 + K, oz1 - K, gx0, gx1, gz0, gz1, KERB); grass.top(gx0, gx1, gz0, gz1, KERB);
        const n = waterfront ? 0 : 16;
        for (let t = 0; t < n; t++) trees.push([x0 + 3 + r() * (size - 6), z0 + 3 + r() * (size - 6), 0.8 + r() * 0.7]);
        if (waterfront) for (let t = 0; t < 7; t++) trees.push([x0 + 3 + t * (size - 6) / 6, z0 + size - 6, 1 + r() * 0.2], [x0 + 3 + t * (size - 6) / 6, z0 + 8, 0.9 + r() * 0.2]);
        continue;
      }
      pave.top(ox0 + K, ox1 - K, oz0 + K, oz1 - K, KERB);
      const div = d < 0.4 ? (r() < 0.55 ? 1 : 2) : (r() < 0.35 ? 2 : 3);
      const sub = size / div;
      for (let a = 0; a < div; a++) for (let c = 0; c < div; c++) {
        if (div === 3 && r() < 0.1) continue;
        const inset = 0.5 + r() * 2;
        const w = sub - inset * 2, dd = sub - inset * 2;
        const base = d < 0.3 ? 110 + r() * 260 : d < 0.6 ? 35 + r() * 110 * (1 - d) * 2 : 14 + r() * 32;
        const h = Math.max(8, base * (0.6 + r() * 0.6));
        const bx = x0 + a * sub + sub / 2, bz = z0 + c * sub + sub / 2;
        const p0 = r(), p1 = r(); // (kept so the city layout is identical to before)
        const sr = r2(), style = h > 90 ? (sr < 0.6 ? 0 : 1) : h > 40 ? (sr < 0.3 ? 0 : sr < 0.65 ? 1 : 2) : (sr < 0.5 ? 2 : sr < 0.8 ? 3 : 1);
        const seed = r2(); const col = new THREE.Color(PAL[style][p0 * PAL[style].length | 0]).multiplyScalar(0.85 + p1 * 0.25);
        const ch = getChunk(i, j);
        const tiers = [{ x: bx, z: bz, w, dd, y: 0, h }];
        let top = h, tw = w, td = dd;
        for (let tier = 0; tier < 2 && top > 110 && r() < 0.6; tier++) { // NYC-style setbacks
          const h2 = top * (0.12 + r() * 0.22); tw *= 0.7; td *= 0.7;
          tiers.push({ x: bx, z: bz, w: tw, dd: td, y: top, h: h2 }); top += h2;
        }
        tiers.forEach((t, ti) => {
          const T = t.y + t.h, mnX = t.x - t.w / 2, mxX = t.x + t.w / 2, mnZ = t.z - t.dd / 2, mxZ = t.z + t.dd / 2;
          blk.b.push({ minX: mnX, maxX: mxX, minZ: mnZ, maxZ: mxZ, top: T, bld: true });
          ch.list.push({ bx: t.x, bz: t.z, w: t.w, dd: t.dd, h: t.h, y: t.y, col: ti ? col.clone().multiplyScalar(0.95) : col, style, seed });
          // parapet walls around the roof edge (solid: you can stand on them or step over them)
          const ph = style === 0 ? 1.1 : 0.9, pt = 0.3, pc = style === 0 ? tc.setHex(0x8e959b).clone() : col.clone().lerp(tc.setHex(0xb5b0a6), 0.5).multiplyScalar(0.9);
          for (const [a0, a1, b0, b1] of [[mnX, mxX, mnZ, mnZ + pt], [mnX, mxX, mxZ - pt, mxZ], [mnX, mnX + pt, mnZ + pt, mxZ - pt], [mxX - pt, mxX, mnZ + pt, mxZ - pt]]) {
            blk.b.push({ minX: a0, maxX: a1, minZ: b0, maxZ: b1, top: T + ph }); ch.props.push([(a0 + a1) / 2, T, (b0 + b1) / 2, a1 - a0, ph, b1 - b0, pc]);
          }
          // cornice just under the roof line + a belt course over the shopfronts (masonry styles)
          if (style !== 0) {
            const cc = col.clone().lerp(tc.setHex(0xd8d4cc), 0.55);
            ch.props.push([t.x, T - 1.05, t.z, t.w + 0.5, 0.42, t.dd + 0.5, cc]);
            ch.props.push([t.x, T - 0.63, t.z, t.w + 0.3, 0.12, t.dd + 0.3, cc.clone().multiplyScalar(0.85)]);
            if (ti === 0 && style >= 2) ch.props.push([t.x, 4.75, t.z, t.w + 0.3, 0.28, t.dd + 0.3, cc]);
          } else ch.props.push([t.x, T - 0.75, t.z, t.w + 0.14, 0.6, t.dd + 0.14, tc.setHex(0x6b7278).clone()]); // metal crown band (top stays below the roof deck: no z-fight)
          if (ti !== tiers.length - 1) return;
          // rooftop kit on the top tier: plant room / stair bulkhead, AC units, vents, water tank, masts
          const inner = { x0: mnX + 1.2, x1: mxX - 1.2, z0: mnZ + 1.2, z1: mxZ - 1.2 }, used = [];
          const place = (sx, sz) => { for (let tries = 0; tries < 8; tries++) { const px = inner.x0 + sx / 2 + r2() * Math.max(0, inner.x1 - inner.x0 - sx), pz = inner.z0 + sz / 2 + r2() * Math.max(0, inner.z1 - inner.z0 - sz);
            if (inner.x1 - inner.x0 < sx || inner.z1 - inner.z0 < sz) return null;
            if (!used.some(u => Math.abs(u[0] - px) < (u[2] + sx) / 2 + 0.6 && Math.abs(u[1] - pz) < (u[3] + sz) / 2 + 0.6)) { used.push([px, pz, sx, sz]); return [px, pz]; } } return null; };
          const prc = tc.setHex(style === 0 ? 0x9aa0a4 : 0x9d978d).clone();
          { const sx = Math.min(8, t.w * 0.3), sz = Math.min(6, t.dd * 0.25), hh = 3.2, q = place(sx, sz);
            if (q) { ch.props.push([q[0], T, q[1], sx, hh, sz, prc]); ch.props.push([q[0], T + hh, q[1], sx + 0.3, 0.15, sz + 0.3, prc.clone().multiplyScalar(0.8)]);
              blk.b.push({ minX: q[0] - sx / 2, maxX: q[0] + sx / 2, minZ: q[1] - sz / 2, maxZ: q[1] + sz / 2, top: T + hh + 0.15 }); } }
          const nac = 1 + (r2() * Math.min(5, t.w * t.dd / 120) | 0);
          for (let k = 0; k < nac; k++) { const q = place(1.5, 1.1); if (!q) break; ch.props.push([q[0], T, q[1], 1.5, 0.95, 1.1, tc.setHex(0xb9bcbd).clone().multiplyScalar(0.8 + r2() * 0.25)]);
            blk.b.push({ minX: q[0] - 0.75, maxX: q[0] + 0.75, minZ: q[1] - 0.55, maxZ: q[1] + 0.55, top: T + 0.95 }); }
          for (let k = 0; k < 1 + (r2() < 0.4); k++) { const q = place(0.5, 0.5); if (q) ch.vents.push([q[0], T, q[1]]); }
          if ((style === 2 || style === 3) && T < 75 && r2() < 0.5) { const q = place(3.8, 3.8); if (q) { ch.tanks.push([q[0], T, q[1], r2() * 6.28]); blk.b.push({ minX: q[0] - 1.8, maxX: q[0] + 1.8, minZ: q[1] - 1.8, maxZ: q[1] + 1.8, top: T + 6.1 }); } }
          if (T > 100 && r2() < 0.65) { const q = place(0.6, 0.6); if (q) ch.masts.push([q[0], T, q[1], 8 + r2() * 22]); }
        });
        // awnings over the shopfronts on street-facing sides of low masonry buildings
        if (style >= 2 && h < 60 && r2() < 0.55) {
          const faces = []; if (a === 0) faces.push(['x-']); if (a === div - 1) faces.push(['x+']); if (c === 0) faces.push(['z-']); if (c === div - 1) faces.push(['z+']);
          for (const [fc] of faces) { const fw = fc[0] === 'x' ? dd : w, ns = Math.max(1, Math.floor((fw - 1.2) / 5)), sbw = (fw - 1.2) / ns, acol = new THREE.Color([0x7d1d1a, 0x1d4a2a, 0x23314f, 0x2b2b2b, 0x8a6a2a, 0x5d2440][r2() * 6 | 0]);
            for (let k = 0; k < ns; k++) { if (r2() < 0.3) continue; const u = -fw / 2 + 0.6 + (k + 0.5) * sbw;
              if (fc === 'z-') D.awn.push([bx + u, bz - dd / 2, Math.PI, sbw - 0.5, acol]); else if (fc === 'z+') D.awn.push([bx + u, bz + dd / 2, 0, sbw - 0.5, acol]);
              else if (fc === 'x-') D.awn.push([bx - w / 2, bz + u, -Math.PI / 2, sbw - 0.5, acol]); else D.awn.push([bx + w / 2, bz + u, Math.PI / 2, sbw - 0.5, acol]); } }
        }
      }
    }
    for (const b of paveBoxes) cellsOf(b, (i, j) => this.blocks[i * GRID + j].b.push(b));
    // pavement / kerb / grass surfaces (merged: 3 draw calls for the whole city)
    for (const [gb, mat] of [[pave, paveMat], [kerb, kerbMat], [grass, parkMat]]) scene.add(gb.mesh(mat));

    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), e = new THREE.Euler(), UP = new THREE.Vector3(0, 1, 0);
    const M = furnitureModels(); this.models = M;
    const inst = (geo, mat, list, fn, shadow = true) => { const im = new THREE.InstancedMesh(geo, mat, list.length); list.forEach((o, k) => fn(o, k, im)); im.computeBoundingSphere(); im.castShadow = shadow; im.receiveShadow = true; return im; };
    for (const ch of chunkData.values()) {
      const n = ch.list.length; if (!n) continue;
      const geo = box.clone(); const aB = new Float32Array(n * 2); ch.list.forEach((o, k) => { aB[k * 2] = o.style; aB[k * 2 + 1] = o.seed; });
      geo.setAttribute('aBld', new THREE.InstancedBufferAttribute(aB, 2));
      const im = inst(geo, bMat, ch.list, (o, k, im) => { p.set(o.bx, o.y, o.bz); s.set(o.w, o.h, o.dd); m.compose(p, q.identity(), s); im.setMatrixAt(k, m); im.setColorAt(k, o.col); });
      const props = inst(box, propMat, ch.props, (o, k, im) => { m.compose(p.set(o[0], o[1], o[2]), q.identity(), s.set(o[3], o[4], o[5])); im.setMatrixAt(k, m); im.setColorAt(k, o[6]); });
      const g = new THREE.Group(); g.add(im, props); this.propMeshes.push(props);
      if (ch.tanks.length) g.add(this.prop(inst(M.tank, furnMat, ch.tanks, (o, k, im) => im.setMatrixAt(k, m.compose(p.set(o[0], o[1], o[2]), q.setFromAxisAngle(UP, o[3]), s.set(1, 1, 1))))));
      if (ch.masts.length) g.add(this.prop(inst(M.mast, furnMat, ch.masts, (o, k, im) => im.setMatrixAt(k, m.compose(p.set(o[0], o[1], o[2]), q.identity(), s.set(1, o[3], 1))), false)));
      if (ch.vents.length) g.add(this.prop(inst(M.vent, furnMat, ch.vents, (o, k, im) => im.setMatrixAt(k, m.compose(p.set(o[0], o[1], o[2]), q.identity(), s.set(1, 1, 1))), false)));
      scene.add(g);
      this.chunks.push({ group: g, cx: -HALF + (ch.ci + 0.5) * CH * BLOCK, cz: -HALF + (ch.cj + 0.5) * CH * BLOCK });
    }
    // street-level detail chunks (smaller, culled at a shorter distance)
    const awnGeo = new THREE.BoxGeometry(1, 0.08, 1.3); awnGeo.translate(0, 0, 0.65);
    const awnMat = worldDetail(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 }), { grain: 0.06, grainScale: 4, tone: 0.1, toneScale: 0.5 });
    for (const D of detailData.values()) {
      const g = new THREE.Group(), ry = (o, k, im, y = KERB) => im.setMatrixAt(k, m.compose(p.set(o[0], y, o[1]), q.setFromAxisAngle(UP, o[2]), s.set(1, 1, 1)));
      if (D.lamp.length) g.add(inst(M.lamp, furnMat, D.lamp, ry));
      if (D.signal.length) g.add(inst(M.signal, furnMat, D.signal, ry));
      if (D.bench.length) g.add(inst(M.bench, furnMat, D.bench, ry, false));
      if (D.bin.length) g.add(inst(M.bin, furnMat, D.bin, ry, false));
      if (D.hydrant.length) g.add(inst(M.hydrant, furnMat, D.hydrant, ry, false));
      if (D.awn.length) g.add(inst(awnGeo, awnMat, D.awn, (o, k, im) => { e.set(0.32, o[2], 0, 'YXZ'); q.setFromEuler(e); im.setMatrixAt(k, m.compose(p.set(o[0], 3.3, o[1]), q, s.set(o[3], 1, 1))); im.setColorAt(k, o[4]); }));
      scene.add(g); this.detail.push({ group: g, cx: -HALF + (D.ci + 0.5) * DCH * BLOCK, cz: -HALF + (D.cj + 0.5) * DCH * BLOCK });
    }
    // trees (instanced, clustered jittered canopies with colour variation, standing on the pavement / grass)
    const tg = new THREE.CylinderGeometry(0.14, 0.24, 3.2, 5, 1, true); tg.translate(0, 1.6, 0);
    const blob = (rad, x, y, z, sd, det) => { const b = new THREE.IcosahedronGeometry(rad, det); const a = b.attributes.position; for (let k = 0; k < a.count; k++) { const f = 0.86 + Math.sin(a.getX(k) * 3.1 + a.getZ(k) * 2.3 + sd) * 0.1 + Math.sin(a.getY(k) * 4.7 + sd) * 0.05; a.setXYZ(k, a.getX(k) * f, a.getY(k) * 0.85 * f, a.getZ(k) * f); } b.translate(x, y, z); return b; };
    const cg = mergeGeometries([blob(1.9, 0, 4.8, 0, 0, 1), blob(1.45, 1.1, 4.3, 0.6, 1, 0), blob(1.5, -0.9, 4.5, -0.7, 2, 0)]); cg.computeVertexNormals();
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3626, roughness: 0.9, side: THREE.DoubleSide });
    const leafMat = worldDetail(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, flatShading: true }), { grain: 0.35, grainScale: 3, tone: 0.2, toneScale: 0.5, rough: 0 }); leafMat.envMapIntensity = 0.6;
    const treeChunks = new Map(); this.treeChunks = []; const canopies = [];
    trees.forEach(([x, z, sc]) => { const key = Math.floor((x + HALF) / (DCH * BLOCK)) + ',' + Math.floor((z + HALF) / (DCH * BLOCK)); if (!treeChunks.has(key)) treeChunks.set(key, []);
      q.setFromAxisAngle(UP, r() * 6.28); m.compose(p.set(x, KERB, z), q, s.set(sc, sc * (0.9 + r() * 0.3), sc)); treeChunks.get(key).push([m.clone(), tc.setHSL(0.24 + r() * 0.08, 0.45 + r() * 0.2, 0.2 + r() * 0.1).clone(), x, z]); });
    for (const list of treeChunks.values()) {
      const ti = new THREE.InstancedMesh(tg, trunkMat, list.length), ci = new THREE.InstancedMesh(cg, leafMat, list.length);
      list.forEach(([mm, cc], k) => { ti.setMatrixAt(k, mm); ci.setMatrixAt(k, mm); ci.setColorAt(k, cc); });
      ti.computeBoundingSphere(); ci.computeBoundingSphere(); ti.castShadow = true; ci.castShadow = true; ci.receiveShadow = true;
      const g = new THREE.Group(); g.add(ti, ci); scene.add(g); canopies.push(ci);
      const cx = list.reduce((a, t) => a + t[2], 0) / list.length, cz = list.reduce((a, t) => a + t[3], 0) / list.length;
      this.treeChunks.push({ group: g, cx, cz });
    }
    this.treeMesh = { set castShadow(v) { for (const c of canopies) c.castShadow = v; } };
    this.buildLandmarks();
  }
  prop(mesh) { this.propMeshes.push(mesh); return mesh; }
  // Sparse outer city edge: a ring OUTER_RING m deep around the city square. The city's own street lines continue out as
  // wider roads (every second cross street is dropped, so blocks are bigger), with fewer, lower buildings (1-3 storeys,
  // brick / stucco / concrete) set in grass, plus scattered trees. Flat ground (terrain height 0), buildings get collision
  // boxes in this.outerCells (looked up by boxesNear outside the city grid).
  buildOuterRing(scene) {
    const R = OUTER_RING, RO = HALF + R, RW = 28, HR = RW / 2, r = rng(4242), grp = new THREE.Group(); grp.name = 'outerRing';
    this.outerCells = new Map();
    const addBox = b => { for (let i = Math.floor((b.minX + HALF) / BLOCK) - 1; i <= Math.floor((b.maxX + HALF) / BLOCK) + 1; i++) for (let j = Math.floor((b.minZ + HALF) / BLOCK) - 1; j <= Math.floor((b.maxZ + HALF) / BLOCK) + 1; j++) {
      const key = i + ',' + j; if (!this.outerCells.has(key)) this.outerCells.set(key, []); this.outerCells.get(key).push(b); } };
    // road strips (merged, one draw call): asphalt with a dashed centre line, drawn into a small canvas texture
    const rc = document.createElement('canvas'); rc.width = 64; rc.height = 256; const rg = rc.getContext('2d', { willReadFrequently: true });
    rg.fillStyle = '#3d3e40'; rg.fillRect(0, 0, 64, 256);
    for (let k = 0; k < 900; k++) { const v = 50 + (r() * 30 | 0); rg.fillStyle = 'rgba(' + v + ',' + v + ',' + v + ',.5)'; rg.fillRect(r() * 64, r() * 256, 1, 1); }
    rg.fillStyle = '#b9b6aa'; rg.fillRect(0, 0, 3, 256); rg.fillRect(61, 0, 3, 256); // edge lines
    rg.fillStyle = '#d8d4c4'; for (let y = 0; y < 256; y += 64) rg.fillRect(30, y + 10, 4, 36); // centre dashes
    const rtex = new THREE.CanvasTexture(rc); rtex.wrapS = rtex.wrapT = THREE.RepeatWrapping; rtex.colorSpace = THREE.SRGBColorSpace; rtex.anisotropy = 8;
    const roadMat = worldDetail(new THREE.MeshStandardMaterial({ map: rtex, roughness: 0.9 }), { grain: 0.14, grainScale: 7, tone: 0.1, toneScale: 0.03 }); roadMat.envMapIntensity = 0.5;
    const P = [], U = [], I = [];
    // strip from a0..a1 along axis, centred at c across, u across the width, v along (dash period 24 m)
    const strip = (axis, c, a0, a1) => { if (a1 - a0 < 1) return; const b = P.length / 3, w0 = c - HR, w1 = c + HR, v0 = a0 / 24, v1 = a1 / 24;
      if (axis === 'z') { P.push(w0, 0.03, a0, w1, 0.03, a0, w1, 0.03, a1, w0, 0.03, a1); } else { P.push(a0, 0.03, w1, a0, 0.03, w0, a1, 0.03, w0, a1, 0.03, w1); }
      U.push(0, v0, 1, v0, 1, v1, 0, v1); I.push(b, b + 2, b + 1, b, b + 3, b + 2); };
    const centres = []; for (let i = 0; i <= GRID; i += 2) centres.push(-HALF + i * BLOCK + ROAD / 2); // every second street
    const cross = k => k % 2 === 0; // keep every second cross street
    // roads running outward (perpendicular to each city side)
    for (const c of centres) {
      strip('z', c, HALF, RO); strip('z', c, -RO, -HALF); strip('x', c, HALF, RO); strip('x', c, -RO, -HALF); }
    // cross streets parallel to each side, plus the ring road at the outer edge of the ring; corners get the full grid
    for (let k = 0; k * BLOCK <= R + 1; k++) { if (k > 0 && !cross(k) && k * BLOCK < R - 1) continue; const off = Math.min(k * BLOCK + ROAD / 2, R - HR);
      for (const s of [1, -1]) { strip('x', s * (HALF + off), -RO, RO); strip('z', s * (HALF + off), -RO, RO); } }
    // corner infill: continue the outward roads through the corners
    const rg2 = new THREE.BufferGeometry(); rg2.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); rg2.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2)); rg2.setIndex(I); rg2.computeVertexNormals();
    grp.add(new THREE.Mesh(rg2, roadMat));
    // lots between roads
    const lines = []; // road bands along one axis as [lo, hi] sorted, covering the ring
    for (const c of centres) lines.push(c);
    const bands = arr => arr.map(c => [c - HR, c + HR]).sort((a, b) => a[0] - b[0]);
    const lotsBetween = bands => { const out = []; for (let k = 0; k < bands.length - 1; k++) if (bands[k + 1][0] - bands[k][1] > 20) out.push([bands[k][1], bands[k + 1][0]]); return out; };
    const outBands = []; for (let k = 0; k * BLOCK <= R + 1; k++) { if (k > 0 && !cross(k) && k * BLOCK < R - 1) continue; outBands.push(Math.min(k * BLOCK + ROAD / 2, R - HR)); }
    const lots = [];
    const inRoad = (x, z) => false;
    for (const s of [1, -1]) {
      // north / south bands: |z| in [HALF, RO], |x| <= HALF
      { const zb = bands(outBands.map(o => s * (HALF + o))); const zl = lotsBetween(zb); const xl = lotsBetween(bands(centres));
        for (const [z0, z1] of zl) for (const [x0, x1] of xl) lots.push([x0, x1, z0, z1]); }
      // east / west bands
      { const xb = bands(outBands.map(o => s * (HALF + o))); const xl = lotsBetween(xb); const zl = lotsBetween(bands(centres));
        for (const [x0, x1] of xl) for (const [z0, z1] of zl) lots.push([x0, x1, z0, z1]); }
    }
    // corners
    for (const sx of [1, -1]) for (const sz of [1, -1]) { const xl = lotsBetween(bands(outBands.map(o => sx * (HALF + o)))); const zl = lotsBetween(bands(outBands.map(o => sz * (HALF + o))));
      for (const [x0, x1] of xl) for (const [z0, z1] of zl) lots.push([x0, x1, z0, z1]); }
    const PAL = [[0xbdb6a8, 0xa9a69f, 0xd2cab9], [0x8e4c37, 0x9f5d42, 0xab7a5c, 0xb38d6c], [0xddd1b6, 0xcdbda1, 0xe4dbc8, 0xbcab8f]];
    const blds = [], trees = [];
    for (const [x0, x1, z0, z1] of lots) {
      const lw = x1 - x0, ld = z1 - z0, n = r() < 0.42 ? 0 : r() < 0.7 ? 1 : 2;
      const placed = [];
      for (let b = 0; b < n; b++) {
        const w = Math.min(lw - 8, 14 + r() * 18), dd = Math.min(ld - 8, 12 + r() * 16); if (w < 8 || dd < 8) continue;
        const bx = x0 + 4 + w / 2 + r() * Math.max(0, lw - 8 - w), bz = z0 + 4 + dd / 2 + r() * Math.max(0, ld - 8 - dd);
        if (placed.some(p => Math.abs(p[0] - bx) < (p[2] + w) / 2 + 4 && Math.abs(p[1] - bz) < (p[3] + dd) / 2 + 4)) continue;
        placed.push([bx, bz, w, dd]);
        const storeys = 1 + (r() * 3 | 0), h = 3.6 * storeys + 0.8, ps = r(), style = ps < 0.45 ? 2 : ps < 0.8 ? 3 : 1, pal = PAL[style - 1];
        blds.push({ bx, bz, w, dd, h, style, seed: r(), col: new THREE.Color(pal[r() * pal.length | 0]).multiplyScalar(0.85 + r() * 0.25) });
        addBox({ minX: bx - w / 2, maxX: bx + w / 2, minZ: bz - dd / 2, maxZ: bz + dd / 2, top: h, bld: true });
      }
      const nt = 1 + (r() * 4 | 0);
      for (let t = 0; t < nt; t++) { const tx = x0 + 2 + r() * (lw - 4), tz = z0 + 2 + r() * (ld - 4);
        if (placed.some(p => Math.abs(p[0] - tx) < p[2] / 2 + 2.5 && Math.abs(p[1] - tz) < p[3] / 2 + 2.5)) continue; trees.push([tx, tz, 0.8 + r() * 0.5]); }
    }
    if (blds.length) {
      const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0); { const ix = box.index.array; box.setIndex([...ix.slice(0, 18), ...ix.slice(24)]); box.clearGroups(); }
      const aB = new Float32Array(blds.length * 2); blds.forEach((o, k) => { aB[k * 2] = o.style; aB[k * 2 + 1] = o.seed; });
      box.setAttribute('aBld', new THREE.InstancedBufferAttribute(aB, 2));
      const im = new THREE.InstancedMesh(box, this.mats.bMat, blds.length), m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
      blds.forEach((o, k) => { im.setMatrixAt(k, m.compose(p.set(o.bx, 0, o.bz), q.identity(), s.set(o.w, o.h, o.dd))); im.setColorAt(k, o.col); });
      im.computeBoundingSphere(); grp.add(im);
    }
    this.outerTrees = trees;
    scene.add(grp); this.outerGroup = grp; this.outerStats = { lots: lots.length, blds: blds.length };
  }
  // scattered low-poly trees: in the grassy lots of the outer ring and across the countryside (none on steep ground or cliffs).
  // Two instanced draw calls (trunks + canopies).
  buildOuterTrees(scene) {
    const r = rng(777), list = (this.outerTrees || []).map(([x, z, s]) => [x, z, s]);
    const slopeAt = (x, z) => Math.hypot(this.groundAt(x + 12, z) - this.groundAt(x - 12, z), this.groundAt(x, z + 12) - this.groundAt(x, z - 12)) / 24;
    const R1 = HALF + OUTER_RING + 60;
    for (let k = 0; k < 9000 && list.length < 1500; k++) {
      const x = (r() * 2 - 1) * (HALF + 2300), z = (r() * 2 - 1) * (HALF + 2300);
      const d = Math.max(Math.abs(x), Math.abs(z)) - HALF; if (d < OUTER_RING + 10) continue;
      const h = this.groundAt(x, z); if (h > 120 || slopeAt(x, z) > 0.32) continue;
      // clumps: thin out with a noise mask so trees form copses and hedgerow-like groups
      if (fbm(x * 0.0025 + 3, z * 0.0025 + 8) < 0.5 && r() < 0.8) continue;
      list.push([x, z, 1.6 + r() * 1.2]);
    }
    if (!list.length) return;
    const tg = new THREE.CylinderGeometry(0.16, 0.28, 3.4, 5, 1, true); tg.translate(0, 1.7, 0);
    const blob = (rad, x, y, z, sd) => { const b = new THREE.IcosahedronGeometry(rad, 0); const a = b.attributes.position; for (let k = 0; k < a.count; k++) { const f = 0.85 + Math.sin(a.getX(k) * 3.1 + a.getZ(k) * 2.3 + sd) * 0.12; a.setXYZ(k, a.getX(k) * f, a.getY(k) * 0.9 * f, a.getZ(k) * f); } b.translate(x, y, z); return b; };
    const cg = mergeGeometries([blob(2.3, 0, 5.2, 0, 0), blob(1.7, 1.3, 4.4, 0.7, 1), blob(1.8, -1.1, 4.6, -0.8, 2)]); cg.computeVertexNormals();
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3626, roughness: 0.9, side: THREE.DoubleSide });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true }); leafMat.envMapIntensity = 0.5;
    const ti = new THREE.InstancedMesh(tg, trunkMat, list.length), ci = new THREE.InstancedMesh(cg, leafMat, list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0), col = new THREE.Color();
    list.forEach(([x, z, sc], k) => { const y = Math.max(0, this.groundAt(x, z) - 0.05); q.setFromAxisAngle(UP, r() * 6.28); m.compose(p.set(x, y, z), q, s.set(sc, sc * (0.9 + r() * 0.35), sc));
      ti.setMatrixAt(k, m); ci.setMatrixAt(k, m); ci.setColorAt(k, col.setHSL(0.26 + r() * 0.06, 0.45 + r() * 0.15, 0.13 + r() * 0.06)); });
    ti.computeBoundingSphere(); ci.computeBoundingSphere(); ti.name = 'outerTreeTrunks'; ci.name = 'outerTreeCanopies';
    scene.add(ti, ci); this.outerTreeMeshes = [ti, ci]; this.outerTreeCount = list.length;
  }
  buildSand(scene) {
    const xs = sandTicks(), zs = xs, nx = xs.length, nz = zs.length, H = new Float32Array(nx * nz);
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) H[i * nz + j] = duneFn(xs[i], zs[j]);
    this.sand = { xs, zs, H, nz };
    const keep = (i, j) => { const cx = (xs[i] + xs[i + 1]) / 2, cz = (zs[j] + zs[j + 1]) / 2; return !inCity(cx, cz) || isRiver(cx); };
    const P = new Float32Array(nx * nz * 3), UV = new Float32Array(nx * nz * 2), COL = new Float32Array(nx * nz * 3);
    const TILE = 28; // metres per texture tile
    const cGrass = new THREE.Color(0x5d8a34), cDry = new THREE.Color(0xa89a52), cEarth = new THREE.Color(0x7d6440), cRock = new THREE.Color(0x7a7166), cRockDk = new THREE.Color(0x554e46), cHigh = new THREE.Color(0x9c968c), cBed = new THREE.Color(0x8a7656);
    const tmp = new THREE.Color(), tmp2 = new THREE.Color();
    const Hat = (i, j) => H[Math.min(nx - 1, Math.max(0, i)) * nz + Math.min(nz - 1, Math.max(0, j))];
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const k = i * nz + j, x = xs[i], z = zs[j], h = H[k];
      P[k * 3] = x; P[k * 3 + 1] = h - 0.02; P[k * 3 + 2] = z;
      UV[k * 2] = x / TILE; UV[k * 2 + 1] = z / TILE;
      // slope from neighbouring grid heights
      const sx = (Hat(i + 1, j) - Hat(i - 1, j)) / Math.max(1, xs[Math.min(nx - 1, i + 1)] - xs[Math.max(0, i - 1)]);
      const sz = (Hat(i, j + 1) - Hat(i, j - 1)) / Math.max(1, zs[Math.min(nz - 1, j + 1)] - zs[Math.max(0, j - 1)]);
      const slope = Math.hypot(sx, sz);
      const d = Math.max(Math.abs(x), Math.abs(z)) - HALF;
      // field variation: patches of lush grass, dry grass and earth
      const f1 = fbm(x * 0.0021 + 40, z * 0.0021 + 3), f2 = fbm(x * 0.0067 + 8, z * 0.0067 + 19);
      tmp.copy(cGrass).lerp(cDry, sstep(0.5, 0.72, f1) * 0.8).lerp(cEarth, sstep(0.62, 0.8, f2) * 0.55);
      const mtn = sstep(GRASS_END - 100, GRASS_END + 500, d);
      tmp.lerp(tmp2.copy(cGrass).lerp(cDry, 0.35), mtn * 0.5); // mountain meadows a bit drier / duller
      // rock on steep faces and on high ground
      const rock = Math.max(sstep(0.5, 0.95, slope), sstep(170, 360, h) * 0.55 * mtn);
      tmp2.copy(cRock).lerp(cRockDk, sstep(0.9, 1.8, slope)).lerp(cHigh, sstep(260, 420, h) * 0.6);
      tmp.lerp(tmp2, Math.min(1, rock));
      if (inCity(x, z) && isRiver(x)) tmp.copy(cBed).lerp(cEarth, fbm(x * 0.02, z * 0.02) * 0.6); // pebble / earth bed under the bridges
      const v = 0.9 + 0.2 * fbm(x * 0.013 + 2, z * 0.013 + 9); // small brightness variation
      COL[k * 3] = tmp.r * v; COL[k * 3 + 1] = tmp.g * v; COL[k * 3 + 2] = tmp.b * v;
    }
    const I = []; for (let i = 0; i < nx - 1; i++) for (let j = 0; j < nz - 1; j++) if (keep(i, j)) { const a = i * nz + j, b = (i + 1) * nz + j; I.push(a, a + 1, b + 1, a, b + 1, b); } // split a -> b+1 (matches groundAt)
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.BufferAttribute(UV, 2)); g.setAttribute('color', new THREE.BufferAttribute(COL, 3));
    g.setIndex(I); g.computeVertexNormals(); g.computeBoundingSphere();
    const ct = countrysideTexture();
    const mat = new THREE.MeshStandardMaterial({ map: ct, vertexColors: true, roughness: 1, metalness: 0 }); mat.envMapIntensity = 0.5;
    this.texRedraw.push([mat, () => countrysideTexture()]);
    const m = new THREE.Mesh(g, mat); m.name = 'sandDunes'; scene.add(m); this.sandMesh = m;
  }
  // sand surface height (0 inside the city / on the old river bed); same triangles as the mesh
  // after a WebGL context restore: any ground canvas that came back blank (all transparent) is redrawn before re-upload
  repairTextures() { let n = 0;
    for (const [m, make] of this.texRedraw) { const c = m.map?.image; if (!c?.getContext) continue;
      const px = c.getContext('2d', { willReadFrequently: true }).getImageData(c.width >> 1, c.height >> 1, 1, 1).data;
      if (px[3] === 0) { const fresh = make(); m.map.image = fresh.image; m.map.needsUpdate = true; fresh.dispose(); n++; } }
    return n; }
  groundAt(x, z) {
    const S = this.sand; if (!S || (inCity(x, z) && !isRiver(x))) return 0;
    const { xs, zs, H, nz } = S, find = (a, v) => { let lo = 0, hi = a.length - 2; if (v <= a[0]) return 0; if (v >= a[hi + 1]) return hi; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a[m] <= v) lo = m; else hi = m - 1; } return lo; };
    const i = find(xs, x), j = find(zs, z), u = Math.min(1, Math.max(0, (x - xs[i]) / (xs[i + 1] - xs[i]))), v = Math.min(1, Math.max(0, (z - zs[j]) / (zs[j + 1] - zs[j])));
    const h00 = H[i * nz + j], h01 = H[i * nz + j + 1], h10 = H[(i + 1) * nz + j], h11 = H[(i + 1) * nz + j + 1];
    return u >= v ? h00 + (h10 - h00) * u + (h11 - h10) * v : h00 + (h01 - h00) * v + (h11 - h01) * u; // triangles (a, b, b+1) / (a, a+1, b+1)
  }
  buildLandmarks() {
    const S = this.landmarkSpots, sc = this.scene;
    const add = (mesh, spot, coll) => { mesh.traverse(o => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; } }); sc.add(mesh); if (coll) for (const c of [].concat(coll)) spot.blk.b.push(c); };
    const sq = (o, h, top) => ({ minX: o.cx - h, maxX: o.cx + h, minZ: o.cz - h, maxZ: o.cz + h, top });
    const glass = new THREE.MeshStandardMaterial({ color: 0x8fa6b8, metalness: 0.95, roughness: 0.06 });
    // 1. Central spire tower (tallest): tapered octagon, collision follows the taper (top = visible roof)
    { const o = S[0], g = new THREE.Group();
      const t1 = new THREE.Mesh(new THREE.CylinderGeometry(14, 22, 420, 8), glass); t1.position.y = 210;
      const t2 = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 4, 120, 6), new THREE.MeshStandardMaterial({ color: 0xdddddd, metalness: 1, roughness: 0.3 })); t2.position.y = 480;
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(2, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.6, 0.3) })); beacon.position.y = 542;
      g.add(t1, t2, beacon); g.position.set(o.cx, 0, o.cz);
      const ap = y => (22 - 8 * y / 420) * Math.cos(Math.PI / 8); // octagon apothem at height y
      add(g, o, [sq(o, ap(105), 105), sq(o, ap(210), 210), sq(o, ap(315), 315), sq(o, ap(420), 420)]); }
    { const o = S[1]; const st = new THREE.Mesh(new THREE.CylinderGeometry(30, 26, 22, 48, 1, true), new THREE.MeshStandardMaterial({ color: 0xd8d8d8, roughness: 0.5, side: THREE.DoubleSide }));
      st.position.set(o.cx, 11, o.cz); add(st, o);
      const field = new THREE.Mesh(new THREE.CircleGeometry(26, 32), new THREE.MeshStandardMaterial({ color: 0x3a8a3a, roughness: 0.9 })); field.rotation.x = -Math.PI / 2; field.position.set(o.cx, 0.2, o.cz); field.receiveShadow = true; sc.add(field); }
    // 3. golden dome: stacked collision rings that hug the hemisphere (was one flat box 2 m below the top)
    { const o = S[2], R = 28; const d = new THREE.Mesh(new THREE.SphereGeometry(R, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xc9a24a, metalness: 1, roughness: 0.3 }));
      d.position.set(o.cx, 0, o.cz); const rings = [];
      for (let y = 2; y <= R; y += 2) rings.push(sq(o, Math.sqrt(Math.max(0, R * R - y * y)) * 0.8, Math.min(y, R)));
      add(d, o, rings); }
    { const o = S[3]; const mat = new THREE.MeshStandardMaterial({ color: 0x2a3644, metalness: 0.9, roughness: 0.1 });
      for (const dx of [-15, 15]) { const t = new THREE.Mesh(new THREE.BoxGeometry(18, 300, 18), mat); t.position.set(o.cx + dx, 150, o.cz); add(t, o, { minX: o.cx + dx - 9, maxX: o.cx + dx + 9, minZ: o.cz - 9, maxZ: o.cz + 9, top: 300 }); }
      const br = new THREE.Mesh(new THREE.BoxGeometry(12, 6, 6), mat); br.position.set(o.cx, 200, o.cz); add(br, o); }
  }
  blockAt(x, z) { const i = Math.floor((x + HALF) / BLOCK), j = Math.floor((z + HALF) / BLOCK); if (i < 0 || j < 0 || i >= GRID || j >= GRID) return null; return this.blocks[i * GRID + j]; }
  boxesNear(x, z) { const blk = this.blockAt(x, z); if (blk) return blk.b;
    if (this.outerCells) { const l = this.outerCells.get(Math.floor((x + HALF) / BLOCK) + ',' + Math.floor((z + HALF) / BLOCK)); if (l) return l; }
    return []; }
  heightAt(x, z, r = 0) {
    let h = this.groundAt(x, z);
    for (const b of this.boxesNear(x, z)) if (x > b.minX - r && x < b.maxX + r && z > b.minZ - r && z < b.maxZ + r) h = Math.max(h, b.top);
    return h;
  }
  collide(pos, vel, r) {
    let floor = this.groundAt(pos.x, pos.z);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const bs = this.boxesNear(pos.x + dx * BLOCK * 0.5, pos.z + dz * BLOCK * 0.5);
      for (const b of bs) {
        if (pos.x < b.minX - r || pos.x > b.maxX + r || pos.z < b.minZ - r || pos.z > b.maxZ + r) continue;
        if (pos.y >= b.top - 1.2) { floor = Math.max(floor, b.top); continue; }
        const px1 = pos.x - (b.minX - r), px2 = (b.maxX + r) - pos.x, pz1 = pos.z - (b.minZ - r), pz2 = (b.maxZ + r) - pos.z;
        const mn = Math.min(px1, px2, pz1, pz2);
        if (mn === px1) { pos.x = b.minX - r; if (vel.x > 0) vel.x = 0; }
        else if (mn === px2) { pos.x = b.maxX + r; if (vel.x < 0) vel.x = 0; }
        else if (mn === pz1) { pos.z = b.minZ - r; if (vel.z > 0) vel.z = 0; }
        else { pos.z = b.maxZ + r; if (vel.z < 0) vel.z = 0; }
      }
    }
    const lim = HALF + 2500;
    if (Math.abs(pos.x) > lim) { pos.x = Math.sign(pos.x) * lim; if (vel.x * pos.x > 0) vel.x = 0; }
    if (Math.abs(pos.z) > lim) { pos.z = Math.sign(pos.z) * lim; if (vel.z * pos.z > 0) vel.z = 0; }
    return floor;
  }
  update(camPos, viewDist) {
    for (const c of this.chunks) c.group.visible = Math.hypot(c.cx - camPos.x, c.cz - camPos.z) < viewDist + 460;
    const dd = Math.min(viewDist, this.detailDist) + 230;
    for (const c of this.detail) c.group.visible = Math.hypot(c.cx - camPos.x, c.cz - camPos.z) < dd;
    const td = viewDist * 0.7 + 230; for (const c of this.treeChunks) c.group.visible = Math.hypot(c.cx - camPos.x, c.cz - camPos.z) < td;
  }
}
