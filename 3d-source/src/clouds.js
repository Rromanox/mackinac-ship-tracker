// Clouds with real bulk. A layer of them, lit by the sun from the right side, is walked through a few steps at a time and painted into a wide picture of the whole sky, a strip each frame.
// The dome shows that picture, easing from the last one to the next, so the clouds drift and change at hardly any cost: phones too. A second small picture, seen from above, throws their shadows on the lake and the land.
import * as THREE from 'three';
import { U, clamp, smooth } from './util.js';

const FULL = 'varying vec2 vU; void main(){ vU = uv; gl_Position = vec4(position.xy, 0., 1.); }';
// One block of noise that repeats in every direction. r: billows, g: coarse lumps, b: fine lumps, a: broad patches
const NOISE = `precision highp float; uniform float uZ; varying vec2 vU;
  vec3 h3(vec3 p, float f){ p = mod(p, f); p = fract(p * vec3(.1031, .1030, .0973) + .137); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
  float wor(vec3 p, float f){ p *= f; vec3 i = floor(p), u = fract(p); float d = 1.; for (int x = -1; x < 2; x++) for (int y = -1; y < 2; y++) for (int z = -1; z < 2; z++) { vec3 o = vec3(x, y, z), r = o + h3(i + o, f) - u; d = min(d, dot(r, r)); } return 1. - sqrt(d); }
  float per(vec3 p, float f){ p *= f; vec3 i = floor(p), u = fract(p), w = u*u*u*(u*(u*6.-15.)+10.); float r = 0.; for (int k = 0; k < 8; k++) { vec3 o = vec3(k & 1, (k >> 1) & 1, k >> 2), g = h3(i + o, f) * 2. - 1.; vec3 a = mix(1. - w, w, o); r += a.x * a.y * a.z * dot(g, u - o); } return r; }
  void main(){ vec3 p = vec3(vU, uZ); float w4 = wor(p, 4.), w8 = wor(p, 8.), w16 = wor(p, 16.), w32 = wor(p, 28.); float q = .5 + .9 * (per(p, 4.) + .5 * per(p, 8.) + .25 * per(p, 16.)), lump = w4 * .625 + w8 * .25 + w16 * .125;
    float br = .5 + 1.1 * (per(p + .31, 2.) + .5 * per(p + .7, 5.) + .22 * per(p + .11, 11.)); gl_FragColor = vec4(clamp((q - (1. - lump)) / max(lump, .05) * .55 + lump * .45, 0., 1.), lump, w8 * .5 + w16 * .32 + w32 * .18, clamp(br, 0., 1.)); }`;
const SHAPE = `precision highp float; precision highp sampler3D; uniform sampler3D tN; uniform vec2 uOff; uniform float uCover; uniform vec3 uSun; varying vec2 vU;
  const float RE = 6371000.; float base(){ return mix(1150., 820., smoothstep(.6, 1., uCover)); } float thick(){ return mix(1750., 1250., smoothstep(.6, 1., uCover)); }
  // how much cloud there is at a place, 0 to 1. fine: with the small curls too
  float cloud(vec2 p, float alt, bool fine){ float h = (alt - base()) / thick(); if (h < 0. || h > 1.) return 0.; p = mat2(.843, .538, -.538, .843) * (p + uOff); vec3 w = vec3(p.x, p.y, alt * .97 + p.x * .24);
    float c = textureLod(tN, vec3(p / 31000., .21), 0.).a * .74 + textureLod(tN, vec3(p.yx / 11500., .67), 0.).a * .26, full = smoothstep(.72, .98, uCover), here = clamp((c - mix(.66, .30, uCover)) * 5.5, 0., 1.); here = mix(here, .72 + .5 * (c - .5), full); if (here <= .0) return 0.;
    float top = mix(.22 + .78 * here * here, .8, full), g = smoothstep(0., mix(.07, .2, full), h) * (1. - smoothstep(top * .45, top, h));
    float b = textureLod(tN, w / vec3(5200., 5200., 4300.), 0.).r, d = b * g - (1. - here) * .62 - mix(.24, .1, full); if (d <= 0.) return 0.;
    if (fine) { float e = textureLod(tN, w / 1730. + .3, 0.).g * .55 + textureLod(tN, w / 770., 0.).b * .45; d += .045; d -= (1. - e) * mix(.78, .42, clamp(d * 2., 0., 1.)) * mix(.5, 1.15, smoothstep(0., .3, h)); } return clamp(d * 3.8, 0., 1.); }`;
