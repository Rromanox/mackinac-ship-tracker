// Three things to try in the 3D view: drain the Straits, build the bridge, and the years before it.
// Fetched only when somebody opens one of them, so the normal view stays as light as it was.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { AXIS, Beams, U, bounce, clamp, late, lerp, rest, rng } from './util.js';
import { ANCHOR, BENT, N_PIERS, S_PIERS, TOWER, TOWER_H, onDeck } from './bridge.js';
import { finish, skyUniforms } from './surface.js';
import { tiled } from './tiles.js';
import { parked } from './cars.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z), FT = .3048, geo = f => '/geo/' + f + '?v=1';
const at = (u, v, y) => V(u * Math.sin(AXIS) + v * Math.cos(AXIS), y, -(u * Math.cos(AXIS) - v * Math.sin(AXIS)));
const bin = async f => { const r = await fetch(geo(f)); if (!r.ok) throw new Error(f + ' ' + r.status); return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(); };
const heights = (buf, w, h) => { const b = new Uint8Array(buf), n = b.length >> 1, a = new Int16Array(n); for (let i = 0; i < n; i++) a[i] = b[i] | b[n + i] << 8; for (let r = 0; r < h; r++) { const o = r * w; if (r) a[o] += a[o - w]; for (let c = 1; c < w; c++) a[o + c] += a[o + c - 1]; } return a; };
const picture = async f => { const im = Object.assign(new Image(), { src: geo(f) }); await im.decode(); const t = new THREE.Texture(im); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.needsUpdate = true; return t; };
const plain = g => { const x = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(x.attributes)) if (k !== 'position' && k !== 'normal') x.deleteAttribute(k); return x; };

const CSS = `
.xp-on :is(#panel,#card,#dock,#bar,#cam,#cam-open,#hint,#credit){display:none!important} .xp-on #wxbig{display:none!important} .xp-before .pin:not(.xp-pin){display:none!important}
.xp-before.xp-old #scene{filter:sepia(.5) saturate(.8) contrast(.98) brightness(.97)}
#xp{position:fixed;z-index:3;left:50%;transform:translateX(-50%);bottom:calc(.933rem + env(safe-area-inset-bottom));width:min(43rem,calc(100vw - 1.1rem));padding:.75rem 1rem .85rem;background:rgba(7,30,45,.92)}
.mini.menu-open #xp{bottom:calc(var(--tab,0px) + .5rem)}
#xp header{display:flex;align-items:baseline;gap:.2rem .8rem} #xp h2{font:800 1.5rem/1.05 var(--sign);margin:0} #xp output{font-weight:700;color:var(--west);font-variant-numeric:tabular-nums;white-space:nowrap}
#xp-x{margin-left:auto;align-self:center;min-height:2.4rem;padding:0 .9rem;border:0;border-radius:.4rem;background:var(--accent);color:#071e2d;font-weight:700;white-space:nowrap}
#xp p{margin:.3rem 0 .5rem;font-size:.95rem;line-height:1.4;min-height:2.66rem;text-wrap:pretty} #xp small{display:block;color:var(--muted);font-size:.78rem;margin-top:.45rem}
#xp input[type=range]{width:100%;height:2.2rem;margin:0;accent-color:var(--west);touch-action:none} .xp-row{display:flex;align-items:center;gap:.6rem} .xp-row input{flex:1;min-width:0}
.xp-go{display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.35rem} #xp .b{min-height:2.5rem;padding:0 .85rem;border:1px solid rgba(255,255,255,.14);border-radius:.4rem;background:rgba(255,255,255,.08);font-weight:600;font-size:.9rem;touch-action:manipulation;user-select:none;-webkit-user-select:none} #xp .b:hover{background:rgba(255,255,255,.17)} #xp .b[aria-pressed=true]{background:var(--accent);color:#071e2d} #xp .b.main{background:var(--west);color:#071e2d;border-color:transparent;font-weight:700}
.xp-pin{z-index:3} .xp-pin small{font-weight:600} button.pin{background:none;border:0;padding:0;font:inherit;text-align:left}
@media (max-width:768px){#xp{padding:.6rem .75rem .7rem} #xp h2{font-size:1.3rem} #xp p{font-size:.9rem;min-height:3.8rem} #xp .b{flex:1 1 auto;padding:0 .6rem}}
@media (max-height:520px){#xp{width:min(34rem,58vw);left:auto;right:max(.5rem,env(safe-area-inset-right));transform:none;padding:.5rem .7rem} #xp p{min-height:0;font-size:.84rem;margin:.2rem 0 .3rem} #xp small{display:none} #xp h2{font-size:1.15rem}}`;

export class Explore {
  constructor(ctx) { this.c = ctx; this.kept = {}; this.pins = []; document.head.append(Object.assign(document.createElement('style'), { textContent: CSS })); }
  get small() { return this.c.small; }

