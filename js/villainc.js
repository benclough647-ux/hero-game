// Villain C: cloned from Villain A's loaded GLB (shared geometry, no second download),
// unique suit look, scale-up, dispose helpers. Flight-pose hook lives on the Hero def
// (see heroes.js): a later fly clip / flyBones drop-in can replace A's pose.
import * as THREE from 'three';
import { guardCanvas, guarded } from './texguard.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

const TEX_KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap', 'lightMap'];

export function cloneSkinnedGltf(gltf) {
  const scene = cloneSkinned(gltf.scene);
  return { scene, animations: gltf.animations, asset: gltf.asset, parser: gltf.parser, userData: gltf.userData };
}

export function collectAssets(root, geos = new Set(), texs = new Set()) {
  root?.traverse(o => {
    if (o.geometry) geos.add(o.geometry);
    const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    for (const m of mats) {
      if (!m) continue;
      for (const k of TEX_KEYS) if (m[k]?.isTexture) texs.add(m[k]);
      if (m.uniforms) for (const u of Object.values(m.uniforms)) if (u?.value?.isTexture) texs.add(u.value);
    }
  });
  return { geos, texs };
}

function canvasTexture(canvas, src) {
  // Always allocate a fresh Texture. tex.clone() shares TextureSource in r160, so the painted
  // canvas would not be what the mesh samples (or would overwrite Villain A's source).
  const t = new THREE.Texture(canvas);
  t.needsUpdate = true;
  t.flipY = !!src?.flipY;
  t.colorSpace = src?.colorSpace ?? THREE.SRGBColorSpace;
  t.wrapS = src?.wrapS ?? THREE.ClampToEdgeWrapping;
  t.wrapT = src?.wrapT ?? THREE.ClampToEdgeWrapping;
  t.minFilter = src?.minFilter ?? THREE.LinearMipmapLinearFilter;
  t.magFilter = src?.magFilter ?? THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = src?.anisotropy || 8;
  return t;
}

function cloneMaterials(scene) {
  const seen = new Map();
  scene.traverse(o => {
    if (!o.isMesh || !o.material) return;
    const many = Array.isArray(o.material);
    const list = many ? o.material : [o.material];
    const out = list.map(m => {
      if (!m) return m;
      if (!seen.has(m)) seen.set(m, m.clone());
      return seen.get(m);
    });
    o.material = many ? out : out[0];
  });
  return { list: [...seen.values()], map: seen };
}

function paintHead(tex) {
  const img = tex.image; if (!img) return tex;
  const w = img.width, h = img.height; if (!w || !h) return tex;
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const im = ctx.getImageData(0, 0, w, h), d = im.data;
  // Darken short hair to black; thicken the existing moustache by darkening nearby dark-brown pixels
  const hair = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < hair.length; i++, p += 4) {
    const r = d[p], g = d[p + 1], b = d[p + 2];
    const luma = 0.3 * r + 0.59 * g + 0.11 * b;
    if (luma < 85 && r < 90) hair[i] = 1;
  }
  const dil = new Uint8Array(hair);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    if (hair[y * w + x]) continue;
    const r = d[(y * w + x) * 4], g = d[(y * w + x) * 4 + 1], b = d[(y * w + x) * 4 + 2];
    const luma = 0.3 * r + 0.59 * g + 0.11 * b;
    if (luma > 150) continue;
    if (hair[(y) * w + x - 1] || hair[(y) * w + x + 1] || hair[(y - 1) * w + x] || hair[(y + 1) * w + x]) dil[y * w + x] = 2;
  }
  for (let i = 0, p = 0; i < hair.length; i++, p += 4) {
    if (hair[i]) {
      d[p] = Math.max(6, d[p] * 0.35); d[p + 1] = Math.max(6, d[p + 1] * 0.35); d[p + 2] = Math.max(6, d[p + 2] * 0.35);
    } else if (dil[i] === 2) {
      d[p] = 18; d[p + 1] = 14; d[p + 2] = 12;
    }
  }
  ctx.putImageData(im, 0, 0);
  return guardCanvas(canvasTexture(canvas, tex), () => paintHead(tex).image); // (redraws the head if the GPU wiped the canvas)
}

