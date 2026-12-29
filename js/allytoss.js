// Ally toss (t205u): while your ally is tumbling in a ragdoll after a hit, a B prompt (the counter prompt's style) shows over
// their head. B: the world drops into slow motion (everyone but you), you fly to the ally, grab them, spin once and hurl
// them at the enemy (lock target, else the nearest). The ally rights itself mid-air into a flight tackle, homes in and
// rams the enemy with extra momentum. Impact: a wind boom for Centurion / Thrug allies, a fire boom for a Tiger ally
// (keyed to the THROWN ally). Normal time comes back on impact (or on any abort).
// Cheap: no new meshes or materials; reuses the tackle clip, the ragdoll pose and the existing boom effects.
import * as THREE from 'three';

export const ALLY_TOSS = {
  range: 160,        // m: the prompt only shows within this distance of the player
  flySpeed: 150,     // m/s min approach speed (real time)
  flyT: 0.45,        // s: approach always arrives within about this
  flyMax: 0.9,       // s: hard cap on the approach (snap to the ally)
  grabT: 0.14,       // s: grab beat before the spin
  spinT: 0.55,       // s: one full turn
  spinR: 1.7,        // m: ally's distance from the player while swung
  throwSpeed: 210,   // m/s: thrown ally's speed
  turn: 14,          // 1/s homing steer rate
  hitR: 3.0,         // m: chest-to-chest contact radius (swept)
  maxFlight: 1.3,    // s: no contact by then: the ally just recovers into flight
  dmg: 45,           // ~ a strong punch
  kb: 260,           // knockback impulse (divided by target mass) -> big launch
  kbUp: 0.18,
  spin: 14,
  rebound: 18,       // m/s the ally bounces back off the enemy
};

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const t1 = V(), t2 = V(), t3 = V(), _q = new THREE.Quaternion(), _ax = V();
const ease = u => u * u * (3 - 2 * u);
const yawOf = d => Math.atan2(d.x, d.z);

