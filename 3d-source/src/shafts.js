// Light you can see in the air: glows and cones under the bridge lamps, the turning beams of the lighthouses, and the sun's rays past towers, ships and clouds when it is low.
// Drawn small and soft in a picture of its own, which the fog effect adds after the fog, so that the light lies in the haze and not behind it.
import * as THREE from 'three';
import { Pass } from 'postprocessing';
import { AIR, U, clamp, lerp, smooth } from './util.js';

const RAY = `uniform sampler2D tDepth; uniform mat4 uInvP; uniform float uK, uTime; uniform vec2 uRes; varying vec3 vW;
  float seen(vec3 rd){ float z = texture2D(tDepth, gl_FragCoord.xy / uRes).r; if (z >= .9999999) return 1e6; vec2 q = gl_FragCoord.xy / uRes * 2. - 1.; vec4 v = uInvP * vec4(q, z * 2. - 1., 1.); return length(v.xyz / v.w); }`;
const quad = new THREE.PlaneGeometry(2, 2), FULL = 'varying vec2 vU; void main(){ vU = uv; gl_Position = vec4(position.xy, 0., 1.); }';

export class Shafts extends Pass {
  constructor(camera, env, fog, small) {
    super('Shafts'); this.needsSwap = false; this.needsDepthTexture = true; this.cam = camera; this.env = env; this.fog = fog; this.small = small; this.air = new THREE.Scene();
    const o = { type: THREE.HalfFloatType, depthBuffer: false }; this.rt = new THREE.WebGLRenderTarget(4, 4, o); this.a = new THREE.WebGLRenderTarget(4, 4, o); this.b = new THREE.WebGLRenderTarget(4, 4, o);
    this.u = { tDepth: { value: null }, uInvP: { value: new THREE.Matrix4() }, uK: { value: 0 }, uHz: { value: 0 }, uTime: U.uTime, uLamp: U.uLamp, uRes: { value: new THREE.Vector2() }, uFar: { value: small ? 1100 : 2600 } };
    const taps = small ? 7 : 10, full = (frag, uniforms, more = {}) => new THREE.ShaderMaterial({ vertexShader: FULL, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false, toneMapped: false, ...more });
    // what of the bright sky round the sun is not covered
    this.su = { tIn: { value: null }, tDepth: this.u.tDepth, uSun: { value: new THREE.Vector2() }, uAsp: { value: 1 }, uTop: { value: 1 }, uWide: { value: 11 } };
    this.pick = full(`uniform sampler2D tIn, tDepth; uniform vec2 uSun; uniform float uAsp, uTop, uWide; varying vec2 vU; void main(){ vec2 d = (vU - uSun) * vec2(uAsp, 1.); float sky = step(.9999999, texture2D(tDepth, vU).r), f = exp(-dot(d, d) * uWide); vec3 c = texture2D(tIn, vU).rgb; if (!(c.r + c.g + c.b < 1e6)) c = vec3(uTop); float l = max(c.r, max(c.g, c.b)); c *= min(1., uTop / max(l, 1e-6)) * smoothstep(.12, .7, l / uTop); gl_FragColor = vec4(c * sky * f, 1.); }`, this.su);
    this.bu = { tIn: { value: null }, uSun: this.su.uSun, uLen: { value: 1 } };
    this.drag = full(`uniform sampler2D tIn; uniform vec2 uSun; uniform float uLen; varying vec2 vU; void main(){ vec2 st = (uSun - vU) * uLen / ${taps}.; vec3 s = vec3(0.); float w = 1., n = 0.; vec2 p = vU; for (int i = 0; i < ${taps}; i++) { s += texture2D(tIn, clamp(p, 0., 1.)).rgb * w * step(abs(p.x - .5), .5) * step(abs(p.y - .5), .5); n += w; w *= .93; p += st; } gl_FragColor = vec4(s / n, 1.); }`, this.bu);
    this.pu = { tIn: { value: null }, tDepth: this.u.tDepth, uG: { value: 0 } }; this.put = full('uniform sampler2D tIn, tDepth; uniform float uG; varying vec2 vU; void main(){ gl_FragColor = vec4(texture2D(tIn, vU).rgb * uG * mix(.4, 1., step(.9999999, texture2D(tDepth, vU).r)), 1.); }', this.pu);   // less over solid things, which keep their own colour
    this.one = new THREE.Scene(); this.sheet = new THREE.Mesh(quad, this.put); this.sheet.frustumCulled = false; this.one.add(this.sheet); this.kit = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); this.ray = 0; this.on = true;
    fog.uniforms.get('tAir').value = this.rt.texture;
  }
  setDepthTexture(t) { this.u.tDepth.value = t; }
  setSize(w, h) { const k = this.small ? 3 : 2, q = this.small ? 6 : 4; this.rt.setSize(Math.ceil(w / k), Math.ceil(h / k)); this.a.setSize(Math.ceil(w / q), Math.ceil(h / q)); this.b.setSize(Math.ceil(w / q), Math.ceil(h / q)); this.u.uRes.value.set(this.rt.width, this.rt.height); this.su.uAsp.value = w / h; }
  // lamps: { p: [x, y, z], c, k, blink, cone: metres the cone of light reaches down, beam: metres a turning beam reaches, turn: where it is in its turn }
  add(lamps) {
    const G = new THREE.InstancedBufferGeometry(); G.index = quad.index; G.attributes.position = quad.attributes.position; const n = lamps.length, P = new Float32Array(n * 3), C = new Float32Array(n * 3), D = new Float32Array(n * 3), c = new THREE.Color();
    lamps.forEach((l, i) => { P.set(l.p, i * 3); c.set(l.c); C.set([c.r * (l.k ?? 1), c.g * (l.k ?? 1), c.b * (l.k ?? 1)], i * 3); D.set([l.beam ? 75 : l.cone ? 24 : 15, l.blink ?? 0, l.turn ?? i * .37 % 1], i * 3); });
    G.setAttribute('at', new THREE.InstancedBufferAttribute(P, 3)); G.setAttribute('col', new THREE.InstancedBufferAttribute(C, 3)); G.setAttribute('dat', new THREE.InstancedBufferAttribute(D, 3));
    const more = { uniforms: this.u, blending: THREE.AdditiveBlending, transparent: true, depthTest: false, depthWrite: false, toneMapped: false };
    // The glow round a lamp: all the light the air sends this way along the line of sight, up to whatever stands behind
    const glow = new THREE.Mesh(G, this.glowM ||= new THREE.ShaderMaterial({ ...more, vertexShader: `attribute vec3 at, col, dat; uniform float uTime, uFar, uHz, uLamp; varying vec3 vW, vC; flat varying vec3 vP; flat varying float vR;
        void main(){ vP = at; vR = dat.x; float d = distance(at, cameraPosition), k = 1. - smoothstep(uFar * .6, uFar, d); if (dat.y > 3.9) k *= .35; else if (dat.y > 0.) k *= .15 + .85 * smoothstep(.35, .65, .5 + .5 * sin((uTime / dat.y + dat.z) * 6.2832)); vC = col * k * uHz * uLamp; if (k * uHz * uLamp <= 0.) { gl_Position = vec4(2., 2., 2., 1.); return; }
          vec3 X = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), Y = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]); vW = at + (X * position.x + Y * position.y) * vR * 1.05; gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.); }`,
      fragmentShader: RAY + `varying vec3 vC; flat varying vec3 vP; flat varying float vR; void main(){ vec3 rd = normalize(vW - cameraPosition); float D = seen(rd), b = dot(vP - cameraPosition, rd), h = sqrt(.5 + dot(cameraPosition + rd * b - vP, cameraPosition + rd * b - vP)), f = 1. - h / vR; if (f <= 0.) discard; float g = (atan((D - b) / h) + atan(b / h)) / h; gl_FragColor = vec4(vC * max(g, 0.) * f * f * exp(-uK * max(b, 0.)), 1.); }` }));
    glow.frustumCulled = false; this.air.add(glow);
    const far = lamps.filter(l => l.cone || l.beam); if (!far.length) return; const B = new THREE.InstancedBufferGeometry(), bx = new THREE.BoxGeometry(2, 2, 1); bx.translate(0, 0, .5); B.index = bx.index; B.attributes.position = bx.attributes.position; const m = far.length, P2 = new Float32Array(m * 3), C2 = new Float32Array(m * 3), D2 = new Float32Array(m * 4);
    far.forEach((l, i) => { P2.set(l.p, i * 3); c.set(l.c); C2.set([c.r * (l.k ?? 1), c.g * (l.k ?? 1), c.b * (l.k ?? 1)], i * 3); D2.set([l.beam || l.cone, l.beam ? .03 : .85, l.beam ? l.blink : 0, l.turn ?? 0], i * 4); });
    B.setAttribute('at', new THREE.InstancedBufferAttribute(P2, 3)); B.setAttribute('col', new THREE.InstancedBufferAttribute(C2, 3)); B.setAttribute('dat', new THREE.InstancedBufferAttribute(D2, 4));
    // A cone or a beam: how close the line of sight comes to its axis, and how wide it is there
    const beam = new THREE.Mesh(B, this.beamM ||= new THREE.ShaderMaterial({ ...more, side: THREE.BackSide, vertexShader: `attribute vec3 at, col; attribute vec4 dat; uniform float uTime, uFar, uHz, uLamp; varying vec3 vW; flat varying vec3 vC, vP, vA; flat varying vec3 vL;
        void main(){ vP = at; vL = vec3(dat.x, dat.y, dat.z > 0. ? .45 : .35); bool turns = dat.z > 0.; float a = (uTime / max(dat.z, .1) + dat.w) * 6.2832; vA = turns ? normalize(vec3(sin(a), -.006, -cos(a))) : vec3(0., -1., 0.); float d = distance(at, cameraPosition), far = turns ? 16000. : uFar, k = 1. - smoothstep(far * .5, far, d); vC = col * k * uHz * uLamp * (turns ? 6. : 2.2); if (k * uHz * uLamp <= 0.) { gl_Position = vec4(2., 2., 2., 1.); return; }
          vec3 X = normalize(cross(abs(vA.y) > .9 ? vec3(1., 0., 0.) : vec3(0., 1., 0.), vA)), Y = cross(vA, X); float w = (vL.z + vL.x * vL.y) * 1.9; vW = at + X * position.x * w + Y * position.y * w + vA * position.z * vL.x; gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.); }`,
      fragmentShader: RAY + `flat varying vec3 vC, vP, vA, vL; void main(){ vec3 rd = normalize(vW - cameraPosition), w = cameraPosition - vP; float D = seen(rd), b = dot(rd, vA), d = dot(rd, w), e = dot(vA, w), n = max(1. - b * b, 4e-3), s = clamp((e - b * d) / n, 0., vL.x), t = max(dot(vP + vA * s - cameraPosition, rd), 0.); s = clamp(dot(cameraPosition + rd * t - vP, vA), 0., vL.x);
          float r = vL.z + s * vL.y, q = length(cameraPosition + rd * t - vP - vA * s) / r, lit = exp(-q * q * 2.2) / (r * sqrt(max(n, .15))) * mix(.25, 1., smoothstep(.02, .3, n)) * smoothstep(vL.x, vL.x * .35, s) * smoothstep(-r, r, D - t); gl_FragColor = vec4(vC * min(lit, 4.) * exp(-uK * (t + s * .5)), 1.); }` }));
    beam.frustumCulled = false; this.air.add(beam);
  }
  get shaders() { return [this.pick, this.drag, this.put]; }
  full(r, m, to) { this.sheet.material = m; r.setRenderTarget(to); r.render(this.one, this.kit); }
  render(r, input) {
    while (AIR.length) this.add(AIR.shift());
    const e = this.env, f = this.fog.uniforms, w = e.wx, c = this.cam; this.u.uInvP.value.copy(c.projectionMatrixInverse); this.u.uK.value = (f.get('uDens').value + f.get('uBank').value * .75) * .55;
    this.u.uHz.value = .0011 + .007 * smooth(0, .3, w.fog) + .024 * clamp(w.bank * 140) + .0016 * w.rain + .008 * w.snow; this.u.uHz.value *= lerp(.14, 1, e.night);
    // the sun: where it stands in the picture, and how much its rays show
    const s = this.sun ||= new THREE.Vector3(); s.copy(e.sunLocal).multiplyScalar(5e4).add(c.position).project(c); const fwd = (this.fw ||= new THREE.Vector3()).set(0, 0, -1).applyQuaternion(c.quaternion).dot(e.sunLocal) > .1, off = Math.max(Math.abs(s.x), Math.abs(s.y));
    const ray = fwd ? smooth(1.9, 1.05, off) * smooth(-1.6, .2, e.el) * lerp(.35, 1, smooth(24, 7, e.el)) * smooth(40, 24, e.el) * (1 - smooth(.72, .95, w.cloud)) * (1 - clamp(w.bank * 200)) : 0, lamp = U.uLamp.value > 0 || !this.drawn; this.ray = ray;
    f.get('uAir').value = this.on && (ray > .004 || lamp) ? e.exposure : 0; if (!f.get('uAir').value) return; const auto = r.autoClear, col = (this.cc ||= new THREE.Color()); r.getClearColor(col); const al = r.getClearAlpha(); r.autoClear = false; r.setClearColor(0, 0);
    if (ray > .004 || !this.drawn) { this.su.tIn.value = input.texture; this.su.uSun.value.set(s.x * .5 + .5, s.y * .5 + .5); this.su.uTop.value = 14 / e.exposure; this.su.uWide.value = 62 * Math.tan(c.fov * Math.PI / 360) ** 2; this.full(r, this.pick, this.a); this.bu.tIn.value = this.a.texture; this.bu.uLen.value = .85; this.full(r, this.drag, this.b); this.bu.tIn.value = this.b.texture; this.bu.uLen.value = .85 / (this.small ? 7 : 10); this.full(r, this.drag, this.a); this.pu.tIn.value = this.a.texture; this.pu.uG.value = ray * .32; this.full(r, this.put, this.rt); } else { r.setRenderTarget(this.rt); r.clear(); }
    if (lamp) r.render(this.air, c); r.autoClear = auto; r.setClearColor(col, al); this.drawn = true;
  }
}