const SKY = SHAPE + `
  #define LT 4
  uniform float uSteps;
  float hg(float m, float g){ float g2 = g * g; return .25 * (1. - g2) / pow(1. + g2 - 2. * g * m, 1.5); }
  float into(float s, float y){ return (sqrt(s * s + 2. * max(y, 0.) / RE) - s) * RE; }   /* how far along the line of sight a height is reached, over a round Earth */
  void main(){ float a = (vU.x - .5) * 6.2831853, el = pow(vU.y, 1.8) * 1.5707963; vec3 d = vec3(cos(el) * sin(a), sin(el), -cos(el) * cos(a)); float B = base(), t0 = into(d.y, B), t1 = into(d.y, B + thick()); if (t0 > 95000.) { gl_FragColor = vec4(0., 0., 1., 0.); return; }
    t1 = min(t1, t0 + 26000.); float n = uSteps * mix(1., .6, smoothstep(.2, 1., d.y)), dt = (t1 - t0) / n, t = t0 + dt * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))), T = 1., R = 0., A = 0., far = 0., sum = 0.; float mu = dot(d, uSun);
    float p0 = mix(hg(mu, .72), hg(mu, -.22), .42), p1 = mix(hg(mu, .36), hg(mu, -.1), .42), p2 = .25;
    float j0 = t - t0, fine = dt * .36; bool in_ = false; int miss = 0;
    for (int i = 0; i < 190; i++) { if (t > t1 || T < .015) break; vec2 p = d.xz * t; float alt = t * d.y + t * t / (2. * RE), k = cloud(p, alt, in_ && t < 45000.);
      if (!in_) { if (k > .001) { in_ = true; miss = 0; t -= dt * .999; t += fine * j0 / dt; } else t += dt; continue; }
      if (k > .001) { miss = 0; float tau = 0., s = 60., at = 0.; vec3 q = vec3(p.x, alt, p.y); for (int j = 0; j < LT; j++) { at += s; vec3 r = q + uSun * (at - s * .5); tau += cloud(r.xz, r.y, j < 1) * s; s *= 2.1; } tau *= .034;
        float L = p0 * exp(-tau) + .62 * p1 * exp(-tau * .36) + .55 * p2 * exp(-tau * .07); L *= 1. - .5 * exp(-k * 6.) * smoothstep(.7, -.3, mu);   /* thin edges are darker from behind */
        float ext = k * .045, tr = exp(-ext * fine), use = T * (1. - tr), h = clamp((alt - B) / thick(), 0., 1.); R += use * L * 1.75; A += use * (.68 + .42 * smoothstep(0., .7, h)) * (1. - .2 * k); far += use * t; sum += use; T *= tr; } else if (++miss > 5) in_ = false;
      t += fine; }
    gl_FragColor = vec4(sqrt(clamp(R / 4., 0., 1.)), A, T, sum > 0. ? clamp(far / sum / 1e5, 0., 1.) : 0.); gl_FragColor.rgb += (fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(.0671, .00583)))) - .5) / 255.; }`;
const DOWN = SHAPE + `void main(){ vec2 p = (vU - .5) * 30000.; float s = 0.; for (int i = 0; i < 12; i++) { float alt = base() + thick() * (float(i) + .5) / 12.; s += cloud(p, alt, false) * thick() / 12.; } gl_FragColor = vec4(vec3(1. - exp(-s * .011)), 1.); }`;

