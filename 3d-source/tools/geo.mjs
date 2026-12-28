// Builds the terrain data for the 3D view from open data:
//   shoreline, buildings, roads: OpenStreetMap (ODbL) · heights: AWS Terrain Tiles (USGS 3DEP) · photo: USGS National Map (public domain)
// Local frame in metres: x = east, n = north of the bridge's main-span midpoint.
import fs from 'node:fs'; import zlib from 'node:zlib'; import sharp from 'sharp';
const HERE = import.meta.dirname, OUT = HERE + '/../public/geo'; fs.mkdirSync(OUT, { recursive: true });
const CACHE = HERE + '/cache'; fs.mkdirSync(CACHE, { recursive: true });
const O = { lat: 45.81535, lon: -84.72794 }, R = Math.PI / 180;
const MLAT = 111132.92 - 559.82 * Math.cos(2 * O.lat * R) + 1.175 * Math.cos(4 * O.lat * R);
const MLON = 111412.84 * Math.cos(O.lat * R) - 93.5 * Math.cos(3 * O.lat * R);
const X = lon => (lon - O.lon) * MLON, N = lat => (lat - O.lat) * MLAT;
const LAT = n => O.lat + n / MLAT, LON = x => O.lon + x / MLON;
const WATER = 176.4;
const J = f => JSON.parse(fs.readFileSync(HERE + '/' + f));
const tx = (lon, z) => (lon + 180) / 360 * 2 ** z, ty = (lat, z) => (1 - Math.asinh(Math.tan(lat * R)) / Math.PI) / 2 * 2 ** z;
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); })); }

async function mosaic(kind, z, b) {   // tiles covering the box, stitched to one raw RGB image
  const x0 = Math.floor(tx(LON(b.x0), z)), x1 = Math.floor(tx(LON(b.x1), z)), y0 = Math.floor(ty(LAT(b.n1), z)), y1 = Math.floor(ty(LAT(b.n0), z));
  const W = (x1 - x0 + 1) * 256, H = (y1 - y0 + 1) * 256, buf = Buffer.alloc(W * H * 3), jobs = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) jobs.push([x, y]);
  let miss = 0;
  await pool(jobs, 12, async ([x, y]) => {
    const f = `${CACHE}/${kind}_${z}_${x}_${y}`;
    if (!fs.existsSync(f)) {
      const u = kind === 'dem' ? `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png` : `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`;
      for (let t = 0; t < 4; t++) try { const r = await fetch(u, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw 0; fs.writeFileSync(f, Buffer.from(await r.arrayBuffer())); break; } catch { await new Promise(r => setTimeout(r, 400 * (t + 1))); }
    }
    if (!fs.existsSync(f)) { miss++; return; }
    const raw = await sharp(f).resize(256, 256).removeAlpha().toColourspace('srgb').raw().toBuffer();
    for (let j = 0; j < 256; j++) raw.copy(buf, (((y - y0) * 256 + j) * W + (x - x0) * 256) * 3, j * 768, j * 768 + 768);
  });
  console.log(kind, z, jobs.length, 'tiles, missing', miss);
  return { buf, W, H, px: x => (tx(LON(x), z) - x0) * 256 - .5, py: n => (ty(LAT(n), z) - y0) * 256 - .5 };
}
// The two lakes meet along a straight line across the Straits: that is a border, not a shore, so leave it out
const shore = J('shore.json').elements.filter(e => e.geometry).map(e => e.geometry.filter(Boolean).map(p => [X(p.lon), N(p.lat)]))
  .filter(l => { const seg = l.slice(1).map((p, i) => Math.hypot(p[0] - l[i][0], p[1] - l[i][1])); return !(Math.max(...seg) > 1500 && l.some(p => Math.abs(p[1]) < 4000 && p[0] < 0 && p[0] > -6000)); })
  // OSM maps the bridge's two anchor blocks as islets; the 3D bridge has its own
  .filter(l => !l.every(p => Math.abs(p[0]) < 260 && Math.abs(p[1]) < 1500));

