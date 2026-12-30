// Fingers and the mouse on the 3D map. The spot under a finger stays under it: one finger moves the map, two zoom and turn it around the point between them,
// and two sliding up or down together tilt it. The same goes while a ship is followed: the map slides along with her, zooming stays on her, and she is let go when she is dragged well out of the way. From a fixed place one finger looks around.
// The mouse does the same: drag moves the map, the wheel zooms to the spot under the pointer, and a drag with the right button (or Ctrl or Shift) turns and tilts.
import * as THREE from 'three';
import { TOWER } from './bridge.js'; import { AXIS, clamp } from './util.js';

const A = new THREE.Vector3(Math.sin(AXIS), 0, -Math.cos(AXIS)), N = new THREE.Vector3(Math.cos(AXIS), 0, Math.sin(AXIS)), UP = new THREE.Vector3(0, 1, 0);
const EDGE = { x0: -15500, x1: 19000, z0: -9500, z1: 12500 }, SOFT = 3500, ROOF = 11000, FLAT = -.2;   // FLAT: a ray less steep than about 12 degrees no longer holds the water, but the picture as it stands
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
  function restart() { glide = zoom = null; g = P.size ? { n: Math.min(P.size, 2), on: false, turn: P.size === 1 && [...P.values()][0].turn, slack: [...P.values()][0].mouse ? 3 : 6, from: [...P.values()].map(p => ({ x: p.x, y: p.y })), v: [], } : null; }
  function start() { if (flying()) begin(true); else begin(false); center(); settle(); g.on = true; if (g.n === 1) { const q = [...P.values()][0], p = q.mouse ? g.from[0] : q; g.last = { x: p.x, y: p.y }; if (!look() && !g.turn) g.G = grab(p.x, p.y); } else { g.last = pair(); g.twist = 0; if (!look() && !g.tilt) g.G = follow() ? { p: ship().clone() } : grab(g.last.x, g.last.y); } }
  function decide() {   // two fingers going the same way, up or down, side by side: tilt. Anything else: zoom, turn and move
    const [a, b] = [...P.values()], d = [a, b].map((p, i) => ({ x: p.x - g.from[i].x, y: p.y - g.from[i].y })), l = d.map(q => Math.hypot(q.x, q.y)); if (Math.max(...l) < 8 || Math.min(...l) < 4 && Math.max(...l) < 18) return false;
    g.tilt = d[0].y * d[1].y > 0 && d.every(q => Math.abs(q.y) > 1.4 * Math.abs(q.x)) && Math.min(...l) > .45 * Math.max(...l) && Math.abs(a.x - b.x) > .6 * Math.abs(a.y - b.y); return true;
  }
  function one(dx, dy, x, y) { const { h } = dims(), L = look(); if (L) { const k = camera.fov / h * Math.PI / 180; L.yaw += dx * k; L.pitch = clamp(L.pitch + dy * k, -.7, .8); } else if (g?.turn) around(dx * 5 / h, dy * 4 / h); else { const G = g?.G || glide?.G; if (!G) return; pull(G, x, y); const s = ship(); if (s && Math.hypot(aim.x - s.x, aim.z - s.z) > Math.max(500, .75 * cam.distanceTo(s))) letGo(); } }

  // The wheel, a trackpad and the zoom buttons: an amount still to go, used up over a few pictures so that it glides
  function zoomBy(a, x, y) { if (performance.now() < quiet) return; glide = null; if (flying() && follow() && reach(Math.exp(clamp(a, -1, 1)))) return; if (flying()) begin(true); else begin(false); if (!zoom || Math.hypot(x - zoom.x, y - zoom.y) > 3) { settle(); zoom = { x, y, left: zoom?.left ?? 0, G: look() || follow() ? null : grab(x, y) }; } if (zoom.left * a < 0) zoom.left = 0; zoom.left = clamp(zoom.left + a, -2.4, 2.4); }
  function zooming(dt) {
    if (hold) zoomBy(hold * dt * 1.5, dims().w / 2, dims().h / 2); if (!zoom) return; if (flying()) { zoom = null; return; }
    const d = Math.abs(zoom.left) < .004 ? zoom.left : zoom.left * (1 - Math.exp(-dt * 13)), k = Math.exp(d), L = look(); zoom.left -= d;
    if (L) { if (d > 0 && lift()) { zoom = null; quiet = performance.now() + 900; return; } const f = camera.fov; zoomLook(k); const { w, h } = dims(), q = Math.tan(f * Math.PI / 360) / Math.tan(camera.fov * Math.PI / 360); one((zoom.x - w / 2) * (1 - q), (zoom.y - h / 2) * (1 - q)); }
    else if (follow()) scale(k, ship()); else if (zoom.G) scale(k, zoom.G.p); else zoom = null;
    if (zoom && !zoom.left && !hold) zoom = null;
  }
  const wheel = e => { e.preventDefault(); const u = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1; zoomBy(clamp(e.deltaY * u * (e.ctrlKey && Math.abs(e.deltaY) < 50 ? .011 : .0024), -.6, .6), e.clientX, e.clientY); };
  canvas.addEventListener('wheel', wheel, { passive: false }); canvas.addEventListener('contextmenu', e => e.preventDefault()); canvas.addEventListener('dblclick', e => { if (!shipAt(e.clientX, e.clientY)) zoomBy(-.8, e.clientX, e.clientY); });

  canvas.addEventListener('pointerdown', e => { const mouse = e.pointerType !== 'touch'; if (mouse && P.size) return; try { canvas.setPointerCapture(e.pointerId); } catch { } P.set(e.pointerId, { x: e.clientX, y: e.clientY, mouse, turn: mouse && (e.button > 0 || e.ctrlKey || e.shiftKey || e.metaKey) }); restart(); });
  canvas.addEventListener('pointermove', e => { const p = P.get(e.pointerId); if (p) { p.x = e.clientX; p.y = e.clientY; } });
  const up = e => { if (!P.has(e.pointerId)) return; if (e.type === 'pointerup' && P.size === 1 && g?.on && g.n === 1 && !g.turn) { step(0); const now = performance.now(), v = g.v.filter(q => now - q.t < 90), T = v.length > 1 ? now - v[0].t : 0, fast = T > 15 && !calm && now - v.at(-1).t < 50; if (fast) { const l = v.at(-1), vx = (l.x - v[0].x) / T, vy = (l.y - v[0].y) / T; if (Math.hypot(vx, vy) > .12) { const k = Math.min(1, 2.2 / Math.hypot(vx, vy)); P.clear(); const G = g.G; g = null; glide = { G, x: l.x, y: l.y, vx: vx * k, vy: vy * k }; return; } } } P.delete(e.pointerId); restart(); };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('lostpointercapture', up);

  function step(dt) {   // once a picture
    zooming(dt);
    if (glide) { if (flying() || P.size) { glide = null; return; } const ms = Math.min(dt * 1000, 50), dx = glide.vx * ms, dy = glide.vy * ms, k = Math.exp(-ms / 260); glide.x += dx; glide.y += dy; if (glide.G || look()) one(dx, dy, glide.x, glide.y); glide.vx *= k; glide.vy *= k; if (Math.hypot(glide.vx, glide.vy) < .015) glide = null; return; }
    if (!g || !P.size) return;
    if (!g.on) { if (g.n === 1) { const p = [...P.values()][0]; if (Math.hypot(p.x - g.from[0].x, p.y - g.from[0].y) < g.slack) return; } else if (!decide()) return; start(); return; }
    if (g.n === 1) { const p = [...P.values()][0], dx = p.x - g.last.x, dy = p.y - g.last.y; g.v.push({ x: p.x, y: p.y, t: performance.now() }); if (g.v.length > 12) g.v.shift(); if (!dx && !dy) return; g.last = { x: p.x, y: p.y }; return one(dx, dy, p.x, p.y); }
    const q = pair(), l = g.last, dx = q.x - l.x, dy = q.y - l.y, z = l.s / q.s, L = look(); let a = q.a - l.a; a = Math.atan2(Math.sin(a), Math.cos(a)); g.last = q; if (!dx && !dy && z === 1 && !a) return;
    if (L) { zoomLook(z); return one(dx, dy); }
    if (g.tilt) return around(0, dy * 3 / dims().h);
    g.twist += a; if (!g.turning && Math.abs(g.twist) > .1) g.turning = true; else if (!g.turning) a = 0;
    scale(z, g.G.p); if (a) turn(a, g.G.p); if (!follow()) pull(g.G, q.x, q.y);
  }
  // the followed ship moved: what is held moves along with her
  const ride = d => { for (const q of [g, glide, zoom]) if (q?.G) q.G.p.add(d); };
  return { step, wheel, ride, press(a) { if (a) zoomBy(a * .3, dims().w / 2, dims().h / 2); hold = a; }, get busy() { return !!(g?.on || glide || zoom); }, get kind() { return !g?.on ? null : g.n === 1 ? 'one' : g.tilt ? 'tilt' : 'two'; }, grab };
}