function partFromBone(name) {
  const n = String(name || '').toLowerCase();
  if (n.startsWith('hand') || /^(thumb|index|middle|ring|pinky)/.test(n)) return 1;
  if (n.startsWith('forearm')) return 2;
  if (n.startsWith('upper_arm') || n.startsWith('upperarm')) return 3;
  if (n.startsWith('shoulder') || n.startsWith('clavicle')) return 4;
  if (n === 'upper_chest' || n.startsWith('upper_chest')) return 4;
  if (n === 'chest') return 5;
  if (n.startsWith('spine') || n === 'hips') return 6;
  if (n.startsWith('neck') || n.startsWith('head')) return 7;
  if (n.startsWith('thigh')) return 8;
  if (n.startsWith('shin')) return 9;
  if (n.startsWith('foot') || n.startsWith('toe')) return 10;
  return 0;
}

function makePartTexture(bones) {
  const data = new Uint8Array(64 * 4);
  for (let i = 0; i < 64; i++) {
    const id = i < bones.length ? partFromBone(bones[i].name) : 0;
    data[i * 4] = id;
    data[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(data, 64, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  t.name = 'thrug_bone_parts';
  return t;
}

// Official sheet colours (sRGB 0-1). Converted to linear in the shader.
const THRUG_CHUNK = /* glsl */ `
  uniform sampler2D uThrugPartTex;
  varying vec3 vThrugBind;
  varying vec4 vThrugSI;
  varying vec4 vThrugSW;
  float thrugSolidRed = 0.0;
  float thrugCloth = 0.0;

  float thrugPartId(float idx) {
    return texture2D(uThrugPartTex, vec2((idx + 0.5) / 64.0, 0.5)).r * 255.0;
  }
  float thrugW(float id) {
    float acc = 0.0;
    if (abs(thrugPartId(vThrugSI.x) - id) < 0.5) acc += vThrugSW.x;
    if (abs(thrugPartId(vThrugSI.y) - id) < 0.5) acc += vThrugSW.y;
    if (abs(thrugPartId(vThrugSI.z) - id) < 0.5) acc += vThrugSW.z;
    if (abs(thrugPartId(vThrugSI.w) - id) < 0.5) acc += vThrugSW.w;
    return acc;
  }
  vec3 thrugSrgb(vec3 c) {
    // Self-contained sRGB -> linear so we do not depend on a Three encodings define.
    vec3 lo = c / 12.92;
    vec3 hi = pow(max((c + 0.055) / 1.055, vec3(0.0)), vec3(2.4));
    return mix(hi, lo, step(c, vec3(0.04045)));
  }
  void applyThrugSuit(inout vec4 diffuseColor, inout float metalnessFactor, inout float roughnessFactor) {
    vec3 bp = vThrugBind;
    float y = bp.y, x = bp.x, z = bp.z;

    // Bare hands keep the original skin albedo. Require a bind-pose position
    // out on the arm — some back-plate verts carry leftover hand weights and
    // must not keep the white armour albedo in the red field.
    if (thrugW(1.0) > 0.28 && abs(x) > 0.40 && y < 0.50) return;
    thrugCloth = 1.0;

    // Bind-pose anchors (this GLB is in ~[-1,1], feet ~-1, knee ~-0.39, hips ~0.09,
    // chest ~0.45, upper_chest ~0.65, neck ~0.82). Classification uses this
    // un-morphed position, so a later thrug_muscle morph keeps the same regions.
    const float Y_BOOT = -0.50;
    const float Y_CUFF = -0.40;
    const float Y_BELT0 = 0.08;
    const float Y_BELT1 = 0.19;
    const float Y_YOKE_C = 0.555;
    const float Y_YOKE_S = 0.685;
    const float EDGE = 0.008;

    float wFore = thrugW(2.0);
    float wUArm = thrugW(3.0);
    float wSh = thrugW(4.0);
    float wChest = thrugW(5.0);
    float wTorso = thrugW(6.0);
    float wNeck = thrugW(7.0);
    float wThigh = thrugW(8.0);
    float wShin = thrugW(9.0);
    float wFoot = thrugW(10.0);
    float wBody = wChest + wTorso + wSh;

    // V / shoulder-cap yoke: lower in the centre, higher out on the shoulders.
    // Front keeps the sheet's V. The back hem is higher and nearly straight so
    // the mid-back red is not cut by the front V (white/grey gash in the red).
    float yokeBottom = mix(Y_YOKE_C, Y_YOKE_S, smoothstep(0.0, 0.22, abs(x)));
    float backHem = mix(0.640, 0.700, smoothstep(0.0, 0.28, abs(x)));
    yokeBottom = mix(yokeBottom, backHem, 1.0 - smoothstep(-0.02, 0.06, z));
    float belowYoke = 1.0 - smoothstep(yokeBottom - EDGE, yokeBottom + EDGE, y);
    float aboveBelt = smoothstep(Y_BELT1 - EDGE, Y_BELT1 + EDGE, y);

    float collar = smoothstep(0.22, 0.40, wNeck);
    float yoke = (1.0 - belowYoke) * smoothstep(0.18, 0.40, wBody) * (1.0 - smoothstep(0.28, 0.45, wUArm));
    yoke = max(yoke, collar);

    // Red: whole chest + abdomen (under the yoke down to the belt) and full upper arms.
    // Bind-Y is the main test so mixed bone weights cannot leave grey/white specks
    // in the pecs, mid-back or upper arms. Limbs that are clearly not the torso
    // (forearm, legs) stay out; everything else in the band is solid red.
    float notLimb = 1.0 - smoothstep(0.35, 0.55, wFore + wThigh + wShin + wFoot);
    float redTorso = belowYoke * aboveBelt * notLimb;
    float redArm = smoothstep(0.10, 0.20, wUArm) * (1.0 - smoothstep(0.38, 0.50, wFore));
    float red = max(redTorso, redArm);

    // Thin grey centre line on the front, yoke down to the belt.
    float line = (1.0 - smoothstep(0.015, 0.026, abs(x))) * smoothstep(0.03, 0.07, z);
    line *= belowYoke * aboveBelt * smoothstep(0.18, 0.40, wChest + wTorso);

    float belt = smoothstep(Y_BELT0 - EDGE, Y_BELT0 + EDGE, y) * (1.0 - smoothstep(Y_BELT1 - EDGE, Y_BELT1 + EDGE, y));
    belt *= smoothstep(0.18, 0.40, wTorso + wChest);

    float boot = max(smoothstep(0.28, 0.48, wFoot),
                     smoothstep(0.28, 0.48, wShin) * (1.0 - smoothstep(Y_BOOT - EDGE, Y_BOOT + EDGE, y)));
    float cuff = smoothstep(0.28, 0.48, wShin)
               * smoothstep(Y_BOOT - EDGE, Y_BOOT + EDGE, y)
               * (1.0 - smoothstep(Y_CUFF - EDGE, Y_CUFF + EDGE, y));

    // Sharp elbow cut between red upper arm and silver guard.
    float guard = smoothstep(0.38, 0.50, wFore);

    vec3 COL_GREY  = thrugSrgb(vec3(0.698, 0.714, 0.737));
    vec3 COL_RED   = thrugSrgb(vec3(0.776, 0.149, 0.180));
    vec3 COL_BELT  = thrugSrgb(vec3(0.400, 0.416, 0.435));
    vec3 COL_LINE  = thrugSrgb(vec3(0.730, 0.745, 0.769));
    vec3 COL_BOOT  = thrugSrgb(vec3(0.070, 0.070, 0.078));
    vec3 COL_CUFF  = thrugSrgb(vec3(0.659, 0.675, 0.698));
    vec3 COL_GUARD = thrugSrgb(vec3(0.860, 0.880, 0.910));

    vec3 col = COL_GREY;
    col = mix(col, COL_RED, clamp(red, 0.0, 1.0));
    col = mix(col, COL_GREY, clamp(yoke, 0.0, 1.0));
    col = mix(col, COL_LINE, clamp(line, 0.0, 1.0));
    col = mix(col, COL_BELT, clamp(belt, 0.0, 1.0));
    // Front pentagon plate, painted on the surface (no intersecting decal).
    float ppx = x / 0.062;
    float ppy = (y - 0.132) / 0.050;
    float inPent = 0.0;
    if (ppy >= -1.05 && ppy <= 0.78 && z > 0.06 && (wTorso + wChest) > 0.2) {
      float phw = ppy < 0.12 ? 0.86 : 0.86 * (1.0 - (ppy - 0.12) / 0.93);
      inPent = 1.0 - smoothstep(phw - 0.06, phw + 0.02, abs(ppx));
      if (ppy < -1.0) inPent *= 1.0 - smoothstep(-1.05, -0.95, -ppy-1.0);
    }
    vec3 COL_PLATE = thrugSrgb(vec3(0.855, 0.875, 0.900));
    col = mix(col, COL_PLATE, clamp(inPent, 0.0, 1.0));
    col = mix(col, COL_CUFF, clamp(cuff, 0.0, 1.0));
    col = mix(col, COL_BOOT, clamp(boot, 0.0, 1.0));
    col = mix(col, COL_GUARD, clamp(guard, 0.0, 1.0));

    // The red field must stay solid — broken only by the thin grey centre line
    // and the emblem mesh. Snap any in-field fragment to pure red so leftover
    // grey mixes, albedo luma, or overlapping-shell disagreement cannot speck it.
    float keep = max(max(line, yoke), max(max(belt, inPent), max(guard, max(boot, cuff))));
    float solidRed = red * (1.0 - keep);
    thrugSolidRed = step(0.12, solidRed);
    col = mix(col, COL_RED, thrugSolidRed);

    float luma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    float shade = mix(0.93, 1.0, smoothstep(0.0, 0.2, luma));
    shade = mix(shade, 1.0, step(0.12, solidRed));
    diffuseColor.rgb = col * shade;

    // No leftover Villain-A armour metalness (that flashed white in the red).
    // Guards stay slightly metallic; the cloth is matte. Red is fully dielectric.
    metalnessFactor = mix(0.0, 0.22, clamp(guard, 0.0, 1.0));
    metalnessFactor *= (1.0 - step(0.12, solidRed));
    roughnessFactor = mix(0.70, 0.48, clamp(guard, 0.0, 1.0));
    roughnessFactor = mix(roughnessFactor, 0.58, clamp(boot, 0.0, 1.0));
    roughnessFactor = mix(roughnessFactor, 0.78, step(0.12, solidRed));
  }
`;

function installThrugSuitShader(material, partTex) {
  if (!material || material.userData.thrugSuit) return;
  material.userData.thrugSuit = true;
  material.userData.uThrugPartTex = partTex;
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    if (typeof prev === 'function') prev(shader, renderer);
    shader.uniforms.uThrugPartTex = { value: partTex };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vThrugBind;
varying vec4 vThrugSI;
varying vec4 vThrugSW;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vThrugBind = position;
#ifdef USE_SKINNING
vThrugSI = skinIndex;
vThrugSW = skinWeight;
#else
vThrugSI = vec4(0.0);
vThrugSW = vec4(0.0);
#endif`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${THRUG_CHUNK}`)
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
applyThrugSuit(diffuseColor, metalnessFactor, roughnessFactor);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
if (!(dot(normal, normal) > 0.01)) normal = vec3(0.0, 0.0, 1.0);
else normal = normalize(normal);`
      )
      .replace(
        '#include <opaque_fragment>',
        `// Cloth: unlit-stable colour so overlapping plate folds cannot z-fight to white.
// A tiny facing term, identical on both layers, keeps a bit of form.
if (thrugCloth > 0.5) {
  outgoingLight = diffuseColor.rgb * 0.90;
}
#include <opaque_fragment>`
      );
  };
  material.customProgramCacheKey = () => 'thrug-suit-v12';
  material.needsUpdate = true;
}

function makeEmblemTexture() {
  const s = 512;
  const c = document.createElement('canvas'); c.width = s; c.height = s;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, s, s);
  const cx = s / 2, cy = s / 2, r = s * 0.49;
  const g = ctx.createRadialGradient(cx - r * 0.22, cy - r * 0.28, r * 0.08, cx, cy, r);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.55, '#eef0f3');
  g.addColorStop(1, '#c5c9d0');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#8b9098';
  ctx.lineWidth = s * 0.016;
  ctx.stroke();
  // Dark stylised U + vertical bar (official sheet monogram)
  ctx.strokeStyle = '#141418';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = s * 0.078;
  const L = r * 0.50;
  ctx.beginPath();
  ctx.moveTo(cx - L * 0.40, cy - L * 0.48);
  ctx.lineTo(cx - L * 0.40, cy + L * 0.12);
  ctx.quadraticCurveTo(cx - L * 0.40, cy + L * 0.58, cx, cy + L * 0.58);
  ctx.quadraticCurveTo(cx + L * 0.40, cy + L * 0.58, cx + L * 0.40, cy + L * 0.12);
  ctx.lineTo(cx + L * 0.40, cy - L * 0.48);
  ctx.stroke();
  ctx.lineWidth = s * 0.070;
  ctx.beginPath();
  ctx.moveTo(cx + L * 0.72, cy - L * 0.50);
  ctx.lineTo(cx + L * 0.72, cy + L * 0.56);
  ctx.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  t.flipY = true;
  t.anisotropy = 8;
  t.name = 'thrug_emblem';
  return t;
}

