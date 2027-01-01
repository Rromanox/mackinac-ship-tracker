// Close-up detail for things people made: grain, rivets, plate edges, rust and stains, and what a glossy surface mirrors.
// Everything comes from one small drawing worked out here (nothing to download) and one small picture of the sky, kept up to date a side at a time.
import * as THREE from 'three';
import { U, rng } from './util.js';

// One tile, four drawings: r fine grain, g broad patches, b streaks that run down, a pits
function detailTile(N) {
  const R = rng(91), out = new Uint8Array(N * N * 4), sum = [0, 1, 2, 3].map(() => new Float32Array(N * N));
  const add = (o, px, py, amp) => { const g = new Float32Array(px * py); for (let i = 0; i < g.length; i++) g[i] = R(); const ix = [], fx = []; for (let x = 0; x < N; x++) { const u = x * px / N, i = Math.floor(u), f = u - i; ix[x] = i; fx[x] = f * f * (3 - 2 * f); }
    for (let y = 0; y < N; y++) { const v = y * py / N, j = Math.floor(v), f = v - j, k = f * f * (3 - 2 * f), a = j * px, b = (j + 1) % py * px; for (let x = 0; x < N; x++) { const i = ix[x], q = (i + 1) % px, t = fx[x], p0 = g[a + i] + (g[a + q] - g[a + i]) * t, p1 = g[b + i] + (g[b + q] - g[b + i]) * t; o[y * N + x] += (p0 + (p1 - p0) * k) * amp; } } };
  const H = N / 2; add(sum[0], H / 4, H / 4, .3); add(sum[0], H / 2, H / 2, .35); add(sum[0], H, H, .35);
  add(sum[1], 4, 4, .4); add(sum[1], 9, 9, .28); add(sum[1], 21, 21, .18); add(sum[1], 47, 47, .14);
  add(sum[2], 24, 2, .35); add(sum[2], 61, 3, .4); add(sum[2], 120, 7, .25);
  add(sum[3], 17, 17, .45); add(sum[3], 41, 41, .35); add(sum[3], 90, 90, .2);
  sum.forEach((o, c) => { let lo = 1e9, hi = -1e9; for (const v of o) { if (v < lo) lo = v; if (v > hi) hi = v; } for (let i = 0; i < o.length; i++) out[i * 4 + c] = (o[i] - lo) / (hi - lo) * 255; });
  const t = new THREE.DataTexture(out, N, N); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = window.__small ? 2 : 4; t.needsUpdate = true; return t;
}
const S = { uDet: { value: null }, uSkyC: { value: null }, uLakeC: { value: new THREE.Color() } };
const det = () => S.uDet.value ||= detailTile(window.__small ? 128 : 256);

// The sky in a glossy surface: six small pictures of it, one redrawn every few frames
export class SkyMirror {
  constructor(env) {
    this.env = env; this.n = 0; const size = window.__small ? 32 : 64; this.rt = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, depthBuffer: false });
    this.cube = new THREE.CubeCamera(1, 9e4, this.rt); this.scene = new THREE.Scene(); this.of = new Map(); S.uSkyC.value = this.rt.texture;
  }
  // the sky, stars, clouds and northern lights themselves, in a scene of their own
  sync() { const e = this.env; for (const o of [e.skyMesh, e.stars, e.dome, e.lightsDome]) { if (!o) continue; let c = this.of.get(o); if (!c) { c = new o.constructor(o.geometry, o.material); c.frustumCulled = false; c.renderOrder = o.renderOrder; this.of.set(o, c); this.scene.add(c); } c.visible = o.visible; c.quaternion.copy(o.quaternion); } }
  render(renderer, all) {
    if (!all && this.n++ % (window.__small ? 8 : 4)) return; this.sync(); const e = this.env, c = this.cube, r = e.skyMat.uniforms.cosSunAngularRadius, was = r?.value, old = renderer.getRenderTarget(), auto = renderer.shadowMap.needsUpdate;
    if (c.coordinateSystem !== renderer.coordinateSystem) { c.coordinateSystem = renderer.coordinateSystem; c.updateCoordinateSystem(); } c.position.set(e.camera.position.x, 20, e.camera.position.z); c.updateMatrixWorld(); renderer.shadowMap.needsUpdate = false; if (r) r.value = 2;   // without the sun's disc: the lamps of the scene already put its glint there
    for (let k = 0; k < (all ? 6 : 1); k++) { this.face = ((this.face ?? -1) + 1) % 6; this.rt.texture.generateMipmaps = all ? k === 5 : this.face === 5; renderer.setRenderTarget(this.rt, this.face); renderer.clear(); renderer.render(this.scene, c.children[this.face]); }
    this.rt.texture.generateMipmaps = true; if (r) r.value = was; renderer.setRenderTarget(old); renderer.shadowMap.needsUpdate = auto; S.uLakeC.value.copy(e.skyE).multiplyScalar(.05);
  }
}