  async open(name) {
    if (this.name === name || this.busy) return; if (this.name) this.close(true); this.busy = true; const c = this.c; this.name = name; this.was = c.enter();
    const root = document.documentElement; root.classList.add('xp-on', 'xp-' + name); this.panel(TITLE[name]); this.say('Loading…');
    try { await this['open_' + name](); } catch (e) { console.warn('explore', e); this.say('This could not load. Check the connection and try again.'); this.failed = true; } this.busy = false; if (this.gone) { this.gone = false; this.close(); }
  }
  close(next) {
    if (!this.name) return; if (this.busy) { this.gone = true; return; } const n = this.name; this['shut_' + n]?.(); this.name = null; this.failed = false; this.el?.remove(); this.el = null; this.pins.forEach(p => p.el.remove()); this.pins = [];
    document.documentElement.classList.remove('xp-on', 'xp-' + n, 'xp-old'); this.c.leave(this.was, next);
  }
  panel(title) {
    const el = this.el = document.createElement('section'); el.id = 'xp'; el.className = 'glass'; el.setAttribute('aria-label', title);
    el.innerHTML = `<header><h2></h2><output></output><button id="xp-x" type="button">Done</button></header><p aria-live="polite"></p><div class="xp-body"></div>`; el.querySelector('h2').textContent = title; el.querySelector('#xp-x').onclick = () => this.close(); document.body.append(el); this.out = el.querySelector('output'); this.text = el.querySelector('p'); this.body = el.querySelector('.xp-body');
  }
  say(t) { if (this.text && this.text.textContent !== t) this.text.textContent = t; }
  read(t) { if (this.out && this.out.textContent !== t) this.out.textContent = t; }
  button(box, label, on, cls = '') { const b = document.createElement('button'); b.type = 'button'; b.className = 'b ' + cls; b.textContent = label; b.onclick = () => on(b); box.append(b); return b; }
  row(cls = 'xp-go') { const d = document.createElement('div'); d.className = cls; this.body.append(d); return d; }
  slider(box, label, min, max, step, v, on) { const i = document.createElement('input'); i.type = 'range'; Object.assign(i, { min, max, step }); i.value = v; i.setAttribute('aria-label', label); i.oninput = () => on(+i.value, true); box.append(i); return i; }
  note(t) { const s = document.createElement('small'); s.textContent = t; this.body.append(s); }
  pin(p, name, sub, go) { const el = document.createElement('button'); el.type = 'button'; el.className = 'pin r xp-pin'; el.innerHTML = '<b></b><small></small>'; el.firstChild.textContent = name; el.lastChild.textContent = sub; el.onclick = go; this.c.tags.append(el); this.pins.push({ p, el }); }
  // Anything new is prepared by the graphics driver before it is shown, so the picture does not stop
  async put(g) { await this.c.compile(g).catch(() => {}); this.c.scene.add(g); return g; }

