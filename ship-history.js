/*!
 * Mackinac Bridge Ship Tracker
 * Copyright (c) 2026 Kevin Salazar Fernandes. All rights reserved.
 * Proprietary and confidential -- see LICENSE.
 */
// ship-history.js — where every ship was in the last 24 hours, for the time slider in the 3D view.
//
// Every position the site shows is noted in memory, thinned out, and saved every two minutes to the collection
// `ship_history`, one document per hour, which the database deletes by itself a day later:
//   { _id: '2026-12-30T14', at, ships: { mmsi: { name, dimension, points: [[seconds, lat, lon, knots, course, heading], ...] } } }
// Around a pass the finer track of pass-tracks.js is used instead. Nothing here may ever stop the tracker.

const HOUR = 3600e3, KEEP = 24 * HOUR;
const MOVING_MS = 20e3, STILL_MS = 5 * 60e3;   // how often a position is kept: under way, and lying still
const hourOf = t => new Date(t).toISOString().slice(0, 13);

class ShipHistory {
  constructor() { this.ships = new Map(); this.store = null; this.dirty = new Set(); }   // mmsi → { name, dimension, points: [{ t, p: [lat, lon, knots, course, heading] }] }

  async start(store, now = Date.now()) {
    try {
      await store.createIndex({ at: 1 }, { expireAfterSeconds: (KEEP + 2 * HOUR) / 1000 });
      const docs = await store.find({ at: { $gte: new Date(now - KEEP - HOUR) } }).sort({ at: 1 }).toArray(), heard = this.ships; this.ships = new Map();
      for (const d of docs) for (const [m, s] of Object.entries(d.ships || {})) { const o = this.ship(+m); o.name = s.name || o.name; o.dimension = s.dimension || o.dimension; const t0 = new Date(d.at).getTime(); for (const q of s.points) o.points.push({ t: t0 + q[0] * 1000, p: q.slice(1) }); }
      for (const [m, s] of heard) { const o = this.ship(m), last = o.points.length ? o.points[o.points.length - 1].t : 0; o.name = s.name || o.name; o.dimension = s.dimension || o.dimension; o.points.push(...s.points.filter(q => q.t > last)); }
    } catch (e) { console.error('🕰️ history setup:', e.message); }
    this.store = store;
  }
  ship(mmsi) { let s = this.ships.get(mmsi); if (!s) this.ships.set(mmsi, s = { name: null, dimension: null, points: [] }); return s; }

  note(mmsi, name, dimension, f) {
    if (!mmsi || !Number.isFinite(f.t) || !Number.isFinite(f.lat) || !Number.isFinite(f.lon) || Math.abs(f.lat) > 90 || Math.abs(f.lon) > 180) return;
    const s = this.ship(mmsi), last = s.points[s.points.length - 1], v = f.speed || 0; if (name) s.name = name; if (dimension) s.dimension = dimension;
    if (last && f.t - last.t < (v > .5 || last.p[2] > .5 ? MOVING_MS : STILL_MS)) return;   // too soon, or an old copy arriving late
    s.points.push({ t: f.t, p: [f.lat, f.lon, v, f.course ?? null, f.heading ?? null] }); this.dirty.add(hourOf(f.t));
  }

  async tick(now = Date.now()) {
    for (const [m, s] of this.ships) { while (s.points.length && s.points[0].t < now - KEEP - HOUR) s.points.shift(); if (!s.points.length) this.ships.delete(m); }
    if (!this.store) return; const hours = [...this.dirty]; this.dirty.clear();
    for (const h of hours) {
      const t0 = Date.parse(h + ':00:00Z'), ships = {}; if (t0 < now - KEEP) continue;
      for (const [m, s] of this.ships) { const l = s.points.filter(q => q.t >= t0 && q.t < t0 + HOUR); if (l.length) ships[m] = { name: s.name, dimension: s.dimension, points: l.map(q => [Math.round((q.t - t0) / 1000), ...q.p]) }; }
      try { await this.store.replaceOne({ _id: h }, { at: new Date(t0), ships }, { upsert: true }); } catch (e) { console.error('🕰️ history save:', e.message); this.dirty.add(h); }
    }
  }
  read(passes, hide, now = Date.now()) { return pack(this.ships, passes, hide, now); }
}

// What the page gets: the ships of the last 24 hours, positions in seconds since `from`, no ID numbers.
// passes: documents of pass-tracks.js, whose fine track takes the place of the coarse one while it lasts
function pack(ships, passes, hide = () => false, now = Date.now()) {
  const from = now - KEEP, all = new Map(); for (const [m, s] of ships) all.set(+m, { name: s.name, dimension: s.dimension, points: s.points });
  for (const d of passes || []) {
    if (!d.points || !d.points.length) continue; const fine = []; for (const q of d.points) { const t = d.t0 + q[0] * 1000; if (!fine.length || t - fine[fine.length - 1].t >= 10e3) fine.push({ t, p: q.slice(1) }); }
    const a = fine[0].t, b = fine[fine.length - 1].t, s = all.get(+d.mmsi) || { points: [] };
    all.set(+d.mmsi, { name: s.name || d.name, dimension: s.dimension || d.dimension, points: s.points.filter(q => q.t < a - 5e3 || q.t > b + 5e3).concat(fine).sort((x, y) => x.t - y.t) });
  }
  const out = [];
  for (const [m, s] of all) { const l = s.points.filter(q => q.t >= from && q.t <= now + 5e3); if (l.length < 2 || hide(m, s.name)) continue; const d = s.dimension;
    out.push({ name: s.name || 'Unknown ship', dim: d && (d.A || d.B) ? [d.A, d.B, d.C, d.D] : null, points: l.map(q => [Math.round((q.t - from) / 1000), ...q.p.map(v => v ?? null)]) }); }
  return { from, to: now, ships: out };
}

// The weather of each hour, in the words of Open-Meteo's `current` answer: [{ t, temperature_2m, weather_code, ... }, ...]
const PAST_WEATHER = 'https://api.open-meteo.com/v1/forecast?latitude=45.815&longitude=-84.728&hourly=temperature_2m,weather_code,cloud_cover,wind_speed_10m,wind_gusts_10m,wind_direction_10m,visibility,snow_depth&past_hours=25&forecast_hours=1&timeformat=unixtime&wind_speed_unit=mph&temperature_unit=fahrenheit';
let sky = { at: 0, asked: 0, hours: null };
async function pastWeather(now = Date.now()) {
  if (now - sky.at > 30 * 60e3 && now - sky.asked > 60e3) {
    sky.asked = now;
    try { const r = await fetch(PAST_WEATHER, { signal: AbortSignal.timeout(5000) }); if (!r.ok) throw new Error('HTTP ' + r.status); const { time, ...v } = (await r.json()).hourly; sky.hours = time.map((t, i) => Object.assign({ t: t * 1000 }, ...Object.keys(v).map(k => ({ [k]: v[k][i] })))); sky.at = now; }
    catch (e) { console.error('🕰️ past weather:', e.message); }
  }
  return sky.hours && now - sky.at < 6 * HOUR ? sky.hours : null;
}

module.exports = { ShipHistory, pack, pastWeather, SAVE_MS: 2 * 60e3 };