const HEAD = `#ifndef SURF
#define SURF
uniform sampler2D uDet; uniform samplerCube uSkyC; uniform vec3 uLakeC;
vec3 skyIn(vec3 n, vec3 v, float rough){ vec3 r = inverseTransformDirection(reflect(-v, n), viewMatrix); vec3 s = textureLod(uSkyC, vec3(r.x, max(r.y, .02), r.z), rough * 5.).rgb; return mix(uLakeC, s, smoothstep(-.12 - rough * .4, .1 + rough * .3, r.y)); }
vec3 bumpIt(vec3 n, float h){ vec3 a = dFdx(-vViewPosition), b = dFdy(-vViewPosition), p = cross(b, n), q = cross(n, a); float d = dot(a, p) * (gl_FrontFacing ? 1. : -1.); return abs(d) < 1e-12 ? n : normalize(abs(d) * n - sign(d) * (dFdx(h) * p + dFdy(h) * q)); }
#endif
`;
export const skyUniforms = sh => { det(); sh.uniforms.uDet = S.uDet; sh.uniforms.uSkyC = S.uSkyC; sh.uniforms.uLakeC = S.uLakeC; sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + HEAD); };

// kind: what it is made of ('beam' rolled steel in instances, 'plate' ship's plating, 'tower' riveted cells, 'paint' plain painted things, 'stone' concrete, 'none' mirror only)
// coat: how much of the sky its paint or glass mirrors, as GLSL; rough: how blurred; key: one program for all materials that share it
let made = 0;
const MADE = {
  beam: `vec2 q = vec2(vDp.z, abs(vDn.x) > .5 ? vDp.y : vDp.x); float hw = .5 * (abs(vDn.x) > .5 ? vDs.y : vDs.x), e = hw - abs(q.y); px = max(fwidth(q.x), fwidth(q.y));
    vec4 t = texture2D(uDet, q / 2.3 + vDs.z * .37), b = texture2D(uDet, q / 19. + vDs.z * .11); float fine = 1. - smoothstep(.01, .08, px), mid = 1. - smoothstep(.05, .5, px);
    diffuseColor.rgb *= 1. + .5 * (b.g - .5) * mid + .28 * (t.r - .5) * fine;
    if (hw > .28 && abs(vDn.z) < .5) { vec2 rv = vec2(fract(q.x / .36) * .36 - .18, e - .13); float d = length(rv), r = 1. - smoothstep(.035, .035 + max(px, .012), d), on = 1. - smoothstep(.02, .07, px); h += .02 * sqrt(max(0., 1. - d * d / .0018)) * on; diffuseColor.rgb *= 1. + .22 * r * on - .3 * on * (1. - smoothstep(.04, .075, d)) * (1. - r); }
    float ru = smoothstep(.66, .86, b.g * .55 + t.a * .3 + .25 * (1. - smoothstep(.0, .16, e))) * mid; diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.14, .052, .02) * (.7 + .6 * t.r), ru * .55); roughnessFactor = mix(roughnessFactor, .95, ru); coat *= 1. - ru; roughnessFactor += .16 * (t.g - .5) * fine;`,
  tower: `vec2 q = abs(vDn.y) > .7 ? vDp.xz : vec2(abs(vDn.x) > abs(vDn.z) ? vDp.z : vDp.x, vDp.y); px = max(length(dFdx(q)), length(dFdy(q))); float fine = 1. - smoothstep(.012, .09, px), mid = 1. - smoothstep(.06, .7, px);
    vec4 t = texture2D(uDet, q / 2.7), b = texture2D(uDet, q / 27.); float st = texture2D(uDet, vec2(q.x / 9., q.y / 60.)).b;
    diffuseColor.rgb *= 1. + .2 * (b.g - .5) * mid + .16 * (t.r - .5) * fine; diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(.66, .6, .5), smoothstep(.58, .85, st) * .42 * mid);
    float sy = abs(fract(q.y / 6.1) - .5) * 6.1, on = 1. - smoothstep(.02, .08, px); vec2 rv = vec2(fract(q.x / .34) * .34 - .17, sy - .24); float d = length(rv); h += on * (.02 * sqrt(max(0., 1. - d * d / .0018)) + .012 * smoothstep(.34, .36, sy)); diffuseColor.rgb *= 1. - .3 * on * smoothstep(.03, .05, d) * (1. - smoothstep(.05, .08, d));
    float ru = smoothstep(.72, .9, b.a * .5 + st * .35 + .25 * (1. - smoothstep(.0, .5, sy))) * mid; diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.26, .11, .035), ru * .4); coat *= 1. - ru;`,
  stone: `vec2 q = abs(vDn.y) > .7 ? vDp.xz : vec2(abs(vDn.x) > abs(vDn.z) ? vDp.z : vDp.x, vDp.y); px = max(length(dFdx(q)), length(dFdy(q))); float fine = 1. - smoothstep(.012, .1, px), mid = 1. - smoothstep(.06, .8, px), up = step(.7, abs(vDn.y));
    vec4 t = texture2D(uDet, q / 2.1); float st = texture2D(uDet, vec2(q.x / 11., q.y / 70.)).b, pit = smoothstep(.68, .8, t.a); diffuseColor.rgb *= 1. + .3 * (t.r - .5) * fine - .25 * pit * fine;
    diffuseColor.rgb *= 1. - .34 * smoothstep(.55, .85, st) * mid * (1. - up); float jo = abs(fract(q.y / 1.52) - .5) * 1.52; diffuseColor.rgb *= 1. - .16 * (1. - up) * (1. - smoothstep(.02, .04 + px, jo)) * (1. - smoothstep(.03, .3, px)); h += (.008 * t.r - .012 * pit) * fine;`,
  plate: `vec2 q = abs(vDn.y) > .7 ? vDp.xz : vec2(abs(vDn.z) > abs(vDn.x) ? vDp.x : vDp.z, vDp.y); px = max(length(dFdx(q)), length(dFdy(q))); float fine = 1. - smoothstep(.012, .1, px), mid = 1. - smoothstep(.06, .8, px), sd = 1. - step(.7, abs(vDn.y));
    vec4 t = texture2D(uDet, q / 2.9), b = texture2D(uDet, q / 31.); float st = texture2D(uDet, vec2(q.x / 13., q.y / 34.)).b;
    h += sd * (.007 * cos(q.x * 6.2832 / 2.4) * (.3 + b.g) + .012 * (b.a - .5)) * (1. - smoothstep(.15, .6, px)) + .0016 * t.r * fine;   /* plating sags a little between her frames */
    diffuseColor.rgb *= 1. + .24 * (b.g - .5) * mid + .14 * (t.r - .5) * fine; float ru = smoothstep(.64, .84, st * .55 + b.a * .3 + t.a * .2) * sd * mid; diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.09, .03, .013), ru * .45); roughnessFactor = mix(roughnessFactor, .95, ru); coat *= 1. - ru; roughnessFactor += .14 * (b.g - .5);`,
  paint: `vec2 q = abs(vDn.y) > .7 ? vDp.xz : vec2(abs(vDn.z) > abs(vDn.x) ? vDp.x : vDp.z, vDp.y); px = max(length(dFdx(q)), length(dFdy(q))); float fine = 1. - smoothstep(.01, .08, px), mid = 1. - smoothstep(.05, .5, px), sd = 1. - step(.7, abs(vDn.y));
    vec4 t = texture2D(uDet, q / 2.3); float st = texture2D(uDet, vec2(q.x / 7., q.y / 26.)).b; diffuseColor.rgb *= 1. + .16 * (t.r - .5) * fine - .1 * smoothstep(.6, .85, st) * sd * mid;
    float ru = smoothstep(.7, .88, st * .6 + t.a * .4) * sd * mid * (1. - step(.3, glassy)); diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(.5, .33, .22), ru * .5); coat *= 1. - .7 * ru * (1. - glassy); h += .0015 * t.r * fine * (1. - glassy);`,
  none: ''
};
export function finish(mat, kind, { coat = '.35', rough = 'roughnessFactor', glass = '0.', key } = {}) {
  const was = mat.onBeforeCompile, id = 'finish-' + (key || kind + made++), beam = kind === 'beam', own = kind !== 'none'; mat.customProgramCacheKey = () => id;
  mat.onBeforeCompile = (sh, r) => { was.call(mat, sh, r); skyUniforms(sh);
    if (own) { sh.vertexShader = 'varying vec3 vDp, vDn;' + (beam ? ' varying vec3 vDs;' : '') + '\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n ${beam ? 'vDs = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)); vDp = position * vDs;' : 'vDp = position;'} vDn = normal;`);
      sh.fragmentShader = 'varying vec3 vDp, vDn;' + (beam ? ' varying vec3 vDs;' : '') + '\n' + sh.fragmentShader; }
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      float coat = ${coat}, glassy = ${glass}; { float h = 0., px = 0.; ${MADE[kind]} ${own ? 'normal = bumpIt(normal, h);' : ''} }`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      { float ro = ${rough}, gr = 1. - clamp(dot(geometryNormal, geometryViewDir), 0., 1.), f = (.04 + .96 * gr * gr * gr * gr * gr * (1. - ro) * (1. - ro)) * coat; reflectedLight.indirectSpecular += skyIn(geometryNormal, geometryViewDir, ro) * f; reflectedLight.indirectDiffuse *= 1. - f; }`); };
  return mat;
}

