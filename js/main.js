import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Input } from './input.js';
import { City, BLOCK, HALF, GRID } from './city.js';
import { World } from './world.js';
import { Traffic } from './traffic.js';
import { Hero, preloadHeroModels, HERO_DEFS } from './heroes.js';
import { cloneSkinnedGltf, applyVillainCLook, collectAssets, thrugSharedAssets, thrugKitStats } from './villainc.js';
import { applyBlackFeudLook } from './blackfeud.js';
import { unlockAudio, setWorldRate, setWorldSfx, slowmoSound } from './audio.js';
for (const ev of ['pointerdown', 'keydown', 'touchstart']) addEventListener(ev, unlockAudio, { passive: true });
import { Effects } from './effects.js';
import { ThirdPersonCamera } from './camera.js';
import { HUD } from './hud.js';
import { Compass } from './compass.js';
import { QualityManager } from './quality.js';
import { Combat, DODGE } from './combat.js';
import { AllyToss, ALLY_TOSS } from './allytoss.js';
import { Diag, estimateTextureMemory } from './diag.js';
import { verifyCanvasTextures, restamp } from './texguard.js';

const diag = new Diag();
// The renderer can be rebuilt at runtime (hardRebuild below) if the WebGL context is lost and never comes back, so it is a let.
function makeRenderer() {
  const r = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: /shot/.test(location.search) });
  r.setSize(innerWidth, innerHeight);
  r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 0.75;
  r.shadowMap.enabled = false; // no shadow maps at all (Xbox performance); lighting is sun + hemisphere + sky IBL
  r.debug.onShaderError = (gl, program, vs, fs) => diag.error('shader compile/link failed');
  return r;
}
let renderer = makeRenderer();
document.body.prepend(renderer.domElement);

// GPU profile. Xbox Edge (and weak-GPU Edge) runs out of GPU memory with the full hero texture set + HDR targets: the WebGL
// context is lost (white / blank screen, typically on a hero swap when the other hero's 2048 maps upload) and comes back
// with no IBL (everything dark). Safe profile: textures capped at 1024, pixel ratio <= 1, lighter targets, same tone mapping.
const gpuProfile = (() => {
  const gl = renderer.getContext(), ua = navigator.userAgent, qs = new URLSearchParams(location.search);
  const dbg = gl.getExtension('WEBGL_debug_renderer_info'), gpu = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;
  const halfFloatRT = renderer.capabilities.isWebGL2 ? !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')) : !!gl.getExtension('EXT_color_buffer_half_float');
  const xbox = /Xbox/i.test(ua), edge = /\bEdg(e|A|iOS)?\//.test(ua);
  const weak = maxTex < 8192 || !halfFloatRT || /llvmpipe|Basic Render/i.test(gpu);
  const safe = qs.has('nosafe') ? false : qs.has('safe') || xbox || (edge && weak);
  return { safe, xbox, edge, gpu, maxTex, halfFloatRT, texCap: safe ? 1024 : Math.min(4096, maxTex) };
})();
const _capped = new WeakMap(); // texture -> cap it was last checked against
function capCompressed(t, cap) { // KTX2 texture: drop the top mip levels until it is <= cap px (the file ships every mip level); no re-encode, no canvas
  const mm = t.mipmaps; if (!mm || mm.length < 2) return;
  let drop = 0; while (drop < mm.length - 1 && Math.max(mm[drop].width, mm[drop].height) > cap) drop++;
  if (!drop) return;
  t.dispose(); t.mipmaps = mm.slice(drop); t.image = { width: t.mipmaps[0].width, height: t.mipmaps[0].height }; t.needsUpdate = true;
}
function capTexture(t, cap) { // downscale an image texture to <= cap px (keeps aspect); safe before or after upload
  if (t?.isCompressedTexture) { const prev = _capped.get(t); if (prev === undefined || prev > cap) { _capped.set(t, cap); capCompressed(t, cap); } return; }
  if (!t || _capped.get(t) <= cap || t.isRenderTargetTexture || t.isDataTexture || t.isCompressedTexture || t.isCubeTexture) return;
  const im = t.image, w = im?.width, h = im?.height; _capped.set(t, cap);
  if (!w || !h || (w <= cap && h <= cap)) return;
  try {
    const s = cap / Math.max(w, h), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
    c.getContext('2d', { willReadFrequently: true }).drawImage(im, 0, 0, c.width, c.height); t.dispose(); t.image = c; t.needsUpdate = true; restamp(t); im.close?.();
  } catch (e) { console.warn('texture cap failed', e); }
}
const TEX_KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap', 'lightMap'];
function eachTexture(root, fn) { root.traverse(o => { const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : []; for (const m of ms) { for (const k of TEX_KEYS) if (m[k]) fn(m[k], m); if (m.uniforms) for (const u of Object.values(m.uniforms)) if (u?.value?.isTexture) fn(u.value, m); } }); }

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.25, 9000);
const world = new World(scene, renderer);
const city = new City(scene);
const traffic = new Traffic(scene);
const fx = new Effects(scene);
// the player's two heroes (Y swaps; the one you're not using is off-stage) + the two computer-controlled villains
const heroes = [new Hero('tiger', scene, fx), new Hero('centurion', scene, fx)];
const villains = [new Hero('villainA', scene, fx), new Hero('villainB', scene, fx)];
const everyone = [...heroes, ...villains];
Hero.viewer = camera; // used for the rigged models' LOD switch
fx.viewer = camera; fx.destruction.cityRef = city; // sonic-boom vapour cone fades when the camera is inside it
let idx = 0; for (const h of everyone) h.setVisible(false);
heroes[0].pos.set(-HALF + 20 * BLOCK + 9, 0, -HALF + 22 * BLOCK + 9); heroes[1].pos.copy(heroes[0].pos);
villains[0].pos.set(-HALF + 20 * BLOCK + 9 + 40, 0, -HALF + 22 * BLOCK + 9 - 8); villains[0].yaw = -Math.PI / 2;
villains[1].pos.set(-HALF + 20 * BLOCK + 9 + 40, 0, -HALF + 22 * BLOCK + 9 + 8); villains[1].yaw = -Math.PI / 2;
for (const v of villains) v.isPlayer = false;
const input = new Input(renderer.domElement), cam = new ThirdPersonCamera(camera), hud = new HUD(), compass = new Compass();
const combat = new Combat(scene, fx, city, cam, hud);
Hero.onCrash = (p, a) => combat.shakeNear(p, a);
Hero.onBoom = (p, pushR, src, scale) => { // playable C: a larger flight-wake push; others use the default 22 m radius
  combat.lastBoomPush = { r: pushR, scale, key: src.key };
  const list = [combat.player, ...(combat.enemies || []), combat.ally].filter(h => h && h !== src && !h.disposed && !h.ko && !h.parked);
  for (const h of list) {
    const d = h.pos.distanceTo(p); if (d > pushR || d < 1e-4) continue;
    const dir = h.pos.clone().sub(p); dir.y += 0.2; dir.normalize();
    const k = (1 - d / pushR) * (18 + 16 * (scale || 1));
    h.vel.addScaledVector(dir, k / (h.def.mass || 1));
    if (h.state === 'ground') { h.state = 'air'; h.pos.y += 0.05; }
  }
};
combat.enemies = villains; combat.player = heroes[idx]; for (const v of villains) combat.brainOf(v); // one AI brain each (A leads first)
const NOINP = { moveX: 0, moveY: 0, lookX: 0, lookY: 0, boost: 0, descend: 0 };
let modelCache = null, villainC = null, cSpawned = false, cUnlocked = false, ally = null, wave = 'ab'; // 'ab' | 'thrug' | 'swat' — the cycle is A+B, then Thrug, then a SWAT squad, then A+B again
let enemySelect = 'cycle'; // 'cycle' | 'vertrumites' | 'villainC' | 'swat' — pause-menu Select Enemy (cycle is the default A+B then Thrug)
let enemyCount = 1; // pause-menu Enemy Number (1..MAX_ENEMIES): how many of Vertrumites / Thrug are in the fight at once
const MAX_ENEMIES = 5;
const ENEMY_OPTIONS = [
  { key: 'cycle', label: 'Normal cycle' },
  { key: 'vertrumites', label: 'Vertrumites' }, // Villain A and Villain B models, alternating A, B, A, B, A
  { key: 'villainC', label: 'Thrug' },
  { key: 'swat', label: 'SWAT' }, // a squad of 8 on foot (Enemy Number does not apply)
  { key: 'tiger', label: 'Temper Tiger' }, // the enemy Temper Tiger (alone; Enemy Number does not apply)
  // All-selectable roster (Ben, 28 Dec): every playable character can be the enemy (alone; Enemy Number does not apply)
  { key: 'centurion', label: 'Centurion' },
  { key: 'blackFeud', label: 'Black Feud' },
  { key: 'nolan', label: 'Nolan' },
  { key: 'villainA', label: 'Villain A' }, // one Vertrumite A (the 'Vertrumites' option above still mixes A and B)
  { key: 'villainB', label: 'Villain B' },
];
const HERO_FOE_KEYS = ['tiger', 'centurion', 'blackFeud', 'nolan']; // enemies that are a dedicated clone of a hero body
const SOLO_ENEMY = ['cycle', 'swat', 'tiger', 'centurion', 'blackFeud', 'nolan']; // Enemy Number does not apply
let tigerFoe = null; // the ONE enemy Temper Tiger body (a skeleton clone of the loaded Tiger, created the first time Enemy is picked, parked when Ally)
const heroFoes = {}; // enemy Centurion / Black Feud bodies (same idea as tigerFoe: one skeleton clone each, made on first pick, parked when not chosen)
const allyClones = {}; // ally bodies used only when the canonical body of that character is already your character (e.g. ally Tiger while you play Tiger)
const extraVerts = []; // Vertrumites beyond the canonical A (slot 0) and B (slot 1): SkeletonUtils clones in slot order (2, 3, 4)
let menuOpen = false, pausedByMenu = false, menuCursor = 0, menuRepeat = 0, menuStick = 0;

