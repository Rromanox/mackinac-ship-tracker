// The real land around the Straits: heights and aerial photo from USGS, shoreline, buildings and street lamps from OpenStreetMap
import * as THREE from 'three';
import { U, early, lights, rng, setScale } from './util.js';

const bin = async f => { const r = await early('/geo/' + f); return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(); };
const json = async f => (await early('/geo/' + f)).json();
const photo = async f => { const im = window.__early?.['/geo/' + f] ?? Object.assign(new Image(), { src: '/geo/' + f }); await im.decode(); const t = new THREE.Texture(im); t.needsUpdate = true; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
const unpack = (buf, w, h) => { const a = new Int16Array(buf); for (let r = 0; r < h; r++) { const o = r * w; if (r) a[o] += a[o - w]; for (let c = 1; c < w; c++) a[o + c] += a[o + c - 1]; } return a; };   // the phone files hold differences, which pack smaller

export class Land {
  async load(q) {
    const sm = q.small, [meta, fb, nb, fp, np] = await Promise.all([json('grid.json'), bin(sm ? 'far-m.bin' : 'far.bin'), bin(sm ? 'near-m.bin' : 'near.bin'), photo(sm ? 'far-m.webp' : 'far.jpg'), photo(sm ? 'near-m.webp' : 'near.jpg')]);
    if (sm) { meta.far = meta.farM; meta.near = meta.nearM; }   // phones: half the height grid
    setScale(meta); this.meta = meta; const F = meta.far, N = meta.near; this.near = sm ? unpack(nb, N.w, N.h) : new Int16Array(nb); this.far = sm ? unpack(fb, F.w, F.h) : new Int16Array(fb);
    const tex = (a, w, h) => { const d = new Uint16Array(w * h); for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) d[r * w + c] = THREE.DataUtils.toHalfFloat(a[r * w + c] / 50); const t = new THREE.DataTexture(d, w, h, THREE.RedFormat, THREE.HalfFloatType); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; };
    this.nearTex = tex(this.near, N.w, N.h); this.farTex = tex(this.far, F.w, F.h); const bx = b => new THREE.Vector4(b.x0, -b.n1, b.x1 - b.x0, b.n1 - b.n0); this.nearBox = bx(N); this.farBox = bx(F);
    this.group = new THREE.Group();
    this.group.add(this.mesh(this.far, F, sm ? 1 : 2, fp, this.farTex, N), this.mesh(this.near, N, q.fast && !sm ? 3 : 2, np, this.nearTex));
    return this;
  }
  async towns(q) {   // houses, trees and street lamps; on a phone they come after the first picture
    const [bl, lm, tb] = await Promise.all([json('buildings.json'), json('lamps.json'), bin('trees.bin')]), trees = this.trees(new Int16Array(tb), q.fast ? 3 : 1); trees.traverse(x => x.layers.set(1));
    this.group.add(this.buildings(bl), trees); const L = []; for (let i = 0; i < lm.length; i += 3) L.push({ p: [lm[i], lm[i + 2] / 10 + 7.5, -lm[i + 1]], c: i % 5 ? 0xffd9a0 : 0xfff2dc, r: .3, k: .75 }); this.group.add(lights(L, { min: 1.2 }));
  }
  height(x, z) { const f = (a, b, s) => { const c = Math.floor((x - b.x0) / b.cell), r = Math.floor((b.n1 + z) / b.cell); return c < 0 || r < 0 || c >= b.w || r >= b.h ? null : a[r * b.w + c] / 50; }; return f(this.near, this.meta.near) ?? f(this.far, this.meta.far) ?? -60; }
  inside(x, z) { const b = this.meta.far; return x > b.x0 && x < b.x1 && -z > b.n0 && -z < b.n1; }
  mesh(a, b, step, map, htex, hole) {
    const W = Math.floor((b.w - 1) / step) + 1, H = Math.floor((b.h - 1) / step) + 1, id = new Int32Array(W * H).fill(-1), pos = [], uv = [], idx = []; const at = (c, r) => a[Math.min(b.h - 1, r * step) * b.w + Math.min(b.w - 1, c * step)] / 50;
    const v = (c, r) => { const k = r * W + c; if (id[k] < 0) { id[k] = pos.length / 3; const x = b.x0 + (c * step + .5) * b.cell, n = b.n1 - (r * step + .5) * b.cell; pos.push(x, Math.max(-3, at(c, r)), -n); uv.push((x - b.x0) / (b.x1 - b.x0), (n - b.n0) / (b.n1 - b.n0)); } return id[k]; };
    for (let r = 0; r < H - 1; r++) for (let c = 0; c < W - 1; c++) { let mx = -9; for (let j = -1; j < 3; j++) for (let i = -1; i < 3; i++) mx = Math.max(mx, at(Math.max(0, Math.min(W - 1, c + i)), Math.max(0, Math.min(H - 1, r + j)))); if (mx < 0) continue;
      if (hole) { const x = b.x0 + (c + .5) * step * b.cell, n = b.n1 - (r + .5) * step * b.cell; if (x > hole.x0 + 60 && x < hole.x1 - 60 && n > hole.n0 + 60 && n < hole.n1 - 60) continue; }
      const p = v(c, r), q = v(c + 1, r), s = v(c, r + 1), t = v(c + 1, r + 1); idx.push(p, s, q, q, s, t); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.MeshStandardMaterial({ map, roughness: 1 });
    m.onBeforeCompile = sh => { Object.assign(sh.uniforms, { uHt: { value: htex }, uSnow: U.uSnow, uGreen: U.uGreen, uLamp: U.uLamp });
      sh.fragmentShader = 'uniform sampler2D uHt; uniform float uSnow,uGreen,uLamp;\n' + sh.fragmentShader.replace('#include <map_fragment>', `
        float ht = texture2D(uHt, vec2(vMapUv.x, 1. - vMapUv.y)).r; if (ht < .0) discard;
        #include <map_fragment>
        vec3 ph = diffuseColor.rgb; float lum = dot(ph, vec3(.3,.59,.11)); float veg = smoothstep(.0, .03, ph.g - max(ph.r, ph.b) * .96);
        vec3 winter = mix(ph, lum * vec3(1.28, 1.02, .72), veg * .8); ph = mix(winter, mix(vec3(lum), ph, 1.25), uGreen) * 1.12;
        float open = smoothstep(.035, .16, lum); ph = mix(ph, vec3(.78,.83,.9), uSnow * mix(.42, .96, open)); diffuseColor.rgb = ph;`); };
    const o = new THREE.Mesh(g, m); o.receiveShadow = true; o.frustumCulled = false; return o;
  }
  buildings(list) {
    const pos = [], nor = [], col = [], wal = [], r = rng(5), pal = [0xe8e4da, 0xd9d3c4, 0xb9b4a8, 0x9aa7ad, 0xc9b28e, 0x8d6a55, 0xf1efe9, 0x7c8b86].map(c => new THREE.Color(c)), roof = [0x4a4643, 0x5b4a42, 0x3c4247, 0x6b6660].map(c => new THREE.Color(c)); const seed = [];
    const push = (p, n, c, w, s) => { pos.push(...p); nor.push(...n); col.push(c.r, c.g, c.b); wal.push(...w); seed.push(s); };
    for (const b of list) { const [h, gy] = b, P = []; for (let i = 2; i < b.length; i += 2) P.push([b[i], -b[i + 1]]); const c = pal[r() * pal.length | 0], rc = roof[r() * roof.length | 0], s = r(), y0 = gy - 1.5, y1 = gy + h, n = P.length; let cx = 0, cz = 0; P.forEach(p => { cx += p[0] / n; cz += p[1] / n; });
      let per = 0; P.forEach((p, i) => { const q = P[(i + 1) % n], dx = q[0] - p[0], dz = q[1] - p[1], L = Math.hypot(dx, dz) || 1, N = [-dz / L, 0, dx / L], a = [p[0], y0, p[1]], d = [q[0], y0, q[1]], e = [q[0], y1, q[1]], f = [p[0], y1, p[1]]; const w0 = [per, -1.5], w1 = [per + L, -1.5], w2 = [per + L, h], w3 = [per, h]; per += L;
        for (const [pt, w] of [[a, w0], [d, w1], [e, w2], [a, w0], [e, w2], [f, w3]]) push(pt, N, c, w, s); });
      if (h < 7 && n <= 8) { const top = [cx, y1 + 2.4, cz]; P.forEach((p, i) => { const q = P[(i + 1) % n], A = new THREE.Vector3(q[0] - p[0], 0, q[1] - p[1]), B = new THREE.Vector3(cx - p[0], 2.4, cz - p[1]), N = A.cross(B).normalize(); if (N.y < 0) N.negate(); for (const pt of [[p[0], y1, p[1]], [q[0], y1, q[1]], top]) push(pt, N.toArray(), rc, [0, -9], s); }); }
      else { const sh = THREE.ShapeUtils.triangulateShape(P.map(p => new THREE.Vector2(p[0], -p[1])), []); for (const t of sh) for (const i of t) push([P[i][0], y1, P[i][1]], [0, 1, 0], rc, [0, -9], s); } }
    const g = new THREE.BufferGeometry(); for (const [k, a, n] of [['position', pos, 3], ['normal', nor, 3], ['color', col, 3], ['wal', wal, 2], ['seed', seed, 1]]) g.setAttribute(k, new THREE.Float32BufferAttribute(a, n));
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .85, side: THREE.DoubleSide });
    m.onBeforeCompile = sh => { sh.uniforms.uLamp = U.uLamp; sh.uniforms.uSnow = U.uSnow;
      sh.vertexShader = 'attribute vec2 wal; attribute float seed; varying vec2 vWl; varying float vS;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vWl = wal; vS = seed;');
      sh.fragmentShader = 'uniform float uLamp,uSnow; varying vec2 vWl; varying float vS; float hh(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }\n' + sh.fragmentShader
        .replace('#include <color_fragment>', `#include <color_fragment>
          float win = 0., lit = 0.; if (vWl.y > -5.) { vec2 q = vWl / vec2(3.4, 2.9); vec2 f = fract(q); win = step(.28, f.x) * step(f.x, .72) * step(.32, f.y) * step(f.y, .8) * step(0., vWl.y); lit = step(.58, hh(floor(q) + vS * 91.)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.05,.07,.09), win * .85); } else diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.8,.84,.9), uSnow * .95);`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += vec3(1.,.74,.42) * win * lit * uLamp * .045 * (.5 + vS);'); };
    const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; o.frustumCulled = false; return o;
  }
  trees(t, skip) {
    const r = rng(9), cone = (r0, h, y) => { const c = new THREE.ConeGeometry(r0, h, 7, 1, true); c.translate(0, y + h / 2, 0); return c.toNonIndexed(); }; const A = [], B = []; for (let i = 0; i < t.length; i += 3 * skip) (r() < .62 ? A : B).push(i);
    const join = l => { const p = [], n = []; for (const g of l) { p.push(...g.attributes.position.array); n.push(...g.attributes.normal.array); } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3)); return g; };
    const pine = join([cone(.24, .5, .1), cone(.19, .42, .38), cone(.12, .36, .66)]), ico = new THREE.IcosahedronGeometry(.3, 1); ico.scale(1, 1.15, 1); ico.translate(0, .66, 0); const leaf = join([ico.index ? ico.toNonIndexed() : ico, cone(.05, .5, 0)]);
    const G = new THREE.Group(), M = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
    for (const [L, geo, kind] of [[A, pine, 0], [B, leaf, 1]]) {
      const m = new THREE.MeshStandardMaterial({ roughness: 1 }); m.onBeforeCompile = sh => { Object.assign(sh.uniforms, { uSnow: U.uSnow, uGreen: U.uGreen }); sh.vertexShader = 'varying float vUpY;\n' + sh.vertexShader.replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n vUpY = normal.y;'); sh.fragmentShader = 'uniform float uSnow,uGreen; varying float vUpY;\n' + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>\n ${kind ? 'diffuseColor.rgb = mix(vec3(.115,.085,.06) * (.7 + diffuseColor.g * 3.), diffuseColor.rgb, uGreen);' : ''} diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.75,.8,.87), uSnow * smoothstep(.1, .6, vUpY) * ${kind ? '.35' : '.7'});`); }; m.customProgramCacheKey = () => 'tree' + kind;
      const o = new THREE.InstancedMesh(geo, m, L.length); L.forEach((i, k) => { const h = (kind ? 8 : 10) + r() * 8, w = h * (.8 + r() * .5); q.setFromAxisAngle(Y, r() * 6.28); M.compose(new THREE.Vector3(t[i], t[i + 2] / 10 - .4, -t[i + 1]), q, new THREE.Vector3(w, h, w)); o.setMatrixAt(k, M); kind ? c.setHSL(.24 + r() * .06, .38, .1 + r() * .06) : c.setHSL(.34 + r() * .07, .3, .055 + r() * .045); o.setColorAt(k, c); });
      o.frustumCulled = false; o.receiveShadow = true; o.castShadow = false; G.add(o); }
    return G;
  }
}
