// Where the bridge meets the land: Interstate 75 through Mackinaw City, and in the north the rock causeway, its small bridge and the toll plaza.
// Lines from OpenStreetMap, widths and layout from the USGS aerial photo. The road carries on where the deck ends, in the same measure u.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { AXIS, Beams, U, bounce, snowy, canvasTex, clamp, lerp, lights, rng, smooth, thin } from './util.js';
import { finish, wet } from './surface.js';
import { FLOOR, surfaced } from './tiles.js';
import { WALL, under } from './overpass.js';

// [metres east, metres north of the middle of the bridge, height of the road, half its width]
const S_LINE = [[-342, -3168.6, 10.4, 8.1], [-346, -3212, 10.1, 9], [-354, -3290, 8.4, 9.5], [-361, -3368, 7.5, 9.5], [-369, -3446, 7.9, 9.5], [-376, -3520, 9, 10], [-385, -3594, 10.8, 10], [-396, -3690, 14.2, 10], [-400, -3727, 15, 10], [-405, -3782, 15, 10], [-412, -3864, 13.2, 10], [-421, -3939, 13.2, 10], [-432, -4054, 14.3, 10], [-440, -4118, 12.2, 10], [-457, -4300, 9.6, 10], [-474, -4470, 7.4, 10], [-502, -4755, 9, 10]];
const N_LINE = [[231, 2387.9, 11, 8.1], [243, 2480, 10.2, 9], [256, 2590, 8.9, 9.2], [269, 2694, 7.8, 9.2], [304, 3030, 6.9, 9.2], [337.5, 3357, 6.9, 9.2], [340.5, 3384, 6.8, 9.2], [347, 3450, 6.1, 9.6], [348.5, 3520, 5.4, 13], [343, 3565, 5.2, 20], [338.5, 3600, 5.1, 27], [335.5, 3640, 5.3, 30], [334, 3660, 5.5, 30.5], [331, 3682, 5.8, 29.5], [325, 3715, 6.7, 26], [318, 3755, 7.8, 23], [313, 3790, 8.8, 21], [307, 3830, 10.2, 20], [301, 3880, 12.2, 20], [293, 3940, 14.2, 20], [279, 4020, 16.4, 19], [261, 4120, 18.8, 18], [244, 4190, 20.8, 17], [232, 4245, 22.8, 16]];
const GAPS = [[3359, 3382], [-3214, -3100], [-3780, -3728], [-3937, -3867]];   // short bridges: nothing under the road there
export const ROCK = [2372, 3432];   // the causeway, metres north
const cs = Math.cos(AXIS), sn = Math.sin(AXIS), STEP = 5;
function walk(line, u0, dir) {   // a smooth line through the points, cut into even steps, in the bridge's own frame
  const c = new THREE.CatmullRomCurve3(line.map(([x, n, y]) => new THREE.Vector3(x * cs - n * sn, y, -(x * sn + n * cs))), false, 'centripetal'); c.arcLengthDivisions = 1500; const L = c.getLength(), N = Math.round(L / STEP), out = [];
  for (let i = 0; i <= N; i++) { const p = c.getPointAt(i / N), t = c.getTangentAt(i / N).multiplyScalar(dir), n = p.x * -sn - p.z * cs, x = p.x * cs - p.z * sn; let k = 0; while (k < line.length - 2 && (n - line[k + 1][1]) * dir > 0) k++; const a = line[k], b = line[k + 1], f = clamp((n - a[1]) / (b[1] - a[1])); out.push({ p, r: new THREE.Vector3(-t.z, 0, t.x).normalize(), n, x, w: lerp(a[3], b[3], f), gap: GAPS.some(([g, h]) => n > g && n < h) }); }
  return { out, u0, dir, L, d: L / N };
}
let P = null;
function paths(SOUTH, NORTH) { return P ??= { s: walk(S_LINE, SOUTH, -1), n: walk(N_LINE, NORTH, 1), SOUTH, NORTH }; }
const at = (q, u) => { const k = clamp((u - q.u0) * q.dir / q.d, 0, q.out.length - 1.001), i = Math.floor(k), f = k - i, a = q.out[i], b = q.out[i + 1]; return { p: a.p.clone().lerp(b.p, f), r: a.r.clone().lerp(b.r, f), w: lerp(a.w, b.w, f) }; };
export function road(SOUTH, NORTH, onDeck) {   // the whole way: city street level, bridge, causeway, plaza and up the hill
  const q = paths(SOUTH, NORTH), plaza = q.n.u0 + q.n.d * q.n.out.reduce((b, s, i, l) => Math.abs(s.n - 3658.5) < Math.abs(l[b].n - 3658.5) ? i : b, 0);
  const on = (u, x = 0, dy = 0) => { if (u >= SOUTH && u <= NORTH) return onDeck(u, x, dy); const a = at(u < SOUTH ? q.s : q.n, u), v = a.p.addScaledVector(a.r, x); v.y += dy; return v; };
  return { on, from: SOUTH - q.s.L + 8, to: NORTH + q.n.L - 8, plaza };
}
export const LANES = [2.8, 8.4, 14, 19.6];   // the middle of each toll lane

