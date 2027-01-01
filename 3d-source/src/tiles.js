// Photographed surfaces from Poly Haven (polyhaven.com, CC0: free for any use): whitewashed brick, painted brick, shingles, asphalt, brushed concrete, grass, coast sand.
// Each is stored as how much lighter or darker than its own average a spot is, so a wall keeps the colour it is given. One array texture, so every material shares it.
import * as THREE from 'three';
import { early } from './util.js';
export const WHITEBRICK = 0, BRICK = 1, SHINGLE = 2, ASPHALT = 3, CONCRETE = 4, GRASS = 5, SAND = 6, LAYERS = 7;
const flat = v => { const t = new THREE.DataArrayTexture(new Uint8Array(LAYERS * 4).map((_, i) => v[i % 4]), 1, 1, LAYERS); t.needsUpdate = true; return t; };
const T = { uTx: { value: null }, uTn: { value: null } }; let asked = null;
const put = async (f, srgb) => { const im = await createImageBitmap(await (await early(f)).blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }), w = im.width, c = document.createElement('canvas'); c.width = w; c.height = im.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0); im.close(); const t = new THREE.DataArrayTexture(new Uint8Array(g.getImageData(0, 0, w, c.height).data.buffer), w, w, LAYERS); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = window.__small ? 2 : 8; t.needsUpdate = true; return t; };
// Plain grey until the files are there
export function tiles() { T.uTx.value ??= flat([180, 180, 180, 255]); T.uTn.value ??= flat([128, 128, 220, 255]); return asked ??= Promise.all(['/geo/surf', '/geo/surf-n'].map(f => put(f + (window.__small ? '-m' : '') + '.webp?v=2'))).then(([a, b]) => { T.uTx.value = a; T.uTn.value = b; }).catch(e => console.warn('surfaces', e)); }
export const TILE_GLSL = `#ifndef TILES
#define TILES
uniform mediump sampler2DArray uTx, uTn;
vec3 tileC(float l, vec2 p, vec2 dx, vec2 dy){ vec3 t = textureGrad(uTx, vec3(p, l), dx, dy).rgb; return t * t * 2.; }
vec3 tileN(float l, vec2 p, vec2 dx, vec2 dy){ vec3 t = textureGrad(uTn, vec3(p, l), dx, dy).rgb; return vec3(t.xy * 2. - 1., t.z); }
#endif
`;
export const tiled = sh => { tiles(); sh.uniforms.uTx = T.uTx; sh.uniforms.uTn = T.uTn; sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + TILE_GLSL); };
