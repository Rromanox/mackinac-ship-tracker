/*!
 * Mackinac Bridge Ship Tracker
 * Copyright (c) 2026 Kevin Salazar Fernandes. All rights reserved.
 * Proprietary and confidential -- see LICENSE. Unauthorized copying,
 * modification, or distribution is prohibited.
 */
// server.js - Ship Tracker Backend with MongoDB
const express = require('express');
const WebSocket = require('ws');
const http = require('http');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { MongoClient } = require('mongodb');
const { PassTracks, fixTime, crossingOf, SAVE_MS } = require('./pass-tracks');
const { ShipHistory, pastWeather, SAVE_MS: HISTORY_MS } = require('./ship-history');

// Load .env for local dev (Render injects env vars via its dashboard — there is no .env there)
try {
  require('fs').readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  });
} catch (e) { /* no .env file — expected on Render */ }

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// MongoDB configuration
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = 'shiptracker';
let db = null;
const passTracks = new PassTracks();
setInterval(() => passTracks.tick().catch(e => console.error('🧭 track tick:', e.message)), SAVE_MS);
const shipHistory = new ShipHistory();   // the last 24 hours, for the 3D view's time slider
setInterval(() => shipHistory.tick().catch(e => console.error('🕰️ history tick:', e.message)), HISTORY_MS);
let shipsCollection = null;
let passingsCollection = null;
let passPhotosCollection = null; // one Freighter Cam picture per bridge pass (sent by the streaming PC)
let narrationsCollection = null;
let ptzLogCollection = null;
let rangeLogCollection = null;
let configCollection = null;
let bridgeCondCollection = null;
let mackiCollection = null;      // Macki Bear: memory + show status docs (pushed by the streaming PC)
let mackiSegCollection = null;   // Macki Bear: every segment he has written

// Connect to MongoDB
async function connectToMongoDB() {
  try {
    const client = new MongoClient(MONGODB_URI);
    await client.connect();
    db = client.db(DB_NAME);
    shipsCollection = db.collection('ships');
    passingsCollection = db.collection('passings');
    passPhotosCollection = db.collection('pass_photos');
    narrationsCollection = db.collection('narrations');
    ptzLogCollection = db.collection('ptz_log');
    rangeLogCollection = db.collection('range_log');
    configCollection = db.collection('app_config');
    bridgeCondCollection = db.collection('bridge_conditions');
    mackiCollection = db.collection('macki');
    mackiSegCollection = db.collection('macki_segments');

    startAlerts(db.collection('alert_visitors'));   // ship alerts (alerts.js)
    await passTracks.start(db.collection('pass_tracks'), passingsCollection);   // the path of every ship that passes
    await shipHistory.start(db.collection('ship_history'));

    // Create indexes for better performance
    await shipsCollection.createIndex({ mmsi: 1 });
    await shipsCollection.createIndex({ timestamp: -1 });
    await shipsCollection.createIndex({ passedBridge: 1 });
    await passingsCollection.createIndex({ passedTime: -1 });
    await passingsCollection.createIndex({ mmsi: 1 });
    await passPhotosCollection.createIndex({ takenAt: 1 });
    await narrationsCollection.createIndex({ at: -1 });
    await ptzLogCollection.createIndex({ at: -1 });
    await rangeLogCollection.createIndex({ at: -1 });
    await bridgeCondCollection.createIndex({ at: -1 });
    
    console.log('✓ Connected to MongoDB');
    console.log('📊 Database:', DB_NAME);
    await loadNameCache();
    await loadNarrationState();   // restore a persisted narration pause across restarts
    await loadCameraState();      // restore a persisted ship auto-aim pause across restarts
    await loadMackiState();       // Macki Bear's last synced memory / status
    await addHandPasses();        // passes the tracker missed
  } catch (error) {
    console.error('❌ MongoDB connection failed:', error.message);
    console.error('⚠️ Running without database - data will not be saved');
  }
}

// CORS middleware
const ALLOWED_ORIGINS = [
  'https://mackinac-ship-tracker.onrender.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000'
];
app.use((req, res, next) => {
  const origin = req.headers.origin;
  // Allow file:// opened locally (origin is null/undefined) and known domains
  if (!origin || ALLOWED_ORIGINS.includes(origin)) {
    res.header('Access-Control-Allow-Origin', origin || '*');
  }
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  next();
});

app.use(express.json({ limit: '2mb' })); // AIS-catcher batches can be sizeable

// Shared secret for the local AIS receiver feed (set on Render)
const LOCAL_AIS_KEY = process.env.LOCAL_AIS_KEY;

// ── Owner-only pages ──
// Links to this site get posted in the YouTube chat, so the back-office pages (the live map, the menu,
// the camera and antenna logs, Macki, narrations) are for the owner only: anyone else is sent to the
// public Ships Under the Bridge page. The overlays and the data the stream, chat bot and camera read stay
// open. Sign in once per browser at /owner (password: OWNER_PASSWORD, or the LOCAL_AIS_KEY value).
const crypto = require('crypto');
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || LOCAL_AIS_KEY;
const OWNER_PAGES = new Set(['/', '/menu', '/links', '/tracker', '/ptz-log', '/range-log', '/narrations', '/macki', '/missing-facts', '/bridge-conditions']);
const OWNER_APIS = new Set(['/api/ptz-log', '/api/ptz/state', '/api/range-log', '/api/local-range', '/api/narrations', '/api/missing-facts']);
const OWNER_COOKIE_DAYS = 365;
const ownerToken = OWNER_PASSWORD ? crypto.createHmac('sha256', OWNER_PASSWORD).update('mackinac-owner-v1').digest('hex') : null;
function sameSecret(a, b) {
  const x = crypto.createHash('sha256').update(String(a || '')).digest(), y = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(x, y);
}
function isOwner(req) {
  if (!OWNER_PASSWORD) return true;   // nothing configured: everything stays open, as before
  const k = req.query.key || req.headers['x-api-key'];
  if (LOCAL_AIS_KEY && k && sameSecret(k, LOCAL_AIS_KEY)) return true;
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)owner=([0-9a-f]{64})/);
  return !!m && sameSecret(m[1], ownerToken);
}
app.use((req, res, next) => {
  if (/^\/(overlay|owner)/i.test(req.path)) res.set('X-Robots-Tag', 'noindex');   // the stream's pictures and the sign-in page are not for search results
  // Express matches routes ignoring case and a trailing slash, so normalise the same way here
  const p = req.path.length > 1 ? req.path.toLowerCase().replace(/\/+$/, '') : req.path;
  if (OWNER_PAGES.has(p) && !isOwner(req)) return res.redirect(302, '/passages');
  if (OWNER_APIS.has(p) && !isOwner(req)) return res.status(403).json({ error: 'owner only' });
  next();
});

const ownerFails = {};   // ip -> { n, since }: at most 8 wrong passwords per 15 min
function ownerPage(msg) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex"><title>Owner sign-in — Mackinac Tracker</title><style>' +
    'body{margin:0;background:#0b0f14;color:#e7edf4;font-family:"Segoe UI",system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px}' +
    'form{background:#121821;border:1px solid #1f2937;border-radius:12px;padding:22px;width:100%;max-width:340px;display:flex;flex-direction:column;gap:12px}' +
    'h1{font-size:1.1rem;margin:0}p{margin:0;color:#8aa0b6;font-size:.85rem;line-height:1.45}' +
    'input,button{font:inherit;border-radius:8px;padding:10px 12px;border:1px solid #1f2937}input{background:#0b0f14;color:#e7edf4}' +
    'button{background:#4ea3ff;color:#04121f;font-weight:700;border-color:#4ea3ff;cursor:pointer}.err{color:#ff8a80}</style></head><body>' +
    '<form method="post" action="/owner"><h1>Owner sign-in</h1><p>For the stream owner\'s pages. This browser stays signed in for a year.</p>' +
    (msg ? '<p class="err">' + msg + '</p>' : '') +
    '<input type="password" name="password" autocomplete="current-password" aria-label="Password" placeholder="Password" required autofocus>' +
    '<button type="submit">Sign in</button><p><a href="/passages" style="color:#4ea3ff">Ships Under the Bridge</a></p></form></body></html>';
}
app.get('/owner', (req, res) => {
  if (isOwner(req) && OWNER_PASSWORD) return res.redirect(302, '/menu');
  res.set('Cache-Control', 'no-store').type('html').send(ownerPage(OWNER_PASSWORD ? '' : 'No owner password is set on the server.'));
});
app.post('/owner', express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
  if (!OWNER_PASSWORD) return res.redirect(302, '/menu');
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const f = ownerFails[ip];
  if (f && Date.now() - f.since > 15 * 60 * 1000) delete ownerFails[ip];
  if (ownerFails[ip] && ownerFails[ip].n >= 8) return res.status(429).type('html').send(ownerPage('Too many tries. Wait 15 minutes.'));
  if (!sameSecret((req.body || {}).password, OWNER_PASSWORD)) {
    (ownerFails[ip] = ownerFails[ip] || { n: 0, since: Date.now() }).n++;
    return res.status(401).type('html').send(ownerPage('Wrong password.'));
  }
  delete ownerFails[ip];
  res.set('Set-Cookie', 'owner=' + ownerToken + '; Path=/; Max-Age=' + OWNER_COOKIE_DAYS * 86400 + '; HttpOnly; Secure; SameSite=Lax');
  res.redirect(303, '/menu');
});
app.get('/owner/signout', (req, res) => {
  res.set('Set-Cookie', 'owner=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax');
  res.redirect(302, '/passages');
});

// Ship flag pictures for the banners (flags/<iso>.png, from flagcdn.com), so overlays don't depend on an outside site
app.use('/flags', express.static(path.join(__dirname, 'flags'), { maxAge: '30d' }));

// ── Shared files of the public site (folder `site/`) and the 3D view ──
// Code files are checked for changes on every visit; pictures and videos are kept by browsers for a week.
// The 3D view is built from `3d-source/` into `site/3d/` (see README).
const SITE = path.join(__dirname, 'site');
['extras.css', 'extras.js', 'sw.js', 'app.webmanifest', 'site.css', 'owner.css', 'straits.js', 'flight.js', 'weather.js', 'livecam.js', 'bridge-map.js'].forEach(f =>
  app.get('/' + f, (req, res) => res.sendFile(path.join(SITE, f))));
['open', 'bed', 'brand', 'lake'].forEach(d => app.use('/' + d, express.static(path.join(SITE, d), { maxAge: '7d', index: false })));
// no-store: Safari then lets go of the page, and its graphics memory, as soon as the visitor leaves it
app.get('/3d', (req, res) => res.sendFile(path.join(SITE, '3d', '3d.html'), { cacheControl: false, headers: { 'Cache-Control': 'no-store' } }));
app.use('/assets', express.static(path.join(SITE, '3d', 'assets'), { maxAge: '365d', immutable: true, index: false }));   // names change with every build
['geo', 'sky'].forEach(d => app.use('/' + d, express.static(path.join(SITE, '3d', d), { maxAge: '1d', index: false })));

// The weather at the bridge for the home page and the 3D view: wind and temperature from Open-Meteo, the sky from
// nearby airports (site-weather.mjs). Asked at most every 10 minutes; if it fails, the last answer is used for 2 hours.
const SITE_WEATHER_URL = 'https://api.open-meteo.com/v1/forecast?latitude=45.815&longitude=-84.728&current=temperature_2m,weather_code,cloud_cover,wind_speed_10m,wind_gusts_10m,wind_direction_10m,visibility,snow_depth,is_day&wind_speed_unit=mph&temperature_unit=fahrenheit';
let siteWeather = { at: 0, asked: 0, body: null, busy: null };
function readSiteWeather() {
  if (siteWeather.busy) return siteWeather.busy;
  siteWeather.asked = Date.now();
  return siteWeather.busy = (async () => {
    try {
      // Open-Meteo limits how often one address may ask, and Render's addresses are shared: when it says no,
      // the reading the server already takes for the stream (OpenWeather) is used instead
      const raw = await fetch(SITE_WEATHER_URL, { signal: AbortSignal.timeout(12000) }).then(r => { if (!r.ok) throw new Error('Open-Meteo HTTP ' + r.status); return r.text(); })
        .catch(e => { const own = streamWeather(); if (!own) throw e; console.log('🌤️ site weather from OpenWeather:', e.message); return JSON.stringify({ current: own }); });
      const { withRealSky } = await import('./site-weather.mjs');
      siteWeather.body = await withRealSky(raw).catch(() => raw); siteWeather.at = Date.now();
    } catch (e) { console.error('🌤️ site weather:', e.message); }
    siteWeather.busy = null;
  })();
}
function streamWeather() {   // the stream's own reading, in the form the pages expect
  const w = currentWeather, x = w && w.site;
  if (!x || w.tempF == null || Date.now() - w.at > 60 * 60 * 1000) return null;
  const i = x.id, code = i < 300 ? 95 : i < 400 ? 53 : i === 500 ? 61 : i === 501 ? 63 : i === 511 ? 67 : i < 511 ? 65 : i < 600 ? 81 : i === 600 ? 71 : i === 602 ? 75 : i < 700 ? 73
    : i === 701 || i === 741 ? 45 : i < 800 ? 3 : i === 800 ? 0 : i === 801 ? 1 : i === 802 ? 2 : 3;
  return { temperature_2m: x.temp, weather_code: code, cloud_cover: x.clouds, wind_speed_10m: x.wind, wind_gusts_10m: x.gust, wind_direction_10m: x.deg,
    visibility: x.visibility >= 10000 ? 24000 : x.visibility, snow_depth: null, is_day: x.day ? 1 : 0 };   // OpenWeather stops counting at 10 km
}
const { waves } = require('./waves');
const { PossibleShips, CREDIT: AISHUB_CREDIT } = require('./possible-ships');   // ships beyond the antenna that may be coming
const { AllBoats } = require('./all-boats');   // every boat, for the website's maps only
app.get('/api/waves', async (req, res) => {   // wave height, period and direction, for the 3D view
  const w = await waves().catch(() => null);
  if (!w) return res.status(502).json({ error: 'no waves right now' });
  res.set('Cache-Control', 'public, max-age=600').json(w);
});
const lake = require('./lake');   // currents, ice and water temperature, for /water and /deep
app.get('/api/currents', async (req, res) => {
  const [c, temp] = await Promise.all([lake.currents(), lake.temp()]);
  if (!c) return res.status(502).json({ error: 'no currents right now' });
  res.set('Cache-Control', 'public, max-age=900').json({ ...c, temp });
});
app.get('/api/ice', async (req, res) => {
  const c = await lake.ice();
  if (!c) return res.status(502).json({ error: 'no ice chart right now' });
  res.set('Cache-Control', 'public, max-age=3600').json(c);
});
app.get('/api/water-temp', async (req, res) => { const t = await lake.temp(); res.set('Cache-Control', 'public, max-age=600').json(t || {}); });
['water', 'deep'].forEach(p => app.get('/' + p, (req, res) => res.sendFile(path.join(__dirname, p + '.html'))));
const { aurora } = require('./aurora');
app.get('/api/aurora', async (req, res) => {   // how strong the northern lights are, for the 3D view
  const a = await aurora().catch(() => null);
  if (!a) return res.status(502).json({ error: 'no reading right now' });
  res.set('Cache-Control', 'public, max-age=600').json(a);
});
app.get('/api/weather', async (req, res) => {
  const now = Date.now();
  if (now - siteWeather.at > 10 * 60 * 1000 && now - siteWeather.asked > 60 * 1000 || siteWeather.busy) await readSiteWeather();
  if (!siteWeather.body || Date.now() - siteWeather.at > 2 * 60 * 60 * 1000) return res.status(502).json({ error: 'no weather right now' });
  res.set('Cache-Control', 'public, max-age=120').type('application/json').send(siteWeather.body);
});

// Serve the frontend
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});
// The live map, public (the main address above is owner-only and sends viewers to /passages)
app.get('/map', (req, res) => res.sendFile(path.join(__dirname, 'index.html'), { cacheControl: false, headers: { 'Cache-Control': 'no-store' } }));

// Control panel: an index of every page / overlay / API and what each one does
app.get('/menu',  (req, res) => res.sendFile(path.join(__dirname, 'menu.html')));
app.get('/links', (req, res) => res.sendFile(path.join(__dirname, 'menu.html')));

// Overlays (transparent, OBS browser source friendly)
app.get('/overlay',           (req, res) => res.sendFile(path.join(__dirname, 'overlay.html')));
app.get('/overlay/bar',       (req, res) => res.sendFile(path.join(__dirname, 'overlay-bar.html')));
app.get('/overlay/spotlight', (req, res) => res.sendFile(path.join(__dirname, 'overlay-spotlight.html')));
app.get('/overlay/alert',     (req, res) => res.sendFile(path.join(__dirname, 'overlay-alert.html')));
app.get('/overlay/minimal',   (req, res) => res.sendFile(path.join(__dirname, 'overlay-minimal.html')));
app.get('/overlay/corner',    (req, res) => res.sendFile(path.join(__dirname, 'overlay-corner.html')));
app.get('/overlay/banner',    (req, res) => res.sendFile(path.join(__dirname, 'overlay-banner.html')));
app.get('/overlay/banner2',   (req, res) => res.sendFile(path.join(__dirname, 'overlay-banner2.html')));
app.get('/overlay/banner3',   (req, res) => res.sendFile(path.join(__dirname, 'overlay-banner3.html')));
app.get('/overlay/banner4',   (req, res) => res.sendFile(path.join(__dirname, 'overlay-banner4.html'))); // modern redesign candidate (?demo=1 to preview)
app.get('/overlay/banner4-winter', (req, res) => res.sendFile(path.join(__dirname, 'overlay-banner4-winter.html'))); // banner4 with a subscribe chip instead of the motel chip (motels closed for the season)
app.get('/overlay/narration', (req, res) => res.sendFile(path.join(__dirname, 'overlay-narration.html'))); // audio-only vessel narration player
app.get('/overlay/labels',    (req, res) => res.sendFile(path.join(__dirname, 'overlay-labels.html')));   // AIS-anchored on-screen ship labels (add ?cal=1 to calibrate)
app.get('/missing-facts',     (req, res) => res.sendFile(path.join(__dirname, 'missing-facts.html'))); // human-readable fact-gap list
// New high-visibility overlay options (design candidates)
app.get('/overlay/hud/board',     (req, res) => res.sendFile(path.join(__dirname, 'overlay-hud-board.html')));
app.get('/overlay/hud/spotlight', (req, res) => res.sendFile(path.join(__dirname, 'overlay-hud-spotlight.html')));
app.get('/overlay/hud/rail',      (req, res) => res.sendFile(path.join(__dirname, 'overlay-hud-rail.html')));

// Local AIS receiver feed — AIS-catcher (or the ais-relay.js helper) POSTs
// its decoded JSON here. Accepts either a bare array of messages or the
// AIS-catcher envelope { protocol, msgs: [...] }.
app.post('/api/local-ais', (req, res) => {
  if (!LOCAL_AIS_KEY) return res.status(503).json({ error: 'LOCAL_AIS_KEY not configured on server' });
  const key = req.query.key || req.headers['x-api-key'];
  if (key !== LOCAL_AIS_KEY) return res.status(403).json({ error: 'Invalid key' });

  const body = req.body;
  const msgs = Array.isArray(body) ? body
             : (body && Array.isArray(body.msgs)) ? body.msgs
             : null;
  if (!msgs) return res.status(400).json({ error: 'Expected an array of AIS messages or { msgs: [...] }' });

  let accepted = 0;
  for (const m of msgs) {
    try {
      const converted = aisCatcherToStreamMessage(m);
      if (converted) { processAisMessage(converted, 'local'); accepted++; }
    } catch (err) {
      console.error('Local AIS message error:', err.message);
    }
    try { allBoats.antenna(m); } catch (err) { console.error('All boats:', err.message); }
  }
  lastLocalMessageAt = Date.now();
  localMessagesTotal += accepted;
  res.json({ ok: true, accepted });
});

// Curated vessel fun facts (shown in the banner notch). Re-read from disk on each
// request so the list can be updated by editing vessel-facts.json + redeploying.
app.get('/api/vessel-facts', (req, res) => {
  try {
    const raw = require('fs').readFileSync(path.join(__dirname, 'vessel-facts.json'), 'utf8');
    res.type('application/json').send(raw);
  } catch (err) {
    res.json({ vessels: [] });
  }
});

