// Real sky for the real date: sun, moon and stars where they are over the Straits (Three Geospatial's atmosphere model),
// plus a cloud layer, fog, rain and snow driven by the weather.
import * as THREE from 'three';
import { Effect, EffectAttribute } from 'postprocessing';
import { AerialPerspectiveEffect, PrecomputedTexturesGenerator, SkyLightProbe, SkyMaterial, StarsGeometry, StarsMaterial, SunDirectionalLight, getECIToECEFRotationMatrix, getMoonDirectionECI, getSunDirectionECI } from '@takram/three-atmosphere';
import { Ellipsoid, Geodetic, radians } from '@takram/three-geospatial';
import { Clouds } from './clouds.js';
import { ORIGIN, U, early, clamp, lerp, rng, smooth } from './util.js';

// Phones load the sky's tables ready-made (made once with PrecomputedTexturesGenerator on the grid in vite.config.js) instead of working them out: brightness on a log scale in steps of 1/100, stored as differences
async function bakedAir() {
  const r = await early('/sky/air.bin'); if (!r.ok) throw new Error('HTTP ' + r.status); const by = new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()); let at = 0;
  const half = new Uint16Array(4096); for (let i = 0; i < 4096; i++) half[i] = THREE.DataUtils.toHalfFloat(Math.min(65504, Math.max(0, 2 ** ((i - 2300) / 100) - 2 ** -23)));
  const take = (w, h, d) => { const n = w * h * d, out = new Uint16Array(n * 4), v = new Int32Array(n), all = n * 4, row = w, page = w * h;
    for (let c = 0; c < 4; c++) { const o = at + c * n; for (let i = 0; i < n; i++) { const u = by[o + i] | by[o + i + all] << 8; v[i] = (u >>> 1) ^ -(u & 1); }
      for (let i = 0; i < n; i++) if (i % page >= row) v[i] += v[i - row]; for (let i = page; i < n; i++) v[i] += v[i - page];
      for (let i = 0; i < n; i++) out[i * 4 + c] = half[v[i]]; }
    at += all * 2; const t = d > 1 ? new THREE.Data3DTexture(out, w, h, d) : new THREE.DataTexture(out, w, h); t.format = THREE.RGBAFormat; t.type = THREE.HalfFloatType; t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping; t.needsUpdate = true; return t; };
  return { transmittanceTexture: take(256, 64, 1), irradianceTexture: take(64, 16, 1), scatteringTexture: take(256, 64, 16) };
}

// The programs that work the sky out, handed to the graphics driver all at once and waited for without blocking the page.
// The generator would ask for them one by one and stand still for each. Same source and defines, so it picks these up
async function skyPrograms(gen, renderer) {
  const log = gen.type === THREE.HalfFloatType ? { TRANSMITTANCE_PRECISION_LOG: '1' } : {}, scene = new THREE.Scene(), cam = new THREE.Camera(), plane = new THREE.PlaneGeometry(2, 2), all = [];
  for (const [m, extra, outs] of [['transmittance', {}, []], ...(gen.type === THREE.HalfFloatType ? [['transmittance', log, []]] : []), ['directIrradiance', log, ['deltaIrradiance', 'irradiance']], ['singleScattering', log, ['deltaRayleigh', 'deltaMie', 'scattering']],
    ['scatteringDensity', log, []], ['indirectIrradiance', {}, ['deltaIrradiance', 'irradiance']], ['multipleScattering', log, ['deltaMultipleScattering', 'scattering']]]) for (const o of outs.length ? outs : [null]) {
    const from = gen[m + 'Material'], c = new THREE.RawShaderMaterial({ glslVersion: from.glslVersion, vertexShader: from.vertexShader, fragmentShader: from.fragmentShader, uniforms: from.uniforms, defines: { ...from.defines, ...(o ? { OUTPUT: o } : {}), ...extra }, blending: THREE.NoBlending }); all.push(c); scene.add(new THREE.Mesh(plane, c)); }
  await Promise.race([renderer.compileAsync(scene, cam), new Promise(r => setTimeout(r, 6000))]); return () => { all.forEach(c => c.dispose()); plane.dispose(); };
}