// The height grid under the road: made level with it, and the lumps where the causeway stood taken out (it is built of rock below)
export function level(a, b, step) {
  const { s, n } = P ?? paths(-3187, 2399), cell = b.cell, pad = cell * step * 1.1 + 2;
  const best = new Map(); for (const q of [...s.out, ...n.out]) { const R = q.w + pad + 34, c0 = Math.floor((q.x - R - b.x0) / cell), c1 = Math.ceil((q.x + R - b.x0) / cell), r0 = Math.floor((b.n1 - q.n - R) / cell), r1 = Math.ceil((b.n1 - q.n + R) / cell);
    for (let r = Math.max(0, r0); r <= Math.min(b.h - 1, r1); r++) for (let c = Math.max(0, c0); c <= Math.min(b.w - 1, c1); c++) { const x = b.x0 + (c + .5) * cell, m = b.n1 - (r + .5) * cell, d = Math.hypot(x - q.x, m - q.n), k = r * b.w + c, o = best.get(k); if (!o || d < o.d) best.set(k, { d, q, m }); } }
  for (const [k, { d, q, m }] of best) { const h = a[k] / 50; if (q.n < 0 && m > WALL - 26) { const x = b.x0 + (k % b.w + .5) * cell, e = Math.abs(x + 342 - (m + 3168.6) * .1), f = (1 - smooth(26, 46, e)) * smooth(-3075, -3125, m); if (f > 0) a[k] = Math.round(lerp(Math.min(h, under(m) + 1), under(m), f) * 50); continue; } if (q.gap && q.n < 0) continue;
    if (m > 2300 && m < ROCK[1] - 12) { if (h > -2.4) a[k] = -2.4 * 50 - Math.min(d, 60); continue; }
    const f = 1 - smooth(q.w + pad, q.w + pad + 32, d); if (f > 0 && !(h < 0 && d > q.w + 14)) a[k] = Math.round(lerp(h, q.p.y - .6, f) * 50); }
}

