// Photographed surfaces from Poly Haven (polyhaven.com, CC0: free for any use): whitewashed brick, painted brick, shingles, asphalt, brushed concrete, grass, coast sand.
// Each is stored as how much lighter or darker than its own average a spot is, so a wall keeps the colour it is given. One array texture, so every material shares it.
import * as THREE from 'three';
import { U, early } from './util.js';
export const WHITEBRICK = 0, BRICK = 1, SHINGLE = 2, ASPHALT = 3, CONCRETE = 4, GRASS = 5, SAND = 6, LAYERS = 7;
const flat = v => { const t = new THREE.DataArrayTexture(new Uint8Array(LAYERS * 4).map((_, i) => v[i % 4]), 1, 1, LAYERS); t.needsUpdate = true; return t; };
const T = { uTx: { value: null }, uTn: { value: null } }; let asked = null;
const put = async (f, n = LAYERS) => { const im = await createImageBitmap(await (await early(f)).blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }), w = im.width, c = document.createElement('canvas'); c.width = w; c.height = im.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0); im.close(); const t = new THREE.DataArrayTexture(new Uint8Array(g.getImageData(0, 0, w, c.height).data.buffer), w, w, n); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = window.__small ? 2 : 8; t.needsUpdate = true; return t; };
// Plain grey until the files are there
export function tiles() { T.uTx.value ??= flat([180, 180, 180, 255]); T.uTn.value ??= flat([128, 128, 220, 255]); return asked ??= Promise.all(['/geo/surf', '/geo/surf-n'].map(f => put(f + (window.__small ? '-m' : '') + '.webp?v=2'))).then(([a, b]) => { T.uTx.value = a; T.uTn.value = b; }).catch(e => console.warn('surfaces', e)); }
// The ground itself, finer and with relief: mown grass, rough grass, old asphalt, newer asphalt, beach sand, stony sand, gravel, planks, corrugated iron, woodland floor. Fetched the first time someone comes near it
const GL = 10, G = { uGx: { value: null }, uGn: { value: null }, uGon: { value: 0 } }; let near = null; const even = v => { const t = new THREE.DataArrayTexture(new Uint8Array(GL * 4).map((_, i) => v[i % 4]), 1, 1, GL); t.needsUpdate = true; return t; };
export const MOWN = 0, ROUGH = 1, OLDTAR = 2, TAR = 3, BEACH = 4, STONY = 5, GRAVEL = 6, PLANKS = 7, IRON = 8, FLOOR = 9;
export const grounds = renderer => near ??= Promise.all(['/geo/ground', '/geo/ground-n'].map(f => put(f + (window.__small ? '-m' : '') + '.webp?v=1', GL))).then(async ([a, b]) => { for (const t of [a, b]) { renderer?.initTexture(t); await new Promise(r => setTimeout(r, 30)); } G.uGx.value = a; G.uGn.value = b; const t0 = performance.now(), on = () => { const k = Math.min(1, (performance.now() - t0) / 700); G.uGon.value = k; if (k < 1) requestAnimationFrame(on); }; on(); }).catch(e => { console.warn('ground', e); });
const GROUND_GLSL = `#ifndef GROUND
#define GROUND
uniform mediump sampler2DArray uGx, uGn; uniform float uGon; uniform vec3 uSunW;
float gQ(vec2 p){ p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 7.); } float gM(vec2 p){ vec2 i = floor(p), f = fract(p); f *= f * (3. - 2. * f); return mix(mix(gQ(i), gQ(i + vec2(1,0)), f.x), mix(gQ(i + vec2(0,1)), gQ(i + vec2(1,1)), f.x), f.y); }
vec3 gC(float l, vec2 p, vec2 dx, vec2 dy){ vec3 t = textureGrad(uGx, vec3(p, l), dx, dy).rgb; return t * t * 2.; }
// One kind of ground at P = (east, north) in metres, laid twice at different angles, the higher of the two winning, so that it never repeats. c: how much lighter or darker; n: slopes east and north, and height. Hollows away from the sun are in shade
void gLay(float l, vec2 P, vec2 dx, vec2 dy, float s, out vec3 c, out vec3 n){ vec2 q = P * s, q2 = mat2(.8, .6, -.6, .8) * P * s * .83 + .37, ex = dx * s, ey = dy * s; vec3 a = textureGrad(uGn, vec3(q, l), ex, ey).xyz, b = textureGrad(uGn, vec3(q2, l), ex, ey).xyz; float k = smoothstep(-.12, .12, gM(P * .37 + l * 7.) - .5 + (b.z - a.z) * .35);
  n = mix(a, b, k); n.xy = n.xy * 2. - 1.; n.y = -n.y; if (k > .5) n.xy = mat2(.8, -.6, .6, .8) * n.xy; c = mix(gC(l, q, ex, ey), gC(l, q2, ex, ey), k);
  if (uSunW.y > .02) { vec2 to = uSunW.xz * vec2(1., -1.); to *= .011 / max(length(to), .01) * clamp(length(to) / uSunW.y, .4, 2.2); vec2 o = k > .5 ? mat2(.8, .6, -.6, .8) * to : to; float h2 = textureGrad(uGn, vec3((k > .5 ? q2 : q) + o, l), ex, ey).z; c *= 1. - .6 * smoothstep(.03, .42, h2 - n.z) * smoothstep(.0, .12, uSunW.y); } c = mix(vec3(1.), c, uGon); n = mix(vec3(0., 0., .5), n, uGon); }
#endif
`;
export const grounded = sh => { G.uGx.value ??= even([180, 180, 180, 255]); G.uGn.value ??= even([128, 128, 128, 255]); Object.assign(sh.uniforms, G, { uSunW: U.uSunDir }); sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + GROUND_GLSL); };
export const TILE_GLSL = `#ifndef TILES
#define TILES
uniform mediump sampler2DArray uTx, uTn;
vec3 tileC(float l, vec2 p, vec2 dx, vec2 dy){ vec3 t = textureGrad(uTx, vec3(p, l), dx, dy).rgb; return t * t * 2.; }
vec3 tileN(float l, vec2 p, vec2 dx, vec2 dy){ vec3 t = textureGrad(uTn, vec3(p, l), dx, dy).rgb; return vec3(t.xy * 2. - 1., t.z); }
#endif
`;
export const tiled = sh => { tiles(); sh.uniforms.uTx = T.uTx; sh.uniforms.uTn = T.uTn; sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + TILE_GLSL); };

