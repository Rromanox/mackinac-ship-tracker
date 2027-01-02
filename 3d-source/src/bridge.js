// The Mackinac Bridge from its real dimensions. Local frame: x = across (east), y = up, z = -u, where u runs north along the deck.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { traffic } from './cars.js';
import { buildShore, road as wholeRoad } from './shore.js';
import { AIR, AXIS, Beams, U, bounce, snowy, canvasTex, clamp, lights, lerp, rng, thin } from './util.js';
import { finish, skyUniforms, wet } from './surface.js';
import { FLOOR, TAR, surfaced } from './tiles.js';

import { FROM, overpass } from './overpass.js';

export const TOWER = 579.12, BENT = 1127.76, ANCHOR = 1262;           // metres from midspan (3,800 ft main span, 1,800 ft side spans)
export const TOWER_H = 168, DECK_MID = 60.7, SOUTH = -3187, NORTH = 2399;  // 552 ft towers, roadway 199 ft up at midspan, ends from OpenStreetMap
const CABLE_X = 10.4, PANEL = 11.9;                                   // cables 68 ft apart, 39 ft panels
export const deckY = u => { const a = Math.abs(u);
  if (a <= TOWER) return DECK_MID - 5.2 * (a / TOWER) ** 2;
  if (a <= 1290) return lerp(55.5, 43, (a - TOWER) / (1290 - TOWER));
  return u < 0 ? lerp(43, 10.4, (a - 1290) / (-SOUTH - 1290)) : lerp(43, 11, (a - 1290) / (NORTH - 1290)); };
export const cableY = u => { const a = Math.abs(u), top = TOWER_H - .6, low = DECK_MID + 2.6;
  if (a <= TOWER) return low + (top - low) * (a / TOWER) ** 2;
  if (a <= BENT) { const t = (a - TOWER) / (BENT - TOWER); return lerp(top, deckY(BENT) + .6, t) - 4 * 24 * t * (1 - t); }
  return lerp(deckY(BENT) + .6, 33, (a - BENT) / (ANCHOR - BENT)); };
const drift = u => u < -1290 ? -10 * (-u - 1290) / (-SOUTH - 1290) : u > 1290 ? -19 * (u - 1290) / (NORTH - 1290) : 0;  // the approaches bend a few metres west
export const onDeck = (u, x = 0, dy = 0) => new THREE.Vector3(x + drift(u), deckY(u) + dy, -u);
const half = u => Math.abs(u) < ANCHOR ? 9.6 : 7.6;
export const S_PIERS = [-1395, -1485, -1580, -1680, -1850, -2020, -2120, -2215, -2310, -2405, -2500, -2595, -2690, -2785, -2880, -2975];
export const N_PIERS = [1395, 1485, 1580, 1680, 1780, 1880, 1980, 2080, 2180, 2280, 2375];
const depth = u => { const a = Math.abs(u); if (a < ANCHOR) return 11.6; let d = clamp((deckY(u) - 3) * .34, 3, 10.5); for (const p of [-1680, -1850, -2020]) d += 5.5 * Math.exp(-(((u - p) / 20) ** 2)); return d; };

export const WAY = wholeRoad(SOUTH, NORTH, onDeck);   // the same road, with Interstate 75 at both ends