function landMask(b, cell) {   // draw the shoreline as a wall, then flood the lake from open water; what stays dry is land
  const W = Math.round((b.x1 - b.x0) / cell), H = Math.round((b.n1 - b.n0) / cell), m = new Uint8Array(W * H).fill(1);
  const wall = new Uint8Array(W * H);
  for (const l of shore) for (let i = 1; i < l.length; i++) {
    const [ax, an] = l[i - 1], [bx, bn] = l[i], k = Math.ceil(Math.hypot(bx - ax, bn - an) / cell * 2.5) || 1;
    for (let t = 0; t <= k; t++) { const c = Math.floor((ax + (bx - ax) * t / k - b.x0) / cell), r = Math.floor((b.n1 - (an + (bn - an) * t / k)) / cell); if (c >= 0 && r >= 0 && c < W && r < H) wall[r * W + c] = 1; }
  }
  const st = [Math.floor((b.n1 - 0) / cell) * W + Math.floor((0 - b.x0) / cell)]; m[st[0]] = 0;
  while (st.length) { const p = st.pop(), c = p % W, r = (p / W) | 0;
    if (c > 0 && m[p - 1] && !wall[p - 1]) { m[p - 1] = 0; st.push(p - 1); } if (c < W - 1 && m[p + 1] && !wall[p + 1]) { m[p + 1] = 0; st.push(p + 1); }
    if (r > 0 && m[p - W] && !wall[p - W]) { m[p - W] = 0; st.push(p - W); } if (r < H - 1 && m[p + W] && !wall[p + W]) { m[p + W] = 0; st.push(p + W); } }
  return { m, W, H };
}
function edt(m, W, H, target) {   // exact Euclidean distance (cells) to the nearest cell equal to target
  const INF = 1e12, g = new Float64Array(W * H); for (let i = 0; i < g.length; i++) g[i] = m[i] === target ? 0 : INF;
  const pass = (n, get, set) => { const f = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1); for (let q = 0; q < n; q++) f[q] = get(q);
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) { let s; do { const p = v[k]; s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p); } while (s <= z[k] && --k > -1); k++; v[k] = q; z[k] = s; z[k + 1] = INF; }
    k = 0; for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; const d = q - v[k]; set(q, d * d + f[v[k]]); } };
  for (let c = 0; c < W; c++) pass(H, q => g[q * W + c], (q, v) => g[q * W + c] = v);
  for (let r = 0; r < H; r++) pass(W, q => g[r * W + q], (q, v) => g[r * W + q] = v);
  return g.map(Math.sqrt);
}
const masks = {};
async function terrain(name, b, cell, zd) {
  const { m, W, H } = landMask(b, cell); masks[name] = { m, W, H, b, cell };
  const inL = edt(m, W, H, 0), inW = edt(m, W, H, 1), dem = await mosaic('dem', zd, b), out = new Int16Array(W * H);
  const e = (x, y) => { x = Math.min(dem.W - 1, Math.max(0, x)); y = Math.min(dem.H - 1, Math.max(0, y)); const i = (y * dem.W + x) * 3; return dem.buf[i] * 256 + dem.buf[i + 1] + dem.buf[i + 2] / 256 - 32768; };
  let land = 0, top = 0;
  for (let r = 0; r < H; r++) { const fy = dem.py(b.n1 - (r + .5) * cell), y = Math.floor(fy), v = fy - y;
    for (let c = 0; c < W; c++) { const i = r * W + c; let h;
      if (m[i]) { const fx = dem.px(b.x0 + (c + .5) * cell), x = Math.floor(fx), u = fx - x;
        h = (e(x, y) * (1 - u) + e(x + 1, y) * u) * (1 - v) + (e(x, y + 1) * (1 - u) + e(x + 1, y + 1) * u) * v - WATER;
        const d = (inL[i] - .5) * cell; h = Math.max(h, Math.min(1.6, d * .06)); h = Math.min(h, d * .9 + .3); land++; top = Math.max(top, h);
      } else h = -Math.min(60, (inW[i] - .5) * cell * .05);
      out[i] = Math.round(h * 50); } }   // 2 cm steps, water negative (distance to shore × 0.05)
  fs.writeFileSync(`${OUT}/${name}.bin`, zlib.gzipSync(Buffer.from(out.buffer), { level: 9 }));
  console.log(name, W, H, 'land', (land / W / H * 100).toFixed(1) + '%', 'top', top.toFixed(0) + ' m'); masks[name].h = out;
  return { file: name, w: W, h: H, cell, ...b };
}
async function photo(name, b, z, w, q) {
  const h = Math.round(w * (b.n1 - b.n0) / (b.x1 - b.x0)), s = await mosaic('img', z, b), out = Buffer.alloc(w * h * 3), sx = Array.from({ length: w }, (_, c) => s.px(b.x0 + (c + .5) / w * (b.x1 - b.x0)));
  for (let r = 0; r < h; r++) { const fy = Math.min(s.H - 1.001, Math.max(0, s.py(b.n1 - (r + .5) / h * (b.n1 - b.n0)))), y = fy | 0, v = fy - y;
    for (let c = 0; c < w; c++) { const fx = Math.min(s.W - 1.001, Math.max(0, sx[c])), x = fx | 0, u = fx - x, i = (y * s.W + x) * 3, o = (r * w + c) * 3;
      for (let k = 0; k < 3; k++) out[o + k] = (s.buf[i + k] * (1 - u) + s.buf[i + 3 + k] * u) * (1 - v) + (s.buf[i + s.W * 3 + k] * (1 - u) + s.buf[i + s.W * 3 + 3 + k] * u) * v; } }
  await sharp(out, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: q, mozjpeg: true }).toFile(`${OUT}/${name}.jpg`);
  return { buf: out, w, h };
}
const far = { x0: -26000, x1: 30000, n0: -20000, n1: 16000 }, near = { x0: -6000, x1: 6000, n0: -5500, n1: 6500 };
const [tf, tn, , pn] = await Promise.all([terrain('far', far, 40, 12), terrain('near', near, 10, 14), photo('far', far, 13, 4096, 80), photo('near', near, 15, 4096, 82)]);

