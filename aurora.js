// How strong the northern lights are, for the 3D view: { kp, hours: [[time, kp], ...], source }.
// Kp is NOAA's 0 to 9 scale of how stirred up the Earth's magnetic field is. At the Straits the lights can show low in the
// north from about 4, and well up the sky from about 6. Measured for the last week, forecast for the next days. Free, no key.
// Asked at most every 15 minutes.
const TABLE = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json', NOW = 'https://services.swpc.noaa.gov/json/planetary_k_index_1m.json';
const HOLD = 15 * 60e3, STALE = 6 * 3600e3, BLOCK = 3 * 3600e3;
const ask = async url => { const r = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'weather-client/1.0' } }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
const good = k => Number.isFinite(k) && k >= 0 && k <= 9, utc = s => Date.parse(String(s).replace(' ', 'T').replace(/Z?$/, 'Z'));

// table: NOAA's three-hour blocks; minutes: its estimate for each of the last minutes
function read(table, minutes, now = Date.now()) {
  const hours = (Array.isArray(table) ? table : []).map(r => [utc(r.time_tag), +r.kp]).filter(([t, k]) => Number.isFinite(t) && good(k) && t < now + 36 * 3600e3).sort((a, b) => a[0] - b[0]);
  const fresh = (Array.isArray(minutes) ? minutes : []).map(r => [utc(r.time_tag), +r.estimated_kp]).filter(([t, k]) => good(k) && now - t < 90 * 60e3 && t <= now + 60e3).sort((a, b) => b[0] - a[0])[0];
  const block = hours.filter(([t]) => t <= now && now - t < BLOCK).pop(), kp = fresh ? fresh[1] : block ? block[1] : null;
  return kp === null && !hours.length ? null : { kp, hours, source: 'NOAA Space Weather Prediction Center' };
}

let last = null, at = 0, tried = 0, busy = null;
async function load() {
  tried = Date.now();
  const [a, b] = await Promise.all([TABLE, NOW].map(u => ask(u).catch(e => { console.error('🌌 northern lights:', e.message); return null; }))), r = read(a, b);
  if (r) { last = r; at = Date.now(); }
}
async function aurora() {
  const now = Date.now();
  if (now - at > HOLD && now - tried > 60000 && !busy) busy = load().finally(() => { busy = null; });
  if (busy) await busy;
  return last && Date.now() - at < STALE ? last : null;
}
module.exports = { aurora, read };
