// Traffic on the bridge: for looks only, not live data. Five kinds of vehicle, each one shape drawn many times.
// Vehicle frame, in metres: x = across, y = up from the road, z = forward.
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { U, bounce, snowy, clamp, lerp, lights, rest, rng, smooth } from './util.js';
import { finish } from './surface.js';
import { LANES } from './shore.js';
import { ROUND, round } from './round.js';

// The detailed shapes, one made per picture, when somebody first comes close to a car; `near` lists who wants to know where the camera is
const fine = {}; let asked = false; function detail() { if (!asked) { asked = true; (async () => { for (const k of ROUND) { fine[k] = round(k); await rest(); } })().catch(e => console.warn('cars', e)); } return fine; }
const near = []; export const besideCars = p => near.forEach(f => f(p));

const GLASS = 0x18232c, TYRE = 0x141516, HUB = 0x9aa0a4, DARK = 0x1c1f22, HEAD = 0xe9eef0, TAIL = 0x8f0f0c, CHROME = 0xb4babd, WHITE = 0xe9eae6;
// Every part carries its own colour; `paint` = 1 where the vehicle's paint goes, `gloss` = how rough it is
function part(geo, color, paint = 0, gloss = .5) {
  const g = geo.index ? geo.toNonIndexed() : geo, n = g.attributes.position.count, c = new THREE.Color(color), col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('paint', new THREE.BufferAttribute(new Float32Array(n).fill(paint), 1)); g.setAttribute('gloss', new THREE.BufferAttribute(new Float32Array(n).fill(gloss), 1)); return g;
}
const box = (w, h, l, x, y, z) => new THREE.BoxGeometry(w, h, l).translate(x, y, z);
function hull(rows, crease = .6) {   // rings of points joined front to back, closed at both ends
  const pos = [], idx = [], n = rows[0].length; rows.forEach(r => r.forEach(p => pos.push(...p)));
  for (let i = 0; i < rows.length - 1; i++) for (let k = 0; k < n; k++) { const a = i * n + k, b = i * n + (k + 1) % n; idx.push(a, b, a + n, b, b + n, a + n); }
  for (let k = 1; k < n - 1; k++) { idx.push(0, k + 1, k); const e = (rows.length - 1) * n; idx.push(e, e + k, e + k + 1); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); return toCreasedNormals(g, crease);
}
// Lower body: [z, half width, bottom, top] from the back bumper to the front one, with rounded shoulders
const body = s => hull(s.map(([z, w, lo, hi]) => { const h = hi - lo, half = [[w * .9, lo], [w, lo + h * .2], [w, lo + h * .62], [w * .965, lo + h * .86], [w * .86, hi]]; return [...half.map(([x, y]) => [x, y, z]), [0, hi + .025, z], ...half.reverse().map(([x, y]) => [-x, y, z])]; }));
// Windows and roof: a glass block leaning in, painted roof on top and painted posts along its edges
function cabin(out, { back, front, y0, y1, w0, w1, posts, roof = 1 }) {   // back/front: [z at the bottom, z at the top]
  const c = (x, y, z) => [x, y, z], ring = (zb, zt, w, W) => [c(W, y0, zb), c(w, y1, zt), c(-w, y1, zt), c(-W, y0, zb)];
  out.push(part(hull([ring(back[0], back[1], w1, w0), ring(front[0], front[1], w1, w0)], .1), GLASS, 0, .12));
  out.push(part(hull([[back[1] - .06, w1 * .86], [back[1] + .12, w1 + .02], [front[1] - .14, w1 + .02], [front[1] + .05, w1 * .88]].map(([z, w]) => [[w, y1 - .03, z], [w * .92, y1 + .04, z], [0, y1 + .065, z], [-w * .92, y1 + .04, z], [-w, y1 - .03, z]])), roof ? 0xffffff : DARK, roof, .34));
  const at = (t, s) => { const zb = back[0] + (front[0] - back[0]) * t, zt = back[1] + (front[1] - back[1]) * t; return [new THREE.Vector3(s * (w0 + .008), y0 - .02, zb), new THREE.Vector3(s * (w1 + .008), y1, zt)]; };
  for (const [t, w] of [[0, .13], ...posts, [1, .07]]) for (const s of [-1, 1]) { const [a, b] = at(t, s), d = b.clone().sub(a), L = d.length(), g = new THREE.BoxGeometry(.05, L, w); g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize())); g.translate((a.x + b.x) / 2 - s * .012, (a.y + b.y) / 2, (a.z + b.z) / 2); out.push(part(g, 0xffffff, 1, .34)); }
}
function wheels(out, zs, r, x, wide = .24, arch = true) {
  const disc = (rad, w, px, z, c, gl) => part(new THREE.CylinderGeometry(rad, rad, w, 18).rotateZ(Math.PI / 2).translate(px, r, z), c, 0, gl);
  for (const z of zs) for (const s of [-1, 1]) { if (arch) out.push(disc(r * 1.17, .06, s * (x - .022), z, 0x0c0d0e, .9)); out.push(disc(r, wide, s * (x + .014 - wide / 2), z, TYRE, .9), disc(r * .62, .03, s * (x + .012), z, HUB, .35), disc(r * .2, .03, s * (x + .022), z, DARK, .5)); }
}
function details(out, { zf, zb, w, yh, yt, lo, grille = .2, mirror, plate = 1, tall = 0, seams = [], belt = .95, sill = .36, side = w }) {   // lights, grille, bumpers, plate, mirrors, door lines
  for (const s of [-1, 1]) {
    out.push(part(box(.34, .13, .2, s * (w - .3), yh, zf - .07), HEAD, 0, .15), part(box(tall ? .14 : .34, tall || .13, .2, s * (w - (tall ? .2 : .3)), yt, zb + .07), TAIL, 0, .2));
    if (mirror) out.push(part(box(.2, .13, .1, s * (w + .12), mirror[0], mirror[1]), 0xffffff, 1, .34));
    for (const z of seams) out.push(part(box(.012, belt - sill, .022, s * (side + .001), (belt + sill) / 2, z), DARK, 0, .8), part(box(.03, .035, .16, s * (side + .004), belt - .13, z + .17), CHROME, 0, .3));
    out.push(part(box(.02, .07, seams.length ? 1.9 : .1, s * (side - .004), sill - .05, 0), DARK, 0, .8)); }
  out.push(part(box((w - .52) * 2, grille, .1, 0, yh - .02, zf - .03), DARK, 0, .4), part(box(w * 1.6, .11, .16, 0, lo + .05, zf - .05), DARK, 0, .7), part(box(w * 1.6, .13, .16, 0, lo + .07, zb + .05), DARK, 0, .7)); if (plate) out.push(part(box(.32, .16, .03, 0, yt - .17, zb - .012), WHITE, 0, .5));
}
const SHAPES = {
  sedan() { const o = []; o.push(part(body([[-2.4, .82, .34, .88], [-2.3, .89, .26, .96], [-1.7, .92, .2, .99], [-.2, .93, .19, .95], [1.1, .93, .19, .93], [1.85, .92, .21, .85], [2.28, .89, .24, .77], [2.42, .82, .3, .71]]), 0xffffff, 1, .34)); cabin(o, { back: [-1.85, -1.02], front: [1.2, .32], y0: .92, y1: 1.4, w0: .84, w1: .62, posts: [[.5, .08]] }); wheels(o, [-1.42, 1.45], .33, .93); details(o, { zf: 2.42, zb: -2.4, w: .86, yh: .59, yt: .75, lo: .3, mirror: [.99, .82], seams: [-.93, .12], belt: .84, side: .93 }); return { o, len: 4.85, y: [.59, .75] }; },
  suv() { const o = []; o.push(part(body([[-2.36, .88, .4, 1.05], [-2.28, .92, .32, 1.1], [-1.4, .97, .26, 1.1], [1, .97, .26, 1.08], [1.8, .95, .28, 1.02], [2.28, .94, .34, .96], [2.42, .86, .4, .88]]), 0xffffff, 1, .34)); cabin(o, { back: [-2.24, -1.98], front: [1.05, .34], y0: 1.06, y1: 1.7, w0: .9, w1: .73, posts: [[.33, .1], [.66, .09]] }); wheels(o, [-1.42, 1.46], .38, .97); details(o, { zf: 2.42, zb: -2.36, w: .92, yh: .7, yt: .85, lo: .42, tall: .3, grille: .24, mirror: [1.16, .8], seams: [-.9, .12], belt: .96, sill: .4, side: .97 }); for (const s of [-1, 1]) o.push(part(box(.04, .05, 1.7, s * .62, 1.79, -.85), DARK, 0, .4)); return { o, len: 4.85, y: [.7, .85] }; },
  van() { const o = []; o.push(part(body([[-2.52, .9, .32, 1.02], [-2.46, .94, .26, 1.06], [-1.4, .98, .2, 1.06], [1.3, .98, .2, 1.02], [2.0, .95, .22, .93], [2.42, .91, .26, .82], [2.54, .84, .32, .73]]), 0xffffff, 1, .34)); cabin(o, { back: [-2.44, -2.24], front: [1.72, .7], y0: 1.02, y1: 1.7, w0: .92, w1: .74, posts: [[.3, .12], [.58, .1]] }); wheels(o, [-1.5, 1.56], .35, .98); details(o, { zf: 2.54, zb: -2.52, w: .9, yh: .62, yt: .82, lo: .33, tall: .34, mirror: [1.12, 1.3], seams: [-.55, .55], belt: .92, side: .98 }); return { o, len: 5.1, y: [.62, .82] }; },
  pickup() { const o = []; o.push(part(body([[.0, .98, .36, 1.12], [1.35, .98, .36, 1.13], [2.2, .97, .38, 1.12], [2.76, .96, .42, 1.08], [2.88, .9, .46, 1.0]]), 0xffffff, 1, .34));   // hood and doors, then an open bed
    o.push(part(body([[-.95, .98, .36, 1.12], [.05, .98, .36, 1.12]]), 0xffffff, 1, .34)); for (const s of [-1, 1]) o.push(part(box(.1, .72, 1.98, s * .93, .76, -1.93), 0xffffff, 1, .34)); o.push(part(box(1.9, .7, .09, 0, .77, -2.88), 0xffffff, 1, .34), part(box(1.8, .1, 1.98, 0, .55, -1.93), DARK, 0, .9), part(box(1.75, .12, .16, 0, .46, -2.96), CHROME, 0, .3));
    cabin(o, { back: [-.92, -.78], front: [1.25, .6], y0: 1.1, y1: 1.76, w0: .9, w1: .74, posts: [[.47, .1]] }); wheels(o, [-1.85, 1.85], .41, .99, .28); details(o, { zf: 2.88, zb: -2.92, w: .96, yh: .82, yt: .9, lo: .46, tall: .34, grille: .34, mirror: [1.22, .95], plate: 0, seams: [-.12, .95], belt: .99, sill: .5, side: .98 }); o.push(part(box(1.86, .2, .14, 0, .52, 2.9), CHROME, 0, .3)); return { o, len: 5.85, y: [.82, .9] }; },
  // A car of the early fifties, for the years before the bridge: tall, round, chrome all over. Not in today's traffic
  fifties() { const o = []; o.push(part(body([[-2.58, .8, .42, .84], [-2.42, .92, .32, .96], [-1.6, .97, .27, 1.02], [0, .96, .27, 1.05], [1.3, .96, .27, 1.07], [2.1, .94, .3, 1.03], [2.5, .86, .36, .94], [2.6, .74, .42, .84]]), 0xffffff, 1, .3)); cabin(o, { back: [-1.62, -.98], front: [.98, .42], y0: 1.02, y1: 1.56, w0: .85, w1: .66, posts: [[.48, .1]] }); wheels(o, [-1.5, 1.6], .36, .96); details(o, { zf: 2.6, zb: -2.58, w: .88, yh: .8, yt: .78, lo: .36, grille: .22, mirror: [1.08, .86], seams: [-.95, .15], belt: .94, side: .96 }); for (const [z, y] of [[2.66, .5], [-2.64, .5]]) o.push(part(box(1.86, .17, .13, 0, y, z), CHROME, 0, .2)); for (const s of [-1, 1]) o.push(part(box(.03, .05, 3.6, s * .965, .74, 0), CHROME, 0, .25)); return { o, len: 5.2, y: [.8, .78] }; },
  semi() { const o = [], T = 0xffffff;   // tractor with a sleeper, 53 ft trailer
    o.push(part(box(2.56, 2.75, 15.6, 0, 2.66, -2.9), WHITE, 0, .45), part(box(2.6, .1, 15.62, 0, 1.3, -2.9), CHROME, 0, .35), part(box(2.6, .08, 15.62, 0, 4.02, -2.9), CHROME, 0, .35), part(box(.05, 2.5, .06, 0, 2.66, -10.72), DARK, 0, .6), part(box(2.3, .16, .1, 0, .62, -10.6), CHROME, 0, .4)); for (const s of [-1, 1]) o.push(part(box(.08, .6, .1, s * .8, .95, -10.6), CHROME, 0, .4), part(box(.05, .72, 5.6, s * 1.24, .86, -3.6), 0xc9ccca, 0, .5), part(box(.1, .9, .1, s * .8, .72, 1.7), DARK, 0, .7));
    o.push(part(box(1, .3, 7.4, 0, .82, 5.2), DARK, 0, .8)); o.push(part(hull([[5.35, 1.2, .75, 3.7], [6.7, 1.22, .75, 3.62], [7.55, 1.2, .75, 3.1]].map(([z, w, a, b]) => [[w, a, z], [w, b - .25, z], [w * .84, b, z], [-w * .84, b, z], [-w, b - .25, z], [-w, a, z]])), T, 1, .34));   // sleeper and cab
    o.push(part(hull([[7.4, 1.12, .7, 2.0], [8.9, 1.06, .7, 1.88], [9.5, 1.0, .66, 1.74], [9.62, .92, .66, 1.6]].map(([z, w, a, b]) => [[w, a, z], [w, b - .3, z], [w * .72, b, z], [-w * .72, b, z], [-w, b - .3, z], [-w, a, z]])), T, 1, .34));
    o.push(part(hull([[[1.06, 2.02, 7.72], [1.0, 2.92, 7.5], [-1.0, 2.92, 7.5], [-1.06, 2.02, 7.72]], [[1.06, 2.02, 7.86], [.98, 2.92, 7.62], [-.98, 2.92, 7.62], [-1.06, 2.02, 7.86]]], .1), GLASS, 0, .12)); for (const s of [-1, 1]) { o.push(part(box(.03, .72, .85, s * 1.215, 2.42, 6.98), GLASS, 0, .12), part(new THREE.CylinderGeometry(.09, .09, 3, 10).translate(s * 1.14, 2.6, 5.2), CHROME, 0, .25), part(new THREE.CylinderGeometry(.32, .32, 1.3, 14).rotateX(Math.PI / 2).translate(s * 1.0, .78, 6.5), CHROME, 0, .25), part(box(.16, .5, .12, s * 1.42, 2.5, 7.7), DARK, 0, .5), part(box(.3, .2, .12, s * .8, 1.12, 9.56), HEAD, 0, .15), part(box(.3, .14, .08, s * .95, .95, -10.72), TAIL, 0, .2), part(box(.42, .16, 1.15, s * 1.0, 1.16, 8.72), T, 1, .34)); }
    o.push(part(box(1.15, .8, .08, 0, 1.24, 9.62), CHROME, 0, .25), part(box(2.2, .36, .3, 0, .62, 9.58), CHROME, 0, .25)); wheels(o, [-9.5, -8.2, 4.3, 5.6], .5, 1.27, .55, false); wheels(o, [8.7], .5, 1.24, .32, false); return { o, len: 20.6, y: [1.12, .95] }; }
};
const PAINT = [[0xeceeec, 24], [0x17191b, 20], [0x5b6064, 16], [0xa9aeb1, 14], [0x23405f, 10], [0x7c1717, 8], [0x3a4a3c, 4], [0x8a7a62, 3], [0x9b4a1c, 1]], RIG = [0x8a1518, 0x1c3f73, 0xe6e7e4, 0x1b1d1f, 0x2d5a3c];
const IN = 2.3, OUT = 5.7;   // the two lanes, metres from the centre line

