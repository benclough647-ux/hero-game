import * as THREE from 'three';
import { PLAYER_GRAB, FALL_PHYSICS, Hero, HEADBUTT, headbuttStrike } from './heroes.js';
import { BoltBeam } from './blackfeud.js';
import { surfaceNormalAt } from './effects.js';
import { tigerTackleRoar, whooshSound, roarSound, fireBlastSound, punchSound, laserSound, setWorldSfx, sonicBoomSound, firePunchSound } from './audio.js';
// Combat: the player (Tiger or Centurion) vs two computer-controlled villains at once (coordinated: one grab at a time,
// staggered attacks), beams (Tiger roar blast / Centurion eye beam) for the player and for those two as an AI ally,
// tackle-grab that can smash the target into buildings, super punch with ragdoll, momentum-based damage,
// procedural ragdoll with building/ground collisions, KO + respawn, and the AI opponent.
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const GRAV = 32, CHEST = 1.15;
const stompDir = V(), t1 = V(), t2 = V(), t3 = V(), t4 = V(), t5 = V(), t6 = V(), t7 = V();
const clamp = THREE.MathUtils.clamp;
// lock-on: range to acquire, distance / KO time that breaks it
export const LOCK = { range: 520, lose: 800, loseT: 1.0, koT: 1.5 };
// Directional momentum stacking & atmospheric re-entry physics (Ben t363u):
// Same-direction hits stack velocity up to maxSpeed, multiply damage up to maxMul,
// and ignite a fiery atmospheric re-entry bow-shock near/at maxSpeed (also reached on high-altitude free-falls).
export const MOMENTUM = {
  maxSpeed: FALL_PHYSICS.maxSpeed, // 420 m/s
  reentryMin: 310,                 // ~74% of maxSpeed: re-entry bow-shock begins to ignite
  reentryFull: 395,                // 100% white-hot atmospheric re-entry intensity
  stackPush: [2.0, 3.0],           // incoming impulse multiplier for the 2nd and 3rd+ same-direction hits
  alignDot: 0.25,                  // min dot(curVelDir, hitDir) to stack directional momentum
  minCurSpeed: 8,                  // min existing speed (m/s) to count as moving for stacking
  maxMul: 3.0,                     // max damage multiplier at maxSpeed (1.0x -> 3.0x)
  freeFallTime: 3.0,               // seconds of continuous downward free fall before momentum fire ignites
  stompRamp: 3.0,                 // seconds for a grab stomp to reach full re-entry fire
  maxTier: 3,                      // player HUD callout: X1, X2, X3
  mulStart: 50,                    // speed (m/s) above which momentumMul starts scaling above 1.0x
  fallBoostStart: FALL_PHYSICS.boostStart,
  fallGravMax: FALL_PHYSICS.gravMax,
};
function stackedPushMul(target) {
  const nextHits = Math.min(MOMENTUM.maxTier, (target.momentumHits || 0) + 1);
  return nextHits === 1 ? MOMENTUM.stackPush[0] : MOMENTUM.stackPush[1];
}
export function momentumMulForSpeed(speed) {
  if (!Number.isFinite(speed) || speed <= MOMENTUM.mulStart) return 1;
  const t = clamp((speed - MOMENTUM.mulStart) / (MOMENTUM.maxSpeed - MOMENTUM.mulStart), 0, 1);
  return +(1 + (MOMENTUM.maxMul - 1) * t).toFixed(3);
}
export function reentryForSpeed(speed) {
  if (!Number.isFinite(speed) || speed <= MOMENTUM.reentryMin) return 0;
  return clamp((speed - MOMENTUM.reentryMin) / (MOMENTUM.reentryFull - MOMENTUM.reentryMin), 0, 1);
}
// lock switching: flick the right stick LEFT / RIGHT (raw axis) while locked on (keyboard [ / ]). The stick must return
// inside `dead` before the next flick counts, plus a cooldown; the camera eases over to the new target over `ease` s (no jerk).
// Up / down on the stick is camera pitch, as it was before the dodge (not a second target-switch).
export const LOCKSW = { dead: 0.3, flick: 0.72, cd: 0.35, ease: 0.6 };
// lock-on dodge (Ben): tap LB / RB (keyboard Shift+A / D) while locked on for a very fast sidestep around the target
// (`dist` m in `dur` s) with i-frames (`iframes` s: punches and grabs miss, villain tackles in flight lose their homing),
// a wind (Centurion) / flame (Tiger) burst. World slow motion and the `slowT` s counter window (main.js, hits knock back
// `bonus` x harder) only start if the dodge evades an incoming villain attack that would have landed inside the i-frame
// window, or that is telegraphed and lands within `after` s after the i-frames. Y slow-mo stays on. While locked on, a
// bumper tap (<= `tap` s) dodges and a hold is still descend (LB) / boost (RB); when not locked on the bumpers are
// descend / boost only, with no delay.
// flying ram (Ben): fly into a villain at full flight speed (>= minSpeed) without pressing grab: impact boom, and they're
// carried ahead of your chest along your flight (no hand grip) until you slow down (< stopK x the impact speed), turn
// more than ~turnDeg away, hit something (wall smash) or maxT runs out; then they're flung on along the carry
// flying tackle carry height (Ben t345u): victim root Y relative to the attacker's root so the attacker's head and shoulders
// meet the victim's chest / shoulders (Tiger's look). Characters not listed keep +0.1.
export const CARRY_DY = { centurion: { drive: -0.45, ram: -0.7 }, nolan: { drive: -0.45, ram: -0.7 }, villainC: { drive: -0.4, ram: -0.75 }, villainA: { drive: 0.1, ram: -0.3 }, villainB: { drive: 0.1, ram: -0.3 } };
export const RAM = { minSpeed: 80, aheadDot: 0.5, closeSpeed: 40, r: 2.4, stopK: 0.45, turnDot: 0.64, maxT: 5, minT: 0.1, // Ben t278u: ram carry lasts up to 5 s and no longer ends on a turn / stop
  // lock-on flight: home toward the locked target while approaching (flyAccel alone cannot turn at 300–700 m/s),
  // and a slightly larger swept catch so a top-speed pass cannot tunnel through. No assist when flying away or sideways.
  lockR: 4.4, lockTurn: 32, lockLead: 0.45, lockCloseTurn: 100 };
export const DODGE = { cd: 0.6, dist: 12, dur: 0.15, iframes: 0.3, slowT: 1.75, bonus: 1.2, tap: 0.14, after: 0.25 };
// choke grab, A: super-fast face-first slam into the ground. Lift `lift` m, then dive at base speed accelerating at `accel`
// (impact speed = sqrt(base^2 + 2*accel*height) + carried speed); crater / dust / damage scale with that momentum.
export const SLAM = { windup: 0.12, lift: 3, base: 120, accel: 2600, maxSpeed: 520, dmg0: 62, dmgK: 0.09, dmgMax: 110, down: 2.4, dustK: 0.7, angle: 0.18 };
// AI minimum combat height (Ben t299u): flying allies / enemies fighting near the ground keep at least `h` m above the
// surface under them (street, or the roof they are over) instead of diving / scraping into it. `near` m: the band above the
// floor where downward dive aim is flattened. Knockback, ragdolls, slams and intentional landings are not held up.
export const AI_MIN_H = { h: 5, near: 3 };
// AI pursuit of Black Feud (Ben t299u): allies / enemies fighting Black Feud drop to the street and chase him with grounded super sprint
// (full flight boost if he is off the ground, e.g. knocked up).
export const BF_CHASE = { startD: 7, boostD: 12 };
// villain coordination: only one villain may be grabbing / tackling / leg-grabbing at a time; attacks staggered by `gap` s;
// the 'lead' role (rushes in) swaps every lead0..lead1 s while the other circles wider
export const VILLAIN_AI = { gap: 0.4, lead0: 4, lead1: 7, supportDist: 24, sep: 7 };
// villain attack mix (Ben): when they choose an attack, 25% choke-grab, 50% punch, 25% body-tackle.
// every villain attack telegraphs for `telegraph` s of world time before the hit lands (faint yellow warning only if aimed at the player, not the ally).
// punch lunge (villain only): much longer/faster than the player's DASH, and strong homing to the player's current position.
export const VILLAIN_ATK = {
  grab: 0.25, punch: 0.50, tackle: 0.25, telegraph: 1.2,
  punchSpeed: 400, punchMax: 140, punchTurn: 32, punchRange: 32, punchMin: 6,
  grabRange: 22, grabMin: 3, tackleRange: 48, tackleMin: 6,
};
// SWAT grunts (Ben): basic humans. On foot, punch only, 1 HP (heroes.js def), their punches do zero damage and only shove,
// and they are knocked back / fly just as far as other enemies (def.mass 1.0, Ben t200u). Short wind-up with no yellow warning (they can't hurt you), a short
// step-in instead of the villains' lunge, at most `maxPunchers` swinging at once, `gap` s between swings, a ~`reach` m punch.
export const SWAT = { telegraph: 0.45, lunge: { speed: 15, max: 4, turn: 10 }, reach: 3.2, maxPunchers: 3, gap: 0.3, think0: 0.35, think1: 0.8, chance: 0.6, shove: 5, sep: 2.4, stand: 2.3 };
export function chooseVillainAttack(r = Math.random()) {
  if (r < VILLAIN_ATK.grab) return 'grab';
  if (r < VILLAIN_ATK.grab + VILLAIN_ATK.punch) return 'punch';
  return 'tackle';
}
// Ally hero attack mix (Ben): when Tiger or Centurion is the AI ally, each attack decision is
// 25% that hero's RT special (roar blast / eye beam), 25% grab, 50% punch. Thrug as an ally keeps the villain mix.
export const FOE_BEAM = { charge: 1.2, range: 90 }; // enemy Temper Tiger (pause menu): beam wind-up (s, = TORNADO.telegraph) and the range he starts it from. His beam takes Thrug's tornado slot: TORNADO.chance per think, TORNADO.cd between uses
// Ben (t207u): the ally acts at twice the enemy tempo. delayMul scales every ally attack delay relative to the enemy equivalent:
// the think interval between decisions, the per-move cooldown and the gap between attack starts (enemies keep 0.28-0.68 s think,
// MOVES cd and VILLAIN_AI.gap). The ally never has the enemies' 1.2 s yellow wind-up (it would be 0.6 s at half), and it no longer
// waits for an enemy's wind-up / lunge to finish before it may swing.
export const ALLY_ATK = { blast: 0.25, grab: 0.25, punch: 0.50, delayMul: 0.5 };
// ally leash (Ben t207u): the ally stays within radius m of the player (large, so it isn't in your face). It may chase a foe up to
// radius + stretch from the player and stay out of the radius for at most grace s, then drifts back until inside radius * back.
// With no foe it idles (no hovering at your elbow) and only moves in once you are more than idle m away.
// huntFar: an enemy more than this far from the ally gives up the ally slot (see allyHunter).
export const ALLY_AI = { radius: 32, stretch: 20, grace: 4, back: 0.75, idle: 14, boostFar: 42, huntFar: 110 };
export function chooseAllyHeroAttack(r = Math.random()) {
  if (r < ALLY_ATK.blast) return 'blast';
  if (r < ALLY_ATK.blast + ALLY_ATK.grab) return 'grab';
  return 'punch';
}
// Villain C tornado punch: RT as the player; a rare 1.2 s telegraphed special as an enemy.
// Gale pulls the target in (~0.9 s), then the strongest punch in the game (above the face-slam cap of 110).
export const TORNADO = {
  telegraph: 1.2, gale: 0.9, dmg: 125, cap: 125, kb: 280, kbUp: 4.5, shake: 1.35, cd: 8,
  galeR: 18, pull: 34, hold: 1.45, chance: 0.08, playerWind: 0.18,
  uppercutDur: 1.05, uppercutHit: 0.30, hitR: 4.2, hitstop: 0.06,
};
export function maxAttackDamage() { return TORNADO.dmg; }
// Enemy Villain C: 50% chance to recover mid-knockback (seeded via recoverRng for tests).
export const C_RECOVER = { chance: 0.5, after: 0.28 };
// Enemy Thrug: 50% chance to counter a choke grab or leg grab from the player or the ally,
// using his existing headbutt / spin-launch counters. Playable and ally Thrug still only
// counter when the player presses Y. Tests stub Math.random (< chance succeeds).
export const C_GRAB_COUNTER = { chance: 0.5 };
// Enemy Thrug only: all of his attacks deal 2x their current damage (caps included).
export const C_ENEMY_DMG = { mul: 2 };
// Enemy Thrug only: punch-type launches (normal / lunge punch, backhand, tornado)
// get 1.5x knockback. Playable and ally Thrug keep their existing punchPower knockback.
export const C_ENEMY_KB = { mul: 1.5 };
// Enemy Thrug only (Ben t283u): attacks 2x as fast. 1/mul on his attack decision interval, attack cooldowns and telegraph /
// warning time; mul on how fast his punch / grab / tackle actions and tornado gale play out. Damage and knockback unchanged.
// His choke-hold actions keep their existing 3x grabSpeed (not stacked). Playable / ally Thrug and enemy Temper Tiger unchanged.
export const C_ENEMY_SPD = { mul: 2 };
// Player finisher (all playable heroes): when a punch / finishing counter would kill the target, or they are at
// or under 10% HP, the punch impales them through the torso (cheap blood), then the body is peeled off the fist and tossed.
// Villain C's leg-grab spin-launch counter is exempt and stays a launch.
export const FINISHER = { hpFrac: 0.10, impale: 0.45, toss: 0.55, tossSpeed: 95, tossUp: 0.38 };
// Thrug (villain 3): while he holds a one-handed throat grab, punch is a free-hand backhand that releases the grab at high momentum.
export const BACKHAND = { dur: 0.28, hitAt: 0.12, up: 0.08, boomScale: 2.4 };
// punch dash: very fast lunge over a short distance, then the strike lands
// tackle homing (the lunge that turns into the choke grab): locked = strong steering, unlocked = aim-assist steering when the
// rival is roughly in front; both lead a moving target. Player catch radius is larger than the AI's (swept test, metres).
export const TACKLE = { assistCone: 0.5, assistRange: 220, lockTurn: 16, assistTurn: 7, assistMinDot: 0.15, lead: 0.6, catchR: 2.6, playerCatchR: 3.6 };
// choke grab (tackle connects): hold time, charged punch / spin throw / forward drive tuning
export const CHOKE = { hold: 5, chargeT: 1.0, spinT: 0.85, spinTurns: 1.5, throwSpeed: 220, driveStick: 0.6 };
// Thrug (villainC) neck-hold toss (Ben): instead of the spin throw, he keeps hold of the neck and flicks the victim
// away with one arm. dur = s from the B press to the release; the launch is the spin throw's (throwSpeed, damage, ragdoll).
export const NECK_TOSS = { dur: 0.36, up: 0.14 }; // up: slight upward arc on the sideways launch
// Centurion eye beam (player only): charge-up, sustained beam while RT is held, push + tumble scaled by beam time
export const EYE = { charge: 0.16, min: 0.35, max: 1.8, dps: 24, range: 300, hitR: 1.6, snap: 0.9 };
// Tiger roar beam: a fire beam from the mouth that uses exactly the eye beam's aim, march, hit test (hitR), damage and push; Tiger keeps his
// own timings / dps (same numbers as before: charge 0.24, hold 0.4..1.8 s, 24 dps). `rad` is the visual outer flame radius (m).
export const ROAR = { charge: 0.24, min: 0.4, max: 1.8, dps: 24, range: 300, hitR: EYE.hitR, snap: 0.86, rad: 0.9 };
// grab counter (player only, Y while held in the rival's choke grab): Centurion double-foot kick / Tiger arm-grab overhead slam
export const COUNTER = { invuln: 0.9,
  kick: { dur: 0.9, hitAt: 0.25, flipAt: 0.32, flipDur: 0.55, dmg: 38, speed: 230, up: 0.22, push: 22 },
  slam: { dur: 0.95, gripT: 0.12, liftT: 0.33, slamAt: 0.42, dmg: 24, down: 150, fwd: 8, radius: 1.25 },
  // Villain C (player): grabs the enemy's wrists and headbutts them. Knockback / momentum matches the kick counter.
  headbutt: { dur: 0.85, gripT: 0.08, hitAt: HEADBUTT.hitAt, dmg: 38, speed: 230, up: 0.22, push: 18, hold: 1.15 } };
// X punch = lock-on lunge "Superman punch": dash at the rival (nearest in front within assist range/cone even without lock-on;
// locked on = range up to max and perfect homing, unlocked = softer steering), lead a moving target, end in a heavy punch.
// Range is capped (no teleport): a target beyond max gets a max-length lunge toward it. Lunges over superMin m use the
// stretched Superman pose and the heavy impact.
export const DASH = { speed: 345, max: 135, free: 21, stop: 1.8, maxT: 0.7, assist: 112, cone: 0.55, lead: 0.5, softTurn: 11, superMin: 7, dmgSpeed: 230,
  impact: { kb: 120, kbSpeed: 0.55, spin: 14, dmgBonus: 10 } }; // (no upward lift: the lunge sends them along the punch)
// rival-only leg grab: when the player is close (or flies past / right after the rival dodges) it seizes a leg, giant-swings
// them and flings them into a ragdoll tumble. The player has `window` s to counter (Y): curl up and punch the grabber off.
// pursuit of a fleeing player (moving away from the villain): small cruise-speed bonus (not boost: boosting still escapes),
// intercept steering toward where the player will be, and a longer leg-grab / tackle catch from behind
export const PURSUIT = { bonus: 1.1, fleeMin: 15, fleeDot: 0.45, lead: 1.1, leadMax: 1.6, behindR: 6.5, behindChance: 0.5, tackleChance: 0.34, tackleLead: 1.0, behindCatchR: 3.4 };
export const LEG = { cd: 10, range: 4.2, passRange: 6.5, passSpeed: 25, chance: 0.3, passChance: 0.6, dodgeChance: 0.55,
  window: 1.5, throwAt: 1.55, dur: 1.75, spinMax: 12, spinUp: 1.1, armR: 0.95, armH: 1.25, leg: 0.95,
  throwSpeed: 150, throwUp: 0.3, throwDmg: 26,
  counter: { dur: 0.6, hitAt: 0.3, dmg: 30, speed: 140, up: 0.25, flipDur: 0.5 },
  // Villain C (player) breaks a leg grab by spinning super fast and launching the grabber (usual counter momentum).
  spinout: { dur: 0.8, hitAt: 0.42, dmg: 30, speed: 140, up: 0.25, rate: 22 } };
const mom = (speed, h) => speed * (0.6 + 0.4 * (h?.def?.mass ?? 1)); // impact momentum (heavier heroes hit the scenery harder)

// screen-facing lock-on marker: one small downward-pointing triangle floating just above the locked enemy's head, drawn on top of everything
function makeReticle() {
  const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 0.45, 0.25), transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, fog: false, side: THREE.DoubleSide });
  const tri = new THREE.Shape(); tri.moveTo(0, 0); tri.lineTo(-0.28, 0.47); tri.lineTo(0.28, 0.47); tri.closePath(); // tip at the origin, pointing down
  const m = new THREE.Mesh(new THREE.ShapeGeometry(tri), mat), g = new THREE.Group();
  m.position.y = 0.14; // small gap between the tip and the top of the head
  const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(-0.28, 0.47, 0), new THREE.Vector3(0.28, 0.47, 0)]),
    new THREE.LineBasicMaterial({ color: new THREE.Color(0.25, 0.03, 0.02), transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, fog: false })); // dark outline so it reads against bright sky
  edge.position.y = 0.14;
  g.add(m, edge); g.userData = { mat, edgeMat: edge.material };
  g.traverse(o => { o.renderOrder = 999; o.frustumCulled = false; });
  g.visible = false; return g;
}

// cooldowns (s) / durations
const MOVES = {
  blast: { dur: 0.55, cd: 0.7, fireAt: 0.14 },
  punch: { dur: 0.5, cd: 0.9, hitAt: 0.16 },
  tackle: { dur: 1.1, cd: 2.2 },
};

class AIBrain {
  constructor(i = 0) { this.i = i; this.t = 0; this.strafe = i % 2 ? -1 : 1; this.strafeT = 0; this.think = 0.2 * Math.min(i, 4); this.mode = 'approach'; this.wantFly = false; this.flyHold = 0; this.legCd = 4 + 3 * Math.min(i, 2); this.dodgeT = -9; } // (i = enemy slot: odd slots circle the other way)
}

// soft yellow sprite used as a faint glow on a telegraphing villain (MeshBasic / additive: works with post-processing off)
function makeWarnGlow() {
  const c = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  let map = null;
  if (c) {
    c.width = c.height = 64; const g = c.getContext('2d', { willReadFrequently: true });
    const grd = g.createRadialGradient(32, 32, 1, 32, 32, 32);
    // a soft gold ring (clear in the middle) so the warning reads as a halo around the villain, not a wash on the white suit
    grd.addColorStop(0, 'rgba(255, 220, 80, 0)');
    grd.addColorStop(0.42, 'rgba(255, 220, 80, 0)');
    grd.addColorStop(0.58, 'rgba(255, 210, 70, 0.85)');
    grd.addColorStop(0.78, 'rgba(255, 190, 50, 0.35)');
    grd.addColorStop(1, 'rgba(255, 180, 40, 0)');
    g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
    map = new THREE.CanvasTexture(c); map.needsUpdate = true;
  }
  const mat = new THREE.SpriteMaterial({ map, color: 0xffe078, transparent: true, opacity: 0.45, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false });
  const s = new THREE.Sprite(mat); s.scale.set(4.6, 5.6, 1); s.visible = false; s.frustumCulled = false; s.renderOrder = 8; return s;
}

// Tiger's fire beam: three nested additive cylinders (orange flame / yellow mid / white-hot core) sharing one cheap shader.
// Segments are laid out in metres (dense at the mouth, sparse far out) and clamped to the beam length, so the flare at the mouth
// is smooth at any length. LDR colours (no post-processing, no tone mapping on a ShaderMaterial).
const ROAR_ZS = [0, 0.25, 0.6, 1.1, 1.8, 2.8, 4.5, 7, 11, 18, 30, 55, 100, 180, 300];
const ROAR_VS = `uniform float rad, len, t, wob; varying float vz; varying vec3 vP; varying vec3 vN; varying vec3 vV;
void main() {
  float zm = min(position.z, len); float a = atan(position.y, position.x);
  float flare = mix(0.18, 1.0, smoothstep(0.0, 2.4, zm));
  float r = rad * flare * (1.0 + wob * (0.10 * sin(zm * 0.9 - t * 31.0 + a * 2.0) + 0.06 * sin(zm * 2.3 - t * 47.0 - a * 3.0)));
  vN = normalize(mat3(modelMatrix) * vec3(position.xy, 0.0));
  vz = zm; vP = vec3(position.xy, zm);
  vec4 wp = modelMatrix * vec4(position.xy * r, zm, 1.0); vV = normalize(cameraPosition - wp.xyz);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const ROAR_FS = `uniform float t, len, op, scale; uniform vec3 c0, c1, c2; varying float vz; varying vec3 vP; varying vec3 vN; varying vec3 vV;
