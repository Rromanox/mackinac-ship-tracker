// Currents and ice in the Straits, for the page /water. Both are free NOAA data, without a key, asked only while someone looks at the page.
// Currents: the surface layer of NOAA's Lake Michigan and Huron model (LMHOFS), which runs four times a day. Frames 3 hours apart, from
//   12 hours before the run to 48 hours after it. u (to the east) and v (to the north) in cm/s, one signed byte each; -128 is land.
// Ice: NOAA Great Lakes Environmental Research Laboratory's daily chart from satellites, percent of the water covered; 255 is land.
const DAP = 'https://opendap.co-ops.nos.noaa.gov/thredds/dodsC/NOAA/LMHOFS/MODELS/';
const ICE = 'https://apps.glerl.noaa.gov/erddap/griddap/GL_Ice_Concentration_GCS.dods?ice_concentration';
const TEMP = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=latest&station=9075080&product=water_temperature&units=english&time_zone=gmt&format=json';
const R0 = 402, R1 = 437, C0 = 298, C1 = 374, H = R1 - R0 + 1, W = C1 - C0 + 1;   // the part of the model's grid that the page shows
const HOUR = 36e5, pad = (n, k = 2) => String(n).padStart(k, '0');
const zlib = require('zlib');
async function get(url) { const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'weather-client/1.0' } }); if (!r.ok) throw new Error('HTTP ' + r.status); return Buffer.from(await r.arrayBuffer()); }
// The n-th block of `size` big-endian floats in an OPeNDAP answer: every block starts with its length, twice
function block(buf, size, n = 0) {
  const mark = Buffer.alloc(8); mark.writeUInt32BE(size, 0); mark.writeUInt32BE(size, 4); let i = buf.indexOf('\nData:\n') + 7; if (i < 7) throw new Error('no data in the answer');
  for (;;) { i = buf.indexOf(mark, i); if (i < 0) throw new Error('short answer'); if (!n--) break; i += 8 + size * 4; }
  if (buf.length < i + 8 + size * 4) throw new Error('short answer');
  return k => buf.readFloatBE(i + 8 + k * 4);
}
async function frame(run, kind, hour) {
  const d = new Date(run), ymd = d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()), at = `%5B0%5D%5B0%5D%5B${R0}:1:${R1}%5D%5B${C0}:1:${C1}%5D`;
  const b = await get(`${DAP}${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/lmhofs.t${pad(d.getUTCHours())}z.${ymd}.regulargrid.${kind}${pad(hour, 3)}.nc.dods?u_eastward${at},v_northward${at}`);
  const u = block(b, W * H, 0), v = block(b, W * H, 1), out = Buffer.alloc(W * H * 2);
  for (let k = 0; k < W * H; k++) { const x = u(k), y = v(k), dry = !(Math.abs(x) < 9 && Math.abs(y) < 9); for (const [j, q] of [[k, x], [k + W * H, y]]) out.writeInt8(dry ? -128 : Math.max(-127, Math.min(127, Math.round(q * 100))), j); }
  return out;
}
async function readCurrents(now = Date.now()) {
  let run = Math.floor(now / (6 * HOUR)) * 6 * HOUR;
  for (let i = 0; ; i++, run -= 6 * HOUR) { try { await frame(run, 'f', 48); break; } catch (e) { if (i === 4) throw e; } }   // the newest run that is complete
  const want = [[run - 6 * HOUR, 'n', 0, -12], [run - 6 * HOUR, 'n', 3, -9]]; for (let h = -6; h <= 0; h += 3) want.push([run, 'n', h + 6, h]); for (let h = 3; h <= 48; h += 3) want.push([run, 'f', h, h]);
  const got = []; let i = 0; await Promise.all([0, 1, 2, 3].map(async () => { while (i < want.length) { const w = want[i++]; try { got.push([run + w[3] * HOUR, await frame(w[0], w[1], w[2])]); } catch (e) { /* one hour may be missing */ } } }));
  if (got.length < 12) throw new Error('only ' + got.length + ' hours'); got.sort((a, b) => a[0] - b[0]);
  return { run, times: got.map(g => g[0]), w: W, h: H, lat: 41.6 + R0 / 100, lon: -88.06 + C0 / 100, step: .01, gz: zlib.gzipSync(Buffer.concat(got.map(g => g[1])), { level: 9 }).toString('base64') };
}
async function readIce(now = Date.now()) {   // this winter so far, from December 1
  const d = new Date(now), y = d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  if (d.getUTCMonth() >= 5 && d.getUTCMonth() < 11) return { from: null, days: [] };   // no ice charts in summer
  const b = await get(`${ICE}%5B(${y}-12-01T12:00:00Z):1:(last)%5D%5B(45.55):1:(46.1)%5D%5B(-85.45):1:(-84.0)%5D`), m = /\[time = (\d+)\]\[latitude = (\d+)\]\[longitude = (\d+)\]/.exec(b.toString('latin1', 0, 900)); if (!m) throw new Error('unknown answer');
  const [n, h, w] = m.slice(1).map(Number), ice = block(b, n * h * w), times = b.indexOf('\nData:\n') + 7 + 8 + n * h * w * 4 + 8, t = k => b.readDoubleBE(times + k * 8), la = b.readDoubleBE(times + n * 8 + 8), lo = b.readDoubleBE(times + n * 8 + 8 + h * 8 + 8), out = Buffer.alloc(n * h * w); for (let k = 0; k < out.length; k++) { const q = ice(k); out[k] = q >= 0 && q <= 100 ? Math.round(q) : 255; }
  return { days: Array.from({ length: n }, (_, k) => new Date(t(k) * 1000).toISOString().slice(0, 10)), w, h, lat: la, lon: lo, step: .0140155, gz: zlib.gzipSync(out, { level: 9 }).toString('base64') };
}
async function readTemp() { const j = JSON.parse((await get(TEMP)).toString()), d = j.data && j.data[0]; if (!d || !Number.isFinite(+d.v)) throw new Error('no reading'); const at = Date.parse(d.t.replace(' ', 'T') + 'Z'); if (Date.now() - at > 12 * HOUR) throw new Error('old reading'); return { f: +d.v, at }; }

// Each answer is kept and read again after `hold`; when NOAA does not answer, the last one is good for `stale`
const keep = (read, hold, stale) => { let last = null, at = 0, tried = 0, busy = null; return async () => {
  const now = Date.now(); if (now - at > hold && now - tried > 3 * 6e4) { tried = now; busy = read().then(r => { last = r; at = Date.now(); }, e => console.error('💧 ' + read.name + ':', e.message)).finally(() => { busy = null; }); }
  if (busy && !last) await busy; return last && Date.now() - at < stale ? last : null; }; };
module.exports = { currents: keep(readCurrents, 1.5 * HOUR, 30 * HOUR), ice: keep(readIce, 6 * HOUR, 96 * HOUR), temp: keep(readTemp, 20 * 6e4, 6 * HOUR), readCurrents, readIce, readTemp };