class FogEffect extends Effect {   // haze, snow and fog between the camera and things; the horizon goes with them
  constructor(camera) {
    super('StraitsFog', `uniform vec3 uFogC; uniform vec3 uWB; uniform float uDens; uniform float uBank; uniform float uTop; uniform float uTime; uniform mat4 uInvP; uniform mat4 uInvV; uniform vec3 uCam; uniform float uRain; uniform sampler2D tAir; uniform float uAir, uMix, uShade; uniform sampler2D sA, sB, tAO; uniform vec3 uSunL;
      float fh(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float fn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(fh(i), fh(i+vec2(1,0)), f.x), mix(fh(i+vec2(0,1)), fh(i+vec2(1,1)), f.x), f.y); }
      float layer(float d, float dy, float H){ float a = max(uCam.y, 0.) / H, k = dy * d / H, b = max(a + k, 0.); return d * (abs(k) < 1e-3 ? exp(-a) : (exp(-a) - exp(-b)) / k); }   // how much air of that layer lies along the way
      void mainImage(const in vec4 c, const in vec2 uv, const in float depth, out vec4 o) {
        vec4 v = uInvP * vec4(uv * 2. - 1., depth * 2. - 1., 1.); v.xyz /= v.w; vec3 dir = normalize((uInvV * vec4(normalize(v.xyz), 0.)).xyz);
        float far = step(.9999999, depth); float d = mix(length(v.xyz), 9e4, far); vec3 base = c.rgb;
        if (far < .5) { base *= mix(1., texture2D(tAO, uv).r, smoothstep(2600., 900., d)); if (uShade > .01) { vec3 w = uCam + dir * d; vec2 q = (w.xz + uSunL.xz / max(uSunL.y, .12) * 1100.) / 30000. + .5; float s = mix(texture2D(sA, q).r, texture2D(sB, q).r, uMix); base *= mix(vec3(1.), vec3(.52, .58, .68), s * uShade * smoothstep(14000., 9000., length(w.xz))); } }   // the shadows of the clouds, which lie over lake and land alike
        float path = layer(d, dir.y, 420.) * uDens;
        if (uBank > 0.) { float to = min(d, uCam.y > uTop && dir.y < 0. ? (uTop - uCam.y) / dir.y : 1.2 / uBank); vec2 q = (uCam.xz + dir.xz * to) / 420. + uTime * vec2(.006, .0025); float n = fn(q) * .6 + fn(q * 2.7 + 7.) * .4; path += layer(d, dir.y, uTop) * uBank * mix(1., .45 + 1.1 * n, smoothstep(30000., 6000., to)); }   // the bank drifts, thicker here and thinner there
        if (uRain > .02) { vec2 q = dir.xz / max(length(dir.xz), .05); float n = fn(q * 9. + uTime * .035) * .6 + fn(q * 31. + vec2(uTime * .09, dir.y * 2.5)) * .4; path *= 1. + uRain * 1.1 * (n - .42) * smoothstep(120., 1400., d) * smoothstep(-.2, -.03, dir.y); }   // far off the rain hangs in curtains, some thicker, moving across
        path *= mix(1., .5, smoothstep(4., 40., dot(base, vec3(.333)) / max(dot(uFogC, vec3(.333)), 1e-7)));   // a lamp carries about twice as far as an unlit thing
        float f = 1. - exp(-path); vec3 s = mix(base, uFogC, clamp(f, 0., 1.)); if (!(s.r + s.g + s.b < 1e5)) s = uFogC; if (uAir > 0.) { vec3 a = texture2D(tAir, uv).rgb; s += a / (1. + .55 * uAir * max(a.r, max(a.g, a.b))); }   /* light in the air, held back where many lamps add up */ o = vec4(max(s, 0.) * uWB, c.a); }`,
      { attributes: EffectAttribute.DEPTH, uniforms: new Map([['uFogC', new THREE.Uniform(new THREE.Color())], ['uWB', new THREE.Uniform(new THREE.Vector3(1, 1, 1))], ['uDens', new THREE.Uniform(0)], ['uInvP', new THREE.Uniform(new THREE.Matrix4())], ['uInvV', new THREE.Uniform(new THREE.Matrix4())], ['uBank', new THREE.Uniform(0)], ['uTop', new THREE.Uniform(48)], ['uTime', U.uTime], ['uCam', new THREE.Uniform(new THREE.Vector3())], ['uRain', new THREE.Uniform(0)], ['tAir', new THREE.Uniform(null)], ['uAir', new THREE.Uniform(0)], ['uMix', new THREE.Uniform(1)], ['uShade', new THREE.Uniform(0)], ['sA', new THREE.Uniform(null)], ['sB', new THREE.Uniform(null)], ['tAO', new THREE.Uniform(null)], ['uSunL', new THREE.Uniform(new THREE.Vector3(0, 1, 0))]]) });
    this.cam = camera;
  }
  update() { this.uniforms.get('uInvP').value.copy(this.cam.projectionMatrixInverse); this.uniforms.get('uInvV').value.copy(this.cam.matrixWorld); this.uniforms.get('uCam').value.copy(this.cam.position); }
}

