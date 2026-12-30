// Real sky for the real date: sun, moon and stars where they are over the Straits (Three Geospatial's atmosphere model),
// plus a cloud layer, fog, rain and snow driven by the weather.
import * as THREE from 'three';
import { Effect, EffectAttribute } from 'postprocessing';
import { AerialPerspectiveEffect, PrecomputedTexturesGenerator, SkyLightProbe, SkyMaterial, StarsGeometry, StarsMaterial, SunDirectionalLight, getECIToECEFRotationMatrix, getMoonDirectionECI, getSunDirectionECI } from '@takram/three-atmosphere';
import { Ellipsoid, Geodetic, radians } from '@takram/three-geospatial';
import { ORIGIN, U, early, clamp, lerp, rng, smooth } from './util.js';

// Phones load the sky's tables ready-made (made once with PrecomputedTexturesGenerator on the grid in vite.config.js) instead of working them out: brightness on a log scale in steps of 1/100, stored as differences
async function bakedAir() {
  const r = await early('/sky/air.bin'); if (!r.ok) throw new Error('HTTP ' + r.status); const by = new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()); let at = 0;
  const half = new Uint16Array(4096); for (let i = 0; i < 4096; i++) half[i] = THREE.DataUtils.toHalfFloat(Math.max(0, 2 ** ((i - 2300) / 100) - 2 ** -23));
  const take = (w, h, d) => { const n = w * h * d, out = new Uint16Array(n * 4), v = new Int32Array(n), all = n * 4, row = w, page = w * h;
    for (let c = 0; c < 4; c++) { const o = at + c * n; for (let i = 0; i < n; i++) { const u = by[o + i] | by[o + i + all] << 8; v[i] = (u >>> 1) ^ -(u & 1); }
      for (let i = 0; i < n; i++) if (i % page >= row) v[i] += v[i - row]; for (let i = page; i < n; i++) v[i] += v[i - page];
      for (let i = 0; i < n; i++) out[i * 4 + c] = half[v[i]]; }
    at += all * 2; const t = d > 1 ? new THREE.Data3DTexture(out, w, h, d) : new THREE.DataTexture(out, w, h); t.format = THREE.RGBAFormat; t.type = THREE.HalfFloatType; t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping; t.needsUpdate = true; return t; };
  return { transmittanceTexture: take(256, 64, 1), irradianceTexture: take(64, 16, 1), scatteringTexture: take(256, 64, 16) };
}

