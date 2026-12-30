// The lake: a surface that rises and falls with the wave trains in sea.js, the mirrored scene stretched by their slopes (that is what draws the long light columns at night), over water that turns teal in the shallows.
// White water where it belongs: on the steepest crests as the wind demands, along a ship's bow, sides and wake, and round the tower piers
import * as THREE from 'three';
import { AXIS, U, clamp, lerp, rng, smooth } from './util.js';
import { Sea, calmBy } from './sea.js';
import { Spray } from './spray.js';

function slopes(size = 512) {   // tileable wave slopes: a sum of sines on whole wave numbers
  const r = rng(11), d = new Float32Array(size * size * 4), w = []; let vx = 0;
  for (let i = 0; i < 90; i++) { const k = 2 + Math.floor(r() ** 1.7 * 46), a = (r() + r() + r() - 1.5) * 1.5, x = Math.round(k * Math.cos(a)), y = Math.round(k * Math.sin(a)); const m = Math.hypot(x, y) || 1; w.push([x, y, r() * 6.283, 1 / m ** 1.25]); }
  const T = new Float32Array(size); for (let i = 0; i < size; i++) T[i] = Math.cos(i / size * 6.283185);
  const hx = new Float32Array(size * size), hy = new Float32Array(size * size);
  for (const [kx, ky, ph, amp] of w) { const off = Math.round(ph / 6.283185 * size); for (let j = 0; j < size; j++) { const b = ky * j + off; for (let i = 0; i < size; i++) { const c = T[(((kx * i + b) % size) + size) % size] * amp; hx[j * size + i] += c * kx; hy[j * size + i] += c * ky; } } }
  for (let i = 0; i < hx.length; i++) vx += hx[i] ** 2 + hy[i] ** 2; vx = Math.sqrt(vx / hx.length / 2);
  for (let i = 0; i < hx.length; i++) { d[i * 4] = hx[i] / vx; d[i * 4 + 1] = hy[i] / vx; d[i * 4 + 3] = 1; }
  { // third channel: foam, a lace of bubbles (bright where two cells meet), in two sizes
    for (const [C, share] of [[34, .62], [83, .38]]) { const px = new Float32Array(C * C), py = new Float32Array(C * C); for (let i = 0; i < C * C; i++) { px[i] = r(); py[i] = r(); }
      for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) { const x = i / size * C, y = j / size * C, cx = x | 0, cy = y | 0; let a = 9, b = 9; for (let v = -1; v < 2; v++) for (let u = -1; u < 2; u++) { const q = ((cy + v + C) % C) * C + (cx + u + C) % C, dx = cx + u + px[q] - x, dy = cy + v + py[q] - y, e = dx * dx + dy * dy; if (e < a) { b = a; a = e; } else if (e < b) b = e; } d[(j * size + i) * 4 + 2] += share * clamp(1 - (Math.sqrt(b) - Math.sqrt(a)) * 1.7); } } }
  const h = new Uint16Array(d.length); for (let i = 0; i < d.length; i++) h[i] = THREE.DataUtils.toHalfFloat(d[i]);
  const t = new THREE.DataTexture(h, size, size, THREE.RGBAFormat, THREE.HalfFloatType); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true; return t;
}

