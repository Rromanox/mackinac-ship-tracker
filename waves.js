// Waves in the Straits right now, for the 3D view: { height (m), period (s), from (degrees), source }.
// There is no wave buoy here in winter, so these are hourly model values: Open-Meteo's marine model just west of the bridge,
// or, when that is busy, the National Weather Service's own grid at the bridge. Free, no key. Asked at most every 30 minutes.
const MARINE = 'https://marine-api.open-meteo.com/v1/marine?latitude=45.82&longitude=-84.75&current=wave_height,wave_period,wave_direction';
const NWS = 'https://api.weather.gov/gridpoints/APX/55,98';
const HOLD = 30 * 60 * 1000, STALE = 3 * 60 * 60 * 1000;
const ask = async url => { const r = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'weather-client/1.0' } }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
const good = w => Number.isFinite(w.height) && w.height >= 0 && w.height < 15 && Number.isFinite(w.period) && w.period >= 0 && Number.isFinite(w.from);

// a value from the Weather Service's list of { validTime: "start/PT3H", value }
function valueAt(list, now) {
  for (const v of list?.values || []) {
    const [start, len] = v.validTime.split('/'), m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?)?/.exec(len) || [], from = Date.parse(start), to = from + ((+m[1] || 0) * 24 + (+m[2] || 0)) * 3600000;
    if (now >= from && now < to) return v.value;
  }
  return NaN;
}
async function marine() { const c = (await ask(MARINE)).current; return { height: c.wave_height ?? NaN, period: c.wave_period ?? NaN, from: c.wave_direction ?? NaN, source: 'Open-Meteo' }; }
async function service() { const p = (await ask(NWS)).properties, now = Date.now(); return { height: valueAt(p.waveHeight, now), period: valueAt(p.wavePeriod, now), from: valueAt(p.waveDirection, now), source: 'National Weather Service' }; }

let last = null, at = 0, tried = 0, busy = null;
async function read() {
  tried = Date.now();
  for (const src of [marine, service]) { try { const w = await src(); if (!good(w)) throw new Error('no reading'); last = w; at = Date.now(); return; } catch (e) { console.error('🌊 waves:', src.name, e.message); } }
}
async function waves() {
  const now = Date.now();
  if (now - at > HOLD && now - tried > 60000 && !busy) busy = read().finally(() => { busy = null; });
  if (busy) await busy;
  return last && Date.now() - at < STALE ? last : null;
}
module.exports = { waves, valueAt, good };
