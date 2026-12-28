// Mackinac Bridge Ship Tracker · (c) 2026 Kevin Salazar Fernandes. All rights reserved.
// The weather at the bridge, on the home page. window.sky.now resolves to the report (null when there is none); the big figures at
// the top right show it, and one small shader draws it over the opening: clouds behind the bridge, drifting the way the wind blows,
// with fog, rain and snow in front. Reduced motion gets still clouds and fog. ?wx=clear|clouds|overcast|fog|rain|storm|snow tries one out.
(function () {
  const $ = id => document.getElementById(id), q = new URLSearchParams(location.search).get('wx'), calm = matchMedia('(prefers-reduced-motion:reduce)'), clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const TRY = { clear: [0, 0, 8], clouds: [2, 55, 13], overcast: [3, 100, 12], fog: [45, 95, 4], rain: [63, 100, 16], storm: [95, 100, 32], snow: [75, 100, 14] }, test = TRY[q];
  const CODES = [[0, 'Clear'], [1, 'Mostly clear'], [2, 'Partly cloudy'], [3, 'Overcast'], [48, 'Fog'], [55, 'Drizzle'], [57, 'Freezing drizzle'], [61, 'Light rain'], [63, 'Rain'], [65, 'Heavy rain'], [67, 'Freezing rain'], [71, 'Light snow'], [73, 'Snow'], [75, 'Heavy snow'], [77, 'Snow grains'], [82, 'Rain showers'], [86, 'Snow showers'], [99, 'Thunderstorm']];
  const FROM = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  const read = async () => { const r = await fetch('/api/weather'); if (!r.ok) throw new Error(r.status); const c = (await r.json()).current; if (!c || !Number.isFinite(c.temperature_2m)) throw new Error('no report'); return test ? { ...c, weather_code: test[0], cloud_cover: test[1], wind_speed_10m: test[2], visibility: 20000 } : c; };
  function words(c) {
    const box = $('wx'); if (!box) return; if (!c) { box.hidden = true; return; }
    const mph = Math.round(c.wind_speed_10m), gust = Math.round(c.wind_gusts_10m || 0), t = Math.round(c.temperature_2m), chill = t <= 50 && mph >= 4 ? Math.round(35.74 + .6215 * t - 35.75 * mph ** .16 + .4275 * t * mph ** .16) : t;
    $('wxTemp').textContent = Units.deg(t) + '°'; $('wxSky').textContent = CODES.find(k => c.weather_code <= k[0])?.[1] || '';
    $('wxWind').textContent = mph < 2 ? 'No wind' : `Wind ${Units.wind(mph)} ${Units.windSign} from the ${FROM[Math.round(c.wind_direction_10m / 45) % 8]}` ;
    $('wxFeel').textContent = [chill <= t - 3 ? `Feels like ${Units.deg(chill)}°` : '', gust >= mph + 8 && !test ? `gusts to ${Units.wind(gust)}` : ''].filter(Boolean).join(', ').replace(/^g/, 'G');
    $('wxTry').hidden = !test; box.hidden = false;
  }
  let report = null; const first = read().then(c => report = c, () => null); window.sky = { now: first }; first.then(words);
  setInterval(() => { if (!document.hidden) read().then(c => { report = c; words(c); aim(c); }, () => { /* the last report stays */ }); }, 600000);

  const film = $('film'); if (!film || document.documentElement.classList.contains('direct')) { window.sky.start = window.sky.fly = () => {}; var aim = () => {}; return; }
  const cv = document.createElement('canvas'); cv.className = 'fx'; const gl = cv.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' });
  const FRAG = `precision highp float; uniform vec2 uR, uWind; uniform float uT, uCloud, uFog, uRain, uSnow, uHor, uAsp, uSharp; uniform vec4 uBox; uniform vec3 uLit, uDark, uMist; uniform sampler2D uSky; uniform float uDrop;
  float h(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
  float fbm(vec2 p) { float a = .5, s = 0.; for (int i = 0; i < 5; i++) { s += a * n(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.3; a *= .5; } return s; }
  float flakes(vec2 p, float size, float speed, float k) { p.y += uT * speed; p.x -= uT * uWind.x * speed * 1.3; p.x += sin(uT * .6 + p.y * 2. + k * 9.) * .06; vec2 c = floor(p * size), f = fract(p * size) - .5; float r = h(c + k * 17.); vec2 o = (vec2(h(c + 3.1 + k), h(c + 8.7 + k)) - .5) * .66; float d = length(f - o), w = mix(.035, .12, h(c + 5.5)); return step(1. - uSnow * .8, r) * smoothstep(w, w * .25, d); }
  float drops(vec2 p, float size, float speed, float k) { p.x -= p.y * uWind.x * .38; p.y += uT * speed; p *= vec2(size, size * .085); vec2 c = floor(p); p.y += h(vec2(c.x, k)) * 9.; c = floor(p); vec2 f = fract(p); float r = h(c + k * 31.); return step(1. - uRain * .62, r) * smoothstep(.06, .0, abs(f.x - .2 - .6 * h(c + 2.2))) * smoothstep(0., .5, f.y) * smoothstep(1., .55, f.y); }
  void main() { vec2 px = vec2(gl_FragCoord.x, uR.y - gl_FragCoord.y) / uR, im = uBox.xy + px * uBox.zw; vec4 o = vec4(0.);
    if (uSharp > .01) { float up = uHor - im.y; if (up > -.02) { float sky = texture2D(uSky, im).r; if (sky > .01) { float dep = .42 / (max(up, 0.) + .13); vec2 p = vec2((im.x - .5) * uAsp * dep, dep * 1.25) - uWind * uT * .016; vec2 warp = vec2(fbm(p * 1.1 + 4.), fbm(p * 1.1 + 11.)); float d = fbm(p * vec2(1.15, 1.7) + warp * .9), cut = mix(.68, .2, uCloud), a = smoothstep(cut, cut + .2, d), thick = smoothstep(cut + .02, cut + .42, fbm(p * vec2(1.15, 1.7) + warp * .9 + vec2(.05, .16))); a *= smoothstep(-.005, .07, up) * mix(.9, 1., uCloud); o = vec4(mix(uLit, uDark, thick * .85), 1.) * a * sky * uSharp; } } }
    float low = smoothstep(.62, .0, abs(im.y - uHor - .02)); float m = uFog * clamp(low * 1.15 + .34, 0., 1.) * (.72 + .5 * fbm(vec2(im.x * 3. - uT * (.02 + uWind.x * .03), im.y * 7. + uT * .008))); m = clamp(m, 0., .97); o = o * (1. - m) + vec4(uMist, 1.) * m;
    vec2 s = vec2(px.x * uR.x / uR.y, -px.y); float w = 0.;
    if (uSnow > 0.) { w = flakes(s, 34., .07, 1.) * .5 + flakes(s + 3., 22., .1, 2.) * .7 + flakes(s + 7., 13., .15, 3.) * .85 + flakes(s + 11., 7., .22, 4.) * .8 + flakes(s + 5., 48., .05, 5.) * .4; }
    if (uRain > 0.) { w += drops(s, 90., 1.5, 1.) * .16 + drops(s + 2., 60., 1.9, 2.) * .22 + drops(s + 6., 34., 2.4, 3.) * .26; }
    w = clamp(w, 0., 1.) * uDrop; o = o * (1. - w) + vec4(mix(vec3(1.), uMist, .15), 1.) * w; gl_FragColor = o; }`;
  let prog = null, U = {}, img = null, light = 'day', start = 0, clouds = 1, gone = false, raf = 0, last = 0, seen = true;
  const now_ = { cloud: 0, fog: 0, rain: 0, snow: 0, wx: 0, wy: 0 };
  function make() {
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; }; prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }')); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.warn('Weather picture off:', gl.getProgramInfoLog(prog)); prog = null; return false; }
    gl.useProgram(prog); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.bindAttribLocation(prog, 0, 'p'); gl.vertexAttribPointer(gl.getAttribLocation(prog, 'p'), 2, gl.FLOAT, false, 0, 0);
    for (const n of ['uR', 'uWind', 'uT', 'uCloud', 'uFog', 'uRain', 'uSnow', 'uHor', 'uAsp', 'uSharp', 'uBox', 'uLit', 'uDark', 'uMist', 'uSky', 'uDrop']) U[n] = gl.getUniformLocation(prog, n);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); for (const [a, b] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, a, b); gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gl.LUMINANCE, gl.UNSIGNED_BYTE, img); return true;
  }
  // What the report means for the picture. The opening looks to the northeast, so the wind is turned into that view
  function aim(c) {
    if (!c) return; const k = c.weather_code, a = (c.wind_direction_10m + 180 - 55) * Math.PI / 180, w = clamp(c.wind_speed_10m / 25, .08, 1.6), any = (...l) => l.includes(k);
    Object.assign(now_, { cloud: c.cloud_cover / 100, fog: k === 45 || k === 48 ? .9 : clamp((9000 - c.visibility) / 12000, 0, .55), rain: any(51, 53, 56, 61, 80) ? .4 : any(55, 57, 63, 66, 81) ? .7 : any(65, 67, 82) || k >= 95 ? 1 : 0, snow: any(71, 77, 85) ? .4 : any(73) ? .7 : any(75, 86) ? 1 : 0, wx: Math.sin(a) * w, wy: Math.cos(a) * w });
    if ((now_.rain || now_.snow) && !now_.fog) now_.fog = .16 + .16 * Math.max(now_.rain, now_.snow); draw(performance.now());
  }
  // The same crop the browser gives the picture (object-fit: cover, 32% from the left)
  function box() { const W = film.clientWidth, H = film.clientHeight, a = img.width / img.height, s = Math.max(W / a, H) , iw = s * a, ih = s; return [(iw - W) * .32 / iw, (ih - H) * .5 / ih, W / iw, H / ih]; }
  const LOOK = { day: [[.98, .98, .97], [.62, .68, .75], [.80, .85, .88]], gold: [[1, .80, .58], [.55, .46, .50], [.74, .66, .60]], grey: [[.80, .82, .83], [.50, .54, .58], [.76, .80, .82]], night: [[.13, .14, .17], [.045, .055, .075], [.13, .15, .18]], dusk: [[.55, .58, .63], [.30, .34, .39], [.50, .54, .59]] };
  function draw(t) {
    if (!prog || gone) return; const W = film.clientWidth, H = film.clientHeight; if (!W || !H) return; const s = Math.min(1.5, devicePixelRatio, 1700 / W), w = Math.round(W * s), h = Math.round(H * s); if (Math.abs(cv.width - w) > 1 || Math.abs(cv.height - h) > 1) { cv.width = w; cv.height = h; gl.viewport(0, 0, w, h); }
    const L = LOOK['dim' in document.documentElement.dataset ? 'dusk' : light] || LOOK.day, night = light === 'night', still = calm.matches;
    gl.uniform2f(U.uR, w, h); gl.uniform2f(U.uWind, now_.wx, now_.wy); gl.uniform1f(U.uT, still ? 40 : (t - start) / 1000 % 3600 + 40); gl.uniform1f(U.uCloud, now_.cloud); gl.uniform1f(U.uFog, now_.fog); gl.uniform1f(U.uRain, still ? 0 : now_.rain); gl.uniform1f(U.uSnow, still ? 0 : now_.snow); gl.uniform1f(U.uDrop, night ? .5 : 1);
    gl.uniform1f(U.uHor, img.height > img.width ? .549 : .5445); gl.uniform1f(U.uAsp, img.width / img.height); gl.uniform1f(U.uSharp, clouds * (light === 'grey' ? .5 : clamp(now_.cloud * 5))); gl.uniform4f(U.uBox, ...box()); gl.uniform3f(U.uLit, ...L[0]); gl.uniform3f(U.uDark, ...L[1]); gl.uniform3f(U.uMist, ...L[2]); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  const busy = () => prog && !gone && seen && !document.hidden && !calm.matches && (now_.rain || now_.snow || now_.fog || clouds && now_.cloud > .02);
  function loop(t) { raf = 0; if (!busy()) return; raf = requestAnimationFrame(loop); if (t - last < (now_.rain || now_.snow ? 15 : 31)) return; last = t; draw(t); }
  const go = () => { if (!raf && busy()) raf = requestAnimationFrame(loop); };
  window.sky.start = async name => { light = name; if (!gl) return; const c = await first; if (!c) return; const i = new Image(); i.src = '/open/sky' + (innerWidth / innerHeight < .85 ? '-tall' : '') + '.webp'; try { await i.decode(); } catch (e) { return; } img = i; if (!make()) return; start = performance.now(); film.append(cv); aim(c); requestAnimationFrame(() => cv.classList.add('on')); go(); };
  // The flight has its own camera: the clouds, drawn for the first view, fade as it leaves; rain, snow and fog go along until the live video
  window.sky.fly = p => { const c = clamp(1 - p / .1), g = p > .95; if (c !== clouds || g !== gone) { clouds = c; gone = g; if (!raf || !busy()) draw(performance.now()); } go(); };
  cv.addEventListener('webglcontextlost', e => { e.preventDefault(); prog = null; cv.remove(); });
  new IntersectionObserver(e => { seen = e[0].isIntersecting; go(); }).observe(film); document.addEventListener('visibilitychange', go); addEventListener('resize', () => { draw(performance.now()); go(); }); calm.addEventListener('change', () => { draw(performance.now()); go(); });
})();