// post-processing: HDR render -> subtle bloom -> ACES tone map + sRGB
// Skip allocating half-float composer/bloom targets on the safe profile (e.g. Xbox Edge) to save ~26-39 MB VRAM.
let composer = null, bloom = null;
function disposeComposer() {
  if (bloom) { try { bloom.dispose?.(); } catch {} bloom = null; }
  if (composer) {
    try { composer.renderTarget1?.dispose?.(); composer.renderTarget2?.dispose?.(); composer.dispose?.(); } catch {}
    composer = null;
  }
}
function makeComposer() {
  if (gpuProfile.safe || !usePost) { disposeComposer(); return; }
  disposeComposer();
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.22, 0.5, 1.0); composer.addPass(bloom);
  // a single NaN / Inf pixel (some GPUs: degenerate normal-map tangent frames, huge emissive in half float) is blurred by bloom
  // over the whole screen -> white-out. Drop non-finite texels and clamp HDR before the bloom chain.
  if (renderer.capabilities.isWebGL2) bloom.materialHighPassFilter.fragmentShader = bloom.materialHighPassFilter.fragmentShader.replace('vec4 texel = texture2D( tDiffuse, vUv );',
    'vec4 texel = texture2D( tDiffuse, vUv ); if ( any( isnan( texel ) ) || any( isinf( texel ) ) ) texel = vec4( 0.0 ); texel = clamp( texel, 0.0, 64.0 );');
  composer.addPass(new OutputPass());
}
let usePost = !gpuProfile.safe && gpuProfile.halfFloatRT, view = 1700;
function resize() {
  const p = quality ? quality.preset.pixel : 1; let pr = Math.min(devicePixelRatio, gpuProfile.safe ? 1 : 1.25) * p;
  if (gpuProfile.safe) pr = Math.min(pr, 1920 / innerWidth, 1080 / innerHeight); // safe profile: internal resolution <= 1920x1080
  // the same colour pipeline on every device (post on or off): ACES tone mapping, fixed exposure, sRGB output
  renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.75;
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setPixelRatio(pr); renderer.setSize(innerWidth, innerHeight);
  if (composer) { composer.setPixelRatio(pr); composer.setSize(innerWidth, innerHeight); }
  if (bloom) bloom.setSize(innerWidth * pr / 2, innerHeight * pr / 2);
}
let quality = null;
quality = new QualityManager(q => {
  usePost = !!q.post && !gpuProfile.safe; view = q.view; world.setQuality(q); city.detailDist = q.detail ?? 600;
  if (usePost) {
    if (!composer) makeComposer();
    if (composer) for (const rt of [composer.renderTarget1, composer.renderTarget2]) { if (rt && rt.samples !== q.msaa) { rt.samples = q.msaa; rt.dispose(); } }
  } else {
    disposeComposer();
  }
  scene.fog.density = 0.00042 * 1700 / q.view;
  for (const h of everyone) if (!h.disposed) h.setQuality?.(q);
  fx.destruction.setQuality(q);
  if (quality) resize();
}, { safe: gpuProfile.safe, postOk: gpuProfile.halfFloatRT });
if (gpuProfile.safe) console.info('Graphics: safe GPU profile', JSON.stringify({ xbox: gpuProfile.xbox, edge: gpuProfile.edge, gpu: gpuProfile.gpu, maxTex: gpuProfile.maxTex, halfFloatRT: gpuProfile.halfFloatRT }));
resize(); addEventListener('resize', resize);

const start = document.getElementById('start'); let started = false, assetsReady = false;
const loadStatus = document.getElementById('loadStatus');
const loadBar = document.getElementById('loadBar')?.firstElementChild;
const startHint = document.getElementById('startHint');
function setLoad(p, msg) {
  if (loadBar) loadBar.style.width = Math.round(Math.max(0, Math.min(1, p)) * 100) + '%';
  if (msg && loadStatus) loadStatus.textContent = msg;
}
const begin = () => { if (!assetsReady || started) return; started = true; start.style.display = 'none'; hud.clearMomentum(); };
start.addEventListener('click', () => { begin(); if (started) renderer.domElement.requestPointerLock?.(); });

function markReady(usedFallback) {
  assetsReady = true;
  setLoad(1, usedFallback ? 'Ready (using backup models)' : 'Ready');
  if (startHint) startHint.style.display = 'block';
  if (loadStatus) loadStatus.style.opacity = '0.7';
  heroes[idx].setVisible(true); for (const v of villains) if (!v.parked) v.setVisible(true);
  noShadows(scene); prewarm();
}
function noShadows(root) { root.traverse(o => { if (o.castShadow || o.receiveShadow) o.castShadow = o.receiveShadow = false; }); }
// Upload every texture and compile every shader for BOTH heroes (all LOD meshes, glows, jets) up front, so a hero swap never
// triggers a burst of 2048 texture uploads + shader compiles mid-game (the GPU-memory / stall spike that lost the context on Xbox).
const restoreBanner = document.getElementById('gfxRestore');
function setRestoreBanner(msg) {
  if (!restoreBanner) return;
  if (msg) { restoreBanner.textContent = msg; restoreBanner.style.display = 'block'; }
  else { restoreBanner.style.display = 'none'; }
}
function prewarm() {
  try {
    if (gpuProfile.safe) eachTexture(scene, t => capTexture(t, gpuProfile.texCap));
    const shown = []; for (const h of everyone) h.rig.root.traverse(o => { shown.push([o, o.visible]); o.visible = true; });
    renderer.compile(scene, camera);
    const seen = new Set(); eachTexture(scene, t => { if (!seen.has(t)) { seen.add(t); renderer.initTexture(t); } });
    for (const [o, v] of shown) o.visible = v;
  } catch (e) { console.warn('prewarm failed', e); }
}
let prewarmToken = 0;
// Spread post-restore texture uploads & shader compiles across frames so Xbox Edge doesn't stall for ~10s on recovery.
function prewarmAsync(onDone) {
  const token = ++prewarmToken;
  gfx.prewarming = true;
  setRestoreBanner('Restoring graphics…');
  const queue = [];
  const seen = new Set();
  try {
    eachTexture(scene, t => {
      if (!t || seen.has(t)) return;
      seen.add(t);
      if (gpuProfile.safe) capTexture(t, gpuProfile.texCap);
      queue.push(t);
    });
  } catch (e) { console.warn('prewarmAsync scan failed', e); }
  let qi = 0;
  const BATCH = 6;
  const finish = () => {
    if (token !== prewarmToken) return;
    gfx.prewarming = false;
    setRestoreBanner(null);
    onDone?.();
  };
  const compileStep = () => {
    if (token !== prewarmToken || contextLost) return;
    try {
      if (typeof renderer.compileAsync === 'function') {
        Promise.resolve(renderer.compileAsync(scene, camera)).then(finish, e => { console.warn('compileAsync failed', e); finish(); });
      } else {
        renderer.compile(scene, camera);
        finish();
      }
    } catch (e) { console.warn('prewarmAsync compile failed', e); finish(); }
  };
  const pump = () => {
    if (token !== prewarmToken || contextLost) return;
    try {
      const end = Math.min(queue.length, qi + BATCH);
      for (; qi < end; qi++) renderer.initTexture(queue[qi]);
    } catch (e) { console.warn('prewarmAsync initTexture failed', e); qi = queue.length; }
    if (qi < queue.length) requestAnimationFrame(pump);
    else requestAnimationFrame(compileStep);
  };
  requestAnimationFrame(pump);
}
// ---- WebGL safety net -------------------------------------------------------------------------------------------------
// Context loss (GPU reset / out of memory on consoles): keep the page alive, then rebuild every GPU resource. three.js re-creates
// its GL state on restore and re-uploads image textures / geometry from their CPU copies on first use; what it cannot restore is
// (a) the sky IBL (a render target), (b) the post-processing targets, (c) canvas textures whose canvas was wiped, so those are
// rebuilt here. If the context never comes back, or the first frames are blank, a brand-new renderer + canvas is created.
let contextLost = false, contextLosses = 0, lostAt = 0, rebuilding = false, renderErrors = 0, frameNo = 0, blankStreak = 0, recoverStage = 0, lastProbe = 0, justRendered = false;
const gfx = { restores: 0, rebuilds: 0, blankFrames: 0, probes: 0, lastProbe: null, recoveries: [], prewarming: false };
let canvasAbort = null;
function attachCanvas() {
  canvasAbort?.abort(); canvasAbort = new AbortController(); const sig = { signal: canvasAbort.signal }, cv = renderer.domElement;
  cv.addEventListener('click', () => { if (started && !document.pointerLockElement) cv.requestPointerLock?.(); }, sig);
  cv.addEventListener('webglcontextlost', e => { e.preventDefault(); onContextLost('event'); }, sig);
  cv.addEventListener('webglcontextrestored', () => onContextRestored('event'), sig);
}
attachCanvas();
function onContextLost(how) {
  if (contextLost) return;
  contextLost = true; contextLosses++; lostAt = performance.now(); diag.counts.lost++;
  prewarmToken++; gfx.prewarming = false;
  setRestoreBanner('Restoring graphics…');
  diag.event('lost', `${how}, #${contextLosses}, tex ${renderer.info.memory.textures}, geom ${renderer.info.memory.geometries}`, 'warn');
  diag.note('Graphics context lost - recovering...', 0, true);
}
// Everything that lives only on the GPU, or has to be re-sent to it, after a context restore or a soft recovery
function rebuildGpuResources(reason) {
  const out = {};
  out.canvas = verifyCanvasTextures(); if (out.canvas.wiped) { diag.counts.wiped += out.canvas.wiped; diag.event('wiped', `${out.canvas.wiped} canvas texture(s), ${out.canvas.redrawn} redrawn`, 'warn'); }
  const fixed = city.repairTextures(); if (fixed) { out.ground = fixed; console.warn('redrew ' + fixed + ' wiped ground texture(s)'); } // (grass went black on Xbox)
  const seen = new Set(), mats = new Set();
  const visit = t => { if (!t || seen.has(t)) return; seen.add(t); if (t.isRenderTargetTexture || t.isCubeTexture) return; if (t.version > 0 || t.image) t.needsUpdate = true; };
  scene.traverse(o => { for (const m of (o.material ? [].concat(o.material) : [])) { if (m) mats.add(m); } });
  for (const m of mats) { for (const k of TEX_KEYS) visit(m[k]); if (m.uniforms) for (const u of Object.values(m.uniforms)) if (u?.value?.isTexture) visit(u.value); if (m.userData?.uThrugPartTex) visit(m.userData.uThrugPartTex); m.needsUpdate = true; }
  out.textures = seen.size; out.materials = mats.size;
  world.buildEnv(renderer); // the sky IBL lives only on the GPU: without it every surface renders dark
  if (composer) for (const rt of [composer.renderTarget1, composer.renderTarget2]) rt?.dispose();
  return out;
}
function onContextRestored(how) {
  if (!contextLost && how === 'event') { /* spurious restore event: still safe to rebuild */ }
  contextLost = false; gfx.restores++;
  // (three.js has already re-created its GL state; image textures re-upload from their sources on first use)
  const r = rebuildGpuResources('restore');
  if (contextLosses >= 2 && quality.level > 0) { quality.auto = false; quality.level = 0; } // keeps losing it: drop to Low
  if (!quality.safe && contextLosses >= 1) { quality.safe = true; gpuProfile.safe = true; gpuProfile.texCap = 1024; } // first loss: switch to the safe profile
  quality.apply(quality.preset);
  blankStreak = 0; frameNo = Math.min(frameNo, 4); // re-check the first frames after a restore
  diag.counts.restored++; diag.event('restored', `${how} after ${Math.round(performance.now() - lostAt)} ms; ${r.textures} tex, ${r.materials} mats, canvas wiped ${r.canvas.wiped}`);
  prewarmAsync(() => {
    diag.clearNote(); diag.note('Graphics restored', 4000);
    hud.say(`Graphics restored (${quality.preset.name})`); console.warn('WebGL context restored');
  });
}
// last resort: new WebGLRenderer + new canvas (the old context is dropped). All GPU state is per-renderer, so everything re-uploads.
function hardRebuild(reason) {
  if (rebuilding) return false; rebuilding = true; gfx.rebuilds++; diag.counts.rebuilds++;
  setRestoreBanner('Restoring graphics…');
  diag.event('rebuild', reason, 'warn'); diag.note('Graphics rebuild: ' + reason, 0, true);
  const old = renderer, oldComposer = composer;
  try {
    const r = makeRenderer(); old.domElement.replaceWith(r.domElement);
    canvasAbort?.abort(); renderer = r; attachCanvas();
    try { oldComposer?.renderTarget1?.dispose?.(); oldComposer?.renderTarget2?.dispose?.(); oldComposer?.dispose?.(); } catch (e) {}
    composer = null; bloom = null;
    try { old.dispose(); old.forceContextLoss?.(); } catch (e) {}
    if (usePost && !gpuProfile.safe) makeComposer();
    contextLost = false;
    rebuildGpuResources('rebuild'); quality.apply(quality.preset);
    blankStreak = 0; frameNo = 0;
    prewarmAsync(() => { diag.clearNote(); diag.note('Graphics rebuilt', 5000); });
    return true;
  } catch (e) {
    renderer = old; composer = oldComposer; diag.error('rebuild failed: ' + (e.message || e)); diag.clearNote(); setRestoreBanner(null); return false;
  } finally { rebuilding = false; }
}
// Is the frame we just drew blank (uniform white / black / transparent)? Samples 5 pixels straight from the drawing buffer.
function probeFrame(fromRender = false) {
  try {
    if (!fromRender && !justRendered) return null;
    const gl = renderer.getContext(); if (gl.isContextLost() || renderer.getRenderTarget()) return null;
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    if (!w || !h) return null;
    const px = new Uint8Array(4), seen = [];
    for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.3], [0.75, 0.3], [0.3, 0.75], [0.7, 0.75]]) { gl.readPixels(Math.floor(w * fx), Math.floor(h * fy), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); seen.push([...px]); }
    const err = gl.getError();
    if (err !== 0) { gfx.lastProbe = { blank: null, p0: seen[0], err, frame: frameNo, seen }; return null; }
    const same = seen.every(p => p.every((v, i) => Math.abs(v - seen[0][i]) <= 1)), p0 = seen[0];
    const blank = same && (p0[3] === 0 || Math.min(p0[0], p0[1], p0[2]) >= 250 || Math.max(p0[0], p0[1], p0[2]) <= 1);
    gfx.lastProbe = { blank, p0, err, frame: frameNo, seen };
    return blank;
  } catch (e) { return null; }
}
const PROBE_FRAMES = new Set([3, 8, 20, 45, 90, 180]);
function afterRender() {
  frameNo++;
  if (!PROBE_FRAMES.has(frameNo) && frameNo % 1200 !== 0) return;
  if (!assetsReady || gfx.prewarming) return; gfx.probes++;
  const blank = probeFrame(true); if (blank === null) return;
  if (!blank) { blankStreak = 0; return; }
  blankStreak++; gfx.blankFrames++; diag.counts.blank++; diag.event('blank', `frame ${frameNo} (${gfx.lastProbe.p0.join(',')})`, 'warn');
  if (blankStreak < 2) { frameNo = Math.max(0, frameNo - 4); return; } // look again a few frames later
  blankStreak = 0; recoverStage++;
  gfx.recoveries.push(recoverStage);
  if (recoverStage === 1) { diag.note('Blank frame - rebuilding GPU resources', 5000); rebuildGpuResources('blank'); prewarmAsync(); frameNo = 0; }
  else if (recoverStage <= 3) hardRebuild('blank frame x' + recoverStage);
  else diag.note('Graphics still blank - see F3 diagnostics', 0, true);
}
gfx.restartProbes = () => { frameNo = 0; blankStreak = 0; };
function watchdog() { // runs every frame, also while rendering is skipped
  const gl = renderer.getContext();
  if (!contextLost && gl.isContextLost()) onContextLost('polled');          // the event never reached us
  if (contextLost && !rebuilding && performance.now() - lostAt > 9000 && gfx.rebuilds < 3) { lostAt = performance.now(); hardRebuild('context not restored'); }
}
diag.provider = (() => { let cache = null, at = 0; return () => {
  if (cache && performance.now() - at < 2000) return cache; at = performance.now();
  const texs = new Set(); eachTexture(scene, t => texs.add(t)); if (scene.environment) texs.add(scene.environment);
  const gl = renderer.getContext();
  cache = { mem: renderer.info.memory, programs: renderer.info.programs?.length || 0, render: renderer.info.render, est: estimateTextureMemory(texs, [composer?.renderTarget1, composer?.renderTarget2, world.envRT]),
    misc: `${gpuProfile.safe ? 'safe' : 'full'}${gpuProfile.xbox ? ' xbox' : ''} cap ${gpuProfile.texCap} maxTex ${gpuProfile.maxTex} px ${renderer.getPixelRatio().toFixed(2)} ${gl.drawingBufferWidth}x${gl.drawingBufferHeight} ${quality.preset.name}\n${gpuProfile.gpu.slice(0, 60)}` };
  return cache; }; })();