class FogEffect extends Effect {   // haze, snow and fog between the camera and things; the horizon goes with them
  constructor(camera) {
    super('StraitsFog', `uniform vec3 uFogC; uniform vec3 uWB; uniform float uDens; uniform mat4 uInvP; uniform mat4 uInvV; uniform float uCamY;
      void mainImage(const in vec4 c, const in vec2 uv, const in float depth, out vec4 o) {
        vec4 v = uInvP * vec4(uv * 2. - 1., depth * 2. - 1., 1.); v.xyz /= v.w; vec3 dir = normalize((uInvV * vec4(normalize(v.xyz), 0.)).xyz);
        float far = step(.9999999, depth); float d = mix(length(v.xyz), 9e4, far);
        float H = 420.; float k = dir.y * d / H; float path = d * exp(-max(uCamY, 0.) / H) * (abs(k) < 1e-3 ? 1. : (1. - exp(-k)) / k);
        float f = 1. - exp(-path * uDens); vec3 s = mix(c.rgb, uFogC, clamp(f, 0., 1.)); if (!(s.r + s.g + s.b < 1e5)) s = uFogC; o = vec4(max(s, 0.) * uWB, c.a); }`,
      { attributes: EffectAttribute.DEPTH, uniforms: new Map([['uFogC', new THREE.Uniform(new THREE.Color())], ['uWB', new THREE.Uniform(new THREE.Vector3(1, 1, 1))], ['uDens', new THREE.Uniform(0)], ['uInvP', new THREE.Uniform(new THREE.Matrix4())], ['uInvV', new THREE.Uniform(new THREE.Matrix4())], ['uCamY', new THREE.Uniform(10)]]) });
    this.cam = camera;
  }
  update() { this.uniforms.get('uInvP').value.copy(this.cam.projectionMatrixInverse); this.uniforms.get('uInvV').value.copy(this.cam.matrixWorld); this.uniforms.get('uCamY').value = this.cam.position.y; }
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
    this.skyMat = new SkyMaterial(); this.skyMat.depthWrite = false; const sky = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.skyMat); sky.frustumCulled = false; sky.renderOrder = -10;
    this.aerial = new AerialPerspectiveEffect(camera, { correctGeometricError: false }); this.fog = new FogEffect(camera);
    scene.add(this.sun, this.sun.target, this.sky, this.moon, this.moon.target, this.fill, this.cloudFill, sky);
    this.sunDir = new THREE.Vector3(); this.moonDir = new THREE.Vector3(); this.sunLocal = new THREE.Vector3(0, 1, 0); this.moonLocal = new THREE.Vector3(0, 1, 0); this.eci = new THREE.Matrix4();
    this.wx = { cloud: .2, wind: 8, fog: 0, snow: 0, rain: 0 }; this.target = { ...this.wx }; this.exposure = 10; this.flash = 0;
    for (const o of [this.skyMat, this.sun, this.sky]) o.worldToECEFMatrix.copy(this.toECEF);
    this.aerial.uniforms.get('worldToECEFMatrix').value.copy(this.toECEF);
    this.clouds(); this.falling();
  }
  async load() {
    let t = window.__small ? await bakedAir().catch(e => console.warn('sky file', e)) : null;
    if (!t) { const gen = new PrecomputedTexturesGenerator(this.renderer, { higherOrderScattering: !window.__small }); await gen.update(); t = gen.textures; this.gen = gen; }
    Object.assign(this.skyMat, t); Object.assign(this.aerial, t); this.sun.transmittanceTexture = t.transmittanceTexture; this.sky.irradianceTexture = t.irradianceTexture; this.lut = t;
  }
  async starfield() {
    const t = this.lut, buf = await (await early('/sky/stars.bin')).arrayBuffer(); this.starMat = new StarsMaterial(); Object.assign(this.starMat, t); this.starMat.worldToECEFMatrix.copy(this.toECEF); this.starMat.pointSize = 1.4;
    this.stars = new THREE.Points(new StarsGeometry(buf), this.starMat); this.stars.frustumCulled = false; this.stars.renderOrder = -9; this.scene.add(this.stars);
  }
  clouds() {
    this.cu = { uTime: U.uTime, uCover: { value: .2 }, uSunL: { value: new THREE.Vector3(0, 1, 0) }, uSunC: { value: new THREE.Color() }, uAmb: { value: new THREE.Color() }, uTown: { value: 0 }, uAir: { value: 0 }, uWindV: { value: new THREE.Vector2(9, 3) } };
    const m = new THREE.ShaderMaterial({ uniforms: this.cu, side: THREE.BackSide, transparent: true, depthWrite: false, depthTest: true, toneMapped: false,
      vertexShader: 'varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * viewMatrix * vec4(position * 60000. + vec3(cameraPosition.x, 0., cameraPosition.z), 1.); gl_Position = p.xyww; gl_Position.z = p.w * .999999; }',
      fragmentShader: `uniform float uTime,uCover,uTown,uAir; uniform vec3 uSunL,uSunC,uAmb; uniform vec2 uWindV; varying vec3 vD;
        float h(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*f*(f*(f*6.-15.)+10.); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
        const mat2 R = mat2(.8,.6,-.6,.8);
        float fbm(vec2 p, int o){ float a = .5, s = 0.; for (int i = 0; i < 6; i++) { if (i >= o) break; s += a * n(p); p = R * p * 2.03 + 11.7; a *= .5; } return s; }
        float dens(vec2 p, int o){ vec2 w = vec2(fbm(p * .7 + 3.1, 2), fbm(p * .7 + 9.7, 2)); float big = fbm(p + w * 1.1, o); return big; }
        void main(){ vec3 d = normalize(vD); float up = max(d.y, 0.); float t = 1500. / (up + .035); vec2 p = (cameraPosition.xz + d.xz * t + uWindV * uTime) / 5200.;
          int o = up > .12 ? 6 : 4; float b = dens(p, o); float th = mix(.74, .2, uCover); float a = smoothstep(th, th + mix(.16, .24, uCover), b);
          vec2 sd = normalize(uSunL.xz + 1e-4) * .085; float b2 = dens(p + sd * (1. - .6 * uSunL.y), 4); float shade = clamp(.5 + (b - b2) * 3.4, 0., 1.);
          float mu = dot(d, uSunL); float thick = smoothstep(th, th + .5, b); float silver = pow(max(mu, 0.), 10.) * (1. - thick) * 1.6 + pow(max(mu,0.), 60.) * (1.-thick) * 3.;
          vec3 c = uAmb * mix(1.18, .62, thick) + uSunC * (shade * mix(.34, .06, uCover * uCover) * mix(1., .45, thick) + silver * .2);
          c += vec3(1., .55, .25) * uTown * exp(-up * 9.) * .5;
          float hz = smoothstep(-.004, .05, d.y); a *= hz * mix(.93, .985, uCover); a = max(a, smoothstep(.75, 1., uCover) * .97 * smoothstep(-.02, .01, d.y));
          vec3 air = vec3(.32,.46,.85) * uAir * (1. + 1.4 * exp(-up * 6.)) + vec3(1., .6, .3) * uTown * exp(-up * 14.) * .35;
          gl_FragColor = vec4(c * a + air * (1. - a), a); }`, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), m); this.dome.frustumCulled = false; this.dome.renderOrder = -8; this.scene.add(this.dome);
  }
  falling() {   // rain and snow in a box that travels with the camera
    const N = 42000, r = rng(3), p = new Float32Array(N * 3), g = new THREE.BufferGeometry(); for (let i = 0; i < N * 3; i++) p[i] = r(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    this.fu = { uTime: U.uTime, uSnowK: { value: 0 }, uRainK: { value: 0 }, uC: { value: new THREE.Color() }, uW: { value: new THREE.Vector2() }, uH: { value: 900 }, uS: { value: 900 } };
    this.fall = new THREE.Points(g, new THREE.ShaderMaterial({ uniforms: this.fu, transparent: true, depthWrite: false, toneMapped: false,
      vertexShader: `uniform float uTime,uSnowK,uRainK,uH,uS; uniform vec2 uW; varying float vA; varying float vR; void main(){ float rain = step(uSnowK, uRainK); float sp = mix(2.2 + position.x, 16., rain); vec3 q = position * 64.; q.y -= uTime * sp; q.xz += uW * uTime * mix(1., .5, rain) + (1.-rain) * vec2(sin(uTime + position.y * 40.), cos(uTime * .8 + position.x * 30.)) * .7;
        q = mod(q - cameraPosition, 64.) - 32. + cameraPosition; vec4 v = viewMatrix * vec4(q, 1.); gl_Position = projectionMatrix * v; float d = -v.z; vR = rain; vA = step(position.z, max(uSnowK, uRainK * .7)) * smoothstep(32., 18., d) * smoothstep(.6, 3., d); if (q.y < 0.) vA = 0.; gl_PointSize = clamp(uH * mix(.12, .62, rain) / d, 1.5, uS * mix(.02, .075, rain)); }`,
      fragmentShader: `uniform vec3 uC; varying float vA; varying float vR; void main(){ vec2 q = gl_PointCoord * 2. - 1.; float a = mix(1. - smoothstep(.3, 1., length(q)), (1. - smoothstep(.02, .07, abs(q.x))) * (1. - abs(q.y)) * .5, vR); gl_FragColor = vec4(uC, a * vA * .8); if (gl_FragColor.a < .01) discard; }` }));
    this.fall.frustumCulled = false; const sz = new THREE.Vector2(); this.fall.onBeforeRender = (r, s, c) => { const t = r.getRenderTarget(), h = t ? t.height : r.getDrawingBufferSize(sz).y; this.fu.uS.value = h; this.fu.uH.value = h * c.projectionMatrix.elements[5] / 2; };   // the same size on any screen
    this.fall.renderOrder = 30; this.fall.layers.set(1); this.scene.add(this.fall);
  }
  setWeather(w, now) { Object.assign(this.target, w); if (now) Object.assign(this.wx, this.target); }
  update(date, dt, focus, radius) {
    for (const k in this.target) this.wx[k] = lerp(this.wx[k], this.target[k], 1 - Math.exp(-dt * 1.4));
    getECIToECEFRotationMatrix(date, this.eci); getSunDirectionECI(date, this.sunDir).applyMatrix4(this.eci); getMoonDirectionECI(date, this.moonDir).applyMatrix4(this.eci);
    this.sunLocal.copy(this.sunDir).applyMatrix4(this.fromECEF).normalize(); this.moonLocal.copy(this.moonDir).applyMatrix4(this.fromECEF).normalize();
    for (const o of [this.skyMat, this.sun, this.sky, this.aerial]) o.sunDirection.copy(this.sunDir); this.skyMat.moonDirection.copy(this.moonDir); this.aerial.moonDirection.copy(this.moonDir);
    if (this.stars) { this.starMat.sunDirection.copy(this.sunDir); this.stars.setRotationFromMatrix(new THREE.Matrix4().multiplyMatrices(this.fromECEF, this.eci)); }
    const el = Math.asin(clamp(this.sunLocal.y, -1, 1)) * 180 / Math.PI, { cloud } = this.wx, block = 1 - .96 * smooth(.45, .98, cloud) , night = 1 - smooth(-9, -1.5, el);
    this.el = el; this.night = night;
    // Exposure follows the light like an eye: ×1 by day, opening up through dusk
    this.exposure = lerp(lerp(8.4, 30, smooth(4, -4, el)), 62, smooth(-4, -11, el)) * lerp(1, 1.35, cloud * (1 - night)) * (1 + .32 * U.uSnow.value * cloud * (1 - night));   // a snowy day is a bright one
    this.renderer.toneMappingExposure = this.exposure; const E = 1 / this.exposure;
    // Shadows cover what the camera is looking at, snapped so their edges don't crawl
    const s = clamp(radius * .9, 160, 2600), sc = this.sun.shadow.camera; if (Math.abs(sc.right - s) > s * .06) { sc.left = sc.bottom = -s; sc.right = sc.top = s; sc.updateProjectionMatrix(); this.sun.shadow.normalBias = s / 900; }
    const tx = s * 2 / 4096 * 8; this.sun.target.position.set(Math.round(focus.x / tx) * tx, 0, Math.round(focus.z / tx) * tx); this.sun.target.updateMatrixWorld();
    this.sun.update(); this.sky.update(); { const k = (smooth(1, 14, el) * .9 + .1) * (1 - .42 * smooth(.45, 1, cloud)); this.fog.uniforms.get('uWB').value.set(lerp(1, .88, k), 1, lerp(1, 1.13, k)); }   // a camera's white balance takes the yellow off daylight, less so at sunset
    this.sunUp = el > -1.2; this.sun.intensity = this.sunUp ? block : 0;   // both lights always stay on, if only at nothing: switching one off or on has every shader built anew, a long freeze
    const irr = this.sky.sh.coefficients[0], skyE = new THREE.Color(irr.x, irr.y, irr.z).multiplyScalar(.886227), sunE = this.sun.color.clone().multiplyScalar(this.sunUp ? Math.max(0, this.sunLocal.y) : 0);
    const grey = (skyE.r + skyE.g + skyE.b) / 3 + (sunE.r + sunE.g + sunE.b) / 3 * .55, overcast = smooth(.45, 1, cloud);
    this.sky.intensity = lerp(1, .35, overcast); this.cloudFill.intensity = overcast * grey * .62; this.cloudFill.color.setRGB(.93, .97, 1.05);
    const illum = (1 - this.sunLocal.dot(this.moonLocal)) / 2; this.moonUp = smooth(0, .15, this.moonLocal.y) * illum;
    this.moon.position.copy(this.moonLocal).multiplyScalar(3000).add(this.sun.target.position); this.moon.target.position.copy(this.sun.target.position); this.moon.target.updateMatrixWorld(); this.moon.intensity = night * this.moonUp * block * .55 * E;
    this.fill.intensity = night * lerp(.10, .2, this.moonUp) * E;
    if (this.stars) { this.starMat.intensity = 26 * night * (1 - .5 * this.moonUp); this.starMat.intensity *= 1 - smooth(.3, .8, cloud); this.stars.visible = night > .05 && cloud < .78; }
    const amb = skyE.clone().multiplyScalar(.30 * .9).lerp(new THREE.Color(1, 1, 1).multiplyScalar(grey * .30), overcast); amb.r += night * .010 * E * (.3 + cloud); amb.g += night * .012 * E * (.3 + cloud); amb.b += night * .018 * E * (.3 + cloud);
    this.cu.uAmb.value.copy(amb); this.cu.uSunC.value.copy(this.sun.color).multiplyScalar(this.sunUp ? 1 : 0); if (!this.sunUp && el > -7) { this.cu.uSunC.value.setRGB(1, .35, .2).multiplyScalar(smooth(-7, -1, el) * skyE.b * 1.2); }
    this.cu.uSunL.value.copy(this.sunLocal); this.cu.uCover.value = cloud; this.cu.uTown.value = night * .05 * E; this.cu.uAir.value = night * (.002 + .012 * this.moonUp) * E * (1 - overcast);
    // Fog: a trace of haze always, more with the weather
    const hazy = 1 / 420000 + this.wx.fog * this.wx.fog / 420 + this.wx.snow / 3800 + this.wx.rain / 9000; this.fog.uniforms.get('uDens').value = hazy;
    const fc = this.fog.uniforms.get('uFogC').value.copy(skyE).multiplyScalar(.31).lerp(new THREE.Color(1, 1.02, 1.05).multiplyScalar(grey * .31), clamp(overcast + this.wx.fog)); const nk = night * E * (1 + 3 * overcast + 2 * this.wx.snow + 7 * this.wx.fog); fc.r += .0035 * nk; fc.g += .0045 * nk; fc.b += .008 * nk; this.fogColor = fc;
    { const k = (skyE.r + skyE.g + skyE.b) / 3 * .2 + (sunE.r + sunE.g + sunE.b) / 3 * block * .055, s = 1 + 1.5 * U.uSnow.value; U.uBounce.value.setRGB(k * s, k * s * 1.01, k * s * .97); }
    U.uNight.value = night; const on = smooth(3.5, -2.5, el); U.uLamp.value = Math.max(on, smooth(.35, .8, this.wx.fog + this.wx.snow * .8)) * 34 * E; U.uSunDir.value.copy(this.sunLocal);
    this.fu.uSnowK.value = this.wx.snow; this.fu.uRainK.value = this.wx.rain; this.fall.visible = this.wx.snow + this.wx.rain > .02; this.fu.uC.value.copy(fc).multiplyScalar(1.7).addScalar(.09 * night * E);
    // Light totals the water needs
    this.sunE = sunE.multiplyScalar(block); this.skyE = skyE.lerp(new THREE.Color(1, 1, 1.03).multiplyScalar(grey * .95), overcast); this.block = block; const ml = this.moon.intensity * Math.max(0, this.moonLocal.y) + this.fill.intensity * 2; this.skyE.r += ml * .6; this.skyE.g += ml * .8; this.skyE.b += ml;
  }
}