// Which vessels have shown up but still have NO curated fun fact?
// Self-maintaining gap list — check this periodically and research the top entries.
// Confirmed bridge crossings are ranked first: those are guaranteed straits traffic.
app.get('/api/missing-facts', async (req, res) => {
  try {
    const facts = JSON.parse(require('fs').readFileSync(path.join(__dirname, 'vessel-facts.json'), 'utf8'));
    const have = new Set((facts.vessels || []).map(v => factKey(v.name)));
    const skip = n => !n || n === 'Unknown' || /^CG\d/i.test(n) || /^DIVE BOAT/i.test(n);

    // 1) vessels that actually crossed the bridge (highest value)
    let crossed = [];
    if (passingsCollection) {
      const rows = await passingsCollection.find({}).sort({ passedTime: -1 }).limit(400).toArray();
      const seen = new Set();
      rows.forEach(r => {
        const n = (r.name || '').trim();
        if (skip(n) || shouldHideVessel(r.mmsi, n) || seen.has(factKey(n)) || have.has(factKey(n))) return;
        seen.add(factKey(n));
        crossed.push({ name: n, mmsi: r.mmsi, lastPassed: r.passedTime });
      });
    }

    // 2) heard by the local antenna recently but never given a fact
    const heard = [];
    const seenH = new Set();
    Object.values(localReception)
      .sort((a, b) => b.at - a.at)
      .forEach(v => {
        const n = (v.name || '').trim();
        if (skip(n) || shouldHideVessel(v.mmsi, n, v.speed) || seenH.has(factKey(n)) || have.has(factKey(n))) return;
        seenH.add(factKey(n));
        heard.push({ name: n, mmsi: v.mmsi, milesFromBridge: +v.distanceMi.toFixed(1) });
      });

    res.json({
      note: 'Vessels seen at the bridge with no curated fun fact yet. Research these next.',
      curatedFactCount: have.size,
      crossedBridgeNeedingFacts: crossed.slice(0, 40),
      heardRecentlyNeedingFacts: heard.slice(0, 40),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Local antenna range diagnostics — how far out the receiver is hearing vessels.
app.get('/api/local-range', (req, res) => {
  const now = Date.now();
  const windowMin = Math.min(parseInt(req.query.mins) || 20, 180);
  const windowMs = windowMin * 60 * 1000;
  // prune anything older than 3 h so the map doesn't grow forever
  Object.keys(localReception).forEach(k => { if (now - localReception[k].at > 3 * 60 * 60 * 1000) delete localReception[k]; });
  const recent = Object.values(localReception).filter(v => now - v.at < windowMs).sort((a, b) => b.distanceMi - a.distanceMi);
  const buckets = { '0-5mi': 0, '5-10mi': 0, '10-20mi': 0, '20-30mi': 0, '30-40mi': 0, '40-50mi': 0, '50mi+': 0 };
  recent.forEach(v => {
    const d = v.distanceMi;
    if (d < 5) buckets['0-5mi']++; else if (d < 10) buckets['5-10mi']++; else if (d < 20) buckets['10-20mi']++;
    else if (d < 30) buckets['20-30mi']++; else if (d < 40) buckets['30-40mi']++; else if (d < 50) buckets['40-50mi']++; else buckets['50mi+']++;
  });
  res.json({
    note: 'Range the LOCAL antenna is currently hearing vessels (all vessels, incl. filtered small craft).',
    windowMinutes: windowMin,
    vesselsHeard: recent.length,
    maxRangeMi: recent.length ? +recent[0].distanceMi.toFixed(1) : null,
    farthest: recent.slice(0, 12).map(v => ({ name: v.name, mmsi: v.mmsi, mi: +v.distanceMi.toFixed(1) })),
    buckets: buckets
  });
});

// ── Antenna range HISTORY — periodic snapshots of how far the local receiver hears ──
// Sampled every 30 min so we build a time series: the jump from moving the antenna
// outside, and any later reception drop. Persisted to Mongo; viewable at /range-log.
const recentRangeSamples = [];                    // newest first — in-memory fallback if DB is down
const RANGE_SAMPLE_WINDOW_MS = 30 * 60 * 1000;    // each sample summarises the last 30 min of reception
function rangeBuckets(list) {
  const b = { '0-5mi': 0, '5-10mi': 0, '10-20mi': 0, '20-30mi': 0, '30-40mi': 0, '40-50mi': 0, '50mi+': 0 };
  list.forEach(v => { const d = v.distanceMi;
    if (d < 5) b['0-5mi']++; else if (d < 10) b['5-10mi']++; else if (d < 20) b['10-20mi']++;
    else if (d < 30) b['20-30mi']++; else if (d < 40) b['30-40mi']++; else if (d < 50) b['40-50mi']++; else b['50mi+']++; });
  return b;
}
function sampleLocalRange() {
  const now = Date.now();
  Object.keys(localReception).forEach(k => { if (now - localReception[k].at > 3 * 60 * 60 * 1000) delete localReception[k]; });
  const recent = Object.values(localReception).filter(v => now - v.at < RANGE_SAMPLE_WINDOW_MS).sort((a, b) => b.distanceMi - a.distanceMi);
  const receiverAlive = lastLocalMessageAt && (now - lastLocalMessageAt < RANGE_SAMPLE_WINDOW_MS);
  // Skip a sample only when the receiver is fully offline AND heard nothing — that's a genuine gap,
  // not a short-range reading. (Prevents the chart filling with zeros when the OBS PC is off.)
  if (!recent.length && !receiverAlive) return;
  const sample = {
    at: now,
    maxRangeMi: recent.length ? +recent[0].distanceMi.toFixed(1) : 0,
    vesselsHeard: recent.length,
    buckets: rangeBuckets(recent),
    farthest: recent.slice(0, 3).map(v => ({ name: v.name, mi: +v.distanceMi.toFixed(1) }))
  };
  recentRangeSamples.unshift(sample);
  if (recentRangeSamples.length > 400) recentRangeSamples.pop();
  if (rangeLogCollection) rangeLogCollection.insertOne({ ...sample }).catch(e => console.error('range-log write:', e.message));
}
setTimeout(sampleLocalRange, 3 * 60 * 1000);           // first snapshot a few minutes after boot
setInterval(sampleLocalRange, RANGE_SAMPLE_WINDOW_MS);  // then one every 30 min

app.get('/api/range-log', async (req, res) => {
  const hours = Math.min(parseInt(req.query.hours) || 168, 24 * 60); // default 7 days, cap 60
  const since = Date.now() - hours * 60 * 60 * 1000;
  let samples = [];
  try {
    if (rangeLogCollection) {
      const rows = await rangeLogCollection.find({ at: { $gte: since } }).sort({ at: 1 }).limit(4000).toArray();
      samples = rows.map(s => ({ at: s.at, maxRangeMi: s.maxRangeMi, vesselsHeard: s.vesselsHeard, buckets: s.buckets, farthest: s.farthest }));
    }
  } catch (e) { /* fall back to memory */ }
  if (!samples.length) samples = recentRangeSamples.filter(s => s.at >= since).slice().reverse();
  const now = Date.now();
  const live = Object.values(localReception).filter(v => now - v.at < RANGE_SAMPLE_WINDOW_MS).sort((a, b) => b.distanceMi - a.distanceMi);
  const bestEver = samples.reduce((m, s) => Math.max(m, s.maxRangeMi || 0), 0);
  res.json({
    note: 'Farthest a vessel is heard by the LOCAL antenna, sampled every 30 min.',
    windowHours: hours,
    samples: samples,
    current: {
      maxRangeMi: live.length ? +live[0].distanceMi.toFixed(1) : null,
      vesselsHeard: live.length,
      buckets: rangeBuckets(live),
      farthest: live.slice(0, 3).map(v => ({ name: v.name, mi: +v.distanceMi.toFixed(1) }))
    },
    bestRangeMi: +bestEver.toFixed(1)
  });
});
app.get('/range-log', (req, res) => res.sendFile(path.join(__dirname, 'range-log.html')));

// ── Daily traffic report — bridge crossings aggregated by local (Eastern) day ──
const STRAITS_TZ = 'America/Detroit';
function etDateParts(d) {
  const dtf = new Intl.DateTimeFormat('en-US', { timeZone: STRAITS_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false });
  const p = {}; dtf.formatToParts(d).forEach(x => { p[x.type] = x.value; });
  let hour = parseInt(p.hour, 10); if (hour === 24) hour = 0; // some engines emit hour 24 for midnight
  return { ymd: `${p.year}-${p.month}-${p.day}`, hour };
}
app.get('/api/traffic', async (req, res) => {
  const days = Math.min(parseInt(req.query.days) || 14, 90);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  let rows = [];
  try {
    if (passingsCollection) rows = await passingsCollection.find({ passedTime: { $gte: since } }).sort({ passedTime: -1 }).limit(8000).toArray();
  } catch (e) { /* fall back to memory */ }
  if (!rows.length) rows = recentPassingsMemory.slice();
  const byDay = {};
  rows.forEach(r => {
    const t = new Date(r.passedTime);
    if (isNaN(t.getTime())) return;
    const { ymd, hour } = etDateParts(t);
    const d = byDay[ymd] || (byDay[ymd] = { date: ymd, total: 0, eastbound: 0, westbound: 0, hours: {}, vessels: [] });
    d.total++;
    if (r.direction === 'eastbound') d.eastbound++; else if (r.direction === 'westbound') d.westbound++;
    d.hours[hour] = (d.hours[hour] || 0) + 1;
    d.vessels.push({ name: r.name, direction: r.direction, at: t.getTime() });
  });
  const dayList = Object.values(byDay).sort((a, b) => (a.date < b.date ? 1 : -1)).map(d => {
    let busiestHour = null, bh = -1;
    Object.keys(d.hours).forEach(h => { if (d.hours[h] > bh) { bh = d.hours[h]; busiestHour = +h; } });
    const seen = new Set(); d.vessels.forEach(v => seen.add((v.name || '').toUpperCase()));
    return { date: d.date, total: d.total, eastbound: d.eastbound, westbound: d.westbound, busiestHour, uniqueVessels: seen.size, vessels: d.vessels };
  });
  const todayYmd = etDateParts(new Date()).ymd;
  const busiestDay = dayList.reduce((m, d) => (d.total > (m ? m.total : -1) ? d : m), null);
  res.json({
    note: 'Bridge crossings by day, local Eastern time.',
    days: dayList,
    today: dayList.find(d => d.date === todayYmd) || { date: todayYmd, total: 0, eastbound: 0, westbound: 0, busiestHour: null, uniqueVessels: 0, vessels: [] },
    totals: {
      crossings: dayList.reduce((s, d) => s + d.total, 0),
      days: dayList.length,
      busiestDay: busiestDay ? { date: busiestDay.date, total: busiestDay.total } : null
    }
  });
});
app.get('/traffic', (req, res) => res.sendFile(path.join(__dirname, 'traffic.html')));

// ── Passages: every ship that passed the bridge, by month, with that day's weather and a picture ──
// The streaming PC grabs a Freighter Cam frame from OBS when it hears 'bridge_passing' and sends it to
// POST /api/passages/photo. Pictures share the free database, so they're capped at PHOTO_BUDGET_MB:
// past that the oldest pictures are dropped and their passes stay listed without one.
// Public answers carry names, times, direction and weather only (no MMSI, no positions).
const PHOTO_KEY = process.env.PHOTO_KEY || LOCAL_AIS_KEY;
const PHOTO_MAX_BYTES = 400 * 1024;
const PHOTO_BUDGET_BYTES = (parseInt(process.env.PHOTO_BUDGET_MB) || 300) * 1024 * 1024;
const { ObjectId } = require('mongodb');
let photoBytesTotal = null;   // running total, counted from the database on first use

async function prunePhotos() {
  if (photoBytesTotal == null) {
    const agg = await passPhotosCollection.aggregate([{ $group: { _id: null, b: { $sum: '$bytes' } } }]).toArray();
    photoBytesTotal = agg.length ? agg[0].b : 0;
  }
  while (photoBytesTotal > PHOTO_BUDGET_BYTES) {
    const oldest = await passPhotosCollection.find({}, { projection: { jpeg: 0 } }).sort({ takenAt: 1 }).limit(50).toArray();
    if (!oldest.length) break;
    const drop = [];   // just enough of the oldest to get back under the budget
    for (const o of oldest) { if (photoBytesTotal <= PHOTO_BUDGET_BYTES) break; drop.push(o._id); photoBytesTotal -= o.bytes || 0; }
    await passPhotosCollection.deleteMany({ _id: { $in: drop } });
    await passingsCollection.updateMany({ photoId: { $in: drop } }, { $unset: { photoId: '' } }); passesChanged();
    console.log('📷 Dropped ' + drop.length + ' oldest pass pictures to stay under the photo budget');
  }
}

app.post('/api/passages/photo', async (req, res) => {
  if (!PHOTO_KEY || req.get('x-photo-key') !== PHOTO_KEY) return res.status(401).json({ error: 'bad key' });
  if (!passingsCollection || !passPhotosCollection) return res.status(503).json({ error: 'no database' });
  try {
    const { mmsi, passedTime, jpegBase64 } = req.body || {};
    const jpeg = Buffer.from(String(jpegBase64 || ''), 'base64');
    if (!mmsi || jpeg.length < 1000 || jpeg[0] !== 0xFF || jpeg[1] !== 0xD8) return res.status(400).json({ error: 'need mmsi and a JPEG' });
    if (jpeg.length > PHOTO_MAX_BYTES) return res.status(413).json({ error: 'picture over ' + (PHOTO_MAX_BYTES >> 10) + ' KB' });
    // Attach it to that ship's pass closest to the given time (within 20 min)
    const at = passedTime ? new Date(passedTime) : new Date();
    if (isNaN(at.getTime())) return res.status(400).json({ error: 'bad passedTime' });
    const win = 20 * 60 * 1000;
    const cands = await passingsCollection.find({ mmsi: Number(mmsi) || mmsi, passedTime: { $gte: new Date(at.getTime() - win), $lte: new Date(at.getTime() + win) } }).toArray();
    if (!cands.length) return res.status(404).json({ error: 'no pass for that ship near that time' });
    const pass = cands.sort((x, y) => Math.abs(x.passedTime - at) - Math.abs(y.passedTime - at))[0];
    if (pass.photoId) return res.json({ ok: true, already: true });
    const ins = await passPhotosCollection.insertOne({ passingId: pass._id, takenAt: new Date(), bytes: jpeg.length, jpeg });
    await passingsCollection.updateOne({ _id: pass._id }, { $set: { photoId: ins.insertedId } }); passesChanged();
    if (photoBytesTotal != null) photoBytesTotal += jpeg.length;
    prunePhotos().catch(e => console.error('📷 prune failed:', e.message));
    console.log('📷 Pass picture saved: ' + pass.name + ' (' + Math.round(jpeg.length / 1024) + ' KB)');
    res.json({ ok: true, name: pass.name });
  } catch (e) {
    console.error('📷 photo upload failed:', e.message);
    res.status(500).json({ error: 'could not save picture' });
  }
});

const thumbs = require('./thumbs');
async function passPhoto(id) {
  const doc = passPhotosCollection && await passPhotosCollection.findOne({ _id: new ObjectId(id) }); if (!doc) return null;
  return Buffer.isBuffer(doc.jpeg) ? doc.jpeg : Buffer.from(doc.jpeg.value());   // Mongo hands back a BSON Binary
}
app.get('/api/passages/photo/:id', async (req, res) => {   // ?w=640 asks for the small copy
  try {
    const id = req.params.id, want = req.query.w === String(thumbs.WIDTH), little = want ? await thumbs.small(id, () => passPhoto(id)) : null, jpeg = little || await passPhoto(id);
    if (!jpeg) return res.status(404).end();
    res.set('Cache-Control', want && !little ? 'public, max-age=3600' : 'public, max-age=2592000, immutable').type('image/jpeg').send(jpeg);
  } catch (e) { res.status(404).end(); }
});

let passageMonthsCache = { at: 0, months: [] };
async function passageMonths() {
  if (Date.now() - passageMonthsCache.at < 10 * 60 * 1000) return passageMonthsCache.months;
  const rows = await passingsCollection.aggregate([
    { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$passedTime', timezone: STRAITS_TZ } }, n: { $sum: 1 } } },
    { $sort: { _id: -1 } }]).toArray();
  passageMonthsCache = { at: Date.now(), months: rows.filter(r => r._id).map(r => ({ month: r._id, passes: r.n })) };
  return passageMonthsCache.months;
}
function passOut(r) {
  return { name: r.name, direction: r.direction, at: new Date(r.passedTime).getTime(),
    weather: r.weather || null, photo: r.photoId ? '/api/passages/photo/' + r.photoId : null, ...(r.track ? { track: true } : {}) };
}
// The path of one pass, for replays: /api/passages/track?ship=NAME&at=<the pass's `at` from /api/passages>.
// Unlike the answers above this one does hold positions (of a pass that already happened), still no MMSI.
app.get('/api/passages/track', async (req, res) => {
  const name = String(req.query.ship || '').slice(0, 60), at = Number(req.query.at);
  if (!name || !(at > 1e12 && at < 1e13)) return res.status(400).json({ error: 'need ship and at' });
  try {
    const t = await passTracks.read(name, at);
    if (!t) return res.status(404).json({ error: 'no track saved for that pass' });
    res.set('Cache-Control', t.done ? 'public, max-age=86400' : 'no-store').json(t);
  } catch (e) {
    console.error('pass track failed:', e.message);
    res.status(500).json({ error: 'could not read the track' });
  }
});
// The same path in the form the 3D view reads: `at` is the moment her track crosses the bridge line
app.get('/api/tracks', (req, res) => res.set('Cache-Control', 'no-store').json({ recording: !!passTracks.tracks, crossings: [] }));
app.get('/api/track', async (req, res) => {
  const name = String(req.query.ship || '').slice(0, 60), near = Number(req.query.at);
  if (!name || !(near > 1e12 && near < 1e13)) return res.status(400).json({ error: 'need ship and at' });
  try {
    const t = await passTracks.read(name, near), at = t && crossingOf(t.points, t.at), d = t && t.dimension;
    if (!t || at === null) return res.status(404).json({ error: 'no track saved for that pass' });
    res.set('Cache-Control', t.done ? 'public, max-age=86400' : 'no-store').json({ at, dim: d ? [d.A, d.B, d.C, d.D] : null, points: t.points });
  } catch (e) {
    console.error('3D track failed:', e.message);
    res.status(500).json({ error: 'could not read the track' });
  }
});
// Where every ship was in the last 24 hours and the weather of each hour, for the 3D view's time slider. Worked out at most once a minute.
let historyAnswer = { at: 0, busy: null };
app.get('/api/history', async (req, res) => {
  try {
    if (!historyAnswer.busy && Date.now() - historyAnswer.at > 60000) {
      historyAnswer = { at: Date.now(), busy: (async () => {
        const [passes, weather] = await Promise.all([passTracks.since(Date.now() - 24.5 * 3600e3), pastWeather()]);
        return zlib.gzipSync(JSON.stringify({ ...shipHistory.read(passes, (m, name) => shouldHideVessel(m, name)), weather }));
      })() };
      historyAnswer.body = historyAnswer.busy.finally(() => { historyAnswer.busy = null; });
    }
    const body = await historyAnswer.body, zip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    res.set({ 'Cache-Control': 'public, max-age=30', 'Content-Type': 'application/json; charset=utf-8', Vary: 'Accept-Encoding', ...(zip ? { 'Content-Encoding': 'gzip' } : {}) }).send(zip ? body : zlib.gunzipSync(body));
  } catch (e) {
    historyAnswer = { at: 0, busy: null }; console.error('history failed:', e.message);
    res.status(500).json({ error: 'could not read the last day' });
  }
});
// The answers are remembered: for a minute as they are, and for an hour more they are sent at once while a fresh one is worked out.
// A new pass or picture clears them (passesChanged), so nothing new ever waits
const passAnswers = new Map();
function passesChanged() { passAnswers.clear(); }
function passagesAnswer(ship, asked) {
  const key = ship ? 's' + ship.replace(/[^A-Za-z0-9]/g, '').toLowerCase() + '|' + ship : 'm' + asked, have = passAnswers.get(key), age = have ? Date.now() - have.at : Infinity;
  if (have && (age < 60e3 || have.busy)) return have.body;
  const fresh = readPassages(ship, asked), e = { at: Date.now(), busy: true, body: have && age < 3660e3 ? have.body : fresh };
  passAnswers.set(key, e); if (passAnswers.size > 60) passAnswers.delete(passAnswers.keys().next().value);
  fresh.then(() => { e.body = fresh; e.busy = false; }, () => { if (passAnswers.get(key) === e) passAnswers.delete(key); });
  return e.body;
}
setInterval(() => { if (passingsCollection) for (const m of ['', etDateParts(new Date()).ymd.slice(0, 7)]) Promise.resolve(passagesAnswer('', m)).catch(() => {}); }, 5 * 60e3).unref();   // the list everybody opens stays ready
async function readPassages(ship, asked) {
  const months = await passageMonths();
  let rows, month = null;
  if (ship) {
    // Loose match, so "CLYDE S VANENKEVORT" finds "CLYDE S. VANENKEVORT"
    const letters = ship.replace(/[^A-Za-z0-9]/g, '');
    if (!letters) return null;
    const rx = new RegExp('^[^A-Za-z0-9]*' + letters.split('').join('[^A-Za-z0-9]*') + '[^A-Za-z0-9]*$', 'i');
    rows = await passingsCollection.find({ name: rx }).sort({ passedTime: -1 }).limit(500).toArray();
  } else {
    month = asked || (months[0] ? months[0].month : etDateParts(new Date()).ymd.slice(0, 7));
    const [y, m] = month.split('-').map(Number);
    // Wide UTC window, then keep the passes that fall in the month on Straits (Eastern) time
    rows = await passingsCollection.find({ passedTime: { $gte: new Date(Date.UTC(y, m - 1, 1) - 864e5), $lt: new Date(Date.UTC(y, m, 1) + 864e5) } })
      .sort({ passedTime: -1 }).limit(3000).toArray();
    rows = rows.filter(r => etDateParts(new Date(r.passedTime)).ymd.slice(0, 7) === month);
  }
  const passes = rows.map(passOut);
  const byShip = {}, byDay = {};
  passes.forEach(p => {
    byShip[p.name] = (byShip[p.name] || 0) + 1;
    const d = etDateParts(new Date(p.at)).ymd; byDay[d] = (byDay[d] || 0) + 1;
  });
  const busiest = Object.entries(byDay).sort((a, b) => b[1] - a[1])[0];
  return JSON.stringify({
    months, month, ship: ship || null,
    summary: {
      passes: passes.length,
      eastbound: passes.filter(p => p.direction === 'eastbound').length,
      westbound: passes.filter(p => p.direction === 'westbound').length,
      ships: Object.keys(byShip).length,
      photos: passes.filter(p => p.photo).length,
      busiestDay: busiest ? { date: busiest[0], passes: busiest[1] } : null,
      topShips: Object.entries(byShip).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([name, n]) => ({ name, passes: n }))
    },
    passes
  });
}
app.get('/api/passages', async (req, res) => {
  if (!passingsCollection) {
    return res.json({ months: [], month: null, passes: recentPassingsMemory.map(passOut), note: 'database offline: recent passes only' });
  }
  try {
    const body = await passagesAnswer(String(req.query.ship || '').trim().slice(0, 60), /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : '');
    if (!body) return res.status(400).json({ error: 'ship name needed' });
    res.set('Cache-Control', 'public, max-age=60').type('application/json').send(body);
  } catch (e) {
    console.error('passages failed:', e.message);
    res.status(500).json({ error: 'could not read passages' });
  }
});
// A link to one ship shows her name and picture when it is shared (previews.js); every other link gets the page as it is
app.get('/passages', async (req, res) => {
  const file = path.join(__dirname, 'passages.html'), letters = String(req.query.ship || '').slice(0, 60).replace(/[^A-Za-z0-9]/g, '');
  if (!letters || !passingsCollection) return res.sendFile(file);
  try {
    const rows = await passingsCollection.find({ name: new RegExp('^[^A-Za-z0-9]*' + letters.split('').join('[^A-Za-z0-9]*') + '[^A-Za-z0-9]*$', 'i') }).sort({ passedTime: -1 }).limit(500).toArray();
    if (!rows.length) return res.sendFile(file);
    res.set('Cache-Control', 'public, max-age=60').type('html').send(shipPreview(await fs.promises.readFile(file, 'utf8'), rows.map(passOut), Number(req.query.pass), SITE_URL));
  } catch (e) { console.error('ship preview failed:', e.message); if (!res.headersSent) res.sendFile(file); }
});

// ── Ship alerts: visitors who asked get a notification about 15 minutes before a ship arrives (alerts.js) ──
const { Alerts } = require('./alerts');
const { shipPreview } = require('./previews');
const SITE_URL = 'https://ships.shadowofthebridge.com';
let alerts = null;
function startAlerts(visitors) {
  const saved = async id => (await configCollection.findOne({ _id: id }) || {}).v, keep = (id, v) => configCollection.updateOne({ _id: id }, { $set: { v } }, { upsert: true });
  const a = new Alerts({ site: SITE_URL, coming: () => shipsComing(20, true), store: {
    keys: () => saved('alert_keys'), saveKeys: v => keep('alert_keys', v), sent: () => saved('alerts_sent'), saveSent: v => keep('alerts_sent', v),
    all: async () => (await visitors.find({}).toArray()).map(({ _id, ...s }) => [_id, s]), put: (id, s) => visitors.replaceOne({ _id: id }, { ...s, at: new Date() }, { upsert: true }), drop: id => visitors.deleteOne({ _id: id }) } });
  a.start().then(() => { alerts = a; });
}
const alertsAnswer = ask => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!alerts) return res.status(503).json({ error: 'Alerts are not available right now.' });
  try { const [code, out] = await ask(alerts, req); res.status(code).json(out); } catch (e) { console.error('🔔 alerts:', e.message); res.status(500).json({ error: 'Alerts are not available right now.' }); }
};
app.get('/api/alerts/key', alertsAnswer(a => a.key()));
app.post('/api/alerts', alertsAnswer((a, req) => a.save(req.body, String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim())));
app.post('/api/alerts/off', alertsAnswer((a, req) => a.off(req.body)));
// ── For search engines (search.js): what they may read, and the list of pages with one for every ship ──
const { robots, sitemap } = require('./search');
let mapAnswer = { at: 0, body: null };
// Proves to Google Search Console that the site is ours. Keep it: Google checks again from time to time
app.get('/google1b780fa6bfce7f2d.html', (req, res) => res.type('html').send('google-site-verification: google1b780fa6bfce7f2d.html'));
app.get('/robots.txt', (req, res) => res.set('Cache-Control', 'public, max-age=3600').type('text/plain').send(robots(SITE_URL)));
app.get('/sitemap.xml', async (req, res) => {
  if (!mapAnswer.body || Date.now() - mapAnswer.at > 3600e3) {
    let ships = null;
    try { if (passingsCollection) ships = (await passingsCollection.aggregate([{ $group: { _id: { name: '$name', mmsi: '$mmsi' }, last: { $max: '$passedTime' } } }, { $limit: 5000 }]).toArray()).filter(r => r._id.name && !shouldHideVessel(r._id.mmsi, r._id.name)).map(r => ({ name: r._id.name, last: r.last })); }
    catch (e) { console.error('sitemap failed:', e.message); }
    if (ships) mapAnswer = { at: Date.now(), body: sitemap(SITE_URL, ships) }; else if (!mapAnswer.body) return res.type('application/xml').send(sitemap(SITE_URL, []));   // the pages alone until the database answers
  }
  res.set('Cache-Control', 'public, max-age=3600').type('application/xml').send(mapAnswer.body);
});
app.get('/upcoming', (req, res) => res.sendFile(path.join(__dirname, 'upcoming.html')));

// ── /site.js: shared by the public pages ──
// Loads Google Analytics when GA_ID (a "G-..." measurement ID) is set on Render, and counts clicks on the
// hotel booking buttons (links with data-hotel) as a "book_click" event. With no GA_ID it does nothing.
const GA_ID = /^G-[A-Z0-9]{4,16}$/.test(process.env.GA_ID || '') ? process.env.GA_ID : null;
app.get('/site.js', (req, res) => {
  res.set('Cache-Control', 'public, max-age=600').type('application/javascript');
  if (!GA_ID) return res.send('/* analytics off: set GA_ID on the server */');
  res.send(`(function(){
  var s=document.createElement('script'); s.async=true; s.src='https://www.googletagmanager.com/gtag/js?id=${GA_ID}'; document.head.appendChild(s);
  window.dataLayer=window.dataLayer||[]; window.gtag=function(){dataLayer.push(arguments);};
  gtag('js', new Date()); gtag('config', '${GA_ID}');
  document.addEventListener('click', function(e){
    var a=e.target.closest && e.target.closest('a[data-hotel]');
    if (a) gtag('event', 'book_click', { hotel: a.getAttribute('data-hotel'), link_type: a.getAttribute('data-kind') || 'website', page: location.pathname });
  });
})();`);
});

// ── The channel's live streams, for the player on Ships Under the Bridge ──
// A stream's video ID changes whenever it restarts, so every 10 minutes look each camera up by its title:
// first on the channel's Live tab, then in the channel's video feed (YouTube sometimes serves the Live tab
// to servers without the list). The last IDs found are saved, so a restart or a failed lookup keeps them.
const YT_CHANNEL_ID = 'UCfNWUHvOsckqB-h6OMZBUMg';   // Riviera Motel Mackinaw City
const LIVE_CAMS = [   // shown in this order; the first one plays by itself
  // match: on the Live tab (already live only). feed: stricter, since the feed also lists ship clips titled "... | Freighter Cam"
  { key: 'freighter', label: 'Freighter Cam',   match: /freighter cam/i,            feed: /live freighter cam/i },
  { key: 'bridge',    label: 'Bridge Cam',      match: /mackinac bridge camera/i,   feed: /live\W*mackinac bridge camera/i },
  { key: 'aurora',    label: 'Northern Lights', match: /all-sky|northern lights|aurora/i, feed: /northern lights live|all-sky aurora cam/i }
];
// Last known IDs (2026-11-06), used until a lookup or the saved copy says otherwise
let liveIds = { freighter: 'oDDBvHSIBcA', bridge: 'Mf_qId_7mlM', aurora: 'CVZSqQVU6l0' };
let liveStreams = { at: 0, source: 'built-in' }, onAir = new Set();   // onAir: the IDs the Live tab listed last time
function liveLockups(html) {
  const start = html.indexOf('var ytInitialData = ');
  if (start < 0) return [];
  const end = html.indexOf(';</script>', start);
  const data = JSON.parse(html.slice(start + 20, end));
  const out = [];
  (function walk(o) {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== 'object') return;
    if (o.lockupViewModel) {
      const v = o.lockupViewModel, title = (((v.metadata || {}).lockupMetadataViewModel || {}).title || {}).content || '';
      if (v.contentId && JSON.stringify(v).includes('BADGE_STYLE_LIVE')) out.push({ videoId: v.contentId, title });
    }
    Object.values(o).forEach(walk);
  })(data);
  return out;
}
function feedEntries(xml) {   // newest first, as the feed lists them
  const out = [], re = /<yt:videoId>([\w-]{11})<\/yt:videoId>[\s\S]*?<title>([^<]*)<\/title>/g;
  let m; while ((m = re.exec(xml))) out.push({ videoId: m[1], title: m[2] });
  return out;
}
async function ytGet(url) {
  const ac = new AbortController(); const to = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(url, { signal: ac.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Accept-Language': 'en-US,en;q=0.8', 'Cookie': 'CONSENT=YES+1; SOCS=CAI' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(to); }
}
let liveTimer = null;
async function refreshLiveStreams() {
  clearTimeout(liveTimer);
  const found = {}; let source = null;
  try {
    const live = liveLockups(await ytGet('https://www.youtube.com/channel/' + YT_CHANNEL_ID + '/streams'));
    LIVE_CAMS.forEach(c => { const v = live.find(x => c.match.test(x.title)); if (v) found[c.key] = v.videoId; }); onAir = new Set(live.map(x => x.videoId));
    if (Object.keys(found).length) source = 'live tab';
  } catch (e) { console.error('📺 Live tab lookup failed:', e.message); }
  if (Object.keys(found).length < LIVE_CAMS.length) {
    try {
      const feed = feedEntries(await ytGet('https://www.youtube.com/feeds/videos.xml?channel_id=' + YT_CHANNEL_ID));
      LIVE_CAMS.forEach(c => { if (found[c.key]) return; const v = feed.find(x => c.feed.test(x.title)); if (v) { found[c.key] = v.videoId; source = source ? source + ' + feed' : 'feed'; } });
    } catch (e) { console.error('📺 Feed lookup failed:', e.message); }
  }
  if (Object.keys(found).length) {
    const changed = LIVE_CAMS.some(c => found[c.key] && found[c.key] !== liveIds[c.key]);
    liveIds = Object.assign({}, liveIds, found);
    liveStreams = { at: Date.now(), source };
    if (changed) console.log('📺 Live streams now:', JSON.stringify(liveIds));
    if (configCollection) configCollection.updateOne({ _id: 'live_streams' }, { $set: { ids: liveIds, at: new Date() } }, { upsert: true }).catch(() => {});
  }
  // Nothing found at all: try again sooner
  liveTimer = setTimeout(refreshLiveStreams, (Object.keys(found).length ? 10 : 2) * 60 * 1000);
}
(async function startLiveStreams() {
  // Wait for the database (up to ~20 s) so the saved IDs load before the first lookup
  for (let i = 0; i < 20 && !configCollection; i++) await new Promise(r => setTimeout(r, 1000));
  try {
    const doc = configCollection && await configCollection.findOne({ _id: 'live_streams' });
    if (doc && doc.ids) { liveIds = Object.assign({}, liveIds, doc.ids); liveStreams.source = 'saved'; }
  } catch (e) { /* keep the built-in IDs */ }
  refreshLiveStreams();
})();
app.get('/api/live-streams', (req, res) => {
  res.set('Cache-Control', 'public, max-age=120');
  const cams = LIVE_CAMS.filter(c => liveIds[c.key]).map(c => ({ key: c.key, label: c.label, videoId: liveIds[c.key] }));
  res.json({ cams, checkedAt: liveStreams.at || null, source: liveStreams.source, channel: 'https://www.youtube.com/@RivieraMotelMackinawCity/streams' });
});

// A page for each camera (live-pages.js), made for Google's LIVE badge: /live is the bridge, /live/freighter the ships
const { CAMS: CAM_PAGES, details: camDetails, livePage } = require('./live-pages');
for (const key of Object.keys(CAM_PAGES)) app.get(CAM_PAGES[key].path, async (req, res) => {
  const id = liveIds[key], d = id ? await camDetails(id, ytGet) : {};
  res.set('Cache-Control', 'public, max-age=120').type('html').send(livePage(await fs.promises.readFile(path.join(__dirname, 'live.html'), 'utf8'), key, id, d, onAir.has(id), SITE_URL));
});

// Health / status check (used by UptimeRobot and monitoring)
app.get('/api/status', async (req, res) => {
  const stats = await getShipStats();
  // Prune vessels not heard from in 10 minutes
  const cutoff = Date.now() - 10 * 60 * 1000;
  Object.keys(recentVessels).forEach(k => { if (recentVessels[k].lastSeen < cutoff) delete recentVessels[k]; });
  res.json({
    status: 'Ship Tracker Proxy Server Running',
    connections: wss.clients.size,
    database: db ? 'Connected' : 'Disconnected',
    aisstream: {
      connected: !!(aisConnection && aisConnection.readyState === WebSocket.OPEN),
      lastMessageSecondsAgo: lastAisMessageAt ? Math.round((Date.now() - lastAisMessageAt) / 1000) : null,
      messagesSinceBoot: aisMessagesTotal,
      vesselsLast10Min: Object.values(recentVessels).map(v => v.name)
    },
    localReceiver: {
      configured: !!LOCAL_AIS_KEY,
      lastMessageSecondsAgo: lastLocalMessageAt ? Math.round((Date.now() - lastLocalMessageAt) / 1000) : null,
      messagesSinceBoot: localMessagesTotal
    },
    aishub: allBoats.status(),   // ships from AISHub, on the website only
    stats: stats,
    timestamp: new Date().toISOString()
  });
});

// ── PTZ camera cue ─────────────────────────────────────────────
// Which preset should the PTZ camera hold right now? Home Assistant polls this
// every ~15s and calls ptz_goto_preset for the returned zone. POSITION-driven
// (not a timer), so vessel speed doesn't matter — the closest in-range moving
// vessel wins, and the camera follows it through west → bridge → east zones.
const PTZ_BRIDGE_IN_MI  = 0.5;    // zoom IN when an APPROACHING vessel is within this of the bridge LINE (perfect entry timing)
const PTZ_CLEAR_MARGIN_MI = 0.095; // after the pass, hold until the ship is its own length + ~500 ft past the line (whole ship clear)
const PTZ_SPAN_ALONG_KM = 2.0;    // only ships within ~1.2 mi of mid-span (north/south) count as "at the bridge"
// Ship length in miles for the hold: AIS size, else the curated database (≥300 ft), else a typical
// laker. A tug's own length isn't the barge it pushes, so tug-barge units use a long default.
function shipLenMi(mmsi, name) {
  const info = staticInfo[mmsi] || {}, isTow = TOW_TYPES.has(info.type), unit = towUnit(name);
  if (unit) return unit.lenFt / 5280;
  if (isTow) return 800 / 5280;
  if (info.length) return info.length * 3.28084 / 5280;
  if (SHIP_LEN_FT[lenKey(name)]) return SHIP_LEN_FT[lenKey(name)] / 5280;
  const db = DB_LEN_M[lenKey(name)];
  return (db && db * 3.28084 >= 300) ? db * 3.28084 / 5280 : 700 / 5280;
}
const PTZ_FRESH_MS  = 90 * 1000;  // ignore a vessel not heard from in 90 s
// Current PTZ preset zone, updated every time Home Assistant polls the cue below.
// Broadcast to overlays so the AIS label overlay shows ONLY while the camera is at
// the calibrated 'bridge' preset (the labels are calibrated for that one framing).
let currentPtzZone = 'home';
let ptzZoneAt = Date.now();
function reportPtzZone(zone) {
  currentPtzZone = zone;
  ptzZoneAt = Date.now();
  broadcastToClients({ type: 'ptz_zone', zone: zone, at: ptzZoneAt });
}

// ── Shepler's ferry camera cue (camera only — NOT the banner/narration) ─
// Shepler's "Mighty Mac" departures detour UNDER the bridge; their direct runs head east and never
// come near the span. So we track the fleet's REAL AIS position and cue the PTZ only when one is
// actually AT the bridge — no blind schedule, and it never zooms for a run that doesn't go under.
// These MMSIs stay in the banner/narration blocklist; this only moves the camera. (Fleet MMSIs
// verified on MarineTraffic/VesselFinder 2026-07-28.)
const SHEPLERS_FERRIES = new Set([
  367721870, // WYANDOT
  367721930, // CAPT. SHEPLER
  367721890, // MISS MARGY
  367721960, // THE HOPE
  368469170, // FELICITY
  368165150, // WILLIAM RICHARD
  367721390, // SACRE BLEU (freight/ice boat)
]);
const FERRY_BRIDGE_MI = 0.75;   // a Shepler's ferry within this of the bridge = going under → cue the camera
const ferryNearBridge = {};     // mmsi -> { distKm, at }  (camera-cue only; never broadcast)
// From early afternoon the Shepler's "Mighty Mac" runs get frequent (back-and-forth under the span),
// so the ferry zoom fires too often. Pause JUST the ferry cue from 1 PM Eastern until midnight;
// freighters still trigger the bridge preset normally the whole time.
const FERRY_CUE_CUTOFF_HOUR = 13; // 1 PM local (Eastern)
function ferryCueActiveNow() {
  try { return etDateParts(new Date()).hour < FERRY_CUE_CUTOFF_HOUR; }
  catch (e) { return true; }      // if the TZ lookup ever fails, leave the cue on rather than break it
}
function isFerryAtBridge() {
  if (!ferryCueActiveNow()) return false;   // paused after 1 PM — too many ferry crossings this time of day
  const now = Date.now();
  // within range, heard recently, AND actually moving (a passing ferry keeps steerage way; a
  // docked/drifting boat sits near 0 kn and must never lock the camera).
  return Object.values(ferryNearBridge).some(v => now - v.at < 90000 && v.distKm * 0.621371 <= FERRY_BRIDGE_MI && (v.speed || 0) >= 2);
}

// ── Camera decision log — records each preset CHANGE and why (viewable at /ptz-log) ──
const recentPtzEvents = []; // newest first: { at, zone, reason, name, mmsi, distanceMi }
let lastPtzLogZone = null;
function logPtz(zone, reason, extra) {
  if (zone === lastPtzLogZone) return;   // only log real changes, not every 15 s poll
  lastPtzLogZone = zone;
  const ev = { at: Date.now(), zone: zone, reason: reason, ...(extra || {}) };
  recentPtzEvents.unshift(ev);
  if (recentPtzEvents.length > 500) recentPtzEvents.pop();
  if (ptzLogCollection) ptzLogCollection.insertOne({ ...ev }).catch(e => console.error('ptz-log write:', e.message));
}

// ── Ship auto-aim pause (server-side, persistent) — pauses ONLY the vessel-driven camera cue
// (freighters + ferries). The night-park (10 PM) and morning-Home (5 AM) automations live in
// Home Assistant on time triggers and never touch this endpoint, so they keep running while paused.
let cameraAimPaused = false;
async function persistCameraState() {
  if (!configCollection) return;
  try {
    await configCollection.updateOne({ _id: 'camera' }, { $set: { aimPaused: cameraAimPaused, updatedAt: new Date() } }, { upsert: true });
  } catch (e) { console.error('📷 camera state persist:', e.message); }
}
async function loadCameraState() {
  if (!configCollection) return;
  try {
    const doc = await configCollection.findOne({ _id: 'camera' });
    if (doc && doc.aimPaused) { cameraAimPaused = true; console.log('📷 Ship auto-aim restored to PAUSED'); }
  } catch (e) { console.error('📷 camera state load:', e.message); }
}
function cameraState() { return { aimPaused: cameraAimPaused }; }

app.get('/api/ptz-cue', (req, res) => {
  const now = Date.now();
  if (cameraAimPaused) {
    // Vessel auto-aim paused — don't compute or log ship moves. The night/morning HA schedule owns the camera.
    logPtz('paused', 'Ship auto-aim paused — camera left to the night/morning schedule');
    reportPtzZone('home');   // hides the AIS labels; does not itself move the camera
    return res.json({ active: false, paused: true, zone: 'home' });
  }
  let best = null;
  Object.keys(nearBridge).forEach(k => {
    const v = nearBridge[k];
    if (now - v.at > PTZ_FRESH_MS) { delete nearBridge[k]; return; }
    // distance that matters to the camera: before/past the bridge line for ships near the span, else plain distance
    const nearSpan = v.lineKm != null && Math.abs(v.alongKm) <= PTZ_SPAN_ALONG_KM;
    const camKm = nearSpan ? Math.abs(v.lineKm) : v.distKm;
    if (!best || camKm < best.camKm) best = Object.assign({ mmsi: +k, camKm: camKm, nearSpan: nearSpan }, v);
  });
  if (!best) {
    const ferry = isFerryAtBridge();   // no freighter in range → cue the bridge if a Shepler's ferry is passing under
    const zone = ferry ? 'bridge' : 'home';
    logPtz(zone, ferry ? "Shepler's ferry passing under the bridge" : 'no vessel in range — camera at Home (wide)');
    reportPtzZone(zone);
    return res.json({ active: ferry, zone: zone, ferry: ferry });
  }
  const distMi = +(best.camKm * 0.621371).toFixed(2);
  // Zoom in 0.5 mi before the bridge line; after the pass, hold until the WHOLE ship has cleared
  // (its length + ~500 ft past the line — the AIS antenna is often near the bow), then back to Home.
  const departing = best.closing === false;
  const holdMi = +(shipLenMi(best.mmsi, best.name) + PTZ_CLEAR_MARGIN_MI).toFixed(2);
  const threshold = departing ? holdMi : PTZ_BRIDGE_IN_MI;
  let zone = (best.nearSpan && distMi <= threshold) ? 'bridge' : (best.side === 'west' ? 'west' : 'east');
  let reason = zone === 'bridge'
    ? (departing ? best.name + ' clearing the bridge — ' + distMi + ' mi past (holds to ' + holdMi + ' mi: ship length + 500 ft)'
                 : best.name + ' at the bridge — ' + distMi + ' mi before it, approaching')
    : 'tracking ' + best.name + ' from the ' + best.side + ' — ' + distMi + ' mi out';
  if (zone !== 'bridge' && isFerryAtBridge()) { zone = 'bridge'; reason = "Shepler's ferry passing under (while " + best.name + ' approaches)'; }
  logPtz(zone, reason, { name: best.name, mmsi: best.mmsi, distanceMi: distMi });
  reportPtzZone(zone);
  res.json({ active: true, zone: zone, mmsi: best.mmsi, name: best.name, side: best.side,
             distanceMi: distMi, speedKn: +(best.speed || 0).toFixed(1), closing: best.closing !== false });
});

// Camera decision log — when the preset changed and why
app.get('/api/ptz-log', async (req, res) => {
  try {
    if (ptzLogCollection) {
      const rows = await ptzLogCollection.find({}).sort({ at: -1 }).limit(300).toArray();
      return res.json({ events: rows.map(r => ({ at: r.at, zone: r.zone, reason: r.reason, name: r.name || null, mmsi: r.mmsi || null, distanceMi: r.distanceMi || null })) });
    }
    res.json({ events: recentPtzEvents.slice(0, 300) });
  } catch (e) { res.json({ events: recentPtzEvents.slice(0, 300) }); }
});
app.get('/ptz-log', (req, res) => res.sendFile(path.join(__dirname, 'ptz-log.html')));

// ── Ship auto-aim manual controls (pause/resume, persistent) — used by the /ptz-log page.
// Same key as the narration controls. Pauses only vessel-driven moves; HA night/morning untouched.
app.get('/api/ptz/state', (req, res) => res.json(cameraState()));
app.get('/api/ptz/pause', (req, res) => {
  if (!narrationControlAuthed(req, res)) return;
  cameraAimPaused = true; persistCameraState();
  logPtz('paused', 'Ship auto-aim paused from /ptz-log');
  reportPtzZone('home');
  console.log('📷 Ship auto-aim PAUSED');
  res.json(cameraState());
});
app.get('/api/ptz/resume', (req, res) => {
  if (!narrationControlAuthed(req, res)) return;
  cameraAimPaused = false; persistCameraState();
  lastPtzLogZone = null;   // let the next real decision log fresh
  console.log('📷 Ship auto-aim RESUMED');
  res.json(cameraState());
});

// ── AIS-driven PTZ tracker — DRY RUN (prep for the Axis Q6358-LE) ──────────────
// Every second, works out where a steerable PTZ on the camera mast WOULD point to follow
// the current target ship: true-bearing pan, tilt to the hull, and a zoom (horizontal field
// of view) that keeps the ship a steady size in frame. Nothing is sent to a camera yet —
// /tracker shows the decisions so aiming and ship-picking can be checked on real passes.
// Later, a small driver on the OBS PC reads /api/tracker and turns pan/tilt/hfov into VAPIX
// commands using its own calibration (north offset, zoom curve).
const TRK_CAM = { lat: 45.78712606267091, lon: -84.72825497388841, heightM: 9.1 }; // label-overlay mast, ~30 ft up
const TRK_HFOV_WIDE = 58.5, TRK_HFOV_TELE = 2.17, TRK_ZOOM_MAX = 27; // Q6358-LE: 27x optical (past that is digital)
const TRK_FILL = 0.5;            // ship spans ~half the frame: room ahead of the bow, and tolerant of where
                                 // its AIS antenna sits (stern on salties, bow on old lakers)
const TRK_AIM_HEIGHT_M = 8;      // aim at mid-superstructure, not the waterline
const TRK_DEFAULT_LEN_M = 180;   // unknown length, or a tug whose barge isn't in its own AIS length
const TRK_MIN_EXTENT_M = 40;     // bow-on ships still get a sensible frame
const TRK_FRESH_MS = 90 * 1000;
const TRK_DR_MAX_S = 60;         // never dead-reckon more than a minute past the last fix
const TRK_RELEASE_MI = 2;        // let a departing ship go this far past the bridge, then back to the wide view

function trkBearing(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180, dl = (lon2 - lon1) * r;
  const y = Math.sin(dl) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos(dl);
  return (Math.atan2(y, x) / r + 360) % 360;
}
// Dead-reckon along course over ground between AIS fixes so the camera leads the ship smoothly
function trkPredict(v, now) {
  const dt = Math.min((now - v.at) / 1000, TRK_DR_MAX_S);
  if (!(dt > 0) || !v.speed || v.cog == null) return { lat: v.lat, lon: v.lon };
  const d = v.speed * 0.514444 * dt, R = 6371000, c = v.cog * Math.PI / 180;
  return { lat: v.lat + (d * Math.cos(c) / R) * 180 / Math.PI,
           lon: v.lon + (d * Math.sin(c) / (R * Math.cos(v.lat * Math.PI / 180))) * 180 / Math.PI };
}
// Zoom ratio for a field of view, log-interpolated so the ends match the spec (58.5° = 1x, 2.3° = 31x).
// Approximate until the real zoom curve is measured on the camera.
function trkZoomX(hfov) {
  return Math.exp(Math.log(TRK_ZOOM_MAX) * Math.log(TRK_HFOV_WIDE / hfov) / Math.log(TRK_HFOV_WIDE / TRK_HFOV_TELE));
}
function trkAimAt(lat, lon, hfov) {
  const distM = haversineKm(TRK_CAM.lat, TRK_CAM.lon, lat, lon) * 1000;
  return { pan: +trkBearing(TRK_CAM.lat, TRK_CAM.lon, lat, lon).toFixed(2),
           tilt: +(Math.atan2(TRK_AIM_HEIGHT_M - TRK_CAM.heightM, Math.max(distM, 1)) * 180 / Math.PI).toFixed(2),
           hfov: +hfov.toFixed(2), zoomX: +trkZoomX(hfov).toFixed(1), distMi: +(distM / 1609.344).toFixed(2) };
}
// AIS positions are the GPS antenna, A m behind the bow and B m ahead of the stern: often near the stern on salties,
// at the bow on old lakers. Aim at the middle of the hull instead, (A - B) / 2 m forward along the course. Not for
// tows: the AIS size is the tug's, and where the barge's middle is isn't known.
function trkHullCenter(v, p, info) {
  const a = info.toBow, b = info.toStern, unit = towUnit(v.name);
  let d;
  if (unit && v.cog != null) d = unit.lenFt * 0.3048 / 2 - (unit.antSternM != null ? unit.antSternM : TOW_ANT_STERN_M);
  else if (!(a > 0 && b > 0) || v.cog == null || TOW_TYPES.has(info.type)) return p;
  else d = (a - b) / 2;
  const c = v.cog * Math.PI / 180, R = 6371000;
  return { lat: p.lat + (d * Math.cos(c) / R) * 180 / Math.PI,
           lon: p.lon + (d * Math.sin(c) / (R * Math.cos(p.lat * Math.PI / 180))) * 180 / Math.PI, shiftM: Math.round(d) };
}
function trkAim(v, now) {
  const info = staticInfo[v.mmsi] || {};
  const p = trkHullCenter(v, trkPredict(v, now), info);
  const distM = haversineKm(TRK_CAM.lat, TRK_CAM.lon, p.lat, p.lon) * 1000;
  // Length: the ship's own AIS size first, then the curated database, then a typical freighter.
  // A tug's AIS/database length is just the tug (~100-140 ft), not the barge it pushes, so those
  // and anything under 300 ft fall through to the default rather than framing a 700-ft unit too tight.
  const dbLenM = DB_LEN_M[lenKey(v.name)];
  const isTow = TOW_TYPES.has(info.type);
  const unit = towUnit(v.name);
  let lenM = TRK_DEFAULT_LEN_M, lenSrc = 'est';
  if (unit) { lenM = unit.lenFt * 0.3048; lenSrc = 'tow'; }
  else if (info.length && !isTow) { lenM = info.length; lenSrc = 'ais'; }
  else if (SHIP_LEN_FT[lenKey(v.name)]) { lenM = SHIP_LEN_FT[lenKey(v.name)] * 0.3048; lenSrc = 'name'; }
  else if (!isTow && dbLenM && dbLenM * 3.28084 >= 300) { lenM = dbLenM; lenSrc = 'db'; }
  const lenKnown = lenSrc !== 'est';
  // How long the ship LOOKS from the mast: full length broadside, much less bow- or stern-on
  const pan = trkBearing(TRK_CAM.lat, TRK_CAM.lon, p.lat, p.lon);
  const aspect = v.cog == null ? 1 : Math.abs(Math.sin((v.cog - pan) * Math.PI / 180));
  const extentM = Math.max(lenM * aspect, TRK_MIN_EXTENT_M);
  const hfov = Math.min(TRK_HFOV_WIDE, Math.max(TRK_HFOV_TELE, 2 * Math.atan((extentM / TRK_FILL) / 2 / Math.max(distM, 1)) * 180 / Math.PI));
  return Object.assign(trkAimAt(p.lat, p.lon, hfov), { lenFt: Math.round(lenM * 3.28084), lenKnown: lenKnown, lenSrc: lenSrc, pos: { lat: +p.lat.toFixed(5), lon: +p.lon.toFixed(5) }, hullShiftM: p.shiftM || 0 });
}
let trkHome = null;   // wide view on the bridge (computed lazily: BRIDGE_LAT is defined further down)
function trkHomeAim() { return trkHome || (trkHome = trkAimAt(BRIDGE_LAT, BRIDGE_LON, TRK_HFOV_WIDE)); }

const trk = { mode: 'idle', targetMmsi: null, target: null, aim: null, cam: null, motion: null, cmd: null, lastTick: 0, lastGlideNote: 0 };
const trkLog = [];        // newest first: { at, kind, text }
const trkCmdTimes = [];   // would-be speed commands sent to the camera (per-minute count)
const trkSlewTimes = [];  // would-be quick repositions (per-minute count)
function trkNote(kind, text) { trkLog.unshift({ at: Date.now(), kind: kind, text: text }); if (trkLog.length > 300) trkLog.pop(); }

// Approaching vs departing from the ship's COURSE (is it pointed at the bridge?). The distance-delta
// `closing` flag in nearBridge flickers because the same fix often arrives twice (cloud AIS + local
// antenna), and a repeated position reads as "not moving away".
function trkClosing(v) {
  if (v.lineKm != null || v.cog == null) return v.closing !== false;   // nearBridge entries: already line-based
  return Math.cos((v.cog - trkBearing(v.lat, v.lon, BRIDGE_LAT, BRIDGE_LON)) * Math.PI / 180) > 0;
}
// Same eligibility as the preset cue: fresh, moving, in range; Shepler's only near the span and only before 1 PM
function trkCandidates(now) {
  const list = [];
  Object.keys(nearBridge).forEach(k => {
    const v = nearBridge[k];
    if (now - v.at > TRK_FRESH_MS || (v.speed || 0) < 2) return;
    const closing = trkClosing(v);
    if (!closing && v.distKm * 0.621371 > TRK_RELEASE_MI) return;   // passed and well on its way — not worth the frame
    list.push(Object.assign({ mmsi: +k, ferry: false }, v, { closing: closing }));
  });
  if (!list.length && ferryCueActiveNow()) {
    Object.keys(ferryNearBridge).forEach(k => {
      const v = ferryNearBridge[k];
      if (v.lat != null && now - v.at <= TRK_FRESH_MS && (v.speed || 0) >= 2 && v.distKm * 0.621371 <= FERRY_BRIDGE_MI)
        list.push(Object.assign({ mmsi: +k, ferry: true }, v, { name: v.name || "Shepler's ferry", closing: trkClosing(v) }));
    });
  }
  return list.sort((a, b) => a.distKm - b.distKm);
}
// Pick which ship the camera follows. Ships coming in come first, soonest to the bridge line first. Stay on the
// current one while it's coming in (another must reach the line 3+ min sooner to take over: no ping-pong). Once it
// has passed, it yields as soon as it's TRK_PASSED_MI past the line if another ship is coming in within
// TRK_NEXT_MI, so that ship's approach is filmed (Oct 2026: DOROTHY ANN, a slow tug-barge leaving, kept the camera
// while POLSTEAM LEBSKO made her whole approach). Otherwise a departing ship is kept until TRK_RELEASE_MI.
const TRK_PASSED_MI = 0.3;
const TRK_NEXT_MI = 3;
function trkLineMi(c) { return (c.lineKm != null ? Math.abs(c.lineKm) : c.distKm) * 0.621371; }
function trkEtaS(c) { const ms = (c.speed || 0) * 0.514444; return ms > 0.3 ? trkLineMi(c) * 1609.344 / ms : Infinity; }
function trkPick(cands) {
  if (!cands.length) return null;
  const coming = cands.filter(c => c.closing).sort((a, b) => trkEtaS(a) - trkEtaS(b));
  const first = coming[0];
  const cur = cands.find(c => c.mmsi === trk.targetMmsi);
  if (cur && cur.closing)
    return (first && first.mmsi !== cur.mmsi && trkEtaS(first) < trkEtaS(cur) - 180) ? first : cur;
  if (cur)                                             // passed the bridge, heading off
    return (first && trkLineMi(first) <= TRK_NEXT_MI && trkLineMi(cur) >= TRK_PASSED_MI) ? first : cur;
  return first || cands[0];
}
// ── Smooth "glide" model of the camera ──
// The real driver will steer the Axis by SPEED (VAPIX continuous pan/tilt/zoom), not by jumping between
// positions: it turns at the rate the ship crosses the view (feed-forward from the predicted track) plus
// a gentle centering correction, and only re-sends a speed when it changes noticeably. Here the camera's
// position is simulated from those speeds, so /tracker shows how it would really move.
const TRK_KP = 0.15;          // 1/s — closes a centering error over ~7 s, gently
const TRK_MAX_GLIDE = 3;      // °/s cap while gliding
const TRK_SLEW_FRAC = 0.6;    // ship more than 60% of a frame off to one side → quick reposition instead of a glide
const TRK_LEAD_S = 4;         // look-ahead used to measure how fast the ship crosses the view
function trkWrap(d) { return ((d % 360) + 540) % 360 - 180; }
function trkClamp(x, m) { return Math.max(-m, Math.min(m, x)); }
function trkGlide(want, ff, now) {
  const dt = trk.lastTick ? Math.min((now - trk.lastTick) / 1000, 5) : 1;
  trk.lastTick = now;
  const c = trk.cam;
  const ePan = c ? trkWrap(want.pan - c.pan) : 0;
  // Returning to the wide view always glides (no sudden cut on stream); only a jump between far-apart ships repositions
  if (!c || (trk.mode === 'tracking' && Math.abs(ePan) > TRK_SLEW_FRAC * Math.max(c.hfov, want.hfov))) {
    trk.cam = { pan: want.pan, tilt: want.tilt, hfov: want.hfov };
    trk.cmd = null; trkSlewTimes.push(now);
    trk.motion = { state: 'reposition', panRate: 0, tiltRate: 0, zoomRate: 0, offCenterPct: 0 };
    if (c) trkNote('slew', 'Quick reposition to pan ' + want.pan.toFixed(1) + '°, ≈' + want.zoomX + 'x');
    return;
  }
  const pr = trkClamp(ff.pan + TRK_KP * ePan, TRK_MAX_GLIDE);
  const tr = trkClamp(ff.tilt + TRK_KP * (want.tilt - c.tilt), TRK_MAX_GLIDE);
  const zr = trkClamp(ff.zoom + TRK_KP * Math.log(want.hfov / c.hfov), 0.5);   // log field-of-view per second (+ = zooming out)
  c.pan = (c.pan + pr * dt + 360) % 360;
  c.tilt += tr * dt;
  c.hfov = Math.min(TRK_HFOV_WIDE, Math.max(TRK_HFOV_TELE, c.hfov * Math.exp(zr * dt)));
  // The real camera only gets a new speed command when the speed changes noticeably
  const p = trk.cmd;
  if (!p || Math.abs(pr - p.pan) > Math.max(0.01, Math.abs(p.pan) * 0.15) || Math.abs(tr - p.tilt) > 0.01 || Math.abs(zr - p.zoom) > 0.01) {
    trk.cmd = { pan: pr, tilt: tr, zoom: zr }; trkCmdTimes.push(now);
  }
  const still = Math.abs(pr) < 0.005 && Math.abs(zr) < 0.002;
  trk.motion = { state: still ? 'holding' : 'gliding', panRate: +pr.toFixed(3), tiltRate: +tr.toFixed(3), zoomRate: +(zr * 100).toFixed(1),
                 offCenterPct: +(trkWrap(want.pan - c.pan) / c.hfov * 100).toFixed(1) };
  if (!still && trk.mode === 'tracking' && now - trk.lastGlideNote > 30000) {
    trk.lastGlideNote = now;
    trkNote('glide', 'Gliding ' + (pr >= 0 ? 'right' : 'left') + ' at ' + Math.abs(pr).toFixed(2) + '°/s' +
      (Math.abs(zr) >= 0.002 ? ', zooming ' + (zr < 0 ? 'in' : 'out') + ' ' + Math.abs(zr * 100).toFixed(1) + '%/s' : '') +
      ' — ship ' + Math.abs(trk.motion.offCenterPct) + '% off center');
  }
}
function trkTick(now = Date.now()) {
  let mode = 'idle', pick = null, aim;
  if (cameraAimPaused) mode = 'paused';
  else if ((pick = trkPick(trkCandidates(now)))) mode = 'tracking';
  aim = pick ? trkAim(pick, now) : trkHomeAim();
  const tm = pick ? pick.mmsi : null;
  if (tm !== trk.targetMmsi || mode !== trk.mode) {
    if (pick) trkNote('target', (trk.targetMmsi ? 'Switched to ' : 'Locked on ') + pick.name + (pick.ferry ? " (Shepler's ferry)" : '') + ' — ' + aim.distMi + ' mi from camera');
    else trkNote('home', mode === 'paused' ? 'Ship auto-aim paused — would hold the wide Home view' : 'No ship to follow — would return to the wide Home view');
  }
  trk.mode = mode; trk.targetMmsi = tm; trk.aim = aim;
  trk.target = pick ? { mmsi: tm, name: pick.name, ferry: pick.ferry, side: pick.side, speedKn: +(pick.speed || 0).toFixed(1),
    cog: pick.cog == null ? null : Math.round(pick.cog), closing: pick.closing !== false,
    distBridgeMi: +(pick.distKm * 0.621371).toFixed(2), fixAgeS: Math.round((now - pick.at) / 1000) } : null;
  // Feed-forward: how fast the ship is crossing the view right now (aim now vs a few seconds ahead)
  let ff = { pan: 0, tilt: 0, zoom: 0 };
  if (pick) {
    const ahead = trkAim(pick, now + TRK_LEAD_S * 1000);
    ff = { pan: trkWrap(ahead.pan - aim.pan) / TRK_LEAD_S, tilt: (ahead.tilt - aim.tilt) / TRK_LEAD_S, zoom: Math.log(ahead.hfov / aim.hfov) / TRK_LEAD_S };
  }
  trk.ff = ff;
  trkGlide(aim, ff, now);
  [trkCmdTimes, trkSlewTimes].forEach(a => { while (a.length && now - a[0] > 60000) a.shift(); });
}
setInterval(() => { try { trkTick(); } catch (e) { console.error('tracker tick:', e.message); } }, 1000);

app.get('/api/tracker', (req, res) => {
  const now = Date.now();
  res.json({
    dryRun: true,
    camera: TRK_CAM, lens: { hfovWide: TRK_HFOV_WIDE, hfovTele: TRK_HFOV_TELE, zoomMax: TRK_ZOOM_MAX },
    bridge: { lat: BRIDGE_LAT, lon: BRIDGE_LON },
    mode: trk.mode, target: trk.target, aim: trk.aim,
    // how fast the aim is moving right now (deg/s, log field of view per s): the Axis driver on the streaming PC
    // turns at these rates so the camera glides with the ship between its 2-second polls
    rates: trk.ff ? { pan: +trk.ff.pan.toFixed(4), tilt: +trk.ff.tilt.toFixed(4), zoom: +trk.ff.zoom.toFixed(5) } : null,
    cam: trk.cam ? { pan: +trk.cam.pan.toFixed(2), tilt: +trk.cam.tilt.toFixed(2), hfov: +trk.cam.hfov.toFixed(2), zoomX: +trkZoomX(trk.cam.hfov).toFixed(1) } : null,
    motion: trk.motion, speedCmdsLastMin: trkCmdTimes.length, slewsLastMin: trkSlewTimes.length,
    candidates: trkCandidates(now).slice(0, 10).map(c => { const p = trkPredict(c, now);
      return { mmsi: c.mmsi, name: c.name, ferry: c.ferry, lat: +p.lat.toFixed(5), lon: +p.lon.toFixed(5),
               distBridgeMi: +(c.distKm * 0.621371).toFixed(2), speedKn: +(c.speed || 0).toFixed(1) }; }),
    // the decision log is ~18 KB: only the /tracker debug page asks for it (?log=1). Macki and the chatbot poll
    // this every 8-15 s, and sending it to them used up Render's 5 GB/month of bandwidth (Oct 2026)
    ...(req.query.log ? { log: trkLog.slice(0, 150) } : {})
  });
});
app.get('/tracker', (req, res) => res.sendFile(path.join(__dirname, 'tracker.html')));

// Recent ships that passed the bridge (server-detected longitude crossings)
app.get('/api/ships/recent', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 10, 50);
  const ships = await getRecentPassings(limit);
  res.json({ ships });
});

// Mark a ship as having passed the bridge (called by frontend)
app.post('/api/ships/:mmsi/passed', async (req, res) => {
  const mmsi = parseInt(req.params.mmsi);
  const { name } = req.body;
  if (!mmsi) return res.status(400).json({ error: 'Invalid MMSI' });
  await markShipAsPassed(mmsi, name || 'Unknown');
  res.json({ success: true });
});

// ─────────────────────────────────────────────────────────────
// VESSEL VISIBILITY FILTER — THE SINGLE SOURCE OF TRUTH.
// The server decides which vessels appear and drops the rest BEFORE
// broadcasting, so every banner/overlay shows the same thing and
// future changes happen in ONE place (this file). The client-side
// lists in the HTML overlays are now just harmless fallback.
//
//   • ALLOWED (whitelist) → always show (overrides everything)
//   • BLOCKED (blocklist) → always hide (known ferries/small craft)
//   • AIS type            → hide passenger/ferry (60-69), pleasure (37),
//                           sailing (36), fishing (30)
//   • size                → hide vessels known to be under MIN_VESSEL_LEN
//                           metres (freighters are 150m+; ferries, tour
//                           boats and pleasure craft are 15-40m)
//
// Type & length come from AIS static messages (broadcast ~every 6 min).
// A vessel with no static yet is SHOWN — we never hide a possible
// freighter just because its details haven't arrived.  ← To block a new
// ferry by hand, add its MMSI to BLOCKED_MMSI_SERVER below. That's it.
// ─────────────────────────────────────────────────────────────
const BLOCKED_MMSI_SERVER = new Set([
  368165150, 367031360, 367139210, 367349450, 367721870, 367721930, 367721960,
  367782080, 338158987, 338926364, 367721890, 367783160,
  // Unnamed local craft — never broadcast a name we could catch, but loiter in the
  // ferry zone all day at ferry speeds (not freighter behaviour). Unblock if identified.
  367706323, 368162611,
  // Named pleasure craft / charters (US 338-series recreational MMSIs) that crossed
  // the bridge but aren't Great Lakes freight — off the banners and the fact-gap list.
  338441735, // MISTY MAIDEN
  338095227, // TRANQUILLITY
  367532630, // FLAT OUT (pleasure craft, Class A)
  368469170, // FELICITY (Shepler's ferry)
  366999980, // CG BISCAYNE BAY (Coast Guard cutter based in St. Ignace; comes and goes all day)
  367721390, // SACRE BLEU (Shepler's freight boat)
]);
const ALLOWED_MMSI_SERVER = new Set([
  311050300, // VICTORY II
  368413570, // AMERICAN PATRIOT
  259070000, // VIKING OCTANTIS
  259144000, // VIKING POLARIS
  538003543, // PEARL MIST
  367490860, // VICTORY I (US-reflagged)
  578001100, // LE CHAMPLAIN
]); // Great Lakes cruise ships — whitelist overrides the passenger/size filter
const MIN_VESSEL_LEN = 50; // metres — below this, a vessel is not a Great Lakes freighter
const staticInfo = {};     // mmsi -> { type, length }  (learned from static messages)

// Tug (52) and towing (31/32) vessels are EXEMPT from the size filter: a tug
// pushing a barge broadcasts only its OWN length (often 30-45 m) while the barge
// it's moving is the actual cargo and can be hundreds of feet. Tug-barge units
// are real freight traffic through the straits, so size must not hide them.
// (Nuisance harbour tugs are still handled by the MMSI blocklist.)
const TOW_TYPES = new Set([31, 32, 52]);

// Tug-barge units: AIS is the tug's (its own size, or none), and the GPS antenna is on the tug at the unit's stern.
// For these the camera aims (length/2 - antSternM) ahead of the antenna, along the course, and frames and holds
// for the whole unit's length. lenFt = the combined unit as sailed; antSternM = antenna to the unit's stern (m).
// GL OSTRANDER/INTEGRITY measured from the Axis pass pictures on 2026-11-01: ~170 m overall, antenna ~20-25 m from the stern.
const TOW_ANT_STERN_M = 22;
// Overall lengths from the operators, Boatnerd, WMHS and Mason County Press (researched 2026-11-01). "est" = no source
// gives the combined length: barge + ~70% of the tug (the notch), which matches the known units within ~2%.
const TOW_UNITS = {
  PRESQUEISLE:        { lenFt: 1000 },   // ITB, tug 153 ft + barge 974 ft
  JOYCELVANENKEVORT:  { lenFt: 845 },    // + GREAT LAKES TRADER
  CLYDESVANENKEVORT:  { lenFt: 840 },    // + ERIE TRADER
  DIRKSVANENKEVORT:   { lenFt: 830 },    // + MICHIGAN TRADER (est: 740-ft barge)
  VICTORY:            { lenFt: 810 },    // + MAUMEE (sources say 804 and 815)
  OLIVELMOORE:        { lenFt: 728 },    // + MENOMINEE
  DOROTHYANN:         { lenFt: 700 },    // + PATHFINDER
  PRENTISSBROWN:      { lenFt: 613 },    // + ST. MARYS CHALLENGER (est: 527-ft barge)
  CAROLINEMCKEE:      { lenFt: 581 },    // + COMMANDER (est: 495-ft barge)
  GLOSTRANDER:        { lenFt: 544 },    // + INTEGRITY (~170 m measured on the Axis 2026-11-01)
  SAMUELDECHAMPLAIN:  { lenFt: 544 },    // + INNOVATION, same 460-ft barge and tug as GL OSTRANDER (est)
  UNDAUNTED:          { lenFt: 494 },    // + PERE MARQUETTE 41
  ALBERT:             { lenFt: 471 },    // + MARGARET (est: 391-ft barge)
  KARENANDRIE:        { lenFt: 444 },    // + ENDEAVOUR (est: 360-ft barge)
  REBECCALYNN:        { lenFt: 379 },    // + ENDURANCE (est: 300-ft barge)
};
function towUnit(name) { return TOW_UNITS[lenKey(name)] || null; }
// Short ships (under the 300-ft database floor) that AIS sends without a size, by their AIS name
const SHIP_LEN_FT = { MACKINAW: 240 };  // USCGC MACKINAW icebreaker

const CG_SMALL_BOATS = new Set(); // runtime: MMSIs of small USCG response boats (AIS name "CG#####")
// Named cutters ("CG NEAH BAY", "USCGC MACKINAW") have letters, not digits, so they stay visible (Biscayne Bay is blocklisted by MMSI).
function isSmallCoastGuardBoat(name) { return /^(US)?CG\s?\d{4,}$/i.test(String(name || '').trim()); }
// No Great Lakes freighter, cruise ship, or cutter tops ~17 kn. A vessel sustaining 22+ kn is a
// go-fast pleasure boat or fast ferry — hide it on speed alone (no static needed). Remember it
// (>=26 kn is unambiguous) so it stays hidden even after it slows down.
const FAST_CRAFT = new Set();
// AIS sends 102.3 kn when the speed is "not available" (102.2 = "that or more"). It is not a fast boat: one such
// report used to put a ship in FAST_CRAFT until the next restart (ALPENA missed at the bridge, Dec 8 2026).
const SPEED_NA = 102;
function speedKnown(kn) { return typeof kn === 'number' && kn >= 0 && kn < SPEED_NA; }
// Known to be freighter-sized: her own AIS size, or the curated lengths until AIS sends it
function knownLongShip(mmsi, name) {
  if (towUnit(name)) return true;
  const ais = (staticInfo[mmsi] || {}).length;
  const len = ais || DB_LEN_M[lenKey(name)] || (SHIP_LEN_FT[lenKey(name)] || 0) * 0.3048;
  return len >= MIN_VESSEL_LEN;
}
// The speed to use for a position report. When the report has none, 0 would be wrong too (the banner and the pass
// detection skip ships that aren't moving), so use her last reported speed, or how far she moved between reports.
const speedMemo = {};   // mmsi → { kn, knAt: last reported speed; lat, lon, at: where movement is measured from; est, estAt }
function usableSpeed(mmsi, pos, fixAt) {
  const m = speedMemo[mmsi] || (speedMemo[mmsi] = {});
  const dt = fixAt - m.at;
  if (!(dt < 10 * 60 * 1000)) Object.assign(m, { lat: pos.Latitude, lon: pos.Longitude, at: fixAt });   // first report, or a long gap
  else if (dt >= 60 * 1000) {
    const kn = haversineKm(m.lat, m.lon, pos.Latitude, pos.Longitude) / 1.852 / (dt / 3600000);
    if (kn < 26) { m.est = kn < 1.5 ? 0 : +kn.toFixed(1); m.estAt = fixAt; }   // under 1.5 = GPS wander at anchor; 26+ = a position jump
    Object.assign(m, { lat: pos.Latitude, lon: pos.Longitude, at: fixAt });
  }
  if (speedKnown(pos.Sog)) { m.kn = pos.Sog; m.knAt = fixAt; return pos.Sog; }
  if (fixAt - m.knAt < 2 * 60 * 1000) return m.kn;
  if (fixAt - m.estAt < 5 * 60 * 1000) return m.est;
  return fixAt - m.knAt < 10 * 60 * 1000 ? m.kn : 0;
}
function shouldHideVessel(mmsi, name, speed = 0) {
  if (ALLOWED_MMSI_SERVER.has(mmsi)) return false;
  if (BLOCKED_MMSI_SERVER.has(mmsi)) return true;
  if (CG_SMALL_BOATS.has(mmsi)) return true;
  if (isSmallCoastGuardBoat(name)) { CG_SMALL_BOATS.add(mmsi); return true; } // small USCG response boats (RB-M/RB-S)
  if (!knownLongShip(mmsi, name)) {                // never hide a freighter-sized ship for her speed
    if (FAST_CRAFT.has(mmsi)) return true;
    if (speedKnown(speed) && speed >= 22) { if (speed >= 26) FAST_CRAFT.add(mmsi); return true; }  // faster than any freighter → pleasure/fast craft
  }
  const info = staticInfo[mmsi];
  if (info) {
    const t = info.type;
    if (t === 30 || t === 36 || t === 37 || (t >= 60 && t <= 69)) return true; // fishing, sailing, pleasure, passenger/ferry
    if (!TOW_TYPES.has(t) && info.length && info.length < MIN_VESSEL_LEN) return true; // too small to be a freighter
  }
  return false;
}

// ─────────────────────────────────────────────────────────────
// BRIDGE PASSING DETECTION
// The bridge spans the straits north–south, so any vessel that
// transits it crosses the bridge's longitude. We track which side
// (west = Lake Michigan, east = Lake Huron) each vessel is on while
// it's near the bridge; a side flip = it passed underneath.
// ─────────────────────────────────────────────────────────────
const PASS_TRACK_KM     = 16;                 // only watch vessels within ~10 mi of the bridge
const PASS_STALE_MS     = 30 * 60 * 1000;     // forget a side observation older than 30 min
const PASS_COOLDOWN_MS  = 60 * 60 * 1000;     // record at most one pass per vessel per hour
const NARRATE_LEAD_S      = 40;               // fire narration when an APPROACHING vessel is ~40 s from the bridge line (from its speed + heading),
                                              // so after ~5-10 s of generation the voice plays while it slides under the span — and lands inside
                                              // the Short's clip window (which ends just after the crossing). A fixed distance (was 0.34 mi) fired
                                              // ~75 s early at 14 kn and ~2.5 min early at 7 kn.
const NARRATE_COOLDOWN_MS = 60 * 60 * 1000;   // one narration per vessel per hour

const vesselSides         = {}; // mmsi → { side, at }
const nearBridge          = {}; // mmsi → { name, distKm, side, speed, lat, lon, at } — live PTZ-cue feed
const lastPassRecordedAt  = {}; // mmsi → timestamp
const lastNarratedAt      = {}; // mmsi → timestamp (narration cooldown; shared by approach + pass triggers)
const recentPassingsMemory = []; // newest first — fallback + fast reads if DB is down

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

// ── Where is a ship relative to the bridge LINE (not its center point)? ──
// Ships don't all cross at mid-span (Munson crossed ~0.25 mi off-center), so "distance to the center"
// never got small and the camera let go the instant a ship crossed. Instead: lineKm = how far before/past
// the bridge line (signed, + east, - west), alongKm = how far north/south along the bridge from mid-span.
// The axis runs through the surveyed south and north pier points from the label-overlay calibration.
const BRIDGE_AXIS_S = [45.80527, -84.72945], BRIDGE_AXIS_N = [45.82543, -84.72643];
let bridgeAxisCache = null;
function bridgeAxis() {
  if (bridgeAxisCache) return bridgeAxisCache;
  const kmLat = 111.32, kmLon = 111.32 * Math.cos(BRIDGE_LAT * Math.PI / 180);
  const ax = (BRIDGE_AXIS_N[1] - BRIDGE_AXIS_S[1]) * kmLon, ay = (BRIDGE_AXIS_N[0] - BRIDGE_AXIS_S[0]) * kmLat;
  const L = Math.hypot(ax, ay), ux = ax / L, uy = ay / L;               // unit vector along the bridge (≈ north)
  return (bridgeAxisCache = { kmLat, kmLon, ux, uy, normalBrg: (Math.atan2(uy, -ux) * 180 / Math.PI + 360) % 360 });  // normal points east
}
function bridgeFrame(lat, lon) {
  const a = bridgeAxis(), x = (lon - BRIDGE_LON) * a.kmLon, y = (lat - BRIDGE_LAT) * a.kmLat;
  return { lineKm: x * a.uy - y * a.ux, alongKm: x * a.ux + y * a.uy };
}
function movingTowardLine(lineKm, cog) {           // is the ship's course carrying it toward the bridge line?
  return lineKm * Math.cos((cog - bridgeAxis().normalBrg) * Math.PI / 180) < 0;
}

// When an AIS fix was made. The local antenna's reports arrive within ~5 s (AIS-catcher posts every 5 s), so
// receipt time is right for them. AISStream stamps its own receive time (time_utc); trust it only within the
// last minute (clock sanity).
function aisFixAt(meta, source, now = Date.now()) {
  if (source === 'local' || !meta || typeof meta.time_utc !== 'string') return now;
  const t = Date.parse(meta.time_utc.slice(0, 19).replace(' ', 'T') + 'Z');
  return (t > now - 60000 && t <= now) ? t : now;
}
// The same for saved tracks, which can use the antenna's own receive time (the camera timing above stays as it was)
function heardAt(meta, source, now = Date.now()) {
  return source === 'local' && meta.heardAt > now - 60000 && meta.heardAt <= now + 2000 ? Math.min(meta.heardAt, now) : aisFixAt(meta, source, now);
}
const TRK_LOCAL_WINS_MS = 30 * 1000;   // while the local antenna hears a ship, its fixes drive the aim

function checkBridgePassing(mmsi, name, lat, lon, speed, cog, source = 'local', fixAt = Date.now()) {
  if (BLOCKED_MMSI_SERVER.has(mmsi) && !ALLOWED_MMSI_SERVER.has(mmsi)) return;

  const distKm = haversineKm(lat, lon, BRIDGE_LAT, BRIDGE_LON);
  if (distKm > PASS_TRACK_KM) { delete vesselSides[mmsi]; delete nearBridge[mmsi]; return; }
  if (!speed || speed < 0.5) return; // ignore drifting/moored vessels

  const side = lon < BRIDGE_LON ? 'west' : 'east';
  const prev = vesselSides[mmsi];
  vesselSides[mmsi] = { side, at: Date.now() };
  // Live camera-cue feed: closest in-range moving vessel drives the PTZ preset (see /api/ptz-cue)
  const prevNear = nearBridge[mmsi];
  // Approaching vs departing = is its COURSE carrying it toward the bridge line? (Comparing distances is
  // unreliable: the same fix often arrives twice, cloud AIS + local antenna.)
  const bf = bridgeFrame(lat, lon);
  const hasCog = typeof cog === 'number' && cog < 360;
  const closing = hasCog ? movingTowardLine(bf.lineKm, cog)
    : (prevNear && prevNear.lineKm != null ? Math.abs(bf.lineKm) <= Math.abs(prevNear.lineKm) + 0.02 : true); // no course: distance trend
  // The same fix often arrives twice, the cloud copy seconds later. Stamping that copy as new pulled the
  // dead-reckoned aim back to where the ship had been, so the Axis trailed it (LAKE ERIE, Oct 2026). Keep the
  // newest fix: the local antenna's while it hears the ship, and an identical position keeps its first time.
  const dupe = prevNear && Math.abs(prevNear.lat - lat) < 2e-5 && Math.abs(prevNear.lon - lon) < 2e-5;
  const localHasIt = prevNear && source !== 'local' && prevNear.src === 'local' && fixAt - prevNear.at < TRK_LOCAL_WINS_MS;
  if (!(prevNear && (dupe || localHasIt || fixAt < prevNear.at)))
    nearBridge[mmsi] = { name: name, distKm: distKm, side: side, speed: speed, cog: hasCog ? cog : null, lat: lat, lon: lon,
                         lineKm: bf.lineKm, alongKm: bf.alongKm, at: fixAt, closing: closing, src: source };

  // Narrate as an APPROACHING vessel is ~NARRATE_LEAD_S seconds from the bridge line, so the voice plays
  // over the crossing itself. Time-to-line uses only the part of its speed carrying it toward the line.
  // narrateVessel() dedupes via its own cooldown, so calling it on each update is safe.
  const towardMs = (speed || 0) * 0.514444 * (hasCog ? Math.abs(Math.cos((cog - bridgeAxis().normalBrg) * Math.PI / 180)) : 1);
  const etaToLineS = towardMs > 0.3 ? Math.abs(bf.lineKm) * 1000 / towardMs : Infinity;
  if (closing && Math.abs(bf.alongKm) <= PTZ_SPAN_ALONG_KM && etaToLineS <= NARRATE_LEAD_S) {
    narrateVessel(mmsi, name, side === 'west' ? 'eastbound' : 'westbound', speed)
      .catch(err => console.error('🎙️ narrateVessel(approach) error:', err.message));
  }

  if (!prev) {
    console.log(`🌉 Near bridge: ${name} (${mmsi}) on ${side} side, ${(distKm * 0.621371).toFixed(1)} mi out`);
    return;
  }
  if (prev.side === side) return;
  if (Date.now() - prev.at > PASS_STALE_MS) return; // old observation — treat as a fresh sighting

  // Side flipped while near the bridge → it passed underneath
  const last = lastPassRecordedAt[mmsi];
  if (last && Date.now() - last < PASS_COOLDOWN_MS) return;
  lastPassRecordedAt[mmsi] = Date.now();

  const direction = side === 'east' ? 'eastbound' : 'westbound';
  recordPassing(mmsi, name, direction).catch(err =>
    console.error('❌ Error recording passing:', err.message));
  narrateVessel(mmsi, name, direction, speed).catch(err =>
    console.error('🎙️ narrateVessel error:', err.message));
}

async function recordPassing(mmsi, name, direction) {
  const rec = { mmsi, name, direction, passedTime: new Date() };
  const info = staticInfo[mmsi] || {}, now = lastReport[mmsi] || {};
  Object.assign(rec, known({ speed: now.speed, course: now.course, heading: now.heading, status: now.status,   // how she was going as she passed
    draughtM: info.draughtM, destination: info.destination, lengthM: info.length, imo: info.imo }));
  // The weather at the bridge when she passed (for the passages page); skipped if the last reading is stale
  if (currentWeather && Date.now() - currentWeather.at < 30 * 60 * 1000) {
    const w = currentWeather;
    rec.weather = { tempF: w.tempF, desc: w.desc, icon: w.icon || null, windMph: w.windMph ?? null, gustMph: w.gustMph ?? null };
  }
  recentPassingsMemory.unshift(rec);
  if (recentPassingsMemory.length > 20) recentPassingsMemory.pop();
  console.log(`🌉 PASSED THE BRIDGE: ${name} (${mmsi}) ${direction} at ${rec.passedTime.toISOString()}`);
  if (passingsCollection) {
    const ins = await passingsCollection.insertOne({ ...rec }); passageMonthsCache.at = 0; passesChanged();
    passTracks.begin(ins.insertedId, rec, info.dimension);
  }
  // Push to connected banners so they can update without waiting for the next poll
  broadcastToClients({ type: 'bridge_passing', data: { mmsi, name, direction, passedTime: rec.passedTime.toISOString() } });
}

// Passes the tracker missed, added by hand. Checked at every start; each goes in once, and not at all if a pass of
// the same ship is already on record within an hour of it.
const HAND_PASSES = [
  // Hidden by the 102.3-kn bug; time worked out from the motel antenna's track (2 mi west at 11:34 ET, ~12 kn)
  { mmsi: 366893910, name: 'ALPENA', direction: 'westbound', passedTime: '2026-12-08T11:25:00-05:00' },
];
async function addHandPasses() {
  if (!passingsCollection) return;
  for (const p of HAND_PASSES) {
    try {
      const at = new Date(p.passedTime), hour = 60 * 60 * 1000;
      const r = await passingsCollection.updateOne(
        { mmsi: p.mmsi, passedTime: { $gte: new Date(at.getTime() - hour), $lte: new Date(at.getTime() + hour) } },
        { $setOnInsert: { mmsi: p.mmsi, name: p.name, direction: p.direction, passedTime: at, addedByHand: true } }, { upsert: true });
      if (r.upsertedCount) console.log(`🌉 Added by hand: ${p.name} ${p.direction} at ${at.toISOString()}`);
    } catch (e) { console.error('❌ addHandPasses:', e.message); }
  }
}

async function getRecentPassings(limit = 10) {
  if (!passingsCollection) return recentPassingsMemory.slice(0, limit);
  try {
    const rows = await passingsCollection.find({}).sort({ passedTime: -1 }).limit(limit).toArray();
    return rows.map(r => ({ mmsi: r.mmsi, name: r.name, direction: r.direction, passedTime: r.passedTime }));
  } catch (error) {
    console.error('❌ Error reading passings:', error.message);
    return recentPassingsMemory.slice(0, limit);
  }
}

// ═══════════════════════════════════════════════════════════════
//  VESSEL VOICE NARRATION  (Claude Haiku script → ElevenLabs TTS)
//  When a notable vessel passes the bridge, generate a short spoken
//  narration and broadcast a `narrate` event with an audio URL. The
//  overlay plays it, and OBS captures that browser-source audio onto
//  the stream. Falls back to a template script if ANTHROPIC_API_KEY
//  isn't set; a no-op entirely if ELEVENLABS_API_KEY is missing.
// ═══════════════════════════════════════════════════════════════
const ELEVEN_KEY    = process.env.ELEVENLABS_API_KEY || null;
const ELEVEN_VOICE  = process.env.ELEVENLABS_VOICE_ID || 'Dslrhjl3ZpzrctukrQSN';
const ELEVEN_MODEL  = process.env.ELEVENLABS_MODEL || 'eleven_v3';   // expressive model w/ audio tags (was eleven_multilingual_v2)
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || null;
const NARRATE_MIN_LEN_M = 120;   // ~400 ft — narrate only big vessels (unless they have a curated fact)
const NARRATION_ON  = !!ELEVEN_KEY && typeof fetch === 'function';

if (!ELEVEN_KEY) console.log('🎙️ Vessel narration OFF (set ELEVENLABS_API_KEY to enable)');
else if (typeof fetch !== 'function') console.error('🎙️ Vessel narration needs Node 18+ (global fetch). Disabled.');
else console.log('🎙️ Vessel narration ENABLED — ' + (ANTHROPIC_KEY ? 'Claude Haiku scripts' : 'template scripts (set ANTHROPIC_API_KEY for LLM-written)'));

// Canonical key for matching a live AIS name to a curated fact.
// US Coast Guard cutters broadcast their AIS name as "CG NEAH BAY", but references
// (and our curated facts) key them as "CGC NEAH BAY" / "USCGC NEAH BAY". Collapse
// every Coast-Guard prefix to one form so those facts actually match the live name.
function factKey(name) {
  return String(name || '').trim().toUpperCase().replace(/^(?:USCGC|USCG|CGC|CG)\s+/, 'CG ');
}

// Curated facts for the narrator (NAME -> fact), loaded once at startup
let NARR_FACTS = {};
// Curated lengths (metres) as a fallback for the PTZ tracker until AIS sends the ship's own size.
// Keyed loosely (letters/digits only) so "CLYDE S. VANENKEVORT" matches "CLYDE S VANENKEVORT".
const DB_LEN_M = {};
function lenKey(name) { return String(name || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
(function loadNarrationFacts() {
  try {
    const f = JSON.parse(require('fs').readFileSync(path.join(__dirname, 'vessel-facts.json'), 'utf8'));
    let factCount = 0;
    (f.vessels || []).forEach(v => {
      const pool = (Array.isArray(v.facts) && v.facts.length) ? v.facts : (v.fact ? [v.fact] : []);
      if (v.name && pool.length) { NARR_FACTS[factKey(v.name)] = pool; factCount += pool.length; }
      if (v.name && v.lengthFt > 0) DB_LEN_M[lenKey(v.name)] = v.lengthFt / 3.28084;
    });
    console.log('🎙️ Narrator loaded ' + Object.keys(NARR_FACTS).length + ' vessels / ' + factCount + ' facts');
  } catch (e) { console.error('🎙️ Narration facts load failed:', e.message); }
})();

// Say-it-right map — applied to the SPOKEN text only (the banner keeps correct spelling)
// Respell names ElevenLabs tends to mangle. Add more as you hear them.
const PRONUNCIATION = [
  [/Mackinac/gi, 'Mackinaw'],
  [/Sault Ste\.?\s*Marie/gi, 'Soo Saint Marie'],
  [/\bSault\b/gi, 'Soo'],
  [/Marquette/gi, 'Mar-KETT'],
  [/Presque Isle/gi, 'Presk Isle'],
  [/Escanaba/gi, 'Ess-kuh-NAW-buh'],
  [/Cheboygan/gi, 'Shuh-BOY-gun'],
  [/Charlevoix/gi, 'SHAR-luh-voy'],
  [/\bDeTour\b/gi, 'Dee-Tour'],
  [/Tregurtha/gi, 'Truh-GUR-thuh'],
  [/\bBlough\b/gi, 'Bluff'],
  [/Mesabi/gi, 'Muh-SAH-bee'],
  [/\bD[aą]bie\b/gi, 'DOMB-yeh'],     // Polsteam Dabie (Polish lake Dąbie)
  [/Drawsko/gi, 'DRAHV-skoh'],        // Polsteam Drawsko (Polish lake)
  [/Vlieborg/gi, 'VLEE-borg'],        // Wagenborg Vlieborg (the Vlie channel)
  [/gracht/gi, 'grahkt'],             // Dutch "-gracht" ships (Humbergracht, Muntgracht)
];
function applyPronunciation(t) { PRONUNCIATION.forEach(p => { t = t.replace(p[0], p[1]); }); return t; }

// Current time of day in the Straits (US Eastern) so the narrator never guesses wrong
// (e.g. says "this morning" at night). Render runs on UTC, so convert explicitly.
function localTimeOfDay() {
  try {
    const h = parseInt(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Detroit', hour: '2-digit', hourCycle: 'h23' }).format(new Date()), 10);
    if (h < 5)  return 'overnight';
    if (h < 12) return 'this morning';
    if (h < 17) return 'this afternoon';
    if (h < 21) return 'this evening';
    return 'tonight';
  } catch (e) { return 'today'; }
}

// AIS "destination" is free text the crew types — often blank, a code, or junk.
// Return something worth speaking aloud, else null (the LLM further judges/ignores codes).
function cleanDestination(d) {
  const s = (d || '').trim();
  if (s.length < 3) return null;
  if (/^[\d.\-_/> ]+$/.test(s)) return null;                                        // just numbers/punctuation
  if (/\b(SEE ORDER|ORDERS|UNKNOWN|N\/A|NONE|TBN|GREAT LAKES|USA|CANADA)\b/i.test(s)) return null; // too vague
  return s;
}

// Flag/country from the MMSI's first 3 digits (Maritime Identification Digits).
// Covers the flags that actually pass through the straits; unknown → null (never guess).
const MID_COUNTRY = {
  '338':'the United States','366':'the United States','367':'the United States','368':'the United States','369':'the United States',
  '316':'Canada',
  '257':'Norway','258':'Norway','259':'Norway',
  '244':'the Netherlands','245':'the Netherlands','246':'the Netherlands',
  '211':'Germany','218':'Germany',
  '636':'Liberia','637':'Liberia','538':'the Marshall Islands',
  '351':'Panama','352':'Panama','353':'Panama','354':'Panama','355':'Panama','356':'Panama','357':'Panama','370':'Panama','371':'Panama','372':'Panama','373':'Panama',
  '215':'Malta','229':'Malta','248':'Malta','249':'Malta','256':'Malta',
  '209':'Cyprus','210':'Cyprus','212':'Cyprus',
  '219':'Denmark','220':'Denmark',
  '237':'Greece','239':'Greece','240':'Greece','241':'Greece',
  '232':'the United Kingdom','233':'the United Kingdom','234':'the United Kingdom','235':'the United Kingdom',
  '308':'the Bahamas','309':'the Bahamas','311':'the Bahamas',
  '477':'Hong Kong','412':'China','563':'Singapore','564':'Singapore','565':'Singapore','566':'Singapore',
  '265':'Sweden','266':'Sweden','230':'Finland','276':'Estonia',
  '247':'Italy','224':'Spain','227':'France','228':'France','431':'Japan','440':'South Korea',
  '304':'Antigua and Barbuda','305':'Antigua and Barbuda','341':'Saint Kitts and Nevis'
};
function flagFromMMSI(mmsi) { return MID_COUNTRY[String(mmsi || '').slice(0, 3)] || null; }

// AIS ETA is crew-entered (month/day/hour/minute, no year) and often blank/garbage.
function cleanEta(eta) {
  if (!eta) return null;
  const mo = eta.Month, d = eta.Day, h = eta.Hour, mi = eta.Minute;
  if (!mo || mo < 1 || mo > 12 || !d || d < 1 || d > 31) return null;
  const months = ['', 'January','February','March','April','May','June','July','August','September','October','November','December'];
  let s = months[mo] + ' ' + d;
  if (typeof h === 'number' && h >= 0 && h <= 23) {
    const hh = (h % 12) || 12, ap = h < 12 ? 'AM' : 'PM';
    const mm = (typeof mi === 'number' && mi >= 0 && mi <= 59) ? String(mi).padStart(2, '0') : '00';
    s += ', around ' + hh + ':' + mm + ' ' + ap;
  }
  return s;
}

// Today's date in the Straits (Eastern) so the narrator can say "tomorrow" correctly.
function localDateStr() {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Detroit', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date()); }
  catch (e) { return null; }
}

// How many times has this MMSI crossed the bridge in the last 30 days, and when last?
async function getVesselHistory(mmsi) {
  try {
    if (passingsCollection) {
      const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const rows = await passingsCollection.find({ mmsi: mmsi, passedTime: { $gte: since } }).sort({ passedTime: -1 }).limit(50).toArray();
      return { priorPasses: rows.length, lastPassedAt: rows.length ? rows[0].passedTime : null };
    }
  } catch (e) { console.error('🎙️ history lookup failed:', e.message); }
  const mem = recentPassingsMemory.filter(r => r.mmsi === mmsi);
  return { priorPasses: mem.length, lastPassedAt: mem.length ? mem[0].passedTime : null };
}

// Rotating style nudges so the narrator never settles into a single formula.
const NARRATION_STYLES = [
  'Lead with where she is headed.',
  'Open on the fun fact, then name her.',
  'Start with how she looks on the water right now — her size, or how high or low she rides.',
  'If she is a straits regular, welcome her back like an old friend; if new, mark the first sighting.',
  'Catch her mid-moment, as if you just spotted her sliding under the span.',
  'Be brief and vivid — just two sentences.',
  'If she is a foreign visitor, open on how far she has come to reach the lakes.',
  'Let the fun fact be your closing note instead of your opener.'
];

function narrationTemplate(v) {
  const dir = v.direction === 'eastbound' ? 'heading east toward Lake Huron'
            : v.direction === 'westbound' ? 'heading west toward Lake Michigan'
            : 'transiting the straits';
  const fact = v.fact ? ' ' + v.fact.replace(/[.\s]+$/, '') + '.' : '';
  const spd  = v.speed ? ` She's ${dir} at about ${v.speed} knots.` : ` She's ${dir}.`;
  return `Now passing beneath the Mackinac Bridge — the ${v.name}.${fact}${spd}`;
}

async function narrationScriptLLM(v) {
  const system =
    'You are the live voice of a webcam watching Great Lakes ships pass beneath the Mackinac Bridge in the Straits of Mackinac. ' +
    'You have a warm, charismatic PERSONALITY — a beloved local host who is genuinely delighted by every ship, quick with a vivid image or a gentle touch of wit, and always FAMILY-FRIENDLY (nothing crude, scary, or negative). Sound alive and human, never like a robot reading a card. ' +
    'Introduce THIS vessel in 2 to 3 lively, natural sentences (about 45 to 65 words, ~20 seconds spoken), like you are sharing the moment with friends gathered on the shore. ' +
    'IMPORTANT — vary yourself every single time: do NOT follow a fixed formula and do NOT reuse the same opening. Change the order, the rhythm, and which detail you lead with from one ship to the next. ' +
    'You are given several details below. Choose only the 2 to 4 most interesting for THIS ship and weave them in naturally — never list them all, and never sound like a data readout. ' +
    'Details you may draw on: which lake she is heading toward (from her HEADING — this is reliable); her ETA and AIS-listed destination ONLY if it is a real place that does NOT contradict her heading (the destination field is crew-typed and frequently stale or the last port); whether she rides low and loaded or high and light (from her draft); her flag, especially if she is a foreign ocean visitor; whether she is a straits regular or a first sighting; her size, and the fun fact. ' +
    'HOW YOU INTRODUCE THE INTERESTING DETAIL — variety is essential; never settle into a catchphrase. Rotate freely among four modes and invent fresh wording every single time: (a) dive in DIRECTLY with the detail and no lead-in at all; (b) a light curiosity opener; (c) a warm conversational aside; (d) a small dramatic build. Fit the opener to the KIND of detail — a visual detail invites something like "take a look at...", a historical note "there is a story behind...", a surprising fact "you might be surprised that...", a technical feature "one notable thing about her...". Those examples are the SPIRIT only, never to be quoted verbatim. Go EASY on "now watch this", "now hear this", "listen", and bare filler "now" — they had been overused, so use them only once in a rare while when they genuinely fit, never on every ship. Keep every lead warm and natural — a friend pointing something out, never a stock catchphrase. ' +
    'EXPLAIN THE JARGON: when you use a nautical term — a self-unloader, a saltie, a laker, a thousand-footer, her draft — add a quick natural half-clause so a first-time viewer follows along (for example, "a self-unloader, so she carries her own boom to offload without any dock crane"). A light touch, never a lecture. ' +
    'MATCH YOUR ENERGY TO THE SHIP: not every vessel is magnificent. A routine laker you have seen many times gets a warm, familiar welcome-back; a rare foreign saltie, a first sighting, or an unusually large or storied ship earns real excitement — save the big reactions for the big moments so they land. ' +
    'GROUND IT IN THE LIVE MOMENT: you are on the shore right now — let the time of day, the season, the light on the water, or the live weather (only when it is given below) color a phrase here and there so it feels present. Never invent weather or anything you were not given. ' +
    'This voice is expressive: weave in two or three audio tags in square brackets to shape the delivery — for example [warmly], [excited], [chuckles], [curious], [with a smile] — placed where the emotion fits and VARIED from one ship to the next. Tags are performance cues, never words to be spoken aloud. ' +
    'Ignore anything blank, unclear, or a code. Use only the dates and times provided — never invent them (it may be evening or night, not morning). ' +
    'Spell numbers out as words. No markdown, no quotes, no preamble — output ONLY the narration text (including the bracketed tags). ' +
    'Style nudge for this one: ' + NARRATION_STYLES[Math.floor(Math.random() * NARRATION_STYLES.length)];
  const headingPhrase = v.direction === 'eastbound'
    ? 'EASTBOUND — moving east toward Lake Huron and the DeTour Passage / Drummond Island / Soo Locks area, LEAVING Lake Michigan behind her to the west'
    : v.direction === 'westbound'
    ? 'WESTBOUND — moving west toward Lake Michigan, LEAVING Lake Huron and the DeTour / Drummond Island / Soo area behind her to the east'
    : 'transiting the straits (direction unknown)';
  // ~half the time force a direct open (no lead-in), and feed back recent openings so the model
  // never echoes itself — this enforces the "variety / no-repeat" rules the LLM can't self-police.
  const startDirect = Math.random() < 0.5;
  const weatherOk = currentWeather && currentWeather.tempF != null && (Date.now() - currentWeather.at < 3600000) && Math.random() < 0.25; // offer weather ~1 in 4
  const recentOpenings = recentNarrationsMemory.slice(0, 10)
    .map(r => (r.text || '').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0].slice(0, 90))
    .filter(Boolean).slice(0, 8);
  const user =
    'Vessel: ' + v.name + '\n' +
    'Fun fact: ' + (v.fact || '(none on file)') + '\n' +
    'Length: ' + (v.lengthFt ? v.lengthFt + ' feet' : 'unknown') + '\n' +
    'Heading (RELIABLE — this is the truth): ' + headingPhrase + ' at ' + (v.speed || '?') + ' knots\n' +
    'AIS destination field: ' + (v.destination || '(none)') + ' — crew-typed and OFTEN STALE or the LAST port, not necessarily where she is going. Trust the HEADING. Never say she is bound for or heading toward this place if it sits opposite her heading (e.g. a WESTBOUND ship is NOT heading to an eastern port like Drummond Island or the Soo). If unsure, omit it.\n' +
    'ETA: ' + (v.eta || '(unknown)') + '\n' +
    'Draft: ' + (v.draughtFt ? v.draughtFt + ' feet (higher = more heavily loaded)' : 'unknown') + '\n' +
    'Flag: ' + (v.flag || '(unknown)') + '\n' +
    'Straits history: ' + (v.priorPasses
        ? (v.priorPasses + ' crossing(s) logged in the past month' + (v.daysSinceLast != null ? ', the last one ' + v.daysSinceLast + ' day(s) ago' : ''))
        : 'none on record — likely her first time on our cameras') + '\n' +
    (startDirect ? 'THIS narration: open by diving STRAIGHT into the most interesting detail — NO lead-in phrase at all.\n' : '') +
    (recentOpenings.length ? 'Openings you have ALREADY used recently — make THIS one clearly different in wording AND structure; do not echo these:\n' + recentOpenings.map(o => '  · ' + o).join('\n') + '\n' : '') +
    (weatherOk ? 'Live weather at the straits right now (you MAY weave this in ONLY if it fits naturally — never force it): about ' + currentWeather.tempF + ' degrees Fahrenheit, ' + currentWeather.desc + '.\n' : '') +
    'Today is ' + (localDateStr() || 'unknown') + '\n' +
    'Time of day: ' + localTimeOfDay();
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    signal: AbortSignal.timeout(30000),             // a stalled request must not hold the narration
    method: 'POST',
    headers: { 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'claude-haiku-4-5', max_tokens: 300, system, messages: [{ role: 'user', content: user }] })
  });
  if (!res.ok) throw new Error('Anthropic ' + res.status + ': ' + (await res.text()).slice(0, 200));
  const j = await res.json();
  const text = (j.content || []).filter(b => b.type === 'text').map(b => b.text).join(' ').trim();
  if (!text) throw new Error('empty script');
  return { text: text, usage: j.usage || null };
}

async function synthesizeVoice(text) {
  const url = 'https://api.elevenlabs.io/v1/text-to-speech/' + ELEVEN_VOICE + '?output_format=mp3_44100_128';
  const res = await fetch(url, {
    signal: AbortSignal.timeout(45000),             // a stalled request must not hold the narration
    method: 'POST',
    headers: { 'xi-api-key': ELEVEN_KEY, 'Content-Type': 'application/json', 'Accept': 'audio/mpeg' },
    body: JSON.stringify({ text, model_id: ELEVEN_MODEL, voice_settings: { stability: 0.4, similarity_boost: 0.85, style: 0.15, use_speaker_boost: true } })
  });
  if (!res.ok) throw new Error('ElevenLabs ' + res.status + ': ' + (await res.text()).slice(0, 200));
  return Buffer.from(await res.arrayBuffer());
}

const narrationCache = {};        // mmsi -> { buffer, at }
const narrationErrors = [];       // newest first, last 20 failed tries (shown in /api/narration/state)
const narrationFails = {};        // mmsi -> failed tries (reset by a success)
const NARRATE_RETRY_MS = 60 * 1000, NARRATE_MAX_TRIES = 2;
const narrationInFlight = new Set();

// ── Narration cost logging ─────────────────────────────────────
// ElevenLabs Multilingual v2 bills 1 credit / character (~$0.10 per 1,000 chars
// at pay-as-you-go; within a monthly plan it draws from included credits).
// Flash v2.5 is half that. Claude Haiku 4.5 writes the script at $1 / 1M input
// tokens and $5 / 1M output tokens.
const ELEVEN_USD_PER_1K   = /flash/i.test(ELEVEN_MODEL) ? 0.05 : 0.10;
const HAIKU_USD_IN_PER_1M = 1.0;
const HAIKU_USD_OUT_PER_1M = 5.0;
const recentNarrationsMemory = []; // newest first — fallback if the DB is down

async function recordNarration(ev) {
  recentNarrationsMemory.unshift(ev);
  if (recentNarrationsMemory.length > 1000) recentNarrationsMemory.pop();
  if (narrationsCollection) {
    try { await narrationsCollection.insertOne({ ...ev }); }
    catch (e) { console.error('🎙️ Narration log write failed:', e.message); }
  }
}

function narrationCost(r) {
  const eleven = (r.chars || 0) / 1000 * ELEVEN_USD_PER_1K;
  const llm = (r.inTok || 0) / 1e6 * HAIKU_USD_IN_PER_1M + (r.outTok || 0) / 1e6 * HAIKU_USD_OUT_PER_1M;
  return { eleven: eleven, llm: llm, total: eleven + llm };
}

// Narration cost/usage dashboard data — which vessels were narrated and what it cost
app.get('/api/narrations', async (req, res) => {
  try {
    let rows;
    if (narrationsCollection) rows = await narrationsCollection.find({}).sort({ at: -1 }).limit(300).toArray();
    else rows = recentNarrationsMemory.slice(0, 300);
    // Bucket by local (Eastern) calendar day/month, NOT the server's UTC clock — otherwise
    // "Today" rolls over at 8 PM Eastern (UTC midnight) and drops the evening's narrations.
    const todayYmd = etDateParts(new Date()).ymd;   // e.g. '2026-08-17'
    const monthPrefix = todayYmd.slice(0, 7);        // '2026-08'
    const totals = { today: { count: 0, usd: 0, chars: 0 }, month: { count: 0, usd: 0, chars: 0 }, all: { count: 0, usd: 0, chars: 0 } };
    const add = (b, c, chars) => { b.count++; b.usd += c.total; b.chars += chars; };
    const list = rows.map(r => {
      const c = narrationCost(r);
      const chars = r.chars || 0;
      const ymd = etDateParts(new Date(r.at)).ymd;   // this narration's Eastern day
      add(totals.all, c, chars);
      if (ymd.slice(0, 7) === monthPrefix) add(totals.month, c, chars);
      if (ymd === todayYmd) add(totals.today, c, chars);
      return {
        mmsi: r.mmsi, name: r.name, direction: r.direction || null, at: r.at, chars: chars,
        text: r.text || null,
        model: r.model || '?', hadFact: !!r.hadFact,
        usd: +c.total.toFixed(4), elevenUsd: +c.eleven.toFixed(4), llmUsd: +c.llm.toFixed(5)
      };
    });
    const round = o => ({ count: o.count, chars: o.chars, usd: +o.usd.toFixed(2), usdPrecise: +o.usd.toFixed(4) });
    res.json({
      rate: { elevenUsdPer1kChars: ELEVEN_USD_PER_1K, model: ELEVEN_MODEL,
        note: 'ElevenLabs $ is an estimate at pay-as-you-go rates; inside your monthly plan it draws from included credits (1 character = 1 credit on Multilingual v2). Claude Haiku cost is billed as real dollars.' },
      totals: { today: round(totals.today), month: round(totals.month), all: round(totals.all) },
      narrations: list
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/narrations', (req, res) => res.sendFile(path.join(__dirname, 'narrations.html')));

// ── Macki Bear (the animated host, run by macki_live.py on the streaming PC) ──
// The streaming PC pushes his memory, the segments he writes and the show status here, so they
// can be seen at /macki and read back from /api/macki. Writes need LOCAL_AIS_KEY. Kept in memory
// (so the page works even without the database) and saved to MongoDB when it is connected.
const MACKI_SEG_KEEP = 2000;
const macki = { memory: null, memoryAt: null, status: null, statusAt: null, host: null, segments: new Map() };
async function loadMackiState() {
  if (!mackiCollection) return;
  try {
    const [m, s] = await Promise.all([mackiCollection.findOne({ _id: 'memory' }), mackiCollection.findOne({ _id: 'status' })]);
    if (m) { macki.memory = m.memory; macki.memoryAt = m.at; }
    if (s) { macki.status = s.status; macki.statusAt = s.at; macki.host = s.host || null; }
    const segs = await mackiSegCollection.find({}).sort({ _mtime: -1 }).limit(MACKI_SEG_KEEP).toArray();
    segs.reverse().forEach(d => { const { _id, ...seg } = d; macki.segments.set(_id, seg); });
    console.log('🐻 Macki: ' + (macki.memory ? (macki.memory.appearances || []).length + ' appearances, ' : '') + macki.segments.size + ' segments loaded');
  } catch (e) { console.error('Macki load failed:', e.message); }
}
app.post('/api/macki/sync', async (req, res) => {
  if (!LOCAL_AIS_KEY) return res.status(503).json({ error: 'LOCAL_AIS_KEY not configured on server' });
  if ((req.query.key || req.headers['x-api-key']) !== LOCAL_AIS_KEY) return res.status(403).json({ error: 'Invalid key' });
  const b = req.body || {}, now = Date.now();
  let segs = 0;
  try {
    if (b.memory && typeof b.memory === 'object' && Array.isArray(b.memory.appearances)) {
      macki.memory = b.memory; macki.memoryAt = now;
      if (mackiCollection) await mackiCollection.replaceOne({ _id: 'memory' }, { _id: 'memory', memory: b.memory, at: now }, { upsert: true });
    }
    if (b.status && typeof b.status === 'object') {
      macki.status = b.status; macki.statusAt = now; macki.host = String(b.host || '').slice(0, 80) || null;
      if (mackiCollection) await mackiCollection.replaceOne({ _id: 'status' }, { _id: 'status', status: b.status, host: macki.host, at: now }, { upsert: true });
    }
    for (const s of Array.isArray(b.segments) ? b.segments.slice(0, 200) : []) {
      if (!s || typeof s.id !== 'string' || !/^[\w.-]{1,120}$/.test(s.id)) continue;
      const seg = Object.assign({}, s, { syncedAt: now });
      delete seg._id;
      macki.segments.delete(s.id); macki.segments.set(s.id, seg);
      if (mackiSegCollection) await mackiSegCollection.replaceOne({ _id: s.id }, Object.assign({ _id: s.id }, seg), { upsert: true });
      segs++;
    }
    while (macki.segments.size > MACKI_SEG_KEEP) macki.segments.delete(macki.segments.keys().next().value);
    res.json({ ok: true, segments: segs });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ?all=1 returns every appearance, fact and segment (default: the recent ones)
app.get('/api/macki', (req, res) => {
  const all = req.query.all === '1', m = macki.memory;
  const apps = m ? (m.appearances || []) : [], facts = m ? (m.facts_shared || []) : [];
  const segments = Array.from(macki.segments.values()).sort((a, b) => (b._mtime || 0) - (a._mtime || 0));
  res.json({
    synced: !!(m || macki.status), memoryAt: macki.memoryAt, statusAt: macki.statusAt, host: macki.host,
    status: macki.status,
    memory: m ? { name: m.name, home: m.home, appearancesTotal: apps.length, factsTotal: facts.length, notes: m.notes || [],
                  appearances: all ? apps : apps.slice(-40), facts_shared: all ? facts : facts.slice(-80) } : null,
    segmentsTotal: segments.length,
    segments: all ? segments : segments.slice(0, 40)
  });
});
app.get('/macki', (req, res) => res.sendFile(path.join(__dirname, 'macki.html')));

// ── Live weather (OpenWeatherMap — same source/key as the banner overlay) ──
const OWM_KEY = process.env.OPENWEATHER_KEY || '8d6e0169a641adc002688e82b9ab8ec3'; // already public in the banner
let currentWeather = null; // { tempF, desc, at }
async function refreshWeather() {
  try {
    const r = await fetch('https://api.openweathermap.org/data/2.5/weather?units=imperial&lat=45.7829&lon=-84.7278&appid=' + OWM_KEY);
    if (!r.ok) throw new Error('OWM ' + r.status);
    const j = await r.json();
    if (j && j.main) currentWeather = { tempF: Math.round(j.main.temp), desc: ((j.weather && j.weather[0] && j.weather[0].description) || '').toLowerCase(),
      icon: (j.weather && j.weather[0] && j.weather[0].icon) || null, windMph: j.wind ? Math.round(j.wind.speed) : null,
      gustMph: (j.wind && j.wind.gust) ? Math.round(j.wind.gust) : null, at: Date.now(),
      site: { temp: j.main.temp, id: ((j.weather || [])[0] || {}).id || 800, day: !/n$/.test(((j.weather || [])[0] || {}).icon || 'd'), clouds: (j.clouds || {}).all || 0,
        wind: (j.wind || {}).speed || 0, gust: (j.wind || {}).gust || (j.wind || {}).speed || 0, deg: (j.wind || {}).deg || null, visibility: j.visibility == null ? 10000 : j.visibility } };
  } catch (e) { /* keep last good reading */ }
}
refreshWeather();
setInterval(refreshWeather, 10 * 60 * 1000);

// ── Mackinac Bridge Authority conditions — collector only (not shown on stream yet) ──
// Reads the official "Current Bridge Conditions" page every 5 min and saves each CHANGE (status,
// severity level, advisory text) to Mongo, so we learn the real wording/levels of wind advisories,
// escorts and closures before deciding how the stream uses them. Their robots.txt allows this page
// and asks for ≤1 request / 20 s; every 5 min is far below that. Viewable at /bridge-conditions.
const MBA_URL = 'https://www.mackinacbridge.org/fares-traffic/conditions/';
const bridgeCond = { current: null, checkedAt: null, lastOkAt: null, error: null, lastKey: null };
const bridgeCondMemory = [];   // newest first — fallback if the DB is down
function mbaText(s) {
  return String(s || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&#8217;|&#039;|&rsquo;/g, "'").replace(/&#8220;|&#8221;|&quot;/g, '"')
    .replace(/&#038;|&amp;/g, '&').replace(/&#8211;|&#8212;/g, '-').replace(/\s+/g, ' ').trim();
}
function parseBridgeConditions(html) {
  const body = html.slice(Math.max(0, html.indexOf('pf-content')));
  const status = (body.match(/<h3 class="status">([\s\S]*?)<\/h3>/i) || [])[1];
  const posted = (body.match(/<div class="date">([\s\S]*?)<\/div>/i) || [])[1];
  const desc = body.match(/<div class="condition-description condition-(\d+)">([\s\S]*?)<\/div>/i);
  if (!status || !desc) return null;   // page changed shape — don't record garbage
  const paragraphs = (desc[2].match(/<p[^>]*>[\s\S]*?<\/p>/gi) || []).map(mbaText).filter(Boolean);
  return { level: parseInt(desc[1], 10), status: mbaText(status), posted: mbaText(posted), paragraphs: paragraphs };
}
async function checkBridgeConditions() {
  bridgeCond.checkedAt = Date.now();
  try {
    const ac = new AbortController(); const to = setTimeout(() => ac.abort(), 15000);
    const r = await fetch(MBA_URL, { signal: ac.signal, headers: { 'User-Agent': 'MackinacShipTracker/1.0 (+https://mackinac-ship-tracker.onrender.com; conditions every 5 min)' } });
    clearTimeout(to);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const c = parseBridgeConditions(await r.text());
    if (!c) throw new Error('could not read the conditions block (page layout may have changed)');
    bridgeCond.current = c; bridgeCond.lastOkAt = Date.now(); bridgeCond.error = null;
    const key = c.level + '|' + c.status + '|' + c.paragraphs.join('|');
    if (bridgeCond.lastKey === null && bridgeCondCollection) {   // after a restart, don't re-log an unchanged status
      const last = await bridgeCondCollection.find({}).sort({ at: -1 }).limit(1).toArray().catch(() => []);
      if (last[0]) bridgeCond.lastKey = last[0].key;
    }
    if (key !== bridgeCond.lastKey) {
      bridgeCond.lastKey = key;
      const rec = Object.assign({ at: Date.now(), key: key }, c);
      bridgeCondMemory.unshift(rec); if (bridgeCondMemory.length > 200) bridgeCondMemory.pop();
      if (bridgeCondCollection) bridgeCondCollection.insertOne(Object.assign({}, rec)).catch(e => console.error('bridge-conditions write:', e.message));
      console.log('🌉 Bridge conditions: level ' + c.level + ' — ' + c.status);
    }
  } catch (e) {
    bridgeCond.error = e.name === 'AbortError' ? 'timed out' : e.message;
  }
}
setTimeout(checkBridgeConditions, 20 * 1000);
setInterval(checkBridgeConditions, 5 * 60 * 1000);

app.get('/api/bridge-conditions', async (req, res) => {
  let history = [];
  try {
    if (bridgeCondCollection) history = await bridgeCondCollection.find({}).sort({ at: -1 }).limit(200).toArray();
  } catch (e) { /* fall back to memory */ }
  if (!history.length) history = bridgeCondMemory.slice();
  res.json({
    source: MBA_URL,
    current: bridgeCond.current, checkedAt: bridgeCond.checkedAt, lastOkAt: bridgeCond.lastOkAt, error: bridgeCond.error,
    history: history.map(h => ({ at: h.at, level: h.level, status: h.status, posted: h.posted, paragraphs: h.paragraphs }))
  });
});
// The public page about crossing the bridge (/conditions), and the short answer it and the other pages read
const { publicReport } = require('./conditions');
let condAnswer = null;
app.get('/api/bridge-now', async (req, res) => {
  if (!condAnswer || Date.now() - condAnswer.at > 30000) {
    let history = []; try { if (bridgeCondCollection) history = await bridgeCondCollection.find({}).sort({ at: -1 }).limit(200).toArray(); } catch (e) { /* fall back to memory */ }
    condAnswer = { at: Date.now(), body: publicReport({ source: MBA_URL, current: bridgeCond.current, checkedAt: bridgeCond.checkedAt, lastOkAt: bridgeCond.lastOkAt, history: history.length ? history : bridgeCondMemory }) };
  }
  res.set('Cache-Control', 'public, max-age=30').json(condAnswer.body);
});
app.get('/conditions', (req, res) => res.sendFile(path.join(__dirname, 'conditions.html')));
app.get('/bridge-conditions', (req, res) => res.sendFile(path.join(__dirname, 'bridge-conditions.html')));

// ── Live narration pause switch (manual, no redeploy) — controlled from /narrations ──
// Persisted to Mongo (app_config, _id 'narration') so a pause survives restarts and deploys.
// A timed pause still auto-resumes on its own — even if the restart happened mid-pause.
let narrationPaused = false;
let narrationPauseUntil = 0;   // epoch ms; 0 = paused with no end time
async function persistNarrationState() {
  if (!configCollection) return;   // DB down → in-memory only (resets to ON on restart)
  try {
    await configCollection.updateOne(
      { _id: 'narration' },
      { $set: { paused: narrationPaused, pauseUntil: narrationPauseUntil, updatedAt: new Date() } },
      { upsert: true }
    );
  } catch (e) { console.error('🎙️ narration state persist:', e.message); }
}
async function loadNarrationState() {
  if (!configCollection) return;
  try {
    const doc = await configCollection.findOne({ _id: 'narration' });
    if (!doc) return;
    narrationPaused = !!doc.paused;
    narrationPauseUntil = doc.pauseUntil || 0;
    if (narrationPaused && narrationPauseUntil && Date.now() >= narrationPauseUntil) {
      narrationPaused = false; narrationPauseUntil = 0;   // timed pause elapsed while we were down
      await persistNarrationState();
    }
    if (narrationPaused) console.log('🎙️ Narration restored to PAUSED' + (narrationPauseUntil ? ' until ' + new Date(narrationPauseUntil).toISOString() : ' (until resumed)'));
  } catch (e) { console.error('🎙️ narration state load:', e.message); }
}
function narrationIsPaused() {
  if (narrationPaused && narrationPauseUntil && Date.now() >= narrationPauseUntil) {
    narrationPaused = false; narrationPauseUntil = 0;   // timed pause elapsed → auto-resume
    persistNarrationState();                            // remember the auto-resume across restarts
  }
  return narrationPaused;
}
function narrationState() {
  narrationIsPaused(); // refresh auto-resume before reporting
  return {
    on: NARRATION_ON,
    paused: narrationPaused,
    secondsLeft: narrationPauseUntil ? Math.max(0, Math.round((narrationPauseUntil - Date.now()) / 1000)) : null,
    errors: narrationErrors.slice(0, 10)
  };
}

async function narrateVessel(mmsi, name, direction, speed) {
  if (!NARRATION_ON) return;
  if (narrationIsPaused()) return;   // manually paused from the /narrations page
  const cleanName = (name || '').trim();
  if (!cleanName || cleanName.toUpperCase() === 'UNKNOWN') return; // never narrate an un-named vessel
  const factPool = NARR_FACTS[factKey(cleanName)];
  const fact = (factPool && factPool.length) ? factPool[Math.floor(Math.random() * factPool.length)] : null;   // rotate for variety
  const info = staticInfo[mmsi] || {};
  const bigEnough = info.length && info.length >= NARRATE_MIN_LEN_M;
  if (!fact && !bigEnough) return;                 // only notable / big vessels get narrated
  if (narrationInFlight.has(mmsi)) return;
  if (lastNarratedAt[mmsi] && Date.now() - lastNarratedAt[mmsi] < NARRATE_COOLDOWN_MS) return;
  narrationInFlight.add(mmsi);
  lastNarratedAt[mmsi] = Date.now();
  try {
    const history = await getVesselHistory(mmsi);
    const v = {
      name: name, direction: direction, speed: Math.round(speed || 0), fact: fact,
      lengthFt: info.length ? Math.round(info.length * 3.28084) : null,
      destination: cleanDestination(info.destination),
      draughtFt: info.draughtM ? Math.round(info.draughtM * 3.28084) : null,
      eta: cleanEta(info.eta),
      flag: flagFromMMSI(mmsi),
      priorPasses: history.priorPasses,
      daysSinceLast: history.lastPassedAt ? Math.round((Date.now() - new Date(history.lastPassedAt).getTime()) / 86400000) : null
    };
    let text, llmUsage = null, usedLLM = false;
    try {
      if (ANTHROPIC_KEY) { const r = await narrationScriptLLM(v); text = r.text; llmUsage = r.usage; usedLLM = true; }
      else text = narrationTemplate(v);
    }
    catch (e) { console.error('🎙️ Script gen failed (' + name + '), using template:', e.message); text = narrationTemplate(v); }
    const scriptText = text;                  // readable script for the /narrations log (before pronunciation tweaks)
    text = applyPronunciation(text);
    const buffer = await synthesizeVoice(text);
    const narratedAt = Date.now();
    delete narrationFails[mmsi];
    narrationCache[mmsi] = { buffer: buffer, at: narratedAt, name: name };
    console.log('🎙️ Narration ready: ' + name + '  "' + text.slice(0, 90) + '"');
    recordNarration({
      mmsi: mmsi, name: name, direction: direction || null, at: Date.now(),
      text: scriptText,
      chars: text.length, model: usedLLM ? 'llm' : 'template', hadFact: !!fact,
      inTok: llmUsage ? (llmUsage.input_tokens || 0) : 0,
      outTok: llmUsage ? (llmUsage.output_tokens || 0) : 0
    }).catch(e => console.error('🎙️ recordNarration:', e.message));
    broadcastToClients({ type: 'narrate', data: { mmsi: mmsi, name: name, at: narratedAt, url: '/api/narration/' + mmsi + '?t=' + narratedAt } });
    lastNarrationSent = { name, at: narratedAt };
  } catch (e) {
    console.error('🎙️ Narration failed (' + name + '):', e.message);
    // A failed try doesn't count as narrated: the next trigger (the bridge crossing after the approach) tries
    // again (Oct 2026: DOROTHY ANN + POLSTEAM LEBSKO got no narration after one failure each).
    // ...but only after a short wait, and at most a few times per ship: a refused request (e.g. out of
    // ElevenLabs credits) must not repeat on every AIS update.
    narrationFails[mmsi] = (narrationFails[mmsi] || 0) + 1;
    if (narrationFails[mmsi] <= NARRATE_MAX_TRIES) lastNarratedAt[mmsi] = Date.now() - NARRATE_COOLDOWN_MS + NARRATE_RETRY_MS;
    narrationErrors.unshift({ at: Date.now(), name: name, error: String(e.message || e).slice(0, 200) });
    narrationErrors.length = Math.min(narrationErrors.length, 20);
  } finally {
    narrationInFlight.delete(mmsi);
  }
}

// ── Narration manual controls (pause/resume live, no redeploy) ──
// Uses the same key as the test endpoint. If LOCAL_AIS_KEY isn't set on the server, they're open.
// NOTE: these MUST be registered before '/api/narration/:mmsi' or the param route swallows them.
function narrationControlAuthed(req, res) {
  if (LOCAL_AIS_KEY && (req.query.key || req.headers['x-api-key']) !== LOCAL_AIS_KEY) {
    res.status(403).json({ error: 'invalid key' }); return false;
  }
  return true;
}
app.get('/api/narration/state', (req, res) => res.json(narrationState()));
app.get('/api/narration/pause', (req, res) => {
  if (!narrationControlAuthed(req, res)) return;
  const mins = Math.min(parseInt(req.query.mins) || 0, 720);   // optional auto-resume, cap 12 h
  narrationPaused = true;
  narrationPauseUntil = mins > 0 ? Date.now() + mins * 60000 : 0;
  persistNarrationState();   // survive restarts
  broadcastToClients({ type: 'narration_state', data: narrationState() });
  console.log('🎙️ Narration PAUSED' + (mins ? ' for ' + mins + ' min' : ' (until resumed)'));
  res.json(narrationState());
});
app.get('/api/narration/resume', (req, res) => {
  if (!narrationControlAuthed(req, res)) return;
  narrationPaused = false; narrationPauseUntil = 0;
  persistNarrationState();   // survive restarts
  broadcastToClients({ type: 'narration_state', data: narrationState() });
  console.log('🎙️ Narration RESUMED');
  res.json(narrationState());
});

// Narrations generated in the last ~90 s. The OBS narration source fetches these whenever it (re)connects,
// so a clip broadcast while it was disconnected (server restart/deploy, network blip) still plays.
app.get('/api/narrations/pending', (req, res) => {
  const cut = Date.now() - 90 * 1000;
  res.set('Cache-Control', 'no-store');
  res.json(Object.keys(narrationCache)
    .filter(k => narrationCache[k].at >= cut)
    .sort((a, b) => narrationCache[a].at - narrationCache[b].at)
    .map(k => ({ mmsi: k, name: narrationCache[k].name || null, at: narrationCache[k].at, url: '/api/narration/' + k + '?t=' + narrationCache[k].at })));
});

// Serve a generated vessel narration clip (kept in memory ~30 min)
app.get('/api/narration/:mmsi', (req, res) => {
  const entry = narrationCache[req.params.mmsi];
  if (!entry) return res.status(404).end();
  res.set('Cache-Control', 'no-store');
  res.type('audio/mpeg').send(entry.buffer);
});

// Manual test — fire a narration on demand so you can verify audio/ducking without
// waiting for a real vessel. Gated by LOCAL_AIS_KEY (the key already set on Render).
//   GET /api/narrate-test?name=MESABI%20MINER&direction=eastbound&speed=13&key=YOUR_KEY
app.get('/api/narrate-test', async (req, res) => {
  if (LOCAL_AIS_KEY && (req.query.key || req.headers['x-api-key']) !== LOCAL_AIS_KEY)
    return res.status(403).json({ error: 'invalid key' });
  if (!NARRATION_ON) return res.status(503).json({ error: 'narration off — set ELEVENLABS_API_KEY on Render' });
  const name = String(req.query.name || 'MESABI MINER');
  const mmsi = 'test-' + name.replace(/\s+/g, '').slice(0, 16);
  const direction = String(req.query.direction || 'eastbound');
  const speed = Number(req.query.speed) || 12;
  // If the vessel has no curated fact, give it a length so it clears the size gate
  if (!NARR_FACTS[factKey(name)]) staticInfo[mmsi] = { type: 70, length: 300 };
  try {
    await narrateVessel(mmsi, name, direction, speed);
    res.json({ ok: true, name, played: '/api/narration/' + mmsi });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Keep the in-memory audio cache bounded — drop clips older than 30 minutes
setInterval(() => {
  const cut = Date.now() - 30 * 60 * 1000;
  Object.keys(narrationCache).forEach((k) => { if (narrationCache[k].at < cut) delete narrationCache[k]; });
}, 5 * 60 * 1000);

// AISStream configuration
const API_KEY = process.env.AISSTREAM_API_KEY;
if (!API_KEY) {
  console.error('❌ AISSTREAM_API_KEY environment variable is not set');
  process.exit(1);
}

// Mackinac Bridge center point
// Exact center of the Mackinac Bridge. The passing detector fires when a vessel's
// longitude crosses BRIDGE_LON, so this longitude IS the "under the bridge" line.
const BRIDGE_LAT = 45.81169175762412;
const BRIDGE_LON = -84.72866535186769;

// Large bounding box covering Lake Michigan + Lake Huron
// ~400km north/south, ~600km east/west — maximizes AISStream coverage for diagnostics
const BBOX = {
  minLat: 41.5,   // southern Lake Michigan (Chicago area)
  maxLat: 47.5,   // northern Lake Superior approach
  minLon: -88.5,  // western Lake Michigan (Milwaukee)
  maxLon: -79.5   // eastern Lake Huron (Ontario border)
};

let aisConnection = null;
let reconnectTimeout = null;
let isConnecting = false;
let reconnectAttempts = 0;

// Live diagnostics for /api/status — proves whether AIS data is flowing
let lastAisMessageAt = null;
let aisMessagesTotal = 0;
const recentVessels = {}; // mmsi → { name, lastSeen } for vessels seen in last 10 min

// Ships on their way to the bridge, for the chat bot (/api/ships/coming): the banner's "coming next" list worked out
// here, the same way (within 100 mi, moving, course toward the bridge, ETA = distance / speed). Name, direction,
// miles and ETA only, the same things the banner already shows on screen; no positions.
const COMING_MAX_KM = 100 / 0.621371, COMING_FRESH_MS = 10 * 60 * 1000;
const COMING_ANTENNA_MS = 15 * 60 * 1000;   // ?source=local: heard by our own antenna this recently
const comingWatch = {};   // mmsi → { name, lat, lon, speed, cog, at }
function noteComing(mmsi, name, lat, lon, speed, cog) {
  if (typeof lat !== 'number' || typeof lon !== 'number' || haversineKm(lat, lon, BRIDGE_LAT, BRIDGE_LON) > COMING_MAX_KM) {
    delete comingWatch[mmsi];
    return;
  }
  comingWatch[mmsi] = { name, lat, lon, speed, cog: typeof cog === 'number' && cog < 360 ? cog : null, at: Date.now() };
}
function shipsComing(limit, antennaOnly) {
  const now = Date.now(), out = [];
  Object.keys(comingWatch).forEach(k => {
    const v = comingWatch[k];
    if (now - v.at > COMING_FRESH_MS) { delete comingWatch[k]; return; }
    if (antennaOnly && !(localReception[k] && now - localReception[k].at < COMING_ANTENNA_MS)) return;
    const t = (staticInfo[k] || {}).type;
    if (t >= 60 && t <= 69) return;                                       // passenger boats, as on the banner
    if (!v.speed || v.speed < 0.5 || v.speed >= 102 || v.cog == null || !v.name || v.name === 'Unknown') return;   // 102.3 = speed not available
    const dLat = v.lat - BRIDGE_LAT, dLon = (v.lon - BRIDGE_LON) * Math.cos(BRIDGE_LAT * Math.PI / 180);
    const toBridge = (Math.atan2(-dLon, -dLat) * 180 / Math.PI + 360) % 360;
    if (Math.abs(((v.cog - toBridge) + 540) % 360 - 180) >= 90) return;  // heading away
    const km = haversineKm(v.lat, v.lon, BRIDGE_LAT, BRIDGE_LON), etaMin = Math.round(km / (v.speed * 1.852) * 60);
    if (etaMin > 600) return;
    out.push({ name: v.name, direction: v.lon < BRIDGE_LON ? 'eastbound' : 'westbound',
               distanceMi: +(km * 0.621371).toFixed(1), speedKn: +v.speed.toFixed(1), etaMin,
               etaAt: new Date(v.at + etaMin * 60000).toISOString() });
  });
  return out.sort((a, b) => a.etaMin - b.etaMin).slice(0, limit);
}
// ?possible=1 adds ships our antenna doesn't hear yet but AISHub's stations do (possible-ships.js), apart from `ships`, so no
// reader can take one for a promise: word them as possible, and show `credit` next to them. The antenna always comes first:
// a ship it heard lately, or one that passed the bridge in the last hours, is never in that list.
const PASSED_NOT_COMING_MS = 3 * 60 * 60 * 1000;
const possibleShips = new PossibleShips({ isTow: name => !!towUnit(name), hidden: (mmsi, name) => shouldHideVessel(mmsi, name) });
function heardOrPassed(m) {
  const now = Date.now(), lately = (t, ms) => !!t && now - t < ms;
  return lately((localReception[m] || {}).at, COMING_ANTENNA_MS) || lately((comingWatch[m] || {}).at, COMING_ANTENNA_MS) || lately((mapShips[m] || {}).at, COMING_ANTENNA_MS) || lately(lastPassRecordedAt[m], PASSED_NOT_COMING_MS);
}
app.get('/api/ships/coming', (req, res) => {
  const out = { ships: shipsComing(Math.min(parseInt(req.query.limit) || 8, 20), req.query.source === 'local') };
  if (req.query.possible === '1') { out.possible = possibleShips.list(heardOrPassed); if (out.possible.length) out.credit = AISHUB_CREDIT; }
  res.json(out);
});

// ── Latest report of each ship, for the live map ──
// The map only draws a ship when her next report arrives, and ships far out can take minutes to report, so a new
// visitor would see an empty map. Keep each visible ship's latest report and hand them over when the map opens.
// Saved every 2 minutes so a restart doesn't empty the map either. Hidden vessels never reach noteMapShip.
const MAP_KEEP_MS = 30 * 60 * 1000;
let mapShips = {};   // mmsi → { mmsi, name, shipType, lat, lon, sog, cog, destination, dimension, at, heardAt }
function noteMapShip(message) {
  const mmsi = message.MetaData && message.MetaData.MMSI;
  if (!mmsi) return;
  const e = mapShips[mmsi] || (mapShips[mmsi] = { mmsi });
  e.heardAt = Date.now();
  if (message.MessageType === 'PositionReport') {
    const p = message.Message && message.Message.PositionReport;
    if (!p || typeof p.Latitude !== 'number' || typeof p.Longitude !== 'number' || Math.abs(p.Latitude) > 90 || Math.abs(p.Longitude) > 180) return;
    Object.assign(e, { name: (message.MetaData.ShipName || '').trim() || e.name || null, shipType: message.MetaData.ShipType || e.shipType || null,
      lat: p.Latitude, lon: p.Longitude, sog: p.Sog || 0, cog: p.Cog || 0, at: Date.now() });
  } else if (message.MessageType === 'ShipStaticData') {
    const sd = message.Message && message.Message.ShipStaticData;
    if (!sd) return;
    e.destination = (sd.Destination || '').trim() || e.destination || null;
    e.dimension = sd.Dimension || e.dimension || null;
    if (!e.name && sd.Name) e.name = sd.Name.trim();
  }
}
function pruneMapShips() {
  const now = Date.now();
  Object.keys(mapShips).forEach(k => { if (now - (mapShips[k].at || mapShips[k].heardAt) > MAP_KEEP_MS) delete mapShips[k]; });
}
app.get('/api/map/ships', (req, res) => {
  pruneMapShips();
  const now = Date.now();
  const ships = Object.values(mapShips).filter(e => e.at && !shouldHideVessel(e.mmsi, e.name, e.sog)).map(e => ({ mmsi: e.mmsi, name: e.name, shipType: e.shipType, lat: e.lat, lon: e.lon, sog: e.sog, cog: e.cog,
    destination: e.destination || null, dimension: e.dimension || null, ageSec: Math.round((now - e.at) / 1000) }));
  res.set('Cache-Control', 'no-store').json({ ships });
});
// Every boat, for the website's own pages: hidden ones too, and AISHub's (all-boats.js). /api/map/ships above stays what
// our antenna hears for the stream: the streaming PC's guardian checks the server against it.
const allBoats = new AllBoats({ bridge: { lat: BRIDGE_LAT, lon: BRIDGE_LON }, nameOf: m => nameCache[m], onHub: list => possibleShips.take(list),
  streamShips: () => { pruneMapShips(); return Object.values(mapShips).filter(e => e.at && !shouldHideVessel(e.mmsi, e.name, e.sog)); } });
app.get('/api/boats', allBoats.route());
if (process.env.AISHUB_FIRST_MS) { allBoats.firstMs = +process.env.AISHUB_FIRST_MS; if (process.env.AISHUB_EVERY_MS) allBoats.everyMs = +process.env.AISHUB_EVERY_MS; }   // local tests
allBoats.start(process.env.AISHUB_API_KEY, process.env.AISHUB_URL);
(async function startMapShips() {
  for (let i = 0; i < 20 && !configCollection; i++) await new Promise(r => setTimeout(r, 1000));
  try {
    const doc = configCollection && await configCollection.findOne({ _id: 'map_ships' });
    (doc && doc.ships || []).forEach(e => { if (!mapShips[e.mmsi] || !mapShips[e.mmsi].at) mapShips[e.mmsi] = e; });
    pruneMapShips();
  } catch (e) { /* the map just fills in from live reports */ }
  setInterval(() => {
    pruneMapShips();
    if (configCollection) configCollection.updateOne({ _id: 'map_ships' }, { $set: { ships: Object.values(mapShips), at: new Date() } }, { upsert: true }).catch(() => {});
  }, 2 * 60 * 1000);
})();

// ── Overlay health ──
// The banner and narration pages report every 60 s whether they still hear ships. The streaming PC's guardian
// reads /api/overlay-health and refreshes a blind OBS source (Nov 7 2026: both banners sat on a dead socket all night).
const overlayBeats = new Map();   // page id → latest report (newest last, max 50, dropped after 15 min)
let lastNarrationSent = null;     // { name, at } of the last narration broadcast to the pages
function pruneOverlayBeats() {
  const cut = Date.now() - 15 * 60 * 1000;
  for (const [k, v] of overlayBeats) if (v.at < cut) overlayBeats.delete(k);
  while (overlayBeats.size > 50) overlayBeats.delete(overlayBeats.keys().next().value);
}
app.post('/api/overlay-heartbeat', express.text({ type: '*/*', limit: '2kb' }), (req, res) => {
  let b;
  try { b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; } catch (e) { b = null; }
  const id = b && String(b.id || '');
  if (!b || !/^[a-z0-9]{4,24}$/i.test(id)) return res.status(400).json({ error: 'bad heartbeat' });
  const num = v => (typeof v === 'number' && isFinite(v) ? v : null);
  overlayBeats.delete(id);
  overlayBeats.set(id, { id, page: String(b.page || '').slice(0, 40), loadedAt: num(b.loadedAt), wsOpen: b.wsOpen === true,
    lastMsgAgeS: num(b.lastMsgAgeS), lastShipMsgAgeS: num(b.lastShipMsgAgeS), shipMsgs2m: num(b.shipMsgs2m),
    visible: num(b.visible), hero: typeof b.hero === 'string' ? b.hero.slice(0, 60) : null,
    lastNarrateAt: num(b.lastNarrateAt), lastNarrateName: typeof b.lastNarrateName === 'string' ? b.lastNarrateName.slice(0, 60) : null,
    lastPlayedAt: num(b.lastPlayedAt), lastPlayError: typeof b.lastPlayError === 'string' ? b.lastPlayError.slice(0, 120) : null, at: Date.now() });
  pruneOverlayBeats();
  res.status(204).end();
});
// How many ships the banner should list now, by its own rules: moving over 0.5 kn, reported in the last 10 min,
// approaching within 100 mi or departing within 15 mi (hidden vessels never reach mapShips)
function bannerExpectedCount() {
  const now = Date.now(), kmLon = Math.cos(BRIDGE_LAT * Math.PI / 180);
  return Object.values(mapShips).filter(e => {
    if (!e.at || now - e.at > 10 * 60 * 1000 || !(e.sog > 0.5) || shouldHideVessel(e.mmsi, e.name, e.sog)) return false;
    const mi = haversineKm(BRIDGE_LAT, BRIDGE_LON, e.lat, e.lon) * 0.621371;
    const dLat = e.lat - BRIDGE_LAT, dLon = (e.lon - BRIDGE_LON) * kmLon;
    const toBridge = (Math.atan2(-dLon, -dLat) * 180 / Math.PI + 360) % 360;
    const approaching = Math.abs(((e.cog - toBridge) + 180 + 360) % 360 - 180) < 90;
    return approaching ? mi <= 100 : mi <= 15;
  }).length;
}
app.get('/api/overlay-health', (req, res) => {
  pruneOverlayBeats();
  const now = Date.now(), s = t => (t ? Math.round((now - t) / 1000) : null);
  let expectedVisible = null;
  try { expectedVisible = bannerExpectedCount(); } catch (e) { /* leave null */ }
  res.set('Cache-Control', 'no-store').json({ now, expectedVisible, lastNarration: lastNarrationSent,
    overlays: [...overlayBeats.values()].reverse().map(v => ({ id: v.id, page: v.page, ageS: s(v.at), loadedAgoS: s(v.loadedAt),
      wsOpen: v.wsOpen, lastMsgAgeS: v.lastMsgAgeS, lastShipMsgAgeS: v.lastShipMsgAgeS, shipMsgs2m: v.shipMsgs2m, visible: v.visible, hero: v.hero,
      ...(v.page === 'narration' ? { lastNarrateAt: v.lastNarrateAt, lastNarrateName: v.lastNarrateName, lastPlayedAt: v.lastPlayedAt, lastPlayError: v.lastPlayError } : {}) })) });
});

// Watchdog — if no message arrives within this window, assume zombie connection and reconnect
const WATCHDOG_MS = 5 * 60 * 1000; // 5 minutes
let watchdogTimer = null;

function resetWatchdog() {
  if (watchdogTimer) clearTimeout(watchdogTimer);
  watchdogTimer = setTimeout(() => {
    console.warn('⚠️  Watchdog: no AISStream data for 5 minutes — forcing reconnect');
    if (aisConnection) {
      aisConnection.terminate(); // hard-kill so onclose fires immediately
    } else {
      connectToAISStream();
    }
  }, WATCHDOG_MS);
}

function stopWatchdog() {
  if (watchdogTimer) { clearTimeout(watchdogTimer); watchdogTimer = null; }
}

// AIS codes in words
const NAV_STATUS = { 0: 'Under way using engine', 1: 'At anchor', 2: 'Not under command', 3: 'Restricted manoeuvrability', 4: 'Constrained by her draught',
  5: 'Moored', 6: 'Aground', 7: 'Engaged in fishing', 8: 'Under way sailing' };
const shipTypeName = t => (t >= 80 && t < 90 ? 'Tanker' : t >= 70 && t < 80 ? 'Cargo' : t >= 60 && t < 70 ? 'Passenger' : t === 52 ? 'Tug' : t === 31 || t === 32 ? 'Towing' : t === 50 ? 'Pilot boat'
  : t === 51 ? 'Search and rescue' : t === 55 ? 'Law enforcement' : t === 35 ? 'Military' : t === 33 ? 'Dredging' : t ? 'Other' : null);
const known = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ''));   // never save a blank over something real
const lastReport = {};   // mmsi → { speed, course, heading, status } from her newest position report

// Database helper functions
async function saveShipToDatabase(shipData) {
  if (!shipsCollection) return;
  
  try {
    // What she says about herself, from her static messages. A field is written only once it is known.
    const info = staticInfo[shipData.mmsi] || {}, last = lastReport[shipData.mmsi] || {};
    const details = known({ type: shipTypeName(info.type), typeCode: info.type, destination: info.destination, dimensions: info.dimension,
      lengthM: info.length, draughtM: info.draughtM, imo: info.imo, callsign: info.callsign, eta: cleanEta(info.eta) && info.eta, status: last.status });
    const blank = { type: 'Unknown', destination: null, dimensions: null };
    for (const k of Object.keys(blank)) if (k in details) delete blank[k];
    
    await shipsCollection.updateOne(
      { 
        mmsi: shipData.mmsi,
        passedBridge: false
      },
      { 
        $set: {
          lastSeen: new Date(),
          direction: shipData.direction,
          ...details
        },
        $max: { maxSpeed: +(shipData.speed || 0).toFixed(1) },   // her top speed so far (this used to be her latest speed)
        $setOnInsert: {
          name: shipData.name,
          firstSeen: new Date(),
          ...blank
        }
      },
      { upsert: true }
    );
    
    console.log('💾 Saved ship to database:', shipData.name);
  } catch (error) {
    console.error('❌ Error saving ship:', error.message);
  }
}

async function markShipAsPassed(mmsi, name) {
  if (!shipsCollection) return;
  
  try {
    await shipsCollection.updateOne(
      { mmsi: mmsi, passedBridge: false },
      { 
        $set: { 
          passedBridge: true,
          passedBridgeTime: new Date()
        }
      }
    );
    console.log('🌉 Marked ship as passed:', name);
  } catch (error) {
    console.error('❌ Error marking ship as passed:', error.message);
  }
}

async function getRecentShips(limit = 10) {
  if (!shipsCollection) return [];
  
  try {
    const recentShips = await shipsCollection
      .find({ passedBridge: true })
      .sort({ passedBridgeTime: -1 })
      .limit(limit)
      .toArray();
    
    return recentShips.map(ship => ({
      mmsi: ship.mmsi,
      name: ship.name,
      direction: ship.direction,
      passedTime: ship.passedBridgeTime
    }));
  } catch (error) {
    console.error('❌ Error getting recent ships:', error.message);
    return [];
  }
}

async function getShipStats() {
  if (!shipsCollection) return null;
  
  try {
    const total = await shipsCollection.countDocuments({ passedBridge: true });
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    const todayCount = await shipsCollection.countDocuments({
      passedBridge: true,
      passedBridgeTime: { $gte: today }
    });
    
    return { total, today: todayCount };
  } catch (error) {
    console.error('❌ Error getting stats:', error.message);
    return null;
  }
}

// ─────────────────────────────────────────────────────────────
// VESSEL NAME CACHE — position reports carry no name; names arrive
// only in infrequent static messages (every ~6 min). We seed a cache
// from names AISStream logged historically (the `ships` collection)
// and learn new ones live, so "Unknown" vessels get named on their
// next position report instead of waiting for a static broadcast.
// ─────────────────────────────────────────────────────────────
const nameCache = {}; // mmsi -> name

async function loadNameCache() {
  if (!shipsCollection) return;
  try {
    const rows = await shipsCollection
      .find({ name: { $nin: [null, '', 'Unknown'] } }, { projection: { mmsi: 1, name: 1 } })
      .toArray();
    let n = 0;
    for (const r of rows) {
      if (r.mmsi && r.name) { nameCache[r.mmsi] = r.name; n++; }
    }
    console.log(`📇 Loaded ${n} vessel names from history`);
  } catch (err) {
    console.error('❌ Name cache load error:', err.message);
  }
}

// ─────────────────────────────────────────────────────────────
// SHARED AIS PIPELINE — every message, whether from AISStream or
// the local motel receiver, goes through here: DB save,
// bridge-passing detection, and broadcast to connected banners.
// ─────────────────────────────────────────────────────────────
function processAisMessage(message, source) {
  // Resolve the vessel name against the cache before anything else,
  // so both the DB save and the banner broadcast carry the real name.
  const meta = message.MetaData;
  if (meta && meta.MMSI) {
    const rawName = (meta.ShipName || '').trim();
    if (rawName && rawName !== 'Unknown') {
      // Learn a real name (and persist it once so it survives restarts)
      if (nameCache[meta.MMSI] !== rawName) {
        nameCache[meta.MMSI] = rawName;
        if (shipsCollection) shipsCollection.updateMany({ mmsi: meta.MMSI }, { $set: { name: rawName } }).catch(() => {});
      }
    } else if (nameCache[meta.MMSI]) {
      // Backfill an "Unknown" from the cache so the banner shows a name now
      meta.ShipName = nameCache[meta.MMSI];
    }
  }

  // Range diagnostics — record how far the LOCAL antenna heard this vessel (pre-filter,
  // so ferries/small craft count too; they still prove the antenna reached that distance).
  if (source === 'local' && message.MessageType === 'PositionReport' && message.Message && message.Message.PositionReport && meta && meta.MMSI) {
    const p = message.Message.PositionReport;
    if (typeof p.Latitude === 'number' && typeof p.Longitude === 'number') {
      const dMi = haversineKm(p.Latitude, p.Longitude, BRIDGE_LAT, BRIDGE_LON) * 0.621371;
      localReception[meta.MMSI] = { name: (meta.ShipName || 'Unknown'), mmsi: meta.MMSI, distanceMi: dMi, lat: p.Latitude, lon: p.Longitude, at: Date.now() };
    }
  }

  // Learn vessel type + length from static messages (drives the size/type filter)
  if (message.MessageType === 'ShipStaticData' && message.Message && message.Message.ShipStaticData && meta && meta.MMSI) {
    const sd = message.Message.ShipStaticData;
    const dim = sd.Dimension || {};
    const length = (dim.A || 0) + (dim.B || 0);
    const prev = staticInfo[meta.MMSI] || {};
    staticInfo[meta.MMSI] = {
      type: sd.Type || null,
      length: length || null,
      destination: (sd.Destination || '').trim() || prev.destination || null,
      draughtM: sd.MaximumStaticDraught || prev.draughtM || null,   // metres, ~how loaded she is
      toBow: dim.A || prev.toBow || null,                           // metres from the GPS antenna to the bow / stern:
      toStern: dim.B || prev.toStern || null,                       // the PTZ tracker aims at the middle of the hull
      eta: sd.Eta || prev.eta || null,                              // { Month, Day, Hour, Minute }
      dimension: length ? { A: dim.A || 0, B: dim.B || 0, C: dim.C || 0, D: dim.D || 0 } : prev.dimension || null,
      imo: sd.ImoNumber || prev.imo || null,                        // stays with the ship even when she is renamed
      callsign: (sd.CallSign || '').trim() || prev.callsign || null
    };
  }

  // Settle the speed once, here, so nothing below (camera, banner, map, narration) ever sees "102.3 kn"
  const posRep = message.MessageType === 'PositionReport' && message.Message && message.Message.PositionReport;
  if (posRep && meta && meta.MMSI) posRep.Sog = usableSpeed(meta.MMSI, posRep, aisFixAt(meta, source));

  if (message.MessageType === 'PositionReport' && message.MetaData) {
    // Shepler's ferries stay hidden from the banner/narration, but we track their real position for
    // the CAMERA cue so the PTZ catches their Mighty Mac pass under the bridge.
    const _fpr = message.Message && message.Message.PositionReport;
    if (SHEPLERS_FERRIES.has(message.MetaData.MMSI) && _fpr && typeof _fpr.Latitude === 'number' && typeof _fpr.Longitude === 'number') {
      ferryNearBridge[message.MetaData.MMSI] = { distKm: haversineKm(_fpr.Latitude, _fpr.Longitude, BRIDGE_LAT, BRIDGE_LON), speed: _fpr.Sog || 0, at: Date.now(),
        name: (message.MetaData.ShipName || '').trim(), lat: _fpr.Latitude, lon: _fpr.Longitude,
        cog: (typeof _fpr.Cog === 'number' && _fpr.Cog < 360) ? _fpr.Cog : null };   // position/course for the PTZ tracker
    }
    // Single source of truth: drop hidden vessels (ferries, small craft,
    // blocklist) here so no overlay ever sees them.
    if (shouldHideVessel(message.MetaData.MMSI, message.MetaData.ShipName, message.Message?.PositionReport?.Sog || 0)) return;

    const shipInfo = {
      mmsi: message.MetaData.MMSI,
      name: message.MetaData.ShipName?.trim() || 'Unknown',
      type: message.MetaData.ShipType || null,
      speed: message.Message?.PositionReport?.Sog || 0,
      direction: null // Will be calculated by frontend
    };

    console.log(`🚢 Ship received (${source}): ${shipInfo.name} (MMSI: ${shipInfo.mmsi}) Speed: ${shipInfo.speed} kts`);

    // Her path near the bridge, kept if she passes (see pass-tracks.js)
    if (_fpr && typeof _fpr.Latitude === 'number' && typeof _fpr.Longitude === 'number') {
      const course = _fpr.Cog >= 0 && _fpr.Cog < 360 ? +_fpr.Cog.toFixed(1) : null, heading = _fpr.TrueHeading >= 0 && _fpr.TrueHeading < 360 ? _fpr.TrueHeading : null;
      lastReport[shipInfo.mmsi] = { speed: +shipInfo.speed.toFixed(1), course, heading, status: NAV_STATUS[_fpr.NavigationalStatus] || null };
      passTracks.note(shipInfo.mmsi, haversineKm(_fpr.Latitude, _fpr.Longitude, BRIDGE_LAT, BRIDGE_LON), { t: fixTime(heardAt(message.MetaData, source), _fpr.Timestamp),
        lat: +_fpr.Latitude.toFixed(6), lon: +_fpr.Longitude.toFixed(6), speed: +shipInfo.speed.toFixed(1), course, heading });
      if (haversineKm(_fpr.Latitude, _fpr.Longitude, BRIDGE_LAT, BRIDGE_LON) < 40) shipHistory.note(shipInfo.mmsi, shipInfo.name, mapShips[shipInfo.mmsi] && mapShips[shipInfo.mmsi].dimension, { t: fixTime(heardAt(message.MetaData, source), _fpr.Timestamp),
        lat: +_fpr.Latitude.toFixed(6), lon: +_fpr.Longitude.toFixed(6), speed: +shipInfo.speed.toFixed(1), course, heading });
    }

    // Track for /api/status diagnostics
    recentVessels[shipInfo.mmsi] = { name: shipInfo.name, lastSeen: Date.now() };

    // Detect bridge passings (side-of-bridge crossing)
    const pos = message.Message.PositionReport;
    noteComing(shipInfo.mmsi, shipInfo.name, pos.Latitude, pos.Longitude, shipInfo.speed, pos.Cog);
    checkBridgePassing(shipInfo.mmsi, shipInfo.name, pos.Latitude, pos.Longitude, shipInfo.speed, pos.Cog, source, aisFixAt(message.MetaData, source));

    // Save to database (async, don't wait)
    saveShipToDatabase(shipInfo).catch(err =>
      console.error('Database save error:', err.message)
    );
  }

  // Enrich position reports with the vessel's known size/type so overlays can
  // build a fallback "fun fact" for vessels that aren't in the curated list.
  if (message.MessageType === 'PositionReport' && meta && meta.MMSI) {
    const si = staticInfo[meta.MMSI];
    if (si) {
      if (si.length) meta.VesselLengthM = si.length;
      if (si.type) meta.VesselType = si.type;
    }
  }

  noteMapShip(message);

  // Forward all messages to connected clients (banners)
  broadcastToClients({
    type: 'ship_data',
    data: message
  });
}

// ─────────────────────────────────────────────────────────────
// LOCAL AIS RECEIVER — AIS-catcher on the motel streaming PC
// POSTs decoded JSON here. Messages are converted to the same
// shape AISStream uses and fed through the shared pipeline.
// ─────────────────────────────────────────────────────────────
let lastLocalMessageAt = null;
let localMessagesTotal = 0;
const localShipNames = {}; // mmsi → name learned from static messages (position reports carry no name)
// Range diagnostics: how far from the bridge the LOCAL antenna is actually hearing vessels.
// Tracks every local-source position report (pre-filter, so small craft count too).
const localReception = {}; // mmsi → { name, mmsi, distanceMi, lat, lon, at }

// Convert one AIS-catcher decoded message (gpsd-style fields) to the AISStream shape
function aisCatcherToStreamMessage(m) {
  if (!m || typeof m.mmsi !== 'number') return null;
  const t = m.type;

  // Position reports: CLASS A ONLY (1,2,3) + long-range (27).
  // Class B (18/19) is small recreational craft — excluded so the banner
  // shows commercial ships, matching how AISStream's feed behaved.
  if ([1, 2, 3, 27].includes(t) && typeof m.lat === 'number' && typeof m.lon === 'number') {
    if (m.lat > 90 || m.lat < -90 || m.lon > 180 || m.lon < -180) return null; // "unavailable" AIS placeholders
    const name = (m.shipname || localShipNames[m.mmsi] || 'Unknown');
    return {
      MessageType: 'PositionReport',
      MetaData: {
        MMSI: m.mmsi,
        ShipName: name,
        latitude: m.lat,
        longitude: m.lon,
        time_utc: m.rxtime || new Date().toISOString(),
        heardAt: typeof m.rxuxtime === 'number' ? m.rxuxtime * 1000 : null
      },
      Message: {
        PositionReport: {
          Latitude: m.lat,
          Longitude: m.lon,
          Sog: (t === 27 && m.speed === 63) ? null : (m.speed ?? m.sog ?? null),   // null = not available (63 in long-range reports)
          Cog: m.course ?? m.cog ?? 0,
          TrueHeading: m.heading ?? 511,            // 511 and 15 = not available, as in the AISStream feed
          NavigationalStatus: m.status ?? 15,
          Timestamp: m.second ?? 60                 // UTC second of the GPS fix
        }
      }
    };
  }

  // Static data: Class A voyage data (5), Class B static (24)
  if ((t === 5 || t === 24) && (m.shipname || m.shiptype || m.destination)) {
    if (m.shipname) localShipNames[m.mmsi] = String(m.shipname).trim();
    return {
      MessageType: 'ShipStaticData',
      MetaData: {
        MMSI: m.mmsi,
        ShipName: m.shipname || localShipNames[m.mmsi] || 'Unknown'
      },
      Message: {
        ShipStaticData: {
          Type: m.shiptype || null,
          Destination: (m.destination || '').trim() || null,
          ImoNumber: m.imo || null,
          CallSign: (m.callsign || '').trim() || null,
          MaximumStaticDraught: m.draught || null,
          Eta: m.month ? { Month: m.month, Day: m.day, Hour: m.hour, Minute: m.minute } : null,
          Dimension: { A: m.to_bow || 0, B: m.to_stern || 0, C: m.to_port || 0, D: m.to_starboard || 0 }
        }
      }
    };
  }

  return null;
}

// Connect to AISStream
function connectToAISStream() {
  // One attempt at a time. A banner client connecting during the reconnect backoff used to start a
  // second socket while the scheduled retry also fired; when the OLD socket then closed it nulled
  // aisConnection out from under the new one, and the new one's 'open' crashed the whole server.
  if (isConnecting || (aisConnection && aisConnection.readyState === WebSocket.OPEN)) return;
  if (reconnectTimeout) { clearTimeout(reconnectTimeout); reconnectTimeout = null; }
  isConnecting = true;

  console.log('Connecting to AISStream...');

  // rejectUnauthorized: false works around expired/untrusted TLS cert on Render's container
  const sock = new WebSocket('wss://stream.aisstream.io/v0/stream', [], {
    rejectUnauthorized: false
  });
  aisConnection = sock;
  const isCurrent = () => aisConnection === sock;   // handlers of a superseded socket must not touch shared state

  sock.on('open', () => {
    if (!isCurrent()) { try { sock.close(); } catch (e) {} return; }
    console.log('✓ Connected to AISStream');
    isConnecting = false;
    reconnectAttempts = 0;
    resetWatchdog(); // start watchdog now that we're connected
    
    // Subscribe to Mackinac Bridge area
    const subscription = {
      APIKey: API_KEY,
      BoundingBoxes: [[
        [BBOX.minLat, BBOX.minLon],
        [BBOX.maxLat, BBOX.maxLon]
      ]]
      // No FilterMessageTypes - get all message types including ShipStaticData
    };
    
    sock.send(JSON.stringify(subscription));
    console.log('✓ Subscribed to Mackinac Bridge area');
    
    // Broadcast connection status to all clients
    broadcastToClients({
      type: 'status',
      message: 'Connected to AISStream',
      connected: true
    });
  });
  
  sock.on('message', (data) => {
    if (!isCurrent()) return;
    resetWatchdog(); // any incoming message proves the connection is alive
    lastAisMessageAt = Date.now();
    aisMessagesTotal++;
    try {
      const message = JSON.parse(data);
      processAisMessage(message, 'aisstream');
    } catch (error) {
      console.error('Error parsing AIS message:', error);
    }
  });
  
  sock.on('error', (error) => {
    if (!isCurrent()) return;
    console.error('AISStream error:', error);
    isConnecting = false;
    
    broadcastToClients({
      type: 'status',
      message: 'AISStream connection error',
      connected: false
    });
  });
  
  sock.on('close', () => {
    if (!isCurrent()) return;   // a stale socket closing must not clobber the current one or schedule a retry
    console.log('AISStream connection closed');
    isConnecting = false;
    aisConnection = null;
    stopWatchdog();
    
    broadcastToClients({
      type: 'status',
      message: 'Disconnected from AISStream',
      connected: false
    });
    
    // Exponential backoff: 5s, 10s, 20s, 40s, capped at 60s
    reconnectAttempts++;
    const delay = Math.min(5000 * Math.pow(2, reconnectAttempts - 1), 60000);
    console.log(`Reconnecting to AISStream in ${delay / 1000}s (attempt ${reconnectAttempts})...`);
    if (reconnectTimeout) clearTimeout(reconnectTimeout);
    reconnectTimeout = setTimeout(() => {
      reconnectTimeout = null;
      connectToAISStream();
    }, delay);
  });
}

// Broadcast message to all connected clients
function broadcastToClients(message) {
  const data = JSON.stringify(message);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(data);
    }
  });
}

// Handle client connections
wss.on('connection', (ws) => {
  console.log('Client connected. Total clients:', wss.clients.size);
  
  // Send welcome message
  ws.send(JSON.stringify({
    type: 'status',
    message: 'Connected to proxy server',
    connected: true
  }));
  // Tell the new client the current PTZ preset so label overlays gate correctly
  ws.send(JSON.stringify({ type: 'ptz_zone', zone: currentPtzZone, at: ptzZoneAt }));

  // Connect to AISStream if not already connected
  if (!aisConnection && !isConnecting) {
    connectToAISStream();
  } else if (aisConnection && aisConnection.readyState === WebSocket.OPEN) {
    // Send current connection status
    ws.send(JSON.stringify({
      type: 'status',
      message: 'AISStream active',
      connected: true
    }));
  }
  
  ws.on('close', () => {
    console.log('Client disconnected. Total clients:', wss.clients.size);
    
    // Note: We keep AISStream connected even with 0 clients
    // This allows continuous ship tracking when UptimeRobot pings keep server awake
  });
  
  ws.on('error', (error) => {
    console.error('Client WebSocket error:', error);
  });
});

// Start server
const PORT = process.env.PORT || 3000;

// Initialize MongoDB first, then start server
connectToMongoDB().then(() => {
  server.listen(PORT, () => {
    console.log(`🚢 Ship Tracker Proxy Server running on port ${PORT}`);
    console.log(`📍 Monitoring Mackinac Bridge area`);
    console.log(`📡 Lat: ${BBOX.minLat.toFixed(4)} to ${BBOX.maxLat.toFixed(4)}`);
    console.log(`📡 Lon: ${BBOX.minLon.toFixed(4)} to ${BBOX.maxLon.toFixed(4)}`);
    
    // Connect to AISStream immediately for 24/7 monitoring
    connectToAISStream();
  });
}).catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received, closing connections...');
  if (aisConnection) {
    aisConnection.close();
  }
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});
