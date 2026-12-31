// Mackinac Bridge Ship Tracker · (c) 2026 Kevin Salazar Fernandes. All rights reserved.
// Big ships still beyond our antenna that may be on their way to the bridge, worked out from AISHub's answers, which
// all-boats.js already asks for (one request for everything). Our antenna is the main source: a ship it hears is never here.
// Only a name, a direction and a rough time ever leave this file, for the chat and the banner's "possibly coming" rows.
// No position, distance or speed (AISHub's terms), and nothing here reaches the camera, the narration, the pass log, the
// WebSocket, /api/tracker or /api/map/ships. Whoever shows a ship from this list shows CREDIT next to it.
const CREDIT = { text: 'Data: AISHub contributors', url: 'https://www.aishub.net' };

const MIN = 60 * 1000;
const KEEP_MS = 45 * MIN, FRESH_MS = 20 * MIN;  // fixes kept to see where she is going; newest one must be this fresh
const SILENT_MS = 12 * MIN;                     // no answer from AISHub for this long: no list at all
const MIN_FIXES = 3, MIN_SPAN_MS = 4 * MIN;     // closing in over several reports, not just once
const MIN_LEN_M = 100, MIN_KN = 4, MAX_KN = 25;
const MAX_KM = 100 / 0.621371, MAX_ETA_MS = 12 * 60 * MIN, ROUND_MS = 30 * MIN;

const BRIDGE = { lat: 45.8117, lon: -84.7287 };
// Corners of the shipping routes. A straight line over land would promise a ship in the St. Marys River hours too early.
const DETOUR = { lat: 45.95, lon: -83.90 }, SOO = { lat: 46.50, lon: -84.37 }, PRESQUE_ISLE = { lat: 45.42, lon: -83.45 }, GRAYS_REEF = { lat: 45.77, lon: -85.15 };
const RIVER_BENDS = 1.25;                       // the river channel is about this much longer than the straight line

const rad = d => d * Math.PI / 180;
function km(a, b) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
const bearing = (a, b) => (Math.atan2((b.lon - a.lon) * Math.cos(rad((a.lat + b.lat) / 2)), b.lat - a.lat) * 180 / Math.PI + 360) % 360;
const apart = (a, b) => Math.abs((a - b + 540) % 360 - 180);

// Her way to the bridge: how far by water, which side she arrives from, what she should be steering for now, and how
// far off that course still counts (the river winds; on open water the cone also tells the Straits from the De Tour route)
function route(p) {
  const fromEast = p.lon > BRIDGE.lon;
  if (fromEast ? p.lat > 46.0 : p.lat > 46.3) {   // St. Marys River, or Lake Superior above it: she arrives from the east
    const last = km(DETOUR, BRIDGE);
    if (p.lat > 46.52 || !fromEast) return { km: km(p, SOO) + km(SOO, DETOUR) * RIVER_BENDS + last, side: 'east', aim: SOO, cone: 75 };
    return { km: km(p, DETOUR) * RIVER_BENDS + last, side: 'east', aim: DETOUR, cone: 75 };
  }
  const corner = fromEast ? (p.lat < 45.40 ? PRESQUE_ISLE : null) : (p.lat < 45.65 ? GRAYS_REEF : null);
  if (corner && km(p, corner) > 8) return { km: km(p, corner) + km(corner, BRIDGE), side: fromEast ? 'east' : 'west', aim: corner, cone: 50 };
  return { km: km(p, BRIDGE), side: fromEast ? 'east' : 'west', aim: BRIDGE, cone: fromEast ? (km(p, DETOUR) < 12 ? 75 : 28) : 40 };
}

// The crew types the destination by hand, so it only ever rules a ship out: a port she can reach without the bridge
const LAKE_MICHIGAN = /\b(CHICAGO|CALUMET|S CHI|BURNS|INDIANA H|GARY|WHITING|BUFFINGTON|MILWAUKEE|PORT WASH|STURGEON|GREEN BAY|MARINETTE|MENOMINEE|ESCANABA|GLADSTONE|PORT INLAND|PT INLAND|MANISTEE|LUDINGTON|MUSKEGON|GRAND HAVEN|HOLLAND|ST JOSEPH|WAUKEGAN|MANITOWOC|KEWAUNEE|CHARLEVOIX|PETOSKEY|TRAVERSE|CHI|MKE|GRB|ESC|IND|GRY|BUH)\b/;
const ELSEWHERE = /\b(SOO|SAULT|SAINTE MARIE|STE MARIE|DULUTH|SUPERIOR|TWO HARBORS|SILVER BAY|MARQUETTE|THUNDER BAY|MICHIPICOTEN|ALGOMA|ASHLAND|DETROIT|DEARBORN|ST CLAIR|MARINE CITY|SARNIA|PORT HURON|MONROE|TOLEDO|SANDUSKY|MARBLEHEAD|LORAIN|CLEVELAND|FAIRPORT|ASHTABULA|CONNEAUT|ERIE|BUFFALO|NANTICOKE|WINDSOR|GODERICH|HAMILTON|TORONTO|MONTREAL|QUEBEC|WELLAND|SAGINAW|BAY CITY|ESSEXVILLE|ALPENA|STONEPORT|CALCITE|ROGERS CITY|DRUMMOND|CEDARVILLE|MEAFORD|OWEN SOUND|BRUCE MINES|DLH|SUW|MQT|THB|SSM|DET|TOL|CLE)\b/;
function ruledOut(dest, side) {
  const to = String(dest || '').toUpperCase().split(/>|=/).pop().replace(/[^A-Z]+/g, ' ').trim();
  return !!to && (side === 'west' ? LAKE_MICHIGAN : ELSEWHERE).test(to);
}

