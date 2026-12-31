// Mackinac Bridge Ship Tracker · (c) 2026 Kevin Salazar Fernandes. All rights reserved.
// Every boat the website shows: all that our own antenna hears, ferries and small craft included, plus what AISHub's
// stations report around the lakes. This list stands apart on purpose. Nothing in it reaches the banners, the narration,
// the camera, the pass log or the database: those keep working from the ships server.js picks out (shouldHideVessel).
// AISHub: the key goes in AISHUB_API_KEY, one request a minute at most (asking sooner is refused, so every 2 minutes here, and longer after an error), show "Data: AISHub contributors" with a link next
// to the ships, and never pass the raw data on (so /api/boats answers our own pages only).
const zlib = require('zlib');
const KEEP_MS = 20 * 60 * 1000, EVERY_MS = 125 * 1000, SLOWEST_MS = 16 * 60 * 1000, ANSWER_MS = 4500;
const FIRST_MS = 75 * 1000;   // after a restart: the old server may have asked just before it stopped
const LAKES = { minLat: 41.2, maxLat: 49.1, minLon: -92.5, maxLon: -75.9 };   // all the Great Lakes
const NEAR_KM = 100;   // ?near=1, for the 3D view and the chart of the Straits: they refresh often and need no more
const POSITIONS = new Set([1, 2, 3, 18, 19, 27]), STATIC = new Set([5, 19, 24]);
const clean = s => String(s ?? '').replace(/@.*$/, '').replace(/\s+/g, ' ').trim() || null;
const isBoat = m => Number.isInteger(m) && m >= 200000000 && m < 800000000;   // not shore stations, buoys or aircraft
// Sailboats and yachts stay off the website. Many small boats never say what they are: those count as pleasure boats when
// they use the simple small-craft transmitter (class B) or a number from the 338 series, which US pleasure boats get
const isPleasure = b => b.type === 36 || b.type === 37 || !b.type && (b.classB || Math.floor(b.mmsi / 1e6) === 338);
const number = v => (v === '' || v == null || !isFinite(v) ? null : +v);

