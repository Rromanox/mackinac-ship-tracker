import * as THREE from 'three';
import { clamp, rng } from './rng.js';
export { clamp, rng };
// World frame, in metres: x = east, y = up from the lake surface, z = south. Origin: middle of the bridge's main span.
export const ORIGIN = { lat: 45.81535, lon: -84.72794 };
export const M_LAT = 111148.96, M_LON = 77742.2;   // replaced by geo/meta.json when it loads
const scale = { lat: M_LAT, lon: M_LON };
export const setScale = m => { scale.lat = m.mLat; scale.lon = m.mLon; };
export const toWorld = (lat, lon) => ({ x: (lon - ORIGIN.lon) * scale.lon, z: -(lat - ORIGIN.lat) * scale.lat });
export const AXIS = 5.98 * Math.PI / 180;   // the bridge runs 5.98° east of true north (from the camera-label calibration)
export const FT = 0.3048, KN = 0.514444, MI = 1609.344;

// Files that the page's head already asked for, before this program had loaded
export const early = (u, o) => { const e = window.__early?.[u]; if (!e) return fetch(u, o); delete window.__early[u]; return e.catch(() => fetch(u, o)); };
// Long jobs are done in bites with a picture drawn in between, so that the view never stands still: long bites behind the loading screen, short ones after
let due = 0, bite = 45;
export const bites = ms => { bite = ms; };
export const late = () => performance.now() > due;
export const rest = async () => { await new Promise(r => { let on = false; const go = () => { if (!on) { on = true; r(); } }; requestAnimationFrame(() => setTimeout(go, 0)); setTimeout(go, 150); }); due = performance.now() + bite; };
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };

// Uniforms every shader patch shares
export const U = { uBounce: { value: new THREE.Color(0, 0, 0) }, uTime: { value: 0 }, uNight: { value: 0 }, uLamp: { value: 0 }, uPix: { value: 0.001 }, uSnow: { value: 0 }, uWet: { value: 0 }, uGreen: { value: 1 }, uFall: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 1, 0) } };

// One draw call for thousands of straight members: each is a unit box stretched between two points
export class Beams {
  constructor() { this.m = []; this.c = []; }
  add(a, b, w, h = w, color) {
    const d = new THREE.Vector3().subVectors(b, a), L = d.length(); if (L < 1e-4) return this;
    d.divideScalar(L);
    const up = Math.abs(d.y) > .999 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    const x = new THREE.Vector3().crossVectors(up, d).normalize(), y = new THREE.Vector3().crossVectors(d, x);
    this.m.push(new THREE.Matrix4().makeBasis(x.multiplyScalar(w), y.multiplyScalar(h), d.multiplyScalar(L)).setPosition((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2));
    this.c.push(color || null); return this;
  }
  build(material, { cast = true, receive = true } = {}) {
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, this.m.length);
    this.m.forEach((m, i) => { mesh.setMatrixAt(i, m); if (this.c[i]) mesh.setColorAt(i, this.c[i]); });
    mesh.castShadow = cast; mesh.receiveShadow = receive; mesh.frustumCulled = false; return mesh;
  }
}

// Lamps: additive points that never shrink below a pixel or so; they dim instead, so far lights stay steady
export function lights(list, { min = 1.6, night = true, out = 0 } = {}) {   // list of { p: Vector3 | [x,y,z], c: Color, r: metres, k: strength, blink }
  const n = list.length, pos = new Float32Array(n * 3), col = new Float32Array(n * 3), dat = new Float32Array(n * 3);
  list.forEach((l, i) => { const p = l.p; pos.set(p.isVector3 ? [p.x, p.y, p.z] : p, i * 3); const c = new THREE.Color(l.c), k = l.k ?? 1; col.set([c.r * k, c.g * k, c.b * k], i * 3); dat.set([l.r ?? .5, l.blink ?? 0, i * .37 % 1], i * 3); });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('dat', new THREE.BufferAttribute(dat, 3));
  const m = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uLamp: night ? U.uLamp : { value: 0 }, uPix: U.uPix, uMin: { value: min }, uPR: LPR, uOut: { value: out } },
    vertexShader: `attribute vec3 color; attribute vec3 dat; uniform float uTime,uLamp,uPix,uMin,uPR,uOut; varying vec3 vC;
      void main(){ vec4 v = modelViewMatrix * vec4(position,1.); float d = -v.z; gl_Position = projectionMatrix * v; if (uOut > 0. && d > uOut * 1.5) { vec4 w = projectionMatrix * vec4(v.xyz * (1. - uOut / d), 1.); gl_Position.z = w.z / w.w * gl_Position.w; }   // a lamp behind glass: out metres nearer, so its own lantern does not hide it

        float px = dat.x * 2. / (uPix * d); float s = max(px, uMin * uPR); gl_PointSize = min(s * 2.2, 90.);
        float k = clamp(pow(px / s, .68), .1, 1.);
        if (dat.y > 0. && dat.y <= 3.9) k *= .15 + .85 * smoothstep(.35,.65,.5 + .5*sin((uTime / dat.y + dat.z) * 6.2832));
        if (dat.y > 3.9) { float a = (uTime / dat.y + dat.z) * 6.2832; k *= .2 + 1.1 * smoothstep(.962, .996, dot(normalize(cameraPosition.xz - (modelMatrix * vec4(position, 1.)).xz), vec2(sin(a), -cos(a)))); }   // a turning light: it flashes as its beam comes by
        /* right up close a lamp is a soft glow, not a white ball */ vC = color * uLamp * k * mix(1., .1, smoothstep(8., 45., px / uPR)); }`,
    fragmentShader: `varying vec3 vC; void main(){ vec2 q = gl_PointCoord * 2. - 1.; float r = dot(q,q); if (r > 1.) discard; float a = exp(-r * 5.) * (1. - r) * (1. - r); gl_FragColor = vec4(vC * a, 1.); }`,
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false });
  const o = new THREE.Points(g, m); o.frustumCulled = false; o.renderOrder = 20; o.onBeforeRender = () => { o.material.uniformsNeedUpdate = true; }; return o;
}
export const LPR = { value: 1 };
export const AIR = [];   // lists of lamps whose light shows in the air (shafts.js takes them from here)