const num = v => { const n = v === '' || v == null ? NaN : Number(v); return Number.isFinite(n) ? n : null; };
// One AISHub row as we use it, or null
function readShip(r) {
  const mmsi = num(r && r.MMSI), lat = num(r && r.LATITUDE), lon = num(r && r.LONGITUDE);
  const at = Date.parse(String(r && r.TIME || '').replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) GMT$/, '$1T$2Z'));
  if (!mmsi || lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !Number.isFinite(at)) return null;
  const sog = num(r.SOG), cog = num(r.COG);
  return { mmsi, name: String(r.NAME || '').replace(/\s+/g, ' ').trim(), type: num(r.TYPE), len: (num(r.A) || 0) + (num(r.B) || 0), dest: String(r.DEST || '').trim(),
    fix: { at, lat, lon, sog: sog != null && sog >= 0 && sog < 102 ? sog : null, cog: cog != null && cog >= 0 && cog < 360 ? cog : null } };   // 102.3 and 360 = not available
}

class PossibleShips {
  // isTow(name): a known tug-barge unit (its AIS size is only the tug's)   hidden(mmsi, name): never shown on our pages
  constructor({ isTow = () => false, hidden = () => false, now = () => Date.now() } = {}) { Object.assign(this, { isTow, hidden, now, ships: new Map(), okAt: null }); }

  // One answer from AISHub: its list of ships
  take(rows) {
    const now = this.now(); this.okAt = now;
    for (const r of rows) {
      const s = readShip(r);
      if (!s || s.fix.at > now + 5 * MIN || now - s.fix.at > KEEP_MS || !s.name || /^UNKNOWN|^\d+$/i.test(s.name)) continue;
      if (s.type >= 60 && s.type <= 69 || !(s.len >= MIN_LEN_M || this.isTow(s.name)) || this.hidden(s.mmsi, s.name)) { this.ships.delete(s.mmsi); continue; }
      const e = this.ships.get(s.mmsi) || { fixes: [] };
      Object.assign(e, { name: s.name, dest: s.dest });
      if (!e.fixes.length || s.fix.at > e.fixes[e.fixes.length - 1].at) e.fixes.push(s.fix);   // the same report twice says nothing new
      this.ships.set(s.mmsi, e);
    }
    this.prune();
  }
  prune() {
    const cut = this.now() - KEEP_MS;
    for (const [k, e] of this.ships) { e.fixes = e.fixes.filter(f => f.at > cut); if (!e.fixes.length) this.ships.delete(k); }
  }

  // When she may reach the bridge, or null when she doesn't look bound for it
  arrival(e) {
    const now = this.now(), f = e.fixes, a = f[0], z = f[f.length - 1];
    if (f.length < MIN_FIXES || z.at - a.at < MIN_SPAN_MS || now - z.at > FRESH_MS) return null;
    const way = route(z), gone = km(a, z), hours = (z.at - a.at) / 3600e3;
    if (way.km > MAX_KM) return null;
    const kn = z.sog != null ? z.sog : gone / 1.852 / hours;                       // no speed or course sent: from how she moved
    const cog = z.cog != null ? z.cog : gone > 0.5 ? bearing(a, z) : null;
    if (kn < MIN_KN || kn > MAX_KN || cog == null) return null;
    if (apart(cog, bearing(z, way.aim)) > way.cone) return null;                   // steering somewhere else
    if (route(a).side !== way.side || way.km > route(f[f.length - 2]).km + 0.1) return null;   // not closer than last time
    if (route(a).km - way.km < 0.4 * kn * 1.852 * hours) return null;              // not really closing in
    if (ruledOut(e.dest, way.side)) return null;
    const at = z.at + way.km / (kn * 1.852) * 3600e3;
    if (at < now || at - now > MAX_ETA_MS) return null;
    let about = Math.round(at / ROUND_MS) * ROUND_MS; if (about < now) about += ROUND_MS;
    return { at, about, direction: way.side === 'west' ? 'eastbound' : 'westbound' };
  }

  // The only way out of this file: name, direction, a time rounded to the half hour, and where it comes from.
  // heard(mmsi): our own antenna has her, or she just passed the bridge, so what we know ourselves counts and this doesn't.
  list(heard = () => false, limit = 5) {
    this.prune();
    if (!this.okAt || this.now() - this.okAt > SILENT_MS) return [];
    const out = [];
    for (const [mmsi, e] of this.ships) {
      if (heard(mmsi) || this.hidden(mmsi, e.name)) continue;
      const w = this.arrival(e);
      if (w) out.push({ at: w.at, ship: { name: e.name, direction: w.direction, aboutAt: new Date(w.about).toISOString(), certainty: 'possible', source: 'aishub' } });
    }
    return out.sort((x, y) => x.at - y.at).slice(0, limit).map(o => o.ship);
  }
}
module.exports = { PossibleShips, CREDIT, route, ruledOut };
