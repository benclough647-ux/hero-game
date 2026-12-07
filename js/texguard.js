// Canvas-texture guard. A 2D canvas that lives in GPU memory can be wiped when the GPU resets (Xbox Edge does this); the WebGL
// restore path would then re-upload a blank picture. Painted textures register a way to redraw themselves (guardCanvas); after
// a context restore verifyCanvasTextures() compares each canvas with a tiny 8x8 fingerprint taken right after it was painted and
// redraws any that were wiped.
import * as THREE from 'three';
const registry = []; // WeakRef<Texture>
let scratch = null;
function signature(canvas) {
  try {
    if (!canvas?.width || !canvas?.height) return null;
    if (!scratch) { scratch = document.createElement('canvas'); scratch.width = scratch.height = 8; scratch.ctx = scratch.getContext('2d', { willReadFrequently: true }); }
    scratch.ctx.clearRect(0, 0, 8, 8); scratch.ctx.drawImage(canvas, 0, 0, 8, 8);
    return scratch.ctx.getImageData(0, 0, 8, 8).data.slice();
  } catch (e) { return null; }
}
const isCanvas = im => typeof HTMLCanvasElement !== 'undefined' && im instanceof HTMLCanvasElement;
export function restamp(tex) { if (isCanvas(tex.image)) tex.userData.__sig = signature(tex.image); }
// factory() returns a freshly painted CanvasTexture / Texture(canvas); its canvas can be re-made at any time
export function guardCanvas(tex, redraw) {
  tex.userData.redraw = redraw; restamp(tex); registry.push(new WeakRef(tex)); return tex;
}
// convenience: build a texture from a factory and make it self-repairing
export function guarded(factory) {
  return guardCanvas(factory(), () => { const f = factory(); const im = f.image; f.dispose(); return im; });
}
function diff(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; }
export function wipedCanvasTextures() { // textures whose canvas no longer matches what was painted
  const out = [];
  for (const r of registry) { const t = r.deref(); if (!t || !isCanvas(t.image) || !t.userData.__sig) continue;
    const s = signature(t.image); if (s && diff(s, t.userData.__sig) > 6) out.push(t); }
  return out;
}
// returns { checked, wiped, redrawn, unfixable }
export function verifyCanvasTextures() {
  const res = { checked: 0, wiped: 0, redrawn: 0, unfixable: 0 };
  for (let i = registry.length - 1; i >= 0; i--) { if (!registry[i].deref()) registry.splice(i, 1); }
  for (const r of registry) { const t = r.deref(); if (!t || !isCanvas(t.image) || !t.userData.__sig) continue; res.checked++;
    const s = signature(t.image); if (!s || diff(s, t.userData.__sig) <= 6) continue;
    res.wiped++;
    if (typeof t.userData.redraw === 'function') { try { const im = t.userData.redraw(); if (im) { t.image = im; t.needsUpdate = true; restamp(t); res.redrawn++; continue; } } catch (e) { console.warn('canvas redraw failed', t.name, e); } }
    res.unfixable++; }
  return res;
}
export const canvasTextureCount = () => registry.filter(r => r.deref()).length;
