// Where Interstate 75 leaves the town: it crosses Huron Avenue and the fort's parking lot on low green girders and concrete columns.
// Place and width come from OpenStreetMap and the USGS aerial photo; the ground under it is made level again in shore.js.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { AXIS, Beams, U, bounce, canvasTex, lights, snowy } from './util.js';
import { finish } from './surface.js';
import { grounded } from './tiles.js';

export const FROM = -3056.1, WALL = -3214;   // the girders begin at FROM (measure u) and rest on the wall at WALL (metres north)
export const under = m => 3.2 + Math.min(Math.max((-3100 - m) / 100, 0), 1.15) * 2.15;   // the height of the street and the lot below
const cs = Math.cos(AXIS), sn = Math.sin(AXIS);

export function overpass(on, half, SOUTH, green, concrete) {
  const g = new THREE.Group(), north = v => v.x * -sn - v.z * cs, wide = u => u < SOUTH ? 8.1 + Math.min(1, (SOUTH - u) / 44) * .9 : half(u) + .5;
  const at = n => { let a = FROM + 40, b = SOUTH - 120; for (let i = 0; i < 30; i++) { const m = (a + b) / 2; north(on(m)) > n ? a = m : b = m; } return (a + b) / 2; }, end = at(WALL);
  const steel = new Beams(), rail = new Beams(), parts = [], us = []; for (let u = FROM; u > end; u -= 4) us.push(u); us.push(end);
  // five plate girders with their stiffeners, the slab on top of them, the railing
  for (let i = 1; i < us.length; i++) { const a = us[i - 1], b = us[i], wa = wide(a), wb = wide(b);
    for (const k of [-1, -.5, 0, .5, 1]) { const o = Math.abs(k) === 1 ? .12 : 0; steel.add(on(a, k * wa + k * o, -1.03), on(b, k * wb + k * o, -1.03), .1, 1.25).add(on(a, k * wa + k * o, -1.63), on(b, k * wb + k * o, -1.63), .42, .07).add(on(a, k * wa + k * o, -.42), on(b, k * wb + k * o, -.42), .42, .07); }
    for (const t of [0, .5]) { const u = a + (b - a) * t, w = wide(u); for (const s of [-1, 1]) steel.add(on(u, s * (w + .2), -1.6), on(u, s * (w + .2), -.45), .16, .05); steel.add(on(u, -w, -1.1), on(u, w, -1.1), .08, .3); }
    if (b < SOUTH + 1) for (const s of [-1, 1]) { for (const y of [.42, .72, 1.04]) rail.add(on(a, s * (wa - .1), y), on(b, s * (wb - .1), y), y > 1 ? .12 : .07, y > 1 ? .1 : .07); for (const t of [0, .5]) { const u = a + (b - a) * t, w = wide(u); rail.add(on(u, s * (w - .1), 0), on(u, s * (w - .1), 1.06), .1); } } }
  const pos = [], idx = []; us.forEach((u, i) => { const w = wide(u) + .1; for (const [x, y] of [[-w, -.38], [w, -.38]]) { const v = on(u, x, y); pos.push(v.x, v.y, v.z); } if (i) { const k = i * 2; idx.push(k - 2, k, k - 1, k - 1, k, k + 1); } }); const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); sg.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2)); sg.setIndex(idx); sg.computeVertexNormals(); parts.push(sg.toNonIndexed());
  // concrete: a cap on four round columns, one row on the island in the street, the others around and in the parking lot
  const put = (geo, v) => { const q = geo.index ? geo.toNonIndexed() : geo; q.rotateY(0); q.translate(v.x, v.y, v.z); parts.push(q); };
  for (const n of [-3200.6, -3186.2, -3171.5, -3156.5, -3141.5, -3126.5, -3111.5, -3096.5, -3081.5, -3066.5, -3051.5]) { const u = at(n), w = wide(u), top = on(u, 0, -1.66), b = under(n) - 1; if (u > FROM + 2) continue;
    put(new THREE.BoxGeometry(w * 2 + .9, .95, 1.15).translate(0, -.475, 0), top); for (const k of [-.84, -.28, .28, .84]) { const h = top.y - .9 - b; put(new THREE.CylinderGeometry(.43, .43, h, 20).translate(k * w, -.9 - h / 2, 0), top); } }
  // the south wall, its shoulders falling away to both sides, and the grassy bank behind it
  const u0 = end, c = on(u0), w = wide(u0) + .7, low = under(WALL) - 1, h = c.y - low, run = 1.25, sh = new THREE.Shape(); sh.moveTo(-w - h * run, 0); sh.lineTo(-w, h - .05); sh.lineTo(-w, h + .25); sh.lineTo(-w + .35, h + .25); sh.lineTo(-w + .35, h - .5); sh.lineTo(w - .35, h - .5); sh.lineTo(w - .35, h + .25); sh.lineTo(w, h + .25); sh.lineTo(w, h - .05); sh.lineTo(w + h * run, 0); sh.closePath();
  put(new THREE.ExtrudeGeometry(sh, { depth: .9, bevelEnabled: false }).translate(0, 0, 0), new THREE.Vector3(c.x, low, c.z)); put(new THREE.BoxGeometry(w * 2 - 1, 1.1, 1).translate(0, 0, -.5), new THREE.Vector3(c.x, c.y - 2.25, c.z));
  const stone = new THREE.Mesh(mergeGeometries(parts.map(p => { for (const k of Object.keys(p.attributes)) if (!['position', 'normal', 'uv'].includes(k)) p.deleteAttribute(k); return p; })), concrete); stone.castShadow = stone.receiveShadow = true; g.add(stone);
  const bp = [], bi = []; for (let i = 0; i <= 12; i++) { const u = end - .8 - i * 4.5, k = wide(Math.max(u, end)) + .6, y = on(u).y, lo = under(north(on(u))) - .8, e = (y - lo) * 1.3; [[-k - e, lo], [-k, y - .35], [k, y - .35], [k + e, lo]].forEach(([x, yy]) => { const v = on(u, x); bp.push(v.x, yy, v.z); }); if (i) for (let j = 0; j < 3; j++) { const a = (i - 1) * 4 + j, b = a + 4; bi.push(a, a + 1, b, a + 1, b + 1, b); } }
  let bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.Float32BufferAttribute(bp, 3)); bg.setIndex(bi); bg = bg.toNonIndexed(); bg.computeVertexNormals(); const turf = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, side: THREE.DoubleSide });
  turf.onBeforeCompile = s => { grounded(s); s.vertexShader = 'varying vec3 vBk;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vBk = position;'); s.fragmentShader = 'varying vec3 vBk; vec3 bkN = vec3(0.);\n' + s.fragmentShader.replace('#include <color_fragment>', '{ vec3 c, n; vec2 q = vec2(vBk.x, -vBk.z); gLay(1., q, dFdx(q), dFdy(q), .5, c, n); diffuseColor.rgb = vec3(.13, .15, .065) * (.75 + .5 * gM(q * .3)) * c; bkN = n; }').replace('#include <normal_fragment_maps>', 'normal = normalize(normal + (viewMatrix * vec4(bkN.x, 0., -bkN.y, 0.)).xyz);\n#include <normal_fragment_maps>'); };
  const bank = new THREE.Mesh(bg, snowy(bounce(turf))); bank.receiveShadow = true; g.add(bank);
  // how high a truck may be
  const tex = canvasTex(256, 96, (x, a, b) => { x.fillStyle = '#e9b50b'; x.fillRect(0, 0, a, b); x.strokeStyle = '#17150c'; x.lineWidth = 5; x.strokeRect(6, 6, a - 12, b - 12); x.fillStyle = '#17150c'; x.font = '700 46px Arial, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('10 FT 6 IN', a / 2, b / 2 + 3, 226); }), sm = bounce(new THREE.MeshStandardMaterial({ map: tex, roughness: .5 }));
  for (const n of [-3192.5, -3208]) for (const s of [-1, 1]) { const u = at(n), m = new THREE.Mesh(new THREE.PlaneGeometry(2.1, .8), sm), v = on(u, s * (wide(u) + .36), -1); m.position.copy(v); m.rotation.y = s * Math.PI / 2; g.add(m); }
  const L = []; for (const n of [-3193.5, -3207.5, -3164, -3134, -3104, -3074]) { const u = at(n); if (u < FROM) for (const k of [-.5, .5]) L.push({ p: on(u, k * wide(u), -1.75), c: 0xffe2b0, r: .22, k: 1.1 }); }
  g.add(steel.build(green), rail.build(green), lights(L)); return g;
}