// Car paint, glass, tyres and lamps in one material
let coated; function paintwork() {
  if (coated) return coated; const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .4 });
  mat.onBeforeCompile = sh => {
    sh.vertexShader = 'attribute float paint; attribute float gloss; varying float vGloss;\n' + sh.vertexShader.replace('#include <color_vertex>', 'vGloss = gloss; vColor = color;\n#ifdef USE_INSTANCING_COLOR\n vColor *= mix(vec3(1.), instanceColor, paint);\n#endif');
    sh.uniforms.uLamp = U.uLamp;   // at night the bridge lamps light the traffic from above
    sh.fragmentShader = 'uniform float uLamp; varying float vGloss;\n' + sh.fragmentShader.replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vGloss;').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * vec3(1., .9, .72) * uLamp * (.010 + .022 * clamp(dot(normalize(vNormal), normalize((viewMatrix * vec4(0., 1., 0., 0.)).xyz)), 0., 1.));'); };
  finish(snowy(bounce(mat), .6, .06), 'none', { coat: '1. - smoothstep(.35, .75, vGloss)', rough: 'vGloss * .35', key: 'car' });
  return coated = mat;
}
// Cars standing still: { kind, col, x, n, y, h: which way the nose points, from north to the east }
export function parked(list, cell = 60, far = 85) {
  const G = new THREE.Group(), M = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), lots = new Map(); for (const c of list) { const k = Math.round(c.x / cell) + ',' + Math.round(c.n / cell) + c.kind; lots.has(k) ? lots.get(k).push(c) : lots.set(k, [c]); }
  for (const own of lots.values()) { const kind = own[0].kind, fill = g => { const m = new THREE.InstancedMesh(g, paintwork(), own.length); own.forEach((c, i) => { m.setMatrixAt(i, M.compose(new THREE.Vector3(c.x, c.y, -c.n), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI - c.h), one)); m.setColorAt(i, new THREE.Color(c.col)); }); m.castShadow = m.receiveShadow = true; m.computeBoundingSphere(); G.add(m); return m; }, rough = fill(mergeGeometries(SHAPES[kind]().o)), { center, radius } = rough.boundingSphere, reach = window.__small ? Math.min(30, far) : far; let good = null;
    near.push(p => { const d = p.distanceTo(center) - radius; if (d < reach * 1.5 && !good && detail()[kind] && d < reach) good = fill(fine[kind]); if (good) { const on = d < (good.visible ? reach * 1.15 : reach); good.visible = on; rough.visible = !on; } }); }
  return G; }