preloadHeroModels((p, url) => {
  const name = typeof url === 'string' ? url.split('/').pop() : '';
  const pretty = name && name.includes('_meshopt') ? `Loading ${name}` : 'Loading heroes…';
  setLoad(p, pretty);
}, renderer).then(models => {
  modelCache = models || null;
  let fallback = false;
  for (const h of everyone) {
    let levels = models?.[h.key];
    // Villain A adopts a skeleton clone so the loaded source stays intact for Villain C (shared geometry, no second download).
    if ((h.key === 'villainA' || h.key === 'villainB') && levels?.skinned) levels = { skinned: cloneSkinnedGltf(levels.skinned) };
    if (levels && h.adoptModels(levels)) h.setQuality(quality.preset);
    else { fallback = true; console.warn('Using primitive fallback for', h.key); }
  }
  preparePlayableThrug();
  prepareBlackFeud();
  prepareNolan();
  preparePlayableVertrumites();
  markReady(fallback);
}).catch(err => {
  console.warn('Hero model preload failed, using primitives', err);
  preparePlayableThrug();
  prepareBlackFeud();
  prepareNolan();
  preparePlayableVertrumites();
  markReady(true);
});

// Hero swap: Tab/Q is keyboard debug only. D-pad no longer swaps — use the pause-menu Character option.
// No-arg switchHero still toggles Tiger <-> Centurion so existing tests keep working. Thrug is playable
// from the start (character and ally); pass a key (or use the menu) to switch to him. While the
// canonical Thrug is the current wave enemy, he is left out of the roster so you can't swap into him.
function playableRoster(role) { // role: 'character' | 'ally' | undefined (both); playable Vertrumites are role-limited (playableAs)
  return heroes.filter(h => !h.disposed && h.playable !== false && (h.key !== 'villainC' || cUnlocked) && (!role || !h.playableAs || h.playableAs.includes(role)));
}
function switchHero(toKey) {
  const a = heroes[idx];
  let b = null;
  if (toKey) b = playableRoster('character').find(h => h.key === toKey);
  else if (idx > 1) b = heroes[0]; // Thrug / Black Feud / a playable Vertrumite: debug Tab / Q goes back to Tiger
  else b = heroes[idx ^ 1];
  if (!b || b === a) return;
  if (a.grabbing) combat.releaseGrab(a); if (a.legGrabbing) combat.releaseLeg(a);
  if (b.grabbing) combat.releaseGrab(b); if (b.legGrabbing) combat.releaseLeg(b);
  for (const h of [a, b]) { h.action = null; h.endSuper(); h.endSprint(); h.landT = 0; h.flip = null; }
  b.pos.copy(a.pos); b.vel.copy(a.vel); b.yaw = a.yaw; b.state = a.state; b.charge = 0; b.flyBlend = a.flyBlend; b.hp = a.hp; b.ko = a.ko; b.koT = a.koT;
  b.ragdoll = a.ragdoll; if (!b.ragdoll) b.rig.body.rotation.set(0, 0, 0);
  a.ragdoll = null; a.dodge = null; a.rig.body.rotation.set(0, 0, 0); a.silence?.();
  if (ally === b) { // (an ally clone of b is a separate body, so it simply stays your ally)
    ally = a; combat.ally = a; a.parked = false; a.isPlayer = false; a.setVisible(true);
  }
  else { a.setVisible(false); a.parked = true; }
  b.parked = false; b.setVisible(true); b.isPlayer = true;
  hud.clearMomentum(true);
  combat.clearStompReentry(a);
  combat.clearStompReentry(b);
  combat.player = b;
  idx = heroes.indexOf(b);
  Hero.audioHero = b; // looping flight sounds follow the swap immediately (no leftover ally Thrug wind)
  if (ally === b) { ally = null; combat.ally = null; }
  hud.say(`You: ${b.def.name}`);
}
function setCharacter(key) { switchHero(key); }
function parkAllyBody(h) {
  if (!h) return;
  if (h.grabbing) combat.releaseGrab(h);
  if (h.legGrabbing) combat.releaseLeg(h);
  if (h.legGrabbedBy) combat.releaseLeg(h.legGrabbedBy);
  h.action = null; h.setVisible(false); h.parked = true; h.silence?.();
}
// The canonical playable body for a roster key (the one in `heroes`), or null.
function canonBody(key) { return heroes.find(h => h.key === key && !h.disposed && !h._allyClone) || null; }
function isLiveEnemy(h) { return !!h && villains.includes(h) && !h.disposed && !h.parked && !h.playable; }
// Ally clone: a SkeletonUtils clone of the loaded model (shared geometry / textures / materials, no new download), made the
// first time that character is picked as ally while you are playing it, kept parked afterwards and reused.
function ensureAllyClone(key) {
  const c = allyClones[key]; if (c && !c.disposed) return c;
  let src = null;
  if (key === 'villainC') src = modelCache?.villainC?.skinned || modelCache?.villainA?.skinned;
  else if (key === 'blackFeud') src = modelCache?.blackFeud?.skinned || modelCache?.villainA?.skinned;
  else src = modelCache?.[key]?.skinned;
  if (!src) return null;
  const h = new Hero(key, scene, fx);
  const cloned = cloneSkinnedGltf(src);
  if (key === 'villainC') applyVillainCLook(cloned.scene);
  if (key === 'blackFeud') applyBlackFeudLook(cloned.scene);
  if (!h.adoptModels({ skinned: cloned })) return null;
  const base = canonBody(key);
  if (base) { h.def = { ...h.def, hp: base.maxHp }; h.hp = h.maxHp = base.maxHp; }
  h.setQuality?.(quality.preset);
  if (gpuProfile.safe) eachTexture(h.rig.root, t => capTexture(t, gpuProfile.texCap));
  noShadows(h.rig.root);
  if (key === 'villainC') h.rig.root.traverse(o => { if (/cape/i.test(o.name || '')) o.visible = false; });
  h._allyClone = true; h.isPlayer = false; h.playable = true; h.parked = true; h.ko = false; h.setVisible(false);
  if (!everyone.includes(h)) everyone.push(h);
  combat.brainOf(h);
  allyClones[key] = h;
  return h;
}
// Ally choices: every roster character (including the one you play: that one uses an ally clone), as { key, name }.
function allyChoices() {
  const seen = new Set(), out = [];
  for (const h of playableRoster()) { if (seen.has(h.key)) continue; seen.add(h.key); out.push({ key: h.key, name: h.def.name }); }
  return out;
}
function setAlly(key) {
  const P = heroes[idx];
  if (ally && ally !== P) parkAllyBody(ally);
  if (!key) { ally = null; combat.ally = null; hud.say('No ally'); return; }
  if (!allyChoices().some(c => c.key === key)) { ally = null; combat.ally = null; return; }
  const canon = canonBody(key);
  let h = null;
  // Use the canonical body unless it is you, or it is currently an enemy in the fight (canonical Thrug during a Thrug wave).
  if (canon && canon !== P && !isLiveEnemy(canon) && canon.playable !== false) h = canon;
  else h = ensureAllyClone(key);
  if (!h) { // no model for a clone: fall back to the old rule (no ally)
    ally = null; combat.ally = null; return;
  }
  ally = h; h.parked = false; h.isPlayer = false; h.playable = true;
  h.ko = false; h.hp = h.maxHp; h.action = null; h.ragdoll = null;
  combat.ally = h; combat.brainOf(h);
  const off = new THREE.Vector3(Math.cos(P.yaw + 1.15) * 8, 0, Math.sin(P.yaw + 1.15) * 8);
  combat.reset(h, P.pos.clone().add(off).setY(Math.max(P.pos.y, city.heightAt(P.pos.x + off.x, P.pos.z + off.z))));
  h.state = P.state === 'ground' || h.def.noFly ? 'ground' : 'fly';
  h.setVisible(true);
  hud.say(`Ally: ${h.def.name}`);
}
function sourceAssets() { return collectAssets(modelCache?.villainA?.skinned?.scene); }
// Everything that is shared between instances (the A / B sources, the canonical heroes, the Thrug kit): never disposed with one clone.
function keepAssets() {
  const k = { geos: new Set(), texs: new Set(), mats: new Set() };
  const addRoot = r => { if (!r) return; collectAssets(r, k.geos, k.texs); r.traverse(o => { for (const m of (o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [])) if (m) k.mats.add(m); }); };
  addRoot(modelCache?.villainA?.skinned?.scene); addRoot(modelCache?.villainB?.skinned?.scene);
  for (const v of villains) if (!v.disposed && !v._waveClone && !v._extra) addRoot(v.rig?.root);
  if (villainC?.rig?.root) addRoot(villainC.rig.root);
  if (nolan?.rig?.root) addRoot(nolan.rig.root); addRoot(modelCache?.nolan?.skinned?.scene);
  const t = thrugSharedAssets(); for (const g of t.geos) k.geos.add(g); for (const x of t.texs) k.texs.add(x); for (const m of t.mats) k.mats.add(m);
  return k;
}
// Remove a clone (wave Thrug / extra enemy) for good: let go of anything it holds, dispose only what is unique to it, drop it from the lists.
function retire(v) {
  if (!v || v.disposed) return;
  for (const h of [heroes[idx], ally, ...villains]) {
    if (!h || h === v) continue;
    if (h.grabbing === v) combat.releaseGrab(h);
    if (h.legGrabbing === v) combat.releaseLeg(h);
  }
  if (v.grabbing) combat.releaseGrab(v);
  if (v.legGrabbing) combat.releaseLeg(v);
  if (v.legGrabbedBy) combat.releaseLeg(v.legGrabbedBy);
  combat.clearWarn(v);
  if (combat.lockTgt === v) combat.setLock(false);
  v.action = null; v.ragdoll = null;
  const keep = keepAssets();
  v.disposeInstance({ keepGeometry: keep.geos, keepTextures: keep.texs, keepMaterials: keep.mats });
  for (const arr of [villains, everyone, extraVerts]) { const i = arr.indexOf(v); if (i >= 0) arr.splice(i, 1); }
}
function disposeStarter(v) {
  if (!v || v.disposed) return;
  const keep = keepAssets();
  v.disposeInstance({ keepGeometry: keep.geos, keepTextures: keep.texs, keepMaterials: keep.mats });
}
function parkOut(v) {
  if (!v || v.disposed) return;
  if (v.grabbing) combat.releaseGrab(v);
  if (v.legGrabbing) combat.releaseLeg(v);
  if (v.legGrabbedBy) combat.releaseLeg(v.legGrabbedBy);
  v.action = null; v.ragdoll = null;
  combat.reset(v, v.pos);
  v.parked = true; v.ko = false; v.setVisible(false);
}
function entranceFor(C, P, slot = 0, n = 1) {
  const a = P.yaw + Math.PI + (Math.random() - 0.5) * 0.6 + (slot - (n - 1) / 2) * 0.62; // several enemies: fan out behind you
  const dist = 38 + 7 * (slot % 2), lx = P.pos.x + Math.sin(a) * dist, lz = P.pos.z + Math.cos(a) * dist;
  const landY = Math.max(P.pos.y, city.heightAt(lx, lz, 2)) + 10;
  C.pos.set(lx, landY + 72, lz); C.yaw = Math.atan2(P.pos.x - lx, P.pos.z - lz);
  C.state = 'fly'; C.vel.set(0, -48, 0); C.entranceT = 1.7; C.entranceLand = landY;
}
function adoptThrugModel(C) {
  const src = modelCache?.villainC?.skinned || modelCache?.villainA?.skinned;
  const cloned = cloneSkinnedGltf(src);
  applyVillainCLook(cloned.scene);
  C.adoptModels({ skinned: cloned }); // must be { skinned } so he gets the skeleton, clips and fists
  C.setQuality?.(quality.preset);
  if (gpuProfile.safe) eachTexture(C.rig.root, t => capTexture(t, gpuProfile.texCap));
  try { const seen = new Set(); eachTexture(C.rig.root, t => { if (!seen.has(t)) { seen.add(t); renderer.initTexture(t); } }); } catch (e) {}
  noShadows(C.rig.root);
  C.rig.root.traverse(o => { if (/cape/i.test(o.name || '')) o.visible = false; });
}

