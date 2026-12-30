// Mackinaw City as it was measured: every roof, wall height and tree comes from the public USGS laser scan of 2019; outlines and uses from OpenStreetMap; roof colours from the aerial photo.
// town.bin and trees-town.bin are small gzip files of whole numbers. What a wall looks like (siding, windows, doors, shop fronts) is drawn by kind: nobody has measured that.
import * as THREE from 'three';
import { U, bounce, rng } from './util.js';

const HOUSE = [0xe9e5da, 0xdcd6c6, 0xc3bdae, 0xa6b0b3, 0xcdb994, 0xf2f0ea, 0x8a979a, 0xb7a58c, 0xd8dcd9, 0x8c6f5c], LODGE = [0xefe9dc, 0xe2d8c3, 0xd9cdb4, 0xf3f1ec, 0xc9b896], SHOP = [0xd8c7a4, 0xb5533f, 0x5e7f78, 0xe8dfca, 0x7c8ea0, 0xc79a5b, 0x93614c, 0xeeeae0], TRADE = [0xcfcabd, 0xb9b3a6, 0xe0dccf, 0xa79a88], TRIM = new THREE.Color(0xf1eee6);

const WHITE = [0xf4f2ec, 0xf4f2ec, 0xefeade, 0xf7f6f2, 0xe9e2cf, 0xe6d9a8, 0xc9d3d6, 0xd9c7b0, 0xbfcabd, 0x9fb0b8, 0xc98f7c], MAIN = [0xf2efe6, 0xe9dfc4, 0xe8d49a, 0xb9c7cd, 0x94604f, 0xd8b98c, 0xf5f4f0, 0x8fa596];   // Mackinac Island: mostly white, some soft colours

