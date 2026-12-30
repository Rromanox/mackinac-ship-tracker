import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BloomEffect, BrightnessContrastEffect, Effect, EffectComposer, EffectPass, HueSaturationEffect, RenderPass, VignetteEffect } from 'postprocessing';
import { DitheringEffect } from '@takram/three-geospatial-effects';
import { Environment } from './env.js'; import { Water } from './water.js'; import { Land } from './land.js';
import { buildBridge, deckY, WAY, TOWER } from './bridge.js'; import { Ship, FLEET, identify, key } from './ships.js';
import { touch } from './touch.js'; import { tape } from './tape.js';
import { AXIS, KN, LPR, MI, U, clamp, early, lerp, smooth, toWorld } from './util.js';

const $ = s => document.querySelector(s), Q = new URLSearchParams(location.search), TZ = 'America/Detroit', esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const phone = matchMedia('(max-width: 768px)').matches, calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const TIERS = { high: { dpr: 1.75, refl: 1280, ms: 4 }, balanced: { dpr: 1.25, refl: 896, ms: 4 }, fast: { dpr: 1, refl: 512, ms: 0 }, pocket: { dpr: 1.5, refl: 512, ms: 2 } };
// Phones and tablets get smaller pictures and shadows: Safari on an iPhone stops giving out 3D once a page has used too much memory
const small = !!window.__small, store = (k, v) => { try { return v === undefined ? sessionStorage.getItem(k) : sessionStorage.setItem(k, v); } catch { return null; } };
let tier = Q.get('quality') in TIERS ? Q.get('quality') : store('light3d') ? 'fast' : small ? 'pocket' : 'high';
const at = (u, v, y) => new THREE.Vector3(u * Math.sin(AXIS) + v * Math.cos(AXIS), y, -(u * Math.cos(AXIS) - v * Math.sin(AXIS)));   // along the bridge, across it, up

// ── Renderer ──
let canvas = $('#scene'), renderer;
const pause = ms => new Promise(r => setTimeout(r, ms));
function sorry(why) {   // plain words, a way on, and the reason in small print
  const b = $('#load'); b.classList.remove('gone'); b.classList.add('bad');
  b.querySelector('p').innerHTML = `The 3D view couldn’t start on this ${small ? 'phone' : 'browser'}. ${small ? 'Close the browser completely, open it again and try once more.' : 'Try again, or restart the browser.'}<br><button id="again">Try again</button> <a href="/passages">Watch the live camera</a><small>Reason: ${esc(why)}</small>`;
  $('#again').onclick = () => location.reload();
}
// Safari can refuse a graphics context, or hand over a dead one, for a moment: ask again on a fresh canvas, more modestly each time
async function openGraphics() {
  const base = { alpha: true, depth: false, stencil: false, antialias: false, premultipliedAlpha: true }, asks = [{ ...base, powerPreference: 'high-performance' }, base, base, undefined]; let why = 'no graphics context';
  for (let i = 0; i < asks.length; i++) {
    if (i) { await pause([0, 300, 1200, 2500][i]); const c = canvas.cloneNode(false); canvas.replaceWith(c); canvas = c; }
    const note = e => { if (e.statusMessage) why = e.statusMessage; }; canvas.addEventListener('webglcontextcreationerror', note);
    try { const gl = canvas.getContext('webgl2', asks[i]); if (gl && !gl.isContextLost()) return new THREE.WebGLRenderer({ canvas, context: gl, antialias: false, stencil: false, depth: false }); if (gl) why = 'the graphics context was already lost'; } catch (e) { why = e.message; }
  }
  sorry(why); throw new Error('3D could not start: ' + why);
}
renderer = await openGraphics();
// If the graphics are taken away later (low memory, or a long time in the background), start over once in the lightest setting
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault(); renderer.setAnimationLoop(null); const again = () => { const last = +store('lost3d') || 0; store('lost3d', Date.now()); if (Date.now() - last < 60000) return sorry('the graphics were taken away by the browser'); store('light3d', 1); location.reload(); };
  if (document.hidden) document.addEventListener('visibilitychange', () => document.hidden || again(), { once: true }); else setTimeout(again, 400);
});
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.toneMapping = THREE.NoToneMapping; renderer.info.autoReset = false;
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(38, 1, 2, 9e4); camera.layers.enable(1);
const controls = new OrbitControls(camera, canvas); Object.assign(controls, { enableDamping: true, dampingFactor: .07, maxPolarAngle: 1.555, minDistance: 40, maxDistance: 26000, zoomSpeed: .8, rotateSpeed: .55 });
const env = new Environment(renderer, scene, camera); if (small) env.sun.shadow.mapSize.set(2048, 2048);
const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: TIERS[tier].ms });
composer.addPass(new RenderPass(scene, camera)); composer.addPass(new EffectPass(camera, env.aerial, env.fog));
class Floor extends Effect { constructor(space) { super('Floor', 'void mainImage(const in vec4 c, const in vec2 uv, out vec4 o){ o = vec4(max(vec3(0.), c.rgb), c.a); }'); this.inputColorSpace = space; } }   // contrast can push a colour below zero; caught here before it is decoded, or deep blue water seen from high up breaks into black
// Two ways to fit the light into a picture. By day a neutral curve, which keeps paint its own colour as the Freighter Cam sees it; a film curve from sunset on, which holds the glow and the detail in the dark
class Tone extends Effect { constructor() { super('Tone', `#include <tonemapping_pars_fragment>
  uniform float uDay, uGain; void mainImage(const in vec4 c, const in vec2 uv, out vec4 o){ vec3 a = AgXToneMapping(c.rgb), n = NeutralToneMapping(c.rgb * uGain); o = vec4(mix(a, n, uDay), c.a); }`, { uniforms: new Map([['uDay', new THREE.Uniform(1)], ['uGain', new THREE.Uniform(.4)]]) }); }
  set day(k) { this.uniforms.get('uDay').value = k; } set gain(k) { this.uniforms.get('uGain').value = k; } }
const contrast = new BrightnessContrastEffect({ contrast: .07, brightness: 0 }), colour = new HueSaturationEffect({ saturation: .08 }), tone = new Tone(), bloom = new BloomEffect({ mipmapBlur: true, intensity: .7, luminanceThreshold: 1, luminanceSmoothing: .3, radius: .72 }); composer.addPass(new EffectPass(camera, bloom, tone, contrast, new Floor(THREE.SRGBColorSpace), colour, new Floor(THREE.LinearSRGBColorSpace), new VignetteEffect({ darkness: .32, offset: .28 }), new DitheringEffect()));
let land, water, bridge, facts = new Map();
// The picture and everything placed on it are measured from the picture itself: the window's own size changes when a phone zooms the page
let vw = innerWidth, vh = innerHeight;
function size() { const w = vw = canvas.clientWidth || innerWidth, h = vh = canvas.clientHeight || innerHeight; renderer.setPixelRatio(Math.min(devicePixelRatio, TIERS[tier].dpr)); LPR.value = renderer.getPixelRatio(); renderer.setSize(w, h, false); composer.setSize(w, h, false); camera.aspect = w / h; fit(); }
const wide = f => { const a = vw / vh; return a >= 1.5 ? f : Math.min(82, 2 * Math.atan(Math.tan(f * Math.PI / 360) * 1.5 / Math.max(a, .62)) * 180 / Math.PI); };
let baseFov = 38; function fit() { camera.fov = wide(baseFov); camera.updateProjectionMatrix(); }
addEventListener('resize', size); new ResizeObserver(() => { if (canvas.clientWidth !== vw || canvas.clientHeight !== vh) size(); }).observe(canvas);

// ── Clock: what time the sky shows, and what time the ships are at ──
const state = { mode: 'live', sky: null, wx: 'live', liveWx: null, sel: null, replay: null, past: null, view: null };   // mode: live, replay (one pass) or past (every ship, at the time on the slider)
const parts = d => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(d).map(p => [p.type, +p.value]));
const minutes = d => { const p = parts(d); return p.hour * 60 + p.minute; }, atMinute = (d, m) => new Date(+d + (m - minutes(d)) * 60000);
const clock = d => d.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }), day = d => d.toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric' });
const baseTime = () => state.mode === 'replay' ? new Date(state.replay.t) : state.mode === 'past' ? new Date(state.past.t) : new Date(), skyTime = () => state.sky == null ? baseTime() : atMinute(baseTime(), state.sky);

