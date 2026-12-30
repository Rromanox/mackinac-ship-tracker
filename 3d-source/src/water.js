// The lake: mirrored scene stretched by real wave slopes (that is what draws the long light columns at night), over water that turns teal in the shallows
import * as THREE from 'three';
import { U, clamp, lerp, rng, smooth } from './util.js';

function slopes(size = 512) {   // tileable wave slopes: a sum of sines on whole wave numbers
  const r = rng(11), d = new Float32Array(size * size * 4), w = []; let vx = 0;
  for (let i = 0; i < 90; i++) { const k = 2 + Math.floor(r() ** 1.7 * 46), a = (r() + r() + r() - 1.5) * 1.5, x = Math.round(k * Math.cos(a)), y = Math.round(k * Math.sin(a)); const m = Math.hypot(x, y) || 1; w.push([x, y, r() * 6.283, 1 / m ** 1.25]); }
  const T = new Float32Array(size); for (let i = 0; i < size; i++) T[i] = Math.cos(i / size * 6.283185);
  const hx = new Float32Array(size * size), hy = new Float32Array(size * size);
  for (const [kx, ky, ph, amp] of w) { const off = Math.round(ph / 6.283185 * size); for (let j = 0; j < size; j++) { const b = ky * j + off; for (let i = 0; i < size; i++) { const c = T[(((kx * i + b) % size) + size) % size] * amp; hx[j * size + i] += c * kx; hy[j * size + i] += c * ky; } } }
  for (let i = 0; i < hx.length; i++) vx += hx[i] ** 2 + hy[i] ** 2; vx = Math.sqrt(vx / hx.length / 2);
  for (let i = 0; i < hx.length; i++) { d[i * 4] = hx[i] / vx; d[i * 4 + 1] = hy[i] / vx; d[i * 4 + 3] = 1; }
  const h = new Uint16Array(d.length); for (let i = 0; i < d.length; i++) h[i] = THREE.DataUtils.toHalfFloat(d[i]);
  const t = new THREE.DataTexture(h, size, size, THREE.RGBAFormat, THREE.HalfFloatType); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true; return t;
}