export class AllyToss {
  constructor(combat, opts = {}) { this.c = combat; this.s = null; this.log = []; this.onSlow = opts.onSlow || (() => {}); this.last = null; }
  get active() { return !!this.s; }
  get slowWanted() { return !!this.s && this.s.phase !== 'done'; }
  // the move can start: ally tumbling from a hit, player free to act
  available(P, A) {
    if (this.s || !P || !A || A === P || A.ko || A.disposed || A.parked || !A.ragdoll || A.grabbedBy || A.legGrabbedBy || A.slammedBy) return false;
    if (P.ko || P.ragdoll || P.grabbedBy || P.legGrabbedBy || P.slammedBy || P.grabbing || P.legGrabbing || P.dodge || P.finishedBy) return false;
    if (P.action && P.action.type !== 'punch' && P.action.type !== 'blast') return false; // mid-counter / grab / finisher / tornado: no
    if (P.action?.beam) return false;
    return P.pos.distanceTo(A.pos) <= ALLY_TOSS.range;
  }
  target(P, A, fwd) {
    const c = this.c, L = c.lockTarget();
    if (L && !L.ko && !L.disposed) return L;
    let best = null, bd = 1e9; const from = A ? A.pos : P.pos;
    for (const e of c.enemies || []) { if (!e || e.ko || e.disposed || e.parked || e === A || e === P || e.entranceT > 0) continue; const d = e.pos.distanceTo(from); if (d < bd) { bd = d; best = e; } }
    return best;
  }
  start(P, A) {
    const c = this.c;
    if (P.action) { c.clearWarn?.(P); P.action = null; }
    P.endSprint?.(); P.endSuper?.();
    P.tossLock = true; A.tossLock = true;
    P.state = 'fly'; P.vel.set(0, 0, 0);
    P.action = { type: 'tackle', toss: true, t: 0, dur: 99 }; // tackle clip: both arms reach out (no combat logic: actionStep skips toss)
    this.s = { phase: 'fly', t: 0, P, A, tgt: this.target(P, A), d0: P.pos.distanceTo(A.pos), from: P.pos.clone() };
    this.onSlow(true);
    this.ev('start', { ally: A.key, target: this.s.tgt?.key || null });
    c.stats.hits.push({ t: c.t, kind: 'allyTossStart', amount: 0, target: A.key, attacker: P.key });
  }
  ev(kind, extra = {}) { const e = { kind, t: +this.c.t.toFixed(3), wt: +(this.c.wt || 0).toFixed(3), ...extra }; this.log.push(e); if (this.log.length > 40) this.log.shift(); }
  abort(why) {
    const s = this.s; if (!s) return; const { P, A } = s;
    if (A.tossHeld) { A.tossHeld = false; if (!A.ragdoll && !A.ko) { A.vel.set(0, 2, 0); this.c.startRagdoll(A, 4); } }
    if (A.action?.toss) A.action = null;
    if (P.action?.toss) P.action = null;
    P.tossLock = false; A.tossLock = false; A.tossRT = false;
    if (!P.ragdoll && !P.grabbedBy && !P.legGrabbedBy && !P.ko) { P.state = 'fly'; P.vel.multiplyScalar(0.1); }
    this.ev('abort', { why }); this.last = { result: 'abort', why, ally: A.key };
    this.s = null; this.onSlow(false);
  }
  finish(result, extra = {}) {
    const s = this.s; if (!s) return; const { P, A } = s;
    if (P.action?.toss) P.action = null;
    if (A.action?.toss) A.action = null;
    P.tossLock = false; A.tossLock = false; A.tossRT = false; A.tossHeld = false;
    P.state = 'fly'; P.vel.set(0, 0, 0);
    this.ev(result, extra); this.last = { result, ally: A.key, ...extra };
    this.s = null; this.onSlow(false);
  }
  // after combat.update, before animate. dt = real (player) time.
  step(dt, P, A) {
    const s = this.s; if (!s) return;
    const c = this.c;
    if (P !== s.P || A !== s.A || !A || A.disposed || A.parked) return this.abort('swap');
    if (P.ko || P.ragdoll || P.grabbedBy || P.legGrabbedBy || P.slammedBy) return this.abort('player');
    if (A.ko) return this.abort('allyKO');
    if (A.grabbedBy || A.legGrabbedBy || A.slammedBy) return this.abort('allyGrabbed');
    if (s.phase === 'thrown' && A.ragdoll) return this.abort('allyHit'); // knocked out of the air mid-throw
    s.t += dt;
    if (!s.tgt || s.tgt.ko || s.tgt.disposed || s.tgt.parked) s.tgt = this.target(P, A); // enemy died: next nearest (or none)
    if (s.phase === 'fly') {
      const ca = c.chest(A, t1), to = t2.copy(ca).sub(c.chest(P, t3)); const d = to.length();
      const sp = Math.max(ALLY_TOSS.flySpeed, s.d0 / ALLY_TOSS.flyT);
      const stop = ALLY_TOSS.spinR + 0.2;
      if (d > 1e-3) { P.yaw = yawOf(to); P.aim.copy(to).divideScalar(d); }
      if (d - sp * dt <= stop || s.t >= ALLY_TOSS.flyMax) {
        if (d > stop) P.pos.addScaledVector(to, (d - stop) / d);
        this.grab(P, A);
      } else { P.vel.copy(to).multiplyScalar(sp / d); P.pos.addScaledVector(P.vel, dt); }
      this.floor(P);
      return;
    }
    if (s.phase === 'grab' || s.phase === 'spin') {
      let yaw = P.yaw;
      if (s.phase === 'grab') { if (s.t >= ALLY_TOSS.grabT) this.beginSpin(P, A); }
      if (s.phase === 'spin') {
        const u = Math.min(1, (s.t - s.spin0) / ALLY_TOSS.spinT);
        yaw = s.yaw0 + s.turn * ease(u); P.yaw = yaw;
        if (u >= 1) { this.hold(P, A, yaw, 1); return this.release(P, A); }
      }
      this.hold(P, A, yaw, s.phase === 'grab' ? Math.min(1, s.t / ALLY_TOSS.grabT) : 1);
      return;
    }
    if (s.phase === 'thrown') this.flight(dt, P, A, s);
  }
  floor(h) { const f = this.c.city.heightAt(h.pos.x, h.pos.z, 0.5); if (h.pos.y < f + 0.3) h.pos.y = f + 0.3; }
  grab(P, A) {
    const s = this.s; s.phase = 'grab'; s.t = 0;
    P.vel.set(0, 0, 0);
    if (!A.ragdoll) { A.vel.set(0, 0, 0); this.c.startRagdoll(A, 3); } // got up just before: back to limp
    A.tossHeld = true; A.vel.set(0, 0, 0);
    s.q0 = A.ragdoll.q.clone(); s.pos0 = A.pos.clone();
    this.ev('grab'); this.c.stats.hits.push({ t: this.c.t, kind: 'allyTossGrab', amount: 0, target: A.key, attacker: P.key });
    this.c.shakeNear?.(P.pos, 0.25);
  }
  beginSpin(P, A) {
    const s = this.s; s.phase = 'spin'; s.spin0 = s.t; s.yaw0 = P.yaw;
    const tgt = s.tgt; let dy = P.yaw + Math.PI * 2;
    if (tgt) { // end the turn facing the target
      const to = t1.copy(tgt.pos).sub(P.pos); const want = yawOf(to);
      let diff = ((want - P.yaw) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2); // 0..2pi forward
      dy = P.yaw + Math.PI * 2 + diff; if (diff > Math.PI * 1.25) dy -= Math.PI * 2; // keep it one full turn (+ a bit)
    }
    s.turn = dy - s.yaw0;
    this.ev('spin', { turn: +s.turn.toFixed(2) });
  }
  // ally hangs out in front of the player at chest height, laid out flat (head outward) while swung
  hold(P, A, yaw, k) {
    const s = this.s, f = t1.set(Math.sin(yaw), 0, Math.cos(yaw));
    const goal = t2.copy(P.pos).addScaledVector(f, ALLY_TOSS.spinR); goal.y = P.pos.y + 0.25 * P.def.height / 1.83;
    A.pos.lerpVectors(s.pos0, goal, ease(k)); A.vel.set(0, 0, 0); A.state = 'air';
    A.yaw = yaw; // body faces away from the player
    const lay = s.phase === 'spin' ? 1.35 : 0.6;
    _q.setFromAxisAngle(_ax.set(1, 0, 0), lay);
    A.ragdoll.q.copy(s.q0).slerp(_q, ease(k)); s.q0.copy(A.ragdoll.q); A.ragdoll.flail = 1; A.ragdoll.getUp = 0; A.ragdoll.rest = 0;
    s.pos0.copy(A.pos);
    P.aim.copy(f);
  }
  release(P, A) {
    const s = this.s, c = this.c;
    s.phase = 'thrown'; s.t = 0; s.flightT = 0;
    let dir;
    if (s.tgt) dir = c.chest(s.tgt, t1).sub(c.chest(A, t2)).normalize(); else dir = V(Math.sin(P.yaw), 0.15, Math.cos(P.yaw)).normalize();
    const q = A.ragdoll ? A.ragdoll.q.clone() : new THREE.Quaternion();
    A.tossHeld = false; A.ragdoll = null; A.knockT = 0; A.flip = null; A.landT = 0;
    A.ragBlend = { q, y: A.rig.body.position.y, t: 0, dur: 0.22 }; // rights itself out of the tumble into the tackle
    A.beginHitRecovery?.(A.ragBlend);
    A.state = 'fly'; A.yaw = yawOf(dir); A.aim.copy(dir); A.vel.copy(dir).multiplyScalar(ALLY_TOSS.throwSpeed);
    A.action = { type: 'tackle', toss: true, t: 0, dur: 99 }; A.tossRT = true; A.invulnT = Math.max(A.invulnT || 0, 0.4);
    A.prevTossPos = A.pos.clone();
    c.fx.shockwaveOriented?.(c.chest(A, t2), dir, A.def.style === 'fire' ? 0xff8a30 : 0xffffff, 10, 0.35, 0.6);
    P.action = null; // the player's arms drop back: thrown
    P.tossLock = false; P.state = 'fly'; P.vel.set(0, 0, 0); // you get control back while your ally flies
    this.ev('throw', { target: s.tgt?.key || null });
    c.stats.hits.push({ t: c.t, kind: 'allyTossThrow', amount: 0, target: s.tgt?.key || null, attacker: P.key, ally: A.key });
  }
  flight(dt, P, A, s) {
    const c = this.c; s.flightT += dt;
    const tgt = s.tgt;
    A.prevTossPos.copy(A.pos);
    if (tgt) {
      const want = c.chest(tgt, t1).sub(c.chest(A, t2)).normalize().multiplyScalar(ALLY_TOSS.throwSpeed);
      A.vel.lerp(want, 1 - Math.exp(-dt * ALLY_TOSS.turn)).setLength(ALLY_TOSS.throwSpeed);
    }
    A.pos.addScaledVector(A.vel, dt); this.floor(A);
    A.aim.copy(A.vel).normalize(); A.yaw = yawOf(A.vel); A.state = 'fly';
    if (A.action?.toss) A.action.t = Math.min(A.action.t + dt, 0.3); // reach of the tackle clip, then hold it
    if (tgt) { // swept contact: closest approach of this frame's segment to the target's chest
      const cb = c.chest(tgt, t3), a0 = t1.copy(A.prevTossPos).setY(A.prevTossPos.y + 1.15 * A.def.height / 1.83), seg = t2.copy(A.vel).multiplyScalar(dt);
      const L2 = seg.lengthSq(), u = L2 > 1e-8 ? THREE.MathUtils.clamp(cb.clone().sub(a0).dot(seg) / L2, 0, 1) : 0;
      const close = a0.addScaledVector(seg, u).distanceTo(cb);
      if (close <= ALLY_TOSS.hitR + (tgt.def.height - 1.83) * 0.4) return this.impact(P, A, tgt);
    }
    if (s.flightT >= ALLY_TOSS.maxFlight || !tgt) {
      if (s.flightT >= (tgt ? ALLY_TOSS.maxFlight : 0.5)) { A.vel.multiplyScalar(0.15); this.finish('miss', { target: tgt?.key || null }); }
    }
  }
  impact(P, A, tgt) {
    const c = this.c, dir = A.vel.clone().normalize();
    const hp = c.chest(tgt, V());
    tgt.invulnT = 0; // the throw always connects (a dodge window can't eat it)
    const dmg = c.damage(tgt, ALLY_TOSS.dmg, A, 'allyToss', { speed: ALLY_TOSS.throwSpeed, body: true });
    if (!tgt.disposed) c.knockback(tgt, dir, ALLY_TOSS.kb, ALLY_TOSS.kbUp, true, ALLY_TOSS.spin);
    const fx = A.def.style === 'fire' ? 'fire' : 'wind';
    A.impactBoom?.(dir); // Tiger: fire burst + fireball + whoomp; Centurion / Thrug: sonic-boom rings + vapour cone
    c.fx.flash(hp, fx === 'fire' ? 0xff7020 : 0xfff0c0, 120, 0.3); c.shakeNear(hp, 1.0);
    c.punchSfx?.(1, A, tgt);
    A.vel.copy(dir).multiplyScalar(-ALLY_TOSS.rebound); A.vel.y = 6;
    c.stats.hits.push({ t: c.t, kind: 'allyTossImpact', amount: dmg, target: tgt.key, attacker: A.key, fx });
    this.finish('hit', { target: tgt.key, fx, dmg });
  }
}
