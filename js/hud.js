const THREE_clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// HUD is hidden by default for a clean cinematic screen. Toggle with H (keyboard) or View/Back (controller).
export class HUD {
  constructor() { this.root = document.getElementById('hud'); this.hero = document.getElementById('hero'); this.stats = document.getElementById('stats'); this.mode = document.getElementById('mode');
    this.charge = document.getElementById('charge'); this.bar = this.charge.firstElementChild; this.hint = document.getElementById('hint'); this.toast = document.getElementById('toast'); this.lastPad = null; this.visible = false; this.toastT = 0;
    this.mcEl = document.getElementById('momentumCallout');
    if (this.mcEl) { this.mcPop = this.mcEl.querySelector('.mc-pop'); this.mcOutline = this.mcEl.querySelector('.mc-outline'); this.mcFill = this.mcEl.querySelector('.mc-fill'); this.mcBar = document.getElementById('bars').firstElementChild; }
    this.momentumTier = 0; this.momentumT = 0; this.momentumTarget = null; this.momentumOwner = null; }
  // minimal combat health bars, only shown while a fight is on: you on the left, both villains stacked on the right
  // (the locked-on villain's bar is marked)
  bars(player, enemies, show, dt, lock = null) {
    if (!Array.isArray(enemies)) enemies = [enemies];
    if (!this.barEl) { const $ = id => document.getElementById(id); this.barEl = $('bars'); this.pBar = $('pBar'); this.pName = $('pName'); this.pHp = $('pHp'); this.op = 0;
      const ids = [['eBox', 'eBar', 'eName', 'eHp'], ['eBox2', 'eBar2', 'eName2', 'eHp2']];
      // Select Enemy can put up to 5 enemies in the fight: clone the second row for rows 3..5 (same look, stacked under the others)
      const src = $('eBox2'), col = src && src.parentElement;
      for (let k = 3; src && col && k <= 5; k++) { const c = src.cloneNode(true); c.id = 'eBox' + k;
        for (const [a, b] of [['eName2', 'eName' + k], ['eHp2', 'eHp' + k], ['eBar2', 'eBar' + k]]) { const el = c.querySelector('#' + a); if (el) el.id = b; }
        col.appendChild(c); ids.push(['eBox' + k, 'eBar' + k, 'eName' + k, 'eHp' + k]); }
      this.eRows = ids.map(([b, r, n, h]) => ({ box: $(b), bar: $(r), name: $(n), hp: $(h) })).filter(r => r.bar); }
    if (!this.barEl) return;
    this.op += ((show ? 1 : 0) - this.op) * Math.min(1, dt * 4);
    this.barEl.style.opacity = this.op.toFixed(3); this.barEl.style.display = this.op < 0.01 ? 'none' : 'flex';
    if (this.op < 0.01) return;
    const col = h => h.def.color || (h.def.style === 'fire' ? '#ff7a30' : '#ffe6a0');
    this.pBar.style.width = Math.max(0, 100 * player.hp / player.maxHp) + '%'; this.pBar.style.background = col(player); this.pName.textContent = player.def.name;
    if (this.pHp) this.pHp.textContent = `${Math.max(0, Math.ceil(player.hp))} / ${player.maxHp}`;
    this.eRows.forEach((r, i) => {
      const e = enemies[i]; if (r.box) r.box.style.display = e ? '' : 'none'; if (!e) return;
      r.bar.style.width = Math.max(0, 100 * e.hp / e.maxHp) + '%'; r.bar.style.background = col(e); r.name.textContent = e.label || e.def.name;
      if (r.hp) r.hp.textContent = `${Math.max(0, Math.ceil(e.hp))} / ${e.maxHp}`;
      if (r.box) { r.box.classList.toggle('lk', e === lock); r.box.classList.toggle('ko', !!e.ko); }
    });
  }
  // choke-grab timer bar + prompts (always shown, even with the HUD hidden)
  grab(st, pad, fire) {
    if (!this.gEl) { this.gEl = document.getElementById('grabUI'); this.gBar = document.getElementById('grabBar'); this.gTitle = document.getElementById('grabTitle'); this.gHint = document.getElementById('grabHint'); this.gCh = document.getElementById('grabCharge'); }
    if (!this.gEl) return;
    if (!st) { if (this.gEl.style.display !== 'none') this.gEl.style.display = 'none'; return; }
    this.gEl.style.display = 'block';
    this.gBar.style.width = (100 * st.left / st.max).toFixed(1) + '%'; this.gBar.style.background = st.left < 1.5 ? '#ff5a3a' : (fire ? '#ff9a40' : '#ffe6a0');
    const ch = st.mode === 'punch'; this.gCh.style.display = ch ? 'block' : 'none'; if (ch) { this.gCh.firstElementChild.style.width = (100 * st.charge).toFixed(0) + '%'; this.gCh.firstElementChild.style.background = fire ? '#ff6a20' : '#fff4c8'; }
    if (st.role === 'victim') { this.gTitle.textContent = 'GRABBED!'; this.gHint.innerHTML = pad ? '<b class="yb">Y</b> counter' : '<b>Z</b> counter'; return; }
    this.gTitle.textContent = { hold: `CHOKE HOLD  ${st.left.toFixed(1)}s`, punch: 'CHARGING…', spin: 'SPINNING…', toss: 'TOSSING…', slam: 'FACE SLAM!' }[st.mode] || '';
    this.gHint.innerHTML = st.mode !== 'hold' ? (st.mode === 'punch' ? 'release to punch' : '') : pad ? `<b>A</b> face slam · <b>X</b> charged punch · <b>B</b> ${st.thrug ? 'toss' : 'spin throw'} · <b>LS</b> ↑ forward drive` : `<b>Space</b> face slam · <b>X</b> charged punch · <b>E</b> ${st.thrug ? 'toss' : 'spin throw'} · <b>W</b> forward drive`;
  }
  // world-anchored Y prompt above the grabber's head (only while they are holding you)
  counter(show, enemy, camera, dt) {
    if (!this.cEl) { this.cEl = document.getElementById('counterY'); this.cv = null; }
    if (!this.cEl) return;
    this.counterVisible = this.anchor(this.cEl, show && !!enemy, enemy, camera, enemy ? (this.cv || (this.cv = enemy.pos.clone())) : null);
  }
  // ally toss: the same prompt (B, "THROW") over your ally while they tumble after a hit
  allyToss(show, ally, camera, pad) {
    if (!this.tEl) { this.tEl = document.getElementById('tossB'); this.tv = null; this.tPad = null; }
    if (!this.tEl) return;
    if (show && this.tPad !== pad) { this.tPad = pad; this.tEl.firstElementChild.textContent = pad ? 'B' : 'E'; }
    this.tossVisible = this.anchor(this.tEl, show && !!ally, ally, camera, ally ? (this.tv || (this.tv = ally.pos.clone())) : null);
  }
  anchor(el, show, enemy, camera, p) {
    let vis = false;
    if (show) {
      const head = enemy.anim?.B?.('head');
      if (head) { enemy.rig.root.updateMatrixWorld(true); head.getWorldPosition(p); } else p.copy(enemy.pos).setY(enemy.pos.y + enemy.def.height);
      p.y += 0.55 * enemy.def.height / 1.83;
      p.project(camera);
      if (p.z < 1 && Math.abs(p.x) < 1.2 && Math.abs(p.y) < 1.2) {
        const x = THREE_clamp((p.x * 0.5 + 0.5) * innerWidth, 40, innerWidth - 40), y = THREE_clamp((-p.y * 0.5 + 0.5) * innerHeight, 70, innerHeight - 20);
        el.style.left = x.toFixed(1) + 'px'; el.style.top = y.toFixed(1) + 'px'; vis = true;
      }
    }
    const d = vis ? 'block' : 'none'; if (el.style.display !== d) el.style.display = d;
    return vis;
  }
  toggle() { this.visible = !this.visible; this.root.style.display = this.hint.style.display = this.visible ? 'block' : 'none'; if (this.momentumTier) this.placeMomentum(); }
  // slow-motion screen cue (CSS overlay, so it works with post-processing off too): cool blue vignette (no backdrop-filter: too costly on Xbox),
  // strength k = 0..1 follows the time ramp
  slowmo(k) {
    if (!this.smEl) { const d = document.createElement('div'); d.id = 'slowmo';
      d.style.cssText = 'position:fixed;inset:0;pointer-events:none;opacity:0;display:none;background:radial-gradient(ellipse at center,rgba(40,70,110,.06) 45%,rgba(15,30,60,.55) 100%)';
      const cv = document.querySelector('canvas'); document.body.insertBefore(d, cv ? cv.nextSibling : document.body.firstChild); this.smEl = d; this.smK = -1; } // (inserted right above the 3D view, under the HUD)
    k = Math.round(THREE_clamp(k, 0, 1) * 100) / 100; if (k === this.smK) return; this.smK = k;
    this.smEl.style.display = k > 0 ? 'block' : 'none'; this.smEl.style.opacity = k.toFixed(2);
  }
  // faint yellow damage telegraph (Ben): a soft screen-edge tint toward the attacking villain. CSS overlay so it
  // works with the Xbox-safe profile (no post-processing). Keep it low-opacity and small — not a full-screen flash.
  telegraph(st) {
    if (!this.tgEl) { const d = document.createElement('div'); d.id = 'atkWarn';
      d.style.cssText = 'position:fixed;inset:0;pointer-events:none;opacity:0;display:none;z-index:4';
      const cv = document.querySelector('canvas'); document.body.insertBefore(d, cv ? cv.nextSibling : document.body.firstChild); this.tgEl = d; this.tgSig = ''; }
    if (!st || !st.on) { if (this.tgSig !== 'off') { this.tgEl.style.display = 'none'; this.tgEl.style.opacity = '0'; this.tgSig = 'off'; } return; }
    const px = (50 + st.sx * 42).toFixed(1), py = (50 - st.sy * 42).toFixed(1);
    const sig = `${st.on}|${px}|${py}|${st.k.toFixed(2)}`;
    if (sig === this.tgSig) return; this.tgSig = sig;
    this.tgEl.style.background = `radial-gradient(ellipse 70% 70% at ${px}% ${py}%, rgba(255,220,90,0) 40%, rgba(255,205,60,${(0.28 * st.k).toFixed(3)}) 100%)`;
    this.tgEl.style.display = 'block'; this.tgEl.style.opacity = (0.9).toFixed(2);
  }
  // Pause menu: simple HTML/CSS overlay (Xbox-safe, no post-processing, no backdrop-filter).
  ensurePause() {
    if (this.pm) return;
    const css = document.createElement('style');
    css.textContent = `#pauseMenu{position:fixed;inset:0;z-index:20;display:none;align-items:center;justify-content:center;background:rgba(6,10,18,.72);font-family:Segoe UI,Arial,sans-serif;color:#fff}`
      + `#pauseMenu .box{min-width:min(640px,88vw);max-width:880px;padding:28px 32px 22px;background:rgba(8,14,24,.92);border:2px solid #fff4;border-radius:14px;box-shadow:0 12px 40px #000a}`
      + `#pauseMenu h2{margin:0 0 18px;letter-spacing:.28em;font-size:clamp(22px,2.4vw,36px);text-align:center}`
      + `#pauseMenu .row{display:flex;justify-content:space-between;align-items:center;gap:24px;padding:12px 16px;margin:6px 0;border-radius:8px;font-size:clamp(18px,1.8vw,28px);letter-spacing:.08em}`
      + `#pauseMenu .row.sel{background:#ffd40022;border:2px solid #ffd400;box-shadow:0 0 16px #ffbf0044}`
      + `#pauseMenu .row .val{color:#ffe08a;font-weight:700}`
      + `#pauseMenu .row.dis{opacity:.38}#pauseMenu .row.dis .val{color:#aab}`
      + `#pauseMenu .hint{margin-top:16px;text-align:center;opacity:.8;font-size:clamp(13px,1.2vw,18px);letter-spacing:.04em;line-height:1.45}`
      + `#pauseMenu .note{margin-top:8px;text-align:center;opacity:.65;font-size:clamp(12px,1.1vw,16px)}`;
    document.head.appendChild(css);
    const d = document.createElement('div'); d.id = 'pauseMenu';
    d.innerHTML = '<div class="box"><h2>PAUSED</h2><div id="pmRows"></div><div class="hint">D-pad / left stick move · A select · B / Menu / Esc resume</div><div class="note" id="pmNote"></div></div>';
    document.body.appendChild(d);
    this.pm = d; this.pmRows = d.querySelector('#pmRows'); this.pmNote = d.querySelector('#pmNote');
  }
  openPause(st) { this.ensurePause(); this.pm.style.display = 'flex'; this.renderPause(st); }
  closePause() { if (this.pm) this.pm.style.display = 'none'; }
  renderPause(st) {
    if (!this.pmRows) return;
    this.pmRows.innerHTML = (st.rows || []).map((r, i) =>
      `<div class="row${i === st.cursor ? ' sel' : ''}${r.disabled ? ' dis' : ''}"><span>${r.label}</span><span class="val">${r.value || ''}</span></div>`
    ).join('');
    if (this.pmNote) this.pmNote.textContent = st.note || '';
  }
  say(msg) { this.toast.textContent = msg; this.toast.style.opacity = 1; this.toastT = 2; }
  // Reusable momentum callout. One DOM element, driven by game time; no per-frame DOM creation.
  showMomentum(tier, target, owner) {
    if (!this.mcEl) return;
    tier = Math.max(1, Math.min(3, Math.round(tier) || 1));
    this.momentumTier = tier; this.momentumT = 0; this.momentumTarget = target; this.momentumOwner = owner;
    const label = tier === 3 ? 'X3' : tier === 2 ? 'X2' : 'X1';
    this.mcOutline.textContent = label; this.mcFill.textContent = label;
    this.mcEl.classList.toggle('max', tier === 3);
    this.mcEl.style.display = 'block'; this.mcEl.style.opacity = '1'; this.mcOpacity = 1;
    this.placeMomentum();
    this.mcPop.style.transform = 'scale(1.28) rotate(-4deg) skewX(-12deg)';
  }
  placeMomentum() {
    if (!this.mcEl) return;
    const r = this.mcBar.getBoundingClientRect();
    let left = Math.max(16, Math.min(32, innerWidth * .02));
    let bottom = Math.max(14, innerHeight * .02) + Math.max(15, Math.min(30, innerWidth * .0155)) * 1.4 + Math.max(9, Math.min(16, innerWidth * .008)) + 3;
    if (r.height > 0) { left = r.left; bottom = r.bottom; }
    if (this.visible && this.root.style.display !== 'none') {
      const hr = this.root.getBoundingClientRect();
      if (hr.height > 0) bottom = Math.max(bottom, hr.bottom);
    }
    this.mcEl.style.left = Math.round(left + 12) + 'px';
    this.mcEl.style.top = Math.ceil(bottom + 27) + 'px';
    this.mcW = innerWidth; this.mcH = innerHeight; this.mcHud = this.visible;
  }
  clearMomentum(resetCounts = false) {
    if (!this.mcEl) return;
    if (resetCounts && this.momentumTarget) { this.momentumTarget.momentumHits = 0; this.momentumTarget.momentumTier = 0; this.momentumTarget.momentumFireX3 = false; }
    this.momentumTier = 0; this.momentumT = 0; this.momentumTarget = null; this.momentumOwner = null;
    this.mcEl.style.display = 'none'; this.mcEl.style.opacity = '0'; this.mcOpacity = 0;
    this.mcEl.classList.remove('max');
  }
  updateMomentum(h, dt) {
    if (!this.momentumTier) return;
    if (h !== this.momentumOwner) { this.clearMomentum(true); return; }
    this.momentumT += Math.max(0, dt || 0);
    const t = this.momentumT;
    if (t >= 1.9) { this.clearMomentum(); return; }
    // The optional detailed HUD fills its text after the toggle; follow changes in its height.
    const extraHeight = this.visible ? this.root.offsetHeight : 0;
    if (this.mcW !== innerWidth || this.mcH !== innerHeight || this.mcHud !== this.visible || extraHeight !== this.mcExtraHeight) {
      this.placeMomentum(); this.mcExtraHeight = extraHeight;
    }
    if (t <= .26) {
      let scale = 1, rot = 0;
      if (t < .24) {
        const k = t / .24;
        if (k < .55) { const q = k / .55; scale = 1.28 - .34 * q; rot = -4 + 5 * q; }
        else { const q = (k - .55) / .45; scale = .94 + .06 * q; rot = 1 - q; }
      }
      this.mcPop.style.transform = 'scale(' + scale.toFixed(3) + ') rotate(' + rot.toFixed(2) + 'deg) skewX(-12deg)';
    }
    const op = t <= 1.5 ? 1 : Math.max(0, 1 - (t - 1.5) / .4);
    if (op !== this.mcOpacity) { this.mcOpacity = op; this.mcEl.style.opacity = op.toFixed(3); }
  }
  update(h, pad, dt, extra = '') {
    if ((this.toastT -= dt) < 0 && this.toast.style.opacity !== '0') this.toast.style.opacity = 0;
    if (!this.visible) { this.updateMomentum(h, dt); return; }
    this.hero.textContent = h.def.name; this.hero.style.color = h.def.style === 'fire' ? '#ff7a30' : '#ffe6a0';
    this.stats.textContent = `${Math.round(h.speed * 2.237)} mph   ·   ALT ${Math.round(h.pos.y)} m`;
    this.mode.textContent = h.modeLabel + extra;
    this.charge.style.display = h.charge > 0 ? 'block' : 'none'; this.bar.style.width = (h.charge * 100) + '%';
    if (pad !== this.lastPad) { this.lastPad = pad;
      this.hint.innerHTML = pad
        ? 'L-stick move · R-stick camera · <b>A</b> jump/fly (Tiger: hold &amp; release = mega leap · Centurion: hold = take off) · <b>RT</b> (hold) roar blast / eye beams · <b>LT</b> tackle · <b>X</b> dash punch · <b>RB</b> boost/sprint · <b>LS</b> (click) sonic boom → super speed while flying · <b>RS</b> (click) lock on · locked on: tap <b>LB</b> / <b>RB</b> dodge left / right (slow-mo only if you evade an attack; hold still descends / boosts), flick <b>RS</b> ←/→ = switch villain · <b>A A</b> (double-tap while tumbling) recover · <b>LT</b> hit → choke grab · <b>LB</b> descend · <b>B</b> stop flying · <b>D-pad ←/→</b> switch hero · <b>Y</b> slow motion (while grabbed: counter) · <b>View</b> HUD'
        : 'WASD move · Mouse camera · <b>Space</b> jump/fly · <b>Left click/F</b> (hold) roar blast / eye beams · <b>Right click/R</b> tackle · <b>X/V</b> dash punch · <b>Shift</b> boost · <b>B</b> sonic boom (while flying) · <b>T/middle click</b> lock on · locked on: <b>Shift+A / Shift+D</b> dodge (slow-mo only if you evade an attack), <b>[ / ]</b> switch villain · <b>Space Space</b> (tumbling) recover · <b>C</b> descend · <b>E</b> stop flying · <b>Tab/Q</b> switch hero · <b>Z</b> slow motion (while grabbed: counter) · <b>H</b> HUD · <b>G</b> graphics'; }
    this.updateMomentum(h, dt);
  }
}