export class Water {
  constructor(land, { size = 1024, taps = 8 } = {}) {
    const NW = taps > 5 ? 12 : 8; this.land = land; this.sea_ = new Sea(NW); this.small = taps <= 5; this.spray = new Spray(this.small ? 700 : 2400); this.eye = new THREE.Vector3(); this.piers = [0, 1, 2, 3].map(() => ({ rest: 0, up: 0 }));
    this.rt = new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType, samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }); this.cam = new THREE.PerspectiveCamera(); this.cam.layers.set(0);
    // Two copies squeezed 8× and 64× top to bottom only: rough water smears reflections vertically, so far lamps become smooth columns instead of sparkle
    const o = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, depthBuffer: false }; this.v8 = new THREE.WebGLRenderTarget(size, size / 8 | 0, o); this.v64 = new THREE.WebGLRenderTarget(size / 2 | 0, size / 64 | 0, o);
    this.sq = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: { t: { value: null }, h: { value: 1 }, m: { value: 1 } }, depthTest: false, depthWrite: false, toneMapped: false, vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: 'uniform sampler2D t; uniform float h, m; varying vec2 v; void main(){ vec3 c = vec3(0.); for (int i = 0; i < 8; i++) c += min(textureLod(t, v + vec2(0., (float(i) - 3.5) / h), 0.).rgb, vec3(m)); gl_FragColor = vec4(c / 8., 1.); }' })); this.sq.frustumCulled = false; this.sqS = new THREE.Scene(); this.sqS.add(this.sq);
    this.u = { uRefl: { value: this.rt.texture }, uR8: { value: this.v8.texture }, uR64: { value: this.v64.texture }, uRH: { value: size }, uVP: { value: new THREE.Matrix4() }, uSl: { value: slopes() }, uTime: U.uTime, uWind: { value: 8 }, uDir: { value: new THREE.Vector2(1, 0) }, uF: { value: new THREE.Vector2(1, 1) },
      uSunL: { value: new THREE.Vector3(0, 1, 0) }, uSunC: { value: new THREE.Color() }, uE: { value: new THREE.Color() }, uFoamE: { value: new THREE.Color() }, uDeep: { value: new THREE.Color() }, uH: { value: land.nearTex }, uHB: { value: land.nearBox }, uHF: { value: land.farTex }, uHFB: { value: land.farBox }, uMaxR: { value: 100 }, uFrame: { value: 0 }, uSea: { value: new THREE.Vector4(1, 0, .1, 0) },   // the real waves: which way they run (x, z), how steep they are on average, height in metres
      uWv: { value: Array.from({ length: NW }, () => new THREE.Vector4(.1, 0, 0, 0)) }, uGrid: { value: new THREE.Vector4(0, Math.PI, 3, 3500) }, uGap: { value: new THREE.Vector2(.02, .02) }, uCap: { value: new THREE.Vector2(9, 0) }, uRain: { value: 0 },
      uPier: { value: [-1, 1].flatMap(t => [-1, 1].map(x => { const u = -t * 579.12, c = Math.cos(-AXIS), q = Math.sin(-AXIS); return new THREE.Vector2(x * 12.7 * c + u * q, -x * 12.7 * q + u * c); })) },
      uWake: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0)) }, uWakeD: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0)) } };
    // Shared by both shaders: how far the shore is, and how a ship's hull shelters the water behind it from the waves
    const common = `uniform vec4 uWv[NW]; uniform sampler2D uH,uHF; uniform vec4 uHB,uHFB,uSea; uniform vec4 uWake[8]; uniform vec4 uWakeD[8];
        float shoreDist(vec2 p){ float o = 1200.; vec2 a = (p - uHB.xy) / uHB.zw; vec2 e = min(a, 1. - a); if (min(e.x, e.y) > .005) o = -texture2D(uH, a).r * 20.; else { a = (p - uHFB.xy) / uHFB.zw; e = min(a, 1. - a); if (min(e.x, e.y) > .001) o = -texture2D(uHF, a).r * 20.; } return o; }
        // The waves a moving hull throws off: slanting crests from the bow, one behind the other, and straight ones across the stern. back: metres behind the bow, ac: metres to the side. Returns height, slope outwards, slope backwards, how near the first crest
        vec4 thrown(float back, float ac, float L, float B, float sp){ float v2 = sp * sp, arm = B * .46 * (1. - exp(-max(back, 0.) / (B * .55))) + max(back, 0.) * .3, u = ac - arm, lam = max(.43 * v2, 3.), k = 6.283 / lam, wide = u > 0. ? lam * .2 + back * .012 : lam * 1.05 + back * .03;
          float amp = .03 * v2 * smoothstep(-3., 5., back) * (.32 + .68 * exp(-max(back, 0.) / 45.)) * exp(-max(back, 0.) / (30. + sp * 75.)) * exp(-u * u / (wide * wide)); float c = cos(k * u), s = sin(k * u); vec4 o = vec4(amp * c, -amp * k * s, amp * k * s * .3, amp * max(c, 0.));
          float st = back - L; if (st > 0.) { float q = 9.81 / v2, b = .0042 * v2 * smoothstep(0., 12., st) * exp(-st / (sp * 60.)) * (1. - smoothstep(.55, 1., ac / (B * .8 + st * .3))); o.x += b * cos(st * q); o.z -= b * q * sin(st * q); } return o; }\n`;
    this.mesh = new THREE.Mesh(this.grid(), new THREE.ShaderMaterial({ uniforms: this.u, toneMapped: false, defines: { TAPS: taps, NW },
      vertexShader: common + `centroid varying vec3 vW; varying float vZ; varying vec2 vP; varying float vK; uniform vec4 uGrid; uniform vec2 uGap;
        void main(){ float b = position.y, r = b <= 0. ? 0. : b < .88 ? uGrid.z * pow(uGrid.w / uGrid.z, b / .88) : uGrid.w * pow(9e4 / uGrid.w, (b - .88) / .12), th = uGrid.x + position.x * uGrid.y; vec2 p = cameraPosition.xz + r * vec2(cos(th), sin(th));
          vec3 o = vec3(0.); vK = 1.; float gap = r * max(uGap.x, uGap.y), sd = 1200.;
          if (r < 9000.) { vec2 d = uSea.xy; sd = shoreDist(p); vK = smoothstep(3., 80., sd) * mix(.4, 1., smoothstep(0., 160., shoreDist(p - d * 420.))) * mix(.62, 1., smoothstep(0., 260., shoreDist(p - d * 1300.))) * mix(.8, 1., smoothstep(0., 400., shoreDist(p - d * 3000.)));   // land upwind keeps the water quiet
            for (int i = 0; i < 4; i++) { vec4 k = uWake[i]; float L = uWakeD[i].x, B = uWakeD[i].y; if (L < 1.) continue; vec2 q = p - k.xy, f = vec2(cos(k.z), sin(k.z)), g = vec2(-f.y, f.x); float t = dot(q, d), x = abs(q.x * d.y - q.y * d.x), w = abs(f.x * d.y - f.y * d.x) * L * .5 + abs(dot(f, d)) * B * .5; if (t > -B && t < w * 6. + 90.) vK *= 1. - .6 * smoothstep(w * 1.15 + 4., w * .6, x) * smoothstep(-B * .3, B * .5, t) * exp(-max(t, 0.) / (w * 1.3 + 25.)); 
              if (k.w > .4) { float a = L * .5 - dot(q, f), c = abs(dot(q, g)); if (a > -20. && a < 900. && c < 400. && gap < 9.) o.y += thrown(a, c, L, B, k.w).x * (1. - smoothstep(4., 9., gap)) * smoothstep(2., 30., sd); } }
            float lod = 1. - smoothstep(.6, .95, r / uGrid.w); if (uSea.w > .04) for (int i = 0; i < NW; i++) { vec4 k = uWv[i]; float q = max(length(k.xy), 1e-4), A = k.z * vK * lod * smoothstep(2.2, 5., 6.283 / q / max(gap, .01)), ph = dot(p, k.xy) + k.w; o.y += A * cos(ph); o.xz -= k.xy / q * A * .85 * sin(ph); } }
          vP = p; vec4 w = vec4(p.x + o.x, o.y, p.y + o.z, 1.); vW = w.xyz; vec4 v = viewMatrix * w; vZ = -v.z; gl_Position = projectionMatrix * v; }`,
      fragmentShader: `precision highp float; centroid varying vec3 vW; varying float vZ; varying vec2 vP; varying float vK; uniform sampler2D uRefl,uR8,uR64; uniform float uRH; uniform sampler2D uSl; uniform mat4 uVP; uniform float uTime,uWind,uMaxR,uFrame,uRain; uniform vec2 uDir,uF,uCap; uniform vec2 uPier[4]; uniform vec3 uSunL,uSunC,uE,uFoamE,uDeep;
        ` + common + `
        vec2 sl(vec2 p, float L, vec2 v, float a){ float c = cos(a), s = sin(a); mat2 m = mat2(c, -s, s, c); vec2 q = texture2D(uSl, (m * (p - v * uTime)) / L).xy; return q * m; }
        float hash(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }
        float n0(vec2 p){ return texture2D(uSl, p / 47.).x; }
        float h2(vec2 p){ p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 7.); }
        vec3 refl(vec2 q, float lod, float row){ float l = clamp(log2(max(row, 1.)) / 3., 0., 2.); vec3 a = l < 1. ? min(textureLod(uRefl, q, lod).rgb, vec3(uMaxR)) : vec3(0.); vec3 b = texture2D(uR8, q).rgb; if (l < 1.) return mix(a, b, l); return mix(b, texture2D(uR64, q).rgb, l - 1.); }
        void main(){ vec3 V = cameraPosition - vW; float D = length(V); V /= D; vec2 p = vP; float w = clamp(uWind / 30., .06, 1.2); vec2 d = uDir;
          vec2 px = dFdx(p), py = dFdy(p); float bub = texture2D(uSl, p / 37. + n0(p) * .02).z * .46 + texture2D(uSl, p.yx / 17. + .37).z * .38 + texture2D(uSl, p / 6.3).z * .16;   // the lace of the foam rides on the water
          float sd = max(shoreDist(p), 0.); float calm = mix(.45, 1., smoothstep(0., 500., sd)) * mix(.6, 1., vK);
          float amp = (.018 + .075 * w) * calm; vec2 g = vec2(-d.y, d.x);
          float ang = atan(d.y, d.x); float gust = .75 + .5 * smoothstep(-.6, .9, texture2D(uSl, (p - d * uTime * 4.) / 2900.).x);
          float own = 1. - .75 * smoothstep(.15, .7, uSea.w);   // the long ripples of a quiet lake give way to the real waves
          vec2 s = (sl(p, 210., d * 7., ang) * .55 + sl(p, 83., d * 4.6 + g * .8, ang + .5) * .7) * own + sl(p, 27., d * 2.8 - g * .5, ang - .4) * .8 + sl(p, 9.3, d * 1.6, ang + .2) * .6 * smoothstep(900., 60., D);
          s *= amp * gust;
          vec2 big = vec2(0.); float up = 0., jam = 0., lost = 0.;
          if (uSea.w > .04) { for (int i = 0; i < NW; i++) { vec4 k = uWv[i]; float A = k.z * vK, q2 = dot(k.xy, k.xy), ph = dot(p, k.xy) + k.w, see = 1. - smoothstep(.7, 2.4, abs(dot(k.xy, px)) + abs(dot(k.xy, py))), c = cos(ph) * see; big -= k.xy * (A * sin(ph) * see); up += A * c; jam += A * sqrt(q2) * c; lost += A * A * q2 * (1. - see) * .5; } big /= max(1. - jam * .85, .45); }
          float upN = up / max(uSea.w, .3), steepN = jam / max(uSea.z, 1e-3) * smoothstep(.08, .4, uSea.w);
          float foam = 0., turb = 0., lay = 0.; float n = texture2D(uSl, p / 31.).x * .5 + texture2D(uSl, p / 11. + .3).y * .5;
          for (int i = 0; i < 8; i++) { vec4 k = uWake[i]; if (k.w < .1) continue; vec4 q = uWakeD[i]; vec2 r = p - k.xy; vec2 f = vec2(cos(k.z), sin(k.z)), si = vec2(-f.y, f.x); float a = -dot(r, f), c = dot(r, si); float L = q.x, B = q.y, sp = k.w; if (abs(c) > 900. || a < -L || a > 5200.) continue;
            float back = a + L * .5, ac = abs(c), sg = c < 0. ? -1. : 1.; float st = a - L * .5;
            vec4 t = thrown(back, ac, L, B, max(sp, .5)); float seen = 1. - smoothstep(.25, .7, (abs(dot(si, px)) + abs(dot(si, py))) / max(.43 * sp * sp, 3.)); s += (si * sg * t.y - f * t.z) * seen;
            float wd = B * .5 + max(st, 0.) * .024; float body = smoothstep(-4., 8., st) * (1. - smoothstep(wd * .55, wd, ac + n * 1.2)) * exp(-max(st, 0.) / (sp * 260.)); turb = max(turb, body);
            float go = clamp(sp / 5., 0., 1.3), rough = clamp(uSea.w * .8, 0., 1.6), hit = q.z;
            foam = max(foam, body * (.3 + .55 * exp(-max(st, 0.) / (sp * 18.))) * exp(-max(st, 0.) / (sp * 110.)) * (.8 + .3 * n));   // churned by the propeller
            float roll = smoothstep(.25, .95, t.w / max(.03 * sp * sp, .02)) * go * exp(-max(back, 0.) / (14. + sp * (5. + 4. * rough))); lay = max(lay, roll * (.95 + .5 * hit));   // the bow wave breaking
            float hullB = B * .5 * (1. - pow(clamp(1. - back / (B * 1.5), 0., 1.), 2.2)); float off = max(ac - hullB + n * .5, 0.) + max(-back, 0.) * 1.1;   // distance to the plating
            float side = exp(-off / (.9 + .8 * rough + 5. * hit * exp(-max(back, 0.) / 34.) + 1.2 * go * exp(-max(back, 0.) / 40.))) * step(back, L + 2.) * step(-14., back); lay = max(lay, side * (.35 * go + .42 * rough * (.5 + .5 * smoothstep(-.3, .5, upN)) + 1.1 * hit * exp(-max(back, 0.) / 40.)));   // waves slapping along her side, and bursting at the bow
            lay = max(lay, .5 * go * exp(-off / 1.3) * smoothstep(-6., 0., back) * exp(-max(back, 0.) / (30. + 60. * go))); }
          for (int i = 0; i < 4; i++) { vec2 r = p - uPier[i]; float e = length(r); if (e > 60.) continue; float to = dot(r / e, -uSea.xy), h = clamp(uSea.w * 1.1, 0., 1.7) * vK; lay = max(lay, h * exp(-max(e - 9.2, 0.) / (1.2 + 2.6 * h * (.5 + .5 * to) + 2. * max(upN, 0.))) * (.42 + .5 * max(upN, 0.))); float lee = smoothstep(7., 2., abs(r.x * uSea.y - r.y * uSea.x)) * smoothstep(4., 12., -to * e) * exp(-max(-to * e, 0.) / 22.); lay = max(lay, lee * h * .4); }   // round the tower piers, and trailing off behind them
          s *= 1. - turb * .65; s *= 1. - .35 * uRain; s += big * (1. - turb * .35);
          if (uRain > .02) { float nr = 1. - smoothstep(25., 110., D); float tk = floor(uTime * 12.); s += texture2D(uSl, p / 5.3 + fract(vec2(tk * .7549, tk * .5698))).xy * .045 * uRain * nr;   // pocked by drops, and near by the rings they leave
            if (D < 90.) for (int i = 0; i < 2; i++) { float fi = float(i); vec2 q = p / (1.1 + fi * .5) + fi * 17.3, c = floor(q); float id = h2(c + fi * 7.), t = uTime * (1.1 + id * .5) + id * 9., e = fract(t); vec2 o = vec2(h2(c + floor(t) * 1.7), h2(c.yx + floor(t) * 2.3)) * .5 + .25, v = fract(q) - o; float l = length(v), ring = sin((l - e * .3) * 46.) * exp(-pow((l - e * .3) * 15., 2.)) * (1. - e); s += v / max(l, .02) * ring * .34 * uRain * (1. - smoothstep(40., 90., D)); } }
          float flat_ = mix(1., .3, smoothstep(120., 1600., D)); vec3 N = normalize(vec3(-s.x * flat_, 1., -s.y * flat_)); float sig = amp * mix(.8, 2.7, smoothstep(30., 1800., D)) * (1. - turb * .5); sig = sqrt(sig * sig + lost * .7 + uRain * .0022);
          float cv = max(dot(N, V), 0.); float cE = clamp(cv + sig * 1.1, 0., 1.); float F = .02 + .98 * pow(1. - cE, 5.); 
          vec4 c0 = uVP * vec4(vW.x, 0., vW.z, 1.); vec2 uv = c0.xy / c0.w * .5 + .5; vec2 Vh = normalize(V.xz + 1e-5); float sv = dot(s, Vh), sw = dot(s, vec2(-Vh.y, Vh.x)); float gz = max(V.y, .012);
          vec3 R = vec3(0.); float j = hash(gl_FragCoord.xy + uFrame * 5.588); float lod = clamp(log2(1. + sig * gz * 2. * uF.x * uRH * .12), 0., 3.); float W = 0.; float row = sig * 3.4 * uF.y * uRH / float(TAPS) * .8;
          for (int i = 0; i < TAPS; i++) { float t = (float(i) + j) / float(TAPS); float e = (t * 2. - .65) * sig * 1.7; float k = exp(-e * e / (sig * sig * 2.4 + 1e-6)); vec2 o = vec2(sw * gz * 2.2, -(abs(sv) * .7 + max(e, -.3 * sig) + sig * .25) * 2.) * uF * .5; o.x += (fract(t * 7.3 + j) - .5) * sig * gz * 1.6 * uF.x; vec2 q = clamp(uv + o, vec2(.002), vec2(.998)); R += refl(q, lod, row) * k; W += k; }
          R /= W;
          float dep = 1. - exp(-sd / 170.); vec3 alb = mix(vec3(.055, .20, .185), vec3(.0045, .030, .052), dep); alb = mix(alb, vec3(.10, .23, .23), turb * .28); alb += vec3(.16,.15,.10) * exp(-sd / 14.);
          float peak = clamp(dot(s, -Vh) * 3. + upN * .22, -.4, 1.); vec3 body = alb * uE / 3.14159 * (1. + peak * 1.2) + uDeep * mix(vec3(1.7, 1.9, 1.5), vec3(1.), dep) * (.55 + .45 * gust) * (1. + peak * 1.6 + turb * 1.2);
          float thinK = smoothstep(.12, .5, upN) * smoothstep(.35, 1.4, uSea.w) * (1. - smoothstep(500., 1800., D)); body += vec3(.010, .052, .046) * uE / 3.14159 * thinK * (1. - V.y) * (1. - V.y) * (.35 + 1.5 * pow(max(dot(-V.xz, normalize(uSunL.xz + 1e-4)), 0.), 3.));   // light through the top of a wave: green
          vec3 Hh = normalize(uSunL + V); float nh = max(dot(N, Hh), 1e-3); float a2 = max(sig * sig * 1.2, .0006); float c2 = nh * nh; float Dg = exp((c2 - 1.) / (a2 * c2)) / (3.14159 * a2 * c2 * c2); vec3 glint = uSunC * step(0., uSunL.y) * min(Dg * F / (4. * max(cv, .08) + .1), 14.) * smoothstep(0., .03, uSunL.y);
          vec3 col = mix(body, R, F) + glint * .6;
          // Whitecaps: only the steepest crests break, as many as the wind calls for; then the foam thins out behind them, and in a gale lies in streaks down the wind
          float near = 1. - smoothstep(300., 2600., D), cap = smoothstep(uCap.x - .35, uCap.x + .5, steepN + n * .45) * near, old = smoothstep(uCap.x - 1.5, uCap.x + .5, steepN * .75 + n * .7 + gust * .35) * smoothstep(-.03, .09, dot(big, uSea.xy)) * near * .62;
          float specks = smoothstep(2.35, 3.3, (texture2D(uSl, (p - d * uTime * 3.) / 61.).x + texture2D(uSl, (p - d * uTime * 2.) / 17.).x) * .8 + gust * .6) * smoothstep(300., 1500., D) * smoothstep(5200., 1500., D) * .8;
          vec2 along = vec2(dot(p, d), dot(p, g)); float streak = smoothstep(.45, 1.5, texture2D(uSl, vec2(along.x / 190., along.y / 21.)).x + .35 * n) * smoothstep(13., 22., uWind * .447) * .3 * (1. - smoothstep(500., 1600., D));
          lay = max(lay, max(max(cap, old), max(specks, streak)) * uCap.y * mix(.3, 1., vK));
          float surf = exp(-sd / 5.) * smoothstep(.2, .9, .5 + .5 * sin(sd * .5 + uTime * .9 + texture2D(uSl, p / 90.).x)) * .6 * (.4 + w);
          foam = max(foam, lay); foam = clamp(smoothstep(1.02 - foam, 1.5 - foam * .95, bub * 1.05 + .14) * (.6 + .4 * min(foam, 1.)) * (.72 + .5 * bub) + surf, 0., 1.);
          float drop = uRain > .02 ? step(1. - .05 * uRain, h2(floor(p * 3.7) + floor(uTime * 14.) * 3.1)) * smoothstep(.22, .08, length(fract(p * 3.7) - .5)) * (1. - smoothstep(25., 90., D)) * .5 : 0.; foam = min(foam + drop, 1.);
          col = mix(col, uFoamE * .92 / 3.14159 * (.74 + .3 * bub + clamp(dot(N.xz, normalize(uSunL.xz + 1e-4)) * .5, -.15, .15)), foam * .95); if (!(col.r + col.g + col.b < 1e4)) col = body; gl_FragColor = vec4(max(col, 0.), 1.); }` }));
    this.mesh.frustumCulled = false; this.mesh.layers.set(1); this.mesh.renderOrder = 2; this.frame = 0;
  }
  // A fan of points spreading out from under the camera: fine close by, wider apart with distance, so that waves near and far have about the same detail on the screen. x: across, -1 to 1; y: row, 0 to 1
  grid(low = this.small) {
    const C = low ? 120 : 256, R = low ? 210 : 380, p = new Float32Array((C + 1) * (R + 1) * 3), ix = new Uint32Array(C * R * 6); let o = 0; for (let j = 0; j <= R; j++) for (let i = 0; i <= C; i++) { p[o++] = i / C * 2 - 1; p[o++] = j / R; p[o++] = 0; }
    o = 0; for (let j = 0; j < R; j++) for (let i = 0; i < C; i++) { const a = j * (C + 1) + i, b = a + C + 1; ix[o++] = a; ix[o++] = a + 1; ix[o++] = b; ix[o++] = a + 1; ix[o++] = b + 1; ix[o++] = b; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setIndex(new THREE.BufferAttribute(ix, 1)); this.C = C; this.R = R; return g;
  }
  // Point the fan where the camera looks: only as wide as the picture, and starting where the water comes into it
  aim(camera) {
    const v = this.v ??= new THREE.Vector3(), f = v.set(0, 0, -1).applyQuaternion(camera.quaternion), yaw = Math.atan2(f.z, f.x), down = Math.asin(clamp(-f.y, -1, 1)), tv = Math.tan(camera.fov * Math.PI / 360), low = down + Math.atan(tv), h = Math.max(camera.position.y - 1.3 * this.u.uSea.value.w, .3); let wide = 0;
    if (low > 1.35) wide = Math.PI; else for (const y of [-1, 1]) for (const x of [-1, 1]) { const q = v.set(x * tv * camera.aspect, y * tv, -1).applyQuaternion(camera.quaternion); let a = Math.abs(Math.atan2(q.z, q.x) - yaw); a = Math.min(a, 6.28319 - a); wide = Math.max(wide, a); }
    const half = [.42, .6, .85, 1.2, 1.7, 2.4].find(a => a > wide + .06) || Math.PI, step = 2 * half / this.C, near = low > 1.35 ? h * .06 : h / Math.tan(low) * .72, r0 = clamp(1.12 ** Math.floor(Math.log(Math.max(near, 1)) / Math.log(1.12)), 1, 2600), far = Math.max(3500, r0 * 3);
    this.u.uGrid.value.set(half === Math.PI ? 0 : Math.round(yaw / step) * step, half, r0, far); this.u.uGap.value.set(step, Math.log(far / r0) / (.88 * this.R));
  }
  // Height of the water at a place, as drawn; and the same for the ships
  calm(x, z) { return calmBy(-20 * this.land.height(x, z)); }
  top(x, z) { return this.sea_.at(x, z) * this.calm(x, z); }
  render(renderer, scene, camera) {   // draw the scene once more from below the lake surface
    const c = this.cam; const tv = Math.tan(Math.min(camera.fov + 16, 112) * Math.PI / 360); c.fov = Math.atan(tv) * 360 / Math.PI; c.aspect = Math.tan(camera.fov * Math.PI / 360) * camera.aspect * 1.1 / tv; c.near = camera.near; c.far = camera.far; c.updateProjectionMatrix();
    const q = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion), up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    c.position.copy(camera.position); c.position.y *= -1; q.y *= -1; up.y *= -1; c.up.copy(up).multiplyScalar(-1); c.lookAt(c.position.clone().add(q)); c.updateMatrixWorld(); c.matrixWorldInverse.copy(c.matrixWorld).invert();
    this.u.uVP.value.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse); const f = 1 / Math.tan(c.fov * Math.PI / 360); this.u.uF.value.set(f / c.aspect, f); this.u.uFrame.value = this.frame++ % 32;
    const sh = renderer.shadowMap.autoUpdate, old = renderer.getRenderTarget(); renderer.shadowMap.autoUpdate = false; renderer.setRenderTarget(this.rt); renderer.clear(); renderer.render(scene, c); const q8 = this.sq.material.uniforms; q8.m.value = this.u.uMaxR.value; q8.t.value = this.rt.texture; q8.h.value = this.rt.height; renderer.setRenderTarget(this.v8); renderer.render(this.sqS, c); q8.t.value = this.v8.texture; q8.h.value = this.v8.height; renderer.setRenderTarget(this.v64); renderer.render(this.sqS, c); renderer.setRenderTarget(old); renderer.shadowMap.autoUpdate = sh;
    this.aim(camera); this.eye.copy(camera.position);
  }
  resize(s) { this.rt.setSize(s, s); this.v8.setSize(s, s / 8 | 0); this.v64.setSize(s / 2 | 0, s / 64 | 0); this.u.uRH.value = s; }
  // height in metres, period in seconds, `to`: compass direction the waves run towards
  sea(height, period, to, now) { this.sea_.set(height, period, to, now); }
  step(dt) { const S = this.sea_; S.step(dt); this.u.uSea.value.set(S.dir.x, S.dir.z, S.steep, S.Hs); S.w.forEach((w, i) => this.u.uWv.value[i].set(w.kx, w.kz, w.A, w.ph));
    if (S.Hs > .5 && dt > 0) this.piers.forEach((q, i) => { const c = this.u.uPier.value[i], x = c.x - S.dir.x * 9.5, z = c.y - S.dir.z * 9.5; q.rest -= dt; const up = S.at(x, z) / S.Hs; const was = q.up; q.up = up; if (was > .15 && up < was && q.rest < 0 && this.near(x, z, 2200)) { q.rest = 1.3 + Math.random(); const s = clamp(was * 2, .3, 1) * smooth(.5, 2.2, S.Hs); this.spray.burst(Math.round((this.small ? 26 : 70) * (.4 + s)), x, up * S.Hs + .3, z, [-S.dir.x * .4, -S.dir.z * .4], 15, 4.5 + 12 * s); } }); }
  near(x, z, d) { return (this.eye.x - x) ** 2 + (this.eye.z - z) ** 2 < d * d; }
  light(env) {
    { const U10 = env.wx.wind * .447, part = clamp(3.84e-6 * U10 ** 3.41, 0, .14) * smooth(.12, .6, this.sea_.Hs), z = part > 1e-5 ? Math.sqrt(-2 * Math.log(part * 2.2)) - .35 : 9; this.u.uCap.value.set(z, smooth(4.5, 11, U10)); }   // the share of the lake that is white at that wind (Monahan, 1980)
    this.u.uRain.value = env.wx.rain; this.spray.u.uC.value.copy(this.u.uFoamE.value).multiplyScalar(.27); this.spray.u.uW.value.copy(this.u.uDir.value).multiplyScalar(env.wx.wind * .447 * .55);
    const u = this.u; u.uSunL.value.copy(env.sunLocal); u.uSunC.value.copy(env.sun.color).multiplyScalar(env.sunUp ? env.block : 0); u.uE.value.copy(env.sunE).add(env.skyE); u.uFoamE.value.copy(u.uE.value); { const k = (1 - smooth(4, 14, env.el)) * lerp(1, .42, env.night) / env.exposure; u.uDeep.value.setRGB(.0105 * k, .0225 * k, .036 * k); } /* the blue of the lake itself when the sun is low: seen from above there is little sky in it, and it must not go black */ u.uWind.value = env.wx.wind; u.uMaxR.value = 60 / env.exposure * (1 + 2 * env.night); }
  wakes(list) { for (let i = 0; i < 8; i++) { const s = list[i], a = this.u.uWake.value[i], b = this.u.uWakeD.value[i]; if (!s) { a.w = 0; b.x = 0; continue; } a.set(s.x, s.z, s.dir, clamp(s.v, 0, 11)); b.set(s.L, s.B, s.hit || 0, 0); } }
}