const M = masks.near, hAt = (x, n) => { const c = Math.floor((x - near.x0) / 10), r = Math.floor((near.n1 - n) / 10); return c < 0 || r < 0 || c >= M.W || r >= M.H ? -99 : M.h[r * M.W + c] / 50; };
const hash = i => { const s = Math.sin(i * 127.1) * 43758.5453; return s - Math.floor(s); };
const built = new Uint8Array(1200 * 1200), blds = [];
for (const e of J('bld.json').elements) { const p = (e.geometry || []).map(q => [X(q.lon), N(q.lat)]); if (p.length < 4) continue; p.pop();
  let a = 0; p.forEach(([x, n], i) => { const [x2, n2] = p[(i + 1) % p.length]; a += x * n2 - x2 * n; }); a /= 2; if (Math.abs(a) < 25) continue; if (a < 0) p.reverse();
  const cx = p.reduce((s, q) => s + q[0], 0) / p.length, cn = p.reduce((s, q) => s + q[1], 0) / p.length, g = hAt(cx, cn); if (g < 0) continue;
  const t = e.tags || {}, A = Math.abs(a), lv = parseFloat(t['building:levels']), h = parseFloat(t.height) || (lv ? lv * 3.1 + 1 : A > 700 ? 7 : A > 200 ? 5.5 : 3.6 + hash(e.id % 9973) * 2);
  blds.push([+h.toFixed(1), +g.toFixed(1), ...p.flatMap(q => [Math.round(q[0] * 10) / 10, Math.round(q[1] * 10) / 10])]);
  for (const [x, n] of [[cx, cn], ...p]) for (let dx = -10; dx <= 10; dx += 10) for (let dn = -10; dn <= 10; dn += 10) { const c = Math.floor((x + dx - near.x0) / 10), r = Math.floor((near.n1 - n - dn) / 10); if (c >= 0 && r >= 0 && c < 1200 && r < 1200) built[r * 1200 + c] = 1; } }
fs.writeFileSync(OUT + '/buildings.json', JSON.stringify(blds));
const lamps = [];
for (const e of J('roads.json').elements) { let carry = 0; const g = e.geometry.map(p => [X(p.lon), N(p.lat)]), step = /motorway/.test(e.tags.highway) ? 90 : 60;
  for (let i = 1; i < g.length; i++) { const dx = g[i][0] - g[i - 1][0], dn = g[i][1] - g[i - 1][1], L = Math.hypot(dx, dn); for (let s = carry; s < L; s += step) { const x = g[i - 1][0] + dx * s / L - dn / L * 6, n = g[i - 1][1] + dn * s / L + dx / L * 6, h = hAt(x, n); if (h > .3) lamps.push(Math.round(x), Math.round(n), Math.round(h * 10)); carry = s + step - L; } if (carry < 0) carry = 0; } }
fs.writeFileSync(OUT + '/lamps.json', JSON.stringify(lamps));
const trees = [];   // where the photo is dark green
for (let i = 0; i < 900000 && trees.length < 42000 * 3; i++) { const x = near.x0 + hash(i * 1.37) * 12000, n = near.n0 + hash(i * 2.11 + 7) * 12000, h = hAt(x, n); if (h < .8) continue;
  const c = Math.floor((x - near.x0) / 10), r = Math.floor((near.n1 - n) / 10); if (built[r * 1200 + c]) continue;
  const o = (Math.floor((near.n1 - n) / 12000 * pn.h) * pn.w + Math.floor((x - near.x0) / 12000 * pn.w)) * 3, [R0, G, B] = [pn.buf[o], pn.buf[o + 1], pn.buf[o + 2]];
  if (G > R0 + 3 && G > B + 3 && R0 + G + B < 270) trees.push(Math.round(x), Math.round(n), Math.round(h * 10)); }
fs.writeFileSync(OUT + '/trees.bin', zlib.gzipSync(Buffer.from(new Int16Array(trees).buffer)));
fs.writeFileSync(OUT + '/meta.json', JSON.stringify({ origin: O, mLat: MLAT, mLon: MLON, far: tf, near: tn }));
console.log('buildings', blds.length, 'lamps', lamps.length / 3, 'trees', trees.length / 3); 
