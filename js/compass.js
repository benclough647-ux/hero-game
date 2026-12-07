// GTA-style heading ribbon at the top of the screen. 2D canvas overlay (Xbox-safe: no extra
// WebGL pass, no post-processing). Scrolls with the camera yaw, with N/E/S/W ticks and markers
// for live enemies (red), the ally (blue), and any custom id registered through addMarker.
//
// Marker API (cheap enough for a SWAT wave of 8 plus the current villains):
//   compass.addMarker(id, { getPosition, target, color, kind, label })
//   compass.removeMarker(id)
//   compass.addMarkers([{ id, ...opts }, ...])
//   compass.removeMarkers(ids)          // array of ids
//   compass.removePrefix('swat:')       // drop a whole squad in one call
// A squad can also register a single red group pin at the spawn centroid:
//   compass.addMarker('swat-wave', { target: centroid, kind: 'group', label: 'SWAT' })
//   compass.removeMarker('swat-wave')
export const CompassMath = {
  SPAN: Math.PI, // 180° of heading is visible; 90° off-centre sits at the bar edge
  HALF: Math.PI / 2,
  NORTH: Math.PI, // world -Z, matching the default camera yaw
  wrap(a) { const t = Math.PI * 2; a = ((a + Math.PI) % t + t) % t - Math.PI; return a === -Math.PI ? Math.PI : a; },
  bearing(fromX, fromZ, toX, toZ) { return Math.atan2(toX - fromX, toZ - fromZ); },
  relative(fromX, fromZ, toX, toZ, yaw) { return this.wrap(this.bearing(fromX, fromZ, toX, toZ) - yaw); },
  // t in [-1, 1] and u in [0, 1] (0 = left, 1 = right). Camera-right is the right side of the bar.
  // |rel| > 90° (behind you) clamps to the nearer edge; edge is -1 left, +1 right, 0 on the bar.
  place(rel, halfSpan = this.HALF) { return this.placeInto(rel, {}, halfSpan); },
  placeInto(rel, out, halfSpan = this.HALF) {
    const x = -rel;
    out.edge = x > halfSpan ? 1 : x < -halfSpan ? -1 : 0;
    out.t = Math.max(-1, Math.min(1, x / halfSpan));
    out.u = (out.t + 1) * 0.5;
    out.rel = rel;
    return out;
  },
};

const CARDINALS = [[CompassMath.NORTH, 'N'], [Math.PI / 2, 'E'], [0, 'S'], [-Math.PI / 2, 'W']];
const AUTO_ENEMY = '#ff3b3a', AUTO_ALLY = '#3ec7ff', LOCK_RING = '#ffd400';

export class Compass {
  constructor() {
    this.markers = new Map(); this._ids = new WeakMap(); this._seq = 0; this._last = []; this._sig = ''; this._visible = false;
    this._w = 0; this._h = 0;
    const css = document.createElement('style');
    css.textContent = '#compass{position:fixed;left:50%;top:6px;transform:translateX(-50%);width:min(640px,58vw);height:32px;z-index:6;pointer-events:none;display:none}'
      + '#compass canvas{width:100%;height:100%;display:block}'
      + '#bars{top:max(40px,calc(2vh + 28px))!important}';
    document.head.appendChild(css);
    const el = document.createElement('div'); el.id = 'compass';
    const cv = document.createElement('canvas'); el.appendChild(cv);
    document.body.appendChild(el);
    this.el = el; this.cv = cv; this.ctx = cv.getContext('2d'); this.math = CompassMath;
  }

  // opts: { getPosition, target, color, kind, label }
  // If `target` is set (an object with .pos, or a {x,z} point), getPosition is optional.
  addMarker(id, opts = {}) {
    const idS = String(id);
    const kind = opts.kind || 'custom';
    const color = opts.color || (kind === 'ally' ? AUTO_ALLY : (kind === 'enemy' || kind === 'group' ? AUTO_ENEMY : '#fff'));
    const target = opts.target || opts.ref || null;
    const getPosition = opts.getPosition || null;
    this.markers.set(idS, { id: idS, getPosition, target, color, kind, label: opts.label || '', auto: !!opts.auto, lock: !!opts.lock });
    this._sig = '';
    return this;
  }
  removeMarker(id) { this.markers.delete(String(id)); this._sig = ''; return this; }
  addMarkers(list) {
    for (const item of list || []) {
      if (!item) continue;
      if (Array.isArray(item)) this.addMarker(item[0], item[1] || {});
      else this.addMarker(item.id, item);
    }
    return this;
  }
  removeMarkers(ids) {
    if (typeof ids === 'string') return this.removePrefix(ids);
    for (const id of ids || []) this.removeMarker(id);
    return this;
  }
  removePrefix(prefix) {
    const p = String(prefix);
    for (const id of this.markers.keys()) if (id.startsWith(p)) this.markers.delete(id);
    this._sig = '';
    return this;
  }
  hasMarker(id) { return this.markers.has(String(id)); }
  // snapshot: the live row pool is reused every frame, so callers get copies
  listMarkers() { return this._last.map(r => ({ id: r.id, kind: r.kind, color: r.color, label: r.label, lock: r.lock, dist: r.dist, t: r.t, u: r.u, edge: r.edge, rel: r.rel })); }
  setVisible(on) {
    this._visible = !!on;
    const d = on ? 'block' : 'none';
    if (this.el.style.display !== d) this.el.style.display = d;
  }
  get visible() { return this._visible; }