// Black Feud: playable speedster (character + ally from boot). Placeholder body = a SkeletonUtils clone of Villain A's loaded GLB
// (shared geometry / textures / clips; only his recoloured materials are his own, js/blackfeud.js). Never an enemy, never in `villains`.
let blackFeud = null;
function prepareBlackFeud() {
  if (blackFeud && !blackFeud.disposed) return blackFeud;
  const src = modelCache?.blackFeud?.skinned || modelCache?.villainA?.skinned; // his own GLB (Villain A's skeleton + clips), else the Villain A clone
  if (!src) return null; // no GLB (primitive fallback): he stays out of the roster
  const F = new Hero('blackFeud', scene, fx);
  const cloned = cloneSkinnedGltf(src);
  applyBlackFeudLook(cloned.scene);
  if (!F.adoptModels({ skinned: cloned })) return null;
  F.setQuality?.(quality.preset);
  if (gpuProfile.safe) eachTexture(F.rig.root, t => capTexture(t, gpuProfile.texCap));
  noShadows(F.rig.root);
  F.isPlayer = false; F.playable = true; F.parked = true; F.ko = false; F.setVisible(false);
  F.pos.copy(heroes[0].pos);
  heroes.push(F);
  blackFeud = F;
  return F;
}
// Nolan (Ben t336u): playable character + ally from boot. His own GLB (Centurion's rig, recoloured suit, Vertrumite head), adopted
// directly like Tiger / Centurion (his canonical body is never an enemy; enemy / ally-mirror Nolan are dedicated clones). Centurion's moves, no special move,
// Thrug's neck-hold toss (def.noSpecial / def.neckToss in heroes.js).
let nolan = null;
function prepareNolan() {
  if (nolan && !nolan.disposed) return nolan;
  const src = modelCache?.nolan?.skinned;
  if (!src) return null; // no GLB: he stays out of the roster
  const N = new Hero('nolan', scene, fx);
  if (!N.adoptModels({ skinned: src })) return null;
  N.setQuality?.(quality.preset);
  if (gpuProfile.safe) eachTexture(N.rig.root, t => capTexture(t, gpuProfile.texCap));
  noShadows(N.rig.root);
  N.isPlayer = false; N.playable = true; N.parked = true; N.ko = false; N.setVisible(false);
  N.pos.copy(heroes[0].pos);
  heroes.push(N);
  nolan = N;
  return N;
}
function thrugInUse() { return heroes[idx] === villainC || ally === villainC; } // (an ally Thrug clone is a separate body, so the canonical one can still be the enemy)
// Thrug is selectable as a character and as an ally from boot, not only after the first defeat.
// He stays parked (and out of the enemy list) until the player picks him or the A+B wave ends.
function preparePlayableThrug() {
  if (villainC && !villainC.disposed) {
    cUnlocked = true; villainC.playable = true;
    if (!heroes.includes(villainC)) heroes.push(villainC);
    return villainC;
  }
  const C = new Hero('villainC', scene, fx);
  if (modelCache?.villainC?.skinned || modelCache?.villainA?.skinned) adoptThrugModel(C);
  C.isPlayer = false; C.playable = true; C.parked = true; C.ko = false; C.setVisible(false);
  if (!villains.includes(C)) villains.push(C);
  if (!everyone.includes(C)) everyone.push(C);
  if (!heroes.includes(C)) heroes.push(C);
  combat.brainOf(C);
  villainC = C; cUnlocked = true;
  return C;
}
// Vertrumites playable (t-Dec7): Villain A as a selectable Character, Villain B as a selectable Ally (VERT_PLAYABLE).
// Each is its own dedicated body: a SkeletonUtils clone of the loaded A / B source (shared geometry, textures and
// materials, same look and clips), kept in heroes / everyone but never in villains. So the wave starters A and B (and
// any extra Vertrumites) are always separate instances — the enemy you fight is never the body you or your ally use,
// the same no-sharing rule as Thrug's wave clone. Moveset is the villain kit (punch, grab / tackle, flight, sonic boom,
// no beams) run through the player / ally paths like playable Thrug: playable = true, so no 1.2 s telegraph and no
// enemy-only tuning; 3000 HP like every playable hero.
const VERT_PLAYABLE = { villainA: ['character', 'ally'], villainB: ['character', 'ally'] }; // all-selectable roster: both Vertrumites as Character and as Ally
const playableVerts = {};
function preparePlayableVertrumites() {
  for (const [key, roles] of Object.entries(VERT_PLAYABLE)) {
    if (playableVerts[key] && !playableVerts[key].disposed) continue;
    const src = modelCache?.[key]?.skinned;
    const h = new Hero(key, scene, fx);
    h.def = { ...h.def, hp: heroes[0].maxHp }; h.hp = h.maxHp = heroes[0].maxHp; // playable heroes have 3000 HP; enemy A / B keep 1000
    if (src) {
      h.adoptModels({ skinned: cloneSkinnedGltf(src) });
      h.setQuality?.(quality.preset);
      if (gpuProfile.safe) eachTexture(h.rig.root, t => capTexture(t, gpuProfile.texCap));
      noShadows(h.rig.root);
    }
    h.isPlayer = false; h.playable = true; h.playableAs = roles; h._playableVert = true; h.parked = true; h.ko = false; h.setVisible(false);
    if (!everyone.includes(h)) everyone.push(h);
    if (!heroes.includes(h)) heroes.push(h);
    combat.brainOf(h);
    playableVerts[key] = h;
  }
  if (window.__game && !('playableVerts' in window.__game)) Object.defineProperty(window.__game, 'playableVerts', { get: () => playableVerts }); // test hook
}
function spawnVillainC(P) {
  if (!modelCache?.villainC?.skinned && !modelCache?.villainA?.skinned) return null;
  // Reuse the existing Thrug (the boot playable, or after a previous cycle) rather than loading a second copy
  if (villainC && !villainC.disposed && !villainC._waveClone) {
    // Don't steal him if the player or the ally is already using that instance — spawn a wave clone instead.
    if (thrugInUse()) return spawnEnemyThrugClone(P);
    const C = villainC;
    C.playable = false; C.parked = false; C.isPlayer = false; C.ko = false; C.hp = C.maxHp;
    C.action = null; C.ragdoll = null;
    entranceFor(C, P); C.setVisible(true);
    cSpawned = true; wave = 'thrug';
    hud.say('Thrug arrives!');
    return C;
  }
  const C = new Hero('villainC', scene, fx);
  adoptThrugModel(C);
  entranceFor(C, P); C.isPlayer = false; C.setVisible(true);
  villains.push(C); everyone.push(C); combat.brainOf(C);
  villainC = C; cSpawned = true; wave = 'thrug';
  hud.say('Thrug arrives!');
  return C;
}
function spawnEnemyThrugClone(P, slot = 0, n = 1) {
  if (!modelCache?.villainC?.skinned && !modelCache?.villainA?.skinned) return null;
  const C = new Hero('villainC', scene, fx);
  adoptThrugModel(C);
  C._slot = slot;
  entranceFor(C, P, slot, n); C.isPlayer = false; C.playable = false; C._waveClone = true; C.setVisible(true);
  villains.push(C); everyone.push(C); combat.brainOf(C);
  cSpawned = true; wave = 'thrug';
  if (slot === 0) hud.say('Thrug arrives!');
  return C;
}
// An extra Vertrumite (Villain A or B model): a SkeletonUtils clone of the loaded source, sharing its geometry, textures and materials.
function spawnExtraVertrumite(kind, P, slot, n) {
  const src = modelCache?.[kind]?.skinned; if (!src) return null;
  const e = new Hero(kind, scene, fx);
  e.adoptModels({ skinned: cloneSkinnedGltf(src) });
  e.setQuality?.(quality.preset); noShadows(e.rig.root);
  e._extra = true; e._slot = slot;
  e.isPlayer = false; e.playable = false; e.parked = false; e.setVisible(true);
  combat.reset(e, P.pos); combat.respawnNear(e, P, enemyAngle(P, slot, n), 45 + 8 * (slot % 2));
  villains.push(e); everyone.push(e); combat.brainOf(e);
  return e;
}
function enemyAngle(P, slot, n) { return P.yaw + Math.PI / 2 + (slot - (n - 1) / 2) * (Math.PI * 2 / Math.max(3, n + 1)) + (Math.random() - 0.5) * 0.3; }
function beginThrugWave(P) {
  const A = villains.find(v => v.key === 'villainA');
  const B = villains.find(v => v.key === 'villainB');
  parkOut(A); parkOut(B); // they stay in memory and return after Thrug is defeated (do not dispose)
  if (thrugInUse()) spawnEnemyThrugClone(P);
  else spawnVillainC(P);
  wave = 'thrug'; cSpawned = true;
}
function finishThrugWave(C, P) {
  if (C?._waveClone) {
    retire(C);
  } else if (C) {
    if (!cUnlocked) unlockVillainC(C);
    else { C.playable = true; parkOut(C); }
  }
  cSpawned = false;
  if (SWAT_IN_CYCLE && modelCache?.swat?.skinned) startSwatWave(P); // Thrug is down: a SWAT squad is next (A and B stay parked until it is cleared)
  else returnStarters(P);
}
function returnStarters(P) {
  const A = villains.find(v => v.key === 'villainA');
  const B = villains.find(v => v.key === 'villainB');
  for (const v of [A, B]) {
    if (!v || v.disposed) continue;
    v.parked = false; v.setVisible(true);
    combat.respawnNear(v, P);
  }
  cSpawned = false; wave = 'ab';
  hud.say('The villains return!');
}