export class Clouds {
  constructor(renderer, small) {
    this.r = renderer; this.w = small ? 1792 : 3840; this.h = small ? 352 : 720; this.strips = small ? 88 : 144; this.small = small;
    const o = { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping }, rt = (w, h) => new THREE.WebGLRenderTarget(w, h, o);
    this.sky = [0, 1, 2].map(() => rt(this.w, this.h)); this.shade = [0, 1, 2].map(() => rt(256, 256)); this.n = 0; this.at = 0; this.mix = 1; this.hold = 0;
    this.noise = new THREE.WebGL3DRenderTarget(64, 64, 64, { depthBuffer: false }); const t = this.noise.texture; t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter;
    this.u = { tN: { value: t }, uOff: { value: new THREE.Vector2() }, uCover: { value: .3 }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uSteps: { value: small ? 34 : 52 } }; const m = (f, uniforms) => new THREE.ShaderMaterial({ vertexShader: FULL, fragmentShader: f, uniforms, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending });
    this.mNoise = m(NOISE, { uZ: { value: 0 } }); this.mSky = m(SKY, this.u); this.mDown = m(DOWN, this.u); this.sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mSky); this.sheet.frustumCulled = false; this.scene = new THREE.Scene(); this.scene.add(this.sheet); this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.out = { tA: { value: this.sky[0].texture }, tB: { value: this.sky[1].texture }, sA: { value: this.shade[0].texture }, sB: { value: this.shade[1].texture }, uMix: { value: 1 } };
  }
  get shaders() { return [this.mNoise, this.mSky, this.mDown]; }
  draw(m, to, z) { this.sheet.material = m; this.r.setRenderTarget(to, z ?? 0); this.r.render(this.scene, this.cam); }
  start(cover, sun) { this.u.uCover.value = cover; this.u.uSun.value.copy(sun); if (sun.y < .02) { const k = Math.hypot(sun.x, sun.z) || 1; this.u.uSun.value.set(sun.x / k, .02, sun.z / k).normalize(); } this.u.uOff.value.set(-(U.uTime.value * 7) % 31e6, -(U.uTime.value * 3) % 31e6); this.at = 0; }
  strip(k, n) { const to = this.sky[2], y = Math.floor(k * this.h / n), e = Math.floor((k + 1) * this.h / n); to.scissorTest = true; to.scissor.set(0, y, this.w, e - y); this.draw(this.mSky, to); to.scissorTest = false; }
  swap() { const [a, b, c] = this.sky, [d, e, f] = this.shade; this.sky = [b, c, a]; this.shade = [e, f, d]; const o = this.out; o.tA.value = b.texture; o.tB.value = c.texture; o.sA.value = e.texture; o.sB.value = f.texture; this.mix = 0; }
  // one strip a frame; then the next sky eases in over about two seconds. now: the whole of it at once, behind the loading cover
  update(dt, cover, sun, now) {
    const r = this.r, old = r.getRenderTarget(), auto = r.autoClear, sh = r.shadowMap.needsUpdate; r.autoClear = false; r.shadowMap.needsUpdate = false;
    if (!this.made) { for (let z = 0; z < 64; z++) { this.mNoise.uniforms.uZ.value = (z + .5) / 64; this.draw(this.mNoise, this.noise, z); } this.made = true; now = true; }
    if (now) { this.start(cover, sun); this.strip(0, 1); this.draw(this.mDown, this.shade[2]); this.swap(); this.mix = 1; this.was = cover; }
    else { const jump = Math.abs(cover - this.u.uCover.value) > .04 || this.u.uSun.value.dot(sun) < .995; this.mix = Math.min(1, this.mix + dt / (jump ? .7 : 2));
      if (this.at < 0) { if (this.mix >= 1) this.start(cover, sun); } else if (this.at < this.strips) { for (let i = jump ? 3 : 1; i && this.at < this.strips; i--) this.strip(this.at++, this.strips); } else if (this.mix >= 1) { this.draw(this.mDown, this.shade[2]); this.swap(); this.at = -1; } }
    this.out.uMix.value = this.mix * this.mix * (3 - 2 * this.mix); r.autoClear = auto; r.shadowMap.needsUpdate = sh; r.setRenderTarget(old);
  }
}