// A photographed surface laid over any material, from whichever side its face looks. at / nrm: place and face in GLSL; without them the place in the world is used
let laid = 0; export function surfaced(mat, layer, scale, much = .8, { at, nrm, bump = .8, old = 0 } = {}) {
  const was = mat.onBeforeCompile, id = (mat.customProgramCacheKey?.call(mat) || '') + 'laid' + laid++; mat.customProgramCacheKey = () => id;
  mat.onBeforeCompile = (sh, r) => { was.call(mat, sh, r); if (!sh.uniforms.uGn) grounded(sh); sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', `{ vec3 P3 = ${at || 'cameraPosition + (vec4(-vViewPosition, 0.) * viewMatrix).xyz'}, N3 = normalize(${nrm || '(vec4(normal, 0.) * viewMatrix).xyz'}), T3, B3, lc, ln; vec2 q = abs(N3.y) > .6 ? vec2(P3.x, -P3.z) : abs(N3.x) > abs(N3.z) ? vec2(P3.z, P3.y) : P3.xy, dx = dFdx(q), dy = dFdy(q); float px = max(length(dx), length(dy)), nr = 1. - smoothstep(.12, .9, px); if (abs(N3.y) > .6) { T3 = vec3(1., 0., 0.); B3 = vec3(0., 0., -1.); } else { T3 = abs(N3.x) > abs(N3.z) ? vec3(0., 0., 1.) : vec3(1., 0., 0.); B3 = vec3(0., 1., 0.); }
      if (nr > .01) { gLay(${layer.toFixed(1)}, q, dx, dy, ${scale}, lc, ln); diffuseColor.rgb *= mix(vec3(1.), lc, ${much} * nr); ${at ? '' : `normal = normalize(normal + (viewMatrix * vec4(T3 * ln.x + B3 * ln.y, 0.)).xyz * ${bump} * nr);`} } ${old ? `{ float od = ${old.toFixed(2)} * nr, a = gM(vec2(q.x * .9, q.y * .09)), b = gM(q * .11 + 3.); diffuseColor.rgb *= mix(1., .72 + .4 * a, od * (1. - smoothstep(.6, 1., abs(N3.y)))) * mix(1., .84 + .3 * b, od); }` : ''} }
#include <normal_fragment_maps>`); };
  return mat;
}