export function traffic({ from, to, onDeck, plaza }, count = 72) {
  const g = new THREE.Group(), R = rng(21), LEN = to - from, cars = [], pick = l => { let t = R() * l.reduce((a, [, w]) => a + w, 0); for (const [v, w] of l) if ((t -= w) <= 0) return v; return l[0][0]; };
  const mat = paintwork();
  const half = count >> 1; for (let i = 0; i < count; i++) { const kind = pick([['sedan', 26], ['suv', 34], ['pickup', 20], ['van', 9], ['semi', 11]]), semi = kind === 'semi', lane = semi || R() < .78 ? OUT : IN; cars.push({ kind, dir: i % 2 ? 1 : -1, s: ((i >> 1) + .15 + R() * .7) / half * LEN, v: semi ? 14 + R() * 1.5 : 18 + R() * 3.5, lane, x: lane, booth: LANES[semi ? 3 : R() * 4 | 0], color: semi ? RIG[R() * RIG.length | 0] : pick(PAINT) }); }
  for (const kind of Object.keys(SHAPES)) { const own = cars.filter(c => c.kind === kind); if (!own.length) continue; const { o, len, y } = SHAPES[kind](), m = new THREE.InstancedMesh(mergeGeometries(o), mat, own.length); m.castShadow = m.receiveShadow = true; m.frustumCulled = false; m.name = kind; own.forEach((c, i) => { Object.assign(c, { m, i, len, y, now: c.v, w: kind === 'semi' ? .8 : .62 }); m.setColorAt(i, new THREE.Color(c.color)); }); g.add(m); }
  const MOST = window.__small ? 4 : 14, good = {}, NONE = new THREE.Matrix4().makeScale(0, 0, 0), eye = new THREE.Vector3(0, 1e5, 0), paints = cars.map(c => new THREE.Color(c.color)), reach = window.__small ? 40 : 110; near.push(p => g.worldToLocal(eye.copy(p)));   // those right beside the camera are drawn in the detailed shape
  const cl = lights(cars.flatMap(c => [-1, 1, -1, 1].map((_, k) => ({ p: [0, 0, 0], c: k < 2 ? 0xfff4dc : 0xff1a10, r: k < 2 ? .12 : .1, k: k < 2 ? 1.2 : .62 })))); g.add(cl);

  // Everyone keeps a distance; a faster driver moves to the inner lane, passes and comes back.
  const ahead = (c, lane, all) => { let gap = 1e9, who = null; for (const o of all) { if (o === c || o.dir !== c.dir || o.lane !== lane) continue; const d = ((o.s - c.s) % LEN + LEN) % LEN - (o.len + c.len) / 2; if (d < gap) { gap = d; who = o; } } return { gap, who }; };
  const free = (c, lane, all, f, b) => all.every(o => { if (o === c || o.dir !== c.dir || o.lane !== lane) return true; let d = ((o.s - c.s) % LEN + LEN) % LEN; if (d > LEN / 2) d -= LEN; const r = (o.len + c.len) / 2; return d > 0 ? d - r > f : -d - r > b; });
  // At the toll plaza everyone spreads out over the lanes, slows down, pays and closes up again
  const across = (c, u, x) => lerp(x, c.booth, 1 - smooth(26, 105, Math.abs(u - plaza))), toll = (c, u) => { const d = (plaza - u) * c.dir; return d > 5 ? Math.sqrt(3 + 3.4 * (d - 5)) : d > -7 ? 1.7 : 99; };
  const M = new THREE.Matrix4(), a = new THREE.Vector3(), b = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), top = new THREE.Vector3();
  function update(dt) {
    const all = cars, lp = cl.geometry.attributes.position;
    for (const k in good) good[k].count = 0; const low = eye.y < 200;
    cars.forEach((c, n) => {
      const { gap, who } = ahead(c, c.lane, all), other = c.lane === OUT ? IN : OUT; let want = c.v; c.hold = Math.max(0, (c.hold || 0) - dt);
      if (who && gap < 12 + c.now * 1.4) { want = Math.min(c.v, gap < 9 ? who.now * .85 : who.now); if (!c.hold && c.kind !== 'semi' && c.v > who.now + .8 && free(c, other, all, 34, 24)) { c.lane = other; c.hold = 6; } }
      else if (!c.hold && c.lane === IN && free(c, OUT, all, 70, 22)) { c.lane = OUT; c.hold = 6; }
      want = Math.min(want, toll(c, c.dir > 0 ? from + c.s : to - c.s)); c.now += clamp(want - c.now, -4 * dt, 1.6 * dt); c.s = (c.s + c.now * dt) % LEN; const step = clamp(c.lane - c.x, -1.3 * dt, 1.3 * dt); c.x += step;
      const u = c.dir > 0 ? from + c.s : to - c.s, x = c.dir * across(c, u, c.x); a.copy(onDeck(u, x, .02)); b.copy(onDeck(u + c.dir, c.dir * across(c, u + c.dir, c.x) + (dt ? c.dir * step / dt / Math.max(c.now, 5) : 0), .02)).sub(a).normalize(); side.crossVectors(up, b).normalize(); M.makeBasis(side, top.crossVectors(b, side), b).setPosition(a); let f = null; if (low && c.kind !== 'semi' && a.distanceTo(eye) < reach && detail()[c.kind]) { f = good[c.kind]; if (!f) { f = good[c.kind] = new THREE.InstancedMesh(fine[c.kind], mat, MOST); f.setColorAt(0, paints[n]); f.castShadow = f.receiveShadow = true; f.frustumCulled = false; f.count = 0; g.add(f); } if (f.count >= MOST) f = null; } if (f) { f.setMatrixAt(f.count, M); f.setColorAt(f.count++, paints[n]); f.instanceColor.needsUpdate = true; } c.m.setMatrixAt(c.i, f ? NONE : M);
      const h = c.len / 2 + .12; for (let k = 0; k < 4; k++) { const f = k < 2 ? h : -h, sx = (k % 2 ? 1 : -1) * c.w; lp.setXYZ(n * 4 + k, a.x + b.x * f + side.x * sx, a.y + b.y * f + c.y[k < 2 ? 0 : 1], a.z + b.z * f + side.z * sx); }
    });
    g.children.forEach(m => { if (m.isInstancedMesh) m.instanceMatrix.needsUpdate = true; }); lp.needsUpdate = true;
  }
  update(0); g.userData = { update, cars }; return g;
}