function makePentagonGeometry(r) {
  const shape = new THREE.Shape();
  // House pentagon, point down, in XY (faces +Z).
  const pts = [
    [-0.82, 0.72], [0.82, 0.72], [0.82, 0.08], [0, -1], [-0.82, 0.08],
  ];
  shape.moveTo(pts[0][0] * r, pts[0][1] * r);
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0] * r, pts[i][1] * r);
  shape.closePath();
  const geo = new THREE.ShapeGeometry(shape);
  geo.computeVertexNormals();
  return geo;
}

function attachToBone(skinned, boneName, object, modelPos) {
  const bones = skinned.skeleton?.bones; if (!bones) return false;
  const bone = bones.find(b => b.name === boneName);
  if (!bone) return false;
  const inv = skinned.skeleton.boneInverses[bones.indexOf(bone)];
  if (!inv) return false;
  object.position.copy(modelPos).applyMatrix4(inv);
  // Local rotation: face the skinned mesh's +Z (character forward) in bind pose.
  // Do not use boneInverse's 3x3 for directions — it carries a non-uniform scale.
  skinned.skeleton.pose();
  skinned.updateMatrixWorld(true);
  bone.add(object);
  skinned.updateMatrixWorld(true);
  const parentQ = new THREE.Quaternion();
  bone.getWorldQuaternion(parentQ);
  const meshQ = new THREE.Quaternion();
  skinned.getWorldQuaternion(meshQ);
  object.quaternion.copy(parentQ).invert().multiply(meshQ);
  object.castShadow = false;
  object.receiveShadow = false;
  return true;
}