// ── Weather ──
const WX = { clear: { cloud: .08, wind: 7, fog: 0, snow: 0, rain: 0 }, cloudy: { cloud: .62, wind: 13, fog: 0, snow: 0, rain: 0 }, overcast: { cloud: 1, wind: 15, fog: .06, snow: 0, rain: 0 }, storm: { cloud: 1, wind: 36, fog: .14, snow: 0, rain: 1 }, snow: { cloud: 1, wind: 17, fog: .12, snow: .8, rain: 0, ground: 1 }, fog: { cloud: .9, wind: 4, fog: .85, snow: 0, rain: 0 } };
function fromText(t, wind) { t = (t || '').toLowerCase(); const w = { ...WX.clear, cloud: /overcast/.test(t) ? 1 : /broken/.test(t) ? .7 : /scattered/.test(t) ? .45 : /few/.test(t) ? .22 : .05 }; if (/snow|sleet/.test(t)) Object.assign(w, WX.snow, { snow: /light/.test(t) ? .4 : .9 }); else if (/rain|drizzle|thunder/.test(t)) Object.assign(w, WX.storm, { rain: /light|drizzle/.test(t) ? .4 : .9, fog: .1 }); else if (/mist|haze|smoke/.test(t)) Object.assign(w, { cloud: .8, fog: .3 }); else if (/fog/.test(t)) Object.assign(w, WX.fog); w.wind = wind ?? w.wind; return w; }
function fromMeteo(c) { const k = c.weather_code, w = { cloud: c.cloud_cover / 100, wind: c.wind_speed_10m, dir: c.wind_direction_10m, fog: k === 45 || k === 48 ? .7 : clamp((9000 - c.visibility) / 14000, 0, .5), snow: 0, rain: 0, ground: clamp((c.snow_depth || 0) / .06) }; if ((k >= 71 && k <= 77) || k === 85 || k === 86) w.snow = [71, 77, 85].includes(k) ? .4 : .85; if ((k >= 51 && k <= 67) || (k >= 80 && k <= 82) || k >= 95) w.rain = [51, 53, 56, 61, 80].includes(k) ? .4 : .9; return w; }
const CODES = [[0, 'Clear'], [1, 'Mostly clear'], [2, 'Partly cloudy'], [3, 'Overcast'], [48, 'Fog'], [55, 'Drizzle'], [57, 'Freezing drizzle'], [61, 'Light rain'], [63, 'Rain'], [65, 'Heavy rain'], [67, 'Freezing rain'], [71, 'Light snow'], [73, 'Snow'], [75, 'Heavy snow'], [77, 'Snow grains'], [82, 'Rain showers'], [86, 'Snow showers'], [99, 'Thunderstorm']], FROM = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
let ground = 0;
function weather(now) { let w; if (state.wx !== 'live') w = WX[state.wx]; else if (state.mode === 'replay') { const p = state.replay.pass.weather; w = p ? fromText(p.desc, p.windMph) : WX.cloudy; } else if (state.mode === 'past') w = pastSky(); else w = state.liveWx ? fromMeteo(state.liveWx) : WX.cloudy;
  const { ground: g = 0, dir, ...rest } = w; ground = g; if (dir != null) { const a = (dir + 180) * Math.PI / 180; water?.u.uDir.value.set(Math.sin(a), -Math.cos(a)); } env.setWeather(rest, now); if (now) U.uSnow.value = ground; status(); }
// The big figures at the top right, as on the home page: the weather now, or, in a replay, the weather saved with that pass
function status() {
  const then = state.mode === 'past', p = state.mode === 'replay' ? state.replay.pass.weather : then && !hourAt(state.past.t) ? passNear(state.past.t)?.weather : null, c = then ? hourAt(state.past.t) : state.liveWx, box = $('#wxbig'), sky = state.wx === 'live' ? '' : $('#wx').selectedOptions[0].text;
  const w = state.mode === 'replay' || then && !c ? p && { t: p.tempF, sky: p.desc ? p.desc[0].toUpperCase() + p.desc.slice(1) : '', mph: p.windMph, gust: p.gustMph } : c && { t: c.temperature_2m, sky: CODES.find(k => c.weather_code <= k[0])?.[1] || '', mph: c.wind_speed_10m, gust: c.wind_gusts_10m, from: FROM[Math.round(c.wind_direction_10m / 45) % 8] };
  box.hidden = !w || w.t == null; if (box.hidden) return; const t = Math.round(w.t), mph = Math.round(w.mph || 0), gust = Math.round(w.gust || 0), chill = t <= 50 && mph >= 4 ? Math.round(35.74 + .6215 * t - 35.75 * mph ** .16 + .4275 * t * mph ** .16) : t;
  $('#wb-when').textContent = state.mode === 'replay' ? 'When she passed' : then ? 'At the bridge then' : 'At the bridge now'; $('#wb-temp').textContent = Units.deg(t) + '°'; $('#wb-sky').textContent = w.sky; $('#wb-wind').textContent = mph < 2 ? 'No wind' : `Wind ${Units.wind(mph)} ${Units.windSign}${w.from ? ' from the ' + w.from : ''}`;
  $('#wb-feel').textContent = sky ? `Picture set to ${sky.toLowerCase()}` : [chill <= t - 3 ? `Feels like ${Units.deg(chill)}°` : '', gust >= mph + 8 ? `gusts to ${Units.wind(gust)}` : ''].filter(Boolean).join(', ').replace(/^g/, 'G');
}

// ── Cameras ──
const VIEWS = {
  cam: { label: 'Freighter Cam', look: () => ({ p: new THREE.Vector3(-24, Math.max(3, land.height(-24, 3137)) + 9.1, 3137), at: new THREE.Vector3(-34, 88, 0) }), fov: 8.6 },
  bridge: { label: 'Bridge', p: () => at(-1230, 520, 64), t: () => at(-240, 0, 66), fov: 44 },
  lane: { label: 'Shipping lane', look: () => ({ p: at(-330, 560, 9), at: at(40, 0, 74) }), fov: 52 },
  tower: { label: 'Tower top', p: () => at(-TOWER - 150, -58, 205), t: () => at(60, 6, 62), fov: 46 },
  drive: { label: 'Drive across', look: () => { const u = driveU(); return { p: deckPoint(u, 2.3, 2.6), at: deckPoint(u + 60, 2.3, 3.4) }; }, fov: 58, moving: true },
  town: { label: 'Mackinaw City', p: () => camera.aspect < .8 ? new THREE.Vector3(172, 150, 3830) : new THREE.Vector3(115, 92, 3560), t: () => new THREE.Vector3(camera.aspect < .8 ? -28 : -45, 12, 3060), fov: 46 },
  toll: { label: 'Toll plaza', p: () => new THREE.Vector3(258, 46, -3528), t: () => new THREE.Vector3(338, 4, -3668), fov: 46 },
  straits: { label: 'The Straits', p: () => new THREE.Vector3(-7200, 4300, 8200), t: () => new THREE.Vector3(1300, 0, -700), fov: 40 }
};
let drive = 0; const _m = new THREE.Matrix4().makeRotationY(-AXIS); const deckPoint = (u, x, dy) => WAY.on(u, x, dy).applyMatrix4(_m), driveU = () => -3100 + drive % 6720;   // from the city shore, over the bridge and the causeway, to the toll plaza
let flight = null, look = null, follow = null;   // look: standing somewhere and looking around; follow: orbiting a moving ship
function fly(p, t, fov, ms = 2600) { const d = camera.position.distanceTo(p); look = null; controls.enabled = false; flight = { p0: camera.position.clone(), t0: controls.target.clone(), f0: baseFov, p, t, f: fov, k: 0, ms: calm || !ready ? 1 : clamp(ms + d * .12, 1800, 4600), up: Math.min(900, d * .13) }; }
function view(name) { const v = VIEWS[name]; if (!v) return; state.view = name; follow = null; mark();
  if (v.look) { const s = v.look(); fly(s.p, s.at, v.fov); flight.done = () => { look = { src: v.look, yaw: 0, pitch: 0, fov: v.fov, moving: v.moving }; if (name === 'drive') drive = 0; }; } else fly(v.p(), v.t(), v.fov); }