  // ── Every picture ──
  tick(dt) { if (this.name && !this.busy) this['tick_' + this.name]?.(dt); }
  after() {   // once the camera stands
    const v = V(0, 0, 0), { w, h } = this.c.dims();
    for (const q of this.pins) { v.copy(q.p); const d = v.distanceTo(this.c.camera.position); v.project(this.c.camera); const x = (v.x + 1) / 2 * w, y = (1 - v.y) / 2 * h, on = v.z < 1 && x > 8 && x < w - 8 && y > 60 && y < h - 40; q.el.style.display = on ? '' : 'none'; if (on) { q.el.classList.toggle('far', d > 7000); q.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`; } }
  }
  get dry() { return this.name === 'drain' && !this.busy && !this.failed; }   // the lake itself is not drawn while it is being drained
  get when() { return JULY[this.name]; }   // the hour, in July, that shows each of them best
  get alone() { return !!this.name; }   // today's ships do not belong in the picture
  ground(x, z) { const l = this.c.land.height(x, z); return !this.dry || l > 0 ? l : this.depth(x, z); }
  floor(x, z) { return this.dry ? Math.max(this.level + 1.8, this.ground(x, z) + 2.5) : null; }
  wakes() { return this.fleet && (this.name === 'before' || this.name === 'build') ? this.fleet.boats.map(b => ({ x: b.g.position.x, z: b.g.position.z, dir: b.h - Math.PI / 2, v: b.v ? 6.5 : 0, L: b.L, B: b.B, hit: 0 })) : []; }

  // ════ Drain the Straits ════
  depth(x, z) { const B = this.beds; if (!B) return -60; for (const b of B) { const c = Math.floor((x - b.x0) / b.cell), r = Math.floor((b.n1 + z) / b.cell); if (c >= 0 && r >= 0 && c < b.w && r < b.h) return b.a[r * b.w + c] / 50; } return -40; }
  lay(x, n) { const b = this.beds.find(b => x > b.x0 + 40 && x < b.x1 - 40 && n > b.n0 + 40 && n < b.n1 - 40), s = b.step, u = ((x - b.x0) / b.cell - .5) / s, v = ((b.n1 - n) / b.cell - .5) / s, c = Math.floor(u), r = Math.floor(v), fu = u - c, fv = v - r, h = (i, j) => b.a[Math.min(b.h - 1, j * s) * b.w + Math.min(b.w - 1, i * s)] / 50; return lerp(lerp(h(c, r), h(c + 1, r), fu), lerp(h(c, r + 1), h(c + 1, r + 1), fu), fv); }
  async bedMade() {
    if (this.kept.bed) return this.kept.bed; const sm = this.small, m = this.c.land.meta, N = m.near, F = m.far, half = sm ? '-m' : '';
    const [nb, fb, wb, wl, np, fp] = await Promise.all([bin(`bed${half}.bin`), bin('bed-far.bin'), bin('wrecks.bin'), fetch(geo('wrecks.json')).then(r => r.json()), picture(`bed${half}.webp`), picture('bed-far.webp')]);
    const box = b => ({ x0: b.x0, x1: b.x1, n0: b.n0, n1: b.n1 }), near = { ...box(N), w: sm ? 600 : 1200, h: sm ? 600 : 1200, cell: sm ? 20 : 10, step: sm ? 1 : 2 }, far = { ...box(F), w: 700, h: 450, cell: 80, step: sm ? 2 : 1 };
    near.a = heights(nb, near.w, near.h); await rest(); far.a = heights(fb, far.w, far.h); await rest(); this.beds = [near, far];
    const tex = b => { const d = new Uint16Array(b.w * b.h); for (let i = 0; i < d.length; i++) d[i] = THREE.DataUtils.toHalfFloat(b.a[i] / 50); const t = new THREE.DataTexture(d, b.w, b.h, THREE.RedFormat, THREE.HalfFloatType); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; };
    near.t = tex(near); await rest(); far.t = tex(far); const G = new THREE.Group(), lev = this.uLev = { value: 0 }, rect = b => new THREE.Vector4(b.x0, b.n1, b.x1 - b.x0, b.n1 - b.n0);
    const sand = (map, big) => { const mat = new THREE.MeshStandardMaterial({ map, roughness: 1 }); mat.onBeforeCompile = sh => { tiled(sh); sh.uniforms.uLev = lev; sh.vertexShader = 'varying vec3 vP;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vP = position;');
      sh.fragmentShader = 'uniform float uLev; varying vec3 vP;\n' + sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
        ${big ? 'vec2 out2 = max(-vMapUv, vMapUv - 1.); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.16, .15, .13), smoothstep(0., .04, max(out2.x, out2.y)));' : ''}
        diffuseColor.rgb = pow(diffuseColor.rgb, vec3(.86)) * vec3(1.5, 1.42, 1.28);
        { vec2 P = vP.xz; float px = max(length(dFdx(P)), length(dFdy(P))), k = 1. - smoothstep(.06, 1.2, px); if (k > 0.) diffuseColor.rgb *= mix(vec3(1.), tileC(6., P * .21, dFdx(P) * .21, dFdy(P) * .21) * tileC(6., P.yx * .043 + .3, dFdx(P.yx) * .043, dFdy(P.yx) * .043), k * .8); }
        float up = vP.y - uLev; diffuseColor.rgb *= mix(.62, 1., smoothstep(.2, 9., up));`); }; mat.customProgramCacheKey = () => 'bed' + (big ? '-far' : ''); return bounce(mat); };
    for (const o of await this.sheet(near, sand(np))) G.add(o); for (const o of await this.sheet(far, sand(fp, true), near)) G.add(o);
    // The lake, clear as glass: how deep it is under every spot sets how blue it looks
    const wat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .5, transparent: true });
    wat.onBeforeCompile = sh => { skyUniforms(sh); Object.assign(sh.uniforms, { uLev: lev, uNb: { value: near.t }, uFb: { value: far.t }, uNr: { value: rect(near) }, uFr: { value: rect(far) }, uT: U.uTime }); sh.vertexShader = 'varying vec3 vP;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vP = (modelMatrix * vec4(position, 1.)).xyz;');
      sh.fragmentShader = `uniform float uLev, uT; uniform sampler2D uNb, uFb; uniform vec4 uNr, uFr; varying vec3 vP;
        float bedAt(vec2 p){ vec2 a = vec2(p.x - uNr.x, p.y + uNr.y) / uNr.zw, b = vec2(p.x - uFr.x, p.y + uFr.y) / uFr.zw; return all(greaterThan(a, vec2(.002))) && all(lessThan(a, vec2(.998))) ? texture2D(uNb, a).r : texture2D(uFb, clamp(b, .001, .999)).r; }\n` + sh.fragmentShader.replace('#include <map_fragment>', `float deep = uLev - bedAt(vP.xz); if (deep < .02) discard;
        vec3 wc = mix(vec3(.13, .40, .38), vec3(.022, .15, .21), smoothstep(0., 22., deep)); wc = mix(wc, vec3(.008, .045, .085), smoothstep(18., 75., deep)); float wa = .1 + .84 * (1. - exp(-deep * .055)); diffuseColor = vec4(wc, wa * smoothstep(0., .5, deep));`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec2 P = vP.xz; float far = 1. - smoothstep(.15, 1.6, max(length(dFdx(P)), length(dFdy(P)))); vec2 w = texture2D(uDet, P / 41. + uT * .011).rg + texture2D(uDet, P.yx / 23. - uT * .017).gr - 1.; normal = normalize(normal + (viewMatrix * vec4(w.x, 0., w.y, 0.)).xyz * .09 * far); }`)
        .replace('#include <opaque_fragment>', `{ float g = 1. - clamp(dot(normal, normalize(vViewPosition)), 0., 1.); diffuseColor.a = mix(diffuseColor.a, 1., .9 * g * g * g * g * g); }\n#include <opaque_fragment>`); };
    finish(wat, 'none', { coat: '1.', rough: '.08', key: 'clearwater' }); const sea = new THREE.Mesh(new THREE.PlaneGeometry(150000, 130000).rotateX(-Math.PI / 2), wat); sea.frustumCulled = false; sea.renderOrder = 3; G.add(sea); this.sea = sea;
    // What the bridge stands on, down to the lake bed
    const f = [], foot = (g, u, x = 0) => { g.translate(x + onDeck(u).x, 0, -u); f.push(plain(g)); }, low = u => { const p = at(u, 0, 0); return this.lay(p.x, -p.z) - 4; }, col = (w, l, u, top, x) => { const b = low(u), h = top - b; if (h > .5) foot(new THREE.BoxGeometry(w, h, l).translate(0, b + h / 2, 0), u, x); };
    for (const s of [-1, 1]) { const u = s * TOWER, b = low(u); foot(new THREE.CylinderGeometry(17.7, 17.7, -7 - b, 56).translate(0, (b - 7) / 2, 0), u); foot(new THREE.CylinderGeometry(22.6, 22.6, 3.4, 56).translate(0, -6.2, 0), u); col(30, 52, s * (ANCHOR + 23), -3.6); col(33, 13, s * BENT, -2); } for (const u of [...S_PIERS, ...N_PIERS]) { const p = at(u, 0, 0); if (this.c.land.height(p.x, p.z) < 0) col(14, 9, u, -2); }
    const stone = new THREE.MeshStandardMaterial({ color: 0x857e72, roughness: .95 }); stone.onBeforeCompile = sh => { sh.uniforms.uLev = lev; sh.vertexShader = 'varying float vY;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vY = position.y;'); sh.fragmentShader = 'uniform float uLev; varying float vY;\n' + sh.fragmentShader.replace('#include <map_fragment>', 'diffuseColor.rgb *= mix(.5, 1., smoothstep(0., 8., vY - uLev)) * mix(vec3(.72, .8, .66), vec3(1.), smoothstep(-26., -2., vY));'); }; finish(bounce(stone), 'stone', { coat: '0.' });
    const feet = new THREE.Mesh(mergeGeometries(f), stone); feet.rotation.y = -AXIS; feet.castShadow = feet.receiveShadow = true; G.add(feet);
    // The wrecks, each from the sonar's own points, half a metre apart
    const raw = new Int16Array(wb); this.wrecks = wl; for (const w of wl) G.add(this.wreck(w, raw));
    return this.kept.bed = G;
  }
  wreck(w, raw) {
    const g = new THREE.BufferGeometry(), pos = [], idx = [], id = new Int32Array(w.w * w.h).fill(-1), h = (c, r) => c < 0 || r < 0 || c >= w.w || r >= w.h ? 0 : raw[w.at + r * w.w + c] / 100, base = this.lay(w.cx, w.cn);
    const v = (c, r) => { const k = r * w.w + c; if (id[k] < 0) { id[k] = pos.length / 3; const x = w.x + c * w.cell, n = w.n - r * w.cell, q = h(c, r); pos.push(x, q > .05 ? base + q : this.lay(x, n) - .6, -n); } return id[k]; };
    for (let r = 0; r < w.h - 1; r++) for (let c = 0; c < w.w - 1; c++) if (h(c, r) + h(c + 1, r) + h(c, r + 1) + h(c + 1, r + 1) > .1) { const a = v(c, r), b = v(c + 1, r), d = v(c, r + 1), e = v(c + 1, r + 1); idx.push(a, d, b, b, d, e); }
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); const steel = w.name === 'Cedarville', m = new THREE.MeshStandardMaterial({ color: steel ? 0x54453d : 0x6f6250, roughness: .9 }); finish(bounce(m), 'plate', { coat: '.06' }); const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; w.top3 = base + w.top; return o;
  }
  // A height grid as tiles of ground; outside its own box the far one runs on into the haze
  async sheet(b, mat, hole) {
    const s = b.step, W = Math.floor((b.w - 1) / s) + 1, H = Math.floor((b.h - 1) / s) + 1, T = 6, run = hole ? 1 : 0, out = [], hh = (c, r) => b.a[clamp(r, 0, H - 1) * s * b.w + clamp(c, 0, W - 1) * s] / 50, L = 2 * s * b.cell;
    for (let tr = 0; tr < T; tr++) for (let tc = 0; tc < T; tc++) {
      const c0 = Math.floor(tc * (W - 1) / T) - (tc ? 0 : run), c1 = Math.floor((tc + 1) * (W - 1) / T) + (tc === T - 1 ? run : 0), r0 = Math.floor(tr * (H - 1) / T) - (tr ? 0 : run), r1 = Math.floor((tr + 1) * (H - 1) / T) + (tr === T - 1 ? run : 0), w = c1 - c0 + 1, id = new Int32Array(w * (r1 - r0 + 1)).fill(-1), pos = [], nor = [], uv = [], idx = [];
      const v = (c, r) => { const k = (r - r0) * w + c - c0; if (id[k] < 0) { id[k] = pos.length / 3; const ax = c < 0 ? -45000 : c >= W ? 45000 : 0, an = r < 0 ? 45000 : r >= H ? -45000 : 0, x = b.x0 + (clamp(c, 0, W - 1) * s + .5) * b.cell + ax, n = b.n1 - (clamp(r, 0, H - 1) * s + .5) * b.cell + an, nx = hh(c - 1, r) - hh(c + 1, r), nz = hh(c, r - 1) - hh(c, r + 1), l = Math.hypot(nx, L, nz); pos.push(x, hh(c, r), -n); nor.push(nx / l, L / l, nz / l); uv.push((x - b.x0) / (b.x1 - b.x0), (n - b.n0) / (b.n1 - b.n0)); } return id[k]; };
      for (let r = r0; r < r1; r++) { if (late()) await rest(); for (let c = c0; c < c1; c++) { if (Math.min(hh(c, r), hh(c + 1, r), hh(c, r + 1), hh(c + 1, r + 1)) > 2) continue; if (hole) { const x = b.x0 + (c + .5) * s * b.cell, n = b.n1 - (r + .5) * s * b.cell, e = s * b.cell; if (x > hole.x0 + e && x < hole.x1 - e && n > hole.n0 + e && n < hole.n1 - e) continue; } const p = v(c, r), q = v(c + 1, r), y = v(c, r + 1), t = v(c + 1, r + 1); idx.push(p, y, q, q, y, t); } }
      if (!idx.length) continue; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeBoundingSphere(); const o = new THREE.Mesh(g, mat); o.receiveShadow = true; out.push(o); } return out;
  }
  async open_drain() {
    const G = await this.bedMade(); await this.put(G); this.level = this.goal = 0; this.uLev.value = 0; this.sea.position.y = 0; const c = this.c, r = this.row('xp-row'); this.auto = false;
    this.play = this.button(r, 'Drain it', () => { this.auto = !this.auto; if (this.auto && this.goal <= -94) this.goal = 0; this.play.textContent = this.auto ? 'Pause' : 'Drain it'; }, 'main'); this.bar = this.slider(r, 'How far to lower the water, in feet', 0, 320, 1, 0, v => { this.goal = -v * FT; this.auto = false; this.play.textContent = 'Drain it'; });
    const go = this.row(), to = (p, t, f = 44) => c.fly(p, t, f); this.button(go, 'The old river', () => { this.hold = 0; to(at(-900, -4300, 1150), at(-150, 200, -60), 46); }); this.button(go, 'Under the bridge', () => { this.hold = 0; to(at(-330, -560, 40), at(120, 60, -30), 56); });
    const ship = (w, k = 1) => { const top = w.top3, d = w.name === 'Cedarville' ? 165 : 75; to(V(w.cx - d * .75, top + d * .62 + 6, -w.cn + d * .85), V(w.cx, top - d * .24, -w.cn), 46); if (this.goal > top - 14) { this.goal = Math.min(this.goal, top - 16); this.bar.value = -this.goal / FT; } this.say(WRECK[w.name]); this.hold = 14; };
    this.button(go, 'The Cedarville', () => ship(this.wrecks[0])); this.button(go, 'The Minneapolis', () => ship(this.wrecks[1])); for (const w of this.wrecks) this.pin(V(w.cx, w.top3 + 4, -w.cn), w.name, WHEN[w.name], () => ship(w));
    this.note('Depths and wreck shapes: NOAA sonar and charts. Not for navigation.'); c.fly(at(-900, -4300, 1150), at(-150, 200, -60), 46);
  }
  tick_drain(dt) {
    if (this.failed) return; if (this.auto) { this.goal = Math.max(-320 * FT, this.goal - dt * 5.2); this.bar.value = -this.goal / FT; if (this.goal <= -320 * FT) { this.auto = false; this.play.textContent = 'Fill it again'; } } this.level += (this.goal - this.level) * (1 - Math.exp(-dt * 5)); this.uLev.value = this.level; this.sea.position.y = this.level; const ft = Math.round(-this.level / FT); this.read(ft < 1 ? 'The lake today' : this.c.units(ft) + ' lower');
    this.hold = Math.max(0, (this.hold || 0) - dt); if (!this.hold) this.say(DRAIN.findLast(d => ft >= d[0])[1]);
  }
  shut_drain() { const G = this.kept.bed; if (!G) return; this.c.scene.remove(G); if (this.small) { G.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); }); this.beds?.forEach(b => b.t.dispose()); this.kept.bed = this.beds = null; } }

  // ════ The car ferries ════
  ferries() {
    if (this.fleet) return this.fleet; const G = new THREE.Group(), mats = { hull: 0x14181b, white: 0xe9e6da, glass: 0x1b242a, red: 0x8c2a1e, deck: 0x6d6152, boat: 0xd8d4c6 }, M = {}; for (const k in mats) M[k] = finish(bounce(new THREE.MeshStandardMaterial({ color: mats[k], roughness: k === 'glass' ? .25 : .7 })), k === 'hull' ? 'plate' : 'paint', { coat: k === 'glass' ? '.8' : '.2' });
    const make = (L, B, stacks) => { const g = new THREE.Group(), P = {}, add = (k, x) => (P[k] ??= []).push(plain(x)), wid = t => B / 2 * Math.pow(1 - Math.pow(Math.abs(t), 4.5), .6);
      const oval = (len, w, y0, y1) => { const s = new THREE.Shape(), n = 28; for (let i = 0; i <= n; i++) { const t = -1 + 2 * i / n, x = t * len / 2, y = w / B * wid(t * .985); i ? s.lineTo(x, y) : s.moveTo(x, y); } for (let i = n; i >= 0; i--) { const t = -1 + 2 * i / n; s.lineTo(t * len / 2, -w / B * wid(t * .985)); } return new THREE.ExtrudeGeometry(s, { depth: y1 - y0, bevelEnabled: false }).rotateX(-Math.PI / 2).translate(0, y0, 0); };
      const box = (l, h, w, x, y, z) => new THREE.BoxGeometry(l, h, w).translate(x, y, z); add('hull', oval(L, B, -2.5, 4.4)); add('deck', oval(L * .985, B * .98, 4.4, 4.6)); add('white', oval(L * .93, B * .97, 4.6, 9.2)); add('deck', oval(L * .94, B * .99, 9.2, 9.45)); add('white', oval(L * .66, B * .8, 9.45, 12.2)); add('deck', oval(L * .7, B * .84, 12.2, 12.4)); add('white', oval(L * .26, B * .5, 12.4, 14.8));
      for (const s of [-1, 1]) { const z = s * B * .97 / 2; for (let x = -L * .33; x < L * .34; x += 4.2) add('glass', box(1.7, 1.3, .2, x, 7.3, z * 1.002)); add('glass', box(L * .5, 1.05, .2, 0, 11.1, s * (B * .4 + .02))); add('glass', box(L * .18, .9, .2, 0, 13.7, s * (B * .25 + .02))); add('red', box(L * .8, .35, .12, 0, 4.9, z)); for (let i = -2; i < 3; i++) add('boat', new THREE.CapsuleGeometry(.95, 5, 3, 8).rotateZ(Math.PI / 2).translate(i * L * .085 + 1, 13.7, s * B * .39)); }
      for (const e of [-1, 1]) { const x = e * L * .27; add('white', box(5.2, 3, 7.4, x, 13.9, 0)); add('glass', box(5.3, 1, 6.6, x, 14.5, 0)); add('glass', box(4.6, 1, 7.5, x, 14.5, 0)); add('deck', box(6.2, .25, 9, x, 15.5, 0)); add('hull', new THREE.CylinderGeometry(.14, .2, 11, 8).translate(x - e * 5, 19, 0)); add('hull', box(1, 3.4, B * .5, e * L * .463, 6.6, 0)); }
      for (let i = 0; i < stacks; i++) { const x = (i - (stacks - 1) / 2) * 17; add('white', new THREE.CylinderGeometry(1.9, 2, 7.5, 24).scale(1.35, 1, 1).translate(x, 18.4, 0)); add('hull', new THREE.CylinderGeometry(1.95, 1.93, 1.8, 24).scale(1.35, 1, 1).translate(x, 22.9, 0)); }
      for (const k in P) { const o = new THREE.Mesh(mergeGeometries(P[k]), M[k]); o.castShadow = o.receiveShadow = true; g.add(o); } return g; };
    const way = new THREE.CatmullRomCurve3([[560, -4300], [900, -4290], [1700, -3500], [2300, -1200], [2450, 1800], [2150, 4200], [1500, 5250], [1130, 5470]].map(([x, n]) => V(x, 0, -n)), false, 'centripetal'), LEN = way.getLength();
    const boats = [[103, 17, 2, .02, 0], [110, 22.5, 2, .2, 1], [62, 14, 1, .43, -1], [103, 17, 2, .68, 1], [70, 15, 1, .9, -1]].map(([L, B, n, s, v]) => { const g = make(L, B, n); G.add(g); return { g, L, B, s: s * LEN, v, h: 0, wait: v ? 0 : 40 }; }); this.fleet = { G, boats, way, LEN }; this.sail(0); return this.fleet;
  }
  sail(dt) { const F = this.fleet; for (const b of F.boats) { if (b.wait > 0) { b.wait -= dt; if (b.wait <= 0) b.v = b.s > F.LEN / 2 ? -1 : 1; } else { const e = Math.min(b.s, F.LEN - b.s), v = clamp(e / 260, .12, 1) * 13; b.s += b.v * v * dt; if (b.s < F.LEN * .004 || b.s > F.LEN * .996) { b.s = clamp(b.s, F.LEN * .004, F.LEN * .996); b.v = 0; b.wait = 30; } } const u = clamp(b.s / F.LEN), p = F.way.getPointAt(u), t = F.way.getTangentAt(u), k = b.v < 0 ? -1 : 1; b.g.position.set(p.x + t.z * 45 * k, Math.sin(U.uTime.value * .7 + b.L) * .12, p.z - t.x * 45 * k); b.h = Math.atan2(t.x * k, -t.z * k); b.g.rotation.y = Math.PI / 2 - b.h; } }

  // ════ Before the bridge ════
  queue() {   // two lines of cars from the dock, up the lakefront street and out of town
    const R = rng(1955), col = [0x7fb0a8, 0x23486b, 0x8a1f1f, 0xe9e3cf, 0x151719, 0x6f8f5e, 0xc7b48a, 0x9fb9cc, 0x5b3a2a, 0xd9c9a0, 0x3d6a57, 0xb56a5a], way = [[535, -4196], [278, -4204], [243, -4223], [112, -4227], [102, -4361], [96, -4545], [90, -4684], [88, -4799], [86, -4890], [84, -5300]], L = []; let need = 3;
    for (let i = 0; i < way.length - 1; i++) { const [ax, an] = way[i], [bx, bn] = way[i + 1], d = Math.hypot(bx - ax, bn - an), ux = (bx - ax) / d, un = (bn - an) / d, h = Math.atan2(-ux, -un); for (; need < d; need += 6.3 + R() * 1.1) for (const s of i < 1 ? [-1.8, 1.8, 5.4] : [1.9, 5.2]) { const q = need + (R() - .5) * .8, x = ax + ux * q - un * s, n = an + un * q + ux * s; if (R() > .05) L.push({ kind: 'fifties', col: col[R() * col.length | 0], x, n, y: x > 262 ? PIER : this.c.land.lay(x, n) + .12, h }); } need -= d; } return parked(L);
  }
  async open_before() {
    const c = this.c, F = this.ferries(), G = this.kept.before ??= new THREE.Group().add(this.queue()); await this.put(F.G); await this.put(G); c.bridge.visible = false; const P = c.water.u.uPier.value; this.piers = P.map(p => p.clone()); P.forEach(p => p.set(1e6, 1e6)); document.documentElement.classList.add('xp-old');
    const go = this.row(); this.button(go, 'The line of cars', () => { c.fly(V(430, 46, 4330), V(215, -6, 4190), 54); this.fact(1); }); this.button(go, 'On the water', () => { const b = F.boats.find(b => b.v > 0) || F.boats[1], p = b.g.position, f = V(Math.sin(b.h), 0, -Math.cos(b.h)); c.fly(p.clone().addScaledVector(f, 150).add(V(-f.z * 90, 26, f.x * 90)), p.clone().setY(9), 44); this.fact(0); }); this.button(go, 'The empty Straits', () => { c.fly(at(-420, -500, 46), at(-120, 2300, -60), 24); this.fact(4); });
    this.button(go, 'Next fact', () => this.fact(), 'main'); const old = this.button(go, 'In colour', b => { const on = document.documentElement.classList.toggle('xp-old'); b.textContent = on ? 'In colour' : 'Old film'; }); this.note('The ferries and cars are drawn from old descriptions, and the town is today’s. The crossing is sped up.'); this.read('1950s'); this.fact(0); c.fly(V(1130, 95, 4560), V(330, 6, 4090), 46);
  }
  fact(i = (this.at + 1) % BEFORE.length) { this.at = i; this.say(BEFORE[i]); this.next = 13; }
  tick_before(dt) { if (this.failed) return; this.sail(dt); if ((this.next -= dt) < 0) this.fact(); }
  shut_before() { const c = this.c; if (this.fleet) c.scene.remove(this.fleet.G); if (this.kept.before) c.scene.remove(this.kept.before); c.bridge.visible = true; if (this.piers) c.water.u.uPier.value.forEach((p, i) => p.copy(this.piers[i])); this.piers = null; }

  // ════ Build the bridge ════
  parts() {   // the bridge, every piece with the month it went up (0 = May 1954, 42 = November 1957)
    if (this.kept.parts) return this.kept.parts; const [steel, lat, hang, road, cable, tower, piers, poles, lamps, shore, cars] = this.c.bridge.children, R = rng(12), list = [], frac = (x, a, b) => clamp((x - a) / (b - a));
    const deck = u => { const a = Math.abs(u); if (a > BENT) return 18 + 9 * (1 - frac(a, BENT, u < 0 ? 3187 : 2399)) ; return 33 + 4.6 * (Math.abs(a - TOWER) / (a < TOWER ? TOWER : BENT - TOWER)); }, pier = u => { const a = Math.abs(u); return Math.abs(a - TOWER) < 30 ? 2.5 + (u > 0 ? 1.2 : 0) : Math.abs(a - BENT) < 20 ? 5.5 + (u > 0 ? .5 : 0) : a > ANCHOR - 20 && a < ANCHOR + 52 ? 7 + (u > 0 ? .6 : 0) : 12 + 5 * frac(a, ANCHOR, 3200); }, paving = u => 37.6 + 3 * (1 - Math.min(Math.abs(u + 3187), Math.abs(u - 2399)) / 2793);
    const inst = (m, key) => { const a = m.instanceMatrix.array, n = m.count, k = Array.from({ length: n }, (_, i) => key(-a[i * 16 + 14])), o = [...k.keys()].sort((p, q) => k[p] - k[q]), b = new Float32Array(a.length); o.forEach((s, i) => b.set(a.subarray(s * 16, s * 16 + 16), i * 16)); list.push({ m, t: Float32Array.from(o, i => k[i]), a: b, was: a.slice(), n }); };
    const tris = (m, key) => { const g = m.geometry, ix = g.index, p = g.attributes.position, n = (ix ? ix.count : p.count) / 3, i3 = i => ix ? ix.getX(i) : i, k = new Float32Array(n); for (let i = 0; i < n; i++) k[i] = key(-(p.getZ(i3(i * 3)) + p.getZ(i3(i * 3 + 1)) + p.getZ(i3(i * 3 + 2))) / 3); const o = [...k.keys()].sort((a, b) => k[a] - k[b]), id = new Uint32Array(n * 3); o.forEach((s, i) => { for (let j = 0; j < 3; j++) id[i * 3 + j] = i3(s * 3 + j); }); const h = new THREE.BufferGeometry(); for (const q in g.attributes) h.setAttribute(q, g.attributes[q]); h.setIndex(new THREE.BufferAttribute(id, 1)); list.push({ m, t: Float32Array.from(o, i => k[i]), g: h, old: g, n }); };
    inst(steel, deck); inst(lat, u => deck(u) + .15); inst(hang, u => deck(u) - .5); inst(poles, u => paving(u) + 1); tris(road, paving); tris(cable, u => 26 + 3 * frac(u, -ANCHOR, ANCHOR)); tris(piers, u => Math.round(pier(u) * 4) / 4); return this.kept.parts = { list, tower, lamps, shore, cars, plane: new THREE.Plane(V(0, -1, 0), 0) };
  }
  async open_build() {
    const c = this.c, P = this.parts(), F = this.ferries(); await rest(); for (const l of P.list) { if (l.a) { l.m.instanceMatrix.array.set(l.a); l.m.instanceMatrix.needsUpdate = true; } else l.m.geometry = l.g; } c.renderer.localClippingEnabled = true; P.tower.material.clippingPlanes = [P.plane]; P.tower.material.clipShadows = true; P.tower.material.needsUpdate = true; this.month = -1; this.setMonth(0); await this.put(F.G); await this.put(this.works());
    const r = this.row('xp-row'); this.auto = true; this.play = this.button(r, 'Pause', () => { if (!this.auto && this.month >= 42) this.setMonth(0); this.auto = !this.auto; this.play.textContent = this.auto ? 'Pause' : 'Play'; }, 'main'); this.bar = this.slider(r, 'Month, from May 1954 to November 1957', 0, 42, .1, 0, v => { this.auto = false; this.play.textContent = 'Play'; this.setMonth(v); });
    const go = this.row(); this.button(go, 'From the shore', () => c.fly(at(-1420, 560, 74), at(-230, 0, 24), 48)); this.button(go, 'At a tower', () => c.fly(at(-850, -240, 70), at(-540, 0, 84), 54)); this.button(go, 'From above', () => c.fly(at(-1500, -1500, 820), at(0, 0, 40), 46)); this.note('Dates are rounded to the season each part went up.'); c.fly(at(-1420, 560, 74), at(-230, 0, 24), 48);
  }
  works() {   // the floating cranes, wherever the work is
    if (this.kept.works) return this.kept.works; const G = new THREE.Group(), rust = finish(bounce(new THREE.MeshStandardMaterial({ color: 0x5c3a2a, roughness: .9 })), 'plate', { coat: '.05' }), y = bounce(new THREE.MeshStandardMaterial({ color: 0xc98a1e, roughness: .7 })); this.barges = [];
    for (let i = 0; i < 4; i++) { const g = new THREE.Group(), b = new Beams(), hull = new THREE.Mesh(new THREE.BoxGeometry(17, 4, 46).translate(0, .6, 0), rust), cab = new THREE.Mesh(new THREE.BoxGeometry(8, 7, 9).translate(0, 6, 12), y), tip = V(0, 58, -32); for (const s of [-1, 1]) { b.add(V(s * 3, 3, 6), tip, .7); b.add(V(s * 3, 3, 6), V(0, 30, 16), .6); } for (let k = 1; k < 9; k++) { const t = k / 9, w = 3 * (1 - t), p = V(0, 3, 6).lerp(tip, t); b.add(V(-w, p.y, p.z), V(w, p.y, p.z), .35); } b.add(V(0, 30, 16), tip, .18); b.add(tip, V(0, 22, -32), .16); b.add(V(-1.6, 22, -32), V(1.6, 22, -32), 2.2); const a = b.build(y); hull.castShadow = cab.castShadow = true; g.add(hull, cab, a); G.add(g); this.barges.push(g); } return this.kept.works = G;
  }
  setMonth(t) {
    const P = this.parts(); this.month = t; for (const l of P.list) { let a = 0, b = l.n; while (a < b) { const m = a + b >> 1; l.t[m] <= t ? a = m + 1 : b = m; } if (l.a) { l.m.count = a; l.m.visible = a > 0; } else { l.g.setDrawRange(0, a * 3); l.m.visible = a > 0; } }
    P.plane.constant = lerp(4, TOWER_H + 8, clamp((t - 14) / 5)); P.tower.visible = t > 14; P.lamps.visible = P.shore.visible = t > 41.4; P.cars.visible = t >= 41.95; const d = new Date(Date.UTC(1954, 4 + Math.floor(t), 15)); this.read(d.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })); this.say(BUILD.findLast(b => t >= b[0])[1]); if (this.bar && document.activeElement !== this.bar) this.bar.value = t; else if (this.auto && this.bar) this.bar.value = t;
    // where the cranes are needed: the tower piers, then the approaches, then under the span that is being hung
    if (this.barges) { const h = t < 11 ? [-TOWER, TOWER, t < 6 ? -BENT : -ANCHOR - 20, t < 6 ? BENT : ANCHOR + 20] : t < 19 ? [-TOWER, TOWER, -lerp(1400, 2900, clamp((t - 12) / 6)), lerp(1400, 2200, clamp((t - 12) / 6))] : t < 30 ? [-2500, 2000, -1800, 1650] : [-1, 1, -1, 1].map((s, i) => { const k = clamp((t - 33) / 4.6), e = i < 2 ? -1 : 1; return s * (TOWER + e * k * (e < 0 ? TOWER - 40 : BENT - TOWER - 40)); }); this.barges.forEach((b, i) => { b.visible = t < 41; const p = at(h[i], 52, 0); b.position.lerp(p, this.placed ? .06 : 1); b.position.y = Math.sin(U.uTime.value * .8 + i * 2) * .15; b.rotation.y = -AXIS + Math.PI / 2; }); this.placed = true; }
  }
  tick_build(dt) { if (this.failed) return; this.sail(dt); if (this.auto) { const t = Math.min(42, this.month + dt * (this.month > 8.5 && this.month < 11.5 || this.month > 29.5 && this.month < 32.5 ? 2.4 : 1.05)); this.setMonth(t); if (t >= 42) { this.auto = false; this.play.textContent = 'Again'; } } else this.setMonth(this.month); }
  shut_build() { const P = this.kept.parts, c = this.c; if (!P) return; for (const l of P.list) { l.m.visible = true; if (l.a) { l.m.instanceMatrix.array.set(l.was); l.m.instanceMatrix.needsUpdate = true; l.m.count = l.n; } else l.m.geometry = l.old; } P.tower.material.clippingPlanes = null; P.tower.material.needsUpdate = true; P.tower.visible = P.lamps.visible = P.shore.visible = P.cars.visible = true; if (this.fleet) c.scene.remove(this.fleet.G); if (this.kept.works) c.scene.remove(this.kept.works); this.bar = null; this.placed = false; }
}

