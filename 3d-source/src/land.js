// The real land around the Straits: heights and aerial photo from USGS, shoreline, buildings and street lamps from OpenStreetMap
import * as THREE from 'three';
import { U, bounce, clamp, early, lights, rng, setScale } from './util.js';
import { level } from './shore.js';

const bin = async f => { const r = await early('/geo/' + f); return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(); };
const json = async f => (await early('/geo/' + f)).json();
const photo = async f => { const im = window.__early?.['/geo/' + f] ?? Object.assign(new Image(), { src: '/geo/' + f }); await im.decode(); const t = new THREE.Texture(im); t.needsUpdate = true; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
const unpack = (buf, w, h) => { const a = new Int16Array(buf); for (let r = 0; r < h; r++) { const o = r * w; if (r) a[o] += a[o - w]; for (let c = 1; c < w; c++) a[o + c] += a[o + c - 1]; } return a; };   // the phone files hold differences, which pack smaller

const CLOSE = [{ k: 'toll', x0: -100, n0: 2300, x1: 700, n1: 4300 }, { k: 'town', x0: -900, n0: -4900, x1: 1500, n1: -2900 }].map(c => ({ ...c, tex: { value: null }, mix: { value: 0 }, box: { value: new THREE.Vector4(c.x0, c.n0, c.x1 - c.x0, c.n1 - c.n0) } }));

export class Land {
  async load(q) {
    const sm = q.small, [meta, fb, nb, fp, np] = await Promise.all([json('grid.json'), bin(sm ? 'far-m.bin' : 'far.bin'), bin(sm ? 'near-m.bin' : 'near.bin'), photo(sm ? 'far-m.webp' : 'far.jpg'), photo(sm ? 'near-m.webp' : 'near.jpg')]);
    if (sm) { meta.far = meta.farM; meta.near = meta.nearM; }   // phones: half the height grid
    setScale(meta); this.meta = meta; const F = meta.far, N = meta.near; this.near = sm ? unpack(nb, N.w, N.h) : new Int16Array(nb); this.far = sm ? unpack(fb, F.w, F.h) : new Int16Array(fb);
    level(this.near, N, q.fast && !sm ? 3 : 2);
    const tex = (a, w, h) => { const d = new Uint16Array(w * h); for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) d[r * w + c] = THREE.DataUtils.toHalfFloat(a[r * w + c] / 50); const t = new THREE.DataTexture(d, w, h, THREE.RedFormat, THREE.HalfFloatType); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; };
    this.nearTex = tex(this.near, N.w, N.h); this.farTex = tex(this.far, F.w, F.h); const bx = b => new THREE.Vector4(b.x0, -b.n1, b.x1 - b.x0, b.n1 - b.n0); this.nearBox = bx(N); this.farBox = bx(F);
    this.group = new THREE.Group();
    this.group.add(this.mesh(this.far, F, sm ? 1 : 2, fp, this.farTex, N), this.mesh(this.near, N, q.fast && !sm ? 3 : 2, np, this.nearTex, null, true));
    return this;
  }
  async towns(q) {   // houses, trees and street lamps; on a phone they come after the first picture
    const [bl, lm, tb, rf] = await Promise.all([json('buildings.json'), json('lamps.json'), bin('trees.bin'), json('roofs.json').catch(() => [])]), trees = this.trees(new Int16Array(tb), q.fast ? 3 : 1); trees.traverse(x => x.layers.set(1));
    this.group.add(this.buildings(bl, rf), trees); const L = []; for (let i = 0; i < lm.length; i += 3) L.push({ p: [lm[i], lm[i + 2] / 10 + 7.5, -lm[i + 1]], c: i % 5 ? 0xffd9a0 : 0xfff2dc, r: .3, k: .75 }); this.group.add(lights(L, { min: 1.2 }));
  }
  height(x, z) { const f = (a, b, s) => { const c = Math.floor((x - b.x0) / b.cell), r = Math.floor((b.n1 + z) / b.cell); return c < 0 || r < 0 || c >= b.w || r >= b.h ? null : a[r * b.w + c] / 50; }; return f(this.near, this.meta.near) ?? f(this.far, this.meta.far) ?? -60; }
  inside(x, z) { const b = this.meta.far; return x > b.x0 && x < b.x1 && -z > b.n0 && -z < b.n1; }
  // Sharp photos (60 cm) for the two places people fly down to; each is fetched when the camera first comes near
  closer(p, dt, small) { for (const c of CLOSE) { if (!c.asked && Math.hypot(p.x - (c.x0 + c.x1) / 2, p.z + (c.n0 + c.n1) / 2) < 2500 && p.y < 2500) { c.asked = true; photo(`close-${c.k}${small ? '-m' : ''}.webp`).then(t => { c.tex.value = t; c.on = true; }).catch(() => {}); } if (c.on && c.mix.value < 1) c.mix.value = clamp(c.mix.value + dt * 1.5); } }
  mesh(a, b, step, map, htex, hole, close) {
    const W = Math.floor((b.w - 1) / step) + 1, H = Math.floor((b.h - 1) / step) + 1, id = new Int32Array(W * H).fill(-1), pos = [], uv = [], idx = []; const at = (c, r) => a[Math.min(b.h - 1, r * step) * b.w + Math.min(b.w - 1, c * step)] / 50;
    const v = (c, r) => { const k = r * W + c; if (id[k] < 0) { id[k] = pos.length / 3; const x = b.x0 + (c * step + .5) * b.cell, n = b.n1 - (r * step + .5) * b.cell; pos.push(x, Math.max(-3, at(c, r)), -n); uv.push((x - b.x0) / (b.x1 - b.x0), (n - b.n0) / (b.n1 - b.n0)); } return id[k]; };
    for (let r = 0; r < H - 1; r++) for (let c = 0; c < W - 1; c++) { let mx = -9; for (let j = -1; j < 3; j++) for (let i = -1; i < 3; i++) mx = Math.max(mx, at(Math.max(0, Math.min(W - 1, c + i)), Math.max(0, Math.min(H - 1, r + j)))); if (mx < 0) continue;
      if (hole) { const x = b.x0 + (c + .5) * step * b.cell, n = b.n1 - (r + .5) * step * b.cell; if (x > hole.x0 + 60 && x < hole.x1 - 60 && n > hole.n0 + 60 && n < hole.n1 - 60) continue; }
      const p = v(c, r), q = v(c + 1, r), s = v(c, r + 1), t = v(c + 1, r + 1); idx.push(p, s, q, q, s, t); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.MeshStandardMaterial({ map, roughness: 1 });
    m.onBeforeCompile = sh => { Object.assign(sh.uniforms, { uHt: { value: htex }, uSnow: U.uSnow, uGreen: U.uGreen, uLamp: U.uLamp }); if (close) CLOSE.forEach((c, i) => { sh.uniforms['uC' + i] = c.tex; sh.uniforms['uB' + i] = c.box; sh.uniforms['uK' + i] = c.mix; });
      sh.fragmentShader = 'uniform sampler2D uHt; uniform float uSnow,uGreen,uLamp;\n' + (close ? 'uniform sampler2D uC0,uC1; uniform vec4 uB0,uB1; uniform float uK0,uK1;\n' : '') + sh.fragmentShader.replace('#include <map_fragment>', `
        float ht = texture2D(uHt, vec2(vMapUv.x, 1. - vMapUv.y)).r; if (ht < .0) discard;
        #include <map_fragment>
${close ? [0, 1].map(i => `        { vec2 q = (vec2(${b.x0.toFixed(1)}, ${b.n0.toFixed(1)}) + vMapUv * ${(b.x1 - b.x0).toFixed(1)} - uB${i}.xy) / uB${i}.zw; vec2 e = min(q, 1. - q) * uB${i}.zw; float k = smoothstep(0., 60., min(e.x, e.y)) * uK${i}; if (k > 0.) diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(uC${i}, q).rgb, k); }\n`).join('') : ''}        vec3 ph = diffuseColor.rgb; float lum = dot(ph, vec3(.3,.59,.11)); float veg = smoothstep(.0, .03, ph.g - max(ph.r, ph.b) * .96);
        vec3 winter = mix(ph, lum * vec3(1.28, 1.02, .72), veg * .8); ph = mix(winter, mix(vec3(lum), ph, 1.25), uGreen) * 1.12;
        float open = smoothstep(.035, .16, lum); ph = mix(ph, vec3(.78,.83,.9), uSnow * mix(.42, .96, open)); diffuseColor.rgb = ph;`); }; m.customProgramCacheKey = () => close ? 'land-close' : 'land';
    const o = new THREE.Mesh(g, m); o.receiveShadow = true; o.frustumCulled = false; return o;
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
          float win = 0., lit = 0.; if (vWl.y > -5.) { vec2 q = vWl / vec2(3.4, 2.9); vec2 f = fract(q); win = step(.28, f.x) * step(f.x, .72) * step(.32, f.y) * step(f.y, .8) * step(0., vWl.y); lit = step(.58, hh(floor(q) + vS * 91.)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.05,.07,.09), win * .85); } else diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.8,.84,.9), uSnow * .95);`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += vec3(1.,.74,.42) * win * lit * uLamp * .045 * (.5 + vS);'); };
    bounce(m); const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; o.frustumCulled = false; return o;
  }
  trees(t, skip) {
    const r = rng(9), cone = (r0, h, y) => { const c = new THREE.ConeGeometry(r0, h, 7, 1, true); c.translate(0, y + h / 2, 0); return c.toNonIndexed(); }; const A = [], B = []; for (let i = 0; i < t.length; i += 3 * skip) (r() < .62 ? A : B).push(i);
    const join = l => { const p = [], n = []; for (const g of l) { p.push(...g.attributes.position.array); n.push(...g.attributes.normal.array); } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3)); return g; };
    const pine = join([cone(.24, .5, .1), cone(.19, .42, .38), cone(.12, .36, .66)]), blob = (q, x, y, z) => { const g = new THREE.IcosahedronGeometry(q, 1); g.scale(1, 1.1, 1); g.translate(x, y, z); return g.index ? g.toNonIndexed() : g; }, limb = (w, len, x, y, z, tilt, turn) => { const c = new THREE.ConeGeometry(w, len, 4, 1, true); c.translate(0, len / 2, 0); c.rotateZ(tilt); c.rotateY(turn); c.translate(x, y, z); return c.toNonIndexed(); };
    const crown = [blob(.24, .06, .7, .02), blob(.2, -.12, .56, .07), blob(.18, .08, .52, -.13)], wood = [limb(.026, .95, 0, 0, 0, 0, 0)]; for (let i = 0; i < 13; i++) { const y = .28 + i * .043; wood.push(limb(.013, .42 - i * .018, 0, y, 0, .95 - i * .03, i * 2.4)); if (i < 9) wood.push(limb(.007, .24, Math.cos(i * 2.4) * -.15, y + .11, Math.sin(i * 2.4) * .15, .5, i * 2.4 + 1.1), limb(.007, .22, Math.cos(i * 2.4) * -.2, y + .15, Math.sin(i * 2.4) * .2, 1.1, i * 2.4 - .8)); }
    const tree = (crown, wood) => { const g = join([...crown, ...wood]), n = crown.reduce((q, g) => q + g.attributes.position.count, 0); g.setAttribute('leafy', new THREE.Float32BufferAttribute(Array.from({ length: g.attributes.position.count }, (_, i) => i < n ? 1 : 0), 1)); return g; }, leaf = tree(crown, wood), plain = tree([blob(.3, 0, .66, 0)], wood.filter((_, i) => !i || i % 5 === 1));   // full branches only where people fly down to
    const close = i => skip === 1 && CLOSE.some(b => t[i] > b.x0 - 200 && t[i] < b.x1 + 200 && t[i + 1] > b.n0 - 200 && t[i + 1] < b.n1 + 200);   // the crown shrinks away as the year turns; the branches stay
    const G = new THREE.Group(), M = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
    for (const [L, geo, kind] of [[A, pine, 0], [B.filter(close), leaf, 1], [B.filter(i => !close(i)), plain, 1]]) { if (!L.length) continue;
      const m = new THREE.MeshStandardMaterial({ roughness: 1, side: kind ? THREE.DoubleSide : THREE.FrontSide }); m.onBeforeCompile = sh => { Object.assign(sh.uniforms, { uSnow: U.uSnow, uGreen: U.uGreen }); sh.vertexShader = `varying float vUpY; ${kind ? 'attribute float leafy; varying float vLeaf; uniform float uGreen;' : ''}\n` + sh.vertexShader.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n vUpY = normal.y; ${kind ? 'vLeaf = leafy;' : ''}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n ${kind ? 'if (leafy > .5) transformed = mix(vec3(0., .6, 0.), transformed, smoothstep(.02, .7, uGreen));' : ''}`); sh.fragmentShader = `uniform float uSnow,uGreen; varying float vUpY; ${kind ? 'varying float vLeaf;' : ''}\n` + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>\n ${kind ? 'diffuseColor.rgb = mix(vec3(.16,.125,.1) * (.7 + diffuseColor.g * 3.), diffuseColor.rgb, vLeaf);' : ''} diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.75,.8,.87), uSnow * smoothstep(.1, .6, vUpY) * ${kind ? '.35' : '.7'});`); }; bounce(m);
      const o = new THREE.InstancedMesh(geo, m, L.length); L.forEach((i, k) => { const h = (kind ? 8 : 10) + r() * 8, w = h * (.8 + r() * .5); q.setFromAxisAngle(Y, r() * 6.28); M.compose(new THREE.Vector3(t[i], t[i + 2] / 10 - .4, -t[i + 1]), q, new THREE.Vector3(w, h, w)); o.setMatrixAt(k, M); kind ? c.setHSL(.24 + r() * .06, .38, .1 + r() * .06) : c.setHSL(.34 + r() * .07, .3, .055 + r() * .045); o.setColorAt(k, c); });
      o.frustumCulled = false; o.receiveShadow = true; o.castShadow = false; G.add(o); }
    return G;
  }
}
