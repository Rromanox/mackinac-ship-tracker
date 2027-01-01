// Fingers and the mouse on the 3D map. Fingers work the way they do on the map apps people know: one finger always slides the map along the ground, whatever it lands on,
// and the spot under it stays under it; two zoom and turn around the point between them; two sliding up or down together tilt. A flick, a pinch and a twist all run out gently.
// Tap twice to zoom in, tap with two fingers to zoom out, or tap, tap and hold, then slide down or up, to zoom with one finger.
// The same goes while a ship is followed: the map slides along with her, zooming stays on her, and she is let go when she is dragged well out of the way. From a fixed place one finger looks around.
// The mouse does the same: drag moves the map, the wheel zooms to the spot under the pointer, and a drag with the right button (or Ctrl or Shift) turns and tilts.
import * as THREE from 'three';
import { TOWER } from './bridge.js'; import { AXIS, clamp } from './util.js'; import { at as spot } from './side.js';

const A = new THREE.Vector3(Math.sin(AXIS), 0, -Math.cos(AXIS)), N = new THREE.Vector3(Math.cos(AXIS), 0, Math.sin(AXIS)), UP = new THREE.Vector3(0, 1, 0);
const EDGE = { x0: -15500, x1: 19000, z0: -9500, z1: 12500 }, SOFT = 3500, ROOF = 11000, STEEP = -.3, FLAT = -.2;   // FLAT: a ray less steep than about 12 degrees no longer holds the water, but the picture as it stands. STEEP: the same for fingers, about 17 degrees
// The camera stays over the land that is built: nearing the edge or the ceiling it slows down, then stops. Ships beyond can still be followed, and moving back in is always free
const slow = (v, m, lo, hi) => m > 0 ? Math.min(m * clamp((hi - v) / SOFT), Math.max(0, hi - v)) : Math.max(m * clamp((v - lo) / SOFT), Math.min(0, lo - v));
// Roughly how high the bridge reaches u metres from its middle: truss, cables and towers
const top = u => { const a = Math.abs(u); return a > 2650 ? 0 : Math.abs(a - TOWER) < 16 ? 170 : a < TOWER ? 66 + 104 * (a / TOWER) ** 2 : a < 1130 ? lerp(170, 66, (a - TOWER) / (1130 - TOWER)) : 64; }, lerp = (a, b, k) => a + (b - a) * k;