export class Environment {
  constructor(renderer, scene, camera) {
    this.renderer = renderer; this.scene = scene; this.camera = camera;
    const geo = new Geodetic(radians(ORIGIN.lon), radians(ORIGIN.lat), 180), ecef = geo.toECEF();
    // world (x east, y up, z south) → Earth-centred frame the atmosphere works in
    this.toECEF = Ellipsoid.WGS84.getEastNorthUpFrame(ecef).multiply(new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, -1, 0)));
    this.fromECEF = new THREE.Matrix4().extractRotation(this.toECEF).transpose();
    this.sun = new SunDirectionalLight({ distance: 4000 }); this.sun.castShadow = true; this.sun.shadow.mapSize.set(4096, 4096); this.sun.shadow.camera.near = 100; this.sun.shadow.camera.far = 9000; this.sun.shadow.normalBias = .6; this.sun.shadow.bias = -.0002;
    this.sky = new SkyLightProbe(); this.moon = new THREE.DirectionalLight(0xaec4ff, 0); this.fill = new THREE.HemisphereLight(0x8fb0e0, 0x20242a, 0); this.cloudFill = new THREE.HemisphereLight(0xffffff, 0x6a6a6a, 0);
    this.skyMat = new SkyMaterial(); this.skyMat.depthWrite = false; const sky = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.skyMat); sky.frustumCulled = false; sky.renderOrder = -10; this.skyMesh = sky;
    this.aerial = new AerialPerspectiveEffect(camera, { correctGeometricError: false }); this.fog = new FogEffect(camera);
    scene.add(this.sun, this.sun.target, this.sky, this.moon, this.moon.target, this.fill, this.cloudFill, sky);
    this.sunDir = new THREE.Vector3(); this.moonDir = new THREE.Vector3(); this.sunLocal = new THREE.Vector3(0, 1, 0); this.moonLocal = new THREE.Vector3(0, 1, 0); this.eci = new THREE.Matrix4();
    this.wx = { cloud: .2, wind: 8, fog: 0, bank: 0, snow: 0, rain: 0, kp: 0 }; this.target = { ...this.wx }; this.exposure = 10; this.flash = 0;
    for (const o of [this.skyMat, this.sun, this.sky]) o.worldToECEFMatrix.copy(this.toECEF);
    this.aerial.uniforms.get('worldToECEFMatrix').value.copy(this.toECEF);
    this.sky3 = new Clouds(renderer, !!window.__small); this.clouds(); this.lights(); this.falling();
  }
  async load() {
    let t = window.__small ? await bakedAir().catch(e => console.warn('sky file', e)) : null;
    if (!t) { const gen = new PrecomputedTexturesGenerator(this.renderer, { higherOrderScattering: !window.__small }), ready = await skyPrograms(gen, this.renderer).catch(() => null); await gen.update(); ready?.(); t = gen.textures; this.gen = gen; }
    Object.assign(this.skyMat, t); Object.assign(this.aerial, t); this.sun.transmittanceTexture = t.transmittanceTexture; this.sky.irradianceTexture = t.irradianceTexture; this.lut = t;
  }
  async starfield() {
    const t = this.lut, buf = await (await early('/sky/stars.bin')).arrayBuffer(); this.starMat = new StarsMaterial(); Object.assign(this.starMat, t); this.starMat.worldToECEFMatrix.copy(this.toECEF); this.starMat.pointSize = 1.4;
    this.stars = new THREE.Points(new StarsGeometry(buf), this.starMat); this.stars.frustumCulled = false; this.stars.renderOrder = -9; this.scene.add(this.stars);
  }
  clouds() {
    this.cu = { uTime: U.uTime, uCover: { value: .2 }, uSunL: { value: new THREE.Vector3(0, 1, 0) }, uSunC: { value: new THREE.Color() }, uAmb: { value: new THREE.Color() }, uTown: { value: 0 }, uAir: { value: 0 }, };  Object.assign(this.cu, { tA: this.sky3.out.tA, tB: this.sky3.out.tB, uMix: this.sky3.out.uMix });
    const m = new THREE.ShaderMaterial({ uniforms: this.cu, side: THREE.BackSide, transparent: true, depthWrite: false, depthTest: true, toneMapped: false,
      vertexShader: 'varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * viewMatrix * vec4(position * 60000. + vec3(cameraPosition.x, 0., cameraPosition.z), 1.); gl_Position = p.xyww; gl_Position.z = p.w * .999999; }',
      fragmentShader: `uniform float uTime,uCover,uTown,uAir,uMix; uniform vec3 uSunL,uSunC,uAmb; uniform sampler2D tA,tB; varying vec3 vD;
        float h(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*f*(f*(f*6.-15.)+10.); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
        const mat2 R = mat2(.8,.6,-.6,.8);
        float fbm(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 5; i++) { s += a * n(p); p = R * p * 2.07 + 11.7; a *= .52; } return s; }
        void main(){ vec3 d = normalize(vD); float up = max(d.y, 0.); vec2 uv = vec2(atan(d.x, -d.z) / 6.2831853 + .5, pow(asin(clamp(d.y, 0., 1.)) / 1.5707963, 1. / 1.8)); vec4 q = vec4(0.); for (int i = 0; i < 4; i++) { vec2 o = uv + (i == 0 ? vec2(.9, .35) : i == 1 ? vec2(-.35, .9) : i == 2 ? vec2(-.9, -.35) : vec2(.35, -.9)) / vec2(textureSize(tA, 0)); q += mix(textureLod(tA, o, 0.), textureLod(tB, o, 0.), uMix) * .25; }
          float far = q.a * 1e5, a = (1. - q.b) * exp(-far / 62000.) * smoothstep(-.001, .012, d.y), mu = max(dot(d, uSunL), 0.);
          vec3 c = (uSunC * q.r * q.r * 4. * .36 + (uAmb * 1.25 + uSunC * .045) * q.g) / max(1. - q.b, .02);
          c += vec3(1., .55, .25) * uTown * exp(-up * 9.) * .5;
          // wisps of ice high above them, combed out by the wind
          vec2 p = d.xz * (8200. / (up + .09)) / 9000. + uTime * vec2(.0009, .0004); p = mat2(.94, .34, -.34, .94) * p; float bend = n(p * .6) * 1.6, wis = fbm(vec2(p.x * .55 + bend, p.y * 2.6 + bend * .7)), patch_ = smoothstep(.42, .75, n(p * .33 + 4.));
          float ice = smoothstep(.42, .95, wis) * patch_ * .24 * smoothstep(.02, .2, d.y) * smoothstep(.02, .2, uCover) * smoothstep(.95, .7, uCover); vec3 ic = uSunC * (.24 + .5 * pow(mu, 12.)) + uAmb * .7;
          vec3 air = vec3(.32,.46,.85) * uAir * (1. + 1.4 * exp(-up * 6.)) + vec3(1., .6, .3) * uTown * exp(-up * 14.) * .35;
          float all = a + ice * (1. - a); gl_FragColor = vec4(c * a + ic * ice * (1. - a) + air * (1. - all), all); }`, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), m); this.dome.frustumCulled = false; this.dome.renderOrder = -8; this.scene.add(this.dome);
  }
  // Northern lights: curtains that hang 100 to 250 km up, north of here, over a curved Earth. The stronger the storm (Kp), the higher they stand in our sky
  lights() {
    this.nu = { uTime: U.uTime, uK: { value: 0 }, uS: { value: 0 } };
    const m = new THREE.ShaderMaterial({ uniforms: this.nu, side: THREE.BackSide, transparent: true, depthWrite: false, depthTest: true, toneMapped: false, blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * viewMatrix * vec4(position * 60000. + vec3(cameraPosition.x, 0., cameraPosition.z), 1.); gl_Position = p.xyww; gl_Position.z = p.w * .999999; }',
      fragmentShader: `uniform float uTime,uK,uS; varying vec3 vD;
        float h1(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
        float n1(float x){ float i = floor(x), f = fract(x); f = f*f*(3.-2.*f); return mix(h1(i), h1(i + 1.), f); }
        // One curtain, seen from the ground: it hangs along a wavy line, north km away. Where the line of sight meets it gives the place along it (x) and the height (h), on a round Earth
        vec3 curtain(vec3 d, float north, float seed, float power){ float nz = -d.z; if (nz < .03) return vec3(0.); float t = uTime * .02, s = north / nz, x = 0.;
          for (int i = 0; i < 4; i++) { x = d.x * s + seed * 731.; float fold = (n1(x / 250. + t * .5) - .5) * 150. + (n1(x / 82. - t * 1.2 + seed) - .5) * 40. + (n1(x / 27. + t * 2.4) - .5) * 7.; s = mix(s, max(north + fold, 40.) / nz, .75); }
          float h = s * d.y + s * s / 12742., foot = 99. + 9. * n1(x / 60. + seed), up = h - foot; if (up < -6.) return vec3(0.);
          float fine = n1(x / 3.1 - t * 8.), broad = n1(x / 11. + t * 5. + seed * 3.), tall = .5 + 1.3 * broad * broad + .5 * fine;   // rays, brighter ones reaching higher
          float bright = (.3 + 1.15 * broad * broad + .5 * fine * broad) * smoothstep(.3, .75, n1(x / 330. - t * .9 + seed * 5.)) * smoothstep(1900., 700., s) * smoothstep(.03, .22, nz);
          float edge = smoothstep(-5., 5., up), g = exp(-max(up, 0.) / (24. * tall)), r = smoothstep(14., 85., up) * exp(-max(up, 0.) / (62. * tall)), pink = exp(-up * up / 26.);
          return (vec3(.17, 1., .46) * g + vec3(.66, .15, .42) * r * (.22 + .75 * uS) + vec3(.8, .25, .62) * pink * .45 * uS) * edge * bright * power; }
        void main(){ vec3 d = normalize(vD); if (uK <= 0. || d.y < -.03) { gl_FragColor = vec4(0.); return; }
          float north = mix(520., 330., uS); vec3 sum = curtain(d, north, 1.3, 1.) + curtain(d, north + 150., 4.7, .55) + curtain(d, north + 330., 8.1, .4);
          if (uS > .3) sum += curtain(d, north * .62, 6.2, .8 * smoothstep(.3, .9, uS));
          float g = (d.y - .12 - .1 * uS) / (.12 + .12 * uS), low = smoothstep(-.012, .05, d.y); sum += vec3(.10, .55, .26) * exp(-g * g) * smoothstep(-.2, .8, -d.z / max(length(d.xz), 1e-3)) * .12;
          gl_FragColor = vec4(sum * low * uK, 1.); }` });
    this.lightsDome = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), m); this.lightsDome.frustumCulled = false; this.lightsDome.renderOrder = -8.5; this.scene.add(this.lightsDome);
  }
  falling() {   // rain and snow in boxes that travel with the camera
    const small = innerWidth < 800, r = rng(3), sz = new THREE.Vector2(), high = (g, c) => { const t = g.getRenderTarget(), h = t ? t.height : g.getDrawingBufferSize(sz).y; this.fu.uS.value = h; this.fu.uH.value = h * c.projectionMatrix.elements[5] / 2; };   // the same size on any screen
    this.fu = { uTime: U.uTime, uSnowK: { value: 0 }, uRainK: { value: 0 }, uC: { value: new THREE.Color() }, uOff: { value: new THREE.Vector2() }, uW: { value: new THREE.Vector2() }, uH: { value: 900 }, uS: { value: 900 }, uAsp: { value: 1 } };
    const N = 42000, p = new Float32Array(N * 3), g = new THREE.BufferGeometry(); for (let i = 0; i < N * 3; i++) p[i] = r(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    this.fall = new THREE.Points(g, new THREE.ShaderMaterial({ uniforms: this.fu, transparent: true, depthWrite: false, toneMapped: false,
      vertexShader: `uniform float uTime,uSnowK,uH,uS; uniform vec2 uOff; varying float vA; void main(){ vec3 q = position * 64.; q.y -= uTime * (2.2 + position.x); q.xz += uOff * .5 + vec2(sin(uTime + position.y * 40.), cos(uTime * .8 + position.x * 30.)) * .7;
        q = mod(q - cameraPosition, 64.) - 32. + cameraPosition; vec4 v = viewMatrix * vec4(q, 1.); gl_Position = projectionMatrix * v; float d = -v.z; vA = step(position.z, uSnowK) * smoothstep(32., 18., d) * smoothstep(.6, 3., d); if (q.y < 0.) vA = 0.; gl_PointSize = clamp(uH * .12 / d, 1.5, uS * .02); }`,
      fragmentShader: `uniform vec3 uC; varying float vA; void main(){ float a = 1. - smoothstep(.3, 1., length(gl_PointCoord * 2. - 1.)); gl_FragColor = vec4(uC, a * vA * .8); if (gl_FragColor.a < .01) discard; }` }));
    // Rain: each drop a thin streak as long as it falls while a shutter is open, leaning with the wind. Three boxes one in another: few large drops near the lens, then finer and denser, so that it has depth; gusts drive it past in sheets
    const M = small ? 9000 : 30000, q = new THREE.InstancedBufferGeometry(), sd = new Float32Array(M * 4); for (let i = 0; i < M * 4; i++) sd[i] = r(); q.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0], 3)); q.setIndex([0, 1, 2, 2, 1, 3]); q.setAttribute('sd', new THREE.InstancedBufferAttribute(sd, 4)); q.instanceCount = M;
    this.rain = new THREE.Mesh(q, new THREE.ShaderMaterial({ uniforms: this.fu, transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide, toneMapped: false,
      vertexShader: `attribute vec4 sd; uniform float uTime,uRainK,uH,uS,uAsp; uniform vec2 uOff,uW; varying float vA; varying vec2 vQ;
        float gn(vec2 p){ return .5 + .25 * sin(p.x * .071 + 1.7 * sin(p.y * .043)) + .25 * sin(p.y * .057 + 1.3 * sin(p.x * .031 + 2.)); }
        void main(){ float box = sd.w < .07 ? 16. : sd.w < .38 ? 42. : 110., heavy = smoothstep(.15, .9, uRainK), fall = mix(4.2, 9.2, heavy) * (.86 + .28 * fract(sd.w * 37.)); vec3 vel = vec3(uW.x, -fall, uW.y); vec3 fw = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]), mid = cameraPosition + fw * box * .42;
          vec3 a = sd.xyz * box; a.y -= uTime * fall; a.xz += uOff; a = mod(a - mid, box) - box * .5 + mid; vec3 b = a - vel * mix(.02, .036, heavy); vec4 va = viewMatrix * vec4(a, 1.), vb = viewMatrix * vec4(b, 1.); float d = -va.z; vQ = position.xy;
          float keep = step(fract(sd.w * 911.7), uRainK); vA = keep * smoothstep(.7, 2., d) * smoothstep(box * .92, box * .6, d) * step(0., a.y) * (d > 0. && -vb.z > .1 ? 1. : 0.); if (vA <= 0.) { gl_Position = vec4(2., 2., 2., 1.); return; }
          vec4 A = projectionMatrix * va, B = projectionMatrix * vb; vec2 s = (B.xy / B.w - A.xy / A.w) * vec2(uAsp, 1.); s = length(s) > 1e-5 ? normalize(s) : vec2(0., 1.); float wide = mix(.002, .0034, heavy) * uH / d, w = max(wide, .7) * (1. + smoothstep(9., 2., d)); vA *= clamp(wide / w, .13, .55) * mix(.4, .72, heavy) * mix(.45, 1.25, gn(a.xz * 2. - uOff * .6)) * (box > 100. ? .8 : box < 20. ? .5 : 1.);
          vec4 P = mix(A, B, position.y); P.xy += vec2(-s.y, s.x) / vec2(uAsp, 1.) * position.x * w / uS * 2. * P.w; gl_Position = P; }`,
      fragmentShader: `uniform vec3 uC; varying float vA; varying vec2 vQ; void main(){ float a = (1. - vQ.x * vQ.x) * smoothstep(0., .18, vQ.y) * smoothstep(1., .35, vQ.y) * vA; if (a < .006) discard; gl_FragColor = vec4(uC, a); }` }));
    this.fall.onBeforeRender = this.rain.onBeforeRender = (g, s, c) => { high(g, c); this.fu.uAsp.value = c.projectionMatrix.elements[5] / c.projectionMatrix.elements[0]; };
    for (const o of [this.fall, this.rain]) { o.frustumCulled = false; o.renderOrder = 30; o.layers.set(1); this.scene.add(o); }
  }
  setWeather(w, now) { Object.assign(this.target, w); if (now) Object.assign(this.wx, this.target); }
  update(date, dt, focus, radius) {
    for (const k in this.target) this.wx[k] = lerp(this.wx[k], this.target[k], 1 - Math.exp(-dt * 1.4));
    getECIToECEFRotationMatrix(date, this.eci); getSunDirectionECI(date, this.sunDir).applyMatrix4(this.eci); getMoonDirectionECI(date, this.moonDir).applyMatrix4(this.eci);
    this.sunLocal.copy(this.sunDir).applyMatrix4(this.fromECEF).normalize(); this.moonLocal.copy(this.moonDir).applyMatrix4(this.fromECEF).normalize();
    for (const o of [this.skyMat, this.sun, this.sky, this.aerial]) o.sunDirection.copy(this.sunDir); this.skyMat.moonDirection.copy(this.moonDir); this.aerial.moonDirection.copy(this.moonDir);
    if (this.stars) { this.starMat.sunDirection.copy(this.sunDir); this.stars.setRotationFromMatrix(new THREE.Matrix4().multiplyMatrices(this.fromECEF, this.eci)); }
    const el = Math.asin(clamp(this.sunLocal.y, -1, 1)) * 180 / Math.PI, { cloud } = this.wx, block = (1 - .96 * smooth(.45, .98, cloud)) * (1 - .75 * clamp(this.wx.bank * 250)), night = 1 - smooth(-9, -1.5, el);
    this.el = el; this.night = night;
    // Exposure follows the light like an eye: ×1 by day, opening up through dusk
    this.exposure = lerp(lerp(8.4, 30, smooth(4, -4, el)), 62, smooth(-4, -11, el)) * lerp(1, 1.35, cloud * (1 - night)) * (1 + .32 * U.uSnow.value * cloud * (1 - night));   // a snowy day is a bright one
    this.renderer.toneMappingExposure = this.exposure; const E = 1 / this.exposure;
    // Shadows cover what the camera is looking at, snapped so their edges don't crawl
    const s = clamp(radius * .9, 160, 2600), sc = this.sun.shadow.camera; if (Math.abs(sc.right - s) > s * .06) { sc.left = sc.bottom = -s; sc.right = sc.top = s; sc.updateProjectionMatrix(); this.sun.shadow.normalBias = s / 900; }
    const tx = s * 2 / 4096 * 8; this.sun.target.position.set(Math.round(focus.x / tx) * tx, 0, Math.round(focus.z / tx) * tx); this.sun.target.updateMatrixWorld();
    this.sun.update(); this.sky.update(); { const k = .42 * smooth(2, 14, el); for (const c of this.sky.sh.coefficients) { const m = (c.x + c.y + c.z) / 3; c.x += (m - c.x) * k; c.y += (m - c.y) * k; c.z += (m - c.z) * k; } }   /* light from a blue sky looks white to an eye that is used to it */
    { const k = (smooth(1, 14, el) * .9 + .1) * (1 - .42 * smooth(.45, 1, cloud)); this.fog.uniforms.get('uWB').value.set(lerp(1, .88, k), 1, lerp(1, 1.13, k)); }   // a camera's white balance takes the yellow off daylight, less so at sunset
    this.sunUp = el > -1.2; this.sun.intensity = this.sunUp ? block : 0;   // both lights always stay on, if only at nothing: switching one off or on has every shader built anew, a long freeze
    const irr = this.sky.sh.coefficients[0], skyE = new THREE.Color(irr.x, irr.y, irr.z).multiplyScalar(.886227), sunE = this.sun.color.clone().multiplyScalar(this.sunUp ? Math.max(0, this.sunLocal.y) : 0);
    const grey = (skyE.r + skyE.g + skyE.b) / 3 + (sunE.r + sunE.g + sunE.b) / 3 * .55, overcast = smooth(.45, 1, cloud);
    this.sky.intensity = lerp(1.7, .35, overcast); this.cloudFill.intensity = overcast * grey * .62; this.cloudFill.color.setRGB(.93, .97, 1.05);
    const illum = (1 - this.sunLocal.dot(this.moonLocal)) / 2; this.moonUp = smooth(0, .15, this.moonLocal.y) * illum;
    this.moon.position.copy(this.moonLocal).multiplyScalar(3000).add(this.sun.target.position); this.moon.target.position.copy(this.sun.target.position); this.moon.target.updateMatrixWorld(); this.moon.intensity = night * this.moonUp * block * .55 * E;
    this.fill.intensity = night * lerp(.10, .2, this.moonUp) * E;
    if (this.stars) { this.starMat.intensity = 26 * night * (1 - .5 * this.moonUp); this.starMat.intensity *= 1 - smooth(.3, .8, cloud); this.stars.visible = night > .05 && cloud < .78; }
    { const s = smooth(3.4, 8, this.wx.kp), k = smooth(3.5, 5.2, this.wx.kp) * smooth(-7, -13, el) * (1 - smooth(.3, .9, cloud)) * (1 - .35 * this.moonUp) * (1 - .9 * clamp(this.wx.bank * 400)); this.lit = k; this.nu.uS.value = s; this.nu.uK.value = k * lerp(.065, .24, s) * E; this.lightsDome.visible = k > .002 || !this.drawn;   // drawn once behind the loading cover, so that its shader is ready
      this.fill.color.setRGB(lerp(.275, .16, k * s), lerp(.434, .62, k * s), lerp(.745, .5, k * s)); this.fill.intensity *= 1 + 1.1 * k * s; }
    const amb = skyE.clone().multiplyScalar(.30 * .9).lerp(new THREE.Color(1, 1, 1).multiplyScalar(grey * .30), overcast); amb.r += night * .010 * E * (.3 + cloud); amb.g += night * .012 * E * (.3 + cloud); amb.b += night * .018 * E * (.3 + cloud);
    this.cu.uAmb.value.copy(amb); this.cu.uSunC.value.copy(this.sun.color).multiplyScalar(this.sunUp ? 1 : 0); if (!this.sunUp && el > -7) { this.cu.uSunC.value.setRGB(1, .35, .2).multiplyScalar(smooth(-7, -1, el) * skyE.b * 1.2); }
    this.cu.uSunL.value.copy(this.sunLocal); this.cu.uCover.value = cloud; this.cu.uTown.value = night * .05 * E; this.cu.uAir.value = night * (.002 + .012 * this.moonUp) * E * (1 - overcast);
    // Fog: a trace of haze always, more with the weather
    const wf = Math.min(1, this.wx.fog + this.wx.bank * 200); this.fog.uniforms.get('uBank').value = this.wx.bank > 2e-5 ? this.wx.bank : 0;
    const hazy = 1 / 62000 + this.wx.fog * this.wx.fog / 420 + this.wx.snow / 3800 + this.wx.rain / 9000; this.fog.uniforms.get('uDens').value = hazy;
    const fc = this.fog.uniforms.get('uFogC').value.copy(skyE).multiplyScalar(.31).lerp(new THREE.Color(1, 1.02, 1.05).multiplyScalar(grey * .31), clamp(overcast + wf)); const nk = night * E * (1 + 3 * overcast + 2 * this.wx.snow + 7 * wf); { const b = clamp(this.wx.bank * 250); fc.r += lerp(.0035, .0038, b) * nk; fc.g += lerp(.0045, .0042, b) * nk; fc.b += lerp(.008, .0045, b) * nk; }   // lamps under a fog bank make it grey, not blue this.fogColor = fc;
    { const k = (skyE.r + skyE.g + skyE.b) / 3 * .2 + (sunE.r + sunE.g + sunE.b) / 3 * block * .055, s = 1 + 1.5 * U.uSnow.value; U.uBounce.value.setRGB(k * s, k * s * 1.01, k * s * .97); }
    U.uNight.value = night; const on = smooth(3.5, -2.5, el); U.uLamp.value = Math.max(on, smooth(.35, .8, wf + this.wx.snow * .8)) * 34 * E; U.uSunDir.value.copy(this.sunLocal);
    this.fu.uSnowK.value = this.wx.snow; this.fu.uRainK.value = this.wx.rain; this.fall.visible = this.wx.snow > .02 || !this.drawn; this.rain.visible = this.wx.rain > .02 || !this.drawn; this.fu.uOff.value.addScaledVector(this.fu.uW.value, dt); this.fog.uniforms.get('uRain').value = this.wx.rain; U.uWet.value += (smooth(.05, .35, this.wx.rain) - U.uWet.value) * (1 - Math.exp(-dt * (this.wx.rain > .05 ? .5 : .06))); this.fu.uC.value.copy(fc).multiplyScalar(1.7).addScalar(.09 * night * E);
    { const f = this.fog.uniforms, o = this.sky3.out; f.get('sA').value = o.sA.value; f.get('sB').value = o.sB.value; f.get('uMix').value = o.uMix.value; f.get('uSunL').value.copy(this.sunLocal); f.get('uShade').value = .8 * smooth(4, 14, el) * (1 - smooth(.55, .85, cloud)); }
    // Light totals the water needs
    this.sunE = sunE.multiplyScalar(block); this.skyE = skyE.lerp(new THREE.Color(1, 1, 1.03).multiplyScalar(grey * .95), overcast); this.block = block; const ml = this.moon.intensity * Math.max(0, this.moonLocal.y) + this.fill.intensity * 2; this.skyE.r += ml * .6; this.skyE.g += ml * .8; this.skyE.b += ml;
  }
}