// The emblem's texture, material and geometry live in the shared Thrug kit; each Thrug only gets its own Mesh node.
function attachThrugDecals(scene, kit) {
  let skinned = null;
  scene.traverse(o => { if (!skinned && o.isSkinnedMesh && o.skeleton) skinned = o; });
  if (!skinned) return;
  if (!kit.emblemMat) {
    const emblemMap = guarded(makeEmblemTexture);
    kit.unique.push(emblemMap);
    kit.emblemMat = new THREE.MeshStandardMaterial({
      map: emblemMap, roughness: 0.38, metalness: 0.28, emissive: 0x222226, emissiveIntensity: 0.25,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    kit.emblemGeo = new THREE.CircleGeometry(0.070, 48);
  }
  const emblem = new THREE.Mesh(kit.emblemGeo, kit.emblemMat);
  emblem.name = 'thrug_emblem';
  emblem.userData.keepVisible = true;
  emblem.renderOrder = 1;
  // High on the chest front, just under the yoke, in bind-pose model space.
  attachToBone(skinned, 'chest', emblem, new THREE.Vector3(0, 0.548, 0.32));
}

// Shared Thrug look (built by the first applyVillainCLook call, reused by every later Thrug): suit / head / eye materials,
// the painted head canvas, the bone-part data texture and the emblem are created ONCE. Further Thrugs (wave clones, extra
// enemies) are plain SkeletonUtils clones whose meshes just point at these same materials; only the skeleton, morph
// influences and the emblem Mesh node are per instance.
let thrugKit = null;
export function thrugSharedAssets() {
  const geos = new Set(), texs = new Set(), mats = new Set();
  if (!thrugKit) return { geos, texs, mats };
  for (const m of thrugKit.matMap.values()) { mats.add(m); for (const k of TEX_KEYS) if (m[k]?.isTexture) texs.add(m[k]); }
  for (const t of thrugKit.unique) texs.add(t);
  if (thrugKit.emblemMat) { mats.add(thrugKit.emblemMat); geos.add(thrugKit.emblemGeo); }
  return { geos, texs, mats };
}
export function thrugKitStats() { return thrugKit ? { materials: thrugKit.matMap.size, uniqueTextures: thrugKit.unique.length } : null; }

function applyThrugKit(scene) {
  const kit = thrugKit;
  let bodySkinned = null;
  scene.traverse(o => {
    if (o.isSkinnedMesh && /cent_body/i.test(o.name || '')) bodySkinned = bodySkinned || o;
    if (/cape/i.test(o.name || '')) { o.visible = false; o.userData.forceHidden = true; }
    if (o.isMesh && o.material) {
      const swap = m => (m && kit.matMap.get(m)) || m;
      o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
    }
  });
  attachThrugDecals(scene, kit);
  scene.userData.thrugPaint = { mode: 'shader', shared: true, meshes: bodySkinned ? [bodySkinned.name] : [] };
  scene.userData.uniqueTextures = kit.unique;
  return scene;
}

function hasOwnThrugModel(scene) {
  let own = false;
  scene.traverse(o => {
    if (!o.isMesh || !o.material) return;
    const list = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of list) if (m && /^thrug_/i.test(m.name || '')) own = true;
  });
  return own;
}

export function applyVillainCLook(scene) {
  if (hasOwnThrugModel(scene)) {
    scene.traverse(o => { if (/cape/i.test(o.name || '')) { o.visible = false; o.userData.forceHidden = true; } });
    scene.userData.thrugPaint = { mode: 'glb', shared: true };
    return scene;
  }
  if (thrugKit) return applyThrugKit(scene);
  const cm = cloneMaterials(scene), mats = cm.list;
  let bodySkinned = null;
  scene.traverse(o => {
    if (o.isSkinnedMesh && /cent_body/i.test(o.name || '')) bodySkinned = bodySkinned || o;
    // Official sheet has no cape — hide it on Thrug's clone only (A/B keep theirs).
    if (/cape/i.test(o.name || '')) { o.visible = false; o.userData.forceHidden = true; }
  });
  const unique = [];
  const partTex = bodySkinned ? makePartTexture(bodySkinned.skeleton.bones) : null;
  if (partTex) unique.push(partTex);

  const painted = new Map();
  for (const m of mats) {
    const name = m.name || '';
    if (/cloth/i.test(name)) { m.visible = false; m.opacity = 0; m.transparent = true; continue; }
    if (m.map && /head/i.test(name) && !painted.has(m.map)) {
      const t = paintHead(m.map); painted.set(m.map, t); m.map = t; unique.push(t);
    } else if (painted.has(m.map)) {
      m.map = painted.get(m.map);
    }
  }
  // Suit regions live in a Thrug-only material shader (bind-pose position + bone
  // weights, smoothstep edges). Do not paint cuts into the shared atlas.
  if (partTex) {
    const suited = new Set();
    scene.traverse(o => {
      if (!o.isSkinnedMesh || !/cent_body/i.test(o.name || '')) return;
      const list = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      for (const m of list) {
        if (!m || suited.has(m) || /head|eye|cloth/i.test(m.name || '')) continue;
        installThrugSuitShader(m, partTex);
        // Thrug-only: drop the shared armour metalness/roughness maps and tame
        // the normal so specular streaks cannot show through the red.
        m.metalness = 0;
        m.metalnessMap = null;
        m.roughness = 0.70;
        m.emissive.setHex(0x000000);
        m.emissiveIntensity = 0;
        m.emissiveMap = null;
        // The shared armour normal map has degenerate tangents on overlapping
        // back-plate / yoke folds; those light as white NaN streaks in the red.
        m.normalMap = null;
        if (m.normalScale) m.normalScale.set(0, 0);
        suited.add(m);
      }
    });
  }
  const kit = { matMap: cm.map, unique, emblemMat: null, emblemGeo: null };
  attachThrugDecals(scene, kit);
  thrugKit = kit;
  scene.userData.thrugPaint = { mode: 'shader', meshes: bodySkinned ? [bodySkinned.name] : [] };
  scene.userData.uniqueTextures = unique;
  return scene;
}