function followShip(s, close = true) { state.view = null; mark(); const g = s.g.position, L = s.id.L, h = s.hdg, side = new THREE.Vector3(Math.cos(h), 0, Math.sin(h)), fwd = new THREE.Vector3(Math.sin(h), 0, -Math.cos(h)); const r = clamp(L * 1.15, 60, 420), sun = U.uSunDir.value, across = q => q.x * Math.cos(AXIS) + q.z * Math.sin(AXIS);
  // Of the four corners, take the one in the sun, over open water, with no bridge in the way; her bow side when equal
  const spots = [[.75, .8], [.75, -.8], [-.7, .85], [-.7, -.85]].map(([f, k]) => { const q = g.clone().addScaledVector(fwd, r * f).addScaledVector(side, r * k), d = q.clone().sub(g).setY(0).normalize(), a = across(g), b = across(q); return { q, s: (sun.y > .02 ? (d.x * sun.x + d.z * sun.z) / Math.hypot(sun.x, sun.z, .01) : 0) + (f > 0 ? .45 : 0) - (land.height(q.x, q.z) > 0 ? 3 : 0) - (a * b < 0 || Math.abs(b) < 45 ? 2.5 : 0) }; }).sort((a, b) => b.s - a.s);
  const p = spots[0].q; p.y = clamp(L * .2, 14, 62); if (land.height(p.x, p.z) > 0) p.y += land.height(p.x, p.z) + 30; fly(p, g.clone().setY(clamp(L * .035, 3, 12)), 40); follow = s; flight.ship = s; flight.g0 = g.clone(); }
function shipBridge(s) { state.view = null; mark(); const src = () => { const o = s.g, u = o.userData, f = new THREE.Vector3(u.bridgeX + (s.id.type === 'classic' ? 6 : 8), u.by + 1.5, 0); o.updateMatrixWorld(); return { p: o.localToWorld(f.clone()), at: o.localToWorld(f.clone().add(new THREE.Vector3(200, -9, 0))) }; }; const a = src(); fly(a.p, a.at, 56); follow = null; flight.done = () => { look = { src, yaw: 0, pitch: 0, fov: 56, moving: true }; }; }
const fingers = new Set(); canvas.addEventListener('pointerdown', e => fingers.add(e.pointerId)); for (const n of ['pointerup', 'pointercancel']) canvas.addEventListener(n, e => setTimeout(() => fingers.delete(e.pointerId)));
let drag = null; canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY }; if (look && e.pointerType !== 'touch') canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', e => { if (!drag || !look || !e.buttons || e.pointerType === 'touch') return; const k = camera.fov / vh * Math.PI / 180; look.yaw += (e.clientX - drag.x) * k; look.pitch = clamp(look.pitch + (e.clientY - drag.y) * k, -.7, .8); drag.x = e.clientX; drag.y = e.clientY; });
canvas.addEventListener('pointerup', e => { if (drag && fingers.size < 2 && !onTag(e) && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < (e.pointerType === 'touch' ? 9 : 5)) pick(e); drag = null; });
canvas.addEventListener('wheel', e => { if (look) { e.preventDefault(); baseFov = look.fov = clamp(look.fov * (1 + e.deltaY * .0009), 4, 70); fit(); } }, { passive: false });
controls.addEventListener('start', () => { if (state.view && !look) { state.view = null; mark(); } });
const onTag = e => e.pointerType === 'touch' && !!document.elementFromPoint(e.clientX, e.clientY)?.closest('#tags *');   // names answer for themselves
const ray = new THREE.Raycaster(), hull = (x, y) => { ray.setFromCamera(new THREE.Vector2(x / vw * 2 - 1, 1 - y / vh * 2), camera); return ray.intersectObjects(active().map(s => s.g.userData.hit), false)[0]; }; function pick(e) { const h = hull(e.clientX, e.clientY); if (h) select(h.object.userData.ship); }
const hands = touch({ canvas, camera, controls, calm, dims: () => ({ w: vw, h: vh }), ground: (x, z) => land.height(x, z), shipAt: (x, y) => hull(x, y)?.point, look: () => look, follow: () => follow, flying: () => !!flight,
  zoomLook: k => { baseFov = look.fov = clamp(look.fov * k, 4, 70); fit(); },
  begin(stop) { if (stop) { if (baseFov < 30) { baseFov = 34; fit(); } flight = null; controls.enabled = true; if (follow) followAt.copy(follow.g.position); } if (!look && state.view) { state.view = null; mark(); } $('#hint').hidden = true; } });   // a finger takes over even while the camera is still on its way
function moveCamera(dt) {
  hands.step(dt);
  if (flight) { const f = flight; f.k = Math.min(1, f.k + dt * 1000 / f.ms); const e = f.k * f.k * f.k * (f.k * (f.k * 6 - 15) + 10); const off = f.ship ? f.ship.g.position.clone().sub(f.g0) : new THREE.Vector3(); camera.position.lerpVectors(f.p0, f.p.clone().add(off), e); camera.position.y += Math.sin(e * Math.PI) * f.up; controls.target.lerpVectors(f.t0, f.t.clone().add(off), e); baseFov = lerp(f.f0, f.f, e); fit(); camera.lookAt(controls.target);
    if (f.k >= 1) { const d = f.done; if (f.ship) followAt.copy(f.ship.g.position); flight = null; controls.enabled = !d; d?.(); } }
  else if (look) { if (state.view === 'drive') drive += dt * 20; const s = look.src(); camera.position.copy(s.p); const d = s.at.clone().sub(s.p), r = d.length(), a = Math.atan2(d.x, -d.z) - look.yaw, b = clamp(Math.asin(d.y / r) + look.pitch, -1.4, 1.4); controls.target.copy(s.p).add(new THREE.Vector3(Math.sin(a) * Math.cos(b), Math.sin(b), -Math.cos(a) * Math.cos(b)).multiplyScalar(r)); camera.lookAt(controls.target); }
  else { if (follow) { const d = follow.g.position.clone().sub(followAt); d.y = 0; camera.position.add(d); controls.target.add(d); followAt.copy(follow.g.position); } controls.update(); const lo = Math.max(1.6, land.height(camera.position.x, camera.position.z) + 3); if (camera.position.y < lo) { camera.position.y = lo; camera.lookAt(controls.target); } }
  const h = camera.position.y; camera.near = look ? 1 : clamp(h * .02, 1.2, 20); camera.updateProjectionMatrix(); }
const followAt = new THREE.Vector3();

// ── Live ships ──
const ships = new Map(); let feed = [], feedAt = 0, feedErr = false; const active = () => state.mode === 'replay' ? [state.replay.ship] : state.mode === 'past' ? pastShips() : [...ships.values()];
async function poll() { try { const r = await early('/api/map/ships', { cache: 'no-store' }); if (!r.ok) throw 0; const now = Date.now(); feed = (await r.json()).ships; feedAt = now; feedErr = false; const seen = new Set();
    for (const o of feed) { const p = toWorld(o.lat, o.lon); if (!land.inside(p.x, p.z)) continue; seen.add(o.mmsi); let s = ships.get(o.mmsi); if (s && s.name !== (o.name || 'Unknown ship')) { drop(o.mmsi); s = null; } if (!s) { s = new Ship(o, facts, scene); ships.set(o.mmsi, s); s.g.visible = state.mode === 'live'; } s.report(o, now); }
    for (const k of [...ships.keys()]) if (!seen.has(k)) drop(k); } catch { feedErr = true; } if (state.mode === 'live') list(); }
function drop(k) { const s = ships.get(k); if (state.sel === s) select(null); if (follow === s) follow = null; s.dispose(); ships.delete(k); }
const range = o => { const p = toWorld(o.lat, o.lon); return Math.hypot(p.x, p.z) / MI; }, bear = o => { const p = toWorld(o.lat, o.lon); return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((Math.atan2(p.x, -p.z) * 180 / Math.PI + 360) % 360) / 45) % 8]; };

