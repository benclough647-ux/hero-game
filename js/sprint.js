import * as THREE from 'three';
// Clean athletic run / sprint cycle (t164u), keyframed procedurally from each rig's bind pose so it fits every
// skeleton (Tiger, Centurion, Villain A / B and the scaled Thrug clone) without touching the GLBs.
// Replaces the retargeted mannequin 'Sprint_Loop' (shoulder rock ~20 deg, 30 deg shoulder twist, 10 deg hip drop,
// wide foot track and arms swinging across the body = the waddle). Built like a sprinter: lean from the ankles,
// narrow track, high knee drive, rear leg fully extended at push-off, arms bent ~90 deg pumping front-to-back,
// level shoulders and pelvis. Same 0.667 s loop as the old clip, so cape / tail tracks stay in sync and the game's
// cadence-vs-speed timeScale is unchanged.
// Cycle phase p: left foot touches down at p = 0, right foot at p = 0.5.
const DUR = 16 / 24, N = 32; // keys per loop (+1 closing key)
const UP = new THREE.Vector3(), LF = new THREE.Vector3(), FW = new THREE.Vector3();
// ankle path relative to the hip, as fractions of leg length: [phase, forward, height above standing ankle]
const ANKLE = [
  [0.00, 0.10, 0.00], [0.10, -0.08, 0.00], [0.20, -0.32, 0.015], [0.30, -0.58, 0.09], // stance -> toe-off (leg straight)
  [0.40, -0.66, 0.31], [0.50, -0.45, 0.56], [0.60, -0.12, 0.60], // heel recovery up under the hip
  [0.70, 0.12, 0.55], [0.80, 0.26, 0.42], [0.90, 0.26, 0.15], // knee drive peaks as the other leg pushes off (thigh ~level, shin under the knee), paw back down
];
// foot pitch (deg, + = toes down) at the same phases
const FOOTP = [[0.00, 4], [0.10, -4], [0.20, 6], [0.30, 38], [0.40, 55], [0.50, 48], [0.60, 22], [0.70, -4], [0.80, -12], [0.90, -4]];
// periodic Catmull-Rom through [phase, ...values] keys
function loopSpline(keys, p) {
  p = ((p % 1) + 1) % 1; const n = keys.length;
  let i = n - 1; for (let k = 0; k < n; k++) if (keys[k][0] <= p) i = k;
  const k0 = keys[(i - 1 + n) % n], k1 = keys[i], k2 = keys[(i + 1) % n], k3 = keys[(i + 2) % n];
  const t0 = k1[0], t1 = i + 1 < n ? k2[0] : k2[0] + 1, u = (p - t0) / (t1 - t0), u2 = u * u, u3 = u2 * u;
  const out = [];
  for (let j = 1; j < k1.length; j++) {
    const a = k0[j], b = k1[j], c = k2[j], d = k3[j];
    out.push(0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (-a + 3 * b - 3 * c + d) * u3));
  }
  return out;
}
const D = Math.PI / 180;
// intensity presets: 'sprint' (boost / top speed) and 'run' (normal stick run, same rhythm, calmer)
export const SPRINT_STYLE = {
  sprint: { lean: 32, spineLean: 8, headComp: 0.72, stride: 1, lift: 1, armAmp: 62, armFwd: 6, elbowFront: 98, elbowBack: 80, pelvisYaw: 5, chestYaw: -4, bob: 0.022, drop: 0.055 },
  run: { lean: 16, spineLean: 5, headComp: 0.8, stride: 0.78, lift: 0.72, armAmp: 40, armFwd: 6, elbowFront: 92, elbowBack: 82, pelvisYaw: 4, chestYaw: -3, bob: 0.018, drop: 0.04 },
};
// bind-pose skeleton info (rest locals from the inverse bind matrices, so a SkeletonUtils clone works too)
function restRig(scene, B) {
  let sk = null; scene.traverse(o => { if (!sk && o.isSkinnedMesh && o.skeleton) sk = o.skeleton; });
  if (!sk) return null;
  const bind = new Map(); sk.bones.forEach((b, i) => bind.set(b, new THREE.Matrix4().copy(sk.boneInverses[i]).invert()));
  const W = b => bind.get(b);
  const pos = b => new THREE.Vector3().setFromMatrixPosition(W(b));
  return { sk, W, pos };
}
export function buildSprintClips(scene, B, oldRun, opts = {}) {
  const R = restRig(scene, B); if (!R) return null;
  const names = ['hips', 'spine', 'chest', 'upper_chest', 'neck', 'head', 'thigh.L', 'shin.L', 'foot.L', 'toe.L', 'thigh.R', 'shin.R', 'foot.R', 'toe.R',
    'shoulder.L', 'upper_arm.L', 'forearm.L', 'hand.L', 'shoulder.R', 'upper_arm.R', 'forearm.R', 'hand.R'];
  const bones = {}, keyOf = new Map(); for (const n of names) { const b = B(n); if (!b || !R.W(b)) return null; bones[n] = b; keyOf.set(b, n); }
  const parKey = n => keyOf.get(bones[n].parent) || null; // GLTFLoader strips the dots from node names, so match bones by object
  // body frame in bind space
  const P = n => R.pos(bones[n]);
  UP.copy(P('head')).sub(P('hips')).normalize();
  LF.copy(P('thigh.L')).sub(P('thigh.R')); LF.addScaledVector(UP, -LF.dot(UP)).normalize();
  FW.crossVectors(LF, UP).normalize();
  const legL = P('thigh.L').distanceTo(P('shin.L')) + P('shin.L').distanceTo(P('foot.L'));
  const ground = Math.min(P('toe.L').dot(UP), P('toe.R').dot(UP)) - 0.015 * legL;
  const ankleH = P('foot.L').dot(UP) - ground;
  // rest local TRS relative to the parent bone's bind matrix
  const rest = {};
  for (const n of names) {
    const b = bones[n], par = b.parent && R.W(b.parent) ? R.W(b.parent) : null;
    const L = par ? par.clone().invert().multiply(R.W(b)) : R.W(b).clone();
    const t = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(); L.decompose(t, q, s);
    rest[n] = { t, q, s, parW: par };
  }
  const kids = { 'thigh.L': 'shin.L', 'shin.L': 'foot.L', 'foot.L': 'toe.L', 'thigh.R': 'shin.R', 'shin.R': 'foot.R', 'foot.R': 'toe.R',
    'upper_arm.L': 'forearm.L', 'forearm.L': 'hand.L', 'upper_arm.R': 'forearm.R', 'forearm.R': 'hand.R' };
  // Thrug (straightWrists): his knuckle line (wrist -> middle knuckle) does not run along the hand bone's +Y
  // (~6 deg off on the left, ~22 deg on the right), so aim the hands by the knuckle line instead of +Y.
  const handAim = {}; // keyed by bone-role name ('hand.L' / 'hand.R'), not by bone object
  if (opts.straightWrists) for (const sd of ['L', 'R']) {
    const m = B('middle1.' + sd), h = bones['hand.' + sd];
    if (m && R.W(m) && m.parent === h) {
      const L = R.W(h).clone().invert().multiply(R.W(m)); const t = new THREE.Vector3(); L.decompose(t, new THREE.Quaternion(), new THREE.Vector3());
      if (t.lengthSq() > 1e-8) handAim['hand.' + sd] = t;
    }
  }
  const spread = (opts.armSpread ?? 6) * D, track = opts.footTrack ?? 0.72;
  const mkClip = (name, S) => {
    const times = [], Q = {}, hipT = [];
    for (const n of names) Q[n] = [];
    const ax = (v, a) => new THREE.Quaternion().setFromAxisAngle(v, a);
    for (let i = 0; i <= N; i++) {
      const p = i / N; times.push(p * DUR);
      const Wq = {}, Wp = {}, Wm = {};
      // world (bind-space) transform of a bone from its parent's posed matrix + rest local, with a world rotation pre-applied
      const place = (n, qWorld) => {
        const r = rest[n], b = bones[n], parN = parKey(n);
        const parM = parN ? Wm[parN] : r.parW || new THREE.Matrix4();
        const restM = new THREE.Matrix4().compose(r.t, r.q, r.s);
        let M = parM.clone().multiply(restM);
        const t = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(); M.decompose(t, q, s);
        if (qWorld) q.premultiply(qWorld);
        Wm[n] = new THREE.Matrix4().compose(t, q, s); Wq[n] = q; Wp[n] = t; return Wm[n];
      };
      const setPos = (n, wpos) => { const m = Wm[n]; const t = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(); m.decompose(t, q, s); Wm[n] = new THREE.Matrix4().compose(wpos, q, s); Wp[n] = wpos.clone(); };
      // swing bone n so that its child joint lies along world direction dir
      const aim = (n, dir, extra) => {
        place(n); const k = kids[n];
        const v = handAim[n] ? handAim[n].clone().multiply(rest[n].s) : k ? rest[k].t.clone().multiply(rest[n].s) : new THREE.Vector3(0, 1, 0);
        const cur = v.clone().applyQuaternion(Wq[n]).normalize();
        let q = new THREE.Quaternion().setFromUnitVectors(cur, dir.clone().normalize());
        if (extra) q = extra.clone().multiply(q);
        place(n, q);
      };
      const ph = 2 * Math.PI * p;
      // --- pelvis + spine: lean from the hips, tiny counter-rotation, no roll
      const yaw = S.pelvisYaw * D * Math.sin(ph); // pelvis turns toward the leg driving forward (right leg forward at p ~0.2)
      const bob = -S.drop * legL + S.bob * legL * Math.cos(4 * Math.PI * (p - 0.4)); // high in flight (p .4 / .9), low mid-stance
      const leanQ = a => ax(LF, a);
      place('hips', leanQ(S.lean * D).multiply(ax(UP, yaw)));
      setPos('hips', Wp.hips.clone().addScaledVector(UP, bob));
      hipT.push(Wp.hips.clone());
      // place() pre-multiplies a world rotation onto the inherited pose, so these are increments down the chain
      place('spine', leanQ(S.spineLean * 0.5 * D).multiply(ax(UP, -yaw * 0.5)));
      place('chest', leanQ(S.spineLean * 0.5 * D).multiply(ax(UP, -yaw * 0.5)));
      place('upper_chest', ax(UP, S.chestYaw * D * Math.sin(ph)));
      const tot = (S.lean + S.spineLean) * D;
      place('neck', leanQ(-tot * S.headComp * 0.5));
      place('head', leanQ(-tot * S.headComp * 0.5));
      // --- legs: 2-bone IK onto the ankle path, knee pointing forward, narrow track
      const hipsW = Wp.hips;
      for (const [sd, off] of [['L', 0], ['R', 0.5]]) {
        const s = sd === 'L' ? 1 : -1;
        const [fz, fy] = loopSpline(ANKLE, p - off);
        const [fp] = loopSpline(FOOTP, p - off);
        place('thigh.' + sd); const H = Wp['thigh.' + sd].clone();
        const lat = rest['thigh.' + sd] ? (P('thigh.' + sd).sub(P('hips')).dot(LF)) * track : 0.08 * s;
        const restHips = P('hips');
        const A = restHips.clone().addScaledVector(UP, -restHips.dot(UP) + ground + ankleH + fy * S.lift * legL).addScaledVector(FW, fz * S.stride * legL);
        A.addScaledVector(LF, -A.dot(LF) + restHips.dot(LF) + lat);
        A.addScaledVector(FW, hipsW.dot(FW) - restHips.dot(FW)); // follow the hips
        const l1 = P('thigh.' + sd).distanceTo(P('shin.' + sd)), l2 = P('shin.' + sd).distanceTo(P('foot.' + sd));
        const HA = A.clone().sub(H); let d = HA.length(); d = Math.min(d, (l1 + l2) * 0.999); HA.normalize();
        const a1 = Math.acos(THREE.MathUtils.clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
        const axis = new THREE.Vector3().crossVectors(HA, FW); if (axis.lengthSq() < 1e-6) axis.copy(LF); axis.normalize(); // knee bends toward forward
        const thighDir = HA.clone().applyAxisAngle(axis, a1);
        aim('thigh.' + sd, thighDir);
        const knee = H.clone().addScaledVector(thighDir, l1);
        aim('shin.' + sd, H.clone().addScaledVector(HA, d).sub(knee));
        // foot: rest direction flattened into the sagittal plane, pitched by fp
        const rf = P('toe.' + sd).sub(P('foot.' + sd)); rf.addScaledVector(LF, -rf.dot(LF)); const restPitch = Math.atan2(-rf.dot(UP), rf.dot(FW));
        const fd = FW.clone().applyAxisAngle(LF, restPitch + fp * D);
        fd.addScaledVector(LF, (P('toe.' + sd).sub(P('foot.' + sd))).normalize().dot(LF) * 0.3);
        aim('foot.' + sd, fd);
        // toes bend up to stay on the ground through push-off
        const flat = Math.max(0, Math.sin(Math.PI * THREE.MathUtils.clamp((((p - off) % 1 + 1) % 1 - 0.12) / 0.3, 0, 1)));
        place('toe.' + sd);
        const td = new THREE.Vector3(0, 1, 0).applyQuaternion(Wq['toe.' + sd]).normalize(), tf = FW.clone().applyAxisAngle(LF, 0.08).normalize();
        place('toe.' + sd, new THREE.Quaternion().slerpQuaternions(new THREE.Quaternion(), new THREE.Quaternion().setFromUnitVectors(td, tf), flat * 0.85));
      }
      // --- arms: shoulder flex in the sagittal plane, elbow ~90, hands relaxed, no cross-body swing
      for (const [sd, off] of [['L', 0.5], ['R', 0]]) {
        const s = sd === 'L' ? 1 : -1;
        // the arm opposite the forward leg drives forward: left arm forward when the right knee drives (p ~0.2)
        const c = Math.cos(2 * Math.PI * (p - off - 0.72));
        const sh = Math.sign(c) * Math.pow(Math.abs(c), 0.75); // snappier ends, quick pass by the hip
        const flex = (S.armFwd + S.armAmp * sh) * D;
        place('shoulder.' + sd);
        const down = UP.clone().negate();
        // bulky rigs: arm held a little out from the torso (constant, no swing across the body)
        const ua = down.clone().applyAxisAngle(LF, -flex).applyAxisAngle(FW, s * spread);
        ua.applyAxisAngle(LF, tot * 0.5); // follow the torso lean part-way
        aim('upper_arm.' + sd, ua);
        const front = Math.max(0, sh);
        const el = (S.elbowBack + (S.elbowFront - S.elbowBack) * (sh * 0.5 + 0.5)) * D;
        const fa = ua.clone().applyAxisAngle(LF, -el);
        fa.addScaledVector(LF, -s * 0.12 * front); // hand comes a touch toward the midline in front, never across it
        aim('forearm.' + sd, fa);
        if (opts.straightWrists) aim('hand.' + sd, fa); // Thrug: fist in line with the forearm (no added droop)
        else aim('hand.' + sd, fa.clone().applyAxisAngle(LF, 0.15).addScaledVector(LF, -s * 0.05));
      }
      // locals
      for (const n of names) {
        const b = bones[n], parN = parKey(n);
        const parM = parN ? Wm[parN] : rest[n].parW || new THREE.Matrix4();
        const L = parM.clone().invert().multiply(Wm[n]);
        const t = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3(); L.decompose(t, q, sc);
        const arr = Q[n]; if (arr.length >= 4) { const pq = new THREE.Quaternion().fromArray(arr, arr.length - 4); if (pq.dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w); }
        arr.push(q.x, q.y, q.z, q.w);
        if (n === 'hips') (Q.__hipT ||= []).push(t.x, t.y, t.z);
      }
    }
    const tracks = [];
    for (const n of names) tracks.push(new THREE.QuaternionKeyframeTrack(bones[n].name + '.quaternion', times, Q[n]));
    tracks.push(new THREE.VectorKeyframeTrack(bones.hips.name + '.position', times, Q.__hipT));
    // keep the old clip's cape / tail / finger tracks (same loop length, so they stay in step). Cape and tail roots
    // are re-parented onto the new torso so they keep the exact world swing they had before (no cape pops).
    if (oldRun) {
      const own = new Set(tracks.map(t => t.name)), byName = new Map(oldRun.tracks.map(t => [t.name, t]));
      const oldQ = (n, t) => { const tr = byName.get(bones[n].name + '.quaternion'); return tr ? new THREE.Quaternion().fromArray(tr.createInterpolant().evaluate(t)) : rest[n].q.clone(); };
      const chain = n => { const c = []; for (let k = n; k; k = parKey(k)) c.unshift(k); return c; };
      const worldQ = (n, i, which) => { let q = new THREE.Quaternion(); for (const k of chain(n)) q.multiply(which === 'old' ? oldQ(k, times[i]) : new THREE.Quaternion().fromArray(Q[k], i * 4)); return q; };
      for (const t of oldRun.tracks) {
        if (own.has(t.name)) continue;
        const nodeName = t.name.slice(0, t.name.lastIndexOf('.')), prop = t.name.slice(t.name.lastIndexOf('.') + 1);
        const node = scene.getObjectByName(nodeName), pk = node && keyOf.get(node.parent);
        if (prop !== 'quaternion' || !pk || !/cape|tail/i.test(nodeName)) { tracks.push(t.clone()); continue; }
        // one constant correction (the cycle-average torso difference): the cape keeps its old blow-back angle but rides the
        // new, steadier shoulders instead of copying the old clip's side-to-side chest twist
        const ip = t.createInterpolant(), vals = [], acc = new THREE.Vector4();
        for (let i = 0; i < times.length - 1; i++) {
          const c = worldQ(pk, i, 'new').invert().multiply(worldQ(pk, i, 'old'));
          if (acc.lengthSq() && acc.x * c.x + acc.y * c.y + acc.z * c.z + acc.w * c.w < 0) c.set(-c.x, -c.y, -c.z, -c.w);
          acc.x += c.x; acc.y += c.y; acc.z += c.z; acc.w += c.w;
        }
        const corrAvg = new THREE.Quaternion(acc.x, acc.y, acc.z, acc.w).normalize();
        for (let i = 0; i < times.length; i++) {
          const corr = corrAvg.clone();
          const q = corr.multiply(new THREE.Quaternion().fromArray(ip.evaluate(times[i]))).normalize();
          if (vals.length && new THREE.Quaternion().fromArray(vals, vals.length - 4).dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
          vals.push(q.x, q.y, q.z, q.w);
        }
        tracks.push(new THREE.QuaternionKeyframeTrack(t.name, times.slice(), vals));
      }
    }
    return new THREE.AnimationClip(name, DUR, tracks);
  };
  return { run: mkClip('run', SPRINT_STYLE.run), run_sprint: mkClip('run_sprint', SPRINT_STYLE.sprint), info: { legL, ankleH } };
}
