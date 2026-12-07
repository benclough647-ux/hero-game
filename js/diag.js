// Tiny graphics diagnostics: a one-line corner note on a WebGL context loss / error, and a debug panel (F3, or View + both stick clicks held) with the renderer's memory / texture counts. Events are also kept in localStorage so the next session
// can say what happened last time (an Xbox page reload after a GPU crash otherwise loses all evidence).
import * as THREE from 'three';
const KEY = 'hc_gfx_log', MB = 1048576;
const BPP = { // compressed formats: bits per pixel
  33776: 4, 33777: 4, 33778: 8, 33779: 8, 35840: 4, 35841: 2, 35842: 4, 35843: 2, 36196: 4, 37492: 4, 37494: 4, 37496: 8, 37808: 8, 37809: 6.4, 37810: 5.12, 36492: 8, 36494: 8, 37840: 8,
};
function texBytes(t) {
  const im = t.image, mm = t.mipmaps && t.mipmaps.length;
  let w = im?.width || im?.videoWidth || (t.isCompressedTexture ? t.mipmaps?.[0]?.width : 0), h = im?.height || im?.videoHeight || (t.isCompressedTexture ? t.mipmaps?.[0]?.height : 0);
  if (!w || !h) return 0;
  let bits = 32; // RGBA8
  if (t.isCompressedTexture) bits = BPP[t.format] ?? 8;
  else if (t.type === THREE.HalfFloatType) bits = 64; else if (t.type === THREE.FloatType) bits = 128;
  else if (t.format === THREE.RedFormat || t.format === THREE.AlphaFormat || t.format === THREE.LuminanceFormat) bits = 8;
  else if (t.format === THREE.RGFormat) bits = 16;
  let bytes = w * h * bits / 8;
  const mips = t.isCompressedTexture ? (mm ? mm : 1) > 1 : (t.generateMipmaps && t.minFilter !== THREE.NearestFilter && t.minFilter !== THREE.LinearFilter);
  return mips ? bytes * 4 / 3 : bytes;
}
export function estimateTextureMemory(textures, targets = []) { // rough GPU bytes from dimensions + format
  let tex = 0; const seen = new Set(); let n = 0;
  for (const t of textures) { if (!t || seen.has(t)) continue; seen.add(t); n++; tex += texBytes(t); }
  let rt = 0; for (const r of targets) { if (!r) continue; const s = r.samples || 1; rt += r.width * r.height * ((r.texture?.type === THREE.HalfFloatType ? 8 : 4) + 4) * Math.max(1, s) * (r.texture ? 1 : 1); }
  return { textures: n, textureMB: tex / MB, targetMB: rt / MB };
}
export class Diag {
  constructor() {
    this.counts = { lost: 0, restored: 0, rebuilds: 0, blank: 0, errors: 0, wiped: 0 }; this.lastError = ''; this.provider = null; this.visible = /[?&]diag\b/.test(location.search);
    this.history = []; this.prev = [];
    try { this.prev = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) {}
    const el = this.el = document.createElement('div'); el.id = 'gfxDiag';
    el.style.cssText = 'position:fixed;right:10px;bottom:54px;max-width:46vw;font:11px/1.35 Consolas,Menlo,monospace;color:#cfe;background:#0007;padding:2px 6px;border-radius:3px;pointer-events:none;white-space:pre;display:none;z-index:50;text-align:left';
    document.body.appendChild(el); this.noteTimer = 0; this.noteText = ''; this.sticky = false;
    addEventListener('keydown', e => { if (e.code === 'F3') { e.preventDefault(); this.toggle(); } });
    addEventListener('error', e => this.error('js: ' + (e.message || e.error)));
    addEventListener('unhandledrejection', e => this.error('promise: ' + (e.reason?.message || e.reason)));
    this.timer = setInterval(() => this.refresh(), 500);
    // controller: hold View + both stick clicks for half a second (works in game and in the pause menu, no input-map changes)
    let held = 0; setInterval(() => { try { const gp = [...(navigator.getGamepads?.() || [])].find(p => p && p.connected); const b = i => !!gp?.buttons[i]?.pressed;
      if (b(8) && b(10) && b(11)) { held += 0.1; if (held >= 0.5 && held < 0.65) this.toggle(); } else held = 0; } catch (e) {} }, 100);
    // previous session ended with a graphics problem: say so for a few seconds
    const bad = this.prev.filter(x => /lost|rebuild|blank|error|wiped/.test(x[1]));
    if (bad.length) this.note(`Last session: ${bad.slice(-3).map(x => x[1]).join(', ')} (F3, or hold View + both stick clicks)`, 12000);
  }
  save() { try { localStorage.setItem(KEY, JSON.stringify([...this.prev, ...this.history].slice(-16))); } catch (e) {} }
  event(type, detail = '', level = 'info') {
    const t = new Date(), stamp = [t.getHours(), t.getMinutes(), t.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
    this.history.push([stamp, type, String(detail).slice(0, 120)]); if (this.history.length > 12) this.history.shift();
    this.save();
    (level === 'warn' ? console.warn : console.info)('[gfx]', type, detail);
  }
  error(msg) { this.counts.errors++; this.lastError = String(msg).slice(0, 140); this.event('error', msg, 'warn'); this.note('Graphics/JS error: ' + this.lastError, 8000); }
  note(text, ms = 8000, sticky = false) {
    this.noteText = text; this.sticky = sticky; clearTimeout(this.noteTimer);
    if (!sticky) this.noteTimer = setTimeout(() => { this.noteText = ''; this.refresh(); }, ms);
    this.refresh();
  }
  clearNote() { this.noteText = ''; this.sticky = false; clearTimeout(this.noteTimer); this.refresh(); }
  toggle(v) { this.visible = v ?? !this.visible; this.refresh(); return this.visible; }
  lines() {
    const L = [], c = this.counts;
    if (this.noteText) L.push(this.noteText);
    if (this.visible) {
      const s = this.provider ? this.provider() : {};
      L.push(`GFX lost ${c.lost} restored ${c.restored} rebuilds ${c.rebuilds} blank ${c.blank} wiped ${c.wiped} err ${c.errors}`);
      if (s.mem) L.push(`mem geom ${s.mem.geometries} tex ${s.mem.textures} prog ${s.programs}  calls ${s.render?.calls} tris ${s.render?.triangles}`);
      if (s.est) L.push(`tex ~${s.est.textureMB.toFixed(0)} MB (${s.est.textures} unique) + targets ~${s.est.targetMB.toFixed(0)} MB`);
      if (s.misc) L.push(s.misc);
      if (this.lastError) L.push('last err: ' + this.lastError);
      for (const x of [...this.prev.slice(-3), ...this.history].slice(-6)) L.push(`${x[0]} ${x[1]} ${x[2]}`);
    }
    return L;
  }
  refresh() { const L = this.lines(); this.el.style.display = L.length ? 'block' : 'none'; if (L.length) this.el.textContent = L.join('\n'); }
}