// Cars going round a few streets: P = the corners of the way [x, n], lay = the height of the ground
export function rounds(P, lay, count) {
  const G = new THREE.Group(), R = rng(63), c = new THREE.CatmullRomCurve3(P.map(([x, n]) => new THREE.Vector3(x, 0, -n)), true, 'catmullrom', .12); c.arcLengthDivisions = 900; const LEN = c.getLength(), kinds = ['sedan', 'suv', 'pickup', 'suv', 'van'], cars = Array.from({ length: count }, (_, i) => ({ kind: kinds[i % 5], s: (i + R() * .6) / count * LEN, v: 7 + R() * 2, now: 7, col: PAINT[R() * 6 | 0][0] }));
  for (const k of new Set(cars.map(q => q.kind))) { const own = cars.filter(q => q.kind === k), s = SHAPES[k](), m = new THREE.InstancedMesh(mergeGeometries(s.o), paintwork(), own.length); m.frustumCulled = false; m.castShadow = m.receiveShadow = true; own.forEach((q, i) => { Object.assign(q, { m, i, len: s.len, y: s.y }); m.setColorAt(i, new THREE.Color(q.col)); }); G.add(m); }
  const cl = lights(cars.flatMap(() => [0, 1, 2, 3].map(k => ({ p: [0, 0, 0], c: k < 2 ? 0xfff4dc : 0xff1a10, r: k < 2 ? .11 : .09, k: k < 2 ? .8 : .45 })))); G.add(cl); const M = new THREE.Matrix4(), a = new THREE.Vector3(), b = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), side = new THREE.Vector3(), q = new THREE.Vector3(), lp = cl.geometry.attributes.position;
  G.userData.update = dt => { cars.forEach((o, n) => { const f = cars[(n + 1) % count], gap = ((f.s - o.s) % LEN + LEN) % LEN - 5.5; c.getPointAt((o.s + 7) / LEN % 1, q); c.getTangentAt(o.s / LEN % 1, b); c.getTangentAt((o.s + 9) / LEN % 1, a); const turn = 1 - a.dot(b), want = Math.min(o.v * (1 - .62 * clamp(turn * 3)), Math.max(0, (gap - 3) * .8)); o.now += clamp(want - o.now, -5 * dt, 2 * dt); o.s = (o.s + o.now * dt) % LEN; c.getPointAt(o.s / LEN, a); c.getTangentAt(o.s / LEN, b); const h = .5 * (lay(a.x + b.x * 1.5, -a.z - b.z * 1.5) + lay(a.x - b.x * 1.5, -a.z + b.z * 1.5)), rise = lay(a.x + b.x * 1.5, -a.z - b.z * 1.5) - lay(a.x - b.x * 1.5, -a.z + b.z * 1.5); a.y = h + .18; b.y = rise / 3; b.normalize(); side.crossVectors(up, b).normalize(); M.makeBasis(side, q.crossVectors(b, side), b).setPosition(a); o.m.setMatrixAt(o.i, M); o.m.instanceMatrix.needsUpdate = true; const e = o.len / 2 + .1; for (let k = 0; k < 4; k++) { const g = k < 2 ? e : -e, x = (k % 2 ? 1 : -1) * .62; lp.setXYZ(n * 4 + k, a.x + b.x * g + side.x * x, a.y + b.y * g + o.y[k < 2 ? 0 : 1], a.z + b.z * g + side.z * x); } }); lp.needsUpdate = true; };
  G.userData.update(0); return G;
}