export class Water {
  constructor(land, { size = 1024, taps = 8 } = {}) {
    this.rt = new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType, samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }); this.cam = new THREE.PerspectiveCamera(); this.cam.layers.set(0);
    // Two copies squeezed 8× and 64× top to bottom only: rough water smears reflections vertically, so far lamps become smooth columns instead of sparkle
    const o = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, depthBuffer: false }; this.v8 = new THREE.WebGLRenderTarget(size, size / 8 | 0, o); this.v64 = new THREE.WebGLRenderTarget(size / 2 | 0, size / 64 | 0, o);
    this.sq = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: { t: { value: null }, h: { value: 1 }, m: { value: 1 } }, depthTest: false, depthWrite: false, toneMapped: false, vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: 'uniform sampler2D t; uniform float h, m; varying vec2 v; void main(){ vec3 c = vec3(0.); for (int i = 0; i < 8; i++) c += min(textureLod(t, v + vec2(0., (float(i) - 3.5) / h), 0.).rgb, vec3(m)); gl_FragColor = vec4(c / 8., 1.); }' })); this.sq.frustumCulled = false; this.sqS = new THREE.Scene(); this.sqS.add(this.sq);
    const g = new THREE.BufferGeometry(), p = [0, 0, 0], ix = [], S = 96, rs = []; for (let i = 0; i < 40; i++) rs.push(4 * 1.31 ** i); const rings = rs.filter(r => r < 9e4);
    for (const r of rings) for (let i = 0; i < S; i++) p.push(Math.cos(i / S * 6.283185) * r, 0, Math.sin(i / S * 6.283185) * r);
    for (let i = 0; i < S; i++) ix.push(0, 1 + (i + 1) % S, 1 + i); for (let k = 0; k < rings.length - 1; k++) for (let i = 0; i < S; i++) { const a = 1 + k * S + i, b = 1 + k * S + (i + 1) % S; ix.push(a, b, a + S, b, b + S, a + S); }
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setIndex(ix);
    this.u = { uRefl: { value: this.rt.texture }, uR8: { value: this.v8.texture }, uR64: { value: this.v64.texture }, uRH: { value: size }, uVP: { value: new THREE.Matrix4() }, uSl: { value: slopes() }, uTime: U.uTime, uWind: { value: 8 }, uDir: { value: new THREE.Vector2(1, 0) }, uF: { value: new THREE.Vector2(1, 1) },
      uSunL: { value: new THREE.Vector3(0, 1, 0) }, uSunC: { value: new THREE.Color() }, uE: { value: new THREE.Color() }, uFoamE: { value: new THREE.Color() }, uDeep: { value: new THREE.Color() }, uH: { value: land.nearTex }, uHB: { value: land.nearBox }, uHF: { value: land.farTex }, uHFB: { value: land.farBox }, uMaxR: { value: 100 }, uFrame: { value: 0 }, uSea: { value: new THREE.Vector4(1, 0, .3, 0) },   // the real waves: which way they run (x, z), waves per metre times 2π, height in metres
      uWake: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0)) }, uWakeD: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0)) } };
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: this.u, toneMapped: false, defines: { TAPS: taps },
      vertexShader: 'centroid varying vec3 vW; varying float vZ; void main(){ vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; vec4 v = viewMatrix * w; vZ = -v.z; gl_Position = projectionMatrix * v; }',
      fragmentShader: `precision highp float; centroid varying vec3 vW; varying float vZ; uniform sampler2D uRefl,uR8,uR64; uniform float uRH; uniform sampler2D uSl,uH,uHF; uniform mat4 uVP; uniform vec4 uSea; uniform float uTime,uWind,uMaxR,uFrame; uniform vec2 uDir,uF; uniform vec3 uSunL,uSunC,uE,uFoamE,uDeep; uniform vec4 uHB,uHFB; uniform vec4 uWake[8]; uniform vec4 uWakeD[8];
        vec2 sl(vec2 p, float L, vec2 v, float a){ float c = cos(a), s = sin(a); mat2 m = mat2(c, -s, s, c); vec2 q = texture2D(uSl, (m * (p - v * uTime)) / L).xy; return q * m; }
        float hash(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }
        float shoreDist(vec2 p){ float o = 1200.; vec2 a = (p - uHB.xy) / uHB.zw; vec2 e = min(a, 1. - a); if (min(e.x, e.y) > .005) o = -texture2D(uH, a).r * 20.; else { a = (p - uHFB.xy) / uHFB.zw; e = min(a, 1. - a); if (min(e.x, e.y) > .001) o = -texture2D(uHF, a).r * 20.; } return o; }
        vec3 refl(vec2 q, float lod, float row){ float l = clamp(log2(max(row, 1.)) / 3., 0., 2.); vec3 a = l < 1. ? min(textureLod(uRefl, q, lod).rgb, vec3(uMaxR)) : vec3(0.); vec3 b = texture2D(uR8, q).rgb; if (l < 1.) return mix(a, b, l); return mix(b, texture2D(uR64, q).rgb, l - 1.); }
        void main(){ vec3 V = cameraPosition - vW; float D = length(V); V /= D; vec2 p = vW.xz; float w = clamp(uWind / 30., .06, 1.2); vec2 d = uDir;
          float sd = max(shoreDist(p), 0.); float calm = mix(.45, 1., smoothstep(0., 500., sd));
          float amp = (.018 + .075 * w) * calm; vec2 g = vec2(-d.y, d.x);
          float ang = atan(d.y, d.x); float gust = .75 + .5 * smoothstep(-.6, .9, texture2D(uSl, (p - d * uTime * 4.) / 2900.).x);
          vec2 s = sl(p, 210., d * 7., ang) * .55 + sl(p, 83., d * 4.6 + g * .8, ang + .5) * .7 + sl(p, 27., d * 2.8 - g * .5, ang - .4) * .8 + sl(p, 9.3, d * 1.6, ang + .2) * .6 * smoothstep(900., 60., D);
          s *= amp * gust; float up = 0.;
          if (uSea.w > .01) { float grp = .62 + .38 * texture2D(uSl, (p - uSea.xy * uTime * 2.) / 900.).x; for (int i = 0; i < 5; i++) { float fi = float(i), a = (fi - 2.) * .21 + sin(fi * 7.1) * .06, q = uSea.z * (.72 + fi * .17), c = cos(a), z = sin(a); vec2 h = vec2(uSea.x * c - uSea.y * z, uSea.x * z + uSea.y * c); float ph = dot(p, h) * q - sqrt(9.81 * q) * uTime + fi * 2.4 + texture2D(uSl, p / 700. + fi * .17).x * 1.3; float see = 1. - smoothstep(.7, 2.4, fwidth(ph)), A = uSea.w * (i == 1 || i == 2 ? .27 : .16) * see * grp; s -= h * (A * q * sin(ph)) * mix(.35, 1., calm) * 1.25; up += A * cos(ph); } }   // long crests at the wave model's height and period, moving at the speed such waves have
          float foam = 0., turb = 0.; float n = texture2D(uSl, p / 31.).x * .5 + texture2D(uSl, p / 11. + .3).y * .5;
          for (int i = 0; i < 8; i++) { vec4 k = uWake[i]; if (k.w < .1) continue; vec4 q = uWakeD[i]; vec2 r = p - k.xy; vec2 f = vec2(cos(k.z), sin(k.z)); float a = -dot(r, f), c = dot(r, vec2(-f.y, f.x)); float L = q.x, B = q.y, sp = k.w; if (abs(c) > 900. || a < -L || a > 5200.) continue;
            float back = max(a + L * .5, -2.); float ac = abs(c); float arm = (back) * .34 + B * .4; float bow = smoothstep(-2., 6., back) * exp(-abs(ac - arm) / (3. + back * .02)) * exp(-back / (260. + sp * 60.)) * sp / 6.;
            float ph = back * .9 - ac * 1.9; s += (f * .8 + vec2(-f.y, f.x) * sign(c) * .6) * sin(ph / (2. + sp * .7)) * bow * .16;
            float st = a - L * .5; float wd = B * .55 + max(st, 0.) * .022; float body = smoothstep(-4., 8., st) * (1. - smoothstep(wd * .5, wd, ac)) * exp(-max(st,0.) / (sp * 260.)); turb = max(turb, body);
            float lace = smoothstep(.1, 1.2, n + body * 1.7 - max(st, 0.) / (sp * 60.)); foam += body * lace * exp(-max(st,0.) / (sp * 75.)) * .85;
            float hug = exp(-max(ac - B * .52, 0.) / 1.6) * step(abs(a), L * .5) * .5 * smoothstep(.1, 1., n + .5) ; float bw = exp(-length(vec2(a + L * .5, max(ac - B * .2, 0.))) / 7.) * smoothstep(-.2, .8, n + .7); foam += (hug * .6 + bw) * clamp(sp / 5., 0., 1.2); }
          s *= 1. - turb * .65;
          float flat_ = mix(1., .3, smoothstep(120., 1600., D)); vec3 N = normalize(vec3(-s.x * flat_, 1., -s.y * flat_)); float sig = amp * mix(.8, 2.7, smoothstep(30., 1800., D)) * (1. - turb * .5);
          float cv = max(dot(N, V), 0.); float cE = clamp(cv + sig * 1.1, 0., 1.); float F = .02 + .98 * pow(1. - cE, 5.); 
          vec4 c0 = uVP * vec4(vW.x, 0., vW.z, 1.); vec2 uv = c0.xy / c0.w * .5 + .5; vec2 Vh = normalize(V.xz + 1e-5); float sv = dot(s, Vh), sw = dot(s, vec2(-Vh.y, Vh.x)); float gz = max(V.y, .012);
          vec3 R = vec3(0.); float j = hash(gl_FragCoord.xy + uFrame * 5.588); float lod = clamp(log2(1. + sig * gz * 2. * uF.x * uRH * .12), 0., 3.); float W = 0.; float row = sig * 3.4 * uF.y * uRH / float(TAPS) * .8;
          for (int i = 0; i < TAPS; i++) { float t = (float(i) + j) / float(TAPS); float e = (t * 2. - .65) * sig * 1.7; float k = exp(-e * e / (sig * sig * 2.4 + 1e-6)); vec2 o = vec2(sw * gz * 2.2, -(abs(sv) * .7 + max(e, -.3 * sig) + sig * .25) * 2.) * uF * .5; o.x += (fract(t * 7.3 + j) - .5) * sig * gz * 1.6 * uF.x; vec2 q = clamp(uv + o, vec2(.002), vec2(.998)); R += refl(q, lod, row) * k; W += k; }
          R /= W;
          float dep = 1. - exp(-sd / 170.); vec3 alb = mix(vec3(.055, .20, .185), vec3(.0045, .030, .052), dep); alb = mix(alb, vec3(.10, .23, .23), turb * .28); alb += vec3(.16,.15,.10) * exp(-sd / 14.);
          float peak = clamp(dot(s, -Vh) * 3. + up / max(uSea.w, .3) * .22, -.4, 1.); vec3 body = alb * uE / 3.14159 * (1. + peak * 1.2) + uDeep * mix(vec3(1.7, 1.9, 1.5), vec3(1.), dep) * (.55 + .45 * gust) * (1. + peak * 1.6 + turb * 1.2);
          vec3 Hh = normalize(uSunL + V); float nh = max(dot(N, Hh), 1e-3); float a2 = max(sig * sig * 1.2, .0006); float c2 = nh * nh; float Dg = exp((c2 - 1.) / (a2 * c2)) / (3.14159 * a2 * c2 * c2); vec3 glint = uSunC * step(0., uSunL.y) * min(Dg * F / (4. * max(cv, .08) + .1), 14.) * smoothstep(0., .03, uSunL.y);
          vec3 col = mix(body, R, F) + glint * .6;
          float crest = smoothstep(2.1, 3.2, (texture2D(uSl, (p - d * uTime * 3.) / 61.).x + texture2D(uSl, (p - d * uTime * 2.) / 17.).x) * .8 + gust * .6) * max(smoothstep(.45, 1., w), smoothstep(.6, 1.6, uSea.w) * .8) * smoothstep(3500., 300., D) * (.7 + .6 * smoothstep(0., .5, up / max(uSea.w, .3)));
          float surf = exp(-sd / 5.) * smoothstep(.2, .9, .5 + .5 * sin(sd * .5 + uTime * .9 + texture2D(uSl, p / 90.).x)) * .6; foam = clamp(foam + crest * .7 + surf * (.4 + w), 0., 1.);
          col = mix(col, uFoamE * .72 / 3.14159, foam); if (!(col.r + col.g + col.b < 1e4)) col = body; gl_FragColor = vec4(max(col, 0.), 1.); }` }));
    this.mesh.frustumCulled = false; this.mesh.layers.set(1); this.mesh.renderOrder = 2; this.frame = 0;
  }
  render(renderer, scene, camera) {   // draw the scene once more from below the lake surface
    const c = this.cam; const tv = Math.tan(Math.min(camera.fov + 16, 112) * Math.PI / 360); c.fov = Math.atan(tv) * 360 / Math.PI; c.aspect = Math.tan(camera.fov * Math.PI / 360) * camera.aspect * 1.1 / tv; c.near = camera.near; c.far = camera.far; c.updateProjectionMatrix();
    const q = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion), up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    c.position.copy(camera.position); c.position.y *= -1; q.y *= -1; up.y *= -1; c.up.copy(up).multiplyScalar(-1); c.lookAt(c.position.clone().add(q)); c.updateMatrixWorld(); c.matrixWorldInverse.copy(c.matrixWorld).invert();
    this.u.uVP.value.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse); const f = 1 / Math.tan(c.fov * Math.PI / 360); this.u.uF.value.set(f / c.aspect, f); this.u.uFrame.value = this.frame++ % 32;
    const sh = renderer.shadowMap.autoUpdate, old = renderer.getRenderTarget(); renderer.shadowMap.autoUpdate = false; renderer.setRenderTarget(this.rt); renderer.clear(); renderer.render(scene, c); const q8 = this.sq.material.uniforms; q8.m.value = this.u.uMaxR.value; q8.t.value = this.rt.texture; q8.h.value = this.rt.height; renderer.setRenderTarget(this.v8); renderer.render(this.sqS, c); q8.t.value = this.v8.texture; q8.h.value = this.v8.height; renderer.setRenderTarget(this.v64); renderer.render(this.sqS, c); renderer.setRenderTarget(old); renderer.shadowMap.autoUpdate = sh;
    this.mesh.position.set(camera.position.x, 0, camera.position.z);
  }
  resize(s) { this.rt.setSize(s, s); this.v8.setSize(s, s / 8 | 0); this.v64.setSize(s / 2 | 0, s / 64 | 0); this.u.uRH.value = s; }
  // height in metres, period in seconds, `to`: compass direction the waves run towards
  sea(height, period, to, now) { const a = to * Math.PI / 180, T = Math.min(9, Math.max(1.8, period || 2)), k = 4 * Math.PI ** 2 / 9.81 / T ** 2; this.want = { h: Math.min(4, Math.max(0, height)), k, x: Math.sin(a), z: -Math.cos(a) }; if (now || !this.seaSet) { this.seaSet = true; this.u.uSea.value.set(this.want.x, this.want.z, k, this.want.h); } }
  light(env) { if (this.want) { const v = this.u.uSea.value, q = this.want; if (Math.abs(v.z - q.k) > 1e-4 || v.x * q.x + v.y * q.z < .999) { v.w *= .94; if (v.w < .02) v.set(q.x, q.z, q.k, 0); } else v.w += (q.h - v.w) * .02; }   // a new length or direction comes in through calm water, so nothing jumps
    const u = this.u; u.uSunL.value.copy(env.sunLocal); u.uSunC.value.copy(env.sun.color).multiplyScalar(env.sunUp ? env.block : 0); u.uE.value.copy(env.sunE).add(env.skyE); u.uFoamE.value.copy(u.uE.value); { const k = (1 - smooth(4, 14, env.el)) * lerp(1, .42, env.night) / env.exposure; u.uDeep.value.setRGB(.0105 * k, .0225 * k, .036 * k); } /* the blue of the lake itself when the sun is low: seen from above there is little sky in it, and it must not go black */ u.uWind.value = env.wx.wind; u.uMaxR.value = 60 / env.exposure * (1 + 2 * env.night); }
  wakes(list) { for (let i = 0; i < 8; i++) { const s = list[i], a = this.u.uWake.value[i], b = this.u.uWakeD.value[i]; if (!s) { a.w = 0; continue; } a.set(s.x, s.z, s.dir, clamp(s.v, 0, 11)); b.set(s.L, s.B, 0, 0); } }
}
