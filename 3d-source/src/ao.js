// Contact shadows: where things meet, or lie in a corner, less of the sky's light gets in. Worked out from the depth picture at half size, then smoothed without crossing edges. The fog effect lays it over the scene before the haze.
import * as THREE from 'three';
import { Pass } from 'postprocessing';
const FULL = 'varying vec2 vU; void main(){ vU = uv; gl_Position = vec4(position.xy, 0., 1.); }';
const HEAD = `precision highp float; uniform highp sampler2D tDepth; uniform mat4 uP, uIP; uniform vec2 uPx; varying vec2 vU;
  float zAt(vec2 u){ float z = textureLod(tDepth, u, 0.).r * 2. - 1.; return z >= .99999 ? -1e6 : uP[3][2] / (-z - uP[2][2]); }
  vec3 at(vec2 u){ float z = zAt(u); return vec3((u * 2. - 1.) * vec2(uIP[0][0], uIP[1][1]) * -z, z); }`;
export class Contact extends Pass {
  constructor(camera, fog, small) {
    super('Contact'); this.needsSwap = false; this.needsDepthTexture = true; this.cam = camera; const o = { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }; this.a = new THREE.WebGLRenderTarget(4, 4, o); this.b = new THREE.WebGLRenderTarget(4, 4, o); this.k = small ? 2.5 : 1.6; this.on = true;
    this.u = { tDepth: { value: null }, uP: { value: new THREE.Matrix4() }, uIP: { value: new THREE.Matrix4() }, uPx: { value: new THREE.Vector2() }, tIn: { value: null }, uStep: { value: new THREE.Vector2() }, uK: { value: 1 } }; const m = f => new THREE.ShaderMaterial({ vertexShader: FULL, fragmentShader: HEAD + f, uniforms: this.u, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending });
    // Two sizes at once: a few metres (a wall on the ground, a hatch on a deck) and, near by, a hand's breadth
    this.find = m(`uniform float uK; void main(){ vec3 p = at(vU); if (p.z < -3200.) { gl_FragColor = vec4(1.); return; } vec2 e = uPx; vec3 l = at(vU - vec2(e.x, 0.)), r = at(vU + vec2(e.x, 0.)), d = at(vU - vec2(0., e.y)), u = at(vU + vec2(0., e.y)); vec3 dx = abs(l.z - p.z) < abs(r.z - p.z) ? p - l : r - p, dy = abs(d.z - p.z) < abs(u.z - p.z) ? p - d : u - p; vec3 n = normalize(cross(dx, dy));
      float rad = clamp(-p.z * .03, .7, 9.), sz = rad * uP[1][1] * .5 / -p.z, turn = 6.2832 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))), s = 0.; vec2 asp = vec2(uPx.x / uPx.y, 1.);
      for (int i = 0; i < ${small ? 8 : 14}; i++) { float f = (float(i) + .5) / ${small ? '8.' : '14.'}, a = turn + float(i) * 2.39996; vec2 q = vU + vec2(cos(a), sin(a)) * asp * sz * (f * f * .92 + .04); vec3 v = at(q) - p; float dd = dot(v, v), up = dot(v, n); s += max(up - .012 * rad - -p.z * .0006, 0.) / (sqrt(dd) + .02 * rad) * max(0., 1. - dd / (rad * rad * 1.2)); }
      float o = 1. - clamp(s * uK / ${small ? '8.' : '14.'}, 0., 1.); gl_FragColor = vec4(o * o, 0., 0., 1.); }`);
    this.soft = m('uniform sampler2D tIn; uniform vec2 uStep; void main(){ float z = zAt(vU), s = 0., w = 0.; for (int i = -3; i <= 3; i++) { vec2 q = vU + uStep * float(i); float k = exp(-float(i * i) * .16) * max(0., 1. - abs(zAt(q) - z) / (.02 * -z + .25)) + 1e-4; s += textureLod(tIn, q, 0.).r * k; w += k; } gl_FragColor = vec4(s / w, 0., 0., 1.); }');
    this.sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.find); this.sheet.frustumCulled = false; this.sc = new THREE.Scene(); this.sc.add(this.sheet); this.eye = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); fog.uniforms.get('tAO').value = this.a.texture; this.f = fog;
  }
  get shaders() { return [this.find, this.soft]; }
  setDepthTexture(t) { this.u.tDepth.value = t; }
  setSize(w, h) { const a = Math.ceil(w / this.k), b = Math.ceil(h / this.k); this.a.setSize(a, b); this.b.setSize(a, b); this.u.uPx.value.set(1 / a, 1 / b); }
  go(r, m, to) { this.sheet.material = m; r.setRenderTarget(to); r.render(this.sc, this.eye); }
  render(r) {
    const u = this.u; if (!this.on) { if (!this.clear) { const c = new THREE.Color(), a = r.getClearAlpha(); r.getClearColor(c); r.setClearColor(0xffffff, 1); r.setRenderTarget(this.a); r.clear(); r.setClearColor(c, a); this.clear = true; } return; } this.clear = false;
    u.uP.value.copy(this.cam.projectionMatrix); u.uIP.value.copy(this.cam.projectionMatrixInverse); u.uK.value = 2.1; this.go(r, this.find, this.a); u.tIn.value = this.a.texture; u.uStep.value.set(u.uPx.value.x, 0); this.go(r, this.soft, this.b); u.tIn.value = this.b.texture; u.uStep.value.set(0, u.uPx.value.y); this.go(r, this.soft, this.a);
  }
}