// ── Replays of real passes ──
const readPasses = j => (j?.passes || []).filter(p => p.name && p.name !== 'Unknown').slice(0, 60);
let passes = [], LANE = null, tab = 'live';
function lane() { const pts = [[-15000, 1500], [-9000, 700], [-3500, 60], [0, 0], [2600, 120], [5200, 1150], [8000, 2350], [10500, 3100], [15000, 3600]].map(([x, n]) => new THREE.Vector3(x, 0, -n)); const c = new THREE.CatmullRomCurve3(pts, false, 'centripetal'); c.arcLengthDivisions = 600; let best = 0, bd = 1e9; for (let i = 0; i <= 3000; i++) { const p = c.getPointAt(i / 3000); const d = Math.hypot(p.x, p.z); if (d < bd) { bd = d; best = i / 3000; } } LANE = { c, L: c.getLength(), s0: best * c.getLength() }; }
// A pass whose ship was recorded going under the bridge replays her real track; the others follow the usual lane
let crossings = [], recording = false;
const crossing = p => crossings.filter(c => key(c.name) === key(p.name) && c.direction === p.direction && Math.abs(c.at - p.at) < 20 * 60000).sort((a, b) => Math.abs(a.at - p.at) - Math.abs(b.at - p.at))[0];
async function loadTracks() { try { const r = await (await early('/api/tracks', { cache: 'no-store' })).json(); crossings = r.crossings; recording = r.recording; } catch { recording = false; } }
function toPath(points, from = 0, k = 1) { let h = 0; const pts = points.map(([t, lat, lon, sog, cog, hdg]) => { if (hdg != null) h = hdg * Math.PI / 180; else if (sog > .6 && cog != null) h = cog * Math.PI / 180; return { t: from + t * k, ...toWorld(lat, lon), v: sog, h }; }); const first = pts.find(q => q.v > .6); if (first) for (const q of pts) { if (q === first) break; q.h = first.h; } return pts; }
async function getTrack(p) { const c = crossing(p); if (!c && !p.track) return null; try { let r = p.track ? await fetch(`/api/track?ship=${encodeURIComponent(p.name)}&at=${p.at}`) : null; if (!r?.ok && c) r = await fetch(`/api/track?mmsi=${c.mmsi}&at=${c.at}`); if (!r?.ok) return null; const j = await r.json(), pts = toPath(j.points); return pts.length > 1 ? { at: j.at, dim: j.dim, pts } : null; } catch { return null; } }
function onTrack(pts, t, i = 1) {   // smooth curve through the reported positions, heading and speed blended between reports
  while (i < pts.length - 1 && pts[i].t < t) i++; const a = pts[i - 1], b = pts[i], o = pts[i - 2] || a, n = pts[i + 1] || b, T = b.t - a.t || 1, k = clamp((t - a.t) / T), k2 = k * k, k3 = k2 * k;
  const m = (q, r, d) => (r[d] - q[d]) / (r.t - q.t || 1) * T, f = d => (2 * k3 - 3 * k2 + 1) * a[d] + (k3 - 2 * k2 + k) * m(o, b, d) + (3 * k2 - 2 * k3) * b[d] + (k3 - k2) * m(a, n, d), dh = Math.atan2(Math.sin(b.h - a.h), Math.cos(b.h - a.h));
  return { x: f('x'), z: f('z'), h: a.h + dh * k, v: lerp(a.v, b.v, k) }; }
let asked = 0;
async function startReplay(p, i) { const turn = ++asked, track = await getTrack(p); if (turn !== asked) return; endReplay(true); endPast(true); const d = track?.dim, s = new Ship({ name: p.name, mmsi: 0, lat: 45.8, lon: -84.7, dimension: d ? { A: d[0], B: d[1], C: d[2], D: d[3] } : null }, facts, scene), zero = track?.at ?? p.at, pts = track?.pts, from = pts ? Math.max(zero - 15 * 60000, pts[0].t) : zero - 9 * 60000, to = pts ? Math.min(zero + 15 * 60000, pts.at(-1).t) : zero + 10 * 60000;
  state.replay = { pass: p, i, zero, track: pts, t: Math.max(from, zero - 4 * 60000), from, to, rate: 4, ship: s, play: true }; $('#rp-t').min = Math.floor((from - zero) / 1000); $('#rp-t').max = Math.ceil((to - zero) / 1000); state.mode = 'replay'; state.sky = null; ships.forEach(o => o.g.visible = false); stepReplay(0); s.update(0, 0, 0, 8); weather(true); select(s); list(); $('#replay').hidden = false; fold('time', !mini.matches); ui(); followShip(s); }
function stepReplay(dt) { const r = state.replay; if (r.play) r.t = Math.min(r.to, r.t + dt * 1000 * r.rate); if (r.t >= r.to) r.play = false; if (r.track) { const q = onTrack(r.track, r.t); return r.ship.place(q.x, q.z, q.h, q.v); } const v = r.ship.id.type === 'cutter' ? 6.6 : r.ship.id.L > 100 ? 5.7 : 4.6, dir = r.pass.direction === 'eastbound' ? 1 : -1, s = clamp((LANE.s0 + dir * v * (r.t - r.pass.at) / 1000) / LANE.L), a = LANE.c.getPointAt(s), tg = LANE.c.getTangentAt(s).multiplyScalar(dir); r.ship.place(a.x, a.z, Math.atan2(tg.x, -tg.z), v / KN); }
function endReplay(quiet) { if (!state.replay) return; if (follow === state.replay.ship) follow = null; look = null; controls.enabled = !flight; state.replay.ship.dispose(); state.replay = null; state.mode = 'live'; state.sel = null; ships.forEach(o => o.g.visible = true); $('#replay').hidden = true; fold('time', timeOpen); if (!quiet) { select(null); weather(true); list(); ui(); view('bridge'); } }

