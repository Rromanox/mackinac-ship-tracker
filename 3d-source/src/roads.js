// The streets of Mackinaw City: where they run and what they are comes from OpenStreetMap, how wide they are was measured on the aerial photo.
// Pavement, lane lines, crosswalks and parking stalls are drawn in the shader, so they stay sharp from any height.
import * as THREE from 'three';
import { tiled } from './tiles.js';
import { U, bounce, late, rest } from './util.js';
import { wet } from './surface.js';

const open = a => { const P = []; let x = 0, n = 0; for (let i = 0; i < a.length; i += 2) P.push([(x += a[i]) / 10, (n += a[i + 1]) / 10]); return P; };
const NORTH = -3090;   // from here on the approach to the bridge is built in bridge.js

export async function roads(data, lay) {
  const flat = mk(), decks = mk(), all = data.r.map(([k, lanes, one, w, b, p]) => ({ k, lanes, one, w: w / 10, b, p: open(p) })), key = q => Math.round(q[0] * 2) + ',' + Math.round(q[1] * 2), arms = new Map();
  function mk() { return { pos: [], nor: [], way: [], kind: [], idx: [] }; }
  for (const o of all) if (o.k < 4) o.p.forEach((q, i) => { const e = arms.get(key(q)) || { n: 0, w: 0 }; e.n += i && i < o.p.length - 1 ? 2 : 1; e.w = Math.max(e.w, o.w); arms.set(key(q), e); });
  const vert = (m, x, y, n, a, s, half, k, lanes, clear) => { m.pos.push(x, y, -n); m.nor.push(0, 1, 0); m.way.push(a, s, half); m.kind.push(k, lanes, clear); return m.pos.length / 3 - 1; };
  for (const o of all) {
    if (late()) await rest(); let p = o.p; if (p.length < 2 || o.k === 0 && !o.b && p.every(q => q[1] > NORTH)) continue;
    if (o.k < 2) for (let t = 0; t < 2 && p.length > 2; t++) { const q = [p[0]]; for (let i = 0; i < p.length - 1; i++) { const [a, b] = [p[i], p[i + 1]]; q.push([a[0] * .75 + b[0] * .25, a[1] * .75 + b[1] * .25], [a[0] * .25 + b[0] * .75, a[1] * .25 + b[1] * .75]); } q.push(p.at(-1)); p = q; }   // motorway and ramps run in curves
    let len = 0; const at = [0], cross = []; for (let i = 1; i < p.length; i++) at.push(len += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1])); if (o.k > 1 && o.k < 4) p.forEach((q, i) => { const e = arms.get(key(q)); if (e?.n > 2) cross.push([at[i], e.w / 2 + 1.5]); });
    const Q = []; for (let i = 0; i < p.length - 1; i++) { const n = Math.max(1, Math.ceil((at[i + 1] - at[i]) / 5)); for (let j = 0; j < n; j++) { const t = j / n; Q.push([p[i][0] + (p[i + 1][0] - p[i][0]) * t, p[i][1] + (p[i + 1][1] - p[i][1]) * t, at[i] + (at[i + 1] - at[i]) * t]); } } Q.push([...p.at(-1), len]);
    const m = o.b ? decks : flat, half = o.w / 2, y0 = lay(...p[0]), y1 = lay(...p.at(-1)); let last = null;
    Q.forEach(([x, n, s], i) => { const a = Q[Math.max(0, i - 1)], b = Q[Math.min(Q.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, dx = (b[1] - a[1]) / l, dn = -(b[0] - a[0]) / l, clear = Math.min(60, ...cross.map(([q, r]) => Math.abs(s - q) - r)), deck = y0 + (y1 - y0) * s / (len || 1) + .25, lift = .1 + (o.k < 3 ? .04 : 0);
      const row = [-1, 0, 1].map(t => { const X = x + dx * half * t, N = n + dn * half * t; return vert(m, X, o.b ? deck : lay(X, N) + lift, N, half * t, s, half, o.k, o.lanes || (o.one ? 1 : 2), clear); });
      if (last && !(o.k === 0 && !o.b && n > NORTH)) for (const j of [0, 1]) m.idx.push(last[j], last[j + 1], row[j], last[j + 1], row[j + 1], row[j]);
      if (o.b) { const wall = [-1, 1].map(t => [0, 1].map(v => { const c = vert(m, x + dx * (half + .3) * t, deck + (v ? .75 : -1.5), n + dn * (half + .3) * t, 0, s, 9, 10, 0, 0); m.nor.splice(-3, 3, dx * t, 0, -dn * t); return c; })); if (last) wall.forEach((w, j) => m.idx.push(last.wall[j][0], w[0], last.wall[j][1], w[0], w[1], last.wall[j][1])); row.wall = wall; }
      last = row; });
  }
  // parking lots under the streets, crosswalks over them
  const lots = mk(); for (const [gravel, raw] of data.p) { if (late()) await rest(); const P = open(raw); if (P.length > 3 && Math.hypot(P[0][0] - P.at(-1)[0], P[0][1] - P.at(-1)[1]) < .3) P.pop(); let best = 0, ang = 0; P.forEach((q, i) => { const r = P[(i + 1) % P.length], l = Math.hypot(r[0] - q[0], r[1] - q[1]); if (l > best) { best = l; ang = Math.atan2(r[1] - q[1], r[0] - q[0]); } }); const [ox, on] = P[0], c = Math.cos(ang), s = Math.sin(ang);
    const put = ([x, n]) => vert(lots, x, lay(x, n) + .07, n, -(x - ox) * s + (n - on) * c, (x - ox) * c + (n - on) * s, 0, gravel ? 7.5 : 9, 0, 0), split = (A, B, C, d) => { const L = [[A, B, C], [B, C, A], [C, A, B]].map(t => [Math.hypot(t[0][0] - t[1][0], t[0][1] - t[1][1]), t]).sort((a, b) => b[0] - a[0])[0]; if (L[0] < 14 || d > 12) { lots.idx.push(put(A), put(B), put(C)); return; } const [q, r, t] = L[1], m = [(q[0] + r[0]) / 2, (q[1] + r[1]) / 2]; split(q, m, t, d + 1); split(m, r, t, d + 1); };
    for (const t of THREE.ShapeUtils.triangulateShape(P.map(q => new THREE.Vector2(q[0], q[1])), [])) split(...t.map(i => P[i]), 0); }
  const off = lots.pos.length / 3; for (const k of ['pos', 'nor', 'way', 'kind']) { const a = lots[k]; flat[k] = a.concat(flat[k]); } flat.idx = lots.idx.concat(flat.idx.map(i => i + off));
  for (const raw of data.c) { const P = open(raw), [a, b] = [P[0], P.at(-1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l < 4 || l > 34) continue; const dx = (b[1] - a[1]) / l * 1.5, dn = -(b[0] - a[0]) / l * 1.5, n = Math.max(2, Math.ceil(l / 4)); let last = null; for (let i = 0; i <= n; i++) { const t = i / n, x = a[0] + (b[0] - a[0]) * t, q = a[1] + (b[1] - a[1]) * t, row = [-1, 1].map(e => vert(flat, x + dx * e, lay(x + dx * e, q + dn * e) + .16, q + dn * e, 1.5 * e, l * t, 1.5, 8, 0, l)); if (last) flat.idx.push(last[0], last[1], row[0], last[1], row[1], row[0]); last = row; } }

  const paint = deck => { const m = new THREE.MeshStandardMaterial({ roughness: .95, transparent: !deck, depthWrite: deck, side: THREE.DoubleSide, polygonOffset: !deck, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }); m.onBeforeCompile = sh => { tiled(sh); sh.uniforms.uSnow = U.uSnow;
    sh.vertexShader = 'attribute vec3 way, kind; varying vec3 vWay, vKd; varying vec2 vXZ;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vWay = way; vKd = kind; vXZ = position.xz;');
    sh.fragmentShader = `uniform float uSnow; vec3 tN = vec3(0.); varying vec3 vWay, vKd; varying vec2 vXZ; float rh(vec2 p){ p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 7.); } float rn(vec2 p){ vec2 i = floor(p), f = fract(p); f *= f * (3. - 2. * f); return mix(mix(rh(i), rh(i + vec2(1,0)), f.x), mix(rh(i + vec2(0,1)), rh(i + vec2(1,1)), f.x), f.y); }
      float line(float d, float w, float a){ return clamp((w * .5 + a * .5 - abs(d)) / a, 0., 1.) * min(1., w / a + .4); }\n` + sh.fragmentShader.replace('#include <color_fragment>', `
      float k = vKd.x, A = vWay.x, s = vWay.y, H = vWay.z, aa = max(fwidth(A), .02), as = max(fwidth(s), .02), px = max(length(dFdx(vXZ)), length(dFdy(vXZ))), near = 1. - smoothstep(.12, .8, px), edge = H > 0. ? H - abs(A) : 9.;
      vec3 c = k < .5 ? vec3(.27, .265, .25) : k < 1.5 ? vec3(.23, .225, .215) : k < 2.5 ? vec3(.165, .166, .168) : k < 3.5 ? vec3(.2, .199, .195) : k < 4.5 ? vec3(.19, .188, .182) : k < 5.5 ? vec3(.36, .345, .315) : k < 6.5 ? vec3(.42, .41, .385) : k < 7.8 ? vec3(.33, .295, .235) : k < 8.5 ? vec3(.8) : k < 9.5 ? vec3(.195, .195, .196) : vec3(.4, .39, .37); float al = 1.;
      c *= .86 + .28 * rn(vXZ * .11); { float close = 1. - smoothstep(.06, .7, px); if (close > 0.) { float ly = k > 4.5 && k < 6.5 || k > 9.5 ? 4. : 3.; vec2 q = vXZ * (ly > 3.5 ? .42 : .3), dx = dFdx(q), dy = dFdy(q); c *= mix(vec3(1.), tileC(ly, q, dx, dy), close * .85); tN = vec3(tileN(ly, q, dx, dy).xy * close, 1.); } } if (k > 1.5 && k < 4.5 || k > 8.5 && k < 9.5) { float pt = step(.86, rn(floor(vXZ / vec2(9., 7.)) * 3.7)); c *= 1. - .16 * pt * near; float cr = abs(rn(vXZ * .33) - .5); c *= 1. - .3 * near * (1. - smoothstep(.0, .012 + px * .05, cr)); }   /* patches and cracks */
      if (k < 4.5) { float lane = k < 1.5 ? 3.66 : min(3.6, H), u = abs(abs(fract(A / lane + (k < 1.5 ? .5 * vKd.y : 0.)) - .5) - .24) * lane; c *= 1. + .1 * smoothstep(.55, .1, u); }
      if (k > 4.5 && k < 6.5) c *= 1. - .22 * near * line(fract(s / 1.5) * 1.5 - .75, .05, as);
      vec3 white = vec3(.78), yel = vec3(.72, .47, .06); float w = 0., y = 0.;
      if (k < 1.5) { float n = max(vKd.y, 1.), out0 = n * 1.83; w = line(A - out0, .15, aa); y = line(A + out0, .15, aa); if (n > 1.5) for (float i = 1.; i < n; i += 1.) w = max(w, line(A + out0 - i * 3.66, .13, aa) * smoothstep(-as, as, 3. - mod(s, 12.))); }
      else if (k < 2.5) { float on = smoothstep(0., .5, vKd.z); y = max(line(A - .17, .12, aa), line(A + .17, .12, aa)) * on; if (H > 7.) { float e = abs(A) - (H - 2.4); w = max(line(e, .1, aa), step(0., e) * line(fract(s / 6.4) * 6.4 - 3.2, .1, as)) * smoothstep(4., 5., vKd.z); } w = max(w, step(0., A) * step(.25, A) * line(vKd.z - .6, .45, max(fwidth(vKd.z), .02)) * step(vKd.z, 3.)); }
      else if (k > 7.8 && k < 8.5) { al = smoothstep(-as, as, .3 - abs(fract(s / 1.25) - .5)) * .92; }
      else if (k > 8.5 && k < 9.5) { float r = mod(A, 18.4), st = step(r, 5.4) + step(12.9, r); w = st * line(fract(s / 2.75) * 2.75 - 1.375, .11, as); w = max(w, line(r - 18.3, .11, aa) * .9); }
      float wear = .62 + .38 * rn(vXZ * 1.7); c = mix(c, white, w * wear * .85); c = mix(c, yel, y * wear * .92);
      if (k < 7.8 && ${deck ? 'false' : 'true'}) al *= smoothstep(0., k > 6.5 ? 1.1 : .35 + aa, edge + (rn(vXZ * .8) * .5 + rn(vXZ * 4.) * .5 - .5) * (k > 6.5 ? .7 : k > 4.5 ? .12 : k > 3.5 ? .2 : .08)); if (k > 6.8 && k < 7.8) al *= .85;
      float tr = k < 4.5 ? smoothstep(.75, .3, abs(abs(abs(A) - (H > 3.2 ? 1.85 : 0.)) - .85)) : 0., sn = uSnow * (k < 1.5 ? .55 : k < 2.5 ? .6 : k < 3.5 ? .82 : .9) * (1. - .6 * tr) * (.8 + .3 * rn(vXZ * .5)); c = mix(c, vec3(.86, .88, .9), clamp(sn, 0., 1.) * (k > 7.8 && k < 8.5 ? 0. : 1.)); if (k > 7.8 && k < 8.5) al *= 1. - uSnow * .75;
      diffuseColor = vec4(c, al);`).replace('#include <normal_fragment_maps>', 'normal = normalize(normal + (viewMatrix * vec4(tN.x, 0., tN.y, 0.)).xyz * .7 * (1. - uSnow));\n#include <normal_fragment_maps>'); }; m.customProgramCacheKey = () => 'road' + deck; wet(bounce(m)); return m; };
  const G = new THREE.Group(); for (const [m, deck] of [[flat, false], [decks, true]]) { if (!m.idx.length) continue; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(m.pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(m.nor, 3)); g.setAttribute('way', new THREE.Float32BufferAttribute(m.way, 3)); g.setAttribute('kind', new THREE.Float32BufferAttribute(m.kind, 3)); g.setIndex(m.idx); g.computeBoundingSphere(); const o = new THREE.Mesh(g, paint(deck)); o.receiveShadow = true; o.castShadow = deck; o.renderOrder = deck ? 0 : -1; o.layers.set(1); G.add(o); await rest(); }
  return G;
}