  // Keep auto markers in sync with the current fight: one red pin per live (not KO) enemy, one blue
  // pin for the ally. Custom markers (addMarker without auto) are left alone, so a SWAT squad can
  // register a single red group marker — or eight unit markers — without the fight loop wiping them.
  sync(enemies, ally, lock = null) {
    const seen = new Set();
    for (const e of enemies || []) {
      if (!e || e.ko || e.disposed || e.parked) continue;
      const id = this._idFor(e, 'enemy'); seen.add(id);
      const m = this.markers.get(id);
      if (!m) this.addMarker(id, { target: e, color: AUTO_ENEMY, kind: 'enemy', auto: true });
      else { m.target = e; m.lock = e === lock; }
    }
    if (ally && !ally.ko && !ally.disposed && !ally.parked) {
      const id = 'ally'; seen.add(id);
      const m = this.markers.get(id);
      if (!m || m.target !== ally) this.addMarker(id, { target: ally, color: AUTO_ALLY, kind: 'ally', auto: true });
    }
    for (const [id, m] of this.markers) if (m.auto && !seen.has(id)) this.removeMarker(id);
  }

  update(yaw, from) {
    if (!this._visible) { this._last.length = 0; this._sig = ''; return this._last; }
    const fx = from?.x ?? 0, fz = from?.z ?? 0;
    const w = Math.max(1, this.el.clientWidth | 0), h = Math.max(1, this.el.clientHeight | 0);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const placed = this._last;
    let n = 0, nearDist = Infinity, nearId = null, sigBits = '';
    for (const m of this.markers.values()) {
      const p = _pos(m); if (!p) continue;
      const dist = Math.hypot(p.x - fx, p.z - fz);
      const rel = CompassMath.relative(fx, fz, p.x, p.z, yaw);
      const row = placed[n] || (placed[n] = {});
      CompassMath.placeInto(rel, row);
      row.id = m.id; row.kind = m.kind; row.color = m.color; row.label = m.label; row.lock = !!m.lock; row.dist = dist;
      sigBits += `${row.id}:${row.u.toFixed(3)}:${row.edge}:${row.lock ? 1 : 0}:${dist | 0};`;
      if ((m.kind === 'enemy' || m.kind === 'group') && dist < nearDist) { nearDist = dist; nearId = m.id; }
      n++;
    }
    placed.length = n;
    if (n > 1) placed.sort(_byDist);
    const sig = `${yaw.toFixed(3)}|${w}x${h}|${dpr}|${nearId || ''}|${n}|${sigBits}`;
    if (sig === this._sig && this.cv.width === (w * dpr | 0)) return placed;
    this._sig = sig;
    if (this.cv.width !== (w * dpr | 0) || this.cv.height !== (h * dpr | 0)) { this.cv.width = w * dpr | 0; this.cv.height = h * dpr | 0; }
    this._draw(w, h, dpr, yaw, placed, nearId, nearDist);
    return placed;
  }

  _idFor(obj, prefix) {
    let id = this._ids.get(obj);
    if (!id) { id = prefix + ':' + (++this._seq); this._ids.set(obj, id); }
    return id;
  }

