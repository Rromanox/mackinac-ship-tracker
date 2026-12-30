/*!
 * Mackinac Bridge Ship Tracker
 * Copyright (c) 2026 Kevin Salazar Fernandes. All rights reserved.
 * Proprietary and confidential -- see LICENSE.
 */
// pass-tracks.js — keeps the path of every ship that passes the bridge (collection `pass_tracks`).
//
// Ships near the bridge are remembered in memory. When one passes, everything heard in the 25 minutes before is saved
// at once, then her track is updated every minute until 25 minutes after. One document per pass:
//   { passingId, mmsi, name, direction, at, done, dimension, t0, points: [[seconds after t0, lat, lon, knots, course, heading], ...] }
// Nothing here may ever stop the tracker: every database error is caught and logged.

const SIDE_MS = 25 * 60 * 1000;        // how much of the track is kept on each side of the pass
const NEAR_KM = 20;                    // only ships this close to the bridge are remembered
const STEP_MS = 4500;                  // at most one point about every 5 s
const SAVE_MS = 60 * 1000;
const MAX_PASSES = parseInt(process.env.TRACK_MAX_PASSES) || 4000;   // about 22 KB each; past this the oldest tracks go (the passes stay listed)

// When the ship took the fix. Reports carry the UTC second of their GPS fix, which puts the antenna's copy and the
// internet copy of one report at the same moment. heardAt is when it was received.
function fixTime(heardAt, second) {
  if (!(second >= 0 && second <= 59)) return heardAt;
  const s = Math.floor(heardAt / 1000), late = ((s - second) % 60 + 60) % 60;
  return late <= 15 ? (s - late) * 1000 : heardAt;   // further off than that = a clock is wrong, so don't trust it
}

class PassTracks {
  constructor() { this.tracks = null; this.passings = null; this.near = {}; this.active = {}; }

  async start(tracks, passings, now = Date.now()) {
    try {
      await tracks.createIndex({ passingId: 1 }, { unique: true });
      await tracks.createIndex({ at: -1 });
      // A restart in the middle of a pass: pick up where it stopped
      const open = await tracks.find({ done: false }).toArray();
      for (const d of open) {
        const at = new Date(d.at).getTime();
        if (now - at > SIDE_MS) { await tracks.updateOne({ _id: d._id }, { $set: { done: true } }); continue; }
        const { _id, points, t0, ...head } = d;
        this.active[d.mmsi] = { head, at };
        const saved = (points || []).map(p => ({ t: t0 + p[0] * 1000, p: p.slice(1) })), heard = this.near[d.mmsi] || [], last = saved.length ? saved[saved.length - 1].t : 0;
        this.near[d.mmsi] = saved.concat(heard.filter(q => q.t > last));
      }
    } catch (e) { console.error('🧭 track setup:', e.message); }
    this.tracks = tracks; this.passings = passings;
  }

  // Every position report of a ship the site shows
  note(mmsi, distKm, f) {
    if (!(distKm <= NEAR_KM) || !Number.isFinite(f.t)) return;
    const list = this.near[mmsi] || (this.near[mmsi] = []), last = list[list.length - 1];
    if (last && f.t - last.t < STEP_MS) return;                                        // too soon, or an old copy arriving late
    if (last && f.speed > 0.5 && last.p[0] === f.lat && last.p[1] === f.lon) return;   // same fix, second copy
    list.push({ t: f.t, p: [f.lat, f.lon, f.speed || 0, f.course, f.heading] });
    const from = this.active[mmsi] ? this.active[mmsi].at - SIDE_MS : f.t - SIDE_MS;
    while (list.length && list[0].t < from) list.shift();
  }

  // She just passed the bridge
  begin(passingId, rec, dimension) {
    const at = new Date(rec.passedTime).getTime();
    this.active[rec.mmsi] = { at, head: { passingId, mmsi: rec.mmsi, name: rec.name, direction: rec.direction, at: rec.passedTime, dimension: dimension || null } };
    return this.save(rec.mmsi, false);
  }

  async save(mmsi, done) {
    const a = this.active[mmsi]; if (!a || !this.tracks) return;
    if (done) delete this.active[mmsi];
    const pts = (this.near[mmsi] || []).filter(q => Math.abs(q.t - a.at) <= SIDE_MS);
    if (pts.length < 2) return;
    const t0 = pts[0].t, points = pts.map(q => [Math.round((q.t - t0) / 1000), ...q.p]);
    try {
      await this.tracks.updateOne({ passingId: a.head.passingId }, { $set: { ...a.head, t0, points, done } }, { upsert: true });
      if (!a.marked) { await this.passings.updateOne({ _id: a.head.passingId }, { $set: { track: true } }); a.marked = true; }
      if (done) { console.log(`🧭 Track saved: ${a.head.name}, ${points.length} points`); await this.prune(); }
    } catch (e) {
      console.error('🧭 track save:', e.message);
      if (done && !this.active[mmsi] && Date.now() - a.at < SIDE_MS + 30 * 60 * 1000) this.active[mmsi] = a;   // keep trying for a while
    }
  }

  async tick(now = Date.now()) {
    for (const k of Object.keys(this.active)) await this.save(k, now - this.active[k].at > SIDE_MS);
    for (const k of Object.keys(this.near)) { const l = this.near[k]; if (!this.active[k] && (!l.length || now - l[l.length - 1].t > SIDE_MS)) delete this.near[k]; }
  }

  async prune() {
    const extra = await this.tracks.countDocuments({}) - MAX_PASSES; if (extra <= 0) return;
    const old = await this.tracks.find({}, { projection: { passingId: 1 } }).sort({ at: 1 }).limit(Math.min(extra, 50)).toArray();
    await this.tracks.deleteMany({ _id: { $in: old.map(o => o._id) } });
    await this.passings.updateMany({ _id: { $in: old.map(o => o.passingId) } }, { $unset: { track: '' } });
  }

  // The tracks of every pass since a moment, for ship-history.js
  async since(t) { return this.tracks ? this.tracks.find({ at: { $gte: new Date(t) } }).limit(200).toArray() : []; }

  // What a public page gets: her path only, no ID number
  async read(name, at) {
    if (!this.tracks) return null;
    const d = (await this.tracks.find({ name, at: { $gte: new Date(at - 1000), $lte: new Date(at + 1000) } }).limit(1).toArray())[0];
    return d ? { name: d.name, direction: d.direction, at: new Date(d.at).getTime(), done: d.done, dimension: d.dimension, points: d.points.map(p => [d.t0 + p[0] * 1000, ...p.slice(1)]) } : null;
  }
}

// When a saved track (points: [time, lat, lon, ...]) crosses the bridge line, nearest to the logged pass
const LAT = 45.81535, LON = -84.72794, AXIS = 5.98 * Math.PI / 180, MLAT = 111150, MLON = 111320 * Math.cos(LAT * Math.PI / 180);
const eastOfBridge = (lat, lon) => (lon - LON) * MLON * Math.cos(AXIS) - (lat - LAT) * MLAT * Math.sin(AXIS);
function crossingOf(points, near) {
  let best = null;
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1], q = points[i], a = eastOfBridge(p[1], p[2]), b = eastOfBridge(q[1], q[2]);
    if ((a < 0) === (b < 0)) continue;
    const at = Math.round(p[0] + (q[0] - p[0]) * a / (a - b));
    if (best === null || Math.abs(at - near) < Math.abs(best - near)) best = at;
  }
  return best;
}

module.exports = { PassTracks, fixTime, crossingOf, SAVE_MS };