float h(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float n3(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z); }
void main() {
  vec3 q = vec3(vP.xy * 1.7, vz * scale - t * 13.0);
  float n = 0.55 * n3(q) + 0.3 * n3(q * 2.1 + 7.3) + 0.15 * n3(q * 4.3 - 3.1);
  float facing = abs(dot(normalize(vN), normalize(vV)));
  float fade = smoothstep(0.0, 0.5, vz) * smoothstep(0.0, 0.9, len - vz);
  float f = clamp(n * 1.5 - 0.1, 0.0, 1.0);
  vec3 col = f < 0.5 ? mix(c0, c1, f * 2.0) : mix(c1, c2, (f - 0.5) * 2.0);
  float a = (0.28 + 0.72 * f) * pow(facing, 0.9) * fade * op;
  gl_FragColor = vec4(col, a);
}`;

export class Combat {
  constructor(scene, fx, city, cam, hud) {
    this.scene = scene; this.fx = fx; this.city = city; this.cam = cam; this.hud = hud;
    this.projectiles = []; this.t = 0; this.wt = 0; this.lastCombat = -99; this.enemies = [];
    this.coord = { lastAtk: -9, allyLast: -9, hunter: null, lead: 0, leadT: 5, starts: [] }; // villain coordination (see VILLAIN_AI)
    this.flick = { armed: true, cd: 0, switches: 0 }; this.lockTgt = null; this.dodgeIn = { cd: 0, n: 0 }; this.counterWin = 0;
    this.bump = { lb: false, rb: false, lbT: 0, rbT: 0 }; this.wRate = 1;
    this.stats = { hits: [] }; // for automated tests
    // flyUpdate calls this so ram-home is planned on the hero actually moving this frame (prepareInput's this.player can lag a swap)
    Hero.ramPlanner = (h) => { if (h?.isPlayer) this.planRamHome(h); };
    // light-ray beam: additive HDR core + soft glow cylinder (bloom picks up the >1 colour)
    const g = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true); g.translate(0, 0.5, 0); g.rotateX(Math.PI / 2);
    this.beamCore = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 8, 5.5), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: true }));
    this.beamGlow = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.5, 0.45), transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    this.beamCore.visible = this.beamGlow.visible = false; this.beamCore.frustumCulled = this.beamGlow.frustumCulled = false;
    scene.add(this.beamCore, this.beamGlow); this.beam = null;
    // twin eye beams: HDR core + soft glow per eye (bloom picks them up)
    const coreM = new THREE.MeshBasicMaterial({ color: new THREE.Color(10, 9.5, 7.5), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    const glowM = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 1.5, 0.8), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.eyeMeshes = [0, 1].map(() => { const c = new THREE.Mesh(g, coreM), w = new THREE.Mesh(g, glowM); for (const m of [c, w]) { m.visible = false; m.frustumCulled = false; m.renderOrder = 6; scene.add(m); } return { c, w }; });
    this.eyeGlowM = glowM; this.eyeBeam = null; this._eyes = [V(), V()];
    this.boltBeam = new BoltBeam(scene); this.cRed0 = new THREE.Color(7, 1.2, 0.6); this.cRed1 = new THREE.Color(2.4, 0.08, 0.05); // Black Feud RT: red lightning from both palms (one mesh)
    // roar fire beam: outer orange flame, yellow mid layer, white-hot core (nested additive cylinders, one shader)
    const zg = new THREE.CylinderGeometry(1, 1, 1, 24, ROAR_ZS.length - 1, true); { const p = zg.attributes.position, nr = ROAR_ZS.length;
      for (let i = 0; i < p.count; i++) { const row = Math.round((p.getY(i) + 0.5) * (nr - 1)); p.setXYZ(i, p.getX(i), p.getZ(i), ROAR_ZS[row]); }
      zg.computeBoundingSphere(); zg.boundingSphere.radius = 400; }
    const C3 = (r, g, b) => new THREE.Color(r, g, b);
    const mkBeam = (rad, c0, c1, c2, op, scale, wob, add) => new THREE.Mesh(zg, new THREE.ShaderMaterial({
      uniforms: { t: { value: 0 }, len: { value: 30 }, rad: { value: rad }, wob: { value: wob }, op: { value: op }, scale: { value: scale }, c0: { value: c0 }, c1: { value: c1 }, c2: { value: c2 } },
      vertexShader: ROAR_VS, fragmentShader: ROAR_FS, transparent: true, depthWrite: false, blending: add ? THREE.AdditiveBlending : THREE.NormalBlending, side: THREE.DoubleSide }));
    // outer + mid layers blend normally (so the orange stays orange over a bright sky); the core is additive and burns to white
    this.roarCones = [mkBeam(ROAR.rad, C3(0.62, 0.07, 0.0), C3(1.0, 0.32, 0.02), C3(1.0, 0.55, 0.08), 0.8, 0.2, 1, false),
      mkBeam(ROAR.rad * 0.5, C3(1.0, 0.36, 0.02), C3(1.0, 0.6, 0.08), C3(1.0, 0.82, 0.3), 0.7, 0.3, 0.6, false),
      mkBeam(ROAR.rad * 0.2, C3(1.0, 0.75, 0.4), C3(1.0, 0.93, 0.7), C3(1.0, 1.0, 1.0), 1.0, 0.45, 0.4, true)];
    for (const m of this.roarCones) { m.visible = false; m.frustumCulled = false; m.renderOrder = 6 + this.roarCones.indexOf(m) * 0.1; scene.add(m); }
    this.cFire0 = new THREE.Color(6, 3.4, 0.9); this.cFire1 = new THREE.Color(3, 0.35, 0.04);
    this.cGold0 = new THREE.Color(7, 6, 3.5); this.cGold1 = new THREE.Color(2.5, 1.6, 0.4);
    this.lockOn = false; this.lockLostT = 0; this.lockPop = 0; this.reticle = makeReticle(); scene.add(this.reticle);
    // faint yellow attack telegraph (glow on the villain; HUD draws a soft screen-edge tint). Xbox-safe: no post-processing.
    this.warnGlow = makeWarnGlow(); scene.add(this.warnGlow); this.warn = null; this.VILLAIN_ATK = VILLAIN_ATK; this.ALLY_ATK = ALLY_ATK; this.ALLY_AI = ALLY_AI; this.VILLAIN_AI = VILLAIN_AI; this.TORNADO = TORNADO; this.COUNTER = COUNTER; this.C_RECOVER = C_RECOVER; this.C_GRAB_COUNTER = C_GRAB_COUNTER; this.C_ENEMY_DMG = C_ENEMY_DMG; this.C_ENEMY_KB = C_ENEMY_KB; this.FINISHER = FINISHER; this.BACKHAND = BACKHAND; this.MOMENTUM = MOMENTUM;
    Hero.onHardFall = (h, impact, preMul, preReentry, fire) => this.handleHardFall(h, impact, preMul, preReentry, fire);
    Hero.onLandingFire = (h, impact) => this.fx.reentryImpact?.(h.pos.clone(), surfaceNormalAt(this.city, h.pos), Math.max(0.4, reentryForSpeed(impact)), true, false);
    Hero.crashDustScale = (h, into, hardFall = false, preReentry = 0, impact = 0) => (hardFall ? Math.max(preReentry || 0, reentryForSpeed(impact)) > 0.05 : Math.max(h.reentry || 0, reentryForSpeed(into)) > 0.1) ? 2 : 1;
  }
  chooseAttack(r) { return chooseVillainAttack(r); }
  chooseAllyAttack(r) { return chooseAllyHeroAttack(r); }
  // Tiger / Centurion as the AI ally may use their player RT beam; villains (including Thrug) may not.
  isEnemyThrug(h) { return !!(h && h.key === 'villainC' && !h.playable && h !== this.player && h !== this.ally && !h._tigerFoe); } // enemy Thrug (incl. wave clones); not player / ally Thrug, not enemy Tiger
  isBeamAlly(h) { return !!(h && ((this.ally === h && h !== this.player && (h.key === 'tiger' || h.key === 'centurion' || h.key === 'blackFeud')) || (h._tigerFoe && h !== this.player))); } // (h._tigerFoe: the pause-menu Enemy Temper Tiger rolls the same blast / grab / punch mix as the ally)

  // ---------- AI brains (one per villain) ----------
  brainOf(v) {
    if (!v.brain) { const i = v._slot ?? Math.max(0, this.enemies.indexOf(v)); v.brain = new AIBrain(i); v.aiCam = { forward: V(0, 0, 1), flatForward: V(0, 0, 1), right: V(-1, 0, 0), yawFacing: 0 }; }
    return v.brain;
  }
  get ai() { return this.enemies[0] ? this.brainOf(this.enemies[0]) : (this._ai || (this._ai = new AIBrain())); } // (tests / first villain)
  get aiCam() { const e = this.enemies[0]; if (e) { this.brainOf(e); return e.aiCam; } return this._aiCam || (this._aiCam = { forward: V(0, 0, 1), flatForward: V(0, 0, 1), right: V(-1, 0, 0), yawFacing: 0 }); }
  alive() { return this.enemies.filter(e => !e.ko); }
  // the villain the player's moves aim at: the lock target, else the best one in front of the camera (angle + distance)
  focus(P, fwd = this.camFwd) {
    const L = this.lockTarget(); if (L) return L;
    let best = null, bs = -1e9;
    for (const e of this.enemies) {
      if (e.ko) continue;
      const to = this.chest(e, t1).sub(this.chest(P, t2)), d = to.length(); to.divideScalar(d || 1);
      const sc = (fwd ? to.dot(fwd) : 0) * 60 - d * 0.25; if (sc > bs) { bs = sc; best = e; }
    }
    return best || this.enemies[0] || null;
  }
  // ---------- lock-on ----------
  dropTackleLock() {
    this.setLock(false);
    if (this.reticle) this.reticle.visible = false;
    if (this.cam) { this.cam.lockTarget = null; this.cam.lockYaw = 0; this.cam.lockPitch = 0; }
  }
  initTackleSteering(h, act) {
    const speed = h.topTackleSpeed();
    act.carrySpeed = speed;
    if (act.ram) act.ramSpeed = speed;
    const fwd = this.cam?.forward || this.camFwd;
    if (fwd) { act.steerStartYaw = Math.atan2(fwd.x, fwd.z); act.steerStartPitch = Math.asin(clamp(fwd.y, -1, 1)); }
    h.vel.copy(act.carryDir).multiplyScalar(speed);
    h.ramHome = null;
  }
  setLock(v, tgt = null) { if (v && !tgt) tgt = (this.enemies || []).find(e => !e.ko) || null; // no target given: first standing villain
    this.lockOn = v && !!tgt; this.lockTgt = this.lockOn ? tgt : null; this.lockLostT = 0; this.lockPop = this.lockOn ? 1 : 0; }
  bestLock(P, range = LOCK.range) { // nearest to the screen centre (and close) within range
    const f = this.focus(P, this.cam.forward); return f && !f.ko && P.pos.distanceTo(f.pos) < range ? f : null;
  }
  switchLock(P, dir) { // flick: the next villain on that side of the screen, else (only one other) whichever is left
    const cur = this.lockTgt, R = this.cam.right, side = h => t1.copy(h.pos).sub(P.pos).dot(R);
    const cands = this.enemies.filter(e => e !== cur && !e.ko && P.pos.distanceTo(e.pos) < LOCK.lose);
    if (!cands.length) return false;
    const s0 = cur ? side(cur) : 0;
    const ahead = cands.filter(e => dir > 0 ? side(e) > s0 : side(e) < s0).sort((a, b) => Math.abs(side(a) - s0) - Math.abs(side(b) - s0));
    const next = ahead[0] || cands[0];
    this.lockTgt = next; this.lockLostT = 0; this.lockPop = 1; this.flick.switches++; this.cam.lockBlend = 0; // the camera eases across
    this.hud?.say(`Locked on: ${next.def.name}`);
    this.stats.hits.push({ t: this.t, kind: 'lockSwitch', amount: 0, target: next.key, dir });
    return true;
  }
  updateLock(dt, P, enemies, inp) {
    if (enemies && !Array.isArray(enemies)) enemies = [enemies]; if (enemies) this.enemies = enemies;
    // The grab lunge, hold and grab follow-ups share the 'tackle' action; only an actual tackle carry clears lock-on.
    const playerTackle = !!P && P.action?.type === 'tackle' && P.action.mode === 'drive';
    if (playerTackle && (this.lockOn || this.lockTgt)) this.dropTackleLock();
    if (inp && inp.lockPressed && !playerTackle) {
      if (this.lockOn) { this.setLock(false); this.hud?.say('Lock off'); }
      else { const t = this.bestLock(P); if (t) { this.setLock(true, t); this.hud?.say(`Locked on: ${t.def.name}`); } else this.hud?.say('No target in range'); }
    }
    // right-stick flick LEFT / RIGHT to switch target (keyboard [ / ]); up / down is camera pitch
    const F = this.flick, x = inp?.rsX ?? 0; F.cd = Math.max(0, F.cd - dt);
    if (Math.abs(x) < LOCKSW.dead) F.armed = true;
    const D = this.dodgeIn; D.cd = Math.max(0, D.cd - dt); this.counterWin = Math.max(0, this.counterWin - dt);
    if (this.lockOn) {
      if (inp && Math.abs(x) >= LOCKSW.dead) inp.lookX = 0; // while locked the stick X is the target switch, not a camera orbit
      if (F.armed && F.cd <= 0 && Math.abs(x) > LOCKSW.flick) { F.armed = false; F.cd = LOCKSW.cd; this.switchLock(P, Math.sign(x)); }
      if (inp?.swX && F.cd <= 0 && !F.kbHeld) { F.cd = LOCKSW.cd; this.switchLock(P, Math.sign(inp.swX)); } F.kbHeld = !!inp?.swX;
      if (inp && (inp.dodgeLPressed || inp.dodgeRPressed) && D.cd <= 0) this.startDodge(P, inp.dodgeRPressed ? 1 : -1);
      const E = this.lockTgt, far = P.pos.distanceTo(E.pos) > LOCK.lose;
      if (far || E.ko) this.lockLostT += dt; else this.lockLostT = 0;
      if (this.lockLostT > (E.ko ? LOCK.koT : LOCK.loseT)) {
        const other = E.ko && this.enemies.find(e => e !== E && !e.ko && P.pos.distanceTo(e.pos) < LOCK.range);
        if (other) { this.lockTgt = other; this.lockLostT = 0; this.lockPop = 1; this.cam.lockBlend = 0; this.hud?.say(`Target down – locked on: ${other.def.name}`); }
        else { this.setLock(false); this.hud?.say(E.ko ? 'Target down – lock off' : 'Target out of range – lock off'); }
      }
    }
    this.updateReticle(dt, this.lockTgt);
  }
  // bumper tap / hold (locked on only). Called once per frame, before the player moves so a locked-on bumper tap
  // doesn't also apply a sliver of boost / descend.
  prepareInput(dt, inp) {
    this.planRamHome(this.player);
    if (!inp) return;
    const B = this.bump, tap = DODGE.tap;
    if (!this.lockOn) { B.lb = B.rb = false; return; }
    if (inp.lbPressed) { B.lb = true; B.lbT = 0; }
    if (inp.rbPressed) { B.rb = true; B.rbT = 0; }
    if (B.lb) {
      B.lbT += dt;
      if (inp.lb && B.lbT <= tap + 1e-6) inp.descend = inp.descendKey || 0; // still in the tap window: don't descend
      if (inp.lbReleased) { if (B.lbT <= tap + 1e-6) inp.dodgeLPressed = true; B.lb = false; }
      else if (B.lbT > tap) { if (inp.lb) inp.descend = Math.max(inp.descend || 0, 1); B.lb = false; }
    }
    if (B.rb) {
      B.rbT += dt;
      if (inp.rb && B.rbT <= tap + 1e-6) inp.boost = inp.boostKey || 0;
      if (inp.rbReleased) { if (B.rbT <= tap + 1e-6) inp.dodgeRPressed = true; B.rb = false; }
      else if (B.rbT > tap) { if (inp.rb) inp.boost = Math.max(inp.boost || 0, 1); B.rb = false; }
    }
  }
  // an incoming villain punch / grab / body-tackle that would land during the i-frames, or is telegraphed and lands
  // during the dodge or just after (`iframes + after` seconds of real time)
  evadesIncoming(P) {
    const win = DODGE.iframes + DODGE.after, wr = this.wRate > 1e-3 ? this.wRate : 1;
    for (const e of this.enemies) {
      const a = e.action; if (!a || a.done || e.ko || e.ragdoll || e.grabbing || e.def.swat) continue; // (a dodge only counts against a real villain attack)
      if (a.mode && a.mode !== 'drive') continue;
      const kind = a.kind || a.type; if (kind !== 'punch' && kind !== 'grab' && kind !== 'tackle') continue;
      if (a.target && a.target !== P) continue;
      if (!a.target) {
        const to = this.chest(P, t1).sub(this.chest(e, t2)), d = to.length();
        if (d > 40 || (d > 1e-3 && to.dot(e.aim) < 0.5 * d)) continue;
      }
      const inPlay = a.warn || a.pending || a.telegraph > 0 || a.dash || a.type === 'tackle' || a.type === 'punch';
      if (!inPlay) continue;
      if (a.impactAt != null) {
        const remainR = (a.impactAt - this.wt) / wr;
        if (remainR <= win + 1e-4 && remainR > -0.2) return true;
      } else {
        const d = this.chest(P, t1).distanceTo(this.chest(e, t2));
        const sp = a.dash?.speed || e.vel.length() || 80;
        if (d / Math.max(sp, 8) <= win) return true;
      }
    }
    return false;
  }
  // ---------- lock-on dodge ----------
  startDodge(P, s) {
    const E = this.lockTgt;
    if (!this.lockOn || !E || P.ko || P.ragdoll || P.grabbedBy || P.legGrabbedBy || P.slammedBy || P.grabbing || P.dodge) return false;
    if (P.action) { if (P.action.type === 'tackle' && P.action.mode) return false; P.action = null; } // (cancels a wind-up / beam)
    const to = t1.copy(E.pos).sub(P.pos).setY(0); const r = Math.max(2, to.length()); to.normalize();
    const side = V(-to.z, 0, to.x).multiplyScalar(s); // s = +1: to the player's right (as seen looking at the target)
    P.dodge = { t: 0, dur: DODGE.dur, s, tgt: E, r, v: side.clone().multiplyScalar(DODGE.dist / DODGE.dur), side };
    P.vel.copy(P.dodge.v); P.invulnT = Math.max(P.invulnT, DODGE.iframes); P.dodgeUntil = this.t + DODGE.iframes; this.dodgeIn.cd = DODGE.cd; this.dodgeIn.n++;
    const evaded = this.evadesIncoming(P);
    for (const e of this.enemies) { const a = e.action; // only attacks that would have landed in the evade window lose the player
      if (!evaded || !a || a.target !== P) continue;
      if (a.type === 'tackle' && !e.grabbing) { a.target = null; a.dodged = true; }
      if (a.type === 'punch') { a.target = null; a.dodged = true; } }
    const fire = P.def.style === 'fire', c = this.chest(P, V());
    if (fire) { P.fireBurst?.(P.pos, 45, 16); this.fx.shockwaveOriented?.(c, side.clone().negate(), 0xff8a30, 9, 0.35, 0.7); }
    else { this.fx.shockwaveOriented?.(c, side.clone().negate(), 0xe8f0ff, 9, 0.35, 0.7); this.fx.shockwave(P.pos.clone().setY(P.pos.y + 0.2), 0xe8e2d0, 6); }
    this.burst(c, P, 14, 7); whooshSound(fire); if (P.isPlayer) { P.fovKick = (P.fovKick || 0) + 6; this.cam.shake?.(0.1); }
    if (evaded) { this.counterWin = DODGE.slowT; this.onDodge?.(P, s); }
    this.stats.hits.push({ t: this.t, kind: 'dodge', amount: 0, dir: s, target: E.key, evaded });
    return true;
  }
  dodgeStep(dt, P) { // strafe around the target at a constant radius; flame / wind trail
    const d = P.dodge; if (!d) return; d.t += dt;
    if (P.ko || P.ragdoll || P.grabbedBy || P.legGrabbedBy || d.t >= d.dur) { P.vel.multiplyScalar(0.15); P.dodge = null; return; }
    const to = t1.copy(d.tgt.pos).sub(P.pos).setY(0), cur = Math.max(0.5, to.length()); to.divideScalar(cur);
    d.side.set(-to.z, 0, to.x).multiplyScalar(d.s);
    d.v.copy(d.side).multiplyScalar(DODGE.dist / DODGE.dur).addScaledVector(to, clamp((cur - d.r) * 10, -20, 20));
    const c = this.chest(P, t2), fire = P.def.style === 'fire';
    for (let i = 0; i < 4; i++) (fire ? this.fx.fire : this.fx.spark).emit(c, t3.copy(d.side).multiplyScalar(-6 - Math.random() * 8).add(t4.set((Math.random() - .5) * 3, (Math.random() - .5) * 3, (Math.random() - .5) * 3)), 0.3 + Math.random() * 0.3, fire ? this.cFire0 : this.cGold0, fire ? this.cFire1 : this.cGold1);
  }
  updateReticle(dt, E) {
    const r = this.reticle, cam = this.cam.cam;
    r.visible = this.lockOn && !!E && E.visibleFlag !== false;
    if (!r.visible) return;
    this.lockPop = Math.max(0, this.lockPop - dt * 4);
    r.position.copy(E.pos); r.position.y = E.pos.y + (E.def.height ?? 1.83); r.quaternion.copy(cam.quaternion); // at the top of the head (uses the character's height)
    const d = r.position.distanceTo(cam.position);
    const k = d * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) * 0.12 * (1 + 0.6 * this.lockPop * this.lockPop); // ~1/3 the old marker's size, roughly constant on screen
    r.scale.setScalar(Math.max(k, 0.9));
    const u = r.userData, op = this.lockLostT > 0 ? 0.45 + 0.4 * Math.abs(Math.sin(this.t * 12)) : 0.95;
    u.mat.opacity = op; u.edgeMat.opacity = op * 0.95;
  }
  lockTarget() { return this.lockOn && this.lockTgt && !this.lockTgt.ko ? this.lockTgt : null; }

  // ---------- helpers ----------
  chest(h, out) { return out.copy(h.pos).setY(h.pos.y + CHEST * h.def.height / 1.83); }
  handPos(h, out) { const f = h.fists?.[0]; if (f) { h.rig.root.updateMatrixWorld(true); return f.getWorldPosition(out); } return this.chest(h, out).addScaledVector(h.aim, 0.8); }
  canAct(h) { return !h.ragdoll && !h.grabbedBy && !h.legGrabbedBy && !h.ko && !h.action; }
  // aim assist: snap to the opponent if roughly in front, else use the given direction
  aimAt(h, target, fallback, cone = 0.72, range = 220) {
    const to = this.chest(target, t1).sub(this.chest(h, t2)); const d = to.length();
    if (target.ko || d > range) return fallback.clone().normalize();
    to.divideScalar(d);
    return to.dot(fallback) > cone || d < 5 ? to.clone() : fallback.clone().normalize();
  }
  // target: hero to track during the move (lock-on / aim assist), or null
  start(h, type, aim, target = null) {
    const kind = type === 'grab' ? 'grab' : type;
    const move = type === 'grab' ? 'tackle' : type;
    if (!this.canAct(h) || (h.cd[move] ?? 0) > 0) return false;
    if (move === 'blast' && h.def.noSpecial) return false; // Nolan: no special move
    if (move === 'blast' && ((h.def.villain && !h._tigerFoe) || (this.player && h !== this.player && !this.isBeamAlly(h)))) return false; // beams: player, or Tiger / Centurion as ally (never villains / Thrug)
    h.aim.copy(aim).normalize();
    if (move === 'tackle' && (h.def.noFly || h.groundOnly)) { h.aim.y = 0; if (h.aim.lengthSq() < 1e-6) h.aim.set(Math.sin(h.yaw), 0, Math.cos(h.yaw)); h.aim.normalize(); } // Black Feud: the grab lunge runs along the ground
    h.action = { type: move, kind, t: 0, dur: MOVES[move].dur, done: false, target };
    if (move === 'punch') h.selectPunchSide?.(h.action);
    h.cd[move] = MOVES[move].cd * (this.isEnemyThrug(h) ? 1 / C_ENEMY_SPD.mul : 1) * (this.isAllyAI(h) ? ALLY_ATK.delayMul : 1); // enemy Thrug: 2x attack speed; the AI ally recovers twice as fast as an enemy
    if (move === 'blast' && (h.def.style === 'clean' || h.def.style === 'fire' || h.def.lightning)) { Object.assign(h.action, { beam: true, dur: 99, onT: 0, hitT: 0, dmgAcc: 0 }); h.cd.blast = 0; }
    const villainAtk = h !== this.player && !!h.def.villain && !h.playable && (kind === 'punch' || kind === 'grab' || kind === 'tackle');
    if (villainAtk) {
      // 1.2 s world-time wind-up: warning on now, the lunge / charge starts later so the hit lands at impactAt
      let tel = h.def.swat ? SWAT.telegraph : VILLAIN_ATK.telegraph; // SWAT: short wind-up, no yellow warning (harmless)
      if (this.isEnemyThrug(h)) tel /= C_ENEMY_SPD.mul; // enemy Thrug: 2x attack speed (1.2 s -> 0.6 s warning)
      const act = h.action; act.warn = !h.def.swat; act.telegraph = tel; act.telegraphDur = tel;
      act.impactAt = this.wt + tel; act.dur = tel + MOVES[move].dur; act.pending = kind === 'punch' ? 'dash' : 'launch'; act.swingT = 0;
      return true;
    }
    if (move === 'tackle') { h.action.carryDir = h.aim.clone(); h.action.carrySpeed = h.mv.tackleSpeed * 1.25;
      h.vel.copy(h.aim).multiplyScalar(Math.max(h.vel.dot(h.aim), h.mv.tackleSpeed * (h === this.player ? PLAYER_GRAB.launch * PLAYER_GRAB.speed : 0.6))); // explosive launch (the player's is harder)
      if (h.def.style === 'fire') h.fireBurst(h.pos, 70, 20); else this.fx.shockwave(h.pos.clone().setY(Math.max(h.pos.y, 0)), 0xe8e2d0, 18); this.shakeNear(h.pos, 0.25); }
    if (move === 'punch') this.startDash(h, target);
    return true;
  }
  // villain punches use a much bigger, faster lunge than the player (player DASH is unchanged)
  dashParams(h) { if (h?.def?.swat) return { ...DASH, speed: SWAT.lunge.speed, max: SWAT.lunge.max, softTurn: SWAT.lunge.turn }; return h === this.player || !h?.def?.villain ? DASH : { ...DASH, speed: VILLAIN_ATK.punchSpeed, max: VILLAIN_ATK.punchMax, softTurn: VILLAIN_ATK.punchTurn }; }
  // punch lunge: dash at very high speed toward the target (stop just short of it) or a short way forward
  startDash(h, target) {
    const D = this.dashParams(h);
    let dist = D.free;
    if (target) { const to = this.chest(target, t1).sub(this.chest(h, t2)); const d = to.length(); h.aim.copy(to.divideScalar(d || 1)); this.swatLevel(h); dist = clamp(d - D.stop, 0, D.max); }
    else if (h.state === 'ground') { h.aim.y = 0; if (h.aim.lengthSq() < 1e-4) h.aim.set(Math.sin(h.yaw), 0, Math.cos(h.yaw)); h.aim.normalize(); }
    if (dist < 0.8) { h.vel.addScaledVector(h.aim, 10); return; } // already in reach: plain punch
    const act = h.action;
    act.dash = { left: dist, t: 0, speed: D.speed, cap: D.speed, used: 0, trav: 0, skip: true, pre: Math.max(0, h.vel.dot(h.aim)) }; act.dashed = true; act.dashPre = act.dash.pre;
    act.lunge = !!target && dist > D.superMin; // Superman pose + heavy impact
    const fire = h.def.style === 'fire', c = this.chest(h, V());
    this.fx.shockwaveOriented?.(c.clone().addScaledVector(h.aim, -0.5), h.aim, fire ? 0xff8a30 : 0xe8f0ff, 7, 0.35, 0.7);
    this.burst(c.clone().addScaledVector(h.aim, 1.2), h, 10, 6);
    if (h.isPlayer) { h.fovKick = (h.fovKick || 0) + 9; this.cam.shake(0.18); }
    whooshSound(fire);
  }
  // per frame while dashing: re-aim at the target, trail effect, end on arrival / distance / wall
  dashStep(dt, a, act) {
    const D = this.dashParams(a);
    const ds = act.dash; ds.t += dt;
    const tgt = act.target && !act.target.ko && !act.dodged ? act.target : null;
    if (ds.skip) ds.skip = false; else { const st = a.vel.length() * dt; ds.left -= st; ds.trav += st; } // (the start frame hasn't moved yet)
    if (tgt) { // home in; villains snap to the player's current position (strong tracking), the player still leads a moving target
      const to = this.chest(tgt, t1).sub(this.chest(a, t2)); const d = to.length();
      if (a === this.player) to.addScaledVector(tgt.vel, clamp(d / D.speed, 0, 0.4) * D.lead);
      const dl = to.length(); if (dl > 1e-3) { to.divideScalar(dl); if (act.soft && a === this.player) a.aim.lerp(to, Math.min(1, dt * D.softTurn)).normalize(); else a.aim.copy(to); this.swatLevel(a); this.aiLevelDive(a); }
      if (d < D.stop + 0.3) ds.left = 0; else { ds.cap = (d - D.stop) / dt; ds.left = Math.min(D.max - ds.trav, d - D.stop); } // range budget (no teleport)
    } else ds.cap = Math.max(0, ds.left) / dt;
    const fire = a.def.style === 'fire', P = fire ? this.fx.fire : this.fx.spark, c0 = fire ? this.cFire0 : this.cGold0, c1 = fire ? this.cFire1 : this.cGold1;
    const c = this.chest(a, t3);
    for (let i = 0; i < 6; i++) P.emit(t4.copy(c).addScaledVector(a.aim, -0.3 - 0.7 * Math.random()).add(t2.set((Math.random() - .5) * 0.6, (Math.random() - .5) * 0.9, (Math.random() - .5) * 0.6)), t1.copy(a.aim).multiplyScalar(-4 - Math.random() * 6), 0.1 + Math.random() * 0.12, c0, c1);
    const blocked = ds.used > 10 && a.vel.length() < ds.used * 0.4; // hit a wall / the ground
    if (ds.left <= 0 || ds.t > D.maxT || blocked) this.endDash(a, act);
  }
  endDash(a, act) {
    if (!act || !act.dash) return; act.dash = null;
    const keep = a.state === 'ground' ? 8 : 18; const v = a.vel.length(); if (v > keep) a.vel.multiplyScalar(keep / v);
  }
  // 1.2 s wind-up: face / home on the player's current position, then launch so the hit lands at impactAt
  telegraphStep(dt, a, act) {
    const tgt = !act.dodged && act.target && !act.target.ko ? act.target : null;
    if (tgt) {
      const to = this.chest(tgt, t1).sub(this.chest(a, t2)); const d = to.length();
      if (d > 1e-3) { to.divideScalar(d); a.aim.copy(to); this.swatLevel(a); } // snap to current position (no lag)
    }
    a.vel.multiplyScalar(Math.exp(-dt * 5));
    const remain = act.impactAt - this.wt; act.telegraph = Math.max(0, remain);
    let travel = 0.08;
    if (act.pending === 'dash') {
      const D = this.dashParams(a); const d = tgt ? this.chest(tgt, t1).distanceTo(this.chest(a, t2)) : 4;
      travel = d < D.stop + 0.8 ? MOVES.punch.hitAt : clamp((d - D.stop) / D.speed, 0.04, 0.4);
    } else if (act.pending === 'launch') {
      const d = tgt ? this.chest(tgt, t1).distanceTo(this.chest(a, t2)) : 8;
      const sp = Math.max(a.mv.tackleSpeed * 0.6, 80);
      travel = clamp((d - TACKLE.catchR) / sp, 0.06, 0.5);
    }
    if (remain <= travel + 1e-4) this.releaseTelegraphLaunch(a, act);
  }
  releaseTelegraphLaunch(a, act) {
    const pending = act.pending; act.pending = null; act.telegraph = 0; act.swingT = 0;
    if (pending === 'dash') this.startDash(a, act.dodged ? null : act.target);
    else if (pending === 'launch') {
      act.carryDir = a.aim.clone(); act.carrySpeed = a.mv.tackleSpeed * 1.25;
      a.vel.copy(a.aim).multiplyScalar(Math.max(a.vel.dot(a.aim), a.mv.tackleSpeed * 0.6));
      if (a.def.style === 'fire') a.fireBurst(a.pos, 70, 20); else this.fx.shockwave(a.pos.clone().setY(Math.max(a.pos.y, 0)), 0xe8e2d0, 18);
      this.shakeNear(a.pos, 0.25);
    }
  }
  // which villain (if any) is in the 1.2 s warning window, for the glow + HUD tint.
  // only attacks aimed at the player-controlled hero (combat.player): if the ally is the target, no yellow indicator.
  warningState(cam) {
    let who = null;
    for (const e of this.enemies) {
      const a = e.action; if (!a || !a.warn || a.done || e.ragdoll || e.ko) continue;
      if (a.mode && a.mode !== 'drive') continue; // choke hold / follow-through: warning is over
      if (a.kind === 'punch' && a.swingT > 0.2 && !a.dash) continue;
      if (a.target !== this.player) continue; // ally (or anyone else / no target after a dodge): not "at you"
      who = e; break;
    }
    if (!who) { if (this.warnGlow) this.warnGlow.visible = false; this.warn = null; return { on: false, k: 0, sx: 0, sy: 0, kind: null, left: 0, attacker: null, glow: false }; }
    const act = who.action, left = Math.max(0, (act.impactAt ?? this.wt) - this.wt);
    const pulse = 0.42 + 0.10 * Math.sin(this.wt * 7.5);
    const g = this.warnGlow;
    if (g) { this.chest(who, g.position); g.position.y += 0.25; g.scale.set(5.0, 6.0, 1); g.material.opacity = pulse; g.visible = true; }
    let sx = 0, sy = 0, k = 0.55;
    if (cam) {
      const p = this.chest(who, t1).clone().project(cam);
      sx = clamp(p.x, -1.2, 1.2); sy = clamp(p.y, -1.2, 1.2);
      const off = Math.max(Math.abs(sx), Math.abs(sy));
      k = off > 1 ? 0.7 : 0.45; // slightly stronger if they're off-screen (so you can tell the side), still faint
    }
    this.warn = { on: true, k, sx, sy, kind: act.kind || act.type, left, attacker: who.key, glow: true, opacity: pulse };
    return this.warn;
  }
  clearWarn(h) { if (h?.action) { h.action.warn = false; h.action.telegraph = 0; h.action.pending = null; } if (this.warn?.attacker === h?.key) { if (this.warnGlow) this.warnGlow.visible = false; this.warn = null; } }

  damage(target, amount, attacker, kind, extra = {}) {
    if (target.ko) return 0;
    if (target.invulnT > 0) { this.stats.hits.push({ t: this.t, kind: 'blocked', amount: 0, target: target.key, attacker: attacker?.key, by: kind }); return 0; }
    if (attacker?.def?.swat && !target.def?.swat) { this.stats.hits.push({ t: this.t, kind: 'swatPunch', amount: 0, target: target.key, attacker: attacker.key, by: kind }); return 0; } // SWAT: no damage to anyone
    const enemyC = this.isEnemyThrug(attacker);
    if (enemyC) amount *= C_ENEMY_DMG.mul;
    const mm = Number.isFinite(extra.momentumMul) && extra.momentumMul > 1 ? extra.momentumMul : 1;
    if (!Number.isFinite(amount)) amount = 1;
    amount = Math.round(clamp(amount, 1, (extra.cap ?? 60) * mm * (enemyC ? C_ENEMY_DMG.mul : 1)));
    target.hp = Math.max(0, target.hp - amount); target.lastHitT = this.t; this.lastCombat = this.t;
    this.stats.hits.push({ t: this.t, kind, amount, target: target.key, attacker: attacker?.key, ...extra });
    if (attacker && attacker === this.ally && attacker !== this.player && this.enemies.includes(target)) this.brainOf(attacker).landed = target; // the ally switches foe after a hit (see allyInput)
    if (target.hp <= 0) { if (target.def?.swat) this.swatBlood(target, attacker); this.knockOut(target, extra); }
    if (!extra.finisher && kind !== 'wall' && kind !== 'ground' && !target.grabbedBy && !target.legGrabbedBy && !target.slammedBy) {
      const d = t4.copy(target.vel);
      if (d.lengthSq() < 1 && attacker) d.copy(target.pos).sub(attacker.pos);
      if (d.lengthSq() < 1e-4) d.set(-Math.sin(target.yaw), 0, -Math.cos(target.yaw));
      const inten = clamp(0.45 + (extra.speed || amount * 2.2) / 85, 0.45, 1.0);
      target.triggerHitReact?.(d, inten, !!target.ragdoll);
    }
    return amount;
  }
  // Preview the momentum damage multiplier if `target` is hit along `dir` with knockback `speed`
  // Returns > 1 only when the target is already moving roughly along the hit direction (same-direction stacking).
  hitMomentumMul(target, dir, speed, up = 0) {
    if (!target || !dir) return 1;
    const curSpd = target.vel.length();
    if (curSpd <= MOMENTUM.minCurSpeed) return 1;
    const hd = t7.copy(dir).setY(dir.y + up);
    if (hd.lengthSq() < 1e-8) return 1;
    hd.normalize();
    const align = target.vel.dot(hd) / curSpd;
    if (align <= MOMENTUM.alignDot) return 1;
    const imp = speed / (target.def.mass || 1);
    const cap = Math.max(MOMENTUM.maxSpeed, imp);
    const projected = Math.min(cap, curSpd * align + imp * stackedPushMul(target));
    return momentumMulForSpeed(projected);
  }
  // knockback goes exactly along `dir` (plus an optional explicit `up`, 0 by default): no forced lift, so a hit aimed down
  // drives the target down (into the ground / dunes: ragdollStep bounces it with an impact) and a level hit skims.
  // Directional momentum stacking: if the target is already moving along `dir` (dot > 0.25), add the new impulse onto their aligned speed.
  knockback(target, dir, speed, up = 0, ragdoll = false, spin = 6, attacker = null) {
    if (target.grabbedBy) this.releaseGrab(target.grabbedBy);
    if (target.legGrabbing) this.releaseLeg(target);
    this.clearWarn(target); target.action = null;
    const hd = t1.copy(dir).setY(dir.y + up);
    if (hd.lengthSq() < 1e-8) hd.set(0, 0, 1); else hd.normalize();
    const imp = speed / (target.def.mass || 1);
    const curSpd = target.vel.length();
    const align = curSpd > MOMENTUM.minCurSpeed ? target.vel.dot(hd) / curSpd : 0;
    let stacked = false;
    if (curSpd > MOMENTUM.minCurSpeed && align > MOMENTUM.alignDot) {
      stacked = true;
      const aligned = curSpd * align;
      const cap = Math.max(MOMENTUM.maxSpeed, imp);
      const newSpd = Math.min(cap, aligned + imp * stackedPushMul(target));
      t2.copy(target.vel).addScaledVector(hd, -aligned).multiplyScalar(0.25);
      target.vel.copy(hd).multiplyScalar(newSpd).add(t2);
      if (target.vel.length() > cap) target.vel.setLength(cap);
      target.momentumHits = Math.min(MOMENTUM.maxTier, (target.momentumHits || 0) + 1);
    } else {
      target.vel.copy(hd).multiplyScalar(imp);
      target.momentumHits = 0; target.momentumFireX3 = false;
    }
    const finalSpd = target.vel.length();
    target.momentumMul = momentumMulForSpeed(finalSpd);
    if (stacked && attacker && attacker === this.player && target !== this.player && target !== this.ally) {
      target.momentumTier = Math.max(1, Math.min(MOMENTUM.maxTier, target.momentumHits));
      target.momentumFireX3 = target.momentumTier === 3;
      this.hud?.showMomentum?.(target.momentumTier, target, attacker);
    } else if (!stacked) { target.momentumTier = 0; target.momentumFireX3 = false; }
    target.reentry = Math.max(target.reentry || 0, reentryForSpeed(finalSpd));
    if (ragdoll || target.ko) this.startRagdoll(target, spin);
    else {
      target.knockT = 0.45;
      if (target.state === 'ground') { if (target.vel.y > 0.5) { target.state = 'air'; target.pos.y += 0.1; } else target.vel.y = 0; }
      target.triggerHitReact?.(target.vel, clamp(0.52 + finalSpd / 85, 0.52, 0.95), false);
    }
    return { speed: finalSpd, stacked, momentumMul: target.momentumMul, reentry: target.reentry };
  }
  startRagdoll(h, spin = 6) { h.ragBlend = null;
    h.hitRecovery = null;
    if (h.flip?.recovery) h.flip = null; // a new knockback cancels the interrupted recovery flip
    if (h.legGrabbing && h.action?.type === 'leggrab') this.releaseLeg(h);
    this.clearWarn(h); h.action = null; h.knockT = 0; h.charge = 0; h.endSprint?.(); h.landT = 0;
    if (h.grabbing) this.releaseGrab(h);
    const hs = Math.hypot(h.vel.x, h.vel.z);
    // Face the impact origin (-vel) on initial launch so the crunched C-curve & trailing limbs open cleanly toward the attacker
    if (hs > 3) h.yaw = Math.atan2(-h.vel.x, -h.vel.z);
    const q = new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), -0.34);
    // spin mostly about the axis perpendicular to travel (tumble head over heels)
    const lv = t2.copy(h.vel).applyAxisAngle(V(0, 1, 0), -h.yaw); // velocity in root space
    const axis = V(lv.z, 0, -lv.x); if (axis.lengthSq() < 1e-4) axis.set(1, 0, 0); axis.normalize();
    axis.x += (Math.random() - 0.5) * 0.5; axis.y += (Math.random() - 0.5) * 0.6; axis.normalize();
    // Ben t393u: hold the forward C-curve without tumbling until the first ground contact.
    const fullSp = Math.min(16, Math.max(spin, h.vel.length() * 0.12)) + Math.random() * 2.5;
    h._recoverRoll = null; h._recoverT = 0; h._recoverTried = false;
    h.ragdoll = { q, av: V(), fullAv: axis.multiplyScalar(fullSp), launchDur: 0.48, t: 0, rest: 0, getUp: 0, flail: 1, bounces: 0, floor: 0,
      holdAirPose: true, hitGround: false, airQ: q.clone() };
    h.state = 'air';
    if (h.pos.y < 0.05) h.pos.y = 0.05;
    h.triggerHitReact?.(h.vel, clamp(0.72 + h.vel.length() / 65, 0.72, 1.0), true);
  }
  knockOut(h, extra = {}) {
    this.clearStompReentry(h);
    const heal = !h.ko && this.shouldHealPlayerOnKill(h);
    h.ko = true; h.koT = 0;
    if (heal) this.healPlayerOnKill(h);
    if (extra.finisher) { this.hud?.say(`${h.def.name} is down!`); return; } // posed on the fist until the toss
    if (!h.ragdoll) { h.vel.y = Math.max(h.vel.y, 8); this.startRagdoll(h, 7); }
    if (!h.def.swat) this.hud?.say(`${h.def.name} is down!`); // (a squad of 8 would spam the toast)
  }
  // Killing an enemy (A, B or Thrug — including a finisher, a throw, or an ally's kill) refills
  // the player-controlled hero to full HP. The HUD bars read player.hp each frame.
  shouldHealPlayerOnKill(h) {
    if (!h || h === this.player || h === this.ally || h.playable || h.parked || h.disposed) return false;
    return !!h.def?.villain && !h.def?.swat; // (SWAT grunts do no damage, so killing them doesn't refill you)
  }
  healPlayerOnKill(src) {
    const P = this.player; if (!P || P.ko || P.disposed) return;
    P.hp = P.maxHp;
    this.stats.hits.push({ t: this.t, kind: 'killHeal', amount: 0, target: P.key, attacker: src?.key });
  }

  // ---------- grab / building smash ----------
  releaseGrab(att) { this.clearStompReentry(att); if (att.grabbing) att.grabbing.heldFireX3 = false; this.clearStompReentry(att.grabbing); const v = att.grabbing; if (v) { v.grabbedBy = null; v.faceSlamPitch = undefined; } att.grabbing = null; att.slamLean = 0; att.slamSpeed = 0; if (att.action?.type === 'tackle') att.action.t = att.action.dur; }
  smash(att, victim, normal, hitPoint, speed) {
    const mm = Math.max(victim.momentumMul || 1, momentumMulForSpeed(speed));
    const re = Math.max(victim.reentry || 0, reentryForSpeed(speed));
    const dmg = this.damage(victim, (6 + 0.36 * speed) * mm, att, 'building', { speed, momentumMul: mm, reentry: re });
    this.momentumImpact(hitPoint, normal, re, 0.1, this.momentumFireActive(victim) || !!(victim.grabbedBy === att && victim.heldFireX3) || this.momentumFireActive(att));
    const cpw = this.fx.crash(hitPoint.clone().setY(Math.max(0.5, hitPoint.y - 0.6)), normal, mom(speed, victim), 'wall', re > 0.1 ? 2 : 1);
    const pw = clamp(speed / 100, 0.4, 3);
    this.fx.impact(hitPoint, normal, pw, false);
    if (pw > 1.3) { this.fx.impact(hitPoint.clone().add(t4.set(0, 2.5, 0)), normal, pw * 0.6, false); this.fx.dustBurst(hitPoint.clone().setY(Math.max(0, hitPoint.y - 2)), 60 + speed * 0.3, 20 + speed * 0.1); }
    const secondary = hitPoint.clone().setY(Math.max(0, hitPoint.y - 1));
    const dustScale = re > 0.1 ? 2 : 1;
    if (!normal || normal.clone().normalize().y >= 0.9995) this.fx.shockwave(secondary, 0xd8d0c0, dustScale * Math.min(80, 8 + speed * 0.22));
    else this.fx.shockwaveSurface(hitPoint, normal, 0xd8d0c0, dustScale * Math.min(80, 8 + speed * 0.22));
    this.fx.shockwaveOriented?.(hitPoint.clone().addScaledVector(normal, 0.3), normal, 0xfff0d8, dustScale * Math.min(60, 6 + speed * 0.15), 0.6, 0.7);
    this.shakeNear(hitPoint, Math.max(0.3, this.fx.crashShake(cpw)));
    this.releaseGrab(att);
    // rebound off the wall carries real momentum now (bounces down the street / into the next block)
    victim.vel.copy(normal).multiplyScalar(8 + speed * 0.2); victim.vel.y = 5 + speed * 0.04;
    this.startRagdoll(victim, 12);
    att.vel.copy(normal).multiplyScalar(14); att.vel.y = 6; att.action = null; att.knockT = 0.25;
    return dmg;
  }
  shakeNear(p, a) { const d = p.distanceTo(this.cam.cam.position); this.cam.shake(a * clamp(1.3 - d / 120, 0, 1)); }

  // wall test: push a probe out of building boxes and report the face normal
  wallHit(pos, r) {
    const p = t3.copy(pos), v = t4.set(0, 0, 0); this.city.collide(p, v, r);
    const dx = p.x - pos.x, dz = p.z - pos.z, d = Math.hypot(dx, dz);
    if (d < 1e-3) return null;
    return { normal: V(dx / d, 0, dz / d), point: V(p.x - dx / d * r, pos.y, p.z - dz / d * r) };
  }

  // ---------- per-frame ----------
  // dt: the player's (real) frame time; wdt: world time (slow motion scales everything except the player)
  update(dt, player, enemies, inp, camFwd, wdt = dt) {
    this.t += dt; this.wt = (this.wt || 0) + wdt; this.wRate = dt > 1e-8 ? wdt / dt : 1;
    if (!Array.isArray(enemies)) enemies = [enemies];
    this.enemies = enemies; player.isPlayer = true; for (const e of enemies) { e.isPlayer = false; this.brainOf(e); }
    this.player = player; this.pInp = inp; this.camFwd = camFwd;
    this.dodgeStep(dt, player);
    const all = [player, ...enemies];
    if (this.ally && this.ally !== player && !this.ally.disposed && !all.includes(this.ally)) all.push(this.ally);
    // recovery backflip: double-tap jump while tumbling (player only, never the AI)
    if (inp && inp.jumpPressed && player.ragdoll && !player.ko && !player.grabbedBy) {
      const rd = player.ragdoll;
      if (rd.getUp <= 0 && player.cd.recover <= 0 && this.t - (rd.lastTap ?? -9) < 0.3) this.recover(player);
      else rd.lastTap = this.t;
    }
    for (const h of all) { const hdt = h === player ? dt : wdt;
      for (const k in h.cd) h.cd[k] = Math.max(0, h.cd[k] - hdt);
      if (h.invulnT > 0) h.invulnT = Math.max(0, h.invulnT - hdt);
      // the punch wind-up holds while the dash is still closing the gap, so the fist lands on arrival
      if (h.action) { if (!(h.action.dash && h.action.t >= 0.08)) { const at = h.action.type; h.action.t += hdt * (this.isEnemyThrug(h) && (at === 'punch' || at === 'tackle' || at === 'tornado' || at === 'leggrab') ? C_ENEMY_SPD.mul : 1); } } // enemy Thrug: attacks play 2x as fast (incl. leg-grab giant swing)
      this.maybeMidKnockRecover(h, hdt);
    }
    // grab counter: Y while a villain holds you (player only: A/B and playable/ally Thrug never auto-counter).
    // Enemy Thrug's 50% auto-counter is rolled in grab() / legGrab() when he is the one being grabbed.
    if (inp && inp.yPressed && this.canCounter(player)) { if (player.legGrabbedBy) this.legCounter(player, player.legGrabbedBy); else this.counter(player, player.grabbedBy); }
    // player commands, aimed at the focus villain (locked on: always aim at / track it)
    const enemy = this.focus(player, camFwd);
    if (inp && !player.ko && enemy) {
      const fwd = camFwd.clone(), lock = this.lockTarget();
      const toE = () => this.chest(enemy, V()).sub(this.chest(player, V())).normalize();
      if (inp.blastPressed && player.def.noSpecial) { /* Nolan: RT does nothing (no special move) */ }
      else if (inp.blastPressed) {
        if (player.def.tornado) this.startTornado(player, lock || enemy);
        else this.start(player, 'blast', lock ? toE() : this.aimAt(player, enemy, fwd, 0.8), enemy);
      }
      else if (inp.punchPressed) {
        if (lock) this.start(player, 'punch', toE(), enemy);
        else { // aim assist: lunge at the villain if roughly in front and in range, with softer steering than lock-on
          const a = this.aimAt(player, enemy, fwd, DASH.cone, DASH.assist); const assist = !enemy.ko && (a.dot(fwd) < 0.9999 || this.chest(enemy, V()).distanceTo(this.chest(player, V())) < 5);
          if (this.start(player, 'punch', a, assist ? enemy : null) && assist) player.action.soft = true; }
      }
      else if (inp.tacklePressed) {
        if (lock) this.start(player, 'tackle', toE(), enemy);
        else { // aim assist: if the villain is roughly in front, snap to them and keep (softer) homing on during the lunge
          const a = this.aimAt(player, enemy, fwd, TACKLE.assistCone, TACKLE.assistRange), assist = !enemy.ko && a.dot(fwd.clone().normalize()) < 0.9999;
          if (this.start(player, 'tackle', a, assist ? enemy : null) && assist) player.action.soft = true;
        }
      }
    }
    if (inp && !player.ko && !enemy && inp.blastPressed && player.def.tornado) this.startTornado(player, this.ally && this.ally !== player ? null : null);
    // the player's move resolves against its target, or (untargeted) the nearest villain; each villain only fights the player
    if (!player.tossLock) this.ramCheck(dt, player, enemies);
    setWorldSfx(false); if (player.action) this.actionStep(dt, player, this.foeFor(player) || this.ally);
    setWorldSfx(true); for (const e of enemies) this.actionStep(wdt, e, this.prey(e, wdt) || player);
    if (this.ally && this.ally !== player && !this.ally.disposed && !this.ally.parked && !this.ally.ko) {
      setWorldSfx(true); if (this.ally.action) this.actionStep(wdt, this.ally, this.foeFor(this.ally) || this.alive()[0]);
    }
    this.updateProjectiles(wdt, all);
    setWorldSfx(false);
    const odt = o => o && o !== player ? wdt : dt; // beams run on their owner's clock
    this.updateBeam(odt(this.beam?.owner)); this.updateEyeBeam(odt(this.eyeBeam?.owner));
    this.syncBeamSfx();
    for (const h of all) { const hdt = h === player ? dt : wdt; setWorldSfx(h !== player);
      if (h.ragdoll && !h.tossHeld) this.ragdollStep(hdt, h); // (held by the player for the ally toss: pinned by allytoss.js)
      if (h.grabbedBy) this.carryStep(h.grabbedBy, h);
      if (h.legGrabbedBy) this.legSwingStep(wdt, h.legGrabbedBy, h); // the villain's swing (world time)
      if (h.slammedBy) this.slamCarry(h.slammedBy, h);
    }
    setWorldSfx(false);
    for (const h of all) if (h !== player) this.aiKeepHeight(h, h === this.ally ? dt : wdt);
    // Also clear interrupted stomps whose characters are no longer in the active list.
    if (this.fx.reentryPool) for (let i = 0; i < this.fx.reentryPool.length; i++) {
      const r = this.fx.reentryPool[i], h = r.owner;
      if (!r.active || !h) continue;
      if (h.disposed || h.parked || !all.includes(h)) {
        if (h.stompFX) this.clearStompReentry(h);
        h.reentry = 0; r.group.visible = false; r.owner = null; r.active = false;
      } else if (h.stompFX && !this.stompReentryActive(h.stompFX)) this.clearStompReentry(h);
    }
    for (const h of all) this.updateMomentumFX(h === player ? dt : wdt, h);
    this.warningState(this.cam?.cam);
  }
  reentryCenter(h, out) {
    const body = h.rig?.body;
    if (!body) return this.chest(h, out);
    // The rig pivots at the hips; follow the actual tumbling or horizontal body.
    h.rig.root.position.copy(h.pos);
    h.rig.root.rotation.y = h.yaw;
    h.rig.root.updateMatrixWorld(true);
    return body.getWorldPosition(out);
  }
  momentumFireActive(h) {
    if (!h || h.disposed || h.parked) return false;
    if (h.stompFX) {
      const S = h.stompFX;
      return this.stompReentryActive(S) && S.t >= SLAM.windup
        && (!!S.fireX3 || (h.freeFallT || 0) >= MOMENTUM.freeFallTime - 1e-6);
    }
    return !!h.momentumFireX3 || (h.freeFallT || 0) >= MOMENTUM.freeFallTime - 1e-6;
  }
  momentumImpact(pos, normal, re, threshold, fire) {
    if (re > threshold) this.fx.reentryImpact?.(pos, normal, re, !!fire);
    else if (fire) this.fx.reentryImpact?.(pos, normal, 1, true, false); // fire only; preserve the original shockwave thresholds
  }
  updateMomentumFX(dt, h) {
    if (!h) return;
    const step = Math.max(0, dt || 0);
    if (h.stompFX) {
      const S = h.stompFX;
      if (!this.stompReentryActive(S)) { this.clearStompReentry(h); return; }
      const heat = S.heat || 0;
      h.reentry = heat;
      // The stomp is kinematic (both velocities are zero), so use its dive phase.
      if (S.t >= SLAM.windup) h.freeFallT = (h.freeFallT || 0) + Math.min(step, Math.max(0, S.t - SLAM.windup));
      else h.freeFallT = 0;
      stompDir.set(S.F.x * SLAM.angle, -1, S.F.z * SLAM.angle).normalize().multiplyScalar(Math.max(1, S.v));
      this.fx.setReentry?.(h, this.reentryCenter(h, t5), stompDir, this.momentumFireActive(h) ? 1 : 0, dt);
      return;
    }
    const eligible = !h.disposed && !h.parked && !h.grabbedBy && !h.legGrabbedBy && !h.slammedBy && !h.tossHeld
      && ((!!h.ragdoll && !(h.ragdoll.getUp > 0)) || h.state === 'air');
    const airborne = h.ragdoll ? !(h.ragdoll.getUp > 0) && !(h.ragdoll.onGround) : h.state === 'air';
    const falling = eligible && airborne && Number.isFinite(h.vel.y) && h.vel.y < 0;
    if (falling) h.freeFallT = (h.freeFallT || 0) + step;
    else h.freeFallT = 0;
    if (!eligible) {
      h.momentumFireX3 = false;
      this.fx.clearReentry?.(h);
      if (h.reentry || (h.momentumMul && h.momentumMul !== 1) || h.momentumHits) {
        h.reentry = 0; h.momentumMul = 1; h.momentumHits = 0;
      }
      return;
    }
    const spd = h.vel.length();
    h.momentumMul = momentumMulForSpeed(spd);
    const tgt = reentryForSpeed(spd);
    const cur = h.reentry || 0;
    const rate = tgt > cur ? 16 : 10;
    let next = cur + (tgt - cur) * Math.min(1, dt * rate);
    if (next < 0.01 && tgt === 0) next = 0;
    h.reentry = next;
    this.fx.setReentry?.(h, this.reentryCenter(h, t5), h.vel, this.momentumFireActive(h) ? 1 : 0, dt);
  }
  handleHardFall(h, impact, preMul = 1, preReentry = 0, fire = false) {
    if (!h || h.ko || h.disposed) return;
    const mm = Math.max(preMul || 1, momentumMulForSpeed(impact));
    const re = Math.max(preReentry || 0, reentryForSpeed(impact));
    this.damage(h, 0.15 * impact * mm, null, 'ground', { speed: impact, momentumMul: mm, reentry: re });
    if (re <= 0.05 && fire) this.momentumImpact(h.pos.clone(), surfaceNormalAt(this.city, h.pos), re, 0.05, true);
    if (re > 0.05) {
      this.momentumImpact(h.pos.clone(), surfaceNormalAt(this.city, h.pos), re, 0.05, fire);
      this.shakeNear(h.pos, 0.75 + 0.65 * re);
    }
  }
  // ---------- AI minimum combat height / Black Feud chase (Ben t299u) ----------
  // a computer-controlled ally or enemy that flies (not the player, not Black Feud / SWAT / ground-only fighters)
  isAiFlyer(h) {
    if (!h || h === this.player || h.disposed || h.parked || h.def.noFly || h.def.swat || h.groundOnly) return false;
    return h === this.ally || (this.enemies || []).includes(h);
  }
  // the surface under h: the roof if it is over one (at / above its top), else the street
  aiSurface(h) {
    const g = this.city.groundAt(h.pos.x, h.pos.z), top = this.city.heightAt(h.pos.x, h.pos.z, 0);
    return top > g + 1.5 && h.pos.y >= top - 1.2 ? top : g;
  }
  // actively fighting in the air under its own control (not knocked back / ragdolled / held / slamming / landing on purpose)
  aiCombatAir(h) {
    if (!this.isAiFlyer(h) || h.state !== 'fly' || h.ko || h.ragdoll || h.knockT > 0) return false;
    if (h.grabbedBy || h.legGrabbedBy || h.slammedBy || h.grabbing || h.legGrabbing) return false;
    const act = h.action; if (act && (act.mode === 'slam' || act.slam || act.toss)) return false;
    const B = this.brainOf(h);
    if (B.bfChase) return false; // dropping to the street to chase Black Feud on foot
    if ((B.flyHold ?? 0) <= 0 && !B.rescue) return false; // intentional landing (target down / grounded and close)
    return true;
  }
  aiLevelDive(h) { // flatten a steep downward punch / tackle aim when the AI flyer is close to the ground
    if (!h || h.aim.y >= -0.1 || !this.aiCombatAir(h)) return;
    const agl = h.pos.y - this.aiSurface(h);
    if (agl > AI_MIN_H.h + AI_MIN_H.near) return;
    h.aim.y = Math.max(h.aim.y, -0.1); if (h.aim.lengthSq() < 1e-6) h.aim.set(Math.sin(h.yaw), 0, Math.cos(h.yaw)); h.aim.normalize();
  }
  // reach from the combat-height floor: an AI flyer held ~5 m up can still punch / grab / tackle / leg-grab a target on
  // the street below it. Only the vertical gap to a LOWER target is discounted (by up to the floor height); horizontal reach is unchanged.
  aiReachDist(a, b, d) {
    if (!b || !this.isAiFlyer(a) || a.state !== 'fly' || a.ragdoll) return d;
    const ca = this.chest(a, t6), cb = this.chest(b, t7);
    const dy = ca.y - cb.y; if (dy <= 1.0) return d;
    const surf = this.aiSurface(a); if (a.pos.y - surf > AI_MIN_H.h + 1.5) return d; // only while held near the floor
    const horiz = Math.hypot(ca.x - cb.x, ca.z - cb.z);
    return Math.min(d, Math.hypot(horiz, Math.max(0, dy - AI_MIN_H.h)));
  }
  aiKeepHeight(h, dt) { // hold the minimum combat height: lift back up smoothly, never sink below it
    if (this.isAiFlyer(h) && this.brainOf(h).bfChase && h.state === 'fly' && !h.ragdoll && !h.ko && !h.grabbedBy && !h.legGrabbedBy
      && h.pos.y - this.city.groundAt(h.pos.x, h.pos.z) < 1.0) { h.state = 'ground'; h.pos.y = this.city.groundAt(h.pos.x, h.pos.z); if (h.vel.y < 0) h.vel.y = 0; } // chasing Black Feud: down on the street -> on foot (so super sprint can start)
    if (!this.aiCombatAir(h)) return;
    const minY = this.aiSurface(h) + AI_MIN_H.h;
    if (h.pos.y >= minY) return;
    h.pos.y = minY; // a dive (punch lunge / tackle) that would sink below the floor is caught here
    if (h.vel.y < 0) h.vel.y = 0; // stop the dive at the floor (still free to fly up / level)
    h.rig?.root?.position?.copy(h.pos);
  }
  foeFor(P) {
    const act = P.action;
    if (act?.type === 'counter' && act.target) return act.target;
    if (P.grabbing) return P.grabbing;
    if (act?.target && !act.target.ko) return act.target;
    let best = null, bd = 1e9; const c = this.chest(P, t1);
    for (const e of this.enemies) { if (e.ko) continue; const d = this.chest(e, t2).distanceTo(c); if (d < bd) { bd = d; best = e; } }
    return best || this.enemies[0];
  }
  actionStep(dt, a, b) {
    const act = a.action; if (!act) return;
    if (act.toss) return; // ally toss (allytoss.js) drives these poses itself
    if (act.type === 'finisher') { this.finisherStep(dt, a); return; }
    if (act.type === 'tornado') { this.tornadoStep(dt, a, b); return; }
    if (act.type === 'counter' && act.rate) act.t += dt * (act.rate - 1); // (sped-up counter: combat.update already added dt)
    if (act.type === 'counter') { if (act.style === 'curl') this.legCounterStep(dt, a, act); else if (act.style === 'spinout') this.spinoutStep(dt, a, act); else this.counterStep(dt, a, b, act); return; }
    if (act.type === 'leggrab') { if (act.t >= act.dur && !(this.isEnemyThrug(a) && !act.thrown && a.legGrabbing && a.legGrabbing.action?.type !== 'counter')) { a.action = null; a.legGrabbing = null; } return; } // enemy Thrug (2x swing clock): a long frame must not end the grab before the pending fling
    const m = MOVES[act.type] || MOVES.punch;
    if (act.pending || act.telegraph > 0) { this.telegraphStep(dt, a, act); if (act.pending || act.telegraph > 0) return; }
    if (act.swingT !== undefined && !act.pending) act.swingT += dt * (this.isEnemyThrug(a) ? C_ENEMY_SPD.mul : 1); // enemy Thrug: 2x
    if (act.type === 'blast' && act.beam) { this.eyeBeamStep(dt, a, b, act); return; }
    if (act.type === 'blast' && !act.done && act.t >= m.fireAt) { act.done = true; this.fireBlast(a, b); }
    if (act.dash) this.dashStep(dt, a, act);
    if (act.type === 'punch' && !act.pending && !act.done) { // active strike window: a fast flyer can't pass through the target
      const pt = act.swingT !== undefined && a !== this.player ? act.swingT : act.t;
      if (pt >= (a.vel.length() > 20 || act.dashed ? 0.05 : m.hitAt)) {
        if (!act.swung) { act.swung = true; this.burst(a.punchingLeft?.() ? this.fistL(a, V()) : this.handPos(a, V()), a, 14, 6); }
        if (this.tryPunch(a, b)) { act.done = true; act.warn = false; this.endDash(a, act); if (act.dash === null) a.vel.multiplyScalar(0.3); }
        else if (pt > 0.34) { act.done = true; act.warn = false; }
      }
    }
    if (act.type === 'tackle' && act.mode && act.mode !== 'drive') {
      if (a.grabbing) this.chokeStep(dt, a, a.grabbing); else if (act.mode === 'punch' && act.strikeT !== undefined) act.strikeT += dt;
      if (act.t >= act.dur && !a.grabbing) a.action = null;
      return;
    }
    if (act.type === 'tackle' && act.ram) { // flying ram carry (see RAM): steer it yourself; ends on a stop / sharp turn / timeout
      if (!a.grabbing) { a.action = null; return; }
      act.grabT += dt; const sp = a.vel.length(); if (sp > 1) act.carryDir.copy(a.vel).divideScalar(sp);
      const cd = act.carryDir; // Ben t278u: wall checks along the current carry direction (you can steer now)
      const wall = sp < act.ramSpeed * RAM.stopK && (this.wallHit(a.pos.clone().addScaledVector(cd, 1.4).setY(a.pos.y + 0.9), 0.9) || this.wallHit(a.grabbing.pos.clone().addScaledVector(cd, 1.2).setY(a.grabbing.pos.y + 0.9), 0.9));
      if (wall) { this.smash(a, a.grabbing, wall.normal, wall.point.setY(a.grabbing.pos.y + 1), act.ramSpeed); return; } // carried into a building: wall smash
      if (act.grabT > RAM.minT && a.state !== 'fly') this.ramRelease(a, 'stop'); // (leaving flight, e.g. B, still lets go; a turn or a stop no longer does)
      else if (act.grabT > RAM.maxT) this.ramRelease(a, 'time');
      return;
    }
    if (act.type === 'tackle') {
      // homing: steer the drive toward a locked target in 3D
      if (!a.grabbing && act.target && !act.target.ko && !act.target.grabbedBy && !act.dodged) {
        // lead the target: aim where it will be when we arrive (capped), so a moving / strafing rival can still be caught
        const tc = this.chest(act.target, t1), ac = this.chest(a, t2), dist = tc.distanceTo(ac);
        const away = a !== this.player && this.fleeing(a, act.target);
        const tti = Math.min(away ? PURSUIT.tackleLead : TACKLE.lead, dist / Math.max(a.mv.tackleSpeed, a.vel.length(), 1));
        const to = tc.addScaledVector(act.target.vel, tti).sub(ac).normalize();
        if (!act.soft || to.dot(a.aim) > TACKLE.assistMinDot) { a.aim.lerp(to, 1 - Math.exp(-dt * (act.soft ? TACKLE.assistTurn : TACKLE.lockTurn))).normalize(); act.homing = true; }
        this.aiLevelDive(a); // AI minimum combat height: no dive into the street at a low target
      }
      for (const v of (a === this.player ? [b, ...this.enemies.filter(e => e !== b)] : [b])) {
        if (a.grabbing || v.ko || v.grabbedBy || (v.ragdoll && a !== this.player)) continue; // the player can snatch a villain out of a ragdoll tumble
        // swept test (at 250+ m/s the attacker moves several metres per frame)
        const cb = this.chest(v, t2), c1 = this.chest(a, t1), rel = t3.copy(a.vel).sub(v.vel).multiplyScalar(dt), L = rel.length();
        const c0 = t4.copy(c1).sub(rel); let d;
        if (L > 1e-4) { const s = clamp(t1.copy(cb).sub(c0).dot(rel) / (L * L), 0, 1); d = c0.addScaledVector(rel, s).distanceTo(cb); } else d = c1.distanceTo(cb);
        if (a !== this.player) d = this.aiReachDist(a, v, d);
        if (d < (a === this.player ? TACKLE.playerCatchR : this.fleeing(a, v) ? PURSUIT.behindCatchR : TACKLE.catchR)) {
          if (a !== this.player && act.kind === 'tackle') this.bodyTackle(a, v);
          else this.grab(a, v);
        }
      }
      if (a.grabbing) {
        act.grabT = (act.grabT || 0) + dt;
        const pDrive = a === this.player && act.mode === 'drive'; // player drive out of the hold: up to 5 s (Ben t278u duration kept); steering reverted (Ben 28 Dec), it runs straight
        // attacker hit a wall first (lost most of its speed)
        if (act.grabT > 0.12 && a.vel.length() < act.carrySpeed * 0.35) {
          const victim = a.grabbing; const w = this.wallHit(victim.pos.clone().addScaledVector(act.carryDir, 1.2), 0.6);
          const n = w ? w.normal : act.carryDir.clone().negate().setY(0).normalize();
          this.smash(a, victim, n, w ? w.point.setY(victim.pos.y + 1) : this.chest(victim, V()), act.carrySpeed);
          return;
        }
        if (act.grabT > (pDrive ? 5 : (a.def.carryT || 1.2))) { // no building in the way: hurl them forward (player drive: 5 s, Ben t278u)
          const v = a.grabbing; this.releaseGrab(a);
          this.damage(v, 3 + 0.06 * act.carrySpeed, a, 'throw', { speed: act.carrySpeed });
          v.vel.copy(act.carryDir).multiplyScalar(act.carrySpeed * 0.9); v.vel.y += 6; this.startRagdoll(v, 10);
          this.fx.shockwaveOriented?.(this.chest(v, V()), act.carryDir, a.def.style === 'fire' ? 0xff8a30 : 0xe8e2d0, 14, 0.5, 0.6);
          a.action = null; return;
        }
      }
    }
    if (act.t >= act.dur && !a.grabbing) a.action = null;
  }
  // ---------- flying ram ----------
  // Locked-on high-speed flight: steer the player's velocity toward the locked target (with a short lead)
  // only while they are flying at it, not away or sideways. Applied in Hero.flyUpdate via ramHome / ramHomeTurn.
  planRamHome(P) {
    if (P) { P.ramHome = null; }
    if (!P || P.state !== 'fly' || P.ko || P.grabbing || P.legGrabbedBy || P.dodge) return;
    if (P.action && !P.action.ram) return;
    const tgt = this.lockTarget(); if (!tgt || tgt.ko) return;
    const sp = P.vel.length(); if (sp < RAM.minSpeed * 0.7) return;
    const to = this.chest(tgt, t1).sub(this.chest(P, t2)); const dist = to.length();
    if (dist < 0.4 || dist > LOCK.range) return;
    to.divideScalar(dist);
    const closing = P.vel.dot(to) / sp;
    const miss = dist * Math.sqrt(Math.max(0, 1 - closing * closing));
    // in the approach cone, or still closing on a near pass (keeps the steer through the last metres)
    if (!(closing >= RAM.aheadDot || (closing > 0.15 && miss < 16))) return;
    const tti = Math.min(RAM.lockLead, dist / Math.max(sp, 1));
    const aim = t3.copy(tgt.pos).setY(tgt.pos.y + CHEST * tgt.def.height / 1.83).addScaledVector(tgt.vel, tti);
    aim.sub(t4.copy(P.pos).setY(P.pos.y + CHEST * P.def.height / 1.83));
    const al = aim.length(); if (al < 1e-4) return;
    aim.divideScalar(al);
    if (aim.dot(P.vel) / sp < (closing > 0.15 ? 0.15 : RAM.aheadDot)) return;
    P.ramHome = aim.clone();
    const eta = dist / Math.max(sp, 1);
    // at 400–700 m/s there are only a few frames left in the last 40 m: snap harder the closer we are
    P.ramHomeTurn = eta < 0.18 ? 220 : eta < 0.45 ? RAM.lockCloseTurn : RAM.lockTurn;
  }
  ramCheck(dt, P, enemies) {
    this.ramCd = Math.max(0, (this.ramCd || 0) - dt);
    if (this.ramCd > 0 || P.state !== 'fly' || !this.canAct(P) || P.grabbing || P.legGrabbedBy || P.dodge) return;
    const sp = P.vel.length(); if (sp < RAM.minSpeed) return;
    const lock = this.lockTarget();
    const hy = CHEST * P.def.height / 1.83;
    const c1 = this.chest(P, t1);
    // use the real start-of-frame chest, not vel*dt, so a mid-frame accel / collision cannot skip the target
    const c0 = P._prevPos ? t5.set(P._prevPos.x, P._prevPos.y + hy, P._prevPos.z) : t5.copy(c1).addScaledVector(P.vel, -dt);
    for (const v of enemies) {
      if (v.ko || v.grabbedBy || v.slammedBy || v.invulnT > 0 || v.legGrabbing) continue;
      const vy = CHEST * v.def.height / 1.83;
      const cb1 = this.chest(v, t2);
      const cb0 = v._prevPos ? t6.set(v._prevPos.x, v._prevPos.y + vy, v._prevPos.z) : t6.copy(cb1).addScaledVector(v.vel, -dt);
      // relative swept segment of the two chests this frame
      const rel = t3.copy(c1).sub(c0).sub(t7.copy(cb1).sub(cb0)); const L = rel.length();
      let d;
      if (L > 1e-4) { const w0 = t4.copy(c0).sub(cb0); const s = clamp(-w0.dot(rel) / (L * L), 0, 1); d = w0.addScaledVector(rel, s).length(); }
      else d = c1.distanceTo(cb1);
      const r = lock === v ? RAM.lockR : RAM.r;
      if (d >= r) continue;
      // only a ram when YOU fly into them: they're ahead along your flight at the start of the sweep and you're closing fast
      // (not flying away / sideways, and not a villain catching you from behind)
      const to = t4.copy(cb0).sub(c0); const tl = to.length(); if (tl > 1e-3) { to.divideScalar(tl);
        if (to.dot(P.vel) / sp < RAM.aheadDot || t7.copy(P.vel).sub(v.vel).dot(to) < RAM.closeSpeed) continue; }
      this.startRam(P, v, sp); return;
    }
  }
  startRam(P, v, sp) {
    const dir = P.vel.clone().normalize();
    P.action = { type: 'tackle', t: 0, dur: MOVES.tackle.dur, done: false, target: v, ram: true, mode: 'drive', grabT: 0, carryDir: dir.clone(), ramDir0: dir.clone(), carrySpeed: sp, ramSpeed: sp };
    if (P === this.player || P.isPlayer) {
      this.dropTackleLock();
      if (!P.def.noFly && !P.groundOnly) this.initTackleSteering(P, P.action);
    }
    if (v.ragdoll) { v.ragBlend = { q: v.rig.body.quaternion.clone(), y: v.rig.body.position.y, t: 0, dur: 0.25 }; v.ragdoll = null; }
    P.grabbing = v; v.grabbedBy = P; v.heldFireX3 = !!v.momentumFireX3; v.freeFallT = 0; v.action = null; v.knockT = 0; v.state = 'air'; v.endSuper?.();
    P.impactBoom?.(dir); this.shakeNear(P.pos, 0.6);
    this.stats.hits.push({ t: this.t, kind: 'ram', amount: 0, speed: sp, target: v.key, attacker: P.key });
    this.damage(v, 6 + 0.08 * sp, P, 'ram', { speed: sp });
    if (v.ko) { this.releaseGrab(P); P.action = null; v.vel.copy(dir).multiplyScalar(sp * 0.9); this.startRagdoll(v, 12); return; }
    if ((this.isEnemyThrug(v) || this.isTigerFoe(v)) && Math.random() < C_GRAB_COUNTER.chance) this.counter(v, P);
  }
  ramRelease(a, why) {
    const act = a.action, v = a.grabbing; if (!v) { a.action = null; return; }
    const dir = (why === 'turn' ? act.ramDir0 : act.carryDir).clone(), speed = Math.max(act.ramSpeed * 0.8, a.vel.length());
    this.releaseGrab(a); a.action = null; if (a === this.player) this.ramCd = 0.8; // (no instant re-ram of the same body)
    this.damage(v, 3 + 0.04 * speed, a, 'throw', { speed });
    v.vel.copy(dir).multiplyScalar(speed * 0.85); this.startRagdoll(v, 10);
    this.fx.shockwaveOriented?.(this.chest(v, V()), dir, a.def.style === 'fire' ? 0xff8a30 : 0xe8e2d0, 12, 0.5, 0.6);
    this.stats.hits.push({ t: this.t, kind: 'ramRelease', amount: 0, why, target: v.key, attacker: a.key });
  }
  // body tackle (villain 'tackle' pick): a charge that knocks them along the flight, no choke hold (that's 'grab')
  bodyTackle(a, b) {
    const act = a.action; if (!act || b.slammedBy) return;
    if (b.invulnT > 0 || (b.dodgeUntil > this.t && b.invulnT > 0)) {
      if (!act.dodgeLogged) { act.dodgeLogged = true; this.stats.hits.push({ t: this.t, kind: 'dodged', amount: 0, target: b.key, attacker: a.key }); }
      act.dodged = true; act.target = null; act.warn = false; return;
    }
    const rel = t1.copy(a.vel).sub(b.vel).length();
    act.warn = false; act.done = true;
    const dir = a.aim.clone(); if (Math.abs(dir.y) < 0.12) { dir.y = 0; dir.normalize(); }
    const kbSpd = 90 + 0.45 * rel;
    const mm = this.hitMomentumMul(b, dir, kbSpd, 0.08);
    this.damage(b, (8 + 0.1 * rel) * mm, a, 'tackle', { speed: rel, body: true, rescue: !!act.rescue, momentumMul: mm });
    this.knockback(b, dir, kbSpd, 0.08, true, 11, a);
    const hp = this.chest(b, V());
    this.fx.shockwaveOriented?.(hp, dir, a.def.style === 'fire' ? 0xff8a30 : 0xe8e2d0, 16, 0.5, 0.7);
    this.burst(hp, a, 40, 12); this.shakeNear(hp, 0.4 + rel / 400);
    this.clearWarn(a); a.vel.multiplyScalar(0.45); a.action = null;
  }
  grab(a, b) {
    if (!a || !b || a === b) return; // never grab yourself (prey() can hand the ally itself as a target)
    if (b.invulnT > 0 || b.slammedBy) return;
    const thrugCounter = (this.isEnemyThrug(b) || this.isTigerFoe(b)) && Math.random() < C_GRAB_COUNTER.chance;
    const rel = t1.copy(a.vel).sub(b.vel).length();
    a.grabbing = b; b.grabbedBy = a; b.heldFireX3 = !!b.momentumFireX3; b.freeFallT = 0; this.clearWarn(b); b.action = null; b.knockT = 0; b.state = 'air';
    const act = a.action; act.warn = false; act.grabT = 0; act.carryDir = a.aim.clone(); if (act.carryDir.y < -0.3) act.carryDir.y = -0.3; act.carryDir.normalize();
    act.carrySpeed = Math.max(a.mv.tackleSpeed * 1.25, a.vel.length() * 1.15);
    // Ben t200u: the grab itself does no damage when the player or the ally grabs, so SWAT (1 HP) and low-HP enemies can be grabbed;
    // the grabbed attacks (choke punch, spin throw, drive / wall smash, face slam, throws) still deal their normal damage.
    // Enemy grabs on the player / ally keep their catch damage.
    if (a === this.player || (this.ally && a === this.ally)) this.stats.hits.push({ t: this.t, kind: 'grab', amount: 0, speed: rel, target: b.key, attacker: a.key });
    else this.damage(b, 4 + 0.1 * rel, a, 'tackle', { speed: rel });
    // the tackle ends in a one-handed choke hold: the attacker brakes hard and hangs the victim at arm's length
    if (b.ko) { this.releaseGrab(a); return; }
    // caught mid-tumble (ragdolling from a hit): blend the body out of its tumble into the held pose instead of snapping
    // (hero.animate eases rig.body from this pose; the joint layer fades out on its own); the grip lands on the neck as usual
    if (b.ragdoll) { b.ragBlend = { q: b.rig.body.quaternion.clone(), y: b.rig.body.position.y, t: 0, dur: 0.25 }; b.flip = null; b.landT = 0;
      this.stats.hits.push({ t: this.t, kind: 'ragdollGrab', amount: 0, target: b.key, attacker: a.key }); }
    act.mode = 'hold'; act.holdT = 0; b.endSuper?.(); a.endSuper?.(); b.ragdoll = null;
    if (a.key === 'villainC' || a.def.neckToss) { act.oneHand = true; act.throat = true; } // Thrug: one-handed throat grab (enemy and playable); Nolan too
    a.vel.multiplyScalar(0.25);
    if (a.key === 'tiger' && (a === this.player || a === this.ally) && b !== this.ally && b !== this.player) tigerTackleRoar(); // Ben t245u: Tiger roars when flying into an enemy (tackle grab)
    if (thrugCounter) { this.counter(b, a); return; }
    if (a !== this.player) { const B = this.brainOf(a); B.chokeT = 1 + Math.random() * 2; B.chokeOpt = ['punch', 'spin', 'drive'][Math.floor(Math.random() * 3)]; B.chokeCharge = 0.45 + Math.random() * 0.55; }
    this.shakeNear(a.pos, 0.3 + rel / 400); this.fx.flash(this.chest(b, t2), a.def.style === 'fire' ? 0xff7020 : 0xfff0c0, 30, 0.2);
    this.burst(this.chest(b, V()), a, 30, 10);
  }
  // victim height above the attacker's root in the flying drive / ram carry (Tiger keeps the original +0.1)
  carryLift(att, act) {
    const t = CARRY_DY[att.key]; if (!t) return 0.1;
    return act.ram ? t.ram : t.drive;
  }
  carryStep(att, victim) {
    const act = att.action; if (!act) { this.releaseGrab(att); return; }
    if (act.mode === 'slam') return; // placed by faceSlamStep
    if (act.mode && act.mode !== 'drive') { this.holdStep(att, victim); return; }
    const dir = act.carryDir;
    if (att.def.noFly && act.mode === 'drive') { this.neckCarryStep(att, victim, act); return; }
    // Flying carry spacing (Ben 28 Dec): 0.95 m closes the old 1.7 m air gap. Tiger, Villain A and Villain B drive
    // with the arms tucked, so their drive (not the ram) sits 0.20 m closer; the others already touch at 0.95.
    let carryOff = 0.95;
    if (!act.ram && (att.key === 'tiger' || att.key === 'villainA' || att.key === 'villainB')) carryOff = 0.75;
    // Tackle height (Ben t345u): every flyer hits high at the victim's chest / shoulders like Temper Tiger. Tiger flies near
    // upright, so his head already meets their shoulders; the others fly flatter (head lower), so the victim is carried lower.
    const vy = att.pos.y + this.carryLift(att, act);
    const target = this.chest(att, t1).addScaledVector(dir, carryOff).setY(vy);
    for (let s = 0.4; s <= 1.7; s += 0.3) { // march from the attacker: stop the victim at the first building face
      const q = t3.copy(att.pos).addScaledVector(dir, s); q.y = att.pos.y + 0.9;
      if (this.city.heightAt(q.x, q.z) > q.y) { target.copy(att.pos).addScaledVector(dir, Math.max(0.3, s - 0.4)).setY(vy); break; }
    }
    victim.pos.copy(target); victim.vel.copy(att.vel); victim.yaw = att.yaw + Math.PI; victim.state = 'air';
    // victim's front edge meets a building -> smash
    const w = this.wallHit(victim.pos.clone().setY(victim.pos.y + 0.8), 0.7);
    if (w && w.normal.dot(dir) < -0.2) {
      const into = -att.vel.dot(w.normal);
      victim.pos.addScaledVector(w.normal, 0.05);
      this.smash(att, victim, w.normal, w.point.setY(victim.pos.y + 1.2), Math.max(into, act.carrySpeed * 0.75));
    }
  }
  // Black Feud's neck carry: the victim is held out in front by both hands round the neck while he runs; a building face in
  // the way is the usual wall smash.
  neckCarryStep(att, victim, act) {
    const dir = act.carryDir, a = this.handPos(att, t1), b = this.fistL(att, t2), mid = a.add(b).multiplyScalar(0.5);
    let neck = null; const nb = victim.anim?.B?.('neck');
    if (nb) { victim.rig.root.updateMatrixWorld(true); neck = nb.getWorldPosition(t3).sub(victim.pos); if (neck.y < 0.5 || neck.length() > 3) neck = null; }
    if (!neck) neck = t3.set(0, 1.5 * victim.def.height / 1.83, 0);
    const target = t4.copy(mid).sub(neck).addScaledVector(dir, 0.1);
    const fl = this.city.heightAt(target.x, target.z, 0.3); if (target.y < fl) target.y = fl;
    victim.pos.copy(target); victim.vel.copy(att.vel); victim.yaw = att.yaw + Math.PI; victim.state = 'air'; victim.knockT = 0;
    const w = this.wallHit(victim.pos.clone().setY(victim.pos.y + 0.8), 0.7);
    if (w && w.normal.dot(dir) < -0.2) {
      const into = -att.vel.dot(w.normal);
      victim.pos.addScaledVector(w.normal, 0.05);
      this.smash(att, victim, w.normal, w.point.setY(victim.pos.y + 1.2), Math.max(into, act.carrySpeed * 0.75));
    }
  }
  // victim hangs from the attacker's gripping fist by the neck
  holdStep(att, victim) {
    const fist = this.handPos(att, t1);
    const F = t2.set(Math.sin(att.yaw), 0, Math.cos(att.yaw));
    let neck = null;
    const nb = victim.anim?.B?.('neck');
    if (nb && victim.rig.root.visible !== undefined) { victim.rig.root.updateMatrixWorld(true); neck = nb.getWorldPosition(t3).sub(victim.pos); if (neck.y < 0.5 || neck.length() > 3) neck = null; }
    if (!neck) neck = t3.set(0, 1.5 * victim.def.height / 1.83, 0);
    victim.pos.copy(fist).sub(neck).addScaledVector(F, victim.def.holdGap ?? 0.16); // bigger Tiger: 0.21 so his neck/traps clear the grabber's fist
    victim.vel.copy(att.vel); victim.yaw = att.yaw + Math.PI; victim.state = 'air'; victim.knockT = 0;
  }
  // ---- choke hold options (player: X charged punch / B spin throw / LS forward drive; AI picks after 1-3 s) ----
  chokeStep(dt, a, b) {
    const act = a.action, isP = a === this.player, inp = isP ? this.pInp : null, B = isP ? null : this.brainOf(a);
    // Enemy Villain C's grab (choke holds, charged punches, spins, face slams) runs 3x faster than A/B.
    const grabMul = ((a.def.tornado || a._tigerFoe) && !a.playable && !isP) ? (a.def.grabSpeed || 3) : 1;
    const gdt = dt * grabMul; act.grabMul = grabMul;
    act.holdT += gdt;
    const F = V(Math.sin(a.yaw), 0, Math.cos(a.yaw));
    if (act.mode === 'hold') {
      let pick = null;
      if (isP && inp) { if (inp.jumpPressed) pick = 'slam'; else if (inp.punchPressed) pick = 'punch'; else if (inp.cancelPressed) pick = 'spin'; else if (inp.moveY > CHOKE.driveStick) pick = 'drive'; }
      else if (!isP && act.holdT > B.chokeT) pick = B.chokeOpt;
      if (pick === 'slam') { this.startFaceSlam(a, b, act); return; }
      if (pick === 'punch') {
        if (a.key === 'villainC') { act.mode = 'backhand'; act.bhT = 0; act.charge = 0; act.hitAt = BACKHAND.hitAt; act.struck = false; act.strikeT = undefined; return; }
        act.mode = 'punch'; act.charge = 0;
      }
      else if (pick === 'spin' && (a.key === 'villainC' || a.def.neckToss)) { act.mode = 'toss'; act.tossT = 0; act.spinRate = 0; } // Thrug: no spin, an effortless neck-hold flick
      else if (pick === 'spin') { act.mode = 'spin'; act.spinT = 0; act.spinRate = 0; }
      else if (pick === 'drive') {
        // rocket forward carrying the victim: the existing carry / building-smash system takes over
        const dir = isP ? this.camFwd.clone() : this.aiDriveDir(a);
        if (dir.y < -0.3) dir.y = -0.3;
        if (a.def.noFly || a.groundOnly) { dir.y = 0; if (dir.lengthSq() < 1e-6) dir.copy(F); } // Black Feud: run them along the ground by the neck
        dir.normalize();
        act.mode = 'drive'; act.carryDir = dir; a.aim.copy(dir); act.carrySpeed = a.mv.tackleSpeed * 1.25; act.grabT = 0;
        if (a.isPlayer) { a.impactBoom?.(dir); this.stats.hits.push({ t: this.t, kind: 'driveBoom', amount: 0, attacker: a.key }); } // your tackle out of the grab: sonic / flame boom (Ben t100u; villains' drives stay as they were)
        a.vel.copy(dir).multiplyScalar(act.carrySpeed * 0.6);
        if (isP) {
          this.dropTackleLock();
          if (!a.def.noFly && !a.groundOnly) this.initTackleSteering(a, act);
          else if (a.key === 'blackFeud') {
            const top = a.topGrabRunSpeed();
            act.carrySpeed = top; act.bfSpd = top;
            const fwd = this.cam?.forward || this.camFwd;
            if (fwd && Math.hypot(fwd.x, fwd.z) > 1e-8) act.steerStartYaw = Math.atan2(fwd.x, fwd.z);
            a.vel.copy(dir).multiplyScalar(top);
          }
        }
        this.fx.shockwaveOriented?.(this.chest(a, V()).addScaledVector(dir, -0.6), dir, a.def.style === 'fire' ? 0xff8a30 : 0xe8e2d0, 14, 0.45, 0.7);
        if (a.def.style === 'fire') a.fireBurst(a.pos, 60, 16); else this.burst(this.chest(a, V()), a, 30, 10);
        whooshSound(a.def.style === 'fire'); this.shakeNear(a.pos, 0.3);
        if (a.key === 'tiger' && (a === this.player || a === this.ally)) tigerTackleRoar(); // Ben t245u: Tiger roars on the tackle out of the grab
        return;
      }
      if (!pick && act.holdT >= CHOKE.hold) { this.breakFree(a, b); return; }
      return;
    }
    if (act.mode === 'backhand') { this.backhandStep(gdt, a, b, act); return; }
    if (act.mode === 'slam') { this.faceSlamStep(gdt, a, b, act, dt); return; }
    if (act.mode === 'punch') {
      const fire = a.def.style === 'fire';
      if (act.strikeT === undefined) {
        act.charge = Math.min(1, act.charge + gdt / CHOKE.chargeT);
        const hand = this.fistL(a, t1);
        for (let i = 0; i < 4 + act.charge * 14; i++) (fire ? this.fx.fire : this.fx.spark).emit(hand, t4.set((Math.random() - .5) * 3, (fire ? 2 : 0) + (Math.random() - .5) * 3, (Math.random() - .5) * 3).multiplyScalar(0.5 + act.charge), 0.15 + Math.random() * 0.2, fire ? this.cFire0 : this.cGold0, fire ? this.cFire1 : this.cGold1);
        if (this.fx.lightT <= 0.05) { this.fx.light.position.copy(hand); this.fx.light.color.setHex(fire ? 0xff6a20 : 0xfff0c0); this.fx.light.intensity = 80 + 500 * act.charge; this.fx.lightT = 0.06; this.fx.lightDur = 0.06; }
        const release = isP ? (!inp || !inp.punch || act.charge >= 1) : act.charge >= B.chokeCharge;
        if (release) act.strikeT = 0;
        return;
      }
      act.strikeT += gdt;
      if (!act.struck && act.strikeT >= 0.08) { // the fist lands: huge knockback into a ragdoll
        act.struck = true; const c = act.charge;
        const dir = (isP ? this.camFwd.clone() : F.clone()).normalize(); if (Math.abs(dir.y) < 0.12) { dir.y = 0; dir.normalize(); } // straight along the punch (no lift)
        const hp = this.chest(b, V());
        this.releaseGrab(a); act.t = act.dur - 0.3; // keep the follow-through pose briefly
        this.damage(b, 12 + 33 * c, a, 'chargedPunch', { charge: +c.toFixed(2) }); this.punchSfx(0.5 + 0.5 * c, a, b);
        b.vel.copy(dir).multiplyScalar(this.punchKb(a, 80 + 180 * c) / b.def.mass); this.startRagdoll(b, 14); // punchKb: per-hero punch knockback scale
        this.fx.shockwaveOriented?.(hp, dir, fire ? 0xff8a30 : 0xfff2c8, 18 + 45 * c, 0.6, 0.85);
        this.fx.shockwave(hp.clone().setY(Math.max(0, hp.y - 1)), fire ? 0xff7020 : 0xe8e2d0, 15 + 30 * c);
        this.fx.flash(hp, fire ? 0xff7020 : 0xfff0c0, 80 + 120 * c, 0.4);
        this.burst(hp, a, 80 + 120 * c, 20 + 20 * c); this.shakeNear(hp, 0.6 + 0.6 * c);
        if (fire) for (let i = 0; i < 80 * c; i++) this.fx.fire.emit(hp, t4.copy(dir).multiplyScalar(20 + Math.random() * 60).add(t1.set((Math.random() - .5) * 20, (Math.random() - .5) * 20, (Math.random() - .5) * 20)), 0.3 + Math.random() * 0.4, this.cFire0, this.cFire1);
        if (isP) a.fovKick = (a.fovKick || 0) + 6 + 10 * c;
      }
      return;
    }
    if (act.mode === 'toss') { // Thrug: still facing the victim, one-arm flick, let go near the end of the flick
      act.tossT += dt; const u = act.tossT / NECK_TOSS.dur; // real time: the lazy flick reads the same for enemy Thrug (his other grab actions run 3x)
      if (u >= 1) { // let go: to Thrug's right, where his straight right arm ends the swing (Ben); same speed, damage, ragdoll, effects as the spin throw
        const dir = V(-Math.cos(a.yaw), 0, Math.sin(a.yaw)); dir.y = NECK_TOSS.up; dir.normalize(); // his right + slight upward arc; body keeps facing forward
        this.releaseGrab(a); act.t = act.dur - 0.2;
        this.damage(b, 8, a, 'neckToss', { speed: CHOKE.throwSpeed });
        b.vel.copy(dir).multiplyScalar(CHOKE.throwSpeed / b.def.mass); this.startRagdoll(b, 12);
        const hp = this.chest(b, V());
        this.fx.shockwaveOriented?.(hp, dir, a.def.style === 'fire' ? 0xff8a30 : 0xe8e2d0, 22, 0.5, 0.75); this.burst(hp, a, 50, 14); this.shakeNear(hp, 0.45);
        whooshSound(a.def.style === 'fire');
      }
      return;
    }
    if (act.mode === 'spin') {
      act.spinT += gdt; const u = act.spinT / CHOKE.spinT;
      const total = Math.PI * 2 * CHOKE.spinTurns; // angular speed ramps up then holds (integrated in Hero.update)
      act.spinRate = total / CHOKE.spinT * 1.6 * Math.min(1, u * 2.2);
      if (Math.random() < 0.6) this.burst(this.chest(b, V()), a, 3, 4);
      if (u >= 1) { // let go: hurl them along the camera / aim direction
        const dir = (isP ? this.camFwd.clone() : this.aiDriveDir(a)); if (dir.y < -0.25) dir.y = -0.25; dir.y += 0.06; dir.normalize();
        if (isP) a.yaw = Math.atan2(dir.x, dir.z);
        this.releaseGrab(a); act.t = act.dur - 0.2; act.spinRate = 0;
        this.damage(b, 8, a, 'spinThrow', { speed: CHOKE.throwSpeed });
        b.vel.copy(dir).multiplyScalar(CHOKE.throwSpeed / b.def.mass); this.startRagdoll(b, 12);
        const hp = this.chest(b, V());
        this.fx.shockwaveOriented?.(hp, dir, a.def.style === 'fire' ? 0xff8a30 : 0xe8e2d0, 22, 0.5, 0.75); this.burst(hp, a, 50, 14); this.shakeNear(hp, 0.45);
        whooshSound(a.def.style === 'fire');
      }
    }
  }
  // Thrug's free-hand backhand: same hold-to-charge input and 12+33c / 80+180c scaling as the other
  // heroes' charged punch. Releases the throat grab into a high-momentum ragdoll. A full charge (c = 1)
  // fires a large sonic boom, bigger than the standard (scale 1) boom.
  backhandStep(dt, a, b, act) {
    const BH = BACKHAND, isP = a === this.player, inp = isP ? this.pInp : null, B = isP ? null : this.brainOf(a);
    const F = V(Math.sin(a.yaw), 0, Math.cos(a.yaw));
    if (act.strikeT === undefined) {
      act.charge = Math.min(1, (act.charge || 0) + dt / CHOKE.chargeT);
      const hand = this.fistL(a, t1);
      for (let i = 0; i < 4 + act.charge * 14; i++) this.fx.spark.emit(hand, t4.set((Math.random() - .5) * 3, (Math.random() - .5) * 3, (Math.random() - .5) * 3).multiplyScalar(0.5 + act.charge), 0.15 + Math.random() * 0.2, this.cGold0, this.cGold1);
      if (this.fx.lightT <= 0.05) { this.fx.light.position.copy(hand); this.fx.light.color.setHex(0xfff0c0); this.fx.light.intensity = 80 + 500 * act.charge; this.fx.lightT = 0.06; this.fx.lightDur = 0.06; }
      const release = isP ? (!inp || !inp.punch || act.charge >= 1) : act.charge >= (B?.chokeCharge ?? 1);
      if (release) { act.strikeT = 0; act.hitAt = BH.hitAt; }
      return;
    }
    act.strikeT += dt;
    if (!act.struck && act.strikeT >= BH.hitAt) {
      act.struck = true;
      const c = act.charge || 0;
      const dir = (isP && this.camFwd ? this.camFwd.clone() : F.clone());
      if (Math.abs(dir.y) < 0.12) { dir.y = 0; dir.normalize(); }
      dir.y += BH.up; dir.normalize();
      const dmgAmt = 12 + 33 * c, spd = 80 + 180 * c;
      const hp = this.chest(b, V());
      if (this.wouldFinish(a, b, dmgAmt)) { this.startFinisher(a, b, dmgAmt, 'backhand'); return; }
      this.releaseGrab(a); act.t = act.dur - 0.18;
      const dmg = this.damage(b, dmgAmt, a, 'backhand', { charge: +c.toFixed(2), speed: spd });
      this.punchSfx(0.5 + 0.5 * c, a, b);
      b.vel.copy(dir).multiplyScalar(this.punchKb(a, spd) / (b.def.mass || 1)); this.startRagdoll(b, 15);
      this.fx.shockwaveOriented?.(hp, dir, 0xfff2c8, 18 + 45 * c, 0.6, 0.85);
      this.fx.shockwave(hp.clone().setY(Math.max(0, hp.y - 1)), 0xe8e2d0, 15 + 30 * c);
      this.burst(hp, a, 80 + 120 * c, 20 + 20 * c); this.shakeNear(hp, 0.6 + 0.6 * c);
      if (c >= 0.995) {
        const k = BH.boomScale;
        this.fx.sonicBoom?.(hp, dir, { fire: false, scale: k });
        sonicBoomSound?.(false);
        this.lastBackhandBoom = { scale: k, ring: 70 * k, ring2: 40 * k, full: true, attacker: a.key };
      } else {
        this.lastBackhandBoom = { scale: 0, ring: 18 + 45 * c, full: false, attacker: a.key };
      }
      if (isP) a.fovKick = (a.fovKick || 0) + 6 + 10 * c;
      this.stats.hits.push({ t: this.t, kind: 'backhand', amount: dmg, target: b.key, attacker: a.key, speed: +spd.toFixed(1), charge: +c.toFixed(2) });
    }
    if (act.strikeT >= BH.dur) { if (a.grabbing === b) this.releaseGrab(a); if (a.action === act) a.action = null; }
  }
  // ---- choke option A: super-fast face-first slam into the ground ----
  startFaceSlam(a, b, act) {
    const F = V(Math.sin(a.yaw), 0, Math.cos(a.yaw)), g = this.city.heightAt(a.pos.x + F.x, a.pos.z + F.z, 0.5);
    b.faceSlamPitch0 = b.rig?.body?.rotation.x ?? 0;
    const fireX3 = !!(b.momentumFireX3 || b.heldFireX3 || a.momentumFireX3);
    this.clearStompReentry(a); this.clearStompReentry(b);
    act.mode = 'slam'; act.slam = { t: 0, F, carry: a.vel.length(), v: SLAM.base, top: Math.max(a.pos.y, g + SLAM.lift) + 1.2, y0: a.pos.y, h0: 0, p: a.pos.clone() };
    const S = act.slam; S.attacker = a; S.victim = b; S.action = act; S.fxT = 0; S.heat = 0; S.fireX3 = fireX3;
    for (let i = 0; i < 2; i++) {
      const h = i === 0 ? a : b;
      h.stompFX = S; h.freeFallT = 0; h.reentry = 0; h.momentumMul = 1; h.momentumHits = 0; h.momentumFireX3 = false; this.fx.clearReentry?.(h);
    }
    this.hud?.say('FACE SLAM!'); whooshSound(a.def.style === 'fire');
    this.stats.hits.push({ t: this.t, kind: 'faceSlamStart', amount: 0, target: b.key, attacker: a.key });
  }
  clearStompReentry(h) {
    const S = h?.stompFX; if (!S) return;
    for (let i = 0; i < 2; i++) {
      const c = i === 0 ? S.attacker : S.victim;
      if (c && c.stompFX === S) {
        c.stompFX = null; c.freeFallT = 0; c.heldFireX3 = false; c.reentry = 0; c.momentumMul = 1; c.momentumHits = 0; c.momentumFireX3 = false;
        this.fx.clearReentry?.(c);
      }
    }
  }
  stompReentryActive(S) {
    const a = S.attacker, b = S.victim;
    return !!a && !!b && a.action === S.action && S.action.mode === 'slam' && S.action.slam === S
      && a.grabbing === b && b.grabbedBy === a && !a.ko && !b.ko && !a.ragdoll && !b.ragdoll
      && !a.disposed && !b.disposed && !a.parked && !b.parked;
  }
  faceSlamStep(dt, a, b, act, clockDt = dt) {
    const S = act.slam, F = S.F; S.t += dt;
    S.fxT = (S.fxT || 0) + Math.max(0, clockDt);
    S.heat = S.fxT >= MOMENTUM.stompRamp - 1e-6 ? 1 : clamp(S.fxT / MOMENTUM.stompRamp, 0, 1);
    const fire = a.def.style === 'fire';
    if (S.t < SLAM.windup) { // rear up with them, then drive down
      const u = S.t / SLAM.windup; S.p.y += (S.top - S.p.y) * Math.min(1, dt * 25); a.pos.copy(S.p); a.rig.root.position.copy(a.pos); a.vel.set(0, 0, 0); // kinematic: Hero.update can't double-move it
      const e = u * u * (3 - 2 * u); a.slamLean = -0.12 * e; b.faceSlamPitch = THREE.MathUtils.lerp(b.faceSlamPitch0 ?? 0, -Math.PI / 2, e); this.placeSlamVictim(a, b, F, e); // wind-up: lift them and roll them onto their back
      S.h0 = a.pos.y - this.city.heightAt(a.pos.x + F.x * 0.9, a.pos.z + F.z * 0.9, 0.5);
      return;
    }
    const dir = V(F.x * SLAM.angle, -1, F.z * SLAM.angle).normalize();
    S.v = Math.min(SLAM.maxSpeed, S.v + SLAM.accel * dt);
    S.p.addScaledVector(dir, S.v * dt); a.pos.copy(S.p); a.vel.set(0, 0, 0); a.state = 'fly'; a.slamSpeed = S.v; a.rig.root.position.copy(a.pos); // (already animated this frame: keep the mesh on the kinematic path)
    a.slamLean = 0.08; b.faceSlamPitch = -Math.PI / 2; this.placeSlamVictim(a, b, F, 1); // stomp: victim flat on their back under the foot
    const head = t3.copy(b.pos); // victim's back (they lie flat): hits when it reaches the ground
    const fl = this.city.heightAt(head.x, head.z, 0.5);
    // speed trail
    const P = fire ? this.fx.fire : this.fx.spark, c0 = fire ? this.cFire0 : this.cGold0, c1 = fire ? this.cFire1 : this.cGold1;
    for (let i = 0; i < 8; i++) P.emit(t4.copy(head).add(t2.set((Math.random() - .5) * 0.8, Math.random() * 2.5, (Math.random() - .5) * 0.8)), t1.set(0, 10 + Math.random() * 12, 0), 0.12 + Math.random() * 0.12, c0, c1);
    if (head.y > fl + 0.3) return; // continue long dives until the victim actually reaches a surface
    // impact: crater, dust plume and damage all scale with the dive momentum
    const speed = S.v + 0.5 * S.carry, pt = V(head.x, fl, head.z);
    const heat = S.heat || 0;
    const surfaceN = surfaceNormalAt(this.city, pt);
    const stompFire = this.momentumFireActive(a) || this.momentumFireActive(b);
    this.clearStompReentry(a);
    if (heat > 0.01) this.fx.reentryImpact?.(pt, surfaceN, stompFire ? 1 : heat, stompFire);
    this.releaseGrab(a); a.action = null; a.slamLean = 0; a.slamSpeed = 0;
    b.faceSlamPitch = undefined; b.pos.set(head.x, fl + 0.05, head.z); a.stompFollow = 0.28; // follow-through: hold the stomp pose a beat after impact
    const dmg = this.damage(b, Math.min(SLAM.dmgMax, SLAM.dmg0 + SLAM.dmgK * speed), a, 'faceSlam', { speed: Math.round(speed), cap: SLAM.dmgMax, height: +S.h0.toFixed(1) });
    const cp = this.fx.crash(pt.clone(), surfaceN.clone(), mom(speed * 1.25, b), 'ground', heat > 0.1 ? 2 : 1);
    this.fx.destruction?.stompShockwave(pt.clone(), surfaceN); // brown dust shockwave, 3x the largest attack shockwave
    this.fx.dustBurst(pt, Math.round(80 + speed * SLAM.dustK), 18 + speed * 0.07);
    this.fx.shockwaveSurface(pt.clone().setY(fl + 0.1), surfaceN, 0x8a5a30, Math.min(90, 12 + speed * 0.22) * 3); // brown pressure ring, 3x
    const slamDecal = surfaceN.y >= 0.9995 ? pt.clone().setY(fl + 0.3) : pt.clone().addScaledVector(surfaceN, 0.3);
    this.fx.impact(slamDecal, surfaceN, clamp(speed / 100, 0.6, 3), false);
    this.fx.flash(pt.clone().setY(fl + 1), fire ? 0xff7020 : 0xfff0c0, 120 + speed * 0.4, 0.4);
    this.burst(pt.clone().setY(fl + 0.5), a, 120, 26); this.shakeNear(pt, Math.max(0.7, this.fx.crashShake(cp)));
    this.punchSfx(1, a, b);
    if (!b.ko) { b.vel.set(F.x * 3, 4, F.z * 3); b.rig.body.rotation.set(1.5, 0, 0); this.startRagdoll(b, 2); b.ragdoll.down = SLAM.down; b.ragdoll.slam = true; b.ragdoll.av.multiplyScalar(0.3); }
    a.pos.y = Math.max(a.pos.y, fl + 0.2); a.vel.set(-F.x * 4, 7, -F.z * 4); a.state = 'air'; a.knockT = 0.12;
    if (a === this.player) a.fovKick = (a.fovKick || 0) + 12;
    this.slams = (this.slams || 0) + 1; this.lastSlam = { speed: Math.round(speed), dmg, height: +S.h0.toFixed(1), crater: this.fx.destruction?.lastCrash?.craterR ?? 0, dust: this.fx.destruction?.lastCrash?.dust ?? 0, t: this.t };
  }
  placeSlamVictim(a, b, F, u) { // stomp: the victim lies on their back just under the attacker's stomping foot (slightly ahead)
    const k = b.def.height / 1.83;
    b.pos.copy(a.pos).addScaledVector(F, 0.45 * k); b.pos.y -= (0.55 + 0.75 * u) * k;
    b.vel.set(0, 0, 0); b.yaw = a.yaw; b.state = 'air'; b.knockT = 0.2; b.action = null;
  }
  // ---- grab counter (player only on Y; enemy Thrug auto-counters 50% of grabs) ----
  isTigerFoe(h) { return !!(h && h._tigerFoe && !h.playable && h !== this.player && h !== this.ally); } // enemy Temper Tiger: shares Thrug's enemy counter / recovery / grab-speed rules
  isEnemyThrug(h) {
    return !!(h && h.key === 'villainC' && h.def?.tornado && !h.playable && h !== this.player && h !== this.ally);
  }
  // Enemy Thrug only: scale punch-type launch speed. Returns a finite speed (0 if the input was not).
  punchKb(a, speed) {
    const s = speed * (this.isEnemyThrug(a) ? C_ENEMY_KB.mul : 1) * (a?.def?.punchKbMul ?? 1); // per-hero punch knockback scale (Black Feud 0.5)
    return Number.isFinite(s) ? s : 0;
  }
  canCounter(h) {
    if (h !== this.player || h.ko || h.action?.type === 'counter') return false;
    const L = h.legGrabbedBy; if (L) return L.legGrabbing === h && L.action?.type === 'leggrab' && L.action.t < LEG.window; // 1.5 s to react
    const g = h.grabbedBy; return !!g && g.grabbing === h;
  }
  // ---- rival leg grab -> giant swing -> fling (AI only); Y counter = curl up + punch ----
  legGrab(a, v) {
    if (v.grabbedBy) this.releaseGrab(v.grabbedBy); if (v.grabbing) this.releaseGrab(v);
    v.endSuper?.(); v.endSprint?.(); v.action = null; v.ragdoll = null; v.knockT = 0; v.flip = null; v.charge = 0; v.landT = 0;
    a.endSuper?.(); a.endSprint?.(); a.charge = 0;
    const to = V(v.pos.x - a.pos.x, 0, v.pos.z - a.pos.z); const yaw = to.lengthSq() > 1e-4 ? Math.atan2(to.x, to.z) : a.yaw;
    a.yaw = yaw; a.aim.set(Math.sin(yaw), 0, Math.cos(yaw)); a.vel.set(0, 0, 0);
    a.action = { type: 'leggrab', t: 0, sc: 0, dur: LEG.dur, rate: 0, thrown: false, victim: v, y0: a.pos.y };
    a.legGrabbing = v; v.legGrabbedBy = a; v.state = 'air'; v.legAlpha = -Math.PI + 0.9;
    if (a !== this.player) { this.brainOf(a).legCd = (this.isEnemyThrug(a) ? LEG.cd / C_ENEMY_SPD.mul : LEG.cd) * (this.isAllyAI(a) ? ALLY_ATK.delayMul : 1); for (const e of this.enemies) if (e !== a) { const b2 = this.brainOf(e); b2.legCd = Math.max(b2.legCd, 3); } } this.lastCombat = this.t;
    this.stats.hits.push({ t: this.t, kind: 'legGrab', amount: 0, target: v.key, attacker: a.key });
    if (v === this.player) this.hud?.say(`${a.def.name} grabbed your leg! Y to counter`);
    whooshSound(a.def.style === 'fire');
    if ((this.isEnemyThrug(v) || this.isTigerFoe(v)) && Math.random() < C_GRAB_COUNTER.chance) this.legCounter(v, a);
  }
  releaseLeg(a) { const v = a.legGrabbing; if (v) { v.legGrabbedBy = null; v.legAlpha = undefined; } a.legGrabbing = null; if (a.action?.type === 'leggrab') a.action = null; }
  legSwingStep(dt, a, v) {
    const act = a.action;
    if (!act || act.type !== 'leggrab' || a.legGrabbing !== v || a.ragdoll || a.ko) { // the grabber got hit / KO'd: drop them
      if (a.legGrabbing === v) a.legGrabbing = null; v.legGrabbedBy = null; v.legAlpha = undefined;
      if (v.action?.type !== 'counter') { v.state = 'air'; v.rig.body.rotation.set(0, 0, 0); if (!v.ragdoll) this.startRagdoll(v, 6); }
      return;
    }
    const curling = v.action?.type === 'counter';
    // spin up into a giant swing (slows hard while the victim is curling up to punch)
    // Enemy Thrug (leg-grab swing 2x): act.t runs 2x, so integrate the swing in 2 sub-steps per frame. Each sub-step is
    // exactly one normal frame of swing time, so the spin-up, total rotation and the yaw at the fling match the 1x swing
    // (the fling direction depends on that yaw); legThrow itself is unchanged (same speed, damage, direction formula).
    const fast = this.isEnemyThrug(a) && act.sc !== undefined, n = fast ? C_ENEMY_SPD.mul : 1;
    for (let i = 1; i <= n; i++) {
      if (fast) act.sc += dt; // enemy Thrug: swing clock adds dt once per sub-step, the same additions as the 1x clock (same float rounding at throwAt)
      const st = fast ? act.sc : act.t;
      const want = curling ? 0 : LEG.spinMax * THREE.MathUtils.smoothstep(st, 0, LEG.spinUp);
      act.rate += (want - act.rate) * Math.min(1, dt * (curling ? 7 : 5));
      a.yaw += act.rate * dt; a.aim.set(Math.sin(a.yaw), 0, Math.cos(a.yaw)); a.vel.set(0, 0, 0);
      if (a.state === 'fly' || a.state === 'air') { a.state = 'fly'; a.pos.y = act.y0; }
      const k = a.def.height / 1.83, R = V(Math.sin(a.yaw), 0, Math.cos(a.yaw));
      // victim laid out radially, feet in the grabber's hands: hangs low at first, rises level as the swing speeds up
      const sf = clamp(act.rate / LEG.spinMax, 0, 1), th = 0.9 + (Math.PI / 2 - 0.9) * sf;
      const H = a.pos.clone().addScaledVector(R, LEG.armR * k); H.y += LEG.armH * k;
      const dirB = R.clone().multiplyScalar(Math.sin(th)); dirB.y = -Math.cos(th);
      const hips = H.addScaledVector(dirB, LEG.leg * v.def.height / 1.83);
      v.pos.copy(hips); v.pos.y -= v.hipH * v.def.height / 1.83; v.yaw = a.yaw + Math.PI; v.legAlpha = th - Math.PI;
      v.vel.set(Math.cos(a.yaw), 0, -Math.sin(a.yaw)).multiplyScalar(act.rate * (LEG.armR + LEG.leg));
      if (!curling && !act.thrown && st >= LEG.throwAt) { this.legThrow(a, v, act); break; } // no counter in time: fling
    }
  }
  // after both poses are evaluated (main.combatFrame): pin the victim's grabbed ankle onto the grabber's palm marker, so the
  // hand visibly holds the leg on every frame of the grab / spin / hang (legSwingStep only places them approximately)
  attachLeg(a) {
    const v = a.legGrabbing, act = a.action, B = a.anim?.B; if (!v || act?.type !== 'leggrab' || !B || !v.anim?.B) return;
    a.rig.root.updateMatrixWorld(true); v.rig.root.updateMatrixWorld(true);
    const k = a.def.height / 1.83;
    if (!a.anim.grip) { // grip points: the middle of the closed hand (a little past the wrist, toward the palm)
      a.anim.grip = {}; for (const sd of ['R', 'L']) { const hb = B('hand.' + sd); if (!hb) continue; const o = new THREE.Object3D(); o.name = 'grip' + sd;
        const n = a.anim.hand?.sides?.[sd]?.palmN; o.position.set(0, 0.075 * k, 0); if (n) o.position.addScaledVector(n, 0.025 * k); hb.add(o); a.anim.grip[sd] = o; }
    }
    if (!act.pin) { // first frame: the grabber's nearer hand + the victim's nearer ankle (foot bone head = ankle)
      let best = null;
      for (const hs of ['R', 'L']) { const gp = a.anim.grip[hs]; if (!gp) continue; const pp = gp.getWorldPosition(V());
        for (const fs of ['L', 'R']) { const f = v.anim.B('foot.' + fs); if (!f) continue; const d = f.getWorldPosition(V()).distanceTo(pp); if (!best || d < best.d) best = { d, side: hs, palm: gp, foot: f }; } }
      if (!best) return; act.pin = best; act.gapMax = 0;
    }
    // reach: 2-bone IK of the grabbing arm straight out in front of its shoulder (slightly down), so the victim is held at arm's length
    const up = B('upper_arm.' + act.pin.side), R = V(Math.sin(a.yaw), 0, Math.cos(a.yaw));
    if (up) { const want = up.getWorldPosition(V()).addScaledVector(R, 0.75 * k); want.y -= 0.12 * k; this.armIK(up, B('forearm.' + act.pin.side), act.pin.palm, want); }
    const P = act.pin.palm.getWorldPosition(V()), d = P.sub(act.pin.foot.getWorldPosition(V()));
    act.gap0 = d.length(); // how far off the kinematic placement was (before the pin)
    v.pos.add(d); v.rig.root.position.add(d); v.rig.root.updateMatrixWorld(true);
    act.gap = act.pin.palm.getWorldPosition(V()).distanceTo(act.pin.foot.getWorldPosition(V())); act.gapMax = Math.max(act.gapMax, act.gap);
  }
  // two-bone IK (world space): bend the elbow to the target distance, then swing the upper arm so the end point lands on it
  armIK(up, fore, end, target) {
    if (!up || !fore || !end) return;
    const S = up.getWorldPosition(V()), E = fore.getWorldPosition(V()), W = end.getWorldPosition(V());
    const l1 = S.distanceTo(E), l2 = E.distanceTo(W), dT = clamp(S.distanceTo(target), Math.abs(l1 - l2) + 1e-3, (l1 + l2) * 0.995);
    const rot = (bone, q) => { const pw = bone.parent.getWorldQuaternion(new THREE.Quaternion()), bw = bone.getWorldQuaternion(new THREE.Quaternion());
      bone.quaternion.copy(pw.invert().multiply(q.multiply(bw))); bone.updateMatrixWorld(true); };
    // elbow: interior angle for distance dT (law of cosines)
    const e1 = S.clone().sub(E).normalize(), e2 = W.clone().sub(E).normalize();
    let n = e1.clone().cross(e2); if (n.lengthSq() < 1e-6) n = V(1, 0, 0); n.normalize();
    const cur = Math.acos(clamp(e1.dot(e2), -1, 1)), des = Math.acos(clamp((l1 * l1 + l2 * l2 - dT * dT) / (2 * l1 * l2), -1, 1));
    rot(fore, new THREE.Quaternion().setFromAxisAngle(n, des - cur)); // +angle about e1 x e2 swings the forearm away from the upper arm (opens the elbow)
    const W2 = end.getWorldPosition(V()), a1 = W2.sub(S).normalize(), a2 = target.clone().sub(S).normalize();
    rot(up, new THREE.Quaternion().setFromUnitVectors(a1, a2));
  }
  legThrow(a, v, act) {
    act.thrown = true; a.legGrabbing = null; v.legGrabbedBy = null; v.legAlpha = undefined;
    const T = V(Math.cos(a.yaw), 0, -Math.sin(a.yaw)), R = V(Math.sin(a.yaw), 0, Math.cos(a.yaw));
    const dir = T.multiplyScalar(0.85).addScaledVector(R, 0.35); dir.y = LEG.throwUp; dir.normalize();
    v.vel.copy(dir).multiplyScalar(LEG.throwSpeed / v.def.mass); v.rig.body.rotation.set(0, 0, 0);
    this.damage(v, LEG.throwDmg, a, 'legThrow', { speed: LEG.throwSpeed }); this.startRagdoll(v, 14);
    const p = this.chest(v, V()); this.burst(p, a, 40, 10); this.fx.shockwaveOriented?.(p, dir, 0xfff0d8, 18, 0.45, 0.6); this.shakeNear(p, 0.5);
    whooshSound(a.def.style === 'fire');
  }
  legCounter(v, a) { // Y in time: curl-up punch, or Villain C's super-fast spin launch
    if (v.def.tornado) {
      v.action = { type: 'counter', style: 'spinout', t: 0, dur: LEG.spinout.dur, done: false, target: a, yaw0: v.yaw };
      v.invulnT = Math.max(v.invulnT, LEG.spinout.hitAt + 0.6);
      this.fx.flash(this.chest(v, V()), 0xfff0c0, 30, 0.15);
      this.hud?.say('COUNTER! Spin break');
      this.stats.hits.push({ t: this.t, kind: 'counter', amount: 0, target: a.key, attacker: v.key, style: 'spinout' });
      whooshSound(false);
      return;
    }
    v.action = { type: 'counter', style: 'curl', clip: 'leg_counter_curl_punch', t: 0, dur: LEG.counter.dur, done: false, target: a };
    v.invulnT = Math.max(v.invulnT, LEG.counter.hitAt + 0.6);
    this.fx.flash(this.chest(v, V()), v.def.style === 'fire' ? 0xff7020 : 0xfff0c0, 30, 0.15);
    this.hud?.say('COUNTER! Curl up and punch');
    this.stats.hits.push({ t: this.t, kind: 'counter', amount: 0, target: a.key, attacker: v.key, style: 'curl' });
    whooshSound(v.def.style === 'fire');
  }
  legCounterStep(dt, v, act) {
    const C = LEG.counter, a = act.target;
    if (!act.done && act.t >= C.hitAt) {
      act.done = true;
      const q0 = v.rig.body.quaternion.clone();
      if (a.legGrabbing === v) { a.legGrabbing = null; a.action = null; }
      v.legGrabbedBy = null; v.legAlpha = undefined;
      const hp = this.chest(a, V()), dir = V(a.pos.x - v.pos.x, 0, a.pos.z - v.pos.z); if (dir.lengthSq() < 1e-4) dir.set(Math.sin(a.yaw), 0, Math.cos(a.yaw)); dir.normalize(); dir.y = C.up; dir.normalize();
      this.damage(a, C.dmg, v, 'counterPunch', { speed: C.speed }); this.punchSfx(1, v, a);
      a.vel.copy(dir).multiplyScalar(C.speed / a.def.mass); this.startRagdoll(a, 12);
      v.state = 'air'; v.vel.copy(dir).multiplyScalar(-10); v.vel.y = 9; v.flip = { t: 0, dur: C.flipDur, q0 };
      this.fx.flash(hp, v.def.style === 'fire' ? 0xff7020 : 0xfff0c0, 150, 0.35); this.fx.shockwaveOriented?.(hp, dir, 0xfff2c8, 28, 0.5, 0.8);
      this.burst(hp, v, 110, 24); this.shakeNear(hp, 0.8); if (v === this.player) v.fovKick = (v.fovKick || 0) + 10;
      whooshSound(false);
    }
    if (act.t >= act.dur) v.action = null;
  }
  // Villain C: spin super fast while the grabber is still on his leg, then launch them (usual counter momentum).
  spinoutStep(dt, v, act) {
    const C = LEG.spinout, a = act.target;
    v.yaw += C.rate * dt; v.aim.set(Math.sin(v.yaw), 0, Math.cos(v.yaw));
    if (a && a.legGrabbing === v && !act.done) {
      // keep the grabber attached at the ankle as we whirl
      const k = v.def.height / 1.83, R = V(Math.sin(v.yaw), 0, Math.cos(v.yaw));
      const hold = this.chest(v, t1).addScaledVector(R, 1.1 * k);
      a.pos.copy(hold); a.pos.y = v.pos.y + 0.3; a.vel.set(-R.z, 0, R.x).multiplyScalar(C.rate * 1.1); a.yaw = v.yaw; a.state = 'air';
    }
    if (!act.done && act.t >= C.hitAt) {
      act.done = true;
      if (a) {
        if (a.legGrabbing === v) { a.legGrabbing = null; a.action = null; }
        v.legGrabbedBy = null; v.legAlpha = undefined;
        const tang = V(-Math.sin(v.yaw + Math.PI / 2), 0, -Math.cos(v.yaw + Math.PI / 2));
        const dir = tang.clone(); dir.y = C.up; dir.normalize();
        const hp = this.chest(a, V());
        this.damage(a, C.dmg, v, 'counterSpin', { speed: C.speed }); this.punchSfx(1, v, a);
        a.vel.copy(dir).multiplyScalar(C.speed / a.def.mass); this.startRagdoll(a, 14);
        this.fx.shockwaveOriented?.(hp, dir, 0xe8f0ff, 32, 0.5, 0.85);
        this.fx.flash(hp, 0xfff0c0, 160, 0.35); this.burst(hp, v, 120, 24); this.shakeNear(hp, 0.85);
        if (v === this.player) v.fovKick = (v.fovKick || 0) + 10;
      }
      v.state = 'air'; v.vel.y = Math.max(v.vel.y, 8);
      whooshSound(false);
    }
    if (act.t >= act.dur) v.action = null;
  }
  counter(v, att) {
    const style = v.def.tornado ? 'headbutt' : (v.def.style === 'fire' ? 'slam' : 'kick'), C = COUNTER[style];
    const F = V(Math.sin(att.yaw), 0, Math.cos(att.yaw)); // attacker's forward = from the attacker toward the victim
    this.releaseGrab(att); att.action = null; att.knockT = 0; att.charge = 0;
    v.grabbedBy = null; v.ragdoll = null; v.knockT = 0; v.flip = null;
    v.yaw = Math.atan2(-F.x, -F.z); v.aim.copy(F).negate(); // face the grabber
    v.state = 'fly'; v.vel.copy(att.vel);
    v.action = { type: 'counter', style, clip: style === 'kick' ? 'counter_kick' : 'counter_slam', t: 0, dur: C.dur, done: false, target: att };
    if (style === 'kick' && v.def.kickRate) v.action.rate = v.def.kickRate; // Black Feud: the same double kick, played kickRate x faster
    v.invulnT = COUNTER.invuln;
    att.slammedBy = v;
    if (style === 'headbutt') {
      v.action.headbuttFrom = att.pos.clone().sub(v.pos);
      v.headbutt = { act: v.action, target: att, t: 0, fade: 1, saved: null };
    } else v.headbutt = null;
    att.vel.set(0, 0, 0); att.state = 'air'; // the grabber is pinned (wrists caught / knees coming up) until the counter lands
    this.fx.flash(this.chest(v, V()), v.def.style === 'fire' ? 0xff7020 : 0xfff0c0, 40, 0.2); this.burst(this.chest(v, V()), v, 30, 8);
    this.hud?.say(style === 'kick' ? 'COUNTER! Double kick' : style === 'headbutt' ? 'COUNTER! Headbutt' : 'COUNTER! Slam');
    this.stats.hits.push({ t: this.t, kind: 'counter', amount: 0, target: att.key, attacker: v.key, style });
    whooshSound(v.def.style === 'fire');
  }
  counterStep(dt, a, b, act) {
    const C = COUNTER[act.style], tgt = act.target, fire = a.def.style === 'fire';
    const F = V(Math.sin(a.yaw), 0, Math.cos(a.yaw));
    if (act.style === 'kick') {
      if (!act.done && act.t >= C.hitAt) { // both heels drive into the grabber's chest
        act.done = true; tgt.slammedBy = null;
        const dir = F.clone(); dir.y += C.up; dir.normalize();
        const hp = this.chest(tgt, V()).addScaledVector(F, -0.3);
        if (this.wouldFinish(a, tgt, C.dmg)) { this.startFinisher(a, tgt, C.dmg, 'counterKick'); return; }
        this.damage(tgt, C.dmg, a, 'counterKick', { speed: C.speed }); this.punchSfx(1, a, tgt);
        tgt.vel.copy(dir).multiplyScalar(C.speed / tgt.def.mass); this.startRagdoll(tgt, 13);
        this.fx.shockwaveOriented?.(hp, dir, 0xfff2c8, 34, 0.55, 0.85);
        this.fx.shockwave(hp.clone().setY(Math.max(0, hp.y - 1)), 0xe8e2d0, 26);
        this.fx.flash(hp, 0xfff0c0, 170, 0.4); this.fx.dustBurst?.(hp, 40, 18);
        this.burst(hp, a, 140, 28); this.shakeNear(hp, 0.9);
        a.vel.copy(F).multiplyScalar(-C.push); a.vel.y = 10; // recoil back off the kick
        if (a === this.player) a.fovKick = (a.fovKick || 0) + 12;
        whooshSound(false);
      }
      if (act.done && !act.flipped && act.t >= C.flipAt) { act.flipped = true; a.flip = { t: 0, dur: C.flipDur / (act.rate || 1), q0: new THREE.Quaternion() }; }
    } else if (act.style === 'headbutt') {
      // Pull the held target in by the wrists and line its face up with Thrug's forehead.
      if (!act.done && tgt.slammedBy === a) {
        tgt.vel.set(0, 0, 0); tgt.yaw = a.yaw + Math.PI; tgt.state = 'air'; tgt.knockT = 0.2;
        this.placeHeadbuttTarget(a, tgt, act);
      }
      if (!act.done && act.t >= C.hitAt) {
        const contact = tgt.slammedBy === a;
        act.done = true; tgt.slammedBy = null;
        const dir = F.clone(); dir.y += C.up; dir.normalize();
        const points = a.headbuttContactPoints?.(tgt);
        const hp = points ? points.a.clone() : this.chest(tgt, V());
        if (this.wouldFinish(a, tgt, C.dmg)) { this.startFinisher(a, tgt, C.dmg, 'counterHeadbutt'); return; }
        this.damage(tgt, C.dmg, a, 'counterHeadbutt', { speed: C.speed }); this.punchSfx(1, a, tgt);
        tgt.vel.copy(dir).multiplyScalar(C.speed / tgt.def.mass); this.startRagdoll(tgt, 13);
        // Show the contact frame before the launched target travels away on the following frame.
        if (contact && a.useSkin && tgt.useSkin) {
          tgt.ragdoll.headbuttHold = true;
          tgt.ragdoll.headbuttVisual = { attacker: a };
        }
        this.fx.shockwaveOriented?.(hp, dir, 0xfff2c8, 34, 0.55, 0.85);
        this.fx.shockwave(hp.clone().setY(Math.max(0, hp.y - 1)), 0xe8e2d0, 26);
        this.fx.flash(hp, 0xfff0c0, 170, 0.4); this.burst(hp, a, 140, 28); this.shakeNear(hp, 0.9);
        a.vel.copy(F).multiplyScalar(-C.push); a.vel.y = 8;
        if (a === this.player) a.fovKick = (a.fovKick || 0) + 12;
        whooshSound(false);
      }
    } else {
      if (!act.done && act.t >= C.slamAt && tgt.slammedBy === a) { // hurl them straight down into the ground in front
        act.done = true; tgt.slammedBy = null; tgt.slamPitch = 0;
        const hp = this.chest(tgt, V());
        if (this.wouldFinish(a, tgt, C.dmg)) { this.startFinisher(a, tgt, C.dmg, 'counterSlam'); return; }
        this.damage(tgt, C.dmg, a, 'counterSlam', { speed: C.down }); this.punchSfx(0.9, a, tgt);
        tgt.vel.copy(F).multiplyScalar(C.fwd); tgt.vel.y = -C.down / tgt.def.mass; this.startRagdoll(tgt, 9);
        tgt.ragdoll.slam = true;
        this.fx.shockwaveOriented?.(hp, V(0, -1, 0), 0xff8a30, 26, 0.5, 0.8); this.fx.flash(hp, 0xff7020, 120, 0.3);
        for (let i = 0; i < 70; i++) this.fx.fire.emit(hp, t4.set((Math.random() - .5) * 30, -20 - Math.random() * 50, (Math.random() - .5) * 30), 0.3 + Math.random() * 0.3, this.cFire0, this.cFire1);
        this.shakeNear(hp, 0.7); whooshSound(true);
        if (a === this.player) a.fovKick = (a.fovKick || 0) + 8;
      }
    }
    if (act.t >= act.dur) { if (tgt.slammedBy === a) { tgt.slammedBy = null; tgt.slamPitch = 0; } a.action = null; }
  }

  placeHeadbuttTarget(a, tgt, act, final = false) {
    const k = a.def.height / 1.83, F = V(Math.sin(a.yaw), 0, Math.cos(a.yaw));
    const hit = COUNTER.headbutt.hitAt;
    const pts = a.headbuttContactPoints?.(tgt);
    if (!pts) {
      tgt.pos.copy(a.pos).addScaledVector(F, COUNTER.headbutt.hold * k);
      tgt.pos.y = a.pos.y + (a.def.height - tgt.def.height) * .88;
    } else {
      const strike = act.done || act.t >= hit ? 1 : headbuttStrike(act.t);
      const floor = this.city?.heightAt ? this.city.heightAt(tgt.pos.x, tgt.pos.z, .3) : 0;
      const S = a.headbutt;
      if (S && S.act === act) S.floor = (a.pos.y <= floor + .6 ? floor : null);
      let desired = tgt.pos.clone().add(pts.a).sub(pts.b);
      if (S && S.act === act && (final || act.t >= hit)) {
        this.adjustHeadbuttGround(a, tgt, S);
        const c = a.headbuttContactPoints(tgt);
        desired = tgt.pos.clone().add(c.a).sub(c.b);
      }
      // Leave a readable gap during the wind-up; close it completely as the forehead snaps forward.
      desired.addScaledVector(F, .62 * k * (1 - strike) - .012 * k * strike);
      const u = clamp(act.t / COUNTER.headbutt.gripT, 0, 1);
      const enter = act.done || act.t >= hit ? 1 : u * u * (3 - 2 * u);
      if (act.headbuttFrom && enter < 1) {
        const from = a.pos.clone().add(act.headbuttFrom);
        tgt.pos.copy(from).lerp(desired, enter);
      } else tgt.pos.copy(desired);
    }
    tgt.rig.root.position.copy(tgt.pos);
    tgt.rig.root.rotation.y = tgt.yaw;
    tgt.rig.root.updateMatrixWorld(true);
  }
  // On the ground, keep a taller target's feet out of the floor by raising Thrug's forehead strike.
  adjustHeadbuttGround(a, tgt, S) {
    if (!a.headbutt || S.floor == null) { S.lift = 0; return; }
    if (!S.saved) return;
    const height = lift => {
      S.lift = lift;
      a.headbuttPose(0, true);
      const c = a.headbuttContactPoints(tgt);
      return tgt.pos.y + c.a.y - c.b.y;
    };
    if (height(0) >= S.floor) { S.lift = 0; return; }
    let lo = 0, hi = 1;
    if (height(hi) <= S.floor) { height(hi); return; }
    for (let i = 0; i < 7; i++) {
      const mid = (lo + hi) / 2;
      if (height(mid) < S.floor) lo = mid; else hi = mid;
    }
    height(hi);
  }
  // Final alignment after both characters' animations, including the actual rendered impact frame.
  attachHeadbutts() {
    const all = new Set([this.player, this.ally, ...(this.enemies || [])]);
    for (const h of this._headbuttHeroes || []) all.add(h);
    for (const a of all) {
      if (!a?.headbutt || a.disposed) continue;
      const S = a.headbutt, v = S.target;
      a.headbuttPose(0, true);
      if (!v || v.disposed) continue;
      const impact = v.ragdoll?.headbuttVisual?.attacker === a;
      const held = a.action === S.act && !S.act.done && v.slammedBy === a;
      if (impact) {
        if (S.victimSaved && S.victimSaved.anim === v.anim) {
          v.rig.body.quaternion.copy(S.victimSaved.body);
          v.rig.body.position.copy(S.victimSaved.pos);
          for (const e of S.victimSaved.bones) e.b.quaternion.copy(e.q);
        }
        v.headbuttVictimPose();
        v.recordHeadbuttBones();
        this.placeHeadbuttTarget(a, v, S.act, true);
        v.ragdoll.headbuttVisual = null;
      } else if (held && a.headbutt) {
        this.placeHeadbuttTarget(a, v, S.act, true);
        S.victimSaved = { anim: v.anim, body: v.rig.body.quaternion.clone(), pos: v.rig.body.position.clone(),
          bones: (v.anim?.bones || []).map(b => ({ b, q: b.quaternion.clone() })) };
      }
    }
  }

  // Tiger's slam: the grabber is held by the wrists and swung from in front of Tiger up over his head
  slamCarry(a, v) {
    const act = a.action; if (!act || act.type !== 'counter') { v.slammedBy = null; return; }
    if (act.style === 'kick' || act.style === 'headbutt') { v.vel.set(0, 0, 0); v.state = 'air'; v.knockT = 0.2; v.action = null; v.yaw = a.yaw + Math.PI; return; } // stunned in place / held by the wrists
    const C = COUNTER.slam, F = V(Math.sin(a.yaw), 0, Math.cos(a.yaw)), U = V(0, 1, 0);
    // arc angle: 0 = in front at chest height, ~1.6 = straight overhead; then whipped back down to the front (-0.55 = near the ground)
    const u = clamp((act.t - C.gripT) / (C.liftT - C.gripT), 0, 1), e = u * u * (3 - 2 * u);
    const w = clamp((act.t - C.liftT) / (C.slamAt - C.liftT), 0, 1), ew = w * w;
    const th = act.t < C.liftT ? e * 1.6 : 1.6 - ew * 2.15, R = C.radius * (1 + 0.35 * ew);
    const pivot = this.chest(a, t1).addScaledVector(U, 0.35);
    const chest = pivot.addScaledVector(F, Math.cos(th) * R * 1.15).addScaledVector(U, Math.sin(th) * R * 1.6);
    const fl = this.city.heightAt(chest.x, chest.z, 0.5); if (chest.y < fl + 0.5) chest.y = fl + 0.5;
    v.pos.copy(chest).addScaledVector(U, -CHEST * v.def.height / 1.83);
    v.vel.copy(a.vel); v.state = 'air'; v.knockT = 0.2; v.action = null; v.yaw = a.yaw + Math.PI;
    v.slamPitch = -(e * 1.6 + ew * 2.15) * 0.85; // tipped backwards over the top and driven down back-first
  }
  breakFree(a, b) {
    const F = V(Math.sin(a.yaw), 0, Math.cos(a.yaw));
    this.releaseGrab(a); a.action = null;
    b.vel.copy(F).multiplyScalar(12); b.vel.y = 4; b.state = 'air'; b.knockT = 0.6; a.knockT = 0.45; a.vel.addScaledVector(F, -6);
    this.fx.flash(this.chest(b, V()), 0xffffff, 25, 0.2); this.hud?.say(b === this.player ? 'You broke free!' : `${b.def.name} broke free!`);
    this.stats.hits.push({ t: this.t, kind: 'breakFree', amount: 0, target: b.key, attacker: a.key });
  }
  fistL(h, out) { const f = h.fists?.[1]; if (f) { h.rig.root.updateMatrixWorld(true); return f.getWorldPosition(out); } return this.chest(h, out); }
  // AI: drive / throw toward the nearest building face if there is one in reach, else straight ahead
  aiDriveDir(a) {
    let best = null;
    for (let k = 0; k < 12; k++) { const ang = a.yaw + k / 12 * Math.PI * 2, d = V(Math.sin(ang), 0, Math.cos(ang));
      for (let s = 6; s < 140; s += 3) { const p = t1.copy(a.pos).addScaledVector(d, s); if (this.city.heightAt(p.x, p.z) > a.pos.y + 1) { if (!best || s < best.s) best = { s, d }; break; } } }
    return best ? best.d : V(Math.sin(a.yaw), 0, Math.cos(a.yaw));
  }
  // ---- recovery backflip (player only): double-tap A while tumbling ----
  // Enemy Villain C only: 50% chance to cut a knockback/ragdoll short, right himself and re-engage.
  // recoverRng can be replaced in tests for a seeded roll (0..1, recover if < chance).
  maybeMidKnockRecover(h, dt) {
    if (!h || h.ko || h === this.player || h.playable || !(h.def.tornado || h._tigerFoe)) return;
    if (h.grabbedBy || h.legGrabbedBy || h.slammedBy || h.finishedBy) return;
    const rd = h.ragdoll, knocking = h.knockT > 0;
    if (!rd && !knocking) { h._recoverRoll = null; return; }
    if (h._recoverRoll == null) h._recoverRoll = (this.recoverRng || Math.random)();
    h._recoverT = (h._recoverT || 0) + dt;
    if (h._recoverTried || h._recoverT < C_RECOVER.after) return;
    h._recoverTried = true;
    if (h._recoverRoll >= C_RECOVER.chance) return;
    if (rd) this.recover(h);
    else {
      h.knockT = 0; h.vel.multiplyScalar(0.15); h.vel.y = Math.max(h.vel.y, 6); h.state = 'fly';
      if (h.pos.y > this.city.heightAt(h.pos.x, h.pos.z, 0.5) + 0.6) {
        h.flip = { t: 0, dur: 0.55, q0: h.rig.body.quaternion.clone(), recovery: true };
      } else h.rig.body.rotation.set(0, 0, 0);
      h.beginHitRecovery?.();
    }
    this.stats.hits.push({ t: this.t, kind: 'midRecover', amount: 0, target: h.key, roll: +h._recoverRoll.toFixed(3) });
  }
  recover(h) {
    const rd = h.ragdoll; if (!rd) return false;
    const q0 = rd.q.clone(); h.ragdoll = null; h.knockT = 0; h.freeFallT = 0;
    h.reentry = 0; h.momentumMul = 1; h.momentumHits = 0; h.momentumFireX3 = false; this.fx.clearReentry?.(h);
    h.vel.multiplyScalar(0.12); h.vel.y = Math.max(h.vel.y, 7);
    const fl = this.city.heightAt(h.pos.x, h.pos.z, 0.5); if (h.pos.y < fl + 0.6) h.pos.y = fl + 0.6;
    h.state = 'fly'; h.flip = { t: 0, dur: 0.55, q0, recovery: true }; h.cd.recover = 1.4;
    h.beginHitRecovery?.();
    const c = this.chest(h, V()), fire = h.def.style === 'fire';
    this.fx.shockwaveOriented?.(c, V(0, 1, 0), fire ? 0xff8a30 : 0xfff2d0, 9, 0.4, 0.75);
    this.fx.flash(c, fire ? 0xff7020 : 0xfff0c0, 45, 0.25);
    if (fire) h.fireBurst(h.pos, 70, 14); else this.burst(c, h, 40, 9);
    whooshSound(fire);
    this.stats.hits.push({ t: this.t, kind: 'recover', amount: 0, target: h.key });
    return true;
  }
  // HUD state for the grab timer / prompts
  grabState(player, enemies) {
    if (!Array.isArray(enemies)) enemies = [enemies];
    for (const [a, role] of [[player, 'attacker'], ...enemies.map(e => [e, 'victim'])]) {
      if (role === 'victim' && a.grabbing !== player) continue;
      const act = a.action; if (act?.type === 'tackle' && act.mode && act.mode !== 'drive' && a.grabbing) return { role, mode: act.mode, thrug: a.key === 'villainC' || !!a.def.neckToss, left: Math.max(0, CHOKE.hold - act.holdT), max: CHOKE.hold, charge: act.charge || 0 };
    }
    return null;
  }
  // the punch's own direction: the fist's travel (dash / lunge momentum) or the hero's aim (camera pitch / homing), blended
  // with the line to the target's chest. Up, down or level, the victim flies that way; near-level punches stay level
  // so a ground punch skims along the ground instead of popping up.
  punchDir(a, to) {
    const act = a.action, fist = (act?.dashed && a.vel.lengthSq() > 400) ? t5.copy(a.vel).normalize() : t5.copy(a.aim).normalize();
    const dir = fist.multiplyScalar(0.6).addScaledVector(to, 0.4); if (dir.lengthSq() < 1e-6) dir.copy(to);
    dir.normalize(); if (Math.abs(dir.y) < 0.12) { dir.y = 0; dir.normalize(); }
    return dir.clone();
  }
  // Player finisher: punch (or a finishing counter except Villain C's spin-launch) vs a target at <= 10% HP, or a hit that would kill them.
  wouldFinish(a, b, dmg) {
    if (!a || !b || a !== this.player || b.ko || b.disposed || b.playable || b.def?.swat) return false; // (a 1 HP SWAT is just knocked down, no impale)
    const need = Math.max(1, dmg);
    return b.hp <= b.maxHp * FINISHER.hpFrac || need >= b.hp;
  }
  startFinisher(a, b, dmg, kind = 'punch') {
    if (!b || b.finishedBy) return false;
    if (a.action && a.action.type !== 'counter' && a.action.type !== 'punch' && a.action.type !== 'finisher') a.action = null;
    this.endDash(a, a.action);
    a.action = { type: 'finisher', t: 0, dur: FINISHER.impale + FINISHER.toss, target: b, phase: 'impale', dmg, kind, peeled: false };
    b.finishedBy = a; b.action = null; b.ragdoll = null; b.knockT = 0; b.vel.set(0, 0, 0); b.flip = null;
    if (b.grabbedBy) this.releaseGrab(b.grabbedBy); if (a.grabbing) this.releaseGrab(a);
    const fist = this.handPos(a, t1), aim = a.aim.clone().normalize();
    this.damage(b, Math.max(b.hp, dmg || 1), a, 'finisherImpale', { cap: Math.max(b.hp, 200), finisher: true });
    this.fx.blood?.(fist.clone().addScaledVector(aim, 0.45), aim);
    this.shakeNear(fist, 0.7); if (a.isPlayer) a.fovKick = (a.fovKick || 0) + 8;
    this.hud?.say('FINISHER!');
    this.stats.hits.push({ t: this.t, kind: 'finisherImpale', amount: dmg || 0, target: b.key, attacker: a.key, by: kind });
    this.lastCombat = this.t;
    whooshSound(a.def.style === 'fire');
    return true;
  }
  finisherStep(dt, a) {
    const act = a.action, b = act.target, F = FINISHER;
    const fist = this.handPos(a, t1);
    const aim = a.aim.clone().normalize();
    a.vel.multiplyScalar(Math.exp(-dt * 6));
    if (act.phase === 'impale') {
      if (b && !b.disposed) {
        const hip = (b.hipH || b.def.height * 0.52);
        b.pos.copy(fist).addScaledVector(aim, 0.62); b.pos.y -= hip * 0.25;
        b.yaw = Math.atan2(-aim.x, -aim.z); b.state = 'air'; b.vel.set(0, 0, 0);
        if (b.rig?.body) b.rig.body.rotation.set(1.2, 0, 0);
        if ((act.t * 18 | 0) !== ((act.t - dt) * 18 | 0)) this.fx.blood?.(fist.clone().addScaledVector(aim, 0.4), aim);
      }
      if (act.t >= F.impale) act.phase = 'toss';
      return;
    }
    if (!act.peeled && b) {
      act.peeled = true;
      const side = t4.set(-aim.z, 0, aim.x); if (side.lengthSq() < 1e-6) side.set(1, 0, 0); side.normalize();
      const dir = t2.copy(aim).multiplyScalar(-0.2).addScaledVector(side, 1).addScaledVector(V(0, 1, 0), F.tossUp).normalize();
      if (b.rig?.body) b.rig.body.rotation.set(0, 0, 0);
      b.finishedBy = null;
      b.vel.copy(dir).multiplyScalar(F.tossSpeed / (b.def.mass || 1));
      if (!b.ragdoll) this.startRagdoll(b, 12);
      this.fx.blood?.(this.chest(b, t1), dir);
      this.burst(this.chest(b, t3), a, 40, 14);
      this.stats.hits.push({ t: this.t, kind: 'finisherToss', amount: 0, target: b.key, attacker: a.key });
    }
    if (act.t >= act.dur) a.action = null;
  }
  tryPunch(a, b) {
    const ca = this.chest(a, t1), cb = this.chest(b, t2), to = t3.copy(cb).sub(ca); let d = to.length();
    const reach = 3.2 + a.def.height * 0.3;
    if (a !== this.player && this.aiReachDist(a, b, d) <= reach && d > reach) a.aim.copy(to).divideScalar(d || 1); // punching down from the combat-height floor: aim the strike down at the target
    if (a !== this.player) d = this.aiReachDist(a, b, d);
    if (b.ko || d > reach) return false;
    if (b.dodgeUntil > this.t && b.invulnT > 0) { if (!a.action?.dodgeLogged) { if (a.action) a.action.dodgeLogged = true; this.stats.hits.push({ t: this.t, kind: 'dodged', amount: 0, target: b.key, attacker: a.key }); } return false; } // dodging: whiff
    to.normalize(); if (to.dot(a.aim) < 0.25 && d > 2.2) return false;
    if (a.def.swat) return this.swatHit(a, b, to, cb);
    const rel = t4.copy(a.vel).sub(b.vel).dot(to);
    const act = a.action; // a dash punch: count ~30% of the dash plus the momentum you already had (not the full 170 m/s ram)
    const dbase = act?.dashed ? act.dashPre + (DASH.dmgSpeed ?? DASH.speed) * 0.3 : 0; // keep punch damage on the pre-boost dash speed (230)
    const sp = act?.dashed ? clamp(Math.max(rel, dbase - b.vel.dot(to)), 0, dbase + 20) : Math.max(0, rel);
    const L = act?.lunge ? DASH.impact : null, fire = a.def.style === 'fire';
    const mul = a.def.punchPower || 1;
    const dir = this.punchDir(a, to);
    const cw = a === this.player && this.counterWin > 0 ? DODGE.bonus : 1; // dodge counter window: a little extra knockback
    const kbSpd = L ? this.punchKb(a, (L.kb + L.kbSpeed * sp) * cw * mul) : this.punchKb(a, (48 + 0.5 * sp) * cw * mul);
    const mm = this.hitMomentumMul(b, dir, kbSpd, 0);
    const est = (9 + 0.24 * sp + (L ? L.dmgBonus : 0)) * mul * mm;
    if (this.wouldFinish(a, b, est)) { this.startFinisher(a, b, est, 'punch'); this.punchSfx(L ? 1 : clamp(sp / 160, 0.2, 0.9), a, b); this.endDash(a, act); if (act) { act.done = true; act.warn = false; } return est; }
    const dmg = this.damage(b, est, a, 'punch', { speed: sp, lunge: !!L, momentumMul: mm });
    this.punchSfx(L ? 1 : clamp(sp / 160, 0.2, 0.9), a, b);
    if (cw > 1) this.stats.hits.push({ t: this.t, kind: 'dodgeCounter', amount: 0, target: b.key, attacker: a.key });
    this.knockback(b, dir, kbSpd, 0, true, L ? L.spin : 10, dmg > 0 ? a : null);
    if (dir.y < -0.3) { b.ragdoll.punchedDown = true; this.stats.hits.push({ t: this.t, kind: 'punchDown', amount: 0, vy: b.vel.y, target: b.key, attacker: a.key }); }
    const hp = cb.clone().addScaledVector(to, -0.4);
    if (fire && a.tigerPunchImpact && (a.smPunchW || 0) > 0.2) { a.tigerPunchImpact(hp, to); firePunchSound(); } // Temper Tiger fireball fist bursts on impact
    if (L) { // Superman punch impact: oriented shock ring + ground ring, big flash, debris burst, shake, FOV punch
      this.fx.shockwaveOriented?.(hp, to, fire ? 0xff8a30 : 0xfff2c8, 26, 0.5, 0.9);
      if (hp.y < 4) this.fx.shockwave(hp.clone().setY(0.1), fire ? 0xff7020 : 0xe8e2d0, 22);
      this.fx.flash(hp, fire ? 0xff7020 : 0xfff0c0, 140, 0.35); this.burst(hp, a, 140, 26);
      if (fire) for (let i = 0; i < 60; i++) this.fx.fire.emit(hp, t4.copy(to).multiplyScalar(20 + Math.random() * 40).add(t1.set((Math.random() - .5) * 18, (Math.random() - .5) * 18, (Math.random() - .5) * 18)), 0.3 + Math.random() * 0.3, this.cFire0, this.cFire1);
      this.shakeNear(hp, 0.9); if (a.isPlayer) a.fovKick = (a.fovKick || 0) + 8;
    }
    this.fx.shockwave(hp, a.def.style === 'fire' ? 0xff8a30 : 0xfff2c8, 6);
    this.fx.flash(hp, a.def.style === 'fire' ? 0xff7020 : 0xfff0c0, 45, 0.25);
    this.burst(hp, a, 60, 16);
    this.shakeNear(hp, 0.55);
    return dmg;
  }
  // melee impact sound: rotating punch clips (audio.js picks a different one each time, +-6% pitch); logged for tests
  punchSfx(power, a, b) {
    const i = punchSound(power); this.sfxLog = this.sfxLog || []; this.sfxLog.push({ t: +this.t.toFixed(3), clip: i, power: +power.toFixed(2), by: a?.key, on: b?.key });
    if (this.sfxLog.length > 60) this.sfxLog.shift();
  }
  burst(p, a, n, s) {
    const fire = a.def.style === 'fire', P = fire ? this.fx.fire : this.fx.spark, c0 = fire ? this.cFire0 : a.def.lightning ? this.cRed0 : this.cGold0, c1 = fire ? this.cFire1 : a.def.lightning ? this.cRed1 : this.cGold1;
    for (let i = 0; i < n; i++) P.emit(p, t4.set((Math.random() - .5) * s * 2, (Math.random() - .5) * s * 2, (Math.random() - .5) * s * 2), 0.25 + Math.random() * 0.35, c0, c1);
  }

  // ---------- player beam moves: Centurion eye beam / Tiger roar blast ----------
  beamOrigin(a, out) {
    if (a.def.lightning && a.fists) { const p0 = this.handPos(a, t5), p1 = this.fistL(a, t6); return out.copy(p0).add(p1).multiplyScalar(0.5); } // Black Feud: between his palms
    if (a.mouth) return a.mouthPosition(out);
    const e = a.eyePositions?.(this._eyes);
    if (e) return out.copy(e[0]).add(e[1]).multiplyScalar(0.5);
    return this.chest(a, out).setY(a.pos.y + 1.62 * a.def.height / 1.83);
  }
  eyeMid(a, out) { return this.beamOrigin(a, out); }
  eyeBeamStep(dt, a, b, act) {
    const roar = a.def.style === 'fire', C = roar ? ROAR : EYE, kind = roar ? 'roar' : 'eyebeam';
    const isP = a === this.player, inp = isP ? this.pInp : null;
    const foe0 = !!a._tigerFoe; // pause-menu Enemy Temper Tiger: his beam hunts the player / ally instead
    if (!act.sfx) { act.sfx = (roar ? roarSound() : laserSound()) || { stop() {} }; // roar sample / laser start -> loop -> tail
      (this._beamSfx ||= []).push({ owner: a, act, sfx: act.sfx }); } // tracked so syncBeamSfx can stop it if this beam is interrupted
    const chg = foe0 ? FOE_BEAM.charge : C.charge; // longer wind-up for the enemy Tiger so the player can react
    a.eyeGlow = Math.min(1, act.t / chg);
    const mid = this.beamOrigin(a, V());
    const okTgt = h => h && !h.ko && h !== a && (foe0 || h !== this.player);
    const aimTgt = okTgt(b) ? b : (okTgt(act.target) ? act.target : null);
    const lock = isP ? this.lockTarget() : null;
    let dir;
    const fwd = isP && this.camFwd ? this.camFwd : a.aim;
    if (lock && aimTgt) dir = this.chest(aimTgt, V()).sub(mid).normalize();
    else if (aimTgt) { const to = this.chest(aimTgt, V()).sub(mid); const d = to.length(); to.divideScalar(d || 1);
      dir = (d < 260 && (to.dot(fwd) > C.snap || d < 5)) ? to : fwd.clone().normalize(); }
    else dir = fwd.clone().normalize();
    a.aim.lerp(dir, Math.min(1, dt * 14)).normalize(); dir = a.aim.clone();
    if (act.t < chg) { // wind-up
      a.beamTarget = mid.clone().addScaledVector(dir, 30); this.eyeBeam = { owner: a, on: false, roar, bolt: !!a.def.lightning, sfx: act.sfx };
      if (roar) { // embers gathering at the mouth
        for (let i = 0; i < 6; i++) { const p = t3.set(Math.random() - .5, Math.random() - .5, Math.random() - .5).normalize().multiplyScalar(0.5 + Math.random() * 0.7).add(mid); this.fx.fire.emit(p, t4.subVectors(mid, p).multiplyScalar(5), 0.18, this.cFire0, this.cFire1); }
        if (this.fx.lightT <= 0.05) { this.fx.light.position.copy(mid); this.fx.light.color.setHex(0xff6a20); this.fx.light.intensity = 60 + 300 * a.eyeGlow; this.fx.lightT = 0.06; this.fx.lightDur = 0.06; }
      }
      return;
    }
    if (roar && !act.snapped) { act.snapped = true; for (let i = 0; i < 40; i++) this.fx.fire.emit(mid, t3.copy(dir).multiplyScalar(20 + Math.random() * 30).add(t4.set((Math.random() - .5) * 14, (Math.random() - .5) * 14, (Math.random() - .5) * 14)), 0.15 + Math.random() * 0.2, this.cFire0, this.cFire1); /* the snap: burst of flame at the mouth */ if (isP) this.shakeNear(mid, 0.2); }
    act.onT += dt;
    // march the beam centre line: first building / ground; the target is hit if it overlaps the beam (same for both heroes)
    let len = C.range, hit = null;
    for (let s = 0.5; s < C.range; s += 1.5) {
      const p = t4.copy(mid).addScaledVector(dir, s);
      if (p.y < 0) { len = s; hit = 'ground'; break; }
      if (this.city.heightAt(p.x, p.z) > p.y) { len = s; hit = 'wall'; break; }
    }
    // the first villain along the beam takes it (either villain, not only the aimed one). Never the player or the firer.
    let cb = null, hv = null;
    for (const v of (foe0 ? [this.player, this.ally] : this.enemies)) {
      if (!v || v.ko || v.parked || v.disposed || v === a || (!foe0 && v === this.player)) continue;
      const c = this.chest(v, V()), tc = clamp(t1.copy(c).sub(mid).dot(dir), 0, C.range);
      const hitR = C.hitR; // Tiger's beam uses exactly the eye beam's hit radius
      if (tc < len && t3.copy(mid).addScaledVector(dir, tc).distanceTo(c) < hitR) { len = tc; hit = 'enemy'; cb = c; hv = v; }
    }
    if (hv) { if (act.hitHero && act.hitHero !== hv) act.hitT = 0; act.hitHero = hv; b = hv; }
    const end = mid.clone().addScaledVector(dir, len), imp = hit === 'enemy' ? cb.clone() : end;
    a.beamTarget = end; this.eyeBeam = { owner: a, on: true, end, imp, dir, len, t: act.onT, hit, roar, bolt: !!a.def.lightning, sfx: act.sfx };
    if (a.state === 'fly') a.vel.addScaledVector(dir, -5 * dt); // recoil
    if (hit === 'enemy') {
      act.hitT += dt; const k = Math.min(1, act.hitT / 1.0), m = b.def.mass;
      if (act.hitT <= dt * 1.01) { this.fx.flash(imp, roar ? 0xff7020 : 0xfff0d0, 70, 0.3); this.burst(imp, a, 50, 14); this.fx.shockwaveOriented?.(imp, dir, roar ? 0xff8a30 : 0xfff2c8, 8, 0.35, 0.7); }
      act.dmgAcc += dt * C.dps; if (act.dmgAcc >= 3) { this.damage(b, act.dmgAcc, a, kind, { charge: +k.toFixed(2) }); act.dmgAcc = 0; }
      if (b.grabbedBy) { /* held by someone: no push */ }
      else if (!b.ragdoll) { if (b.grabbing) this.releaseGrab(b); // sustained push, then the victim is knocked into a tumble
        b.knockT = Math.max(b.knockT, 0.25); b.action = null;
        if (b.state === 'ground') { b.state = 'air'; b.pos.y += 0.1; b.vel.y = Math.max(b.vel.y, 5); }
        b.vel.lerp(t1.copy(dir).multiplyScalar((30 + 50 * k) / m), Math.min(1, dt * 5));
        if (act.hitT > 0.4) { b.vel.copy(dir).multiplyScalar((45 + 70 * k) / m); this.startRagdoll(b, 7 + 6 * k); }
      } else b.vel.addScaledVector(dir, 110 * dt / m); // keep driving the tumbling body
      if (roar) for (let i = 0; i < 14; i++) this.fx.fire.emit(t3.copy(imp).addScaledVector(dir, -0.6), t1.set((Math.random() - .5) * 24, (Math.random() - .2) * 18, (Math.random() - .5) * 24).addScaledVector(dir, -6), 0.25 + Math.random() * 0.3, this.cFire0, this.cFire1);
      else for (let i = 0; i < 8; i++) this.fx.spark.emit(imp, t1.set((Math.random() - .5) * 18, (Math.random() - .3) * 18, (Math.random() - .5) * 18), 0.2 + Math.random() * 0.25, a.def.lightning ? this.cRed0 : this.cGold0, a.def.lightning ? this.cRed1 : this.cGold1);
      if (isP) this.shakeNear(imp, 0.04);
    } else if (hit) { // scorching the wall / ground: sparks or fire splash, heat shimmer, scorch marks
      const n = hit === 'ground' ? V(0, 1, 0) : (this.wallHit(end.clone().addScaledVector(dir, 0.6), 0.1)?.normal || dir.clone().negate());
      if (roar) { // fire splashes out along the surface
        const sp = t4.copy(dir).addScaledVector(n, -dir.dot(n)); if (sp.lengthSq() < 1e-4) sp.set(1, 0, 0); sp.normalize();
        for (let i = 0; i < 20; i++) this.fx.fire.emit(t3.copy(end).addScaledVector(n, 0.4), t1.copy(n).multiplyScalar(3 + Math.random() * 8).addScaledVector(sp, 10 + Math.random() * 20).add(t2.set((Math.random() - .5) * 22, (Math.random() - .5) * 6, (Math.random() - .5) * 22)), 0.3 + Math.random() * 0.35, this.cFire0, this.cFire1);
      } else for (let i = 0; i < 6; i++) this.fx.spark.emit(end, t1.copy(n).multiplyScalar(4 + Math.random() * 12).add(t3.set((Math.random() - .5) * 12, Math.random() * 8, (Math.random() - .5) * 12)), 0.2 + Math.random() * 0.3, this.cGold0, this.cGold1);
      for (let i = 0; i < 2; i++) this.fx.dust.emit(t3.copy(end).addScaledVector(n, 0.4), t1.set((Math.random() - .5) * 1.5, 2 + Math.random() * 2.5, (Math.random() - .5) * 1.5), 0.6 + Math.random() * 0.5, this.cHeat0 || (this.cHeat0 = new THREE.Color(1.1, 1.05, 0.95)), this.cHeat1 || (this.cHeat1 = new THREE.Color(0.5, 0.48, 0.45)));
      if ((act.scorchT = (act.scorchT || 0) - dt) <= 0) { act.scorchT = 0.22; this.fx.impact(end, n, roar ? 0.55 : 0.3, true); }
    }
    if (this.fx.lightT <= 0.05) { this.fx.light.position.copy(roar ? mid.clone().lerp(end, 0.3) : end); this.fx.light.color.setHex(roar ? 0xff6a20 : a.def.lightning ? 0xff2a20 : 0xfff0c8); this.fx.light.intensity = roar ? 420 : 260; this.fx.lightT = 0.06; this.fx.lightDur = 0.06; }
    const release = (isP ? !(inp && inp.blast) : true) && act.onT >= C.min;
    if (release || act.onT >= C.max) this.endEyeBeam(a, act.hitHero || b, act, dir, imp);
  }
  endEyeBeam(a, b, act, dir, end) {
    const roar = a.def.style === 'fire', kind = roar ? 'roar' : 'eyebeam';
    const foe = b && b !== a && (a._tigerFoe || (b !== this.player && !(this.ally && b === this.ally)));
    if (foe && act.hitT > 0 && !b.ko && !b.grabbedBy) { // explosion on the victim: final shove scaled by how long the beam held them
      const k = Math.min(1, act.hitT / 1.0), m = b.def.mass;
      this.damage(b, 6 + 10 * k, a, kind, { charge: +k.toFixed(2), final: true });
      if (!b.ko) { if (b.ragdoll) b.vel.addScaledVector(dir, (30 + 90 * k) / m); else { b.vel.copy(dir).multiplyScalar((50 + 110 * k) / m); this.startRagdoll(b, 8 + 6 * k); } }
      this.fx.flash(end, roar ? 0xff6a20 : 0xfff0d0, 90 + 80 * k, 0.4); this.burst(end, a, 60 + 60 * k, 16 + 10 * k);
      if (roar) { a.fireBurst(end, 120 + 120 * k, 22 + 14 * k); this.fx.shockwave(end, 0xff7020, 10 + 20 * k); fireBlastSound(k); }
      this.fx.shockwaveOriented?.(end, dir, roar ? 0xff8a30 : 0xfff2c8, 10 + 25 * k, 0.5, 0.8); this.shakeNear(end, 0.35 + 0.4 * k);
    }
    act.sfx?.stop();
    a.action = null; a.cd.blast = this.isAllyAI(a) ? 0.4 : 0.8; a.eyeGlow = 0; a.beamTarget = null;
  }
  // Beam sounds (Tiger fire breath / roar loop, Centurion + Black Feud laser loop) used to be stopped only by endEyeBeam or by
  // updateEyeBeam through the single this.eyeBeam slot. If a beam was interrupted (grab, knockback, ragdoll, KO, dodge, hero / ally
  // swap, ally parked...) while another hero's beam owned that slot, or a new beam started before the next updateEyeBeam, the
  // interrupted loop lost its only reference and kept playing forever. Every beam sound is now tracked with the action that
  // started it and stopped as soon as that action is no longer its owner's current beam (or the owner is gone / KO / parked).
  syncBeamSfx(force = false) {
    const L = this._beamSfx; if (!L || !L.length) return;
    let w = 0;
    for (const e of L) {
      const o = e.owner, live = !force && o.action === e.act && !!e.act.beam && !o.ko && !o.disposed && !o.parked;
      if (live) { L[w++] = e; continue; }
      try { e.sfx?.stop(); } catch (err) { /* audio is optional */ }
      if (e.act.sfx === e.sfx) e.act.sfx = null; // still beaming (e.g. pause menu): eyeBeamStep starts a fresh loop when it resumes
    }
    L.length = w;
  }
  updateEyeBeam(dt) {
    const eb = this.eyeBeam, on = eb && eb.on && eb.owner.action?.beam;
    if (eb && !eb.owner.action?.beam) { eb.owner.eyeGlow = 0; eb.owner.beamTarget = null; eb.sfx?.stop(); this.eyeBeam = null; }
    for (const m of this.eyeMeshes) m.c.visible = m.w.visible = !!on && !eb.roar && !eb.bolt;
    if (!(on && eb.bolt)) this.boltBeam.hide();
    for (const m of this.roarCones) m.visible = !!on && eb.roar;
    if (!on) return;
    if (eb.roar) return this.updateRoarCone(eb);
    if (eb.bolt) { // Black Feud: red lightning from both palms to the beam end (same beam as Centurion's, different look)
      const o = eb.owner; this.boltBeam.update([this.handPos(o, t1.clone()), this.fistL(o, t2.clone())], eb.end, this.cam?.cam?.position || t3.set(0, 50, 0), Math.min(1, eb.t / 0.06));
      if (Math.random() < 0.8) this.fx.spark.emit(t2.copy(this.beamOrigin(o, t3)).lerp(eb.end, Math.random()), t4.set((Math.random() - .5) * 3, (Math.random() - .5) * 3, (Math.random() - .5) * 3), 0.25, this.cRed0, this.cRed1);
      return;
    }
    const eyes = eb.owner.eyePositions?.(this._eyes) || [this.eyeMid(eb.owner, this._eyes[0]), this._eyes[0].clone()];
    const fl = 0.85 + 0.15 * Math.sin(this.t * 60) + 0.1 * Math.random(), grow = Math.min(1, eb.t / 0.06);
    for (let i = 0; i < 2; i++) {
      const from = eyes[i], len = from.distanceTo(eb.end), M = this.eyeMeshes[i];
      for (const [m, r] of [[M.c, 0.04], [M.w, 0.17]]) { m.position.copy(from); m.lookAt(eb.end); m.scale.set(r * fl * grow, r * fl * grow, len); }
    }
    this.eyeGlowM.opacity = 0.45 * fl;
    if (Math.random() < 0.8) this.fx.spark.emit(t2.copy(eyes[0]).lerp(eb.end, Math.random()), t3.set((Math.random() - .5) * 3, (Math.random() - .5) * 3, (Math.random() - .5) * 3), 0.25, this.cGold0, this.cGold1);
  }
  // roar beam: three nested shader cylinders from the mouth (orange flame / yellow / white-hot core) + a thin stream of embers along it
  updateRoarCone(eb) {
    const from = this.beamOrigin(eb.owner, t1.clone()), dir = eb.dir, grow = Math.min(1, eb.t / 0.06);
    const len = Math.max(1, eb.len + (eb.hit === 'enemy' ? 1.2 : 0.2)), fl = 0.88 + 0.12 * Math.sin(this.t * 70) + 0.08 * Math.random();
    const look = t2.copy(from).add(dir);
    this.roarCones.forEach((m, i) => {
      m.position.copy(from); m.lookAt(look);
      const u = m.material.uniforms; u.t.value = this.t + i * 3.7; u.len.value = len;
      u.rad.value = ROAR.rad * [1, 0.5, 0.2][i] * grow * (i === 2 ? fl : 0.92 + 0.08 * fl); u.op.value = [0.8, 0.85, 1][i] * (0.9 + 0.1 * fl);
    });
    const up = Math.abs(dir.y) > 0.9 ? V(1, 0, 0) : V(0, 1, 0), sx = t3.crossVectors(dir, up).normalize(), sy = t4.crossVectors(sx, dir).normalize();
    const n = Math.min(26, 6 + Math.floor(len * 0.5)); // embers streaming off the beam (cheap: capped, shorter beams get fewer)
    for (let i = 0; i < n; i++) {
      const s = Math.random() * len, r = ROAR.rad * 0.9 * Math.sqrt(Math.random()), a = Math.random() * 6.283;
      const p = V().copy(from).addScaledVector(dir, s).addScaledVector(sx, Math.cos(a) * r).addScaledVector(sy, Math.sin(a) * r);
      this.fx.fire.emit(p, V().copy(dir).multiplyScalar(14 + Math.random() * 22).addScaledVector(sx, Math.cos(a) * 3).addScaledVector(sy, Math.sin(a) * 3 + 1.5), 0.12 + Math.random() * 0.2, this.cFire0, this.cFire1);
    }
  }
  // ---------- ranged ----------
  fireBlast(a, b) {
    const from = this.handPos(a, V()).addScaledVector(a.aim, 0.3);
    // re-aim from the hand toward the target if it is still in the cone
    const to = this.chest(b, V()).sub(from); const d = to.length(); to.normalize();
    const dir = (!b.ko && to.dot(a.aim) > 0.85 && d < 250) ? to : a.aim.clone();
    if (a.def.style === 'fire') {
      this.projectiles.push({ pos: from.clone(), vel: dir.clone().multiplyScalar(130), life: 1.8, owner: a, r: 1.6 });
      for (let i = 0; i < 40; i++) { const v = t4.copy(dir).multiplyScalar(10 + Math.random() * 40).add(t1.set((Math.random() - .5) * 10, (Math.random() - .5) * 10, (Math.random() - .5) * 10)); this.fx.fire.emit(from, v, 0.2 + Math.random() * 0.25, this.cFire0, this.cFire1); }
      this.fx.flash(from, 0xff7020, 25, 0.2);
    } else this.fireRay(a, b, from, dir);
  }
  fireRay(a, b, from, dir) {
    // march the ray: stop at the first building or the opponent
    let len = 260, hit = null;
    const cb = this.chest(b, t2);
    const tc = clamp(t1.copy(cb).sub(from).dot(dir), 0, 260);
    const closest = t3.copy(from).addScaledVector(dir, tc);
    const hitEnemy = !b.ko && closest.distanceTo(cb) < 1.5;
    for (let s = 0; s < 260; s += 1.5) {
      const p = t4.copy(from).addScaledVector(dir, s);
      if (p.y < 0) { len = s; hit = { type: 'ground', p: p.clone() }; break; }
      if (this.city.heightAt(p.x, p.z) > p.y) { len = s; hit = { type: 'wall', p: p.clone() }; break; }
    }
    if (hitEnemy && tc < len) { len = tc; hit = { type: 'enemy', p: cb.clone() }; }
    this.beam = { from: from.clone(), dir: dir.clone(), len, t: 0, dur: 0.42, owner: a };
    if (hit) {
      this.burst(hit.p, a, 50, 14); this.fx.flash(hit.p, 0xfff0c0, 50, 0.35);
      if (hit.type === 'enemy') { const rayDmg = this.damage(b, 11, a, 'ray'); this.knockback(b, dir, 34, 0, false, 6, rayDmg > 0 ? a : null); this.shakeNear(hit.p, 0.2); }
      else if (hit.type === 'wall') { const w = this.wallHit(hit.p.clone().addScaledVector(dir, 0.6), 0.1); this.fx.impact(hit.p, w ? w.normal : dir.clone().negate(), 0.35, true); }
    }
  }
  updateBeam(dt) {
    const bm = this.beam;
    if (!bm) { this.beamCore.visible = this.beamGlow.visible = false; return; }
    bm.t += dt; if (bm.t > bm.dur) { this.beam = null; this.beamCore.visible = this.beamGlow.visible = false; return; }
    // the beam stays locked to the hand
    const from = this.handPos(bm.owner, t1).addScaledVector(bm.dir, 0.25);
    const k = 1 - bm.t / bm.dur, w = Math.sin(Math.min(1, bm.t / 0.05) * Math.PI / 2) * (0.35 + 0.65 * k);
    for (const [m, r] of [[this.beamCore, 0.11], [this.beamGlow, 0.42]]) {
      m.visible = true; m.position.copy(from); m.lookAt(t2.copy(from).add(bm.dir)); m.scale.set(r * w, r * w, bm.len);
    }
    this.beamGlow.material.opacity = 0.5 * k;
    if (Math.random() < 0.7) this.fx.spark.emit(t2.copy(from).addScaledVector(bm.dir, Math.random() * bm.len), t3.set((Math.random() - .5) * 4, (Math.random() - .5) * 4, (Math.random() - .5) * 4), 0.3, this.cGold0, this.cGold1);
  }
  updateProjectiles(dt, heroes) {
    this.projectiles = this.projectiles.filter(p => {
      p.life -= dt; const prev = t1.copy(p.pos); p.pos.addScaledVector(p.vel, dt);
      // flame trail
      for (let i = 0; i < 14; i++) { const q = t2.copy(prev).lerp(p.pos, Math.random()); this.fx.fire.emit(q, t3.set((Math.random() - .5) * 6, (Math.random() - .5) * 6, (Math.random() - .5) * 6).addScaledVector(p.vel, 0.08), 0.18 + Math.random() * 0.25, this.cFire0, this.cFire1); }
      if (this.fx.lightT <= 0.05) { this.fx.light.position.copy(p.pos); this.fx.light.color.setHex(0xff6a20); this.fx.light.intensity = 300; this.fx.lightT = 0.06; this.fx.lightDur = 0.06; }
      for (const h of heroes) {
        if (h === p.owner || h.ko) continue;
        const c = this.chest(h, t3); const seg = t4.copy(p.pos).sub(prev); const L = seg.length(); seg.divideScalar(L || 1);
        const tt = clamp(t2.copy(c).sub(prev).dot(seg), 0, L); const closest = t2.copy(prev).addScaledVector(seg, tt);
        if (closest.distanceTo(c) < p.r) {
          const fireDmg = this.damage(h, 10, p.owner, 'fire');
          this.knockback(h, p.vel.clone().normalize(), 36, 0, false, 6, fireDmg > 0 ? p.owner : null);
          this.explode(closest, 1); this.shakeNear(closest, 0.25); return false;
        }
      }
      if (p.pos.y < 0 || this.city.heightAt(p.pos.x, p.pos.z) > p.pos.y) {
        const w = this.wallHit(p.pos, 0.1); const n = w ? w.normal : surfaceNormalAt(this.city, p.pos.clone().setY(this.city.groundAt ? this.city.groundAt(p.pos.x, p.pos.z) : p.pos.y));
        if (p.pos.y >= 0) this.fx.impact(p.pos.clone().addScaledVector(p.vel, -0.01), n, 0.4, true);
        this.explode(p.pos, 0.8); return false;
      }
      return p.life > 0;
    });
  }
  explode(p, s) {
    for (let i = 0; i < 70 * s; i++) this.fx.fire.emit(p, t4.set((Math.random() - .5) * 30, (Math.random() - .3) * 30, (Math.random() - .5) * 30), 0.3 + Math.random() * 0.4, this.cFire0, this.cFire1);
    this.fx.flash(p, 0xff6a20, 60 * s, 0.35);
  }

  // ---------- procedural ragdoll ----------
  ragdollStep(dt, h) {
    const rd = h.ragdoll;
    if (rd.headbuttHold) { rd.headbuttHold = false; return; } // one rendered frame of headbutt contact
    rd.t += dt;
    const r = 0.45 * h.def.height / 1.83;
    const fallSpd = Math.max(0, -h.vel.y);
    const gEff = fallSpd > MOMENTUM.fallBoostStart
      ? GRAV + (MOMENTUM.fallGravMax - GRAV) * clamp((fallSpd - MOMENTUM.fallBoostStart) / 40, 0, 1)
      : GRAV;
    h.vel.y -= gEff * dt;
    if (h.vel.y < -MOMENTUM.maxSpeed) h.vel.y = -MOMENTUM.maxSpeed;
    const hDrag = Math.exp(-dt * 0.10);
    h.vel.x *= hDrag; h.vel.z *= hDrag;
    if (h.vel.y > 0) h.vel.y *= hDrag;
    const steps = Math.max(1, Math.ceil(h.vel.length() * dt / 0.6));
    let onGround = false;
    for (let i = 0; i < steps; i++) {
      h.pos.addScaledVector(h.vel, dt / steps);
      const pre = t1.copy(h.vel), before = t2.copy(h.pos);
      const floor = this.city.collide(h.pos, h.vel, r); rd.floor = floor;
      // bounce off walls; impact damage from speed into the wall (momentum)
      const dx = h.pos.x - before.x, dz = h.pos.z - before.z, pd = Math.hypot(dx, dz);
      if (pd > 1e-4) {
        const n = t3.set(dx / pd, 0, dz / pd), into = -pre.dot(n);
        if (into > 0) {
          h.vel.copy(pre).addScaledVector(n, into * 1.4); // restitution 0.4
          h.vel.multiplyScalar(0.7); rd.av.multiplyScalar(-0.7).add(t4.set(Math.random() - .5, Math.random() - .5, Math.random() - .5).multiplyScalar(6));
          const hp = V(h.pos.x - n.x * r, h.pos.y + 0.9, h.pos.z - n.z * r);
          let wallReentry = false;
          if (into > 16) {
            const mm = Math.max(h.momentumMul || 1, momentumMulForSpeed(into));
            const re = Math.max(h.reentry || 0, reentryForSpeed(into));
            wallReentry = re > 0.1;
            this.damage(h, 0.3 * into * mm, null, 'wall', { speed: into, momentumMul: mm, reentry: re });
            const wallFire = this.momentumFireActive(h);
            this.fx.impact(hp, n.clone(), clamp(into / 90, 0.3, 1.6), wallFire);
            h.reentry = 0; h.momentumMul = 1; h.momentumHits = 0; h.momentumFireX3 = false; this.fx.clearReentry?.(h);
            if (re > 0.1) { this.momentumImpact(hp, n.clone(), re, 0.1, wallFire); this.shakeNear(hp, 0.75 + 0.55 * re); }
            else if (wallFire) this.momentumImpact(hp, n.clone(), re, 0.1, true);
          }
          if (into > 6 && this.t - (rd.lastCrashT ?? -9) > 0.3) { // dust / debris / crater all scale with the momentum into the wall
            rd.lastCrashT = this.t; const cp = this.fx.crash(hp, n.clone(), mom(into, h), 'wall', wallReentry ? 2 : 1); if (cp) this.shakeNear(hp, this.fx.crashShake(cp));
          }
        }
      }
      if (h.pos.y <= floor) {
        h.pos.y = floor; onGround = true;
        const firstGround = rd.holdAirPose && !rd.hitGround;
        if (firstGround) {
          rd.hitGround = true;
          // Start rolling backward (head tips away from the attacker) only after touching the ground.
          const roll = clamp(rd.fullAv ? rd.fullAv.length() : 6, 5, 12);
          rd.av.set(-roll, 0, 0);
          rd.fullAv = null;
        }
        if (h.vel.y < -4) {
          const imp = -h.vel.y;
          const surfaceN = surfaceNormalAt(this.city, h.pos);
          // punched down into the ground: the ground soaks the hit (crater + a small bounce), it doesn't fling them back up
          h.vel.y = rd.punchedDown ? Math.min(imp * 0.32, 5) : imp * 0.32; rd.punchedDown = false;
          h.vel.x *= 0.75; h.vel.z *= 0.75; rd.av.multiplyScalar(0.6); rd.bounces++;
          // glancing ground hits kick the body into a roll along the slide direction
          const lv = t4.copy(h.vel).applyAxisAngle(t1.set(0, 1, 0), -h.yaw), hs = Math.hypot(lv.x, lv.z);
          if (!firstGround && hs > 3) rd.av.add(t1.set(lv.z, 0, -lv.x).multiplyScalar(0.35 / 0.45)).add(t4.set(Math.random() - .5, Math.random() - .5, Math.random() - .5).multiplyScalar(2));
          const gs = Math.hypot(imp, Math.hypot(h.vel.x, h.vel.z) * 0.3), cp = this.fx.crash(h.pos.clone(), surfaceN.clone(), mom(gs, h), 'ground', imp > 30 && Math.max(h.reentry || 0, reentryForSpeed(imp)) > 0.1 ? 2 : 1); // continuous with momentum
          if (cp) this.shakeNear(h.pos, this.fx.crashShake(cp));
          if (imp > 30) {
            const mm = Math.max(h.momentumMul || 1, momentumMulForSpeed(imp));
            const re = Math.max(h.reentry || 0, reentryForSpeed(imp));
            const groundFire = this.momentumFireActive(h);
            this.damage(h, 0.15 * imp * mm, null, 'ground', { speed: imp, momentumMul: mm, reentry: re });
            this.fx.shockwaveSurface(h.pos, surfaceN, 0xd8d0c0, (re > 0.1 ? 2 : 1) * Math.min(40, imp * 0.3));
            if (re > 0.1) { this.momentumImpact(h.pos.clone(), surfaceN.clone(), re, 0.1, groundFire); this.shakeNear(h.pos, 0.8 + 0.6 * re); }
              else if (groundFire) this.momentumImpact(h.pos.clone(), surfaceN.clone(), re, 0.1, true);
            h.reentry = 0; h.momentumMul = 1; h.momentumHits = 0; h.momentumFireX3 = false; this.fx.clearReentry?.(h);
          }
        } else {
          if (firstGround) {
            const surfaceN = surfaceNormalAt(this.city, h.pos);
            const into = -h.vel.dot(surfaceN);
            if (surfaceN.y < 0.9995 && into > 30) {
              const re = Math.max(h.reentry || 0, reentryForSpeed(into));
              this.fx.crash(h.pos.clone(), surfaceN.clone(), mom(into, h), 'ground', re > 0.1 ? 2 : 1);
              this.fx.shockwaveSurface(h.pos, surfaceN, 0xd8d0c0, (re > 0.1 ? 2 : 1) * Math.min(40, into * 0.3));
              this.momentumImpact(h.pos.clone(), surfaceN.clone(), re, 0.1, this.momentumFireActive(h));
            }
          }
          h.vel.y = 0;
        }
      }
    }
    rd.onGround = onGround;
    if (onGround) {
      h.freeFallT = 0; h.momentumFireX3 = false;
      this.fx.clearReentry?.(h);
    }
    if (onGround && Math.abs(h.vel.y) < 0.5) {
      const hs = Math.hypot(h.vel.x, h.vel.z);
      if (hs > 4) { // sliding / rolling along the ground: lower friction, spin blends toward rolling over the slide
        const f = Math.exp(-dt * 1.8); h.vel.x *= f; h.vel.z *= f;
        const lv = t4.copy(h.vel).applyAxisAngle(t1.set(0, 1, 0), -h.yaw);
        rd.av.lerp(t1.set(lv.z, 0, -lv.x).normalize().multiplyScalar(Math.min(9, hs * 0.55 / 0.45)), Math.min(1, dt * 3));
      } else { const f = Math.exp(-dt * 5); h.vel.x *= f; h.vel.z *= f; rd.av.multiplyScalar(Math.exp(-dt * 6)); }
    }
    if (rd.holdAirPose && !rd.hitGround && !h.tossHeld) {
      rd.av.set(0, 0, 0);
      rd.q.copy(rd.airQ);
    } else if ((!rd.holdAirPose || rd.hitGround) && rd.fullAv && rd.getUp <= 0 && rd.rest <= 0 && (rd.bounces > 0 || rd.t >= (rd.launchDur || 0.48))) {
      rd.av.lerp(rd.fullAv, Math.min(1, dt * (rd.bounces > 0 ? 10 : 3.5)));
      if (rd.t > (rd.launchDur || 0.48) + 0.4 || rd.bounces > 0) rd.fullAv = null;
    }
    if (rd.av.length() > 18) rd.av.setLength(18);
    rd.flail = clamp(h.vel.length() / 12 + rd.av.length() / 10, 0, 1);
    // integrate orientation (root-space angular velocity)
    const w = rd.av.length();
    if (w > 1e-3 && rd.getUp <= 0) rd.q.premultiply(new THREE.Quaternion().setFromAxisAngle(t4.copy(rd.av).divideScalar(w), w * dt));
    // when resting on the ground, settle flat (on back or front) instead of balancing on the head
    if (onGround && rd.getUp <= 0) {
      const up = t4.set(0, 1, 0).applyQuaternion(rd.q);
      if (up.y > 0.25 && h.vel.length() < 6) { const tgt = new THREE.Quaternion().setFromUnitVectors(up.clone(), t3.set(up.x, 0, up.z).normalize()).multiply(rd.q); rd.q.slerp(tgt, Math.min(1, dt * 4)); }
    }
    // get back up
    const resting = onGround && h.vel.length() < 1.2;
    if (resting) rd.rest += dt; else if (rd.getUp <= 0) rd.rest = 0;
    if (!h.ko && rd.rest > 0.6 && rd.t > (rd.down || 1.0)) { // (face slam: stays down longer)
      if (rd.getUp <= 0) rd.q0 = rd.q.clone();
      rd.getUp += dt / 0.65;
      rd.q.copy(rd.q0).slerp(new THREE.Quaternion(), Math.min(1, rd.getUp * rd.getUp * (3 - 2 * rd.getUp)));
      if (rd.getUp >= 1) {
        h.ragdoll = null; h.state = 'ground'; h.vel.set(0, 0, 0); h.knockT = 0; h.rig.body.rotation.set(0, 0, 0);
        h.landSquash = 0.85; this.fx.dustBurst(h.pos, 15, 5);
      }
    }
  }

  // ---------- AI villains ----------
  // Coordination: only one villain may be tackling / choking / leg-grabbing at a time (and never while the player is already
  // held), attack starts are staggered by VILLAIN_AI.gap, and a 'lead' villain rushes in while the other circles wider on
  // the opposite side, swapping roles every few seconds.
  grabBusy(ai) {
    const P = this.player;
    if (P && (P.grabbedBy || P.legGrabbedBy || P.slammedBy)) return true;
    return this.enemies.some(e => e !== ai && (e.grabbing || e.legGrabbing || e.action?.type === 'tackle' || e.action?.type === 'leggrab'));
  }
  isAllyAI(h) { return !!(h && this.ally === h && h !== this.player); } // the AI-controlled ally (not an enemy, not the player)
  // record that ai just started an attack: enemies are staggered by VILLAIN_AI.gap; the ally by half that (ALLY_ATK.delayMul)
  markAtk(ai) { if (this.isAllyAI(ai)) this.coord.allyLast = this.wt; else this.coord.lastAtk = this.wt; } // (a030c4a: the ally's starts don't push the enemies' gap)
  // delay constants as the AI uses them (think interval, attack gap), for the ally and for enemies
  thinkDelay(ai) { return (0.28 + Math.random() * 0.4) * (this.isEnemyThrug(ai) ? 1 / C_ENEMY_SPD.mul : 1) * (this.isAllyAI(ai) ? ALLY_ATK.delayMul : 1); }
  attackGap(ai) { return VILLAIN_AI.gap * (this.isAllyAI(ai) ? ALLY_ATK.delayMul : 1); }
  canStartAttack(ai) {
    if (this.isAllyAI(ai)) return this.wt - (this.coord.allyLast ?? -9) >= this.attackGap(ai); // the ally skips the enemies' gap / no-overlap gate (a030c4a) and keeps its own half-length gap
    if (this.wt - this.coord.lastAtk < VILLAIN_AI.gap) return false;
    // don't overlap 1.2 s telegraphs / lunges (the indicator should be readable as one attack)
    for (const e of this.enemies) {
      if (e === ai || e.ko || e.def.swat) continue;
      const a = e.action; if (!a) continue;
      if (a.warn || a.pending || a.telegraph > 0) return false;
      if (a.type === 'punch' && !a.done) return false;
      if (a.type === 'tackle' && !e.grabbing && !a.mode) return false;
    }
    return true;
  }
  aiStart(ai, type, dir) {
    if (!this.canStartAttack(ai)) return false;
    if ((type === 'tackle' || type === 'grab') && this.grabBusy(ai)) return false;
    // the ally attacks its foe (set by allyInput); prey() is the villains' target picker and can return the ally itself
    const tgt = ai === this.ally && this.allyFoe && !this.allyFoe.ko ? this.allyFoe : (this.prey(ai) || this.player);
    const ok = this.start(ai, type, dir, tgt);
    if (ok) { if (ai !== this.ally) this.coord.lastAtk = this.wt; this.coord.starts.push({ t: +this.t.toFixed(3), wt: +this.wt.toFixed(3), key: ai.key, type }); if (this.coord.starts.length > 80) this.coord.starts.shift(); }
    return ok;
  }

  // ---- Black Feud AI (Ben t293u): double sprint + street-corner steering + lightning-dash fallback ----
  // Any AI-controlled Black Feud (ally, or an enemy Black Feud if one is ever spawned). Player Black Feud untouched.
  bfAi(h) { return !!(h && h.key === 'blackFeud' && h !== this.player && h.isPlayer !== true); }
  bfSolid(x, z, r = 1.0) { const c = this.city; return c.heightAt(x, z, r) > c.groundAt(x, z) + 1.5; } // a building (pavement / kerbs are only 0.15-0.3 m)
  bfClear(ax, az, bx, bz, r = 1.0) { // straight ground line free of buildings
    const L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(L / 1.5));
    for (let i = 0; i <= n; i++) { const t = i / n; if (this.bfSolid(ax + (bx - ax) * t, az + (bz - az) * t, r)) return false; }
    return true;
  }
  bfSteerDir(h, inp, dx, dz) { // make the AI run along world direction (dx, dz)
    const c = h.aiCam; if (!c) return; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    c.flatForward.set(dx, 0, dz); c.right.set(-dz, 0, dx); c.forward.set(dx, 0, dz); c.yawFacing = Math.atan2(dx, dz);
    inp.moveX = 0; inp.moveY = 1;
  }
  bfDoubleSprint(h, inp, dt, chasing) {
    if (!chasing || h.state !== 'ground' || h.action) { h._bfSpT = 0; return; }
    if (!h.superSprint) { inp.superPressed = true; h._bfSpT = 0; return; } // first press: super sprint
    if (h.doubleSprint) { if (inp.superPressed) inp.superPressed = false; return; } // never a third press (that would stop him)
    h._bfSpT = (h._bfSpT || 0) + dt;
    inp.superPressed = h._bfSpT >= 0.15; if (inp.superPressed) h._bfSpT = 0; // second press a beat later: double sprint
  }
  bfLightningDash(h, N, tx, tz) { // lightning-burst blink onto the open street past the blocking building, toward the target
    const hx = h.pos.x, hz = h.pos.z, d0 = Math.hypot(tx - hx, tz - hz);
    let best = null;
    for (let a = 0; a < 32; a++) { const ang = a / 32 * Math.PI * 2, ux = Math.sin(ang), uz = Math.cos(ang);
      for (let rr = 8; rr <= 90; rr += 3) { const x = hx + ux * rr, z = hz + uz * rr;
        if (this.bfSolid(x, z, 1.6)) continue;
        const dt = Math.hypot(tx - x, tz - z); if (dt > d0 - 6) continue; // must get meaningfully closer
        const los = this.bfClear(x, z, tx, tz, 1.0);
        const score = dt + (los ? 0 : 25) + rr * 0.15;
        if (!best || score < best.score) best = { x, z, score, los };
      } }
    if (!best) { // wedged: take any clear spot that is closer
      for (let a = 0; a < 32 && !best; a++) { const ang = a / 32 * Math.PI * 2; for (let rr = 6; rr <= 60; rr += 3) { const x = hx + Math.sin(ang) * rr, z = hz + Math.cos(ang) * rr;
        if (!this.bfSolid(x, z, 1.6) && Math.hypot(tx - x, tz - z) < d0 - 2) { best = { x, z }; break; } } } }
    if (!best) return false;
    const from = h.pos.clone();
    h.pos.x = best.x; h.pos.z = best.z; h.pos.y = this.city.groundAt(best.x, best.z); h.state = 'ground';
    const dx = tx - best.x, dz = tz - best.z, dl = Math.hypot(dx, dz) || 1, sp = Math.max(30, Math.hypot(h.vel.x, h.vel.z));
    h.vel.set(dx / dl * sp, 0, dz / dl * sp); h.yaw = Math.atan2(dx, dz);
    // red lightning flash at both ends of the burst
    for (const p of [from, h.pos]) { this.fx.shockwave(p.clone().setY(p.y + 0.3), 0xff2018, 12); this.fx.dustBurst(p, 30, 12); }
    h.boomKick = Math.max(h.boomKick || 0, 0.4);
    h.bfDashes = (h.bfDashes || 0) + 1; N.dashes = (N.dashes || 0) + 1; N.lastDash = this.t;
    N.wp = null; N.path = []; N.stuckT = 0; N.px = null; N.noProg = false; N.bestD = Infinity; N.farT = 0; N.cool = 0.6;
    return true;
  }
  bfRoute(sx, sz, tx, tz) { // visibility graph: start, target and the street corners of nearby buildings; A*; returns waypoints after the start
    // Every edge is checked with bfClear(..., 0.8), which samples both ends, so if the start or the target itself is solid
    // no edge can leave the start / reach the target: the search would test every pair of corners (hundreds of ms) and still fail.
    if (this.bfSolid(sx, sz, 0.8) || this.bfSolid(tx, tz, 0.8)) return [];
    const M = 3.0, R = 170, nodes = [{ x: sx, z: sz }, { x: tx, z: tz }], boxes = [];
    const mx = (sx + tx) / 2, mz = (sz + tz) / 2;
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (const b of this.city.boxesNear(mx + dx * 80, mz + dz * 80)) if (!boxes.includes(b)) boxes.push(b);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) { for (const b of this.city.boxesNear(sx + dx * 80, sz + dz * 80)) if (!boxes.includes(b)) boxes.push(b); }
    for (const b of boxes) {
      if (b.top < this.city.groundAt(b.minX - 2, b.minZ - 2) + 1.5) continue; // pavement slabs are walkable
      const ccx = (b.minX + b.maxX) / 2, ccz = (b.minZ + b.maxZ) / 2;
      if (Math.hypot(ccx - mx, ccz - mz) > R) continue;
      for (const [cx, cz] of [[b.minX - M, b.minZ - M], [b.minX - M, b.maxZ + M], [b.maxX + M, b.minZ - M], [b.maxX + M, b.maxZ + M]]) {
        if (this.bfSolid(cx, cz, 0.9)) continue;
        if (nodes.some(n => Math.hypot(n.x - cx, n.z - cz) < 1.5)) continue;
        nodes.push({ x: cx, z: cz });
      }
    }
    // A* (straight-line heuristic, lazy binary heap): same shortest path as Dijkstra, but corners are expanded toward the
    // target first, so far fewer expensive bfClear line checks (hundreds of corners in dense blocks).
    const n = nodes.length, dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), done = new Uint8Array(n), f = new Float64Array(n);
    const heur = i => Math.hypot(nodes[i].x - tx, nodes[i].z - tz);
    const heap = [0];
    const before = (a, b) => f[a] < f[b];
    const push = i => { heap.push(i); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (!before(heap[k], heap[p])) break; const t = heap[p]; heap[p] = heap[k]; heap[k] = t; k = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && before(heap[l], heap[m])) m = l; if (r < heap.length && before(heap[r], heap[m])) m = r; if (m === k) break; const t = heap[m]; heap[m] = heap[k]; heap[k] = t; k = m; } } return top; };
    dist[0] = 0; f[0] = heur(0);
    let found = false;
    while (heap.length) {
      const u = pop();
      if (done[u]) continue; // stale heap entry
      if (u === 1) { found = true; break; }
      done[u] = 1;
      for (let v = 0; v < n; v++) { if (done[v] || v === u) continue;
        const w = Math.hypot(nodes[v].x - nodes[u].x, nodes[v].z - nodes[u].z); if (dist[u] + w >= dist[v]) continue;
        if (!this.bfClear(nodes[u].x, nodes[u].z, nodes[v].x, nodes[v].z, 0.8)) continue;
        dist[v] = dist[u] + w; prev[v] = u; f[v] = dist[v] + heur(v); push(v); }
    }
    if (!found) return [];
    const out = []; for (let v = 1; v !== 0 && v >= 0; v = prev[v]) out.push(nodes[v]);
    out.reverse();
    // the target is the last waypoint only when the straight line to it is clear: keep it then (a direct route), otherwise the
    // caller's line-of-sight check takes over once the last corner is reached. Popping it made a direct route look like "no route".
    if (out.length > 1 && Math.hypot(out[out.length - 1].x - tx, out[out.length - 1].z - tz) < 0.01) out.pop();
    return out;
  }
  bfNavigate(dt, h, inp, target) {
    if (!this.bfAi(h) || !target || !inp) return inp;
    const N = h._bfNav || (h._bfNav = { wp: null, path: [], pathT: -9, stuckT: 0, progT: 0, px: null, pz: null, bestD: Infinity, cool: 0, side: 0 });
    N.cool = Math.max(0, (N.cool || 0) - dt);
    const hx = h.pos.x, hz = h.pos.z, tx = target.pos.x, tz = target.pos.z, D = Math.hypot(tx - hx, tz - hz);
    const moving = (inp.moveY || 0) > 0.2 && h.state === 'ground' && !h.action;
    const grounded = h.state === 'ground';
    this.bfDoubleSprint(h, inp, dt, moving && D > 14);
    if (!grounded || h.action || h.ko) { N.wp = null; return inp; }
    const los = this.bfClear(hx, hz, tx, tz, 1.0);
    if (los || D < 6) { N.wp = null; N.stuckT = 0; N.px = null; N.noProg = false; N.bestD = Infinity; N.farT = 0; N.side = 0; return inp; }
    if (!moving && Math.hypot(h.vel.x, h.vel.z) < 3) { N.stuckT = 0; return inp; } // standing / fighting: not stuck
    // blocked: shortest way round the buildings over a visibility graph of street corners
    let wp = N.wp;
    if (wp && Math.hypot(wp.x - hx, wp.z - hz) < 2.5) { N.path.shift(); wp = N.wp = N.path[0] || null; }
    if (wp && (!this.bfClear(hx, hz, wp.x, wp.z, 0.7) || this.t - N.pathT > 1.0 || Math.hypot(tx - N.tx, tz - N.tz) > 12)) wp = null;
    if (!wp && N.fb && this.t - N.pathT < 0.5 && Math.hypot(tx - N.tx, tz - N.tz) <= 12) { // last search found no route: keep sliding sideways briefly instead of searching again
      const fx = (tx - hx) / (D || 1), fz = (tz - hz) / (D || 1), sd = N.side || 1;
      wp = N.wp = N.fb = { x: hx + fx * 4 - fz * sd * 12, z: hz + fz * 4 + fx * sd * 12 };
    }
    if (!wp) {
      N.path = this.bfRoute(hx, hz, tx, tz); N.pathT = this.t; N.tx = tx; N.tz = tz;
      wp = N.wp = N.path[0] || null;
      N.fb = null;
      if (!wp) { // no route found: slide sideways along whichever side is clearer
        const fx = (tx - hx) / (D || 1), fz = (tz - hz) / (D || 1);
        const sideClear = (sd) => { let k = 0; for (let q = 2; q <= 16; q += 2) { if (this.bfSolid(hx - fz * sd * q, hz + fx * sd * q, 1.0)) break; k = q; } return k; };
        if (!N.side) N.side = sideClear(1) >= sideClear(-1) ? 1 : -1;
        wp = N.wp = N.fb = { x: hx + fx * 4 - fz * N.side * 12, z: hz + fz * 4 + fx * N.side * 12 }; // remembered, so a failed search is not rebuilt every frame
      }
    }
    this.bfSteerDir(h, inp, wp.x - hx, wp.z - hz);
    h.bfSteered = (h.bfSteered || 0) + 1;
    // stuck check: progress toward the target (straight-line distance) over ~1 s while blocked
    // net displacement over a 1 s window: running round a corner covers far more than 12 m/s, jittering on the spot does not
    if (N.px === null || N.px === undefined) { N.px = hx; N.pz = hz; N.winT = 0; }
    N.winT += dt;
    if (N.winT >= 1.0) { N.noProg = Math.hypot(hx - N.px, hz - N.pz) < 12; N.px = hx; N.pz = hz; N.winT = 0; if (N.noProg) N.stuckT = 1.0; else N.stuckT = 0; }
    // or circling without getting closer: straight-line distance to the target not improved for ~2 s while blocked
    N.farT = (N.farT || 0) + dt;
    if (D < N.bestD - 3) { N.bestD = D; N.farT = 0; }
    const hs = Math.hypot(h.vel.x, h.vel.z);
    if (hs < 4) N.slowT = (N.slowT || 0) + dt; else N.slowT = 0; // wedged against a wall
    if (N.cool <= 0 && (N.stuckT >= 1.0 || N.slowT >= 0.8 || N.farT >= 2.0)) this.bfLightningDash(h, N, tx, tz);
    return inp;
  }

  // the target is flying / running away from `a` (its velocity points away from a): used for the pursuit tweaks (PURSUIT)
  fleeing(a, v) {
    const sp = v.vel.length(); if (sp < PURSUIT.fleeMin || this.pursuitOff || v.ragdoll || v.knockT > 0 || v.grabbedBy || v.legGrabbedBy || v.slammedBy) return false; // (thrown / knocked back isn't fleeing) // (pursuitOff: tests compare with the old chase)
    const dx = v.pos.x - a.pos.x, dy = v.pos.y - a.pos.y, dz = v.pos.z - a.pos.z, dl = Math.hypot(dx, dy, dz) || 1;
    return (v.vel.x * dx + v.vel.y * dy + v.vel.z * dz) / (sp * dl) > PURSUIT.fleeDot;
  }
  aiInput(dt, ai, player) {
    if (ai.def.swat) return this.swatInput(dt, ai, player);
    const B = this.brainOf(ai); B.t += dt;
    const gf = ai.groundOnly = !!(this.player?.def?.noFly && ai !== this.player && ai !== this.ally && this.enemies.includes(ai)); // while the PLAYER is Black Feud (no flight) every enemy fights on the ground: it sprints (run_sprint) to chase / reposition
    const inp = { moveX: 0, moveY: 0, jump: false, jumpPressed: false, jumpReleased: false, boost: 0, descend: 0, cancelPressed: false };
    B.legCd -= dt;
    // roles: one villain leads (rushes), the other supports (circles wide); swap every few seconds or when one is down
    const C = this.coord, alive = this.alive();
    if (ai === this.enemies[0]) { C.leadT -= dt; if (C.leadT <= 0) { C.lead = (C.lead + 1) % Math.max(1, this.enemies.length); C.leadT = VILLAIN_AI.lead0 + Math.random() * (VILLAIN_AI.lead1 - VILLAIN_AI.lead0); } }
    const isAlly = this.isAllyAI(ai); // the ally is always the lead: it rushes in instead of circling wide at supportDist like a second villain
    const lead = isAlly || alive.length < 2 || this.enemies[C.lead] === ai || this.enemies[C.lead]?.ko;
    const c = ai.aiCam;
    if (ai.grabbing || ai.legGrabbing) { c.yawFacing = ai.yaw; return inp; } // holding someone: the choke / swing logic decides
    if (ai.ko || ai.ragdoll || ai.grabbedBy || ai.legGrabbedBy || this.aiOff) return inp;
    if (ai.action && (ai.action.pending || ai.action.telegraph > 0 || (ai.action.warn && !ai.action.mode))) {
      // wind-up: face the player, hold still so the 1.2 s warning is readable
      const me0 = this.chest(ai, t1), tgt0 = this.chest(player, t2), to0 = tgt0.sub(me0); const d0 = to0.length() || 1; to0.divideScalar(d0);
      if (!ai.action.dodged) ai.aim.copy(to0);
      const flat0 = V(ai.aim.x, 0, ai.aim.z); if (flat0.lengthSq() > 1e-6) { flat0.normalize(); c.flatForward.copy(flat0); c.right.set(-flat0.z, 0, flat0.x); c.yawFacing = Math.atan2(flat0.x, flat0.z); c.forward.copy(ai.aim); }
      return inp;
    }
    const me = this.chest(ai, V()), tgt = this.chest(player, V());
    const to = tgt.clone().sub(me); const dRaw = to.length(); const dir = to.clone().divideScalar(dRaw || 1);
    const d = this.aiReachDist(ai, player, dRaw); // attack ranges from the combat-height floor (movement still uses the real gap)
    // pursuit: the player is getting away -> cruise bonus (ramped, not while they super-speed) + steer at the intercept point
    const flee = !player.ko && this.fleeing(ai, player) && !this.aiOff; B.flee = flee;
    ai.chaseMul = (ai.chaseMul || 1) + ((flee && !player.superSpeed ? PURSUIT.bonus : 1) - (ai.chaseMul || 1)) * Math.min(1, dt * 3);
    if (Math.abs(ai.chaseMul - 1) < 1e-3) ai.chaseMul = 1;
    let chase = tgt; // intercept point (where the fleeing player will be when we close the gap)
    if (flee) { const close = Math.max(8, ai.vel.length() - player.vel.dot(dir) * 0.5);
      chase = tgt.clone().addScaledVector(player.vel, Math.min(PURSUIT.leadMax, PURSUIT.lead * d / close)); }
    const flat = V(to.x, 0, to.z); const fd = flat.length(); if (fd > 1e-3) flat.divideScalar(fd); else flat.set(Math.sin(ai.yaw), 0, Math.cos(ai.yaw));
    c.flatForward.copy(flat); c.right.set(-flat.z, 0, flat.x); c.yawFacing = Math.atan2(flat.x, flat.z);
    if (player.ko) { // idle: back off a little and hover/stand
      c.forward.copy(flat); inp.moveY = d < 25 ? -0.5 : 0; return inp;
    }
    // flight decisions: follow the player into the air, land when they land
    const playerAir = player.state !== 'ground' || player.pos.y > 4;
    // Black Feud chase (Ben t299u): an ally / enemy fighting Black Feud comes down to the street and runs him down with super sprint
    // (Black Feud never flies, so he counts as grounded whenever he is near the street, even just knocked / jumping into 'air')
    const bfT = player.key === 'blackFeud' && ai.key !== 'blackFeud' && !ai.def.noFly && !ai.def.swat;
    const bfGround = bfT && (player.state === 'ground' || !!player.ragdoll || player.pos.y - this.city.groundAt(player.pos.x, player.pos.z) < 3.5);
    B.bfChase = bfGround;
    if (bfGround) { B.flyHold = 0; ai.groundOnly = true; } // fight him on foot: grab lunges / neck carries run along the ground (no flying tackle)
    if (gf || bfGround) B.flyHold = 0; // Black Feud is the player: enemies stay on the ground (the descend line below lands any that are still up); same when chasing Black Feud on the street
    else if (playerAir || fd > 70 || (this.city.heightAt(ai.pos.x + flat.x * 8, ai.pos.z + flat.z * 8) > ai.pos.y + 1 && fd > 12)) B.flyHold = 2.5; else B.flyHold -= dt;
    if (B.flyHold > 0 && ai.state === 'ground' && !ai.action) ai.forceFly();
    if (B.flyHold <= 0 && ai.state === 'fly') { inp.descend = 1; }
    if (bfGround && ai.state === 'fly') inp.descend = 1;
    // keep fighting distance: the lead approaches / rushes, the support circles wider on its own side
    B.strafeT -= dt; if (B.strafeT < 0) { B.strafe = (Math.random() < 0.7 ? 1 : -1) * (B.i % 2 ? -1 : 1); B.strafeT = 1.5 + Math.random() * 2; }
    B.think -= dt;
    const busy = this.grabBusy(ai), holdOff = !isAlly && busy; // (an enemy grabbing doesn't slow the ally's approach or decisions; attack starts still check grabBusy)
    const ideal = !lead || holdOff ? VILLAIN_AI.supportDist : B.mode === 'rush' || flee ? 2.2 : 16; // a fleeing player: the lead closes right in
    let fwd = d > ideal + 4 ? 1 : d < ideal - 4 ? -0.7 : 0;
    let side = (B.mode === 'rush' || flee) && lead ? 0 : B.strafe * (d < 40 ? 0.8 : 0.2);
    // keep apart from the other villain (no stacking on the same spot)
    for (const o of this.enemies) { if (o === ai || o.ko) continue; const sep = t1.copy(ai.pos).sub(o.pos); const sd = sep.length();
      if (sd < VILLAIN_AI.sep && sd > 1e-3) side += clamp(sep.dot(c.right) / sd, -1, 1) * (1 - sd / VILLAIN_AI.sep) * 1.5; }
    side = clamp(side, -1, 1);
    if (ai.state === 'fly') { // 3D steering toward an offset point near the player
      const off = t2.copy(c.right).multiplyScalar(lead ? 0 : (B.i % 2 ? -1 : 1) * ideal * 0.6 * (1 + 0.5 * Math.floor(B.i / 2))); // (3+ enemies: further slots take wider rings)
      const goal = chase.clone().addScaledVector(dir, -ideal).add(off); goal.y = Math.max(goal.y, playerAir ? tgt.y : 1.5);
      // 3D separation: flying enemies close together (within ~1.6x the ground spacing) push apart so five don't stack on one point
      for (const o of this.enemies) { if (o === ai || o.ko || o.disposed) continue; const sv = t3.copy(me).sub(this.chest(o, t4)), sl = sv.length(), R = VILLAIN_AI.sep * 1.6;
        if (sl < R) { if (sl > 1e-3) sv.divideScalar(sl); else sv.set(c.right.x, 0.2, c.right.z); goal.addScaledVector(sv, (1 - sl / R) * R * 1.4); } }
      const g = goal.sub(me); const gl = g.length(); c.forward.copy(gl > 1e-3 ? g.divideScalar(gl) : dir);
      fwd = clamp(gl / 6, 0, 1); inp.boost = (flee ? d : gl) > 90 ? 1 : 0; // (the intercept point runs far ahead: boost on the real gap)
      if (B.flyHold <= 0) { inp.descend = 1; fwd *= 0.5; }
    } else { if (flee) { const cf = t2.set(chase.x - me.x, 0, chase.z - me.z); if (cf.lengthSq() > 1e-4) c.forward.copy(cf.normalize()); else c.forward.copy(flat); } else c.forward.copy(flat); inp.boost = (gf ? d > 7 : d > 30) ? 1 : 0; if (!gf && !ai.superSprint && fd > 60 && !ai.action && Math.random() < dt * 0.8) inp.superPressed = true; } // villains super-sprint too
    inp.moveY = fwd; inp.moveX = side;
    if (bfT && !bfGround && ai.state === 'fly' && d > BF_CHASE.boostD) inp.boost = 1; // Black Feud off the ground (knocked up): full flight boost
    if (bfGround && ai.state === 'ground' && !ai.action && !(ai.landT > 0) && !ai.superSprint && fd > BF_CHASE.startD && inp.moveY > 0.05) inp.superPressed = true; // grounded super sprint to keep up with him
    // dodge when the player attacks nearby
    const pa = player.action;
    if (pa && pa.t < 0.12 && !B.dodged && d < 35 && ai.cd.dodge <= 0 && Math.random() < 0.45) {
      B.dodged = true; ai.cd.dodge = 2.5; B.dodgeT = B.t;
      const sd = c.right.clone().multiplyScalar(B.strafe * (ai.state === 'fly' ? 45 : 28)); ai.vel.add(sd); if (ai.state === 'ground') { ai.vel.y = 9; ai.state = 'air'; }
      this.fx.dustBurst(ai.pos, 12, 6);
    }
    if (!pa) B.dodged = false;
    // leg grab: close in, the player streaking past, or straight after a dodge (one grabber at a time)
    const pFree = !player.ko && !player.ragdoll && !player.grabbedBy && !player.legGrabbedBy && !player.grabbing && player.action?.type !== 'counter' && !(player.invulnT > 0);
    if (B.legCd <= 0 && pFree && this.canAct(ai) && !this.legOff && !busy && this.canStartAttack(ai)) {
      const pv = player.vel.length(), passing = d < LEG.passRange && pv > LEG.passSpeed && !flee, close = d < LEG.range, afterDodge = B.t - B.dodgeT < 0.8 && d < LEG.passRange;
      const behind = flee && d < PURSUIT.behindR; // catching up from behind: longer reach, better odds
      if (close || passing || afterDodge || behind) {
        const ch = afterDodge ? LEG.dodgeChance : passing ? LEG.passChance : behind ? PURSUIT.behindChance : LEG.chance;
        if (this.forceLegGrab || Math.random() < ch) { this.legGrab(ai, player); this.markAtk(ai); C.starts.push({ t: +this.t.toFixed(3), key: ai.key, type: 'leggrab' }); return inp; }
        B.legCd = (this.isEnemyThrug(ai) ? 0.6 : 1.2) * (this.isAllyAI(ai) ? ALLY_ATK.delayMul : 1); // missed the roll: try again a bit later (enemy Thrug: 2x attack speed)
      }
    }
    if (B.think <= 0 && this.canAct(ai) && !player.ragdoll && !(busy && !lead)) {
      B.think = this.thinkDelay(ai); // enemy Thrug decides 2x as often; the ally twice as often as an enemy
      if (ai.def.tornado && (!ai.playable || this.isAllyAI(ai)) && (ai.cd.tornado || 0) <= 0 && d <= TORNADO.galeR + 10 && (this.forceTornado || Math.random() < TORNADO.chance) && (this.isAllyAI(ai) || this.enemies.length < 2 || (this.canStartAttack(ai) && !busy && !this.enemies.some(e => e !== ai && !e.ko && e.action?.type === 'tornado')))) { // (several Thrugs: one telegraph / one hold on the player at a time)
        if (this.startTornado(ai, player)) { this.markAtk(ai); return inp; }
      }
      if (ai._tigerFoe && (ai.cd.tornado || 0) <= 0 && d <= FOE_BEAM.range && !(player.grabbedBy || player.legGrabbedBy) && (this.forceFoeBeam || Math.random() < TORNADO.chance) && (this.enemies.length < 2 || (this.canStartAttack(ai) && !busy && !this.enemies.some(e => e !== ai && !e.ko && e.action?.type === 'blast')))) { // enemy Temper Tiger: his fire beam is the special in Thrug's tornado slot (same chance, cooldown, one-at-a-time rule)
        if (this.start(ai, 'blast', dir, player)) { ai.cd.tornado = TORNADO.cd; this.markAtk(ai); C.starts.push({ t: +this.t.toFixed(3), wt: +this.wt.toFixed(3), key: ai.key, type: 'blast' }); if (C.starts.length > 80) C.starts.shift(); B.mode = 'circle'; return inp; }
      }
      const beamAlly = this.isBeamAlly(ai) && !ai._tigerFoe; // (the enemy Tiger uses the plain villain mix like Thrug: 25% grab / 50% punch / 25% tackle)
      let type = beamAlly ? this.chooseAllyAttack() : this.chooseAttack();
      if (ai.def.noSpecial && type === 'blast') type = 'punch'; // Nolan (AI ally): never tries a special move
      // Ally Tiger / Centurion RT special: same start() / beam path as the player, aimed at the chased foe.
      if (type === 'blast') {
        const range = ai._tigerFoe ? FOE_BEAM.range : ai.def.style === 'fire' ? ROAR.range : EYE.range;
        const pBusy = player.grabbedBy || player.legGrabbedBy;
        if ((ai.cd.blast || 0) <= 0 && !pBusy && d <= range && this.canStartAttack(ai)) {
          if (this.start(ai, 'blast', dir, player)) {
            this.markAtk(ai); C.starts.push({ t: +this.t.toFixed(3), wt: +this.wt.toFixed(3), key: ai.key, type: 'blast' });
            if (C.starts.length > 80) C.starts.shift();
            B.mode = 'circle'; return inp;
          }
        }
        type = 'punch'; // special on cooldown or out of range: punch instead
      }
      // Against Villain C, a 'grab' (or a grab from below / behind) is the leg-grab variant so he can use his spin break.
      const behind = dir.dot(V(Math.sin(player.yaw), 0, Math.cos(player.yaw))) > 0.35;
      const below = ai.pos.y + 0.8 < player.pos.y;
      if ((type === 'grab' || behind || below) && player.def.tornado && pFree && !busy && this.canStartAttack(ai) && d < LEG.passRange + 2) {
        this.legGrab(ai, player); this.markAtk(ai); C.starts.push({ t: +this.t.toFixed(3), key: ai.key, type: 'leggrab' }); return inp;
      }
      const range = type === 'punch' ? VILLAIN_ATK.punchRange : type === 'grab' ? VILLAIN_ATK.grabRange : VILLAIN_ATK.tackleRange;
      const minR = type === 'punch' ? VILLAIN_ATK.punchMin : type === 'grab' ? VILLAIN_ATK.grabMin : VILLAIN_ATK.tackleMin;
      const cdOk = type === 'punch' ? ai.cd.punch <= 0 : ai.cd.tackle <= 0;
      const pBusy = player.grabbedBy || player.legGrabbedBy;
      if (cdOk && !pBusy && d <= range && d >= minR * 0.25) {
        if (this.aiStart(ai, type, dir)) B.mode = 'circle';
      } else if (Math.random() > 0.82) B.mode = B.mode === 'rush' ? 'circle' : 'rush';
      // (villains have no beams / roar; Tiger / Centurion allies already handled blast above)
    }
    if (this.bfAi(ai) && ai !== this.ally) this.bfNavigate(dt, ai, inp, player); // enemy Black Feud (if spawned): double sprint + corner steering
    return inp;
  }

  // ---------- SWAT grunts ----------
  swatLevel(h) { if (h.def.swat && h.aim.y > 0.2) { h.aim.y = 0.2; h.aim.normalize(); } } // punches stay level: he never hops up at you
  swatPunchers() { let n = 0; for (const e of this.enemies) if (e.def.swat && !e.ko && e.action?.type === 'punch' && !e.action.done) n++; return n; }
  // AI: run at the target on foot, stop at arm's length, throw short punches (a few at a time). No flight, grabs, tackles, specials.
  swatInput(dt, ai, player) {
    const B = this.brainOf(ai); B.t += dt;
    const inp = { moveX: 0, moveY: 0, jump: false, jumpPressed: false, jumpReleased: false, boost: 0, descend: 0, cancelPressed: false };
    const c = ai.aiCam;
    if (ai.ko || ai.ragdoll || ai.grabbedBy || ai.legGrabbedBy || ai.grabbing || ai.legGrabbing || this.aiOff) return inp;
    if (ai.state === 'fly') ai.state = 'air'; // never flies: anything that lifts him just drops him
    const me = this.chest(ai, V()), tgt = this.chest(player, V()), to = tgt.sub(me), d = to.length();
    const flat = V(to.x, 0, to.z), fd = flat.length(); if (fd > 1e-3) flat.divideScalar(fd); else flat.set(Math.sin(ai.yaw), 0, Math.cos(ai.yaw));
    c.flatForward.copy(flat); c.right.set(-flat.z, 0, flat.x); c.yawFacing = Math.atan2(flat.x, flat.z); c.forward.copy(flat);
    if (ai.action && (ai.action.pending || ai.action.telegraph > 0)) { if (!ai.action.dodged) ai.aim.copy(to.divideScalar(d || 1)); this.swatLevel(ai); return inp; } // wind-up: face the target, hold still
    if (ai.state !== 'ground' || player.ko) return inp;
    inp.moveY = fd > SWAT.stand ? 1 : 0; inp.boost = fd > 45 ? 1 : 0; // human run, a faster sprint across the map
    B.strafeT -= dt; if (B.strafeT < 0) { B.strafe = Math.random() < 0.5 ? 1 : -1; B.strafeT = 1.2 + Math.random() * 2; }
    let side = fd < 14 ? B.strafe * 0.35 : 0;
    for (const o of this.enemies) { // spread out round the target instead of stacking on one spot
      if (o === ai || o.ko || !o.def.swat) continue;
      const dx = ai.pos.x - o.pos.x, dz = ai.pos.z - o.pos.z, sd = Math.hypot(dx, dz);
      if (sd < SWAT.sep && sd > 1e-3) side += clamp((dx * c.right.x + dz * c.right.z) / sd + (Math.random() - 0.5) * 0.4, -1, 1) * (1 - sd / SWAT.sep) * 1.5;
    }
    // stuck on a building / corner while still far from the target: sidestep along it for a moment
    B.pT = (B.pT || 0) + dt;
    if (B.pT > 0.6) { const moved = Math.hypot(ai.pos.x - (B.px ?? ai.pos.x), ai.pos.z - (B.pz ?? ai.pos.z)); B.px = ai.pos.x; B.pz = ai.pos.z; B.pT = 0;
      if (inp.moveY > 0 && fd > 6 && moved < 1.2) { B.detour = B.strafe || 1; B.detourT = 1.1; } }
    if ((B.detourT || 0) > 0) { B.detourT -= dt; side = B.detour; inp.moveY = 0.5; }
    inp.moveX = clamp(side, -1, 1);
    const wl = Math.hypot(inp.moveX, inp.moveY); if (wl > 1) { inp.moveX /= wl; inp.moveY /= wl; } // (a diagonal must not out-run the straight line)
    B.think -= dt;
    if (B.think <= 0 && d <= SWAT.reach + 0.6) {
      B.think = SWAT.think0 + Math.random() * (SWAT.think1 - SWAT.think0);
      if (this.canAct(ai) && ai.cd.punch <= 0 && !player.grabbedBy && !player.legGrabbedBy && Math.random() < SWAT.chance
        && this.swatPunchers() < SWAT.maxPunchers && this.wt - (this.coord.swatLast ?? -9) >= SWAT.gap) {
        if (this.start(ai, 'punch', to.divideScalar(d || 1), player)) this.coord.swatLast = this.wt;
      }
    }
    return inp;
  }
  // a SWAT punch connecting: no damage (damage() refuses it), no stagger, just a small shove and a thud
  swatHit(a, b, to, cb) {
    this.damage(b, 0, a, 'punch');
    b.vel.x += to.x * SWAT.shove; b.vel.z += to.z * SWAT.shove;
    b.triggerHitReact?.(to, 0.45, false);
    this.punchSfx(0.25, a, b);
    this.burst(cb.clone().addScaledVector(to, -0.4), a, 8, 5);
    return 1;
  }
  // killed SWAT: a bigger, longer blood burst from the chest, away from the attacker (Ben t200u: more blood). effects.swatBlood uses
  // its own fixed particle pool (no growth, one draw call) + a bigger ground stain, cheap enough for 8 dying at once on Xbox.
  swatBlood(h, att) {
    const dir = V(0, 0.6, 0); if (att && att !== h) { dir.x = h.pos.x - att.pos.x; dir.z = h.pos.z - att.pos.z; dir.y = 0; if (dir.lengthSq() > 1e-4) dir.normalize(); dir.y = 0.6; }
    const c = this.chest(h, V());
    if (this.fx.swatBlood) this.fx.swatBlood(c, dir); else this.fx.blood?.(c, dir);
  }

  // Villain / ally focus: villains sometimes peel off onto the ally (hysteresis so they don't flicker).
  prey(ai, dt = 0) {
    const P = this.player, A = this.ally;
    if (!A || A === P || A.ko || A.parked || A.disposed || A.playable && A === P) return P;
    const B = this.brainOf(ai);
    // Ben t207u: with two or more enemies, only ONE of them (the ally hunter) goes after the ally; the rest focus on the player.
    // The hunter keeps the slot until it is down, leaves the fight or is further than huntFar from the ally; then the nearest takes it.
    const pack = this.enemies.filter(e => !e.ko && !e.parked && !e.disposed);
    if (pack.length >= 2 && pack.includes(ai)) {
      let H = this.coord.hunter;
      if (H && (!pack.includes(H) || H.pos.distanceTo(A.pos) > ALLY_AI.huntFar)) H = null;
      if (!H) { H = pack.reduce((m, e) => e.pos.distanceTo(A.pos) < m.pos.distanceTo(A.pos) ? e : m, pack[0]); this.coord.hunter = H; }
      B.prey = H === ai ? A : P;
      return B.prey;
    }
    if (dt) B.preyT = (B.preyT || 0) - dt;
    if (!B.prey || B.prey.ko || B.prey.parked || B.preyT <= 0) {
      const closer = A.pos.distanceTo(ai.pos) + 4 < P.pos.distanceTo(ai.pos);
      B.prey = (closer || Math.random() < 0.4) ? A : P;
      B.preyT = 2.8 + Math.random() * 3.2;
    }
    return B.prey || P;
  }
  // The enemy currently holding the player in a choke or a leg grab (if any).
  playerHolder(p) {
    if (!p || p.ko) return null;
    const g = p.grabbedBy;
    if (g && g.grabbing === p && !g.ko && !g.disposed && g !== this.ally) return g;
    const L = p.legGrabbedBy;
    if (L && L.legGrabbing === p && !L.ko && !L.disposed && L !== this.ally) return L;
    return null;
  }
  // Drop the ally's current hold / attack so they can start a rescue charge.
  abortAllyAttack(ally) {
    if (!ally) return;
    if (ally.grabbing) this.releaseGrab(ally);
    if (ally.legGrabbing) this.releaseLeg(ally);
    this.clearWarn(ally);
    ally.action = null;
  }
  // Ally rescue: drop whatever they were doing and charge the enemy holding the player.
  // Flyers take off and flight-tackle; ground-only allies (no forceFly) use a ground charge.
  // Bypasses grabBusy / attack-stagger so the grab itself does not block the rescue.
  // A body tackle (kind='tackle') knocks the grabber; startRagdoll releases the hold.
  allyRescueInput(dt, ally, player, grabber) {
    const B = this.brainOf(ally);
    B.rescue = true;
    const act = ally.action;
    const rescuing = !!(act && act.rescue && act.type === 'tackle' && act.kind === 'tackle' && act.target === grabber && !act.mode && !act.ram);
    if (act && !rescuing) this.abortAllyAttack(ally);

    const inp = { moveX: 0, moveY: 0, jump: false, jumpPressed: false, jumpReleased: false, boost: 0, descend: 0, cancelPressed: false };
    const c = ally.aiCam || (ally.aiCam = { forward: V(0, 0, 1), flatForward: V(0, 0, 1), right: V(-1, 0, 0), yawFacing: 0 });
    const me = this.chest(ally, V()), tgt = this.chest(grabber, V());
    const to = tgt.clone().sub(me); const d = to.length();
    const dir = d > 1e-3 ? to.divideScalar(d) : V(Math.sin(ally.yaw), 0, Math.cos(ally.yaw));
    const flat = V(dir.x, 0, dir.z); const fd = flat.length();
    if (fd > 1e-3) flat.divideScalar(fd); else flat.set(Math.sin(ally.yaw), 0, Math.cos(ally.yaw));
    c.flatForward.copy(flat); c.right.set(-flat.z, 0, flat.x); c.yawFacing = Math.atan2(flat.x, flat.z);

    const canFly = typeof ally.forceFly === 'function' && !ally.def.noFly; // Black Feud charges on foot
    const grabberAir = grabber.state !== 'ground' || grabber.pos.y > 3 || player.pos.y > 3;
    if (canFly && (grabberAir || fd > 14 || ally.state === 'fly')) {
      if (ally.state === 'ground' && !ally.action) ally.forceFly();
    }

    // Far out, fly high enough to clear rooftops on the approach; the charge itself aims at the grabber.
    const aimAt = tgt.clone();
    if (ally.state === 'fly' && d > 28 && !rescuing) aimAt.y = Math.max(aimAt.y + 10, ally.pos.y, 55);
    const gvec = aimAt.sub(me); const gl = gvec.length();
    const flyDir = gl > 1e-3 ? gvec.divideScalar(gl) : dir;

    if (ally.state === 'fly') {
      c.forward.copy(rescuing ? dir : flyDir);
      inp.moveY = 1; inp.boost = d > 6 ? 1 : 0;
    } else {
      c.forward.copy(flat);
      inp.moveY = 1; inp.boost = d > 5 ? 1 : 0;
      if (!ally.superSprint && fd > 36 && !ally.action) inp.superPressed = true;
    }
    if (this.bfAi(ally)) this.bfNavigate(dt, ally, inp, grabber);
    if (dir.lengthSq() > 1e-6) ally.aim.copy(dir);

    if (!ally.action && !ally.ko && !ally.ragdoll && !ally.grabbedBy && !ally.legGrabbedBy) {
      // Rescue charges launch hard, so start from further out than a normal AI poke.
      const range = 140;
      if (d <= range) {
        ally.cd.tackle = 0;
        if (this.start(ally, 'tackle', dir, grabber) && ally.action) {
          ally.action.rescue = true;
          const eta = d / Math.max(ally.mv.tackleSpeed * 0.6, 80);
          ally.action.dur = Math.max(ally.action.dur, eta + 0.8, 1.6);
          this.stats.hits.push({ t: this.t, kind: 'allyRescue', amount: 0, target: grabber.key, attacker: ally.key });
          this.coord.starts.push({ t: +this.t.toFixed(3), wt: +this.wt.toFixed(3), key: ally.key, type: 'rescue' });
          if (this.coord.starts.length > 80) this.coord.starts.shift();
        }
      }
    }
    return inp;
  }

  // Ally AI: reuse the villain thinker, but hunt the nearest live villain and stay close to the player.
  // Tiger / Centurion roll blast / grab / punch (ALLY_ATK); Thrug keeps the villain mix (no beams).
  // If the player is held, the ally drops their current fight and body-tackles the grabber to break the hold.
  allyInput(dt, ally, player) {
    const B = this.brainOf(ally);
    if (!this.aiOff && !ally.ko && !ally.ragdoll && !ally.grabbedBy && !ally.legGrabbedBy) {
      const holder = this.playerHolder(player);
      if (holder) return this.allyRescueInput(dt, ally, player, holder);
      const act = ally.action;
      if (act?.rescue && act.type === 'tackle' && act.target && !act.target.ko && !act.mode && !act.ram) {
        return this.allyRescueInput(dt, ally, player, act.target);
      }
    }
    if (B.rescue) { B.rescue = false; B.think = 0.15 + Math.random() * 0.2; }
    const live = this.alive().filter(e => e !== ally && !e.disposed);
    const L = ALLY_AI, sep = ally.pos.distanceTo(player.pos);
    // sticky foe (Ben t207u): keep the current target until the ally lands a hit on it, then switch to a different live enemy
    let foe = B.foe && live.includes(B.foe) ? B.foe : null;
    if (B.landed) {
      const hit = B.landed; B.landed = null;
      if (foe && hit !== foe) { /* a stray hit on someone else while fighting foe: keep foe */ } else {
      const others = live.filter(e => e !== hit);
      if (others.length) foe = others.reduce((m, e) => ally.pos.distanceTo(e.pos) < ally.pos.distanceTo(m.pos) ? e : m, others[0]);
      else foe = live.includes(hit) ? hit : foe;
      }
    }
    if (!foe && live.length) foe = live.reduce((m, e) => ally.pos.distanceTo(e.pos) < ally.pos.distanceTo(m.pos) ? e : m, live[0]);
    B.foe = foe;
    // leash: out of the radius for longer than grace s, or further than radius + stretch, the ally drifts back to the player
    if (sep > L.radius) B.outT = (B.outT || 0) + dt; else B.outT = 0;
    if (!B.returning && (sep > L.radius + L.stretch || B.outT > L.grace)) B.returning = true;
    else if (B.returning && sep <= L.radius * L.back) B.returning = false;
    if (!foe || B.returning) {
      // no villains, or drifting back inside the leash: head for a spot beside the player
      const inp = { moveX: 0, moveY: 0, jump: false, jumpPressed: false, jumpReleased: false, boost: 0, descend: 0, cancelPressed: false };
      const off = V(Math.cos(player.yaw + 1.2) * 8, 0, Math.sin(player.yaw + 1.2) * 8);
      const goal = player.pos.clone().add(off); goal.y = Math.max(player.pos.y, 1);
      const to = goal.sub(ally.pos); const d = to.length();
      const c = ally.aiCam; const flat = V(to.x, 0, to.z); if (flat.lengthSq() > 1e-6) flat.normalize();
      c.flatForward.copy(flat); c.right.set(-flat.z, 0, flat.x); c.yawFacing = Math.atan2(flat.x, flat.z); c.forward.copy(d > 1e-3 ? to.normalize() : flat);
      const stop = foe ? 3 : L.idle; // with a foe it returns well inside the radius; with none it only moves in once far away
      inp.moveY = d > stop ? 1 : 0; inp.boost = d > (foe ? 20 : L.boostFar) ? 1 : 0;
      if (player.state !== 'ground' && ally.state === 'ground' && typeof ally.forceFly === 'function') ally.forceFly();
      if (ally.def.noFly && ally.state === 'fly') inp.descend = 1;
      if (this.bfAi(ally)) this.bfNavigate(dt, ally, inp, player); // ally Black Feud heading back to the player: double sprint + corner steering
      return inp;
    }
    // run the villain AI against the chosen foe (no 1.2 s telegraph: ally.playable or !villain)
    const was = this.player;
    // temporarily treat the foe as the "player" the thinker chases (allyFoe: aiStart aims the ally's attack at it)
    ally.climbOk = !!(ally.def.wallRun && foe.pos.y > ally.pos.y + 4 && foe.state !== 'fly'); // Black Feud ally: run up a building only when the foe is up there
    this.allyFoe = foe;
    const inp = this.aiInput(dt, ally, foe);
    this.player = was; this.allyFoe = null;
    if (this.bfAi(ally)) this.bfNavigate(dt, ally, inp, foe); // ally Black Feud: double sprint + corner steering
    return inp;
  }

  startTornado(h, target) {
    if (!h?.def?.tornado) return false;
    if (!this.canAct(h) || (h.cd.tornado || 0) > 0) return false;
    const enemy = this.isEnemyThrug(h);
    if (target && !target.ko && !target.disposed) {
      const to = this.chest(target, V()).sub(this.chest(h, V()));
      if (to.lengthSq() > 1e-6) {
        h.aim.copy(to.normalize());
        if (Math.hypot(h.aim.x, h.aim.z) > 1e-3) h.yaw = Math.atan2(h.aim.x, h.aim.z);
      }
    }
    const tel = enemy ? TORNADO.telegraph / C_ENEMY_SPD.mul : TORNADO.playerWind; // enemy Thrug: 2x attack speed
    h.action = {
      type: 'tornado', kind: 'tornado', t: 0, dur: tel + TORNADO.gale + TORNADO.uppercutDur + 0.15,
      target: target && !target.ko && !target.disposed ? target : null,
      warn: !!enemy, telegraph: tel, telegraphDur: tel,
      impactAt: this.wt + tel, pending: null, gale: 0,
      uppercut: false, uppercutT: 0, hitstop: 0, punched: false, pulled: [],
    };
    h.cd.tornado = enemy ? TORNADO.cd / C_ENEMY_SPD.mul : TORNADO.cd;
    this.lastCombat = this.t;
    this.coord.starts.push({ t: +this.t.toFixed(3), wt: +this.wt.toFixed(3), key: h.key, type: 'tornado' });
    if (this.coord.starts.length > 80) this.coord.starts.shift();
    return true;
  }
  tornadoFoes(a, act, b) {
    const T = TORNADO;
    const primary = (!act.dodged && act.target && !act.target.ko && !act.target.disposed) ? act.target : (b && !b.ko && !b.disposed ? b : null);
    const out = [];
    const add = (e, extraR = 0) => {
      if (!e || e === a || e.ko || e.disposed || out.includes(e)) return;
      const d = this.chest(e, t2).distanceTo(this.chest(a, t3));
      if (d <= T.galeR + extraR || act.pulled.includes(e)) out.push(e);
    };
    if (primary) add(primary, 6);
    if (a === this.player || a.playable || a === this.ally) {
      for (const e of this.enemies) add(e, 0);
    }
    return { primary, foes: out };
  }
  tornadoStep(dt, a, b) {
    const act = a.action, T = TORNADO;
    const { primary: tgt, foes } = this.tornadoFoes(a, act, b);
    const faceTarget = (e, rate) => {
      if (!e) return;
      const to = this.chest(e, t1).sub(this.chest(a, t2));
      if (to.lengthSq() > 1e-6) {
        a.aim.copy(to.normalize());
        if (Math.hypot(a.aim.x, a.aim.z) > 1e-3) {
          const wantYaw = Math.atan2(a.aim.x, a.aim.z);
          let dy = wantYaw - a.yaw;
          while (dy > Math.PI) dy -= Math.PI * 2;
          while (dy < -Math.PI) dy += Math.PI * 2;
          a.yaw += dy * Math.min(1, dt * rate);
        }
      }
    };
    if (act.telegraph > 0) {
      act.telegraph = Math.max(0, (act.impactAt ?? this.wt) - this.wt);
      faceTarget(tgt, 14);
      a.vel.multiplyScalar(Math.exp(-dt * 5));
      if (act.telegraph > 0) return;
      act.warn = false; act.gale = 0; this.clearWarn(a); act.warn = false;
    }
    const gdt = this.isEnemyThrug(a) ? dt * C_ENEMY_SPD.mul : dt; // enemy Thrug: tornado plays 2x as fast (gale + uppercut)
    a.vel.multiplyScalar(Math.exp(-dt * 9));
    const chest = this.chest(a, t1);
    const fwd = V(a.aim.x, 0, a.aim.z);
    if (fwd.lengthSq() < 1e-4) fwd.set(Math.sin(a.yaw), 0, Math.cos(a.yaw));
    else fwd.normalize();
    const side = V(-fwd.z, 0, fwd.x);
    const strikeBase = a.pos.clone().addScaledVector(fwd, T.hold);
    const pullIntoZone = (list, speed, holdTight) => {
      const n = list.length;
      for (let i = 0; i < n; i++) {
        const e = list[i];
        if (e.dodgeUntil > this.t && e.invulnT > 0) {
          if (e === tgt && !act.dodged) {
            act.dodged = true;
            this.stats.hits.push({ t: this.t, kind: 'dodged', amount: 0, target: e.key, attacker: a.key });
          }
          continue;
        }
        if (e === tgt && act.dodged) continue;
        const spread = n > 1 ? (i - (n - 1) * 0.5) * 0.55 : 0;
        const dest = strikeBase.clone().addScaledVector(side, spread);
        if (a.state === 'ground') dest.y = Math.max(dest.y, this.city.groundAt(dest.x, dest.z));
        const to = dest.sub(e.pos);
        const d = to.length();
        if (d > 0.08) {
          to.divideScalar(d);
          const step = Math.min(d, speed * gdt);
          e.pos.addScaledVector(to, step);
          e.vel.lerp(to.clone().multiplyScalar(holdTight ? 4 : 14), Math.min(1, gdt * 8));
        } else if (holdTight) {
          e.vel.multiplyScalar(Math.exp(-gdt * 14));
        }
        if (e.state === 'ground' && e.pos.y - this.city.groundAt(e.pos.x, e.pos.z) > 0.35) e.state = 'air';
        if (!act.pulled.includes(e)) act.pulled.push(e);
      }
    };

    if (!act.uppercut) {
      act.gale = (act.gale || 0) + gdt;
      faceTarget(tgt || foes[0], 14);
      this.fx.vortex?.(chest, T.galeR, 1 + act.gale, dt);
      pullIntoZone(foes, T.pull, false);
      if (act.gale >= T.gale) {
        act.uppercut = true;
        act.uppercutT = 0;
      }
      if (act.t >= act.dur) a.action = null;
      return;
    }

    // Uppercut finisher phase (retargeted CC0 melee-uppercut clip)
    if (act.hitstop > 0) {
      act.hitstop = Math.max(0, act.hitstop - dt);
      return;
    }
    act.uppercutT = (act.uppercutT || 0) + gdt;
    if (!act.punched) {
      faceTarget(tgt || act.pulled.find(e => e && !e.ko && !e.disposed), 18);
      const fade = Math.max(0.2, 1 - act.uppercutT / T.uppercutHit);
      this.fx.vortex?.(chest, T.galeR * 0.55, fade * 1.4, dt);
      const held = foes.filter(e => act.pulled.includes(e) || e.pos.distanceTo(strikeBase) <= T.hitR);
      pullIntoZone(held, T.pull * 0.85, true);
      if (act.uppercutT >= T.uppercutHit) {
        act.punched = true;
        const victims = foes.filter(e => {
          if (e === tgt && act.dodged) return false;
          if (e.dodgeUntil > this.t && e.invulnT > 0) return false;
          const dist = e.pos.distanceTo(strikeBase);
          return dist <= T.hitR || (act.pulled.includes(e) && dist <= T.hitR + 1.5);
        });
        const hitCount = this.tornadoImpact(a, victims);
        if (hitCount > 0) act.hitstop = T.hitstop;
      }
    }
    if (act.uppercutT >= T.uppercutDur || act.t >= act.dur) a.action = null;
  }
  tornadoImpact(a, targets) {
    const T = TORNADO;
    const list = Array.isArray(targets) ? targets.filter(e => e && !e.ko && !e.disposed) : (targets && !targets.ko && !targets.disposed ? [targets] : []);
    const fwd = V(a.aim.x, 0, a.aim.z);
    if (fwd.lengthSq() < 1e-4) fwd.set(Math.sin(a.yaw), 0, Math.cos(a.yaw));
    else fwd.normalize();
    const upDir = V(fwd.x * 0.25, 0.97, fwd.z * 0.25).normalize();
    const hp = this.chest(a, t1).addScaledVector(fwd, 1.0).clone(); hp.y += 0.35;
    const ts = (a.isPlayer && a.def.tornado) ? (a.def.tornadoBoomScale || 2.2) : 1;
    const r1 = 48 * ts, r2 = 36 * ts;
    this.fx.shockwaveOriented?.(hp, upDir, 0xe8f0ff, r1, 0.7, 0.95);
    this.fx.shockwave(hp.clone().setY(Math.max(0.15, hp.y - 1.0)), 0xd0d8ea, r2);
    this.lastTornadoShock = { r1, r2, scale: ts, attacker: a.key };
    this.fx.flash?.(hp, 0xf4f7ff, 220, 0.45);
    this.burst(hp, a, 210, 36);
    a.impactBoom?.(upDir);
    this.shakeNear(hp, T.shake);
    if (a.isPlayer) a.fovKick = (a.fovKick || 0) + 12;
    if (!list.length) {
      this.stats.hits.push({ t: this.t, kind: 'tornado', amount: 0, target: null, attacker: a.key, whiff: true });
      return 0;
    }
    let hits = 0;
    for (const v of list) {
      const hdir = V(v.pos.x - a.pos.x, 0, v.pos.z - a.pos.z);
      if (hdir.lengthSq() < 1e-4) hdir.copy(fwd); else hdir.normalize();
      const kbSpd = this.punchKb(a, T.kb);
      const mm = this.hitMomentumMul(v, hdir, kbSpd, T.kbUp);
      const dmg = this.damage(v, T.dmg * mm, a, 'tornado', { cap: T.cap, momentumMul: mm });
      this.knockback(v, hdir, kbSpd, T.kbUp, true, 16, dmg > 0 ? a : null);
      this.punchSfx(1, a, v);
      hits++;
    }
    sonicBoomSound?.(1.15);
    return hits;
  }

  // respawn helpers
  respawnNear(h, other, ang, dist = 45) { // ang / dist: optional spread so several enemies don't come back on the same spot
    const a = ang ?? Math.random() * Math.PI * 2; const p = other.pos.clone().add(V(Math.cos(a) * dist, 0, Math.sin(a) * dist));
    p.y = Math.max(other.pos.y, this.city.heightAt(p.x, p.z, 2)) + 12;
    this.reset(h, p); h.state = 'fly'; h.vel.set(0, 0, 0);
  }
  reset(h, p) {
    h.headbutt = null; h.headbuttW = 0;
    this.clearStompReentry(h);
    if (h.legGrabbing) this.releaseLeg(h); if (h.legGrabbedBy) this.releaseLeg(h.legGrabbedBy);
    h.endSuper?.(); h.endSprint?.(); h.ko = false; h.hp = h.maxHp; h._recoverRoll = null; h._recoverT = 0; h._recoverTried = false; h.ragdoll = null; h.grabbedBy = null; h.grabbing = null; this.clearWarn(h); h.action = null; h.knockT = 0; h.landT = 0; h.legAlpha = undefined;
    if (p) h.pos.copy(p); h.vel.set(0, 0, 0); h.rig.body.rotation.set(0, 0, 0); h.state = h.pos.y > 0.5 ? 'air' : 'ground';
    if (h._prevPos) h._prevPos.copy(h.pos); else h._prevPos = h.pos.clone();
    if (this.hud && (h === this.player || h === this.hud.momentumTarget || h === this.hud.momentumOwner)) this.hud.clearMomentum?.();
    h.ramHome = null; h.freeFallT = 0;
    h.reentry = 0; h.momentumMul = 1; h.momentumHits = 0; h.momentumFireX3 = false; this.fx.clearReentry?.(h);
  }
  inCombat(player, enemies) {
    if (!Array.isArray(enemies)) enemies = [enemies];
    return this.t - this.lastCombat < 6 || enemies.some(e => !e.ko && player.pos.distanceTo(e.pos) < 90) || player.hp < player.maxHp && this.t - this.lastCombat < 12;
  }
}