// ── The time slider: every ship where she was, at any moment of the last 24 hours ──
const DAY = 24 * 3600e3; let hist = null, histAt = 0, histBusy = null;
const hourAt = t => { const l = hist?.weather; if (!l?.length) return null; let b = l[0]; for (const x of l) if (Math.abs(x.t - t) < Math.abs(b.t - t)) b = x; return Math.abs(b.t - t) < 90 * 60e3 ? b : null; };
const passNear = t => passes.filter(p => p.weather && Math.abs(p.at - t) < 3 * 3600e3).sort((a, b) => Math.abs(a.at - t) - Math.abs(b.at - t))[0];
function pastSky() { const c = hourAt(state.past.t), p = c ? null : passNear(state.past.t)?.weather; return c ? fromMeteo(c) : p ? fromText(p.desc, p.windMph) : state.liveWx ? fromMeteo(state.liveWx) : WX.cloudy; }
function loadPast() {   // asked for only when someone touches the slider, then kept fresh while they are in the past
  if (histBusy || Date.now() - histAt < 120000) return histBusy; histAt = Date.now();
  return histBusy = (async () => { try { const r = await fetch('/api/history'); if (!r.ok) throw new Error(r.status); const j = await r.json(), old = hist, l = j.ships.map(s => ({ name: s.name, dim: s.dim, pts: toPath(s.points, j.from, 1000), ship: null, on: false, seen: 0 }));
      for (const h of l) { const o = old?.ships.find(o => o.ship && o.name === h.name); if (o) { h.ship = o.ship; h.on = o.on; o.ship = null; } } old?.ships.forEach(unload); hist = { ships: l, weather: j.weather, failed: false }; }
    catch (e) { console.warn('history', e); hist = { ships: hist?.ships || [], weather: hist?.weather, failed: true }; histAt = Date.now() - 105000; }
    histBusy = null; if (state.mode === 'past') { state.past.hour = null; ui(); list(); } })();
}
const unload = h => { if (h.ship) { h.ship.dispose(); h.ship = null; } h.on = false; }, pastShips = () => hist ? hist.ships.filter(h => h.on).map(h => h.ship) : [];
// Between two reports she is drawn on the way from one to the next; a silence of more than half an hour, or 4 minutes at the end, and she is not shown
function spot(h, t) { const l = h.pts, n = l.length; if (t < l[0].t || t > l[n - 1].t + 240000) return null; if (t >= l[n - 1].t) return l[n - 1]; let a = 1, b = n - 1; while (a < b) { const m = a + b >> 1; if (l[m].t < t) a = m + 1; else b = m; } const p = l[a - 1], q = l[a], T = q.t - p.t; if (T > 30 * 60000 && !(p.v < .6 && q.v < .6 && T < 90 * 60000)) return null; if (T > 90000) { const k = (t - p.t) / T, d = Math.atan2(Math.sin(q.h - p.h), Math.cos(q.h - p.h)); return { x: lerp(p.x, q.x, k), z: lerp(p.z, q.z, k), h: p.h + d * k, v: lerp(p.v, q.v, k) }; } return onTrack(l, t, a); }
function goPast(t) {
  if (t > Date.now() - 45000) return endPast();
  if (state.mode !== 'past') { const on = follow || state.sel; if (state.replay) endReplay(true); state.mode = 'past'; state.sky = null; state.past = { t, rate: 1, name: on?.name, follow: !!follow, hour: null }; ships.forEach(o => o.g.visible = false); if (look && !state.view) { look = null; controls.enabled = !flight; } if (state.sel) select(null); tab = 'live'; }
  state.past.t = t; loadPast(); stepPast(0); ui();
}
function stepPast(dt) {
  const p = state.past; if (!strip.busy) p.t += dt * 1000 * p.rate; if (p.t > Date.now() - 45000) return endPast(); if (Date.now() - histAt > 120000) loadPast();
  const hour = Math.round(p.t / 3600e3); if (hour !== p.hour) { p.hour = hour; weather(p.fresh === undefined); p.fresh = false; }
  if (!hist) return; let change = false, spare = [];
  for (const h of hist.ships) { const q = spot(h, p.t), on = !!q && land.inside(q.x, q.z); if (on) { if (!h.ship) h.ship = new Ship({ name: h.name, mmsi: 0, dimension: h.dim ? { A: h.dim[0], B: h.dim[1], C: h.dim[2], D: h.dim[3] } : null }, facts, scene); h.ship.place(q.x, q.z, q.h, q.v < .6 ? 0 : q.v); h.seen = performance.now(); } if (on !== h.on) { h.on = on; change = true; if (h.ship) h.ship.g.visible = on; } if (h.ship && !on) spare.push(h); }
  if (spare.length > 5) spare.sort((a, b) => a.seen - b.seen).slice(0, spare.length - 5).forEach(unload);   // keep a few hulls at hand, let the rest go
  if (!change) return; const l = pastShips(); if (state.sel && !l.includes(state.sel)) { p.name = state.sel.name; p.follow = follow === state.sel; if (p.follow) follow = null; if (look && !state.view) { look = null; controls.enabled = !flight; } select(null); }
  if (!state.sel && p.name) { const s = l.find(s => s.name === p.name); if (s) { select(s); if (p.follow) { s.update(0, 0, 0, 8); followAt.copy(s.g.position); followShip(s); } } }   // she is back in the picture: keep looking at her
  list();
}
function endPast(quiet) {
  if (state.mode !== 'past') return; const p = state.past, s = state.sel, was = s ? { name: s.name, f: follow === s } : p.name ? { name: p.name, f: p.follow } : null; if (follow === s) follow = null; if (look && !state.view) { look = null; controls.enabled = !flight; }
  hist?.ships.forEach(unload); state.past = null; state.mode = 'live'; state.sel = null; ships.forEach(o => o.g.visible = true); if (quiet) return;
  const now = was && [...ships.values()].find(o => o.name === was.name); select(now || null); if (now && was.f) followShip(now); weather(true); list(); ui();
}
// The passes before and after the moment shown
const passBefore = t => passes.filter(p => p.at < t - 90000 && Date.now() - p.at < DAY - 60000).sort((a, b) => b.at - a.at)[0], passAfter = t => passes.filter(p => p.at > t + 60000 && p.at < Date.now() - 60000).sort((a, b) => a.at - b.at)[0], passAt = t => passes.find(p => Math.abs(p.at - t) < 100000);