export function town(buf, isle) {
  const a = new Int16Array(buf), r = rng(11), pos = [], nor = [], col = [], wal = [], par = [], BX = a[1], BN = a[2]; let i = 3; const n3 = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const put = (p, n, c, u, v, t, s, e) => { pos.push(p[0], p[1], p[2]); nor.push(n.x, n.y, n.z); col.push(c.r, c.g, c.b); wal.push(u, v); par.push(t, s, e); };
  for (let b = 0; b < a[0]; b++) {
    const kind = a[i++], rg = a[i++], bl = a[i++], ox = a[i++] + BX, on = a[i++] + BN, gy = a[i++] / 50, s = r(), roof = new THREE.Color(((rg >> 7) & 255) << 16 | (rg & 127) << 9 | bl), set = [isle ? WHITE : HOUSE, LODGE, isle ? MAIN : SHOP, isle ? WHITE : HOUSE, TRADE, [0xeceae2], [0xd3c0aa], [0xf6f4ee], [0xd2cec2]][kind], wall = new THREE.Color(set[r() * set.length | 0]);
    const at = k => [ox + a[k] / 25, a[k + 2] / 50, -(on + a[k + 1] / 25)];
    for (let p = a[i++]; p > 0; p--) { const rings = []; for (let q = a[i++]; q > 0; q--) { const R = []; for (let m = a[i++]; m > 0; m--) { R.push(at(i)); i += 3; } rings.push(R); }
      const flat = rings.map(R => R.map(v => new THREE.Vector2(v[0], v[2]))), all = rings.flat(); 
      for (const t of THREE.ShapeUtils.triangulateShape(flat[0], flat.slice(1))) { let [A, B, C] = t.map(k => all[k]); n3.crossVectors(e1.set(B[0] - A[0], B[1] - A[1], B[2] - A[2]), e2.set(C[0] - A[0], C[1] - A[1], C[2] - A[2])).normalize(); if (n3.y < 0) { n3.negate(); [B, C] = [C, B]; } for (const v of [A, B, C]) put(v, n3, roof, 0, v[1] - gy, 3, s, 0); } }
    for (let q = a[i++]; q > 0; q--) { const [ax, an, bx, bn, ta, tb, la, lb, u0, u1, ev, t] = a.subarray(i, i += 12), X0 = ox + ax / 25, Z0 = -(on + an / 25), X1 = ox + bx / 25, Z1 = -(on + bn / 25), L = Math.hypot(X1 - X0, Z1 - Z0) || 1; n3.set(-(Z1 - Z0) / L, 0, (X1 - X0) / L);
      const c = t === 2 ? TRIM : wall, k = t === 0 ? 10 + kind : t === 3 ? 20 + kind : t, P = [[X0, la / 50, Z0, u0 / 100], [X1, lb / 50, Z1, u1 / 100], [X1, tb / 50, Z1, u1 / 100], [X0, ta / 50, Z0, u0 / 100]]; for (const j of [0, 1, 2, 0, 2, 3]) put(P[j], n3, c, P[j][3], P[j][1] - gy, k, s, ev / 50); } }
  const g = new THREE.BufferGeometry(); for (const [k, v, n] of [['position', pos, 3], ['normal', nor, 3], ['color', col, 3], ['wal', wal, 2], ['par', par, 3]]) g.setAttribute(k, new THREE.Float32BufferAttribute(v, n));
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .88, side: THREE.DoubleSide });
  m.onBeforeCompile = sh => { sh.uniforms.uLamp = U.uLamp; sh.uniforms.uSnow = U.uSnow;
    sh.vertexShader = 'attribute vec2 wal; attribute vec3 par; varying vec2 vWl; flat varying vec3 vPr; varying vec3 vAt,vNm;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vWl = wal; vPr = par; vAt = position; vNm = normal;');
    sh.fragmentShader = `uniform float uLamp,uSnow; varying vec2 vWl; flat varying vec3 vPr; varying vec3 vAt,vNm; float glass = 0., lit = 0.;
      float hh(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); } float nz(vec2 p){ vec2 i = floor(p), f = fract(p); f *= f * (3. - 2. * f); return mix(mix(hh(i), hh(i + vec2(1,0)), f.x), mix(hh(i + vec2(0,1)), hh(i + vec2(1,1)), f.x), f.y); }
      float bx(vec2 f, vec4 b, vec2 w){ vec2 l = smoothstep(b.xy - w, b.xy + w, f), h = 1. - smoothstep(b.zw - w, b.zw + w, f); return l.x * l.y * h.x * h.y; }\n` + sh.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        float ty = floor(vPr.x + .5), sd = vPr.y; vec2 aw = fwidth(vWl);
        if (ty == 3.) { float st = step(.12, 1. - vNm.y * vNm.y); vec2 p = vAt.xz; float cs = vAt.y / .13; diffuseColor.rgb *= .86 + .2 * nz(p * .45) + .1 * nz(p * 2.7); diffuseColor.rgb *= 1. - .16 * st * step(fract(cs), .25) * (1. - smoothstep(.25, .8, fwidth(cs))); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.93,.94,.95), uSnow * (.86 + .14 * nz(p * .8)) * smoothstep(.3, .62, vNm.y)); }
        else if (ty != 2.) { float cl = vWl.y / .19; diffuseColor.rgb *= .95 + .07 * nz(vec2(vAt.x + vAt.z, vWl.y) * 1.4); diffuseColor.rgb *= 1. - .13 * step(fract(cl), .16) * (1. - smoothstep(.25, .8, fwidth(cl))); diffuseColor.rgb = mix(diffuseColor.rgb * .72, diffuseColor.rgb, smoothstep(.2, .5, vWl.y)); }
        if (ty >= 10. && vWl.y > 0.) { float only = step(19.5, ty), kd = ty - 10. - 10. * only, own = step(4.5, kd) * step(kd, 6.5);   /* the owner's two motels, as in the owner's photos: white with red doors, tan brick with blue doors */ vec2 q = vec2(vWl.x, vWl.y / 2.8), f = fract(q), id = floor(q), w = vec2(aw.x, aw.y / 2.8) * .7; float fl = max(1., floor((vPr.z + .35) / 2.8)), on = step(id.y, fl - .5), low = step(id.y, .5), h = hh(id + sd * 91.), door = 0., rim = 0.; vec3 dc = mix(vec3(.32,.09,.07), mix(vec3(.08,.16,.24), vec3(.75,.73,.68), step(.6, sd)), step(.3, fract(sd * 7.)));
          if (own > .5) dc = mix(vec3(.33,.02,.035), vec3(.1,.33,.55), step(5.5, kd));
          if (kd == 6.) { vec2 br = vec2(vWl.x * 15. + .5 * mod(floor(vWl.y / .075), 2.), vWl.y / .075); float far = 1. - smoothstep(.2, .7, fwidth(br.y)); diffuseColor.rgb *= 1. + far * (.34 * hh(floor(br)) - .2); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.62,.58,.52), far * .5 * step(fract(br.y), .14)); }
          if (own > .5) { glass = bx(f, vec4(.1,.36,.44,.78), w); rim = bx(f, vec4(.07,.33,.47,.81), w); door = (1. - only) * bx(f, vec4(.62,.0,.85,.75), w); }
          else if (kd == 1.) { glass = bx(f, vec4(.1,.34,.5,.8), w); rim = bx(f, vec4(.07,.31,.53,.83), w); door = bx(f, vec4(.63,.0,.86,.76), w); float up = step(.5, id.y) * on; float slab = up * bx(f, vec4(-1.,-.02,2.,.045), w), rail = up * bx(f, vec4(-1.,.35,2.,.375), w); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.8), max(slab, rail)); }
          else if (kd == 2. && low > .5) { glass = bx(f, vec4(.05,.14,.95,.7), w); rim = bx(f, vec4(.02,.1,.98,.74), w); float aw2 = bx(f, vec4(-1.,.78,2.,.96), w); vec3 ac = mix(vec3(.42,.07,.06), mix(vec3(.05,.2,.16), vec3(.07,.13,.3), step(.66, sd)), step(.33, sd)); diffuseColor.rgb = mix(diffuseColor.rgb, ac * (.8 + .5 * step(.5, fract(f.x * 7.)) * step(.5, fract(sd * 13.))), aw2); }
          else if (kd == 7.) { glass = bx(f, vec4(.28,.2,.72,.8), w); rim = bx(f, vec4(.23,.15,.77,.85), w); }
          else if (kd == 4.) { float s4 = step(.34, h); glass = s4 * bx(f, vec4(.2,.36,.8,.76), w); rim = s4 * bx(f, vec4(.17,.33,.83,.79), w); door = low * step(h, .1) * bx(f, vec4(.35,.0,.65,.78), w); }
          else { float d = low * step(h, .16), s0 = step(.1, h) * (1. - d); glass = s0 * max(bx(f, vec4(.34,.33,.66,.55), w), bx(f, vec4(.34,.57,.66,.79), w)); rim = s0 * bx(f, vec4(.3,.29,.7,.83), w); door = d * bx(f, vec4(.36,.0,.64,.76), w); }
          glass *= on; rim *= on; door *= low + (1. - low) * on * max(own, step(kd, 1.5) * step(.5, kd)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.86,.85,.82), rim * .9); diffuseColor.rgb = mix(diffuseColor.rgb, dc, door); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.06,.085,.11) + .07 * hh(id * 3.1 + sd), glass); lit = step(kd == 2. ? .3 : .56, hh(id + sd * 37.)); }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = mix(roughnessFactor, .14, glass);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += vec3(1.,.74,.42) * glass * lit * uLamp * .05 * (.5 + vPr.y);'); };
  m.customProgramCacheKey = () => 'town'; bounce(m); const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; o.frustumCulled = false; return o;
}
