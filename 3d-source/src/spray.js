// Spray: water thrown up where a crest meets a ship's bow or a tower pier. Heavy drops arc and fall back, fine mist hangs and goes off with the wind
import * as THREE from 'three';
import { U } from './util.js';

export class Spray {
  constructor(N = 1400) {
    this.N = N; this.next = 0; const g = this.g = new THREE.BufferGeometry(), a = (k, n) => { const b = new THREE.BufferAttribute(new Float32Array(N * n), n); b.setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, b); return b; };
    this.p = a('position', 3); this.v = a('vel', 3); this.d = a('dat', 4); for (let i = 0; i < N; i++) this.d.setXYZW(i, -99, 1, 0, 0);   // dat: born, life, size, seed (above 1: mist)
    this.u = { uTime: U.uTime, uW: { value: new THREE.Vector2() }, uC: { value: new THREE.Color() }, uH: { value: 900 } };
    this.o = new THREE.Points(g, new THREE.ShaderMaterial({ uniforms: this.u, transparent: true, depthWrite: false, toneMapped: false,
      vertexShader: `attribute vec3 vel; attribute vec4 dat; uniform float uTime,uH; uniform vec2 uW; varying float vA,vS;
        void main(){ float t = uTime - dat.x, k = dat.w > 1. ? 1.35 : .4, e = 1. - exp(-k * t); vec3 q = position + vel * e / k; q.y += 9.81 / k * (e / k - t); q.xz += uW * (t - e / k); float u = t / dat.y; vS = fract(dat.w);
          vA = t < 0. || u > 1. || q.y < -1.5 ? 0. : smoothstep(0., .07, u) * pow(1. - u, dat.w > 1. ? 1.3 : .6) * (dat.w > 1. ? .42 : .85); vec4 m = viewMatrix * vec4(q, 1.); gl_Position = projectionMatrix * m; float s = dat.z * (dat.w > 1. ? 1. + 2.8 * sqrt(max(u, 0.)) : 1.) * uH / max(-m.z, 1.); vA *= clamp(s / 1.4, .15, 1.); gl_PointSize = vA > 0. ? clamp(s, 1.4, 420.) : 0.; if (vA <= 0.) gl_Position = vec4(2., 2., 2., 1.); }`,
      fragmentShader: `uniform vec3 uC; varying float vA,vS; float h(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); } float n(vec2 p){ vec2 i = floor(p), f = fract(p); f *= f * (3. - 2. * f); return mix(mix(h(i), h(i + vec2(1,0)), f.x), mix(h(i + vec2(0,1)), h(i + vec2(1,1)), f.x), f.y); }
        void main(){ vec2 q = gl_PointCoord * 2. - 1.; float l = length(q), a = smoothstep(1., .15, l + .55 * (n(q * 2.6 + vS * 40.) - .5) + .3 * (n(q * 7. + vS * 90.) - .5)) * vA; if (a < .004) discard; gl_FragColor = vec4(uC, a); }` }));
    this.o.frustumCulled = false; this.o.layers.set(1); this.o.renderOrder = 6; const z = new THREE.Vector2(); this.o.onBeforeRender = (r, s, c) => { const t = r.getRenderTarget(); this.u.uH.value = (t ? t.height : r.getDrawingBufferSize(z).y) * c.projectionMatrix.elements[5] / 2; };
  }
  // n pieces from around (x, y, z): out: [x, z] the way it is flung, wide: metres it starts across, up: m/s
  burst(n, x, y, z, out, wide, up, go = [0, 0]) {
    const first = this.next; for (let i = 0; i < n; i++) { const k = this.next = (this.next + 1) % this.N, mist = Math.random() < .55, a = Math.random(), s = (Math.random() - .5) * wide, f = .35 + .65 * Math.random(), tall = .55 + .45 * Math.sin(s / wide * 9 + this.next * .004) ;
      this.p.setXYZ(k, x - out[1] * s, y - .3, z + out[0] * s); this.v.setXYZ(k, out[0] * up * f * .55 + go[0] + (Math.random() - .5) * up * .3, up * (.25 + .75 * a * tall) * (mist ? 1.3 : 1.05), out[1] * up * f * .55 + go[1] + (Math.random() - .5) * up * .3);
      this.d.setXYZW(k, U.uTime.value + Math.random() * .4 + Math.abs(s / wide) * .25, (mist ? 1.5 : 1.1) + Math.random() * (mist ? 1.7 : .9), (mist ? .35 + .075 * up : .1 + .017 * up) * (.6 + .8 * Math.random()), (mist ? 1 : 0) + Math.random() * .99); }
    for (const b of [this.p, this.v, this.d]) { if (this.next > first) b.addUpdateRange((first + 1) * b.itemSize, n * b.itemSize); else b.clearUpdateRanges(); b.needsUpdate = true; } this.o.onAfterRender = () => { for (const b of [this.p, this.v, this.d]) b.clearUpdateRanges(); };
  }
}
