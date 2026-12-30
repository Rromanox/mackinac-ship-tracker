// Waves in the Straits, for the 3D view: { height (m), period (s), from (degrees), source, hours }.
// Now: measured by the buoy just west of the bridge (NDBC 45175) while it is in the water, spring to fall. In winter it is ashore, and hourly
// model values take over: Open-Meteo's marine model at the same spot or, when that is busy, the National Weather Service's own grid at the bridge.
// hours: the last two days, [time (ms), height, period, from], for the time slider and recent passes. Free, no key. Asked at most every 30 minutes.
const BUOY = 'https://www.ndbc.noaa.gov/data/realtime2/45175.txt';
const MARINE = 'https://marine-api.open-meteo.com/v1/marine?latitude=45.82&longitude=-84.75&current=wave_height,wave_period,wave_direction&hourly=wave_height,wave_period,wave_direction&past_days=2&forecast_days=1&timeformat=unixtime';
const NWS = 'https://api.weather.gov/gridpoints/APX/55,98';
const HOLD = 30 * 60 * 1000, STALE = 3 * 60 * 60 * 1000;
const get = async url => { const r = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'weather-client/1.0' } }); if (!r.ok) throw new Error('HTTP ' + r.status); return r; };
const ask = async url => (await get(url)).json();
const good = w => Number.isFinite(w.height) && w.height >= 0 && w.height < 15 && Number.isFinite(w.period) && w.period >= 0 && Number.isFinite(w.from);

// a value from the Weather Service's list of { validTime: "start/PT3H", value }
function valueAt(list, now) {
  for (const v of list?.values || []) {
    const [start, len] = v.validTime.split('/'), m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?)?/.exec(len) || [], from = Date.parse(start), to = from + ((+m[1] || 0) * 24 + (+m[2] || 0)) * 3600000;
    if (now >= from && now < to) return v.value;
  }
  return NaN;
}
// The buoy's table, newest first: YY MM DD hh mm WDIR WSPD GST WVHT DPD APD MWD …, "MM" where there is no reading
function buoyRows(text) {
  const out = []; for (const l of text.split('\n')) { if (!l || l[0] === '#') continue; const c = l.trim().split(/\s+/), n = i => c[i] === 'MM' || c[i] === undefined ? NaN : +c[i];
    const t = Date.UTC(+c[0], +c[1] - 1, +c[2], +c[3], +c[4]), height = n(8), apd = n(10), dpd = n(9), from = Number.isFinite(n(11)) ? n(11) : n(5);
    const w = { t, height, period: Number.isFinite(apd) ? apd : dpd / 1.2, from }; if (Number.isFinite(t) && good(w)) out.push(w); }
  return out;
}
async function buoy() { const rows = buoyRows(await (await get(BUOY)).text()), r = rows[0]; if (!r || Date.now() - r.t > 2 * 3600000) throw new Error('not in the water'); const since = Date.now() - 48 * 3600000; return { height: r.height, period: r.period, from: r.from, source: 'NOAA buoy 45175', hours: rows.filter(x => x.t > since).map(x => [x.t, x.height, x.period, x.from]).reverse() }; }
async function marine() {
  const j = await ask(MARINE), c = j.current, h = j.hourly, hours = (h?.time || []).map((t, i) => [t * 1000, h.wave_height[i], h.wave_period[i], h.wave_direction[i]]).filter(x => x[0] <= Date.now() + 3600000 && good({ height: x[1] ?? NaN, period: x[2] ?? NaN, from: x[3] ?? NaN }));
  return { height: c.wave_height ?? NaN, period: c.wave_period ?? NaN, from: c.wave_direction ?? NaN, source: 'Open-Meteo', hours };
}
async function service() { const p = (await ask(NWS)).properties, now = Date.now(); return { height: valueAt(p.waveHeight, now), period: valueAt(p.wavePeriod, now), from: valueAt(p.waveDirection, now), source: 'National Weather Service', hours: last?.hours || [] }; }

let last = null, at = 0, tried = 0, busy = null;
async function read() {
  tried = Date.now();
  for (const src of [buoy, marine, service]) { try { const w = await src(); if (!good(w)) throw new Error('no reading'); last = w; at = Date.now(); return; } catch (e) { if (src !== buoy) console.error('🌊 waves:', src.name, e.message); } }
}
async function waves() {
  const now = Date.now();
  if (now - at > HOLD && now - tried > 60000 && !busy) busy = read().finally(() => { busy = null; });
  if (busy) await busy;
  return last && Date.now() - at < STALE ? last : null;
}
module.exports = { waves, valueAt, good, buoyRows };