// ── Panels ──
const dirWord = d => d === 'eastbound' ? '<b class="e">→ Eastbound</b>' : '<b class="w">← Westbound</b>';
const passKey = p => p.name + p.at;
function list() { const el = $('#list'); $('#tab-live').setAttribute('aria-selected', tab === 'live'); $('#tab-replay').setAttribute('aria-selected', tab === 'replay');
  $('#tab-live').textContent = state.mode === 'past' ? 'Ships then' : 'Ships now';
  if (tab === 'live' && state.mode === 'past') { const l = pastShips(), far = s => Math.hypot(s.pos.x, s.pos.z); el.innerHTML = !hist || histBusy && !hist.ships.length ? '<p class="none">Getting the last 24 hours</p>' : !l.length ? `<p class="none">${hist.failed ? 'The last 24 hours did not load. Move the slider to try again.' : 'No ships were here at that time.'}</p>` : l.sort((a, b) => far(a) - far(b)).map(s => `<button class="row" data-h="${hist.ships.findIndex(h => h.ship === s)}" aria-current="${s === state.sel}"><span class="n">${esc(s.name)}</span><span class="d">${s.sog > .5 ? s.sog.toFixed(1) + ' kn' : 'stopped'}</span></button>`).join(''); }
  else if (tab === 'live') { const l = [...feed].sort((a, b) => range(a) - range(b)); el.innerHTML = feedErr && !feed.length ? '<p class="none">The live feed did not answer. Trying again every few seconds.</p>' : !l.length ? '<p class="none">No ships are reporting right now. Replay a recent pass instead.</p>' : l.map(o => { const s = ships.get(o.mmsi); return `<button class="row" data-m="${o.mmsi}" ${s ? '' : 'disabled'} aria-current="${!!s && s === state.sel}"><span class="n">${esc(o.name || 'Unknown ship')}</span><span class="d">${Units.far(range(o), 1)} ${bear(o)}, ${o.sog > .5 ? o.sog.toFixed(1) + ' kn' : 'stopped'}${s ? '' : ', outside the 3D area'}</span></button>`; }).join(''); }
  else { let last = ''; el.innerHTML = !passes.length ? '<p class="none">No saved passes to show.</p>' : `<p class="none">Watch the real passes on video: <a href="https://www.youtube.com/channel/UCfNWUHvOsckqB-h6OMZBUMg/join" target="_blank" rel="noopener">become a member</a>.</p><p class="none">${recording ? 'Ships that pass now are saved with their real track.' : 'Track recording is not getting ship positions right now.'}</p>` + passes.map((p, i) => { const d = new Date(p.at), h = d.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long', month: 'long', day: 'numeric' }), t = h !== last ? `<h3>${h}</h3>` : ''; last = h; return `${t}<button class="row" data-p="${i}" aria-current="${!!state.replay && passKey(state.replay.pass) === passKey(p)}"><span class="n">${esc(p.name)}${p.track || crossing(p) ? '<i class="real">Real track</i>' : ''}</span><span class="d">${clock(d)}, ${p.direction === 'eastbound' ? '<b class="e">→ East</b>' : '<b class="w">← West</b>'}${p.weather ? ', ' + esc(p.weather.desc) : ''}</span></button>`; }).join(''); } }
$('#list').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.h) { const s = hist?.ships[+b.dataset.h]?.ship; if (s) { select(s); followShip(s); } } else if (b.dataset.m) { const s = ships.get(+b.dataset.m); if (state.mode === 'replay') { endReplay(true); weather(true); ui(); } select(s); followShip(s); } else startReplay(passes[+b.dataset.p], +b.dataset.p); if (mini.matches) panel(false); });
$('#tab-live').onclick = () => { tab = 'live'; list(); }; $('#tab-replay').onclick = () => { tab = 'replay'; list(); }; $('#grip').onclick = () => panel(false);
// Phones: the picture gets the screen. The site's menu, the views, the ships and the time open from one slim bar, and fold away again
const mini = matchMedia('(max-width: 768px), (max-height: 520px) and (pointer: coarse)'), root = document.documentElement, SHUT = { menu: 'menu-open', views: 'views-open', time: 'time-open' };
const shown = k => k === 'ships' ? $('#panel').classList.contains('open') : root.classList.contains(SHUT[k]);
function fold(k, on) { if (k === 'ships') { $('#panel').classList.toggle('open', on); $('#grip').setAttribute('aria-expanded', on); } else root.classList.toggle(SHUT[k], on); $('#b-' + k).setAttribute('aria-expanded', on); }
const panel = on => { if (on) { fold('menu', false); fold('views', false); } fold('ships', on); };
let timeOpen = true; try { timeOpen = localStorage.getItem('time3d') !== 'off'; } catch { }
for (const k of ['time', 'views', 'ships', 'menu']) $('#b-' + k).onclick = () => { const on = !shown(k); if (k === 'ships') return panel(on); if (k === 'views' && on) fold('menu', false); if (k === 'menu' && on) fold('views', false); if (k !== 'time') fold('ships', false); fold(k, on); if (k === 'time' && state.mode !== 'replay') { timeOpen = on; try { localStorage.setItem('time3d', on ? 'on' : 'off'); } catch { } } };
const onMini = () => root.classList.toggle('mini', mini.matches); mini.addEventListener('change', onMini); onMini(); fold('time', timeOpen); for (const k of ['menu', 'views', 'ships']) fold(k, false);
function select(s) { state.sel = s; const c = $('#card'); c.hidden = !s; if (!s) return list(); const f = s.id.fact, fl = FLEET[s.id.fleet].name, p = state.mode === 'replay' ? state.replay.pass : null, len = Math.round(s.id.L / .3048);
  const kind = { classic: 'Classic laker, pilothouse forward', cort: 'The first thousand-footer, pilothouse forward', aft: 'Self-unloading lake freighter', atb: 'Tug and barge', salty: 'Ocean-going bulk carrier', tanker: 'Tanker or small cargo ship', cruise: 'Cruise ship', cutter: 'Coast Guard cutter', tug: 'Tug', small: 'Small vessel' }[s.id.type];
  c.innerHTML = `<button id="x" aria-label="Close">×</button><button id="less" aria-label="Show less"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M4 12.5 10 7l6 5.5" fill="none" stroke="currentColor" stroke-width="2.4"/></svg></button><h2>${esc(s.name)}</h2><p class="k">${kind}${fl ? ', ' + esc(fl) : ''}</p>${p?.photo ? `<img src="${esc(p.photo)}" alt="Freighter Cam photo of ${esc(s.name)} on this pass"><p class="cap">The real pass, from the Freighter Cam</p>` : ''}
    <dl><div><dt>Length</dt><dd>${Units.long(len)}</dd></div>${f?.built ? `<div><dt>Built</dt><dd>${f.built}</dd></div>` : ''}${p ? `<div><dt>Passed</dt><dd>${clock(new Date(p.at))}</dd></div><div><dt>Heading</dt><dd>${dirWord(p.direction)}</dd></div>${state.replay.track ? '<div><dt>Speed</dt><dd id="rspd"></dd></div>' : ''}` : `<div><dt>Speed</dt><dd id="spd"></dd></div><div><dt>To bridge</dt><dd id="dst"></dd></div>${s.destination ? `<div class="wide"><dt>Destination</dt><dd>${esc(s.destination)}</dd></div>` : ''}`}</dl>${f?.fact ? `<p class="fact">${esc((f.facts || [f.fact])[Math.floor(Math.random() * (f.facts?.length || 1))])}</p>` : ''}
    <div class="acts"><button id="a-follow">Follow</button><button id="a-deck">From her bridge</button><button id="a-share" aria-label="Share ${esc(s.name)}">Share</button></div>${p ? `<p class="cap">${state.replay.track ? 'Real track: her path and speed come from the positions she reported on this pass.' : 'Time, direction and weather are from the log. Her track and speed are typical, not recorded.'}</p>` : ''}`;
  $('#x').onclick = () => { if (state.mode !== 'replay') follow = null; if (state.past) state.past.name = null; select(null); }; const less = on => { c.classList.toggle('fold', on); $('#less').setAttribute('aria-expanded', !on); $('#less').setAttribute('aria-label', on ? 'Show more' : 'Show less'); }; less(c.classList.contains('fold')); $('#less').onclick = () => less(!c.classList.contains('fold')); $('#a-follow').onclick = () => followShip(s); $('#a-deck').onclick = () => shipBridge(s); $('#a-share').onclick = () => Share.ship(s.name, p); list(); live(); }
function live() { const s = state.sel; if ($('#rspd') && state.replay) $('#rspd').textContent = state.replay.ship.sog.toFixed(1) + ' knots'; if (s && state.mode !== 'replay' && $('#spd')) { $('#spd').textContent = s.sog > .5 ? s.sog.toFixed(1) + ' knots' : 'Stopped'; $('#dst').textContent = Units.farWords(Math.hypot(s.g.position.x, s.g.position.z) / MI, 1); } }
new ResizeObserver(() => document.documentElement.style.setProperty('--dock', $('#dock').offsetHeight + 'px')).observe($('#dock'));   // the ship card stops above the controls
$('#views').innerHTML = Object.entries(VIEWS).map(([k, v]) => `<button data-v="${k}">${v.label}</button>`).join(''); $('#views').onclick = e => { const b = e.target.closest('button'); if (b) { view(b.dataset.v); if (mini.matches) fold('views', false); } }; const mark = () => document.querySelectorAll('#views button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === state.view));
const strip = tape({ el: $('#tape'), strip: $('#strip'), calm, time: () => +baseTime(), go: goPast, touched: loadPast, label: t => new Date(t).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric' }) });
$('#before').onclick = () => { const p = passBefore(+baseTime()); if (p) strip.to(p.at); }; $('#after').onclick = () => { const p = passAfter(+baseTime()); if (p) strip.to(p.at); };
$('#now').onclick = () => { strip.stop(); state.sky = null; $('#wx').value = state.wx = 'live'; endPast(); weather(); ui(); }; $('#pace').onclick = () => { const p = state.past; if (p) { p.rate = { 1: 10, 10: 60, 60: 1 }[p.rate]; ui(); } }; $('#wx').onchange = e => { state.wx = e.target.value; weather(); ui(); };
$('#rp-play').onclick = () => { const r = state.replay; if (r.t >= r.to) r.t = r.from; r.play = !r.play; ui(); }; $('#rp-t').oninput = e => { const r = state.replay; r.t = clamp(+e.target.value * 1000 + r.zero, r.from, r.to); }; $('#rp-rate').onclick = () => { const r = state.replay; r.rate = { 1: 4, 4: 15, 15: 1 }[r.rate]; ui(); }; $('#rp-end').onclick = () => { tab = 'live'; endReplay(); };
function ui() { const d = skyTime(), past = state.mode === 'past'; const bt = +baseTime(), tp = $('#tape'), under = past ? passAt(bt) : null, b4 = passBefore(bt), af = passAfter(bt); strip.build(passes); tp.setAttribute('aria-valuenow', Math.round((bt - Date.now()) / 60000)); tp.setAttribute('aria-valuetext', past ? clock(d) + ', ' + day(d) : 'Now'); for (const [q, p, w] of [['#before', b4, 'earlier'], ['#after', af, 'later']]) { $(q).disabled = !p; $(q).setAttribute('aria-label', p ? `Go to the ${w} ship under the bridge: ${p.name}, ${clock(new Date(p.at))}` : `No ${w} ship`); $(q).title = p ? p.name + ', ' + clock(new Date(p.at)) : ''; } $('#b-time b').textContent = clock(d); $('#pace').hidden = !past; $('#sky').classList.toggle('past', past); if (past) $('#pace').firstChild.textContent = state.past.rate + '×'; $('#clock').textContent = clock(d); $('#date').textContent = day(d); const own = state.sky != null || state.wx !== 'live', n = past ? pastShips().length : 0; $('#now').hidden = !own && !past; $('#note').textContent = state.mode === 'replay' ? 'Replay' : past ? !hist || histBusy && !hist.ships.length ? 'Loading' : hist.failed && !hist.ships.length ? 'Did not load' : under ? under.name : n ? n + (n === 1 ? ' ship' : ' ships') : 'No ships then' : own ? 'Sky changed, ships still live' : 'Live'; $('#note').className = state.mode === 'live' && !own ? 'on' : '';
  const r = state.replay; if (r) { $('#rp-name').textContent = r.pass.name; $('#rp-play').textContent = r.play ? 'Pause' : r.t >= r.to ? 'Again' : 'Play'; $('#rp-rate').textContent = r.rate + '× speed'; if (document.activeElement !== $('#rp-t') || r.play) $('#rp-t').value = (r.t - r.zero) / 1000; const m = Math.round((r.t - r.zero) / 1000); $('#rp-when').textContent = Math.abs(m) < 20 ? 'Under the bridge' : m < 0 ? `${Math.ceil(-m / 60)} min before the bridge` : `${Math.ceil(m / 60)} min after the bridge`; } }
const tags = $('#tags'), v3 = new THREE.Vector3(); const pool = [];
// Two fingers move the map, never the page: Safari would zoom the whole page when one of them lands on a name or a panel
for (const n of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(n, e => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
// A finger that lands on a name moves the map too; if it only taps, the name is pressed
let tapped = 0; tags.addEventListener('click', () => { tapped = performance.now(); }, true);
tags.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch') return; const el = e.target.closest('.tag, .pin'), t0 = performance.now(); let still = true; const up = q => { if (q.pointerId !== e.pointerId) return; for (const n of ['pointerup', 'pointercancel']) canvas.removeEventListener(n, up); if (q.type === 'pointerup' && still && fingers.size < 2 && Math.hypot(q.clientX - e.clientX, q.clientY - e.clientY) < 8) setTimeout(() => { if (tapped < t0) el.click(); }, 320); }, more = () => { if (fingers.size > 1) still = false; };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.dispatchEvent(new PointerEvent('pointerdown', e)); canvas.addEventListener('pointermove', more); setTimeout(() => canvas.removeEventListener('pointermove', more), 900); });
function labels() { const a = active(); a.forEach((s, i) => { let t = pool[i]; if (!t) { t = pool[i] = document.createElement('button'); t.className = 'tag'; t.onclick = () => { select(t.ship); followShip(t.ship); }; tags.append(t); } if (t.ship !== s) { t.ship = s; t.textContent = s.name; } v3.copy(s.g.position); v3.y += s.g.userData.mast + 8; const d = v3.distanceTo(camera.position); v3.project(camera); const on = v3.z < 1 && Math.abs(v3.x) < 1.05 && Math.abs(v3.y) < 1.05 && d > 90 && !(look && d < 400); t.style.display = on ? '' : 'none'; if (on) t.style.transform = `translate(${((v3.x + 1) / 2 * vw).toFixed(1)}px,${((1 - v3.y) / 2 * vh).toFixed(1)}px) translate(-50%,-100%)`; }); for (let i = a.length; i < pool.length; i++) { pool[i].style.display = 'none'; pool[i].ship = null; } }

// The two motels, at their real buildings. A pin opens that motel's own website
const PINS = [{ n: 'Riviera Motel', s: 'Home of the Freighter Cam', u: 'https://shadowofthebridge.com/', lat: 45.786836, lon: -84.728355, side: 'l' }, { n: 'American Boutique Inn', s: 'Lakeview rooms', u: 'https://americanboutiquemackinaw.com/', lat: 45.78608, lon: -84.727301, side: 'r' }];
function makePins() { for (const p of PINS) { const w = toWorld(p.lat, p.lon), a = document.createElement('a'); a.className = 'pin ' + p.side; a.href = p.u; a.target = '_blank'; a.rel = 'noopener'; a.setAttribute('aria-label', `${p.n}, Mackinaw City. Opens the motel website`); a.innerHTML = `<b>${p.n}</b><small>${p.s}</small>`; tags.append(a); p.a = a; p.p = new THREE.Vector3(w.x, land.height(w.x, w.z) + 11, w.z); } }
function pinLabels() { const xs = PINS.map(p => v3.copy(p.p).project(camera).x), left = xs[0] <= xs[1] ? 0 : 1; PINS.forEach((p, i) => { const l = i === left; p.a.classList.toggle('l', l); p.a.classList.toggle('r', !l); });   // names point away from each other, from whichever side one looks
  for (const p of PINS) { v3.copy(p.p); const d = v3.distanceTo(camera.position); v3.project(camera); const x = (v3.x + 1) / 2 * vw, y = (1 - v3.y) / 2 * vh, on = v3.z < 1 && x > 8 && x < vw - 8 && y > 70 && y < vh - 40 && d > 60; p.a.style.display = on ? '' : 'none'; if (!on) continue; p.a.classList.toggle('far', d > 9000); p.a.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`; } }

// ── The Freighter Cam beside the 3D ship: the real picture from the motel roof, live ──
let cams = [], camKey = null; const cam = $('#cam');
async function loadCams() { try { const r = await fetch('/api/live-streams'); cams = r.ok ? (await r.json()).cams || [] : []; } catch { cams = []; } const c = cams.find(c => c.key === 'freighter'); $('#cam-open').hidden = !c || !cam.hidden; if (!c) { cam.hidden = true; tube.stop(); camKey = null; layout(); return; } if (!cam.hidden && camKey !== c.videoId) playCam(c); }
const tube = window.LiveCam.player($('#cam-pic'), { tools: $('#cam-tools') });
function playCam(c) { camKey = c.videoId; tube.play(c.videoId, 'Freighter Cam live stream'); }
function showCam(on, keep = true) { const c = cams.find(c => c.key === 'freighter'); cam.hidden = !on || !c; $('#cam-open').hidden = !c || !cam.hidden; if (cam.hidden) { tube.stop(); camKey = null; } else playCam(c); if (keep) try { localStorage.setItem('cam3d', on ? 'on' : 'off'); } catch { } layout(); }
const layout = () => { document.body.classList.toggle('has-cam', !cam.hidden); tuck(false); };
// The camera's buttons fold away after a few seconds, leaving the picture; pointing at it, or its small arrow, brings them back
let tuckT = 0; const canHover = matchMedia('(hover: hover)').matches;
function tuck(on) { cam.classList.toggle('tuck', on); $('#cam-menu').setAttribute('aria-expanded', !on); clearTimeout(tuckT); if (!on && !cam.hidden) tuckT = setTimeout(tryTuck, 4500); }
function tryTuck() { const f = document.activeElement; if (canHover && cam.matches(':hover') || cam.contains(f) && f.matches('button:focus-visible')) tuckT = setTimeout(tryTuck, 1500); else tuck(true); }
cam.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') tuck(false); }); $('#cam-ctl').addEventListener('click', () => tuck(false)); $('#cam-menu').onclick = () => { tuck(false); $('#cam-x').focus({ preventScroll: true }); };
$('#cam-x').onclick = () => { showCam(false); $('#cam-open').focus(); }; $('#cam-open').onclick = () => { showCam(true); $('#cam-x').focus(); }; $('#cam-big').onclick = () => { const b = cam.classList.toggle('big'); $('#cam-big').textContent = b ? 'Smaller' : 'Larger'; $('#cam-big').setAttribute('aria-pressed', b); };
// "Match the camera": stand where the real camera stands, turn to the same ship, and zoom so she fills the picture the same way
const camSpot = () => new THREE.Vector3(-24, Math.max(3, land.height(-24, 3137)) + 9.1, 3137), camMatch = () => { const A = active().filter(s => s.g.visible), near = s => Math.hypot(s.g.position.x, s.g.position.z), s = state.sel && A.includes(state.sel) ? state.sel : A.filter(s => s.sog > .5).sort((a, b) => near(a) - near(b))[0]; return s && near(s) < 16000 ? s : null; };
function matchCam() { const s = camMatch(); if (!s) { view('cam'); return camNote(); } select(s); state.view = 'cam'; mark(); follow = null; const src = () => { const p = camSpot(), g = s.g.position; return { p, at: new THREE.Vector3(g.x, 26, g.z) }; }, z = () => { const p = camSpot(), g = s.g.position, d = Math.hypot(g.x - p.x, g.z - p.z), b = Math.atan2(g.x - p.x, -(g.z - p.z)) - s.hdg, wide = s.id.L * Math.max(.35, Math.abs(Math.sin(b))) * 1.9; return clamp(2 * Math.atan(wide / 2 / d / camera.aspect) * 180 / Math.PI, 3, 24); }, a = src(), f = z(); fly(a.p, a.at, f); flight.done = () => { look = { src, yaw: 0, pitch: 0, fov: f, moving: true }; }; camNote(); }
function camNote() { const s = camMatch(), rep = state.mode !== 'live'; $('#cam-note').textContent = rep ? 'This is live. The 3D view beside it shows what already happened.' : s && s.sog > .5 && Math.hypot(s.g.position.x, s.g.position.z) < 9000 ? `The camera follows ships near the bridge. Nearest now: ${s.name}.` : 'No ship near the bridge right now. The camera turns to the next one.'; $('#cam-match').textContent = !rep && s && s.sog > .5 ? 'See her from here in 3D' : 'Same view in 3D'; }
$('#cam-match').onclick = matchCam;

// ── Quality: step down once if frames stay slow, never up and down again ──
let slow = 0, frames = 0, ftSum = 0, ready = false, fixed = Q.has('quality'); function setTier(t) { tier = t; const q = TIERS[t]; composer.multisampling = q.ms; water.resize(q.refl); size(); }
function pace(ms) { if (ms > 250 || document.hidden || fixed) return; ftSum += ms; frames++; if (frames < 120) return; const a = ftSum / frames; frames = ftSum = 0; slow = a > 26 ? slow + 1 : 0; if (slow >= 2 && tier !== 'fast') { setTier(tier === 'high' ? 'balanced' : 'fast'); slow = 0; } }

let prev = performance.now(), sec = 0, turnShadow = false;   // phones redraw the shadows every other frame
function frame(t) { const raw = t - prev; prev = t; const dt = clamp(raw / 1000, 0, .1); pace(raw); tick(dt); }
function tick(dt) { U.uTime.value += dt; const now = Date.now(); strip.step(dt); if (state.mode === 'replay') stepReplay(dt); else if (state.mode === 'past') stepPast(dt); const A = active(); for (const s of A) s.update(now, dt, U.uTime.value, env.wx.wind); bridge.userData.update(dt, look && state.view === 'drive' ? driveU() : null); moveCamera(dt); land.closer(camera.position, dt, small);
  const d = skyTime(), focus = controls.target, dist = camera.position.distanceTo(focus); U.uPix.value = 2 * Math.tan(camera.fov * Math.PI / 360) / renderer.domElement.height; env.fu.uH.value = renderer.domElement.height / (2 * Math.tan(camera.fov * Math.PI / 360));
  const mo = parts(d); U.uGreen.value = smooth(4.2, 5.4, mo.month + mo.day / 31) * (1 - smooth(10.2, 11.2, mo.month + mo.day / 31)); U.uSnow.value = lerp(U.uSnow.value, ground, 1 - Math.exp(-dt));
  const f2 = look ? camera.position.clone().lerp(focus, clamp(900 / Math.max(dist, 1))) : focus; env.update(d, dt, f2, look ? 1500 : dist); bloom.luminanceMaterial.threshold = 1.15 / env.exposure; bloom.luminanceMaterial.smoothing = .5 / env.exposure; bloom.intensity = lerp(.32, .85, env.night); { const k = smooth(3, 15, env.el); tone.day = k; tone.gain = lerp(lerp(.54, .41, smooth(7, 18, env.el)), .54, smooth(.4, 1, env.wx.cloud)); contrast.contrast = lerp(.13, .07, k); colour.saturation = lerp(.2, .08, k); }
  water.light(env); water.wakes(A.filter(s => s.sog > .8).sort((a, b) => a.g.position.distanceToSquared(camera.position) - b.g.position.distanceToSquared(camera.position)).slice(0, 8).map(s => s.wake()));
  renderer.info.reset(); renderer.shadowMap.needsUpdate = !small || (turnShadow = !turnShadow); water.render(renderer, scene, camera); composer.render(dt); labels(); pinLabels(); sec += dt; if (sec > .25) { sec = 0; ui(); live(); if (!cam.hidden) camNote(); } }

// Hand every shader to the graphics driver at once, so that it prepares them side by side instead of one by one at the first picture
function warm() { const old = renderer.getRenderTarget(), one = m => { const o = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m), sc = new THREE.Scene(); sc.add(o); return renderer.compileAsync(sc, camera).catch(() => {}); };
  renderer.setRenderTarget(composer.inputBuffer); const jobs = [renderer.compileAsync(scene, camera).catch(() => {})]; for (const p of composer.passes) if (p.fullscreenMaterial) { renderer.setRenderTarget(p.renderToScreen ? null : composer.inputBuffer); jobs.push(one(p.fullscreenMaterial)); } renderer.setRenderTarget(old); return Promise.all(jobs); }
(async () => {
  const say = t => $('#load p').textContent = t;
  try {
    size(); if (!renderer.capabilities.isWebGL2) throw new Error('This browser cannot show 3D (WebGL 2 is off).'); say('Loading the Straits'); land = new Land();
    const get = u => early(u).then(r => r.json()).catch(() => null), detail = { fast: tier === 'fast' || small, small }, tracks = loadTracks();
    const known = Promise.all([get('/api/vessel-facts').then(r => (r?.vessels || []).forEach(v => facts.set(key(v.name), v))), get('/api/passages').then(r => { passes = readPasses(r); })]), wx0 = get('/api/weather'), later = small && !Q.has('replay'), ground0 = land.load(detail); ground0.catch(() => {});
    await env.load(); await pause(0); bridge = buildBridge(small); scene.add(bridge); warm();   // the bridge needs no files: put it up while the land is still on its way
    await ground0; if (!later) await known; const wx = await (later ? Promise.race([wx0, pause(2500)]) : wx0); state.liveWx = wx?.current || null; say('Building the bridge'); await pause(0);
    const rest = async () => { await Promise.all([land.towns(detail), env.starfield()]).catch(e => console.warn('towns', e)); };   // a phone shows the bridge first; towns, stars and ships follow
    scene.add(land.group); water = new Water(land, { size: TIERS[tier].refl, taps: small ? 5 : 8 }); scene.add(water.mesh); lane(); makePins(); await Promise.race([warm(), pause(5000)]); if (!later) { await tracks; await rest(); await poll(); }
    if (Q.get('wx') in WX) $('#wx').value = state.wx = Q.get('wx'); if (Q.has('t')) state.sky = +Q.get('t'); weather(true); camera.position.copy(VIEWS.bridge.p()); controls.target.copy(VIEWS.bridge.t());
    if (Q.has('replay')) { tab = 'replay'; const i = Math.max(0, passes.findIndex(p => key(p.name) === key(Q.get('replay')))); await startReplay(passes[i], i); if (Q.has('at')) state.replay.t = clamp(state.replay.zero + Q.get('at') * 1000, state.replay.from, state.replay.to); if (Q.has('hold')) state.replay.play = false; if (Q.get('view') in VIEWS) view(Q.get('view')); } else view(Q.get('view') in VIEWS ? Q.get('view') : 'bridge'); if (+Q.get('ago') > 1) goPast(Date.now() - clamp(+Q.get('ago'), 1, 1440) * 60000);
    const cur = $('.site-nav [aria-current]'); if (cur) cur.parentElement.scrollLeft = cur.offsetLeft;
    list(); ui(); tick(0); tick(.016); ready = true; $('#load').classList.add('gone'); if (navigator.maxTouchPoints && matchMedia('(pointer: coarse)').matches) try { if (!localStorage.getItem('hint3d')) { localStorage.setItem('hint3d', 1); $('#hint').hidden = false; setTimeout(() => { $('#hint').hidden = true; }, 9000); } } catch { } loadCams().then(() => { let want = 'on'; try { want = localStorage.getItem('cam3d') || (phone || innerHeight < 520 ? 'off' : 'on'); } catch { } if (want === 'on') showCam(true, false); }); setInterval(loadCams, 120000); setInterval(poll, 5000); setInterval(async () => { await loadTracks(); try { const r = await fetch('/api/passages'); if (r.ok) passes = readPasses(await r.json()); } catch { } if (tab === 'replay') { const el = $('#list'), y = el.scrollTop; list(); el.scrollTop = y; } }, 60000); setInterval(async () => { try { state.liveWx = (await (await fetch('/api/weather')).json()).current; weather(); } catch { } }, 600000);
    window.__app = { contrast, colour, get passes() { return passes; }, tone, bloom, renderer, scene, camera, controls, env, water, land, state, ships, tick, view, setTier, hands, strip, get follow() { return follow; }, get look() { return look; }, get flight() { return flight; }, goPast, endPast, get hist() { return hist; }, startReplay, followShip, shipBridge, get tier() { return tier; }, THREE }; prev = performance.now(); renderer.setAnimationLoop(frame); window.__ready = true;
    if (later) { wx0.then(w => { if (!wx && w?.current) { state.liveWx = w.current; weather(); } }); await pause(60); await known; await poll(); if (tab === 'replay') list(); await pause(120); await rest(); } window.__whole = true;
  } catch (e) { console.error(e); sorry(e.message || 'unknown'); }
})();