class AllBoats {
  constructor({ bridge, streamShips, nameOf, onHub }) {
    this.onHub = onHub;   // also given each list from AISHub (possible-ships.js)
    this.boats = new Map(); this.bridge = bridge; this.streamShips = streamShips; this.nameOf = nameOf;
    this.hub = { configured: false, answeredAt: null, boats: 0, error: null }; this.answers = {};
  }
  put(mmsi, at, r, from) {
    if (!isBoat(mmsi)) return;
    let b = this.boats.get(mmsi); if (!b) this.boats.set(mmsi, b = { mmsi, at: 0, staticAt: 0 });
    const now = Date.now(); at = Math.min(at || now, now);
    if (r.lat != null && r.lon != null && Math.abs(r.lat) <= 90 && Math.abs(r.lon) <= 180 && (r.lat || r.lon) && at > b.at)
      Object.assign(b, { lat: r.lat, lon: r.lon, sog: r.sog >= 0 && r.sog < 102 ? r.sog : 0, cog: r.cog >= 0 && r.cog < 360 ? r.cog : 0, at, from });
    for (const k of ['name', 'type', 'destination', 'dimension', 'classB']) if (r[k] && (at >= b.staticAt || !b[k])) b[k] = r[k];
    if (r.name || r.dimension) b.staticAt = Math.max(b.staticAt, at);
  }
  // One message as AIS-catcher sends it, before anything is filtered out
  antenna(m) {
    if (!m || !(POSITIONS.has(m.type) || STATIC.has(m.type))) return;
    const r = {}, size = (m.to_bow || 0) + (m.to_stern || 0);
    if (POSITIONS.has(m.type)) Object.assign(r, { lat: number(m.lat), lon: number(m.lon), sog: m.type === 27 && m.speed === 63 ? null : number(m.speed ?? m.sog), cog: number(m.course ?? m.cog) });
    r.name = clean(m.shipname);
    if (STATIC.has(m.type)) Object.assign(r, { type: m.shiptype || null, destination: clean(m.destination), dimension: size ? { A: m.to_bow || 0, B: m.to_stern || 0, C: m.to_port || 0, D: m.to_starboard || 0 } : null });
    r.classB = m.type === 18 || m.type === 19 || m.type === 24;
    this.put(m.mmsi, typeof m.rxuxtime === 'number' ? m.rxuxtime * 1000 : 0, r, 'antenna');
  }
  // AISHub's answer: [{ ERROR, RECORDS, … }, [vessel, …]]
  hubAnswer(j) {
    const head = Array.isArray(j) && j[0]; if (!head || head.ERROR) throw new Error((head && head.ERROR_MESSAGE) || 'unexpected answer');
    const list = Array.isArray(j[1]) ? j[1] : [];
    for (const v of list) {
      const at = Date.parse(String(v.TIME || '').replace(' GMT', 'Z').replace(' ', 'T')); if (!at) continue;
      const d = { A: +v.A || 0, B: +v.B || 0, C: +v.C || 0, D: +v.D || 0 };
      this.put(+v.MMSI, at, { lat: number(v.LATITUDE), lon: number(v.LONGITUDE), sog: number(v.SOG), cog: number(v.COG), name: clean(v.NAME), type: +v.TYPE || null, destination: clean(v.DEST), dimension: d.A + d.B ? d : null }, 'aishub');
    }
    Object.assign(this.hub, { answeredAt: Date.now(), boats: list.length, error: null }); this.answers = {};
    if (this.onHub) try { this.onHub(list); } catch (e) { console.error('Possible ships:', e.message); }
  }
  start(key, url = 'https://data.aishub.net/ws.php') {
    if (!key) { console.log('🌐 AISHub: no AISHUB_API_KEY, the website shows what the antenna hears'); return; }
    this.hub.configured = true; const a = LAKES;
    const q = new URLSearchParams({ username: key, format: 1, output: 'json', compress: 0, latmin: a.minLat, latmax: a.maxLat, lonmin: a.minLon, lonmax: a.maxLon, interval: KEEP_MS / 60000 });
    let bad = 0;
    const ask = async () => {
      try {
        const r = await fetch(url + '?' + q, { signal: AbortSignal.timeout(25000), headers: { 'User-Agent': 'ship-map/1.0' } });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        this.hubAnswer(JSON.parse(await r.text())); bad = 0;
      } catch (e) {   // never write the address: the key is in it
        const why = (e instanceof SyntaxError ? 'not JSON' : String(e.message)).split(key).join('***').slice(0, 120);
        if (why !== this.hub.error) console.error('🌐 AISHub:', why); this.hub.error = why; bad++;
      }
      setTimeout(ask, Math.min((this.everyMs ?? EVERY_MS) * 2 ** bad, SLOWEST_MS)).unref();
    };
    setTimeout(ask, this.firstMs ?? FIRST_MS).unref();
  }
  near(b) { const k = Math.PI / 180, x = (b.lon - this.bridge.lon) * Math.cos(this.bridge.lat * k), y = b.lat - this.bridge.lat; return Math.hypot(x, y) * 111.2 <= NEAR_KM; }
  list(near) {
    const now = Date.now(), out = new Map();
    for (const [m, b] of this.boats) { if (now - Math.max(b.at, b.staticAt) > KEEP_MS) this.boats.delete(m); else if (b.at && now - b.at <= KEEP_MS) out.set(m, b); }
    // The ships the live map always had: same place and speed as there, so the two never disagree
    for (const e of this.streamShips()) { const b = out.get(e.mmsi); if (!b || e.at >= b.at - 5000) out.set(e.mmsi, { ...b, ...e, name: e.name || (b && b.name), type: e.shipType || (b && b.type), destination: e.destination || (b && b.destination), dimension: e.dimension || (b && b.dimension), from: 'antenna' }); }
    return [...out.values()].filter(b => !isPleasure(b) && (!near || b.from === 'antenna' || this.near(b))).map(b => { const name = b.name && b.name !== 'Unknown' ? b.name : this.nameOf(b.mmsi);
      return { mmsi: b.mmsi, name: name || 'Unnamed boat', shipType: b.type || null, lat: +b.lat.toFixed(5), lon: +b.lon.toFixed(5), sog: b.sog, cog: b.cog, destination: b.destination || null, dimension: b.dimension || null, ageSec: Math.max(0, Math.round((now - b.at) / 1000)), from: b.from }; });
  }
  status() { const h = this.hub; return { configured: h.configured, lastAnswerSecondsAgo: h.answeredAt && Math.round((Date.now() - h.answeredAt) / 1000), boats: h.boats, error: h.error }; }
  route() {
    return (req, res) => {
      res.removeHeader('Access-Control-Allow-Origin'); res.set('Cache-Control', 'no-store');
      const site = req.get('sec-fetch-site'), from = (req.get('referer') || '').split('/')[2];   // older Safari sends no Sec-Fetch-Site
      if (site ? site !== 'same-origin' : from !== req.get('host')) return res.status(403).json({ error: 'for this website only' });
      const which = req.query.near ? 'near' : 'all'; let a = this.answers[which];
      if (!a || Date.now() - a.at > ANSWER_MS) { const json = JSON.stringify({ ships: this.list(which === 'near') }); a = this.answers[which] = { at: Date.now(), json, gz: zlib.gzipSync(json) }; }
      const zip = /\bgzip\b/.test(req.get('accept-encoding') || ''); res.type('json').set('Vary', 'Accept-Encoding, Sec-Fetch-Site').set('Age', String(Math.round((Date.now() - a.at) / 1000)));
      if (zip) res.set('Content-Encoding', 'gzip'); res.send(zip ? a.gz : a.json);
    };
  }
}
module.exports = { AllBoats };