// Rain on roads and decks: darker, with a film of water that mirrors the sky, smoother where it stands in puddles
export function wet(mat, k = 1, puddles = 1) {
  const was = mat.onBeforeCompile, id = 'wet' + made++; mat.customProgramCacheKey = () => id;
  mat.onBeforeCompile = (sh, r) => { was.call(mat, sh, r); skyUniforms(sh); sh.uniforms.uWet = U.uWet; sh.fragmentShader = 'uniform float uWet; float film = 0., pud = 0.;\n' + sh.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
    film = uWet * ${k.toFixed(2)}; if (film > .01) { vec3 at = cameraPosition + (vec4(-vViewPosition, 0.) * viewMatrix).xyz; vec4 t = texture2D(uDet, at.xz / 17.); pud = (.25 * t.g + ${puddles.toFixed(2)} * smoothstep(.56, .66, t.g * .6 + t.a * .4)) * film; diffuseColor.rgb *= 1. - .5 * film; roughnessFactor = mix(roughnessFactor, mix(.34, .12, pud), film);
      float near = 1. - smoothstep(20., 160., length(vViewPosition)); vec2 w = texture2D(uDet, at.xz / 1.7 + uWet * .37).ra - .5; normal = normalize(normal + (viewMatrix * vec4(w.x, 0., w.y, 0.)).xyz * .07 * near * film * (1. - .8 * pud)); }`)
    .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
    if (film > .01) { float gr = 1. - clamp(dot(geometryNormal, geometryViewDir), 0., 1.), f = (.02 + .98 * gr * gr * gr * gr * gr) * film * mix(.55, .95, pud); reflectedLight.indirectSpecular += skyIn(geometryNormal, geometryViewDir, mix(.4, .06, pud)) * f; reflectedLight.indirectDiffuse *= 1. - f; }`); };
  return mat;
}