export function buildBridge(small) {
  const g = new THREE.Group(); g.rotation.y = -AXIS; const R = rng(7);
  const green = new THREE.MeshStandardMaterial({ color: 0x1f7354, roughness: .6 }); finish(snowy(bounce(green), .95, .3), 'beam', { coat: '.5' });   // paint matched to the Freighter Cam's daylight pictures: green steel, golden ivory towers
  const speck = canvasTex(256, 256, (c, w, h) => { c.fillStyle = '#fff'; c.fillRect(0, 0, w, h); for (let i = 0; i < 2600; i++) { const v = 170 + R() * 85 | 0; c.fillStyle = `rgba(${v},${v - 4},${v - 10},.22)`; c.fillRect(R() * w, R() * h, 1 + R() * 14, 1 + R() * 3); } for (let i = 0; i < 40; i++) { c.fillStyle = `rgba(80,66,50,${.03 + R() * .08})`; c.fillRect(R() * w, 0, 1 + R() * 5, h * (.3 + R() * .7)); } });
  speck.wrapS = speck.wrapT = THREE.RepeatWrapping;
  const concrete = new THREE.MeshStandardMaterial({ color: 0x9b958a, roughness: .92, map: speck });
  concrete.onBeforeCompile = sh => {   // world-size texture, dark wet band at the waterline
    sh.vertexShader = 'varying vec3 vP; varying vec3 vN0;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vP = (modelMatrix * vec4(position,1.)).xyz; vN0 = mat3(modelMatrix) * normal;');
    sh.fragmentShader = 'varying vec3 vP; varying vec3 vN0;\n' + sh.fragmentShader.replace('#include <map_fragment>', `
      vec2 q = abs(vN0.y) > .7 ? vP.xz : vec2(abs(vN0.x) > abs(vN0.z) ? vP.z : vP.x, vP.y); diffuseColor.rgb *= texture2D(map, q / 17.).rgb * mix(1., texture2D(map, q / 61.).r, .8);
      diffuseColor.rgb *= mix(.26, 1., smoothstep(1.2, 3.4, vP.y + 1.2 * texture2D(map, q / 23.).r));`);
  };
  const ivory = new THREE.MeshStandardMaterial({ color: 0xdcc177, roughness: .62 });
  ivory.onBeforeCompile = sh => {   // plate seams by day; floodlights from the deck and the piers by night
    sh.uniforms.uLamp = U.uLamp;
    sh.vertexShader = 'varying vec3 vP; varying vec3 vN0;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vP = position; vN0 = normal;');
    sh.fragmentShader = 'uniform float uLamp; varying vec3 vP; varying vec3 vN0;\n' + sh.fragmentShader
      .replace('#include <map_fragment>', 'float seam = smoothstep(.0,.05,abs(fract(vP.y / 6.1) - .5)); diffuseColor.rgb *= mix(.8, 1., seam);')
      .replace('#include <emissivemap_fragment>', `float up = vP.y - 50.; float side = .35 + .65 * abs(vN0.z) + .25 * abs(vN0.x);
        float f = up > 0. ? (1.0 * exp(-up / 34.) + .42 * exp(-pow((up - 60.) / 70., 2.))) : .05 * exp(up / 14.);
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1., .86, .56) * f * side * uLamp * .16;`);
  };

  finish(snowy(bounce(ivory), .95, .1), 'tower', { coat: '.4' }); finish(snowy(bounce(concrete), .95, .06), 'stone', { coat: '0.' }); surfaced(concrete, FLOOR, '.3', .8, { bump: .6, old: .9 });

  // ── Deck, trusses, hangers ──
  const steel = new Beams(), laterals = new Beams(), hangers = new Beams(), poles = new Beams();
  const panels = []; for (let u = SOUTH; u < NORTH - 1; u += PANEL) panels.push([u, Math.min(u + PANEL, NORTH)]);
  const V = (u, x, y) => new THREE.Vector3(x + drift(u), y, -u);
  const inBlock = u => Math.abs(u) > ANCHOR - 2 && Math.abs(u) < ANCHOR + 14;
  panels.forEach(([a, b], i) => {
    const wa = half(a), wb = half(b) === wa ? half(b) : wa, ta = deckY(a) - 1.5, tb = deckY(b) - 1.5, ba = ta - depth(a), bb = tb - depth(b), m = (a + b) / 2, tm = deckY(m) - 1.5, bm = tm - depth(m);
    if (inBlock(a) && inBlock(b) || b < FROM + 1) return;
    for (const s of [-1, 1]) {
      steel.add(V(a, s * wa, ta), V(b, s * wb, tb), 1.0, 1.1).add(V(a, s * wa, ba), V(b, s * wb, bb), 1.0, 1.1);
      steel.add(V(a, s * wa, ta), V(a, s * wa, ba), .62);
      // Warren web: down to the middle and up again on the approaches, single alternating diagonal on the suspended spans
      if (Math.abs(m) < ANCHOR) steel.add(V(a, s * wa, i % 2 ? ta : ba), V(b, s * wb, i % 2 ? bb : tb), .7);
      else steel.add(V(a, s * wa, ta), V(m, s * wa, bm), .62).add(V(m, s * wa, bm), V(b, s * wb, tb), .62);
    }
    for (const s of [-1, 1]) if (!small || Math.abs(m) < ANCHOR) steel.add(V(a - 1.35, s * wa, ta - .25), V(a + 1.35, s * wa, ta - .25), 1.1, 1.9).add(V(a - 1.35, s * wa, ba + .25), V(a + 1.35, s * wa, ba + .25), 1.1, 1.9);   // the riveted plates where the members meet
    steel.add(V(a, -wa, ta), V(a, wa, ta), .6, 1.5).add(V(a, -wa, ba), V(a, wa, ba), .5, .8);
    laterals.add(V(a, -wa, ba), V(b, wb, bb), .4).add(V(a, wa, ba), V(b, -wb, bb), .4).add(V(a, -wa, ba), V(a, 0, ta), .4).add(V(a, wa, ba), V(a, 0, ta), .4);
  });
  g.add(steel.build(green), laterals.build(green, { cast: false }));
  for (let u = -BENT + PANEL; u < BENT; u += PANEL) { const c = cableY(u), d = deckY(u) - 1.5; if (Math.abs(Math.abs(u) - TOWER) < 6 || c - d < 2) continue; for (const s of [-1, 1]) for (const o of [-.4, .4]) hangers.add(new THREE.Vector3(s * CABLE_X, c, -u + o), new THREE.Vector3(s * CABLE_X, d, -u + o), .11); }
  g.add(hangers.build(thin(bounce(new THREE.MeshStandardMaterial({ color: 0x3f8468, roughness: .6 })), .11), { cast: false }));

  // Roadway: one ribbon with a kerb profile, lane paint, and pools of lamp light after dark
  const rise = []; const prof = w => [[-w, -1.5], [-w, 1.0], [-w + .35, 1.0], [-w + .35, .1], [w - .35, .1], [w - .35, 1.0], [w, 1.0], [w, -1.5]], pos = [], uv = [], idx = [], N = 420;
  for (let i = 0; i <= N; i++) { const u = lerp(SOUTH - 1, NORTH + 1, i / N), p = prof(half(u) + .5); p.forEach(([x, y]) => { pos.push(x + drift(u), deckY(u) + y, -u); uv.push(x, u); rise.push(y); }); if (i < N) for (let k = 0; k < 7; k++) { const a = i * 8 + k, b = a + 8; idx.push(a, a + 1, b, a + 1, b + 1, b); } }
  const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); rg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); rg.setAttribute('rise', new THREE.Float32BufferAttribute(rise, 1)); rg.setIndex(idx); const flat = rg.toNonIndexed(); flat.computeVertexNormals();
  const road = new THREE.MeshStandardMaterial({ color: 0x555653, roughness: .9, side: THREE.DoubleSide });
  road.onBeforeCompile = sh => { sh.uniforms.uLamp = U.uLamp; sh.uniforms.uSnow = U.uSnow; skyUniforms(sh);
    sh.vertexShader = 'attribute float rise; varying float vRi; varying vec2 vR; varying float vUp; varying vec3 vLo;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vR = uv; vUp = normal.y; vLo = position; vRi = rise;');
    sh.fragmentShader = 'uniform float uLamp,uSnow; varying float vRi; varying vec2 vR; varying float vUp; varying vec3 vLo; float rn(vec2 p){ vec2 i = floor(p), f = fract(p); f *= f * (3. - 2. * f); vec4 h = fract(sin(vec4(dot(i, vec2(41.3,289.1)), dot(i + vec2(1,0), vec2(41.3,289.1)), dot(i + vec2(0,1), vec2(41.3,289.1)), dot(i + vec2(1), vec2(41.3,289.1)))) * 43758.5453); return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y); }\n' + sh.fragmentShader.replace('#include <map_fragment>', `
      float ax = abs(vR.x), on = step(.9, abs(vUp)); float aa = fwidth(vR.x) + .02;
      if (on < .5 && vRi > .34 && vRi < .88) { float pv = fwidth(vR.y), po = abs(fract(vR.y / 2.98) - .5) * 2.98, ba = abs(fract(vR.y / .149) - .5) * .149; if (pv < .5 && po > .07 && abs(vRi - .6) > .04 && (pv > .05 || ba > .02)) discard; }   /* close by, the railing is open: rails, posts and bars */
      float px = max(fwidth(vR.x), fwidth(vR.y) * .5), fine = 1. - smoothstep(.01, .07, px), mid = 1. - smoothstep(.05, .5, px); vec4 dt = texture2D(uDet, vR / 1.9), db = texture2D(uDet, vec2(vR.x / 9., vR.y / 41.));
      float grate = on * step(abs(vR.y), ${ANCHOR.toFixed(1)}) * smoothstep(.62, .68, ax) * smoothstep(3.72, 3.66, ax);   /* between the anchor blocks the two inner lanes are open steel grating */
      float cell = 1. - smoothstep(.016, .048, max(fwidth(vR.x), fwidth(vR.y))); vec2 gc = abs(fract(vR / vec2(.13, .1)) - .5); float bars = max(smoothstep(.3, .42, gc.x), smoothstep(.34, .46, gc.y));
      diffuseColor.rgb *= 1. + .5 * (dt.r - .5) * fine + .3 * (db.g - .5) * mid; diffuseColor.rgb *= 1.06 - .16 * mid * smoothstep(.9, .2, abs(ax - 5.3)) * (.6 + .8 * db.a);   /* oil down the middle of the lane */
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.062, .07, .068) * mix(1., mix(.3, 1.7, bars), cell) * (.85 + .3 * db.g), grate * .92);
      diffuseColor.rgb *= 1. - .55 * on * mid * (1. - smoothstep(.1, .14 + px, abs(fract(vR.y / 35.7) - .5) * 35.7));
      float dash = step(.6, fract(vR.y / 12.)) * (1. - smoothstep(.09, .09 + aa, abs(ax - 3.9))); float solid = 1. - smoothstep(.1, .1 + aa, abs(ax - .35));
      diffuseColor.rgb = mix(vec3(.016,.17,.09), diffuseColor.rgb, on); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.75), dash * on * .8); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.8,.55,.08), solid * on * .8);
      { float rut = min(abs(ax - 1.45), min(abs(ax - 3.1), min(abs(ax - 4.85), abs(ax - 6.5)))), lie = smoothstep(.3, .75, rut + .35 * (rn(vec2(ax * 2., vR.y * .22)) - .5)); lie = max(lie * .8, smoothstep(6.9, 7.5, ax + .5 * rn(vec2(1., vR.y * .3)))); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.91,.92,.93), uSnow * mix(.3, .08 + .7 * lie, on)); }   /* wheels keep four tracks a lane pair open; the rest lies white */`)
      .replace('#include <emissivemap_fragment>', `float lz = (fract(vR.y / ${LAMP_STEP.toFixed(1)}) - .5) * ${LAMP_STEP.toFixed(1)}; float pool = exp(-lz * lz / 210.);
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1., .93, .8) * (.10 + .55 * pool) * uLamp * .16 * mix(.12, 1., on);`).replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      if (film > .01 && uLamp > 0. && vUp > .9) { vec3 eye = vec3(cameraPosition.x * ${Math.cos(AXIS).toFixed(6)} + cameraPosition.z * ${Math.sin(AXIS).toFixed(6)}, cameraPosition.y, cameraPosition.z * ${Math.cos(AXIS).toFixed(6)} - cameraPosition.x * ${Math.sin(AXIS).toFixed(6)}) - vLo; float D = length(eye), go = sign(eye.z), u0 = (floor(vR.y / ${LAMP_STEP.toFixed(1)}) + .5) * ${LAMP_STEP.toFixed(1)}; vec3 V = eye / D, sum = vec3(0.); vec2 jit = (texture2D(uDet, vR / vec2(.9, 2.7)).ra - .5) * .05 * (1. - pud) * (1. - smoothstep(30., 200., D));
        for (int i = -1; i < 4; i++) for (int s = -1; s < 2; s += 2) { vec3 L = vec3(float(s) * ${(half(0) - 2.6).toFixed(2)} - vR.x, 9.9, vR.y - u0 - go * float(i) * ${LAMP_STEP.toFixed(1)}); float l = length(L), on2 = smoothstep(128., 92., -go * L.z) * smoothstep(-26., -8., -go * L.z + 20.); vec3 H = normalize(L / l + V); vec2 q = H.xz / max(H.y, .05) + jit; sum += vec3(1., .93, .8) * on2 * exp(-q.x * q.x * 420. - q.y * q.y * mix(26., 60., pud)) / (1. + l * l / 900.); }
        float g1 = 1. - clamp(V.y, 0., 1.); reflectedLight.indirectSpecular += sum * film * (.03 + .97 * g1 * g1 * g1 * g1 * g1) * uLamp * .2; }   /* the lamps, drawn out long in the wet */`); };
  surfaced(wet(bounce(road), 1, .1), TAR, '.5', .75, { bump: .5, old: .4 }); const rm = new THREE.Mesh(flat, road); rm.castShadow = rm.receiveShadow = true; g.add(rm);

  // ── Main cables ──
  class Cable extends THREE.Curve { constructor(s) { super(); this.s = s; } getPoint(t, o = new THREE.Vector3()) { const u = lerp(-ANCHOR, ANCHOR, t); return o.set(this.s * CABLE_X, cableY(u), -u); } }
  const cg = mergeGeometries([-1, 1].map(s => new THREE.TubeGeometry(new Cable(s), 340, .62, 6)));
  const cable = new THREE.Mesh(cg, finish(snowy(bounce(new THREE.MeshStandardMaterial({ color: 0x27704f, roughness: .55 })), .95, .3), 'none', { coat: '.5' })); cable.castShadow = true; g.add(cable);

  // ── Towers ──
  const tg = [], piers = [];
  const legX = y => lerp(12.7, CABLE_X, y / TOWER_H), legW = y => lerp(5.3, 3.9, y / TOWER_H), legD = y => lerp(9.4, 5.6, y / TOWER_H);
  const taper = (y0, y1, s, kw, kd) => { const b = new THREE.BoxGeometry(1, 1, 1), p = b.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i) > 0 ? y1 : y0; p.setXYZ(i, s * legX(y) + p.getX(i) * legW(y) * kw, y, p.getZ(i) * legD(y) * kd); } b.computeVertexNormals(); return b; };
  const strut = (top, h, arch) => {   // box strut with a row of X panels and an arched underside
    const w = legX(top) - legW(top) / 2 + .3, y0 = top - h, s = new THREE.Shape(); s.moveTo(-w, top); s.lineTo(w, top); s.lineTo(w, y0 - arch);
    for (let i = 1; i < 12; i++) { const t = i / 12 * Math.PI; s.lineTo(w * Math.cos(t) * .97, y0 - arch + arch * Math.sin(t) ** .62); } s.lineTo(-w, y0 - arch); s.closePath();
    const n = 3, m = .9, cw = (2 * w - 1.2) / n; for (let i = 0; i < n; i++) { const x0 = -w + .6 + i * cw + .35, x1 = x0 + cw - .7, a = y0 + m, b = top - m, cx = (x0 + x1) / 2, cy = (a + b) / 2, e = .55;
      const tri = (p, q, r) => { const c = [(p[0] + q[0] + r[0]) / 3, (p[1] + q[1] + r[1]) / 3], k = 1 - e * .5, H = new THREE.Path(); [p, q, r].forEach((v, j) => { const x = c[0] + (v[0] - c[0]) * k, y = c[1] + (v[1] - c[1]) * k; j ? H.lineTo(x, y) : H.moveTo(x, y); }); H.closePath(); s.holes.push(H); };
      tri([x0, a], [x1, a], [cx, cy]); tri([x0, b], [cx, cy], [x1, b]); tri([x0, a], [cx, cy], [x0, b]); tri([x1, a], [x1, b], [cx, cy]); }
    const ex = new THREE.ExtrudeGeometry(s, { depth: 3.4, bevelEnabled: false }); ex.translate(0, 0, -1.7); return ex; };
  const parts = () => { const a = []; for (const s of [-1, 1]) { a.push(taper(6, TOWER_H - 2, s, 1, .78), taper(6, TOWER_H - 5, s, .58, 1)); const cap = new THREE.BoxGeometry(5, 3.2, 7); cap.translate(s * CABLE_X, TOWER_H - .4, 0); const cap2 = new THREE.BoxGeometry(3, 1.6, 4.6); cap2.translate(s * CABLE_X, TOWER_H + 1.7, 0); const base = new THREE.BoxGeometry(7.4, 3.6, 12); base.translate(s * 12.7, 8.6, 0); a.push(cap, cap2, base); }
    a.push(strut(166, 9.4, 5), strut(132, 9, 6), strut(95, 9.6, 7), strut(37, 8.4, 6.5)); return a.map(x => { x = x.index ? x.toNonIndexed() : x; x.deleteAttribute('uv'); x.computeVertexNormals(); return x; }); };
  const one = mergeGeometries(parts());
  for (const s of [-1, 1]) { const t = one.clone(); t.translate(0, 0, -s * TOWER); tg.push(t); for (const x of [-1, 1]) { const a = new THREE.CylinderGeometry(7.4, 7.8, 10, 40); a.translate(x * 12.7, 2.4, -s * TOWER); const b = new THREE.CylinderGeometry(8.8, 9.4, 8.6, 40); b.translate(x * 12.7, -2.6, -s * TOWER); piers.push(a, b); } }
  const tower = new THREE.Mesh(mergeGeometries(tg), ivory); tower.castShadow = tower.receiveShadow = true; g.add(tower);

  // ── Concrete: anchor blocks, cable bents, approach piers ──
  const box = (w, h, d, x, y, u) => { const b = new THREE.BoxGeometry(w, h, d); b.translate(x + drift(u), y, -u); return b; };
  const prism = (pts, w, u, s) => { const sh = new THREE.Shape(pts.map(([a, y]) => new THREE.Vector2(a, y))), e = new THREE.ExtrudeGeometry(sh, { depth: w, bevelEnabled: false }); e.translate(0, 0, -w / 2); e.rotateY(s > 0 ? Math.PI / 2 : -Math.PI / 2); e.translate(0, 0, -u); return e; };
  for (const s of [-1, 1]) {
    piers.push(prism([[0, -4], [13, -4], [13, deckY(ANCHOR) + .2], [0, deckY(ANCHOR) + .2]], 27, s * ANCHOR, s), prism([[13, -4], [46, -4], [44, 27], [38, 30.5], [13, 30.5]], 25, s * ANCHOR, s), prism([[-3, -4], [49, -4], [49, 3.4], [-3, 3.4]], 30, s * ANCHOR, s));
    const top = deckY(BENT) - 1.5 - 11.6 - .6; for (const x of [-1, 1]) piers.push(box(5, top + 4, 6, x * 11.5, top / 2 - 2, s * BENT), box(7.5, 5.5, 9, x * 11.5, .3, s * BENT)); piers.push(box(29, 4.6, 6.4, 0, top - 2.3, s * BENT));
  }
  for (const u of [...S_PIERS, ...N_PIERS]) { const top = deckY(u) - 1.5 - depth(u) - .5; if (top < 3) { piers.push(box(18, 5, 5, 0, top - 2.5, u)); continue; }
    const h = Math.min(6.5, top * .35), sh = new THREE.Shape(); sh.moveTo(-10, top); sh.lineTo(10, top); sh.lineTo(10, top - h * .42); sh.lineTo(4.6, top - h); sh.lineTo(5.2, -4); sh.lineTo(-5.2, -4); sh.lineTo(-4.6, top - h); sh.lineTo(-10, top - h * .42); sh.closePath();
    const e = new THREE.ExtrudeGeometry(sh, { depth: 5, bevelEnabled: false }); e.translate(drift(u), 0, -u - 2.5); piers.push(e, box(14, 5, 9, 0, .2, u)); }
  const pg = mergeGeometries(piers.map(x => { x = x.index ? x.toNonIndexed() : x; x.deleteAttribute('uv'); x.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(x.attributes.position.count * 2), 2)); return x; }));
  const pm = new THREE.Mesh(pg, concrete); pm.castShadow = pm.receiveShadow = true; g.add(pm);

  // ── Lamps ──
  const L = [], C = { amber: 0xffa63d, red: 0xff2a22, cyan: 0x39d3ff }, cyc = [C.amber, C.red, C.cyan];
  for (let u = SOUTH + 30; u < NORTH; u += LAMP_STEP) { const v = Math.floor(u / LAMP_STEP) * LAMP_STEP + LAMP_STEP / 2; for (const s of [-1, 1]) { const b = V(v, s * (half(v) + .2), deckY(v) + .8), t = b.clone().setY(b.y + 8), a = V(v, s * (half(v) - 2.6), deckY(v) + 10); poles.add(b, t, .16).add(t, a, .13); L.push({ p: a, c: 0xfff0d2, r: .42, k: 1.5, cone: 11 }); } }
  let k = 0; for (let u = -BENT + 20; u < BENT; u += 34) { if (Math.abs(Math.abs(u) - TOWER) < 14) continue; k++; for (const s of [-1, 1]) L.push({ p: [s * CABLE_X, cableY(u) + 1, -u], c: cyc[(k + (s > 0 ? 1 : 0)) % 3], r: .5, k: 1.25 }); }
  for (const s of [-1, 1]) for (const x of [-1, 1]) { L.push({ p: [x * CABLE_X, TOWER_H + 4, -s * TOWER], c: 0xff2318, r: .8, k: 2.2, blink: 2.4 }, { p: [x * 21, 6, -s * TOWER], c: C.red, r: .3, k: .9 }); }
  L.push({ p: [-10, deckY(0) - 14, 0], c: 0x34ff7a, r: .4, k: 1.5 }, { p: [10, deckY(0) - 14, 0], c: 0x34ff7a, r: .4, k: 1.5 });   // green lights mark the middle of the channel
  for (const u of [...S_PIERS, ...N_PIERS]) if (deckY(u) > 14) for (const x of [-1, 1]) L.push({ p: [x * 10.5 + drift(u), 5, -u], c: C.red, r: .25, k: .7 });
  g.add(poles.build(thin(new THREE.MeshStandardMaterial({ color: 0x9aa3a6, roughness: .5, metalness: .4 }), .15), { cast: false }), lights(L));

  AIR.push(L.map((l, i) => ({ ...l, turn: i * .37 % 1, p: new THREE.Vector3(...(l.p.isVector3 ? [l.p.x, l.p.y, l.p.z] : l.p)).applyAxisAngle(new THREE.Vector3(0, 1, 0), -AXIS).toArray() })));

  // ── Traffic: for looks only, not live data (cars.js) ──
  const cars = traffic({ from: WAY.from, to: WAY.to, onDeck: WAY.on, plaza: WAY.plaza }); g.add(buildShore(small), overpass(WAY.on, half, SOUTH, green, concrete), cars); g.userData.update = cars.userData.update; g.userData.cars = cars.userData.cars;   /* explore.js takes the bridge apart by the order of g.children: steel, laterals, hangers, road, cables, towers, piers, poles, lamps, shore, cars */
  return g;
}
const LAMP_STEP = 52;