export function buildShore(small) {
  const g = new THREE.Group(), R = rng(31), { s, n } = P, box = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

  // ── The road: concrete, its paint, and lamp light after dark. `on` tells the shader how far it is from the plaza ──
  const pos = [], uv = [], ab = [], idx = []; const plazaAt = q => q.n > 0 ? q.n - 3658.5 : 9e3;
  for (const q of [s, n]) { const base = pos.length / 3; q.out.forEach((o, i) => { const w = o.w; [[-w, -1.2], [-w, 0], [w, 0], [w, -1.2]].forEach(([x, y]) => { const v = o.p.clone().addScaledVector(o.r, x); pos.push(v.x, v.y + y + .02, v.z); uv.push(x, q.u0 + q.dir * i * q.d); ab.push(w, plazaAt(o)); }); if (i) for (let k = 0; k < 3; k++) { const a = base + (i - 1) * 4 + k, b = a + 4; q.dir > 0 ? idx.push(a, a + 1, b, a + 1, b + 1, b) : idx.push(a, b, a + 1, a + 1, b, b + 1); } }); }
  let rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); rg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); rg.setAttribute('ab', new THREE.Float32BufferAttribute(ab, 2)); rg.setIndex(idx); rg = rg.toNonIndexed(); rg.computeVertexNormals();
  const slab = new THREE.MeshStandardMaterial({ color: 0x85827b, roughness: .92, side: THREE.DoubleSide });
  slab.onBeforeCompile = sh => { sh.uniforms.uLamp = U.uLamp; sh.uniforms.uSnow = U.uSnow;
    sh.vertexShader = 'attribute vec2 ab; varying vec2 vR, vA; varying float vUp;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vR = uv; vA = ab; vUp = normal.y;');
    sh.fragmentShader = `uniform float uLamp,uSnow; varying vec2 vR, vA; varying float vUp; float rh(vec2 p){ return fract(sin(dot(p, vec2(41.3,289.1))) * 43758.5453); }
      float ln(float d, float w, float a){ return 1. - smoothstep(w, w + a, abs(d)); }\n` + sh.fragmentShader.replace('#include <map_fragment>', `
      float ax = abs(vR.x), up = step(.8, abs(vUp)), aa = fwidth(vR.x) + .02, far = abs(vA.y), dash = step(.62, fract(vR.y / 12.)), wide = smoothstep(11., 15., vA.x), hill = smoothstep(108., 122., vA.y);
      float joint = ln(fract(vR.y / 12.) * 12. - 6., .05, fwidth(vR.y) + .02) * .16; diffuseColor.rgb *= (.93 + .1 * rh(floor(vR * vec2(.27, .083)))) * (1. - joint) * (1. - .13 * (1. - wide) * (ln(ax - 1.5, .3, .8) + ln(ax - 5.2, .3, .8)));
      float white = ln(ax - vA.x + 1., .08, aa) * step(far, 9000.) + ln(ax - 3.9, .08, aa) * dash * (1. - wide) * (1. - hill), yellow = ln(ax - .35, .09, aa) * (1. - wide);
      float lane = min(min(abs(ax), abs(ax - 5.6)), min(min(abs(ax - 11.2), abs(ax - 16.8)), abs(ax - 22.4))); white += (1. - smoothstep(.09, .09 + aa, lane)) * step(far, 58.) * step(ax, 23.);
      white += ln(ax - 5.2, .08, aa) * hill * step(8000., 8000. + vA.y) + ln(ax - 12.6, .08, aa) * dash * hill;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.78), clamp(white, 0., 1.) * .8); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.72,.5,.07), yellow * .8 * step(vA.y, 100.) + yellow * .8 * step(8000., vA.y));
      vec3 lawn = mix(vec3(.13,.15,.065), vec3(.91,.92,.93), uSnow); diffuseColor.rgb = mix(diffuseColor.rgb, lawn, hill * step(vA.y, 8000.) * (1. - smoothstep(4., 4. + aa, ax)));
      diffuseColor.rgb = mix(vec3(.23,.22,.2), diffuseColor.rgb, up); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.9,.91,.92), uSnow * up * max(.8 * smoothstep(vA.x - 3., vA.x, ax), .5 * smoothstep(.35, .7, .6 * abs(fract(vR.x / 1.75) - .5) * 2. + .4 * rh(floor(vR * vec2(1.3, .12))))));`)
      .replace('#include <emissivemap_fragment>', `float lz = (fract(vR.y / 52.) - .5) * 52.; float pool = exp(-lz * lz / 210.); float roof = exp(-vA.y * vA.y / 130.);
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1., .93, .8) * (.08 + .4 * pool + 1.1 * roof + .35 * wide) * uLamp * .032 * mix(.12, 1., up);`); };
  surfaced(wet(bounce(slab)), FLOOR, '.34', .85, { bump: .5, old: .5 }); const rm = new THREE.Mesh(rg, slab); rm.receiveShadow = true; g.add(rm);

  // ── The causeway: a bank of broken rock, open at its small bridge ──
  const speck = canvasTex(256, 256, (c, w, h) => { c.fillStyle = '#8c8a84'; c.fillRect(0, 0, w, h); for (let i = 0; i < 900; i++) { const x = R() * w, y = R() * h, r = 3 + R() * 9, v = 95 + R() * 120 | 0; for (const [dx, dy] of [[0, 0], [w, 0], [-w, 0], [0, h], [0, -h]]) { c.beginPath(); for (let k = 0; k < 6; k++) { const a = k / 6 * 6.28 + i, q = r * (.75 + .4 * ((i * 7 + k * 13) % 10) / 10); c.lineTo(x + dx + Math.cos(a) * q, y + dy + Math.sin(a) * q); } c.closePath(); c.fillStyle = `rgb(${v},${v - 3},${v - 9})`; c.fill(); c.strokeStyle = 'rgba(30,30,32,.55)'; c.lineWidth = 1.4; c.stroke(); } } }); speck.wrapS = speck.wrapT = THREE.RepeatWrapping;
  const stone = new THREE.MeshStandardMaterial({ map: speck, roughness: 1, side: THREE.DoubleSide }); stone.onBeforeCompile = sh => { sh.uniforms.uSnow = U.uSnow; sh.vertexShader = 'varying float vH;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vH = position.y;'); sh.fragmentShader = 'varying float vH; uniform float uSnow;\n' + sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n diffuseColor.rgb *= mix(.32, 1., smoothstep(.5, 1.7, vH)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.91,.92,.93), uSnow * .5 * smoothstep(2., 3.4, vH));'); }; bounce(stone);
  const bp = [], bu = [], bi = [], bank = n.out.filter(o => o.n > ROCK[0] && o.n < ROCK[1]), rocks = []; let open = false, last = -1;
  const row = (o, i) => { const y = o.p.y - .35, k = bp.length / 3, f = [[-1, -3], [-1, y * .45], [-1, y], [1, y], [1, y * .45], [1, -3]]; f.forEach(([q, h]) => { const jag = h < y - .1 && h > -2 ? (R() - .5) * 1.4 : 0, x = q * (o.w + 1.2 + (y - h) * 1.25 + jag), v = o.p.clone().addScaledVector(o.r, x); bp.push(v.x, h + jag * .4, v.z); bu.push((x + q * (y - h) * .6) / 9, i * STEP / 9); }); return k; };
  const cap = (k, turn) => { const m = bp.length / 3; for (let q = 0; q < 6; q++) { const v = bp.slice((k + q) * 3, (k + q) * 3 + 3); bp.push(...v); bu.push(bu[(k + q) * 2], v[1] / 9); } for (let q = 1; q < 5; q++) turn ? bi.push(m, m + q + 1, m + q) : bi.push(m, m + q, m + q + 1); };
  bank.forEach((o, i) => { if (o.gap) { if (open) { cap(last, false); } open = false; return; } const k = row(o, i); if (open) for (let q = 0; q < 5; q++) { const a = last + q, b = k + q; bi.push(a, a + 1, b, a + 1, b + 1, b); } else cap(k, true); open = true; last = k;
    for (let j = 0; j < (small ? 4 : 13); j++) { const q = R() < .5 ? -1 : 1, h = lerp(-.6, o.p.y - .7, R() ** 1.2), v = o.p.clone().addScaledVector(o.r, q * (o.w + 1.3 + (o.p.y - .35 - h) * 1.25)); v.y = h; v.x += (R() - .5) * 2; v.z += (R() - .5) * 5; rocks.push({ v, r: .35 + R() ** 2.4 * 1.05 }); } });
  const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.Float32BufferAttribute(bp, 3)); bg.setAttribute('uv', new THREE.Float32BufferAttribute(bu, 2)); bg.setIndex(bi); bg.computeVertexNormals(); const bm = new THREE.Mesh(bg, stone); bm.castShadow = bm.receiveShadow = true; g.add(bm);
  const ico = new THREE.IcosahedronGeometry(1, 0), rk = new THREE.InstancedMesh(ico, snowy(bounce(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true })), .9, .1), rocks.length), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), C = new THREE.Color();
  rocks.forEach(({ v, r }, i) => { Q.setFromEuler(E.set(R() * 6, R() * 6, R() * 6)); M.compose(v, Q, new THREE.Vector3(r * (1 + R() * .6), r * .8, r)); rk.setMatrixAt(i, M); const k = (v.y < .8 ? .1 : .2) + R() * .16; rk.setColorAt(i, C.setRGB(k, k * .97, k * .92)); }); rk.castShadow = !small; rk.receiveShadow = true; rk.frustumCulled = false; g.add(rk);

  // ── Guard rails, lamps and the plaza's tall lights ──
  const rail = new Beams(), poles = new Beams(), L = [], V = (o, x, y) => o.p.clone().addScaledVector(o.r, x).add(new THREE.Vector3(0, y, 0));
  for (const q of [s, n]) for (let i = 0; i + 2 < q.out.length; i += 2) { const a = q.out[i], b = q.out[i + 2]; if (a.w > 10.5 || b.w > 10.5 || a.n < 0 && a.n > WALL - 2) continue; for (const e of [-1, 1]) { rail.add(V(a, e * (a.w - .25), .72), V(b, e * (b.w - .25), .72), .1, .34).add(V(a, e * (a.w - .2), 0), V(a, e * (a.w - .2), .8), .14); } }
  for (const q of [s, n]) for (let i = 6; i < q.out.length; i += 10) { const a = q.out[i]; if (a.w > 14 && a.n < 3780 && a.n > 0) continue; for (const e of a.w > 14 ? [-1, 1] : [i % 20 === 6 ? -1 : 1]) { const b = V(a, e * (a.w + .5), 0), t = V(a, e * (a.w + .5), 9.5), h = V(a, e * (a.w - 2.4), 10.4); poles.add(b, t, .18).add(t, h, .13); L.push({ p: h, c: 0xfff0d2, r: .42, k: 1.4 }); } }
  const k0 = n.out.reduce((b, o, i, l) => Math.abs(o.n - 3658.5) < Math.abs(l[b].n - 3658.5) ? i : b, 0), hub = n.out[k0];
  for (const d of [-70, -34, 34, 68]) for (const e of [-1, 1]) { const o = n.out[k0 + Math.round(d / n.d)], b = V(o, e * (o.w + 2.5), 0), t = V(o, e * (o.w + 2.5), 17); poles.add(b, t, .3); for (const j of [-1, 0, 1]) { const h = V(o, e * (o.w + .8), 17.2).addScaledVector(new THREE.Vector3(o.r.z, 0, -o.r.x), j * 1.4); poles.add(t, h, .14); L.push({ p: h, c: 0xfff3dc, r: .5, k: 1.5 }); } }

  // ── The toll plaza: nine islands with their booths under one long red-edged roof ──
  const parts = [], add = (geo, c) => { const q = geo.index ? geo.toNonIndexed() : geo, m = q.attributes.position.count, col = new Float32Array(m * 3); C.set(c); for (let i = 0; i < m; i++) col.set([C.r, C.g, C.b], i * 3); q.deleteAttribute('uv'); q.setAttribute('color', new THREE.BufferAttribute(col, 3)); parts.push(q); };
  const RED = 0x86382c, CREAM = 0xd8d1be, GLASS = 0x1a262e, KERB = 0xb5b0a4, YEL = 0xe0a712, DARK = 0x3a3d40;
  add(box(61, 1.35, .3, 0, 6.35, -4.75), RED); add(box(61, 1.35, .3, 0, 6.35, 4.75), RED); for (const e of [-1, 1]) add(box(.3, 1.35, 9.8, e * 30.35, 6.35, 0), RED); add(box(60.6, .3, 9.4, 0, 6.6, 0), DARK); add(box(60.6, .12, 9.4, 0, 5.76, 0), 0xe4e0d4); add(box(61.2, .14, .5, 0, 7.08, -4.75), 0x5f6467); add(box(61.2, .14, .5, 0, 7.08, 4.75), 0x5f6467); for (const x of [-21, -7, 7, 21]) add(box(2.2, .9, 1.8, x, 7.2, .6), 0x8d9295);
  for (let i = -4; i <= 4; i++) { const x = i * 5.6;
    add(box(1.7, .24, 18, x, .12, 0), KERB); for (const e of [-1, 1]) { add(new THREE.CylinderGeometry(.85, .85, .24, 16).translate(x, .12, e * 9), KERB); add(new THREE.CylinderGeometry(.2, .2, 1.25, 12).translate(x, .75, e * 8.9), YEL); add(new THREE.CylinderGeometry(.16, .16, 1.1, 10).translate(x + .55, .7, e * 7.4), YEL); add(new THREE.CylinderGeometry(.16, .16, 1.1, 10).translate(x - .55, .7, e * 7.4), YEL); add(box(.9, .95, 2.1, x, .7, e * 5.9), 0x9d9a91); add(box(.34, 5.5, .34, x, 3, e * 3.9), CREAM); }
    add(box(1.5, 1.05, 3, x, .76, 0), CREAM); add(box(1.4, 1.15, 2.9, x, 1.85, 0), GLASS); for (const a of [-1, 1]) for (const b of [-1, 0, 1]) add(box(.09, 1.15, .1, x + a * .72, 1.85, b * 1.46), CREAM); add(box(1.75, .22, 3.4, x, 2.53, 0), DARK);
    L.push({ p: [x, 2.1, 0], c: 0xffd9a0, r: .5, k: .7 }); }
  for (const x of [-30, -26, 26, 30]) for (const e of [-1, 1]) if (Math.abs(x) === 30) add(box(.4, 5.8, .4, x, 2.9, e * 3.9), CREAM);
  const lanes = [...LANES, 26.2].flatMap(x => [-x, x]); for (const x of lanes) for (const e of [-1, 1]) { const go = (e > 0) === (x > 0); add(box(1.05, 1.05, .16, x, 6.35, e * 4.98), 0x16191b); L.push({ p: [x, 6.35, e * 5.12], c: go ? 0x36ff86 : 0xff2a1c, r: .3, k: 1.3 }); }   // e > 0 faces south, to the northbound traffic
  for (const x of lanes) for (const z of [-2.6, 2.6]) L.push({ p: [x, 5.6, z], c: 0xfff4e0, r: .45, k: 1.1 });
  const pm = new THREE.Mesh(mergeGeometries(parts), finish(snowy(bounce(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .62 })), .95, .05), 'paint', { coat: '.3' })); pm.castShadow = pm.receiveShadow = true;
  const shine = pm.material.onBeforeCompile; pm.material.onBeforeCompile = (sh, r) => { shine(sh, r); sh.uniforms.uLamp = U.uLamp; sh.fragmentShader = 'uniform float uLamp;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * vec3(1.,.93,.8) * uLamp * .018;'); };
  const plaza = new THREE.Group(), fwd = new THREE.Vector3(hub.r.z, 0, -hub.r.x); plaza.matrixAutoUpdate = false; const lamps = L.splice(L.findIndex(l => Array.isArray(l.p)));
  plaza.matrix.makeBasis(hub.r, new THREE.Vector3(0, 1, 0), fwd.clone().negate()).setPosition(hub.p); plaza.add(pm, lights(lamps)); g.add(plaza);
  g.add(rail.build(thin(bounce(new THREE.MeshStandardMaterial({ color: 0xb9bdbd, roughness: .7 })), .1), { cast: false }), poles.build(thin(bounce(new THREE.MeshStandardMaterial({ color: 0xa4abad, roughness: .6 })), .15), { cast: false }), lights(L));
  return g;
}