  _draw(w, h, dpr, yaw, placed, nearId, nearDist) {
    const ctx = this.ctx, barY = 1, barH = 18, r = 5;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    ctx.beginPath(); _rr(ctx, 0.5, barY, w - 1, barH, r);
    ctx.fillStyle = 'rgba(6,10,18,0.78)'; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.save(); ctx.beginPath(); _rr(ctx, 1, barY, w - 2, barH, r - 0.5); ctx.clip();

    const fade = u => { const e = Math.min(u, 1 - u) / 0.08; return e < 1 ? Math.max(0.15, e) : 1; };
    const xOf = u => u * w;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 24; i++) {
      const head = CompassMath.wrap(i * (Math.PI / 12));
      const pl = CompassMath.place(CompassMath.wrap(head - yaw));
      if (pl.edge) continue;
      const x = xOf(pl.u), a = fade(pl.u);
      const cardinal = !(i % 6), major = !(i % 3);
      ctx.globalAlpha = a;
      ctx.fillStyle = cardinal ? '#ffe08a' : '#fff';
      ctx.fillRect(x - 0.6, barY + 1.5, 1.2, cardinal ? 5 : major ? 4 : 2.5);
      if (cardinal) {
        const lab = CARDINALS.find(c => Math.abs(CompassMath.wrap(c[0] - head)) < 1e-6);
        if (lab) {
          ctx.font = `700 ${lab[1] === 'N' ? 13 : 11}px Segoe UI,Arial,sans-serif`;
          ctx.fillStyle = lab[1] === 'N' ? '#ffe08a' : '#f4f7ff';
          ctx.shadowColor = '#000'; ctx.shadowBlur = 3;
          ctx.fillText(lab[1], x, barY + 12);
          ctx.shadowBlur = 0;
        }
      }
    }
    ctx.globalAlpha = 1;

    for (const p of placed) {
      const x = xOf(p.u), dScale = Math.max(0.55, Math.min(1.15, 1.12 - p.dist / 420));
      const alpha = Math.max(0.5, Math.min(1, 1.05 - p.dist / 650)) * (p.edge ? 0.95 : fade(p.u));
      ctx.globalAlpha = alpha;
      const s = 5 * dScale * (p.lock ? 1.2 : 1);
      if (p.edge) _chevron(ctx, x, barY + barH * 0.5, s + 1.5, p.edge, p.color);
      else if (p.kind === 'group') _square(ctx, x, barY + barH * 0.5, s, p.color, p.lock);
      else _diamond(ctx, x, barY + barH * 0.5, s, p.color, p.lock);
    }
    ctx.globalAlpha = 1;
    ctx.restore();

    ctx.fillStyle = '#ffe08a';
    ctx.beginPath();
    ctx.moveTo(w * 0.5, barY + barH - 1); ctx.lineTo(w * 0.5 - 4, barY + barH + 4); ctx.lineTo(w * 0.5 + 4, barY + barH + 4);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 1; ctx.stroke();

    if (nearId && Number.isFinite(nearDist)) {
      ctx.font = '700 11px Segoe UI,Arial,sans-serif';
      ctx.fillStyle = 'rgba(255,210,160,0.95)'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.shadowColor = '#000'; ctx.shadowBlur = 3;
      ctx.fillText(`${Math.round(nearDist)} m`, w * 0.5, barY + barH + 4);
      ctx.shadowBlur = 0;
    }
  }
}

function _pos(m) {
  let p = null;
  try { p = m.getPosition ? m.getPosition() : (m.target && m.target.pos) || m.target; } catch (e) { p = null; }
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return null;
  return p;
}
function _byDist(a, b) { return a.dist - b.dist; }
function _rr(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y); ctx.arcTo(x + w, y, x + w, y + h, rr); ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr); ctx.arcTo(x, y, x + w, y, rr); ctx.closePath();
}
function _diamond(ctx, x, y, s, color, lock) {
  ctx.beginPath(); ctx.moveTo(x, y - s); ctx.lineTo(x + s * 0.75, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s * 0.75, y); ctx.closePath();
  ctx.fillStyle = color; ctx.fill();
  ctx.strokeStyle = lock ? LOCK_RING : 'rgba(0,0,0,0.65)'; ctx.lineWidth = lock ? 2.2 : 1; ctx.stroke();
  if (lock) { ctx.beginPath(); ctx.arc(x, y, s + 2.4, 0, Math.PI * 2); ctx.strokeStyle = LOCK_RING; ctx.lineWidth = 1.2; ctx.stroke(); }
}
function _square(ctx, x, y, s, color, lock) {
  ctx.fillStyle = color; ctx.fillRect(x - s * 0.7, y - s * 0.7, s * 1.4, s * 1.4);
  ctx.strokeStyle = lock ? LOCK_RING : 'rgba(0,0,0,0.65)'; ctx.lineWidth = lock ? 2.2 : 1;
  ctx.strokeRect(x - s * 0.7, y - s * 0.7, s * 1.4, s * 1.4);
}
function _chevron(ctx, x, y, s, dir, color) {
  const d = dir < 0 ? -1 : 1, inset = d < 0 ? s + 2 : -s - 2;
  const cx = x + inset;
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.moveTo(cx + d * s, y); ctx.lineTo(cx - d * s * 0.4, y - s * 0.85); ctx.lineTo(cx - d * s * 0.4, y + s * 0.85); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.65)'; ctx.lineWidth = 1; ctx.stroke();
}