export function touch({ canvas, camera, controls, dims, ground, shipAt, look, follow, zoomLook, lift, flying, begin, letGo, reach, calm }) {
  controls.touches = { ONE: null, TWO: null }; controls.mouseButtons = { LEFT: null, MIDDLE: null, RIGHT: null }; controls.enableZoom = false;   // all moving is done here
  const P = new Map(), cam = camera.position, aim = controls.target; let g = null, glide = null, zoom = null, hold = 0, quiet = 0;
  const ray = (x, y) => { const { w, h } = dims(); return new THREE.Vector3(x / w * 2 - 1, 1 - y / h * 2, .5).unproject(camera).sub(cam).normalize(); };
  const settle = () => { camera.lookAt(aim); camera.updateMatrixWorld(); };
  function grab(x, y) {   // what is under the finger
    const d = ray(x, y), far = cam.distanceTo(aim), at = t => cam.clone().addScaledVector(d, t), hold = (p, flat) => ({ p, flat, far: p.distanceTo(cam) * 3 });
    const s = shipAt(x, y); if (s) return hold(s, false);
    const dn = d.dot(N), t = Math.abs(dn) > .002 ? -cam.dot(N) / dn : -1; if (t > 5) { const q = at(t), u = q.dot(A); if (q.y > (Math.abs(Math.abs(u) - TOWER) < 16 ? 0 : 38) && q.y < top(u)) return hold(q, false); }
    if (d.y < FLAT) { let h = 0, p; for (let i = 0; i < 3; i++) { p = at((cam.y - h) / -d.y); h = Math.max(0, ground(p.x, p.z)); } p.y = h; return hold(p, true); }
    return hold(at(clamp(d.y < -.01 ? Math.min(cam.y / -d.y, far * 1.5) : far, 30, 20000)), false);
  }
  // A finger holds the ground. Looking steeply down, the exact spot is held; towards the horizon a finger's width would be a mile, so there the map slides at a steady pace for its distance
  function take(x, y) {
    const G = grab(x, y), d = ray(x, y); if (G.flat && d.y < STEEP) return G; G.d = clamp(G.p.distanceTo(cam), 40, 9000); G.flat = false;
    if (d.y < STEEP && cam.y - G.p.y > 12) G.flat = true; else { G.slide = true; if (d.y > -.01) G.p.y = Math.min(G.p.y, Math.max(0, ground(G.p.x, G.p.z))); } return G;
  }
  function carry(G, dx, dy, x, y) {
    if (G.flat && ray(x, y).y > STEEP * .95) { G.flat = false; G.slide = true; G.d = clamp((cam.y - G.p.y) / -STEEP, 40, 9000); }
    if (!G.slide) return pull(G, x, y);
    const px = 2 * Math.tan(camera.fov * Math.PI / 360) / dims().h, D = clamp(G.p.distanceTo(cam), G.d * .4, G.d), v = aim.clone().sub(cam), l = Math.max(Math.hypot(v.x, v.z), .01), fx = v.x / l, fz = v.z / l, a = -dx * px * D, b = dy * px * clamp(cam.y / .09, 1.2 * D, 3.3 * D), m = new THREE.Vector3(fx * b - fz * a, 0, fz * b + fx * a);
    m.y = Math.max(0, Math.max(1.6, ground(cam.x + m.x, cam.z + m.z) + 3) - cam.y); shift(m); settle();
  }
  function shift(m) { if (!follow()) { m.x = slow(cam.x, m.x, EDGE.x0, EDGE.x1); m.z = slow(cam.z, m.z, EDGE.z0, EDGE.z1); } cam.add(m); aim.add(m); }
  function pull(G, x, y) {   // move the camera so that the held spot is under the finger again
    const d = ray(x, y);
    if (G.flat) { if (d.y > -.05) d.y = -.05; const q = cam.clone().addScaledVector(d, Math.min((cam.y - G.p.y) / -d.y, G.far)); shift(new THREE.Vector3(G.p.x - q.x, 0, G.p.z - q.z)); return settle(); }
    const n = aim.clone().sub(cam).normalize(), m = G.p.clone().sub(cam.clone().addScaledVector(d, G.p.clone().sub(cam).dot(n) / d.dot(n))), lo = Math.max(1.6, ground(cam.x + m.x, cam.z + m.z) + 3), under = lo - cam.y - m.y;
    if (under > 0) m.y += under; if (m.y > 0) m.y = slow(cam.y, m.y, 0, ROOF); shift(m);
    if (under > 0) tip(Math.min(under / G.p.distanceTo(cam), .1)); settle();   // already down at the water: tip the view instead
  }
  function tip(a) { const v = aim.clone().sub(cam), r = v.length(), s = Math.asin(clamp(v.y / r, -1, 1)), k = Math.max(s - a, -1), f = Math.cos(k) / Math.max(Math.hypot(v.x, v.z), .01) * r; if (k >= s) return; aim.set(cam.x + v.x * f, cam.y + Math.sin(k) * r, cam.z + v.z * f); }
  const S = new THREE.Spherical();
  const ship = () => follow()?.g.position;
  function around(dx, dy) { if (ship()) { turn(-dx, ship()); dx = 0; } S.setFromVector3(cam.clone().sub(aim)); S.theta -= dx; S.phi = clamp(S.phi - dy, .02, 1.555); cam.setFromSpherical(S).add(aim); settle(); }
  function scale(k, p) { p = p.clone(); const d = cam.distanceTo(p); k = clamp(k, 35 / d, 30000 / d); if (k > 1) { const v = cam.clone().sub(p).multiplyScalar(k - 1), part = (m, s) => Math.abs(m) < .01 ? 1 : s / m; k = 1 + (k - 1) * Math.min(part(v.y, slow(cam.y, v.y, -1e5, ROOF)), follow() ? 1 : Math.min(part(v.x, slow(cam.x, v.x, EDGE.x0, EDGE.x1)), part(v.z, slow(cam.z, v.z, EDGE.z0, EDGE.z1)))); } cam.sub(p).multiplyScalar(k).add(p); aim.sub(p).multiplyScalar(k).add(p); const v = aim.clone().sub(cam), r = v.length(), c = clamp(r, 41, 25900); if (r !== c && r > 0) aim.copy(cam).addScaledVector(v, c / r); settle(); }
  function turn(a, p) { p = p.clone(); cam.sub(p).applyAxisAngle(UP, a).add(p); aim.sub(p).applyAxisAngle(UP, a).add(p); settle(); }
  function center() { if (follow()) return; const v = aim.clone().sub(cam), r = v.length(); v.divideScalar(r); aim.copy(cam).addScaledVector(v, v.y < -.03 ? clamp(cam.y / -v.y, 41, 25900) : clamp(r, 41, 25900)); }   // turn around what is in the middle of the picture

  const pair = () => { const [a, b] = [...P.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, s: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), a: Math.atan2(b.y - a.y, b.x - a.x) }; };
  let tap = null, last = null, touched = -1e9;   // tap: the last short touch, for tapping twice. last: how two fingers were moving when one of them left
  function restart(after) { const l = [...P.values()]; glide = zoom = null; g = l.length ? { n: Math.min(l.length, 2), on: false, t: performance.now(), after, turn: l.length === 1 && l[0].turn, mouse: l[0].mouse, slack: l[0].mouse ? 3 : 6, from: l.map(p => ({ x: p.x, y: p.y })), v: [] } : null; }
  function start() { if (flying()) begin(true); else begin(false); center(); settle(); g.on = true; if (g.n === 1) { const q = [...P.values()][0], p = q.mouse ? g.from[0] : q; g.last = { x: p.x, y: p.y }; if (g.quick) g.q = { x: g.from[0].x, y: g.from[0].y, G: look() || follow() ? null : take(g.from[0].x, g.from[0].y) }; else if (!look() && !g.turn) g.G = (g.mouse ? grab : take)(p.x, p.y); } else { g.last = pair(); g.twist = 0; if (!look() && !g.tilt) g.G = follow() ? { p: ship().clone() } : take(g.last.x, g.last.y); } }
  function decide() {   // two fingers going the same way, up or down, side by side: tilt. Anything else: zoom, turn and move
    const [a, b] = [...P.values()], d = [a, b].map((p, i) => ({ x: p.x - g.from[i].x, y: p.y - g.from[i].y })), l = d.map(q => Math.hypot(q.x, q.y)); if (Math.max(...l) < 6 || Math.min(...l) < 3 && Math.max(...l) < 14) return false;
    g.tilt = d[0].y * d[1].y > 0 && d.every(q => Math.abs(q.y) > 1.4 * Math.abs(q.x)) && Math.min(...l) > .45 * Math.max(...l) && Math.abs(a.x - b.x) > .6 * Math.abs(a.y - b.y); return true;
  }
  function one(dx, dy, x, y) { const { h } = dims(), L = look(); if (L) { const k = camera.fov / h * Math.PI / 180; L.yaw += dx * k; L.pitch = clamp(L.pitch + dy * k, -.7, .8); } else if (g?.turn) around(dx * 5 / h, dy * 4 / h); else { const G = g?.G || glide?.G; if (!G) return; if (G.slide || G.flat && !(g || glide).mouse) carry(G, dx, dy, x, y); else pull(G, x, y); const s = ship(); if (s && Math.hypot(aim.x - s.x, aim.z - s.z) > Math.max(500, .75 * cam.distanceTo(s))) letGo(); } }

  // Two fingers: dx, dy of the point between them, z how much further away, a the twist
  function two(G, dx, dy, z, a, x, y) { if (look()) { zoomLook(z); return one(dx, dy); } scale(z, G.p); if (a) turn(a, G.p); if (!follow()) carry(G, dx, dy, x, y); }
  function quick(z) { if (look()) zoomLook(z); else scale(z, follow() ? ship() : g.q.G.p); }
  // How fast the fingers were going when they left: the last tenth of a second, as the phone itself timed it
  function pace(v, now, keys) { const l = v.filter(q => now - q.t < 100), a = l[0], b = l.at(-1); if (l.length < 2 || now - b.t > 50 || b.t - a.t < 12) return null; return Object.fromEntries(keys.map(k => [k, (b[k] - a[k]) / (b.t - a.t)])); }
  const cap = (v, m) => clamp(v, -m, m);

  // The wheel, a trackpad and the zoom buttons: an amount still to go, used up over a few pictures so that it glides
  function zoomBy(a, x, y) { if (performance.now() < quiet) return; glide = null; if (flying() && follow() && reach(Math.exp(clamp(a, -1, 1)))) return; if (flying()) begin(true); else begin(false); if (!zoom || Math.hypot(x - zoom.x, y - zoom.y) > 3) { settle(); zoom = { x, y, left: zoom?.left ?? 0, G: look() || follow() ? null : grab(x, y) }; } if (zoom.left * a < 0) zoom.left = 0; zoom.left = clamp(zoom.left + a, -2.4, 2.4); }
  function zooming(dt) {
    if (hold) zoomBy(hold * dt * 1.5, dims().w / 2, dims().h / 2); if (!zoom) return; if (flying()) { zoom = null; return; }
    const d = Math.abs(zoom.left) < .004 ? zoom.left : zoom.left * (1 - Math.exp(-dt * 13)), k = Math.exp(d), L = look(); zoom.left -= d;
    if (L) { if (d > 0 && lift()) { zoom = null; quiet = performance.now() + 900; return; } const f = camera.fov; zoomLook(k); const { w, h } = dims(), q = Math.tan(f * Math.PI / 360) / Math.tan(camera.fov * Math.PI / 360); one((zoom.x - w / 2) * (1 - q), (zoom.y - h / 2) * (1 - q)); }
    else if (follow()) scale(k, ship()); else if (zoom.G) scale(k, zoom.G.p); else zoom = null;
    if (zoom && !zoom.left && !hold) zoom = null;
  }
  const wheel = e => { e.preventDefault(); const u = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1; zoomBy(clamp(e.deltaY * u * (e.ctrlKey && Math.abs(e.deltaY) < 50 ? .011 : .0024), -.6, .6), spot(e).x, spot(e).y); };
  canvas.addEventListener('wheel', wheel, { passive: false }); canvas.addEventListener('contextmenu', e => e.preventDefault()); canvas.addEventListener('dblclick', e => { if (performance.now() - touched < 900) return; const { x, y } = spot(e); if (!shipAt(x, y)) zoomBy(-.8, x, y); });

  canvas.addEventListener('pointerdown', e => {
    const mouse = e.pointerType !== 'touch', q = spot(e), now = performance.now(); if (mouse && P.size) return; try { canvas.setPointerCapture(e.pointerId); } catch { } const warm = g?.on, rolled = !!glide;
    P.set(e.pointerId, { ...q, mouse, turn: mouse && (e.button > 0 || e.ctrlKey || e.shiftKey || e.metaKey), t0: now, v: [{ ...q, t: e.timeStamp }] }); restart(); last = null; if (mouse) return; touched = now;
    if (P.size === 1) { g.quick = !!tap && now - tap.t < 300 && Math.hypot(q.x - tap.x, q.y - tap.y) < 40; g.real = e.isTrusted && !rolled; } else if (P.size === 2) g.both = !warm && [...P.values()].every(p => now - p.t0 < 180 && !p.used); tap = null;
  });
  canvas.addEventListener('pointermove', e => { const p = P.get(e.pointerId); if (!p) return; Object.assign(p, spot(e)); p.v.push({ x: p.x, y: p.y, t: e.timeStamp }); if (p.v.length > 24) p.v.shift(); });
  const up = e => {
    const p = P.get(e.pointerId); if (!p) return; const now = performance.now(), good = e.type === 'pointerup'; if (!p.mouse) touched = now;
    if (good && !g?.on && g?.n === 1 && g.real && now - g.t < 260) { if (g.quick) { P.clear(); g = null; if (!shipAt(p.x, p.y)) zoomBy(-.7, p.x, p.y); return; } tap = { t: now, x: p.x, y: p.y }; }
    if (good && P.size === 2 && g?.both && !g.on && now - g.t < 260) { const q = pair(); P.clear(); g = null; return zoomBy(.7, q.x, q.y); }   // two fingers, one tap
    if (good && g?.on && !calm) {
      step(0);
      if (g.n === 2) { const v = pace(g.v, now, ['x', 'y', 's', 'a']); last = v && { two: true, G: g.G, tilt: g.tilt, t: now, x: g.last.x, y: g.last.y, vx: g.tilt ? 0 : cap(v.x, 1.6), vy: cap(v.y, 1.6), vs: g.tilt ? 0 : cap(v.s, .006), va: g.turning ? cap(v.a, .005) : 0 }; }
      else if (!g.turn && !g.quick) { const v = pace(p.v, e.timeStamp, ['x', 'y']), f = v && Math.hypot(v.x, v.y), m = p.mouse ? 2.2 : 4; if (f > .12) { const k = Math.min(1, m / f), G = g.G; P.clear(); g = null; glide = { G, mouse: p.mouse, x: p.x, y: p.y, vx: v.x * k, vy: v.y * k }; return; } }
    }
    P.delete(e.pointerId); for (const q of P.values()) q.used = true; const was = last; if (!P.size && good && was && !g?.on && now - was.t < 140) { g = last = null; glide = was; return; } restart(P.size === 1);
  };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('lostpointercapture', up);

  function step(dt) {   // once a picture
    zooming(dt);
    if (glide) {
      if (flying() || P.size) { glide = null; return; } const q = glide, ms = Math.min(dt * 1000, 50), T = q.two ? 190 : q.mouse ? 260 : q.G?.slide ? 250 : 360, k = Math.exp(-ms / T), run = T * (1 - k), dx = q.vx * run, dy = q.vy * run; q.x += dx; q.y += dy;
      if (q.tilt) { if (!look()) around(0, dy * 3 / dims().h); } else if (q.two) { if (q.G || look()) two(q.G, dx, dy, Math.exp(-q.vs * run), q.va * run, q.x, q.y); } else if (q.G || look()) one(dx, dy, q.x, q.y);
      if (!glide) return; for (const n of ['vx', 'vy', 'vs', 'va']) if (q[n]) q[n] *= k; if (Math.hypot(q.vx, q.vy) < .015 && Math.abs(q.vs || 0) < .00006 && Math.abs(q.va || 0) < .00005) glide = null; return;
    }
    if (!g || !P.size) return;
    if (!g.on) {
      if (g.n === 1) { const p = [...P.values()][0]; if (g.after) { if (performance.now() - g.t < 140) return; g.after = false; g.slack = 2; g.from = [{ x: p.x, y: p.y }]; }   /* fingers never leave together: wait a moment before the last one moves the map */
        if (Math.hypot(p.x - g.from[0].x, p.y - g.from[0].y) < g.slack) return; } else if (!decide()) return;
      start(); return;
    }
    if (g.n === 1) { const p = [...P.values()][0], dx = p.x - g.last.x, dy = p.y - g.last.y; if (!dx && !dy) return; g.last = { x: p.x, y: p.y }; return g.quick ? quick(Math.exp(-dy * 4.5 / dims().h)) : one(dx, dy, p.x, p.y); }
    const q = pair(), l = g.last, dx = q.x - l.x, dy = q.y - l.y, z = l.s / q.s; let a = q.a - l.a; a = Math.atan2(Math.sin(a), Math.cos(a)); g.last = q; g.twist += a;
    g.v.push({ x: q.x, y: q.y, s: Math.log(q.s), a: g.twist, t: performance.now() }); if (g.v.length > 16) g.v.shift(); if (!dx && !dy && z === 1 && !a) return;
    if (g.tilt && !look()) return around(0, dy * 3 / dims().h);
    if (!g.turning && Math.abs(g.twist) > .1) g.turning = true; else if (!g.turning) a = 0;
    two(g.G, dx, dy, z, a, q.x, q.y);
  }
  // the followed ship moved: what is held moves along with her
  const ride = d => { for (const q of [g, glide, zoom]) if (q?.G) q.G.p.add(d); };
  return { step, wheel, ride, press(a) { if (a) zoomBy(a * .3, dims().w / 2, dims().h / 2); hold = a; }, get busy() { return !!(g?.on || glide || zoom); }, get kind() { return !g?.on ? null : g.n === 1 ? 'one' : g.tilt ? 'tilt' : 'two'; }, grab };
}
