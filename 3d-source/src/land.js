// The real land around the Straits: heights and aerial photo from USGS, shoreline, buildings and street lamps from OpenStreetMap
import * as THREE from 'three';
import { U, bounce, clamp, early, lights, rng, setScale } from './util.js';
import { level } from './shore.js';
import { town } from './town.js';
import { motels } from './motels.js';
import { grandHotel } from './isle.js';

const geo = f => '/geo/' + f + '?v=2';   // raise when a file's content changes, here and in 3d.html: browsers keep these for a day
const bin = async f => { const r = await early(geo(f)); return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(); };
const json = async f => (await early(geo(f))).json();
const photo = async f => { const im = window.__early?.[geo(f)] ?? Object.assign(new Image(), { src: geo(f) }); await im.decode(); const t = new THREE.Texture(im); t.needsUpdate = true; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
const join = buf => { const b = new Uint8Array(buf), n = b.length >> 1, a = new Int16Array(n); for (let i = 0; i < n; i++) a[i] = b[i] | b[n + i] << 8; return a; }, rows = (buf, k) => { const d = join(buf), n = d.length / k, a = new Int16Array(d.length); for (let c = 0; c < k; c++) for (let i = 0, v = 0; i < n; i++) a[i * k + c] = v += d[c * n + i]; return a; };
const unpack = (buf, w, h) => { const a = join(buf); for (let r = 0; r < h; r++) { const o = r * w; if (r) a[o] += a[o - w]; for (let c = 1; c < w; c++) a[o + c] += a[o + c - 1]; } return a; };   // the files hold differences, low and high bytes apart, which pack smaller

const CLOSE = [{ k: 'toll', x0: -100, n0: 2300, x1: 700, n1: 4300 }, { k: 'town', x0: -900, n0: -4900, x1: 1500, n1: -2900 }, { k: 'isle', x0: 7750, n0: 3250, x1: 9750, n1: 4450, reach: 1700 }].map(c => ({ reach: 2500, dx: 1, dn: -2.3, ...c, tex: { value: null }, mix: { value: 0 }, box: { value: new THREE.Vector4(c.x0 + (c.dx ?? 1), c.n0 + (c.dn ?? -2.3), c.x1 - c.x0, c.n1 - c.n0) } }));   // the photo lies 1 m west and 2.3 m north of the laser scan

// Mackinac Island at full detail: its own ground (8 m), photo, houses and trees. Fetched when somebody heads there; the plain island steps aside for it
const ISLE = { w: 712, h: 712, cell: 8, x0: 5400, x1: 11096, n0: 2900, n1: 8596 }, isle = { on: { value: 0 } }, breath = () => new Promise(r => setTimeout(r, 30));

export class Land {
  async load(q) {
    const sm = q.small, [meta, fb, nb, fp, np] = await Promise.all([json('grid.json'), bin(sm ? 'far-m.bin' : 'far.bin'), bin(sm ? 'near-m.bin' : 'near.bin'), photo(sm ? 'far-m.webp' : 'far.webp'), photo(sm ? 'near-m.webp' : 'near.webp')]);
    if (sm) { meta.far = meta.farM; meta.near = meta.nearM; }   // phones: half the height grid
    setScale(meta); this.meta = meta; const F = meta.far, N = meta.near; this.near = unpack(nb, N.w, N.h); this.far = unpack(fb, F.w, F.h);
    level(this.near, N, q.fast && !sm ? 3 : 2);
    const tex = this.tex = (a, w, h) => { const d = new Uint16Array(w * h); for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) d[r * w + c] = THREE.DataUtils.toHalfFloat(a[r * w + c] / 50); const t = new THREE.DataTexture(d, w, h, THREE.RedFormat, THREE.HalfFloatType); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; };
    this.nearTex = tex(this.near, N.w, N.h); this.farTex = tex(this.far, F.w, F.h); const bx = b => new THREE.Vector4(b.x0, -b.n1, b.x1 - b.x0, b.n1 - b.n0); this.nearBox = bx(N); this.farBox = bx(F);
    this.group = new THREE.Group();
    this.group.add(this.mesh(this.far, F, sm ? 1 : 2, fp, this.farTex, N), this.mesh(this.near, N, q.fast && !sm ? 3 : 2, np, this.nearTex, null, [0, 1]));
    return this;
  }
  async towns(q) {   // houses, trees and street lamps; on a phone they come after the first picture
    const [bl, lm, tb, rf, tw, tt] = await Promise.all([json('buildings.json'), json('lamps.json'), bin('trees.bin'), json('roofs.json').catch(() => []), bin('town.bin'), bin('trees-town.bin')]), trees = this.trees(new Int16Array(tb), rows(tt, 5), q.fast ? 3 : 1); trees.traverse(x => x.layers.set(1));
    this.group.add(this.buildings(bl, rf), town(tw), motels((x, z) => this.height(x, z)), trees); this.woods = trees.userData.cells; this.oldIsle = trees.userData.old; const L = []; for (let i = 0; i < lm.length; i += 3) L.push({ p: [lm[i], lm[i + 2] / 10 + 7.5, -lm[i + 1]], c: i % 5 ? 0xffd9a0 : 0xfff2dc, r: .3, k: .75 }); this.group.add(lights(L, { min: 1.2 }));
  }
  island(q) { return this.isle ??= this.landIsland(q).catch(e => { this.isle = null; console.warn('island', e); }); }
  async landIsland(q) {
    const sm = q.small, [gb, vb, tb, ph] = await Promise.all([bin('isle.bin'), bin('village.bin'), bin('trees-isle.bin'), photo(sm ? 'isle-m.webp' : 'isle.webp')]), a = unpack(gb, ISLE.w, ISLE.h), t = this.tex(a, ISLE.w, ISLE.h), g = new THREE.Group(); await breath();
    g.add(this.mesh(a, ISLE, q.fast || sm ? 2 : 1, ph, t, null, [2])); await breath(); g.add(town(vb, true), grandHotel()); await breath();
    const T = this.trees(new Int16Array(0), rows(tb, 5), q.fast ? 3 : 1, 500); T.traverse(x => x.layers.set(1)); g.add(T); await breath();
    this.woods.push(...T.userData.cells); this.isleH = a; this.reshore(a); isle.on.value = 1; for (const o of this.oldIsle) o.visible = false; this.group.add(g);
  }
  // the water reads the shore from the plain ground: give it the island's finer shoreline
  reshore(a) { for (const [t, b] of [[this.nearTex, this.meta.near], [this.farTex, this.meta.far]]) { const d = t.image.data, w = t.image.width, cell = (b.x1 - b.x0) / w; for (let r = 0; r < t.image.height; r++) { const n = b.n1 - (r + .5) * cell; if (n < ISLE.n0 || n > ISLE.n1) continue; for (let c = 0; c < w; c++) { const x = b.x0 + (c + .5) * cell; if (x < ISLE.x0 || x > ISLE.x1) continue;
    const h = a[Math.floor((ISLE.n1 - n) / ISLE.cell) * ISLE.w + Math.floor((x - ISLE.x0) / ISLE.cell)] / 50, k = r * w + c; if (h > 0) d[k] = THREE.DataUtils.toHalfFloat(h); else if (THREE.DataUtils.fromHalfFloat(d[k]) > -.2) d[k] = THREE.DataUtils.toHalfFloat(-.6); } } t.needsUpdate = true; } }
  height(x, z) { if (this.isleH && x > ISLE.x0 && x < ISLE.x1 && -z > ISLE.n0 && -z < ISLE.n1) { const h = this.isleH[Math.floor((ISLE.n1 + z) / ISLE.cell) * ISLE.w + Math.floor((x - ISLE.x0) / ISLE.cell)] / 50; return h; }
    const f = (a, b, s) => { const c = Math.floor((x - b.x0) / b.cell), r = Math.floor((b.n1 + z) / b.cell); return c < 0 || r < 0 || c >= b.w || r >= b.h ? null : a[r * b.w + c] / 50; }; return f(this.near, this.meta.near) ?? f(this.far, this.meta.far) ?? -60; }
  inside(x, z) { const b = this.meta.far; return x > b.x0 && x < b.x1 && -z > b.n0 && -z < b.n1; }
  // Sharp photos (60 cm) for the two places people fly down to; each is fetched when the camera first comes near
  closer(p, dt, small, q) { if (this.woods && !this.isle && Math.hypot(p.x - 8300, p.z + 4800) < 5600 && p.y < 5200) this.island(q);
    for (const c of this.woods || []) { const near = Math.hypot(p.x - c.x, p.y * .8, p.z - c.z) < c.r + (small ? 50 : 400); if (near !== c.near) { c.near = near; c.fine.visible = near; c.rough.visible = !near; } } for (const c of CLOSE) { if (!c.asked && Math.hypot(p.x - (c.x0 + c.x1) / 2, p.z + (c.n0 + c.n1) / 2) < c.reach && p.y < 2500) { c.asked = true; photo(`close-${c.k}${small ? '-m' : ''}.webp`).then(t => { c.tex.value = t; c.on = true; }).catch(() => {}); } if (c.on && c.mix.value < 1) c.mix.value = clamp(c.mix.value + dt * 1.5); } }
  mesh(a, b, step, map, htex, hole, close) { const old = b !== ISLE;
    const W = Math.floor((b.w - 1) / step) + 1, H = Math.floor((b.h - 1) / step) + 1, id = new Int32Array(W * H).fill(-1), pos = [], uv = [], T = 6, tiles = Array.from({ length: T * T }, () => []); const at = (c, r) => a[Math.min(b.h - 1, r * step) * b.w + Math.min(b.w - 1, c * step)] / 50;
    const v = (c, r) => { const k = r * W + c; if (id[k] < 0) { id[k] = pos.length / 3; const x = b.x0 + (c * step + .5) * b.cell, n = b.n1 - (r * step + .5) * b.cell; pos.push(x, Math.max(-3, at(c, r)), -n); uv.push((x - b.x0) / (b.x1 - b.x0), (n - b.n0) / (b.n1 - b.n0)); } return id[k]; };
    for (let r = 0; r < H - 1; r++) for (let c = 0; c < W - 1; c++) { let mx = -9; for (let j = -1; j < 3; j++) for (let i = -1; i < 3; i++) mx = Math.max(mx, at(Math.max(0, Math.min(W - 1, c + i)), Math.max(0, Math.min(H - 1, r + j)))); if (mx < 0) continue;
      if (hole) { const x = b.x0 + (c + .5) * step * b.cell, n = b.n1 - (r + .5) * step * b.cell; if (x > hole.x0 + 60 && x < hole.x1 - 60 && n > hole.n0 + 60 && n < hole.n1 - 60) continue; }
      const p = v(c, r), q = v(c + 1, r), s = v(c, r + 1), t = v(c + 1, r + 1); tiles[Math.floor(r / H * T) * T + Math.floor(c / W * T)].push(p, s, q, q, s, t); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(tiles.flat()); g.computeVertexNormals();
    const m = new THREE.MeshStandardMaterial({ map, roughness: 1 });
    m.onBeforeCompile = sh => { Object.assign(sh.uniforms, { uHt: { value: htex }, uSnow: U.uSnow, uGreen: U.uGreen, uLamp: U.uLamp }); if (old) Object.assign(sh.uniforms, { uIk: isle.on }); if (close) close.forEach((k, i) => { const c = CLOSE[k]; sh.uniforms['uC' + i] = c.tex; sh.uniforms['uB' + i] = c.box; sh.uniforms['uK' + i] = c.mix; });
      sh.fragmentShader = 'uniform sampler2D uHt; uniform float uSnow,uGreen,uLamp;\n' + (old ? 'uniform float uIk;\n' : '') + (close ? close.map((_, i) => `uniform sampler2D uC${i}; uniform vec4 uB${i}; uniform float uK${i};\n`).join('') : '') + sh.fragmentShader.replace('#include <map_fragment>', `
        float ht = texture2D(uHt, vec2(vMapUv.x, 1. - vMapUv.y)).r; if (ht < .0) discard;
${old ? `        if (uIk > .5) { vec2 q = (vec2(${b.x0.toFixed(1)}, ${b.n0.toFixed(1)}) + vMapUv * ${(b.x1 - b.x0).toFixed(1)} * vec2(1., ${((b.n1 - b.n0) / (b.x1 - b.x0)).toFixed(6)}) - vec2(${ISLE.x0}., ${ISLE.n0}.)) / ${ISLE.x1 - ISLE.x0}.; if (q.x > 0. && q.y > 0. && q.x < 1. && q.y < 1.) discard; }\n` : ''}
        #include <map_fragment>
${close ? close.map((_, i) => `        { vec2 q = (vec2(${b.x0.toFixed(1)}, ${b.n0.toFixed(1)}) + vMapUv * ${(b.x1 - b.x0).toFixed(1)} - uB${i}.xy) / uB${i}.zw; vec2 e = min(q, 1. - q) * uB${i}.zw; float k = smoothstep(0., 60., min(e.x, e.y)) * uK${i}; if (k > 0.) diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(uC${i}, q).rgb, k); }\n`).join('') : ''}        vec3 ph = diffuseColor.rgb; float lum = dot(ph, vec3(.3,.59,.11)); float veg = smoothstep(.0, .03, ph.g - max(ph.r, ph.b) * .96);
        vec3 winter = mix(ph, lum * vec3(1.28, 1.02, .72), veg * .8); ph = mix(winter, mix(vec3(lum), ph, 1.25), uGreen) * 1.12;
        float open = smoothstep(.035, .16, lum); ph = mix(ph, vec3(.92,.93,.94), uSnow * mix(.42, .96, open)); diffuseColor.rgb = ph;`); }; m.customProgramCacheKey = () => 'land' + (old ? '' : '-isle') + (close ? close.join('') : '');
    const G = new THREE.Group(), P = g.attributes.position, p = new THREE.Vector3();   // in tiles, so only the ground in view is drawn
    for (const idx of tiles) { if (!idx.length) continue; const q = new THREE.BufferGeometry(); for (const k in g.attributes) q.setAttribute(k, g.attributes[k]); q.setIndex(idx); const box = new THREE.Box3(); for (const i of idx) box.expandByPoint(p.fromBufferAttribute(P, i)); q.boundingBox = box; q.boundingSphere = box.getBoundingSphere(new THREE.Sphere()); const o = new THREE.Mesh(q, m); o.receiveShadow = true; G.add(o); }
    return G;
  }
  buildings(list, roofs) {
    const seen = new Map(); for (let i = 0; i < roofs.length; i += 2) seen.set(list[roofs[i]], new THREE.Color(roofs[i + 1]));   // the real colour of the roof, from the aerial photo
    const pos = [], nor = [], col = [], wal = [], r = rng(5), pal = [0xe8e4da, 0xd9d3c4, 0xb9b4a8, 0x9aa7ad, 0xc9b28e, 0x8d6a55, 0xf1efe9, 0x7c8b86].map(c => new THREE.Color(c)), roof = [0x4a4643, 0x5b4a42, 0x3c4247, 0x6b6660].map(c => new THREE.Color(c)); const seed = [];
    const push = (p, n, c, w, s) => { pos.push(...p); nor.push(...n); col.push(c.r, c.g, c.b); wal.push(...w); seed.push(s); };
    for (const b of list) { if (b[2] === 305.5 && b[3] === 3653.6) continue;   // the toll plaza's roof is built in shore.js
      const [h, gy] = b, P = []; for (let i = 2; i < b.length; i += 2) P.push([b[i], -b[i + 1]]); const c = pal[r() * pal.length | 0], rc = [roof[r() * roof.length | 0], seen.get(b)].filter(Boolean).pop(), s = r(), y0 = gy - 1.5, y1 = gy + h, n = P.length; let cx = 0, cz = 0; P.forEach(p => { cx += p[0] / n; cz += p[1] / n; });
      let per = 0; P.forEach((p, i) => { const q = P[(i + 1) % n], dx = q[0] - p[0], dz = q[1] - p[1], L = Math.hypot(dx, dz) || 1, N = [-dz / L, 0, dx / L], a = [p[0], y0, p[1]], d = [q[0], y0, q[1]], e = [q[0], y1, q[1]], f = [p[0], y1, p[1]]; const w0 = [per, -1.5], w1 = [per + L, -1.5], w2 = [per + L, h], w3 = [per, h]; per += L;
        for (const [pt, w] of [[a, w0], [d, w1], [e, w2], [a, w0], [e, w2], [f, w3]]) push(pt, N, c, w, s); });
      const tri = (A, B, C) => { const N = new THREE.Vector3(B[0] - A[0], B[1] - A[1], B[2] - A[2]).cross(new THREE.Vector3(C[0] - A[0], C[1] - A[1], C[2] - A[2])).normalize(); if (N.y < 0) N.negate(); for (const p of [A, B, C]) push(p, N.toArray(), rc, [0, -9], s); };
      if (h < 7 && n === 4) {   // a house: a ridge along its longer side, eaves a little out from the walls
        const D = (i, j) => Math.hypot(P[i][0] - P[j][0], P[i][1] - P[j][1]), o = D(0, 1) > D(1, 2) ? 0 : 1, E = P.map(p => { const x = p[0] - cx, z = p[1] - cz, l = Math.hypot(x, z) || 1; return [cx + x * (1 + .55 / l), y1 - .12, cz + z * (1 + .55 / l)]; }), [a, b, c2, d] = [0, 1, 2, 3].map(i => E[(i + o) % 4]), wide = Math.min(D(0, 1), D(1, 2)), y = y1 + Math.min(3.4, wide * .3), mid = (p, q) => [(p[0] + q[0]) / 2, y, (p[2] + q[2]) / 2], R1 = mid(b, c2), R0 = mid(d, a);
        tri(a, b, R1); tri(a, R1, R0); tri(c2, d, R0); tri(c2, R0, R1); for (const [p, q, t] of [[b, c2, R1], [d, a, R0]]) { const N = [-(q[2] - p[2]), 0, q[0] - p[0]], l = Math.hypot(N[0], N[2]); for (const v of [p, q, t]) push(v, [N[0] / l, 0, N[2] / l], c, [0, -5.5], s); } }
      else { const sh = THREE.ShapeUtils.triangulateShape(P.map(p => new THREE.Vector2(p[0], -p[1])), []); for (const t of sh) for (const i of t) push([P[i][0], y1, P[i][1]], [0, 1, 0], rc, [0, -9], s); } }
    const g = new THREE.BufferGeometry(); for (const [k, a, n] of [['position', pos, 3], ['normal', nor, 3], ['color', col, 3], ['wal', wal, 2], ['seed', seed, 1]]) g.setAttribute(k, new THREE.Float32BufferAttribute(a, n));
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .85, side: THREE.DoubleSide });
    m.onBeforeCompile = sh => { sh.uniforms.uLamp = U.uLamp; sh.uniforms.uSnow = U.uSnow;
      sh.vertexShader = 'attribute vec2 wal; attribute float seed; varying vec2 vWl; varying float vS;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vWl = wal; vS = seed;');
      sh.fragmentShader = 'uniform float uLamp,uSnow; varying vec2 vWl; varying float vS; float hh(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }\n' + sh.fragmentShader
        .replace('#include <color_fragment>', `#include <color_fragment>
          float win = 0., lit = 0.; if (vWl.y > -5.) { vec2 q = vWl / vec2(3.4, 2.9); vec2 f = fract(q); win = step(.28, f.x) * step(f.x, .72) * step(.32, f.y) * step(f.y, .8) * step(0., vWl.y); lit = step(.58, hh(floor(q) + vS * 91.)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.05,.07,.09), win * .85); } else diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.91,.92,.93), uSnow * .95);`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += vec3(1.,.74,.42) * win * lit * uLamp * .045 * (.5 + vS);'); };
    bounce(m); const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; o.frustumCulled = false; return o;
  }
  trees(t, own, skip, size = 300) {   // t: woods all around, sizes made up; own: every tree in town as it was measured, evergreens with a minus
    const r = rng(9), cone = (r0, h, y) => { const c = new THREE.ConeGeometry(r0, h, 7, 1, true); c.translate(0, y + h / 2, 0); return c.toNonIndexed(); }; const A = [], B = [], near = (x, n) => skip === 1 && CLOSE.some(b => x > b.x0 - 200 && x < b.x1 + 200 && n > b.n0 - 200 && n < b.n1 + 200);
    for (let i = 0; i < t.length; i += 3 * skip) { const p = r() < .62, h = (p ? 10 : 8) + r() * 8; (p ? A : B).push({ x: t[i], n: t[i + 1], y: t[i + 2] / 10 - .4, h, w: h * (.8 + r() * .5), cell: near(t[i], t[i + 1]), old: t[i] > 5400 && t[i] < 11100 && t[i + 1] > 2900 && t[i + 1] < 8600 }); }
    for (let i = 5; i < own.length; i += 5 * (skip > 1 ? 2 : 1)) { const x = own[i] / 10 + own[0], n = own[i + 1] / 10 + own[1], p = own[i + 3] < 0, h = Math.abs(own[i + 3]) / 10, w = own[i + 4] / 10; (p ? A : B).push({ x, n, y: own[i + 2] / 50 - .3, h, w: w * (p ? 2.1 : 1.75), cell: true }); }
    const join = l => { const p = [], n = []; for (const g of l) { p.push(...g.attributes.position.array); n.push(...g.attributes.normal.array); } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3)); return g; };
    const tier = (r0, h, y, seg) => { const c = new THREE.ConeGeometry(r0, h, seg, 1, true), p = c.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) < 0) { const k = i % 2 ? .74 : 1.06; p.setXYZ(i, p.getX(i) * k, p.getY(i) + (i % 2 ? .035 : -.012), p.getZ(i) * k); } c.translate(0, y + h / 2, 0); const g = c.toNonIndexed(); g.computeVertexNormals(); return g; };
    const pine = join([[.25, .3, .1], [.22, .28, .25], [.18, .26, .4], [.135, .23, .56], [.09, .24, .74]].map(([a, h, y], i) => tier(a, h, y, 12).rotateY(i * .9))), firs = join([cone(.24, .5, .1), cone(.16, .58, .4)]), blob = (q, x, y, z, d = 1) => { const g = new THREE.IcosahedronGeometry(q, d); g.scale(1, 1.1, 1); g.translate(x, y, z); return g.index ? g.toNonIndexed() : g; }, limb = (w, len, x, y, z, tilt, turn) => { const c = new THREE.ConeGeometry(w, len, 4, 1, true); c.translate(0, len / 2, 0); c.rotateZ(tilt); c.rotateY(turn); c.translate(x, y, z); return c.toNonIndexed(); };
    const crown = [blob(.24, .06, .7, .02), blob(.2, -.12, .56, .07), blob(.18, .08, .52, -.13)], wood = [limb(.026, .95, 0, 0, 0, 0, 0)]; for (let i = 0; i < 13; i++) { const y = .28 + i * .043; wood.push(limb(.013, .42 - i * .018, 0, y, 0, .95 - i * .03, i * 2.4)); if (i < 9) wood.push(limb(.007, .24, Math.cos(i * 2.4) * -.15, y + .11, Math.sin(i * 2.4) * .15, .5, i * 2.4 + 1.1), limb(.007, .22, Math.cos(i * 2.4) * -.2, y + .15, Math.sin(i * 2.4) * .2, 1.1, i * 2.4 - .8)); }
    const tree = (crown, wood) => { const g = join([...crown, ...wood]), n = crown.reduce((q, g) => q + g.attributes.position.count, 0); g.setAttribute('leafy', new THREE.Float32BufferAttribute(Array.from({ length: g.attributes.position.count }, (_, i) => i < n ? 1 : 0), 1)); return g; }, leaf = tree(crown, wood), plain = tree([blob(.3, 0, .66, 0, 0)], wood.filter((_, i) => !i || i % 5 === 1));
    // the crown shrinks away as the year turns; the branches stay
    const G = new THREE.Group(), M = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
    // The wide woods are simple shapes. In town and by the toll plaza trees come in squares of 300 m, each drawn in full only when one is near it
    const cells = [], sets = []; for (const [Q, full, bare, kind] of [[A, pine, firs, 0], [B, leaf, plain, 1]]) { const by = new Map(); for (const q of Q) { const k = q.cell ? Math.floor(q.x / size) + ',' + Math.floor(q.n / size) : q.old ? 'old' : ''; by.has(k) ? by.get(k).push(q) : by.set(k, [q]); } for (const [k, L] of by) sets.push([L, k && k !== 'old' ? full : null, bare, kind, k]); }
    const mats = [0, 1].map(kind => {
      const m = new THREE.MeshStandardMaterial({ roughness: 1, side: kind ? THREE.DoubleSide : THREE.FrontSide }); m.onBeforeCompile = sh => { Object.assign(sh.uniforms, { uSnow: U.uSnow, uGreen: U.uGreen }); sh.vertexShader = `varying float vUpY; ${kind ? 'attribute float leafy; varying float vLeaf; uniform float uGreen;' : ''}\n` + sh.vertexShader.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n vUpY = normal.y; ${kind ? 'vLeaf = leafy;' : ''}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n ${kind ? 'if (leafy > .5) transformed = mix(vec3(0., .6, 0.), transformed, smoothstep(.02, .7, uGreen));' : ''}`); sh.fragmentShader = `uniform float uSnow,uGreen; varying float vUpY; ${kind ? 'varying float vLeaf;' : ''}\n` + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>\n ${kind ? 'diffuseColor.rgb = mix(vec3(.16,.125,.1) * (.7 + diffuseColor.g * 3.), diffuseColor.rgb, vLeaf);' : ''} diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.91,.92,.93), uSnow * smoothstep(${kind ? '-.1, .45' : '.0, .5'}, vUpY) * ${kind ? '.72' : '.86'});`); }; bounce(m); return m; });
    const old = []; for (const [L, full, bare, kind, key] of sets) { const m = mats[kind], o = new THREE.InstancedMesh(bare, m, L.length); L.forEach((t, k) => { q.setFromAxisAngle(Y, r() * 6.28); M.compose(new THREE.Vector3(t.x, t.y, -t.n), q, new THREE.Vector3(t.w, t.h, t.w)); o.setMatrixAt(k, M); kind ? c.setHSL(.24 + r() * .06, .38, .1 + r() * .06) : c.setHSL(.34 + r() * .07, .3, .055 + r() * .045); o.setColorAt(k, c); });
      o.receiveShadow = true; G.add(o); if (!full) { if (key) old.push(o); else o.frustumCulled = false; continue; } o.computeBoundingSphere(); const f = new THREE.InstancedMesh(full, m, 0); f.count = L.length; f.instanceMatrix = o.instanceMatrix; f.instanceColor = o.instanceColor; f.boundingSphere = o.boundingSphere; f.receiveShadow = true; f.visible = false; G.add(f); cells.push({ x: o.boundingSphere.center.x, z: o.boundingSphere.center.z, r: o.boundingSphere.radius, fine: f, rough: o, near: false }); }
    G.userData.cells = cells; G.userData.old = old; return G;
  }
}