// ---------- SWAT squads ----------
// Eight basic-human grunts (one shared model + texture, SkeletonUtils clones) that appear together at a random street spot on the
// map, 150-520 m from you, and run at you on foot. 1 HP, punch only, no damage. They're ordinary entries in `villains`, so the
// lock-on picks them up like any enemy, and each one is a red compass pin (swat:N, syncSwatMarkers). Part of the cycle after Thrug (wave 'swat',
// ends when the squad is down for 4 s, or after SWAT_WAVE_MAX s once none is near you) and selectable from the pause menu (SWAT).
// The headless suites load the game with ?shot and assume A+B come straight back after Thrug, so SWAT joins the cycle only outside ?shot
// (or with ?shot&swat). Picking SWAT in the pause menu always works.
const SWAT_IN_CYCLE = !/[?&]shot\b/.test(location.search) || /[?&]swat\b/.test(location.search);
const SWAT_SQUAD = 8, SWAT_WAVE_MAX = 150, SWAT_MIN_DIST = 150, SWAT_MAX_DIST = 520, SWAT_PER_FRAME = 2;
let swatSquad = [], swatQueue = [], swatWaveT = 0;
function swatAssets() { return collectAssets(modelCache?.swat?.skinned?.scene); }
function spawnSwatUnit(spot) {
  const src = modelCache?.swat?.skinned; if (!src) return null;
  const e = new Hero('swat', scene, fx);
  e.adoptModels({ skinned: cloneSkinnedGltf(src) }); // shares the loaded geometry / material / texture
  e.setQuality?.(quality.preset); noShadows(e.rig.root);
  e.isPlayer = false; e.playable = false; e.parked = false; e.setVisible(true);
  combat.reset(e, new THREE.Vector3(spot.x, city.groundAt(spot.x, spot.z), spot.z)); e.state = 'ground'; e.yaw = spot.yaw;
  villains.push(e); everyone.push(e); combat.brainOf(e); swatSquad.push(e);
  return e;
}
// a street intersection on open ground, SWAT_MIN_DIST..SWAT_MAX_DIST m from the player, not in the river dunes or inside a building
function swatSpawnPoint(P) {
  for (let k = 0; k < 80; k++) {
    const a = Math.random() * Math.PI * 2, r = SWAT_MIN_DIST + Math.random() * (SWAT_MAX_DIST - SWAT_MIN_DIST);
    const i = Math.round((P.pos.x + Math.cos(a) * r + HALF - 9) / BLOCK), j = Math.round((P.pos.z + Math.sin(a) * r + HALF - 9) / BLOCK);
    if (i < 1 || j < 1 || i >= GRID - 1 || j >= GRID - 1) continue;
    const x = -HALF + i * BLOCK + 9, z = -HALF + j * BLOCK + 9, g = city.groundAt(x, z);
    if (Math.abs(g) > 0.6 || city.heightAt(x, z, 4) - g > 0.5) continue;
    return { x, z };
  }
  const a = P.yaw + Math.PI; return { x: P.pos.x + Math.sin(a) * 60, z: P.pos.z + Math.cos(a) * 60 };
}
function spawnSwatSquad(P, n = SWAT_SQUAD, now = false) {
  if (!modelCache?.swat?.skinned) return 0;
  const c = swatSpawnPoint(P), ang = Math.random() < 0.5 ? 0 : Math.PI / 2, ca = Math.cos(ang), sa = Math.sin(ang);
  const yaw = Math.atan2(P.pos.x - c.x, P.pos.z - c.z);
  for (let k = 0; k < n; k++) { // a 2-wide block along the street, facing you
    const along = ((k >> 1) - (Math.ceil(n / 2) - 1) / 2) * 2.2, across = ((k & 1) - 0.5) * 2.4;
    swatQueue.push({ x: c.x + along * ca - across * sa, z: c.z + along * sa + across * ca, yaw });
  }
  if (now) stepSwatSpawns(n); // tests; in play they appear SWAT_PER_FRAME per frame (no single-frame hitch)
  hud.say('SWAT squad on the map: check the compass');
  return n;
}
// each SWAT is a red compass pin (ids swat:0..swat:7) until it is knocked out; the lock-on ring follows the locked one
function syncSwatMarkers(lock) {
  swatSquad.forEach((e, k) => {
    const id = 'swat:' + k;
    if (e.disposed || e.ko || e.parked) { if (compass.hasMarker(id)) compass.removeMarker(id); return; }
    if (!compass.hasMarker(id)) compass.addMarker(id, { target: e, kind: 'enemy', color: '#ff3b3a', label: 'SWAT' });
    const m = compass.markers.get(id); if (m) m.lock = e === lock;
  });
}
function stepSwatSpawns(max = SWAT_PER_FRAME) { for (let i = 0; i < max && swatQueue.length; i++) spawnSwatUnit(swatQueue.shift()); }
function swatCleared() { return !swatQueue.length && swatSquad.length > 0 && swatSquad.every(e => e.disposed || (e.ko && e.koT > 4)); }
function swatNear(P, r) { return swatSquad.some(e => !e.ko && !e.disposed && e.pos.distanceTo(P.pos) < r); }
function disposeSwatSquad() {
  swatQueue.length = 0; compass.removePrefix('swat:'); if (!swatSquad.length) return;
  const keep = swatAssets(), gone = new Set(swatSquad);
  for (const h of [heroes[idx], ally, ...swatSquad].filter(Boolean)) { // let go of anyone being held
    if (h.grabbing && gone.has(h.grabbing)) combat.releaseGrab(h);
    if (h.legGrabbing && gone.has(h.legGrabbing)) combat.releaseLeg(h);
  }
  if (combat.lockTgt && gone.has(combat.lockTgt)) combat.lockTgt = null;
  for (const e of swatSquad) { if (e.disposed) continue; e.action = null; e.ragdoll = null;
    e.rig.root.traverse(o => { if (o.isSkinnedMesh) o.skeleton?.dispose(); }); // frees its bone texture (disposeInstance leaves skeletons)
    e.disposeInstance({ keepGeometry: keep.geos, keepTextures: keep.texs }); }
  for (const arr of [villains, everyone]) for (let i = arr.length - 1; i >= 0; i--) if (gone.has(arr[i])) arr.splice(i, 1);
  swatSquad = [];
}
function startSwatWave(P) {
  wave = 'swat'; swatWaveT = 0; cSpawned = false;
  disposeSwatSquad(); spawnSwatSquad(P);
}
function finishSwatWave(P) { disposeSwatSquad(); returnStarters(P); }
function unlockVillainC(C) {
  if (!C || cUnlocked) return;
  cUnlocked = true; C.playable = true;
  if (C.legGrabbing) combat.releaseLeg(C); if (C.legGrabbedBy) combat.releaseLeg(C.legGrabbedBy);
  combat.reset(C, C.pos); C.setVisible(false); C.parked = true; C.ko = false;
  if (!heroes.includes(C)) heroes.push(C);
  hud.say('Thrug is now playable — Menu / Esc to switch');
}
function activeEnemies() { return villains.filter(v => !v.disposed && !v.parked && !v.playable); }
function enemyOptionLabel(key = enemySelect) {
  return ENEMY_OPTIONS.find(o => o.key === key)?.label || 'Normal cycle';
}
function starterOf(key) { return villains.find(v => v.key === key && !v._waveClone && !v._extra && !v.disposed); }
function liveEnemyThrug() { return villains.find(v => v.key === 'villainC' && !v.disposed && !v.parked && !v.playable); }
function thrugClones() { return villains.filter(v => v.key === 'villainC' && v._waveClone && !v.disposed); }
// Park or dispose every enemy Thrug (wave clones are disposed; the canonical body is made playable and parked).
function parkEnemyThrug() {
  for (const v of [...villains]) {
    if (!v || v.disposed || v.key !== 'villainC' || v.playable || v === heroes[idx] || v === ally) continue;
    if (v._waveClone) retire(v);
    else { v.playable = true; parkOut(v); }
  }
  cSpawned = false;
}
// Put a canonical Villain A / B in (spread around you) or take them out of the fight.
function useStarter(v, on, P, slot, n) {
  if (!v || v.disposed) return;
  if (!on) { parkOut(v); return; }
  v.playable = false; v._slot = slot;
  if (v.brain) v.brain = null; // re-seat the AI brain on its slot (strafe side / timers)
  combat.brainOf(v);
  if (v.parked || v.visibleFlag === false) {
    v.parked = false; v.setVisible(true);
    combat.respawnNear(v, P, enemyAngle(P, slot, n), 45 + 8 * (slot % 2));
  } else v.parked = false;
}
function labelEnemies() { // "THRUG 2" ... only when there is more than one of a kind
  const n = enemySelect === 'cycle' ? 0 : enemyCount;
  const byKey = {};
  for (const v of villains) { if (v._tigerFoe) continue; if (v.disposed || v.parked || v.playable) { v.label = null; continue; }
    const k = v.key; byKey[k] = (byKey[k] || 0) + 1; v.label = n > 1 && enemySelect === 'villainC' ? `${v.def.name} ${byKey[k]}` : null; }
}
// Make the fight match the pause-menu choice (Select Enemy + Enemy Number). Idempotent: call it again after any change.
function reconcileEnemies(P) {
  const n = Math.max(1, Math.min(MAX_ENEMIES, enemyCount | 0));
  if (tigerFoe && !tigerFoe.disposed && !tigerFoe.parked && enemySelect !== 'tiger') parkOut(tigerFoe); // any other enemy choice removes the enemy Tiger
  for (const [k, f] of Object.entries(heroFoes)) if (f && !f.disposed && !f.parked && enemySelect !== k) parkOut(f); // same for an enemy Centurion / Black Feud
  if (enemySelect === 'cycle') {
    for (const e of [...extraVerts]) retire(e);
    restoreNormalCycle(P); return;
  }
  if (enemySelect === 'tiger') {
    for (const e of [...extraVerts]) retire(e);
    disposeSwatSquad(); parkEnemyThrug();
    const A0 = starterOf('villainA'), B0 = starterOf('villainB');
    useStarter(A0, false, P); useStarter(B0, false, P);
    // (all-selectable roster: an ally Tiger stays; the enemy Tiger is a separate clone body)
    if (!placeTigerFoe(P)) hud.say('Enemy Tiger unavailable (model not loaded)');
    wave = 'ab'; cSpawned = false; labelEnemies(); return;
  }
  const A = starterOf('villainA'), B = starterOf('villainB');
  if (enemySelect !== 'swat') disposeSwatSquad();
  if (enemySelect === 'swat') {
    for (const e of [...extraVerts]) retire(e);
    parkEnemyThrug(); useStarter(A, false, P); useStarter(B, false, P);
    wave = 'swat'; swatWaveT = 0; disposeSwatSquad(); spawnSwatSquad(P); // always a squad of 8
  } else if (enemySelect === 'vertrumites') {
    parkEnemyThrug();
    useStarter(A, n > 0, P, 0, n); useStarter(B, n > 1, P, 1, n);
    const need = Math.max(0, n - 2);
    while (extraVerts.length > need) retire(extraVerts[extraVerts.length - 1]);
    while (extraVerts.length < need) {
      const slot = extraVerts.length + 2, e = spawnExtraVertrumite(slot % 2 === 0 ? 'villainA' : 'villainB', P, slot, n);
      if (!e) break; extraVerts.push(e);
    }
    wave = 'ab'; cSpawned = false;
  } else if (enemySelect === 'centurion' || enemySelect === 'blackFeud' || enemySelect === 'nolan') {
    for (const e of [...extraVerts]) retire(e);
    disposeSwatSquad(); parkEnemyThrug();
    useStarter(A, false, P); useStarter(B, false, P);
    if (!placeHeroFoe(enemySelect, P)) hud.say('Enemy ' + enemyOptionLabel() + ' unavailable (model not loaded)');
    wave = 'ab'; cSpawned = false;
  } else if (enemySelect === 'villainA' || enemySelect === 'villainB') {
    // one Vertrumite kind only: its starter body in slot 0, extras of the same kind for Enemy Number > 1
    parkEnemyThrug();
    const me = enemySelect, other = me === 'villainA' ? 'villainB' : 'villainA';
    useStarter(starterOf(other), false, P);
    useStarter(starterOf(me), true, P, 0, n);
    for (const e of [...extraVerts]) if (e.key !== me) retire(e);
    while (extraVerts.length > n - 1) retire(extraVerts[extraVerts.length - 1]);
    while (extraVerts.length < n - 1) {
      const slot = extraVerts.length + 1, e = spawnExtraVertrumite(me, P, slot, n);
      if (!e) break; extraVerts.push(e);
    }
    wave = 'ab'; cSpawned = false;
  } else if (enemySelect === 'villainC') {
    for (const e of [...extraVerts]) retire(e);
    useStarter(A, false, P); useStarter(B, false, P);
    const canon = liveEnemyThrug();
    if (canon && !canon._waveClone) { canon.playable = true; parkOut(canon); }
    let live = thrugClones();
    while (live.length > n) { retire(live[live.length - 1]); live = thrugClones(); }
    while (live.length < n) { const c = spawnEnemyThrugClone(P, live.length, n); if (!c) break; live = thrugClones(); }
    wave = 'thrug'; cSpawned = true;
  }
  labelEnemies();
}
function restoreNormalCycle(P) {
  disposeSwatSquad(); parkEnemyThrug();
  const A = starterOf('villainA'), B = starterOf('villainB');
  wave = 'ab'; cSpawned = false;
  for (const [i, v] of [A, B].entries()) useStarter(v, true, P, i, 2);
  labelEnemies();
  hud.say('Normal cycle');
}
function setEnemySelect(key) {
  if (!key || !ENEMY_OPTIONS.some(o => o.key === key)) return;
  if (key === enemySelect) return;
  enemySelect = key;
  reconcileEnemies(heroes[idx]);
  if (key === 'tiger') hud.say('Enemy: Temper Tiger');
  else if (key !== 'cycle' && SOLO_ENEMY.includes(key)) hud.say('Enemy: ' + enemyOptionLabel(key));
  else if (key !== 'cycle') hud.say('Enemy: ' + enemyOptionLabel(key) + ' x' + enemyCount);
}
function setEnemyCount(k) {
  k = Math.max(1, Math.min(MAX_ENEMIES, Math.round(+k) || 1));
  if (k === enemyCount) return;
  enemyCount = k;
  if (enemySelect !== 'cycle') { reconcileEnemies(heroes[idx]); hud.say(`Enemy Number: ${k}`); }
}
// ---- Enemy Temper Tiger (pause-menu Select Enemy = Temper Tiger) ----
// Ally = the existing Tiger (character / ally, unchanged). Enemy = a separate Tiger body in the villains list driven by the existing villain AI
// (punch / grab / flying tackle with the 1.2 s warning, plus the ally-style beam mix), shown on the right-hand HP bars, targetable, damageable and
// respawned ~4 s after he falls. The real Tiger can then not be your ally (parked unless you play him). One body only: re-picking Enemy reuses it.
function ensureTigerFoe() {
  if (tigerFoe && !tigerFoe.disposed) return tigerFoe;
  const src = modelCache?.tiger?.skinned; if (!src) return null; // no rigged Tiger GLB (primitive fallback): no enemy Tiger
  const e = new Hero('tiger', scene, fx);
  if (!e.adoptModels({ skinned: cloneSkinnedGltf(src) })) { e.disposeInstance(); return null; }
  e.def = { ...e.def, villain: true, hp: 2500, grabSpeed: HERO_DEFS.villainC.grabSpeed }; e.hp = e.maxHp = 2500; // after adoptModels, so his beam rig / fire jets are the normal Tiger's
  e.setQuality?.(quality.preset); noShadows(e.rig.root);
  e._tigerFoe = true; e._slot = 2; e.label = 'TIGER (ENEMY)';
  e.isPlayer = false; e.playable = false; e.parked = true; e.setVisible(false);
  villains.push(e); everyone.push(e); combat.brainOf(e);
  tigerFoe = e; return e;
}
function placeTigerFoe(P) {
  const e = ensureTigerFoe(); if (!e) return null;
  e.parked = false; e.playable = false; e.isPlayer = false; e.setVisible(true);
  combat.reset(e, P.pos); combat.respawnNear(e, P, enemyAngle(P, 2, 3), 50);
  return e;
}
// (Enemy Temper Tiger is spawned / parked by reconcileEnemies when Select Enemy is set to / away from 'tiger'.)
// ---- Enemy Centurion / Black Feud (all-selectable roster) ----
// Same approach as the enemy Temper Tiger: ONE dedicated SkeletonUtils clone per character (shared geometry, textures and
// materials with the loaded model: no second download, no duplicate textures), put in `villains` with playable = false so the
// existing villain AI drives it (1.2 s telegraphed punch / grab / tackle mix). Your own / ally body of that character is never
// reused, so the same character can be on both sides at once without shared state.
function ensureHeroFoe(key) {
  const f = heroFoes[key]; if (f && !f.disposed) return f;
  let src = key === 'blackFeud' ? (modelCache?.blackFeud?.skinned || modelCache?.villainA?.skinned) : modelCache?.[key]?.skinned;
  if (!src) return null;
  const e = new Hero(key, scene, fx);
  const cloned = cloneSkinnedGltf(src);
  if (key === 'blackFeud') applyBlackFeudLook(cloned.scene);
  if (!e.adoptModels({ skinned: cloned })) { e.disposeInstance(); return null; }
  e.def = { ...e.def, villain: true, hp: 2500, grabSpeed: HERO_DEFS.villainC.grabSpeed }; e.hp = e.maxHp = 2500; // enemy tuning like the enemy Tiger
  e.setQuality?.(quality.preset); noShadows(e.rig.root);
  e._heroFoe = true; e._slot = 2; e.label = `${e.def.name} (ENEMY)`;
  e.isPlayer = false; e.playable = false; e.parked = true; e.setVisible(false);
  villains.push(e); everyone.push(e); combat.brainOf(e);
  heroFoes[key] = e; return e;
}
function placeHeroFoe(key, P) {
  const e = ensureHeroFoe(key); if (!e) return null;
  e.parked = false; e.playable = false; e.isPlayer = false; e.ko = false; e.hp = e.maxHp;
  e.setVisible(true);
  combat.reset(e, P.pos); combat.respawnNear(e, P, enemyAngle(P, 2, 3), 50);
  if (e.def.noFly) e.state = 'ground';
  return e;
}
function pauseRows() {
  const P = heroes[idx];
  return [
    { label: 'Character', value: P?.def?.name || '' },
    { label: 'Ally', value: ally && ally !== P ? ally.def.name : 'No ally' },
    { label: 'Select Enemy', value: enemyOptionLabel() },
    { label: 'Enemy Number', value: String(enemyCount), disabled: SOLO_ENEMY.includes(enemySelect) }, // applies to Vertrumites / Thrug only (SWAT is always 8)
    { label: 'Resume', value: '' },
  ];
}
function menuState() {
  return { cursor: menuCursor, rows: pauseRows(), note: '' };
}
function openMenu() {
  if (!started) return;
  menuOpen = true; pausedByMenu = !paused; paused = true;
  document.exitPointerLock?.();
  hud.openPause(menuState());
  compass.setVisible(false);
}
function closeMenu() {
  menuOpen = false; hud.closePause();
  if (pausedByMenu) paused = false;
  pausedByMenu = false;
  if (started) compass.setVisible(true);
}
function cycleArr(arr, cur, dir) {
  const i = Math.max(0, arr.findIndex(x => x === cur));
  return arr[(i + dir + arr.length * 8) % arr.length];
}
function applyMenu(dir) { // dir -1 / +1 cycles the selected row; 0 confirms
  const P = heroes[idx], chars = playableRoster('character'), allies = [null, ...allyChoices().map(c => c.key)]; // every roster character, including the one you play (ally clone)
  if (menuCursor === 0) {
    const next = cycleArr(chars, P, dir || 1); if (next && next !== P) switchHero(next.key);
  } else if (menuCursor === 1) {
    const cur = ally && ally !== P ? ally.key : null;
    const next = cycleArr(allies, cur, dir || 1);
    setAlly(next || null);
  } else if (menuCursor === 2) {
    setEnemySelect(cycleArr(ENEMY_OPTIONS.map(o => o.key), enemySelect, dir || 1));
  } else if (menuCursor === 3) {
    if (!SOLO_ENEMY.includes(enemySelect)) setEnemyCount(((enemyCount - 1 + (dir || 1) + MAX_ENEMIES * 4) % MAX_ENEMIES) + 1);
  } else if (dir === 0) closeMenu();
  hud.renderPause(menuState());
}
function handleMenuNav(dt, inp) {
  menuRepeat -= dt;
  const stickY = inp.moveY, stickX = inp.moveX;
  let up = inp.duPressed, down = inp.ddPressed, left = inp.dlPressed, right = inp.drPressed;
  if (menuRepeat <= 0) {
    if (stickY > 0.6) { up = true; menuRepeat = 0.22; }
    else if (stickY < -0.6) { down = true; menuRepeat = 0.22; }
    else if (stickX > 0.6) { right = true; menuRepeat = 0.22; }
    else if (stickX < -0.6) { left = true; menuRepeat = 0.22; }
  }
  const rows = pauseRows(), nRows = rows.length;
  const step = d => { let c = menuCursor; for (let i = 0; i < nRows; i++) { c = (c + d + nRows) % nRows; if (!rows[c].disabled) break; } menuCursor = c; hud.renderPause(menuState()); }; // greyed rows are skipped
  if (up) step(-1);
  if (down) step(1);
  if (left) applyMenu(-1);
  if (right) applyMenu(1);
  if (inp.jumpPressed) applyMenu(0);
  if (inp.cancelPressed) closeMenu();
}
function gpuMemory() {
  const m = renderer.info.memory;
  return { geometries: m.geometries, textures: m.textures };
}
const lockPt = new THREE.Vector3();
const free = h => !h.ragdoll && !h.grabbedBy && !h.slammedBy && !h.legGrabbedBy && !h.tossLock; // (ally toss: allytoss.js moves both bodies)
// Y: extreme slow motion for the world (villains, their attacks, projectiles, particles, debris, traffic); the hero
// you play and the camera keep real time. Eased in/out over ~0.3 s. While a villain holds you, Y is the counter instead.
const SLOWMO = { rate: 0.1, ease: 9, bfEffect: 1.5 }; // Ben t299u: playing as Black Feud, the slow-mo effect (how many times slower the world runs) is 1.5x the default: 10x -> 15x slower
const slow = { on: false, rate: 1, toggles: 0, heldT: 0, byDodge: false, dodgeT: 0, force: false, who: null };
// slow-motion world rate for the hero you play right now: default 0.1 (world 10x slower); Black Feud 0.1 / 1.5 = 0.0667 (world 15x slower)
function slowRateFor(P) { return P?.key === 'blackFeud' ? SLOWMO.rate / SLOWMO.bfEffect : SLOWMO.rate; }
// ally toss (B over a tumbling ally): forces world slow motion for the sequence without touching the Y toggle
const toss = new AllyToss(combat, { onSlow: on => { if (slow.force === on) return; slow.force = on; if (!slow.on) slowmoSound(on); } });
// lock-on dodge that actually evades an attack: world slow motion for a short counter window (Y slow-mo already on: it just stays on)
combat.onDodge = () => { if (slow.on && !slow.byDodge) return; slow.byDodge = true; slow.dodgeT = DODGE.slowT; if (!slow.on) { slow.on = true; slow.toggles++; slowmoSound(true); hud.say('Dodge! Counter'); } };
function setSlowmo(on) { if (slow.on === on) return; slow.on = on; slow.toggles++; slowmoSound(on); hud.say(on ? 'Slow motion' : 'Normal speed'); }
function canToggleSlowmo(P, dt) { // not while held / thrown, nor for 0.6 s after a hold ends (a late counter press shouldn't flip time)
  if (P.grabbedBy || P.legGrabbedBy || P.slammedBy || P.ragdoll || P.action?.type === 'counter') { slow.heldT = 0.6; return false; }
  return (slow.heldT = Math.max(0, slow.heldT - dt)) <= 0;
}
function stepSlowmo(dt) { // ease the world clock in log space so 1 -> 0.1 feels even
  if (slow.byDodge) { slow.dodgeT -= dt; if (slow.dodgeT <= 0) { slow.byDodge = false; if (slow.on) { slow.on = false; slow.toggles++; slowmoSound(false); } } }
  const P = heroes[idx], slowFor = slowRateFor(P); // follows the hero you play, so switching to / away from Black Feud retargets at once
  if (slow.who !== P) { if (slow.who && (slow.on || slow.force) && slowRateFor(slow.who) !== slowFor) slow.rate = slowFor; slow.who = P; } // hero swap during slow motion: the new hero's slow-mo strength applies immediately
  const target = slow.on || slow.force ? slowFor : 1, k = 1 - Math.exp(-dt * SLOWMO.ease * (slow.force && target < slow.rate ? 2.5 : 1)); // (ally toss: snappier drop into slow motion)
  slow.rate = Math.exp(Math.log(slow.rate) + (Math.log(target) - Math.log(slow.rate)) * k);
  if (Math.abs(slow.rate - target) < 0.002) slow.rate = target;
  setWorldRate(slow.rate); hud.slowmo((1 - slow.rate) / (1 - SLOWMO.rate));
}
// Hard floor under the AI's soft spacing: free enemies (not mid-attack / grabbed / thrown) that end up inside each other are eased apart.
const sepTmp = new THREE.Vector3();
function separateEnemies(wdt) {
  const L = activeEnemies().filter(v => !v.ko && !v.entranceT && free(v) && !v.grabbing && !v.legGrabbing && !v.action);
  if (L.length < 2) return;
  const maxStep = 14 * wdt;
  for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
    const a = L[i], b = L[j], R = 2.6 * Math.max(a.def.height, b.def.height) / 1.83;
    sepTmp.copy(a.pos).sub(b.pos); const d = sepTmp.length();
    if (d >= R) continue;
    if (d < 1e-3) sepTmp.set(Math.cos(i * 2.4), 0, Math.sin(i * 2.4)); else sepTmp.divideScalar(d);
    const push = Math.min(maxStep, (R - d) * 0.5);
    a.pos.addScaledVector(sepTmp, push); b.pos.addScaledVector(sepTmp, -push);
  }
}
function combatFrame(dt, inp) {
  combat.prepareInput(dt, inp); // bumper tap vs hold
  const cur = heroes[idx];
  if (inp?.swapPressed && !toss.active && !cur.grabbedBy && !cur.legGrabbedBy && !cur.slammedBy && cur.action?.type !== 'counter') switchHero(); // Tab / Q debug
  const P = heroes[idx];
  // prey() / aiInput run before combat.update(), so publish the current player and ally first.
  // Otherwise a just-swapped hero leaves this.player pointing at the parked previous character,
  // and a force-leg-grab (or any AI attack) can attach to the wrong body.
  combat.player = P;
  Hero.audioHero = P; // before update()/animate(), so flight wind matches the hero you control
  combat.ally = (ally && ally !== P && !ally.disposed && !ally.parked) ? ally : null;
  // B over a ragdolled ally: the ally toss (B no longer ends flight / does anything else this frame)
  if (inp?.cancelPressed && toss.available(P, combat.ally)) { toss.start(P, combat.ally); inp = { ...inp, cancelPressed: false, cancel: false }; }
  if (!toss.active && canToggleSlowmo(P, dt) && inp?.yPressed) { if (slow.byDodge) slow.byDodge = false; else setSlowmo(!slow.on); } // Y during a dodge window: keep the slow motion on // (grabbed: combat.update turns Y into the counter)
  stepSlowmo(dt); const wdt = dt * slow.rate; // world time
  if (free(P)) P.update(dt, P.ko ? NOINP : inp, cam, city);
  setWorldSfx(true);
  for (const v of villains) {
    if (v.disposed || v.playable) continue;
    if (v.entranceT > 0) {
      v.entranceT -= wdt;
      const land = v.entranceLand ?? city.heightAt(v.pos.x, v.pos.z, 2) + 8;
      v.vel.y = Math.max(-70, v.vel.y - 28 * wdt); v.pos.y += v.vel.y * wdt;
      if (v.pos.y <= land || v.entranceT <= 0) { v.pos.y = Math.max(v.pos.y, land); v.vel.set(0, 0, 0); v.entranceT = 0; v.state = 'fly'; }
      if (free(v)) v.update(wdt, NOINP, v.aiCam || { forward: new THREE.Vector3(0, 0, 1), flatForward: new THREE.Vector3(0, 0, 1), right: new THREE.Vector3(-1, 0, 0), yawFacing: v.yaw }, city);
      continue;
    }
    const tgt = combat.prey(v, wdt) || P;
    const ai = v.parked ? NOINP : combat.aiInput(wdt, v, tgt);
    if (free(v)) v.update(wdt, ai, v.aiCam, city);
  }
  if (ally && ally !== P && !ally.disposed && !ally.parked) {
    const ai = ally.tossLock ? NOINP : combat.allyInput(wdt, ally, P);
    if (free(ally)) ally.update(wdt, ai, ally.aiCam, city);
  }
  setWorldSfx(false);
  const live = activeEnemies().filter(v => !v.entranceT); // tests can park a villain out of the fight; disposed / unlocked C are excluded
  combat.ally = (ally && ally !== P && !ally.disposed && !ally.parked) ? ally : null;
  combat.update(dt, P, live, P.ko || P.tossLock ? null : inp, cam.forward, wdt);
  toss.step(dt, P, combat.ally);
  combat.updateLock(dt, P, live, inp);
  const L = combat.lockTarget(); cam.lockTarget = L ? combat.chest(L, lockPt) : null;
  for (const h of [P, ...villains, ally].filter(Boolean)) if (!h.disposed && !free(h)) h.animate(h === P || h.tossRT ? dt : wdt, 0);
  combat._headbuttHeroes = [P, ...villains, ally].filter(Boolean);
  combat.attachHeadbutts();
  for (const v of villains) if (v.legGrabbing) combat.attachLeg(v); // leg grab: ankle pinned to the palm after both poses are evaluated
  if (ally?.legGrabbing) combat.attachLeg(ally);
  // KO / wave cycle: a starter only auto-respawns if the other is not in the fight (parked /
  // disposed, e.g. solo tests). If both are in the fight, a downed starter stays down until the
  // other also falls, then Thrug spawns after the usual 4s wait. A and B do not come back until
  // Thrug is defeated, then the cycle repeats (two weaker enemies, then Thrug, alternating).
  if (P.ko && (P.koT += dt) > 3.2) { combat.reset(P, P.pos.clone().setY(city.heightAt(P.pos.x, P.pos.z))); hud.say('Back on your feet'); }
  for (const v of villains) if (v.ko && !v.disposed && !v.parked && !v.playable) v.koT += wdt;
  stepSwatSpawns();
  if (tigerFoe && !tigerFoe.disposed && enemySelect === 'tiger' && !tigerFoe.parked && tigerFoe.ko && tigerFoe.koT > 4) combat.respawnNear(tigerFoe, P, enemyAngle(P, 2, 3), 50); // enemy Tiger comes back ~4 s after he falls, whatever the wave / Select Enemy mode
  const A = starterOf('villainA'), B = starterOf('villainB');
  const liveC = liveEnemyThrug();
  if (enemySelect !== 'cycle') {
    // Locked to Vertrumites / Thrug: every enemy comes back on its own ~4s after its own KO, at full HP. The wave never advances.
    for (const v of villains) {
      if (v.disposed || v.parked || v.playable || !v.ko || v.koT <= 4 || v.def.swat) continue;
      combat.respawnNear(v, P, enemyAngle(P, v._slot || 0, enemyCount), 45 + 8 * ((v._slot || 0) % 2));
    }
    if (enemySelect === 'swat' && swatCleared()) { disposeSwatSquad(); spawnSwatSquad(P); } // a fresh squad (new spot) 4 s after the last one falls
    separateEnemies(wdt);
  } else {
    // A starter is "in the fight" only if they're not parked / disposed / playable (solo tests park B).
    const starterIn = v => !!(v && !v.disposed && !v.parked && !v.playable);
    const bothStartersDown = starterIn(A) && starterIn(B) && A.ko && B.ko;
    if (wave === 'ab' && bothStartersDown && A.koT > 4 && B.koT > 4) {
      beginThrugWave(P);
    } else if (wave === 'thrug' && liveC && liveC.ko && liveC.koT > 4) {
      finishThrugWave(liveC, P);
    } else if (wave === 'swat') {
      swatWaveT += wdt;
      if (swatCleared() || (swatWaveT > SWAT_WAVE_MAX && !swatNear(P, 70))) finishSwatWave(P);
    } else {
      for (const v of villains) {
        if (!v.ko || v.disposed || v.parked || v.playable || v.koT <= 4) continue;
        if (v.key === 'villainA' || v.key === 'villainB') {
          // A downed starter stays down while the other starter is still in the fight (and while both
          // wait for Thrug). Previously each respawned 4s after their own KO, so unless both fell within
          // 4s of each other the first came back and Thrug never spawned. Only a lone starter (the
          // other parked / disposed, e.g. solo tests) still respawns on their own.
          const other = v === A ? B : A;
          if (bothStartersDown || starterIn(other)) continue;
          combat.respawnNear(v, P);
        }
      }
    }
  }
  const allLive = activeEnemies(), barList = allLive.filter(v => !v.def.swat); // no HP bars for SWATs (they die in one hit; they're on the compass). The player's bar still shows while they're in the fight.
  hud.bars(P, barList, combat.inCombat(P, allLive), dt, combat.lockTarget());
  hud.grab(combat.grabState(P, barList), input.state.hasPad, P.def.style === 'fire');
  const G = [...barList, ally].filter(Boolean).find(v => v.grabbing === P || v.legGrabbing === P);
  hud.counter(!!G && combat.canCounter(P), G || barList[0], camera, dt); // Y prompt over the grabber's head
  hud.allyToss(toss.available(P, combat.ally), combat.ally, camera, input.state.hasPad); // B prompt over the tumbling ally
  hud.telegraph(combat.warningState(camera)); // faint yellow 1.2 s wind-up (CSS + sprite; works with post-processing off)
}
const clock = new THREE.Clock();
let paused = false;
function render() {
  watchdog(); if (contextLost || rebuilding) return;
  try { if (usePost && composer) composer.render(); else renderer.render(scene, camera); justRendered = true; renderErrors = 0; afterRender(); justRendered = false; }
  catch (e) { // a failed render (lost / out-of-memory GPU) must not kill the game loop: retry, then rebuild
    renderErrors++; diag.error('render: ' + (e.message || e));
    if (renderErrors === 3) { rebuildGpuResources('render errors'); prewarmAsync(); } else if (renderErrors === 6) hardRebuild('render keeps failing');
  }
}
function frame() {
  requestAnimationFrame(frame);
  watchdog(); // context-loss watchdog also runs while paused / in the pause menu (no render happens there)
  if (paused && !menuOpen) return; // tests / setPaused: rAF idle; the pause menu still needs tick() for navigation
  tick(clock.getDelta());
}
function tick(raw) { // one full game frame (tests drive it directly with a fixed raw dt)
  const dt = Math.min(raw, 1 / 20);
  const inp = input.update(dt);
  if (inp.anyPressed || inp.superPressed) unlockAudio(); // controller presses (may not count as a gesture everywhere)
  if (started && inp.menuPressed) { if (menuOpen) closeMenu(); else openMenu(); }
  if (menuOpen) { combat.syncBeamSfx(true); handleMenuNav(dt, inp); return; } // world is frozen while the pause menu is open (beam loops fade out too)
  if (inp.hudPressed) hud.toggle();
  if (inp.qualityPressed) hud.say('Graphics: ' + quality.cycle());
  const h = heroes[idx];
  if (!started) { if (assetsReady && inp.anyPressed) begin(); cam.update(dt, { lookX: dt * 0.1, lookY: 0 }, h, city); h.animate(dt, 0); for (const v of villains) if (!v.disposed) v.animate(dt, 0); }
  else {
    combatFrame(dt, inp); cam.update(dt, inp, heroes[idx], city);
  }
  step(dt, raw);
}
function step(dt, raw, noRender) {
  const h = heroes[idx]; Hero.audioHero = h; // only the hero you control plays its looping flight sounds
  const wdt = dt * slow.rate; // world time (slow motion); the player's own speed lines stay real time
  fx.speedLines(dt, h.pos, h.vel, (h.superSpeed && h.state === 'fly') || !!h.action?.dash || (h.action?.type === 'tackle' && h.speed > 120) || (h.superSprint && h.state === 'ground' && Math.hypot(h.vel.x, h.vel.z) > 30) || !!h.dodge, h.def.style === 'fire');
  fx.update(wdt); traffic.update(wdt);
  world.update(wdt, camera, h.pos);
  city.update(camera.position, view);
  const msg = quality.sample(raw); if (msg) hud.say(msg);
  hud.update(h, input.state.hasPad, dt, ` · ${quality.preset.name}`);
  if (!started || menuOpen) compass.setVisible(false);
  else {
    compass.setVisible(true);
    const live = activeEnemies();
    const al = (ally && ally !== h && !ally.disposed && !ally.parked) ? ally : null;
    compass.sync(live.filter(v => !v.def.swat), al, combat.lockTarget()); // (SWATs get their own swat:N markers below, not a second auto pin)
    syncSwatMarkers(combat.lockTarget());
    compass.update(cam.yaw, h.pos);
  }
  if (!noRender) render();
}
frame();
// debug/screenshot hook
window.__game = { heroes, villains, everyone, city, cam, combat, combatFrame, get enemy() { return villains[0]; }, get focus() { return combat.focus(heroes[idx], cam.forward); },
  solo(on = true) { const B = villains[1]; if (on) { combat.reset(B, heroes[idx].pos.clone().add(new THREE.Vector3(2500, 0, 2500)).setY(0)); B.parked = true; } else { B.parked = false; combat.respawnNear(B, heroes[idx]); } }, // tests: park villain B far away
  get other() { return heroes[idx === 0 || idx === 1 ? idx ^ 1 : 0]; }, hud, compass, camera, get active() { return heroes[idx]; }, switchHero, setCharacter, setAlly,
  input, get renderer() { return renderer; }, get composer() { return composer; }, quality, begin, step, render, diag, gfx, hardRebuild, rebuildGpuResources, probeFrame,
  setPaused(v) { paused = v; }, get paused() { return paused; }, get menuOpen() { return menuOpen; },
  get modelCache() { return modelCache; }, disposeSwat: disposeSwatSquad,
  spawnSwatSquad: (n = SWAT_SQUAD) => spawnSwatSquad(heroes[idx], n, true), startSwatWave: () => startSwatWave(heroes[idx]), get swat() { return swatSquad; }, get swatQueued() { return swatQueue.length; },
  openMenu, closeMenu, handleMenuNav, applyMenu, menuState, get menuCursor() { return menuCursor; }, set menuCursor(v) { menuCursor = v; }, get unlockedC() { return cUnlocked; }, get spawnedC() { return cSpawned; }, get villainC() { return villainC; }, get ally() { return ally; }, get enemySelect() { return enemySelect; }, setEnemySelect, get tigerFoe() { return tigerFoe; }, get enemyCount() { return enemyCount; }, setEnemyCount, MAX_ENEMIES, thrugKitStats, keepAssets,
  get heroFoes() { return heroFoes; }, get allyClones() { return allyClones; }, allyChoices, rosterKeys: () => playableRoster().map(h => h.key), enemyOptions: () => ENEMY_OPTIONS.map(o => o.key),
  gpuMemory, spawnVillainC: () => spawnVillainC(heroes[idx]), unlockVillainC, get wave() { return wave; }, get blackFeud() { return blackFeud; }, prepareBlackFeud, get nolan() { return nolan; }, prepareNolan,
  spawnTestEnemy() {
    if (!modelCache?.villainA?.skinned) return null;
    const e = new Hero('villainA', scene, fx);
    e.adoptModels({ skinned: cloneSkinnedGltf(modelCache.villainA.skinned) });
    e.setQuality?.(quality.preset); noShadows(e.rig.root);
    const P = heroes[idx];
    combat.reset(e, P.pos.clone().add(new THREE.Vector3(0, 0, 16))); e.isPlayer = false; e.parked = false; e.setVisible(true);
    villains.push(e); everyone.push(e); combat.brainOf(e);
    return e;
  },
  scene, THREE, gpuProfile, slow, setSlowmo, toss, ALLY_TOSS, SLOWMO, traffic, fx, tick, get contextLosses() { return contextLosses; }, prewarm, get ready() { return assetsReady; }, markReady };