// Thin things (hanger ropes, poles) get at least ~a pixel of width and fade instead of breaking into dots
export function thin(material, width) {
  material.transparent = true; material.depthWrite = false;   // haze is added by depth, so leave the depth of what is behind
  material.onBeforeCompile = sh => {
    sh.uniforms.uPix = U.uPix;
    sh.vertexShader = 'uniform float uPix; varying float vThin;\n' + sh.vertexShader.replace('#include <begin_vertex>', `
      vec4 cW = modelViewMatrix * instanceMatrix * vec4(0.,0.,position.z,1.); float need = uPix * length(cW.xyz) * 1.15; float grow = max(1., need / ${width.toFixed(3)});
      vThin = 1. / grow; vec3 transformed = vec3(position.xy * grow, position.z);`);
    sh.fragmentShader = 'varying float vThin;\n' + sh.fragmentShader.replace('#include <opaque_fragment>', '#include <opaque_fragment>\n gl_FragColor.a *= clamp(vThin * 1.15, .1, 1.);');
  };
  material.customProgramCacheKey = () => 'thin' + width; return material;
}
export function canvasTex(w, h, draw, srgb = true) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; }

// Daylight thrown back up by the water and haze: without it the shaded side of the steel goes black, which no camera on the shore sees
let bounced = 0;
// Snow lying on whatever faces up, and a little blown on to the sides. top and side: how white, 0 to 1
// Light of the street lamps on Central Avenue at a place p with a face N, and of the shop windows on the sidewalk before them
export const TOWNLIGHT = `
float lampRow(vec3 p, vec3 N, float x0, float x1, float z){ float x = clamp(x0 + floor((p.x - x0) / 22. + .5) * 22., x0, x1), e = 0.; float y = mix(5., 2.7, clamp((p.x + 143.) / 330., 0., 1.)) + 3.9; vec3 d = vec3(x, max(y, p.y * .5 + y * .5), z) - p; float r = dot(d, d); e = (dot(N, d) * inversesqrt(r) * .8 + .2) / (3. + r); return max(e, 0.) * (1. - smoothstep(250., 620., r)); }
float townLamp(vec3 p, vec3 N){ if (p.x < -175. || p.x > 215. || p.z < 3715. || p.z > 3805.) return 0.; float s = lampRow(p, N, -138.5, -6.5, 3739.55) + lampRow(p, N, 33.5, 165.5, 3740.1) + lampRow(p, N, -121., -11., 3779.55) + lampRow(p, N, 31.5, 141.5, 3779.85);
  float north = p.x < 10. ? 3736. : 3738.6, a = step(.5, N.y) * step(-142., p.x) * step(p.x, 181.) * (1. - step(8., p.x) * step(p.x, 30.)); return s * 11. + a * .22 * (exp(-max(p.z - north, 0.) * .45) * step(north - .5, p.z) + exp(-max(3783. - p.z, 0.) * .45) * step(p.z, 3783.5) * step(-75., p.x) * step(p.x, 160.)); }
`;
export function snowy(mat, top = .9, side = .12) {
  const was = mat.onBeforeCompile, id = 'snowy' + bounced++, key = mat.customProgramCacheKey; mat.customProgramCacheKey = () => id;
  mat.onBeforeCompile = (sh, r) => { was.call(mat, sh, r); sh.uniforms.uSnow = U.uSnow; if (!/uniform float [\w,]*uSnow/.test(sh.fragmentShader)) sh.fragmentShader = 'uniform float uSnow;\n' + sh.fragmentShader; sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
    { float up = dot(normal, normalize((viewMatrix * vec4(0., 1., 0., 0.)).xyz)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.93,.94,.95), uSnow * max(${side.toFixed(2)}, ${top.toFixed(2)} * smoothstep(.3, .75, up))); }`); };
  return mat;
}
export function bounce(mat) {
  const was = mat.onBeforeCompile, id = 'bounce' + bounced++; mat.customProgramCacheKey = () => id;
  mat.onBeforeCompile = (sh, r) => { was.call(mat, sh, r); sh.uniforms.uBounce = U.uBounce; sh.fragmentShader = 'uniform vec3 uBounce;\n' + sh.fragmentShader.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n reflectedLight.indirectDiffuse += uBounce * diffuseColor.rgb;'); };
  return mat;
}