const PIER = 1.9;   // how high the old dock lies above the lake
const JULY = { drain: new Date('2026-07-10T22:20:00Z'), build: new Date('2026-07-10T20:10:00Z'), before: new Date('2026-07-10T14:40:00Z') };

// ── Words ──
const TITLE = { drain: 'Drain the Straits', build: 'Build the bridge', before: 'Before the bridge' };
const DRAIN = [[0, 'This is the real lake bed, measured by sonar. Press “Drain it” or move the slider to let the water out.'], [12, 'The shallows come out first. The ice age left this shelf of stone and clay.'], [45, 'The first wreck is out of the water: the Cedarville, a 604-foot freighter that sank in fog in 1965.'], [90, 'The wooden wrecks appear. Ships have been lost here since the 1800s.'], [135, 'The feet of the bridge’s towers are standing dry on the slope.'], [170, 'An old river valley comes out. About 10,000 years ago the lakes were hundreds of feet lower, and a river ran through here.'], [235, 'The river again, in its own bed. It ran east, and dropped over a waterfall near Mackinac Island that now lies under water.'], [290, 'Nearly empty. The deepest water under the bridge is close to 300 feet.']];
const WHEN = { Cedarville: 'Sank 1965', Minneapolis: 'Sank 1894', 'William Young': 'Sank 1891', 'M. Stalker': 'Sank 1886', 'Eber Ward': 'Sank 1909' };
const WRECK = { Cedarville: 'The Cedarville hit another ship in fog on May 7, 1965, and ten of her crew died. She was 604 feet long and lies broken in two, almost upside down.', Minneapolis: 'The steamer Minneapolis was cut open by ice and sank on April 4, 1894. Her crew got off in time. She lies 500 feet from where the south tower stands now.', 'William Young': 'The schooner barge William Young filled through leaking seams and sank on October 5, 1891. Her coal is still on board.', 'M. Stalker': 'The schooner M. Stalker was at anchor in a gale when a barge struck her on November 5, 1886. Her crew rowed to Mackinaw City.', 'Eber Ward': 'The steamer Eber Ward was cut open by ice on April 20, 1909, and sank in ten minutes. Five of her crew died.' };
const BEFORE = ['Until 1957 the only way to drive to the Upper Peninsula was to put your car on a state ferry. They ran for 34 years.', 'In summer the wait could be ten hours, in a line of cars seven miles long. Deer season was just as bad.', 'Over the years there were eight state ferries. The biggest could take 150 cars.', 'The biggest, the Vacationland, came in 1952. She was 360 feet long and broke the ice herself in winter.', 'This is where the bridge stands now. People argued for 70 years over whether one could be built here at all.', 'The last state ferries stopped on November 1, 1957, the day the bridge opened.'];
const BUILD = [[0, 'Work begins in May 1954. First come the foundations: steel rings are sunk to solid rock, as deep as 206 feet.'], [9, 'Winter. Ice stops the work on the water until spring.'], [12, 'The piers for the approaches go in, one after another, from both shores.'], [14, 'The two main towers rise, in about five months, to 552 feet above the water.'], [19.5, 'The steel spans of the approaches reach out from the land.'], [26, 'The main cables are spun in place, wire by wire: 12,580 wires in each, 42,000 miles in all.'], [30, 'Another winter. The cables wait for the road.'], [32.6, 'The roadway’s steel is lifted from barges and hung on the cables, working out from both towers.'], [37.6, 'The road goes down, from both ends to the middle.'], [41, 'The last paint, lamps and lines. More than 11,000 people had a part in the work, and five men died building it.'], [41.95, 'November 1, 1957: the Mackinac Bridge opens to traffic, on schedule.']];
