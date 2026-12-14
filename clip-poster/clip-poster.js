/*
 * Mackinac Clip Poster — Phase 1: capture + render
 * Copyright (c) 2026 Kevin Salazar Fernandes. All rights reserved.
 *
 * Runs on the LOCAL machine that runs OBS. Listens to the ship-tracker server's
 * WebSocket; when a vessel passes the bridge it saves the OBS replay buffer,
 * checks the clip is bright enough, renders a vertical 9:16 Short (blur-pad so the
 * boat is never cropped, name + fun-fact burned in, narration ducked over the live
 * ambient), and drops the finished mp4 + metadata into ./clips.
 *
 * Auto-posting to YouTube is Phase 2 (added once OAuth is set up).
 *
 * Run:  npm start           (waits for real passings)
 *       npm run test-clip   (saves + renders the current buffer right now)
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import os from 'node:os';
import WebSocket from 'ws';
import OBSWebSocket from 'obs-websocket-js';
import Anthropic from '@anthropic-ai/sdk';
import { google } from 'googleapis';

const CFG = {
  serverWs:   process.env.SERVER_WS   || 'wss://mackinac-ship-tracker.onrender.com',
  serverHttp: process.env.SERVER_HTTP || 'https://mackinac-ship-tracker.onrender.com',
  obsUrl:     process.env.OBS_URL     || 'ws://127.0.0.1:4455',
  obsPass:    process.env.OBS_PASSWORD || '',
  anthropicKey: process.env.ANTHROPIC_API_KEY || '',
  outDir:     process.env.OUTPUT_DIR  || './clips',
  fontFile:   process.env.FONT_FILE   || 'C:/Windows/Fonts/arialbd.ttf',
  clipSeconds:  +(process.env.CLIP_SECONDS || 35),  // length of a clip when the ship had no narration (counted back from the end)
  saveDelayMs:  +(process.env.SAVE_DELAY_MS || 6000),
  trimStart:    +(process.env.CLIP_TRIM_START || 0),   // seconds to skip from the START of each clip (only when there was no narration)
  narrationLead:+(process.env.NARRATION_LEAD_S ?? 2),  // start the clip this many seconds before the narration starts
  fgWidthPct:   +(process.env.FG_WIDTH_PCT || 0.92),   // boat-band width vs full frame; <1 leaves side margin so phones (Shorts) don't crop the boat
  clipStyle:    (process.env.CLIP_STYLE || 'pad'),     // 'pad' = blur-pad (nothing cropped) | 'zoom' = zoomed-in on a blurred bg
  clipZoom:     +(process.env.CLIP_ZOOM || 1.5),       // (zoom style) 1 = full width, higher = bigger subject + more side crop; blur fills the rest
  clipPanX:     +(process.env.CLIP_PAN_X || 0),         // (zoom style) horizontal shift in px: + moves the picture RIGHT, - moves it LEFT
  // no clip or members video of a night pass (Kevin, Dec 14 2026): sun at or below this height at the camera
  // (-0.833 = sunset/sunrise). SKIP_NIGHT=0 turns it off.
  skipNight:    process.env.SKIP_NIGHT !== '0',
  nightSunDeg:  +(process.env.NIGHT_SUN_DEG ?? -0.833),
  // every boat video ends up here (Kevin: Videos\boats replay); OBS's raw replays are moved to its "raw" folder
  boatsDir:     process.env.BOATS_DIR || path.join(os.homedir(), 'Videos', 'boats replay'),
  // the older Freighter Cam clips (Macki on each ship) in boatsDir: daylight ones get the REPLAY badge, a researched
  // title + description and go up PRIVATE, only in these local hours (before YouTube's daily reset at midnight
  // Pacific = 3 AM Eastern, so the day's new passes always come first). BACKFILL=0 turns it off.
  backfill:     process.env.BACKFILL !== '0',
  backfillHours:(process.env.BACKFILL_HOURS || '22-3').split('-').map(Number),
  ambientVol:   +(process.env.AMBIENT_VOLUME || 0.30),
  narrationVol: +(process.env.NARRATION_VOLUME || 1.40),
  ytEnabled:  process.env.YT_ENABLED === '1',
  shorts:     process.env.SHORTS !== '0',      // 0 = no Shorts at all (members videos only)
  postEach:   process.env.POST_EACH === '1',   // 1 = upload every clip immediately (private) | 0 = 2/day best-of slots
  ytPrivacy:  process.env.YT_PRIVACY || 'private',
  ytCategory: process.env.YT_CATEGORY || '19',
  ytPlaylist: process.env.YT_PLAYLIST || '',
  morningHM:  process.env.MORNING_SLOT || '08:30',
  eveningHM:  process.env.EVENING_SLOT || '18:30',
  liveUrl:    process.env.LIVE_URL || '',
  // members-only full pass: a 16:9 video of the whole pass (approach, under the bridge, heading away), uploaded
  // PRIVATE; you switch each one to "Members only" in YouTube Studio (the API can't set that)
  members:        process.env.MEMBERS === '1',
  membersBefore: +(process.env.MEMBERS_BEFORE_S || 240),   // seconds of the approach before the crossing
  membersAfter:  +(process.env.MEMBERS_AFTER_S || 120),    // seconds after the crossing (the ship heading away)
  membersObsUrl:  process.env.MEMBERS_OBS_URL || 'ws://127.0.0.1:4456',   // the Axis OBS (follows the ship); 'main' = the main OBS
  membersObsPass: process.env.MEMBERS_OBS_PASSWORD || '',
  membersPlaylist:process.env.MEMBERS_PLAYLIST || '',
  membersKeepDays:+(process.env.MEMBERS_KEEP_DAYS || 0),   // 0 = keep every members video (Kevin's gallery)
  membersBadge:   (process.env.MEMBERS_LIVE_BADGE || 'keep').toLowerCase(),   // the Axis OBS's red LIVE badge: keep | remove | replay
  membersBadgeBox:(process.env.MEMBERS_BADGE_BOX || '4,96,236,74').split(',').map(Number),   // x,y,w,h of it in the 2560x1440 Axis picture
  membersModel:   process.env.MEMBERS_MODEL || 'claude-opus-5-5',    // writes each members title + description (web research)
  membersOthersMi:+(process.env.MEMBERS_OTHERS_MI || 1),     // another moving ship this close to the bridge during the video = "in the frame"
  motelUrl:       process.env.MOTEL_URL || 'https://shadowofthebridge.com',
  shipsUrl:       process.env.SHIPS_URL || 'https://ships.shadowofthebridge.com',   // delete the local copy this many days after it uploaded
  nameCard:   process.env.NAME_CARD === '1',          // a banner-style ship card under the video: off (the stream's own banner is in the clip); NAME_CARD=1 turns it on
  cardFont:   process.env.CARD_FONT || (fs.existsSync('C:/Windows/Fonts/segoeuib.ttf') ? 'C:/Windows/Fonts/segoeuib.ttf' : 'C:/Windows/Fonts/arialbd.ttf'),
  cardFontReg:process.env.CARD_FONT_REGULAR || (fs.existsSync('C:/Windows/Fonts/segoeui.ttf') ? 'C:/Windows/Fonts/segoeui.ttf' : 'C:/Windows/Fonts/arial.ttf')
};
const TEST_MODE = process.argv.includes('--test');
const POST_NOW  = process.argv.includes('--post-now');
function argVal(flag) { const i = process.argv.indexOf(flag); return i >= 0 ? process.argv[i + 1] : null; }
const BADGE_TEST = argVal('--badge-test');   // render 15 s of a video with the LIVE badge covered + one frame as a PNG
const RENDER_FILE = argVal('--render');   // manually render a raw replay file into the pool
const RENDER_NAME = argVal('--name');
const RENDER_STYLE = argVal('--style');   // 'pad' | 'zoom' — override the clip style for this manual render
const RENDER_ZOOM  = argVal('--zoom');    // override CLIP_ZOOM for this manual render (e.g. --zoom 1.3)
const RENDER_PAN   = argVal('--panx');    // override CLIP_PAN_X for this manual render (e.g. --panx 150)

const tmpDir = path.join(CFG.outDir, 'tmp');
fs.mkdirSync(tmpDir, { recursive: true });

// ── shared state populated from the server feed ──────────────────
const staticInfo = {};   // mmsi -> { name, lengthM, flag }
const narrationUrl = {}; // mmsi -> absolute mp3 url
const narrationHeardAt = {}; // mmsi -> when (this PC's clock) the server said the narration started
let factsByName = null;   // normalised vessel name -> [facts]
const lenFtByName = {};   // normalised vessel name -> length in feet (from the fact list)
const lastClipAt = {};    // mmsi -> ts (debounce)

const anthropic = CFG.anthropicKey ? new Anthropic({ apiKey: CFG.anthropicKey }) : null;
const obs = new OBSWebSocket();
const membersOwnObs = CFG.members && CFG.membersObsUrl !== 'main' && CFG.membersObsUrl !== CFG.obsUrl;
const obsMembers = membersOwnObs ? new OBSWebSocket() : obs;
const membersDir = path.join(CFG.outDir, 'members');   // kept apart so the Shorts slots never pick a members video

// ── tiny helpers ─────────────────────────────────────────────────
// Everything it prints also goes to clip-poster-log.txt (next to this file's working folder), so it can be read
// later; over 5 MB at startup it moves to clip-poster-log.old.txt and a new one starts.
const LOG_FILE = path.join(process.cwd(), 'clip-poster-log.txt');
try { if (fs.statSync(LOG_FILE).size > 5e6) fs.renameSync(LOG_FILE, LOG_FILE.replace(/\.txt$/, '.old.txt')); } catch {}
const log = (...a) => {
  console.log(new Date().toLocaleTimeString(), ...a);
  const line = a.map(x => x instanceof Error ? (x.stack || x.message) : typeof x === 'object' ? JSON.stringify(x) : String(x)).join(' ');
  try { fs.appendFileSync(LOG_FILE, new Date().toLocaleString('en-US') + '  ' + line + '\n'); } catch {}
};
const normName = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// Maritime Identification Digits → flag (Great Lakes–relevant subset)
const MID = { '316':'🇨🇦', '366':'🇺🇸','367':'🇺🇸','368':'🇺🇸','369':'🇺🇸','338':'🇺🇸',
  '311':'🇧🇸','309':'🇧🇸','308':'🇧🇸','305':'🇦🇬','249':'🇲🇹','248':'🇲🇹','draft':'' };
const flagFromMmsi = m => MID[String(m).slice(0, 3)] || '';
// the same as words, for the name card (no emojis on video)
const COUNTRY = { '316': 'Canada', '366': 'United States', '367': 'United States', '368': 'United States', '369': 'United States',
  '338': 'United States', '311': 'Bahamas', '309': 'Bahamas', '308': 'Bahamas', '305': 'Antigua and Barbuda', '304': 'Antigua and Barbuda',
  '248': 'Malta', '249': 'Malta', '215': 'Malta', '229': 'Malta', '256': 'Malta', '244': 'Netherlands', '245': 'Netherlands',
  '246': 'Netherlands', '538': 'Marshall Islands', '636': 'Liberia', '209': 'Cyprus', '210': 'Cyprus', '212': 'Cyprus',
  '255': 'Portugal', '257': 'Norway', '258': 'Norway', '259': 'Norway', '211': 'Germany', '218': 'Germany', '230': 'Finland',
  '265': 'Sweden', '266': 'Sweden', '235': 'United Kingdom', '232': 'United Kingdom', '563': 'Singapore', '564': 'Singapore',
  '565': 'Singapore', '566': 'Singapore', '477': 'Hong Kong', '228': 'France', '247': 'Italy', '224': 'Spain', '225': 'Spain' };
const countryFromMmsi = m => COUNTRY[String(m).slice(0, 3)] || '';
function typeName(t) {
  if (t >= 70 && t <= 79) return 'Cargo freighter';
  if (t >= 80 && t <= 89) return 'Tanker';
  if (t === 31 || t === 32) return 'Tug and barge';
  if (t === 52) return 'Tug';
  if (t >= 60 && t <= 69) return 'Passenger ship';
  return '';
}
// the card under the video: gold tag, the ship's name, a details line and one fun fact (like the stream banner)
function nameCard({ mmsi, name, direction, fact }) {
  const info = staticInfo[mmsi] || {};
  const ft = lenFtByName[normName(name)] || (info.lengthM ? Math.round(info.lengthM * 3.28084) : 0);
  const dir = /east/i.test(direction || '') ? 'Eastbound' : /west/i.test(direction || '') ? 'Westbound' : '';
  const meta = [typeName(info.type), ft ? ft.toLocaleString('en-US') + ' ft' : '', countryFromMmsi(mmsi), dir].filter(Boolean).join(' · ');
  return { tag: 'UNDER THE MACKINAC BRIDGE', name: String(name).toUpperCase(), meta, fact: noEmoji(fact || '') };
}

async function loadFacts() {
  try {
    const r = await fetch(CFG.serverHttp + '/api/vessel-facts');
    const j = await r.json();
    const list = Array.isArray(j) ? j : (j.vessels || Object.values(j));
    factsByName = {};
    list.forEach(v => {
      if (!v || !v.name) return;
      factsByName[normName(v.name)] = v.facts || (v.fact ? [v.fact] : []);
      if (v.lengthFt) lenFtByName[normName(v.name)] = v.lengthFt;
    });
    log(`loaded facts for ${Object.keys(factsByName).length} vessels`);
  } catch (e) { log('could not load facts:', e.message); factsByName = {}; }
}
function pickFact(name) {
  const pool = (factsByName && factsByName[normName(name)]) || [];
  return pool.length ? pool[Math.floor(Math.random() * pool.length)] : '';
}

// ── sun height at the camera (degrees; below -0.833 = after sunset / before sunrise) ──
const CAMERA_SITE = { lat: 45.7871, lon: -84.7283 };
function sunAlt(ms, lat = CAMERA_SITE.lat, lon = CAMERA_SITE.lon) {
  const r = Math.PI / 180, d = ms / 864e5 + 2440587.5 - 2451545.0;   // days since J2000
  const g = (357.529 + 0.98560028 * d) * r, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * r, e = (23.439 - 0.00000036 * d) * r;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = ((18.697374558 + 24.06570982441908 * d) % 24 + 24) % 24;
  const ha = (gmst * 15 + lon) * r - ra, la = lat * r;
  return Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha)) / r;
}
// file names Kevin can read: "2026-12-14 08-04"
const localStamp = ms => { const t = new Date(ms), p = n => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}-${p(t.getMinutes())}`; };
const fileSafe = s => String(s).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').replace(/\s+/g, ' ').trim();
function freeName(dir, base, ext = '.mp4') {   // base.mp4, else base (2).mp4 ...
  for (let i = 1; ; i++) { const f = path.join(dir, base + (i > 1 ? ` (${i})` : '') + ext); if (!fs.existsSync(f)) return f; }
}
// a members video's file: new ones live in boatsDir, older ones may still be in clips/members
function videoPathOf(m) {
  for (const dir of [CFG.boatsDir, membersDir]) { const f = path.join(dir, m.video || ''); if (m.video && fs.existsSync(f)) return f; }
  return path.join(CFG.boatsDir, m.video || '');
}
// move OBS's raw replay (already cut) into boatsDir\raw
function moveRaw(file) {
  try {
    const rawDir = path.join(CFG.boatsDir, 'raw');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.renameSync(file, freeName(rawDir, path.basename(file, path.extname(file)), path.extname(file)));
  } catch (e) { log('  (could not move the raw replay into boats replay\\raw:', e.message + ')'); }
}

// ── who else is near the bridge (for "two ships in the frame") ───
const BRIDGE = { lat: 45.8117, lon: -84.7287 };
const nearLog = {};   // mmsi → [{ t, mi, sog }] while within 2 mi of the bridge, last 20 min
function milesFromBridge(lat, lon) {
  const dy = (lat - BRIDGE.lat) * 69.05, dx = (lon - BRIDGE.lon) * 69.05 * Math.cos(BRIDGE.lat * Math.PI / 180);
  return Math.hypot(dx, dy);
}
function notePosition(mmsi, lat, lon, sog) {
  const mi = milesFromBridge(lat, lon);
  if (mi > 2) return;
  const now = Date.now(), a = nearLog[mmsi] || (nearLog[mmsi] = []);
  a.push({ t: now, mi, sog });
  while (a.length && now - a[0].t > 20 * 60000) a.shift();
}
// other named, moving vessels within MEMBERS_OTHERS_MI of the bridge between from and to
function othersInFrame(mmsi, from, to) {
  return Object.keys(nearLog).filter(k => +k !== +mmsi).map(k => {
    const pts = nearLog[k].filter(p => p.t >= from && p.t <= to && p.mi <= CFG.membersOthersMi && p.sog >= 1.5);
    const info = staticInfo[k] || {};
    if (!pts.length || !info.name) return null;
    const ft = lenFtByName[normName(info.name)] || (info.lengthM ? Math.round(info.lengthM * 3.28084) : null);
    return { mmsi: +k, name: info.name, type: typeName(info.type) || 'vessel', lengthFt: ft, closestMi: +Math.min(...pts.map(p => p.mi)).toFixed(2) };
  }).filter(Boolean).sort((a, b) => a.closestMi - b.closestMi);
}

// ── server WebSocket (trigger + metadata) ────────────────────────
function connectServer() {
  const ws = new WebSocket(CFG.serverWs);
  ws.on('open', () => log('server WS connected'));
  ws.on('message', buf => {
    let m; try { m = JSON.parse(buf.toString()); } catch { return; }
    if (m.type === 'ship_data' && m.data) {
      const d = m.data, meta = d.MetaData || {};
      const mmsi = meta.MMSI;
      if (!mmsi) return;
      staticInfo[mmsi] = staticInfo[mmsi] || {};
      if (meta.ShipName) staticInfo[mmsi].name = meta.ShipName.trim();
      staticInfo[mmsi].flag = flagFromMmsi(mmsi);
      const sd = d.Message && d.Message.ShipStaticData;
      if (sd && sd.Dimension) staticInfo[mmsi].lengthM = (sd.Dimension.A || 0) + (sd.Dimension.B || 0);
      if (sd && sd.Type) staticInfo[mmsi].type = sd.Type;
      if (sd && sd.Destination && sd.Destination.trim()) staticInfo[mmsi].destination = sd.Destination.trim();
      if (sd && sd.MaximumStaticDraught) staticInfo[mmsi].draughtM = sd.MaximumStaticDraught;
      const pr = d.Message && d.Message.PositionReport;
      if (pr && typeof pr.Latitude === 'number' && typeof pr.Longitude === 'number') notePosition(mmsi, pr.Latitude, pr.Longitude, pr.Sog || 0);
    } else if (m.type === 'narrate' && m.data && m.data.mmsi) {
      narrationUrl[m.data.mmsi] = CFG.serverHttp + m.data.url;
      narrationHeardAt[m.data.mmsi] = Date.now();   // the narration starts playing on the stream about now
    } else if (m.type === 'bridge_passing' && m.data) {
      handlePassing(m.data).catch(e => log('passing error:', e.message));
    }
  });
  ws.on('close', () => { log('server WS closed, retrying in 3s'); setTimeout(connectServer, 3000); });
  ws.on('error', () => { try { ws.close(); } catch {} });
}

// ── OBS connection + replay buffer ───────────────────────────────
async function connectObs(o = obs, url = CFG.obsUrl, pass = CFG.obsPass, label = 'OBS') {
  try {
    await o.connect(url, pass || undefined);
    log(label + ' connected');
    try {
      const { outputActive } = await o.call('GetReplayBufferStatus');
      if (!outputActive) { await o.call('StartReplayBuffer'); log(label + ': started replay buffer'); }
    } catch (e) { log(label + ': replay buffer check failed (is it enabled in OBS?):', e.message); }
  } catch (e) {
    log(label + ' connect failed, retrying in 5s:', e.message);
    setTimeout(() => connectObs(o, url, pass, label), 5000);
  }
}
obs.on('ConnectionClosed', () => { log('OBS disconnected, reconnecting in 5s'); setTimeout(connectObs, 5000); });
const connectMembersObs = () => connectObs(obsMembers, CFG.membersObsUrl, CFG.membersObsPass, 'members OBS');
if (membersOwnObs) obsMembers.on('ConnectionClosed', () => { log('members OBS disconnected, reconnecting in 5s'); setTimeout(connectMembersObs, 5000); });

// one save at a time per OBS: two saves at once would both get the first file (two ships close together,
// or a ship's Short and the previous ship's members video). Resolves { file, at }: at = when the replay ends.
const saveQueue = new Map();
function saveReplay(o = obs) {
  const next = (saveQueue.get(o) || Promise.resolve()).catch(() => {}).then(() => new Promise((resolve, reject) => {
    const at = Date.now();
    const to = setTimeout(() => { o.off('ReplayBufferSaved', h); reject(new Error('replay save timed out')); }, 20000);
    const h = ({ savedReplayPath }) => { clearTimeout(to); o.off('ReplayBufferSaved', h); resolve({ file: savedReplayPath, at }); };
    o.on('ReplayBufferSaved', h);
    o.call('SaveReplayBuffer').catch(err => { clearTimeout(to); o.off('ReplayBufferSaved', h); reject(err); });
  }));
  saveQueue.set(o, next);
  return next;
}

// ── ffmpeg helpers ───────────────────────────────────────────────
function run(cmd, args, { low = false } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    if (low) try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}   // leave the live streams first in line
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(err) : reject(new Error(cmd + ' exited ' + code + '\n' + err.slice(-800))));
  });
}
// (brightness gate removed — it was unreliable; clips are now gated by time-of-day and you review each one)
// wrap text to ~n chars per line on word boundaries
function wrap(text, n) {
  const words = String(text).split(/\s+/); const lines = []; let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > n) { if (line) lines.push(line); line = w; }
    else line = (line + ' ' + w).trim();
  }
  if (line) lines.push(line);
  return lines.join('\n');
}
const escFilterPath = p => p.replace(/\\/g, '/').replace(/:/g, '\\:');

// length of a saved replay in seconds (null if ffprobe can't tell)
function probeSeconds(file) {
  return new Promise(resolve => {
    const p = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.on('error', () => resolve(null));
    p.on('close', () => { const s = parseFloat(out); resolve(isFinite(s) ? s : null); });
  });
}

// fromEnd: start the clip this many seconds before the END of the saved replay (used to begin a couple
// of seconds before the narration); otherwise CLIP_TRIM_START seconds in from the start
// The ship card drawn under the video (ffmpeg drawbox/drawtext, same colours as the stream banner).
// Returns { height, filters(x, y) } so render() can make room for it.
const CARD_W = 900, CARD_BOTTOM_LIMIT = 1560;    // narrower than the frame so the Shorts buttons on the right don't cover it,
                                                  // and above the Shorts title at the bottom of a phone
// maxH: the room under the video. The fun fact gets two lines, one, or none, whatever fits (a tall
// zoomed video leaves room for just the tag, the name and the details line).
function cardLayout(card, stamp, maxH = Infinity) {
  if (!card || !card.name) return null;
  const write = (key, text) => { const p = path.join(tmpDir, `${stamp}-${key}.txt`); fs.writeFileSync(p, text, 'utf8'); return escFilterPath(p); };
  const nameSize = Math.max(44, Math.min(72, Math.floor((CARD_W - 80) / (0.66 * Math.max(1, card.name.length)))));
  const metaSize = Math.max(24, Math.min(31, Math.floor((CARD_W - 80) / (0.5 * Math.max(1, (card.meta || '').length)))));
  const yName = 96, yMeta = yName + nameSize + 16, yFact = yMeta + (card.meta ? metaSize + 23 : 6);
  const all = card.fact ? wrap(card.fact, 44).split('\n') : [];
  let factLines = Math.min(2, all.length);
  while (factLines > 0 && yFact + factLines * 44 + 30 > maxH) factLines--;
  const fact = factLines ? all.slice(0, factLines).join('\n') + (all.length > factLines ? '...' : '') : '';
  const height = factLines ? yFact + factLines * 44 + 30 : yFact + (card.meta ? 4 : 20);
  const bold = escFilterPath(CFG.cardFont), reg = escFilterPath(CFG.cardFontReg);
  const files = { tag: write('tag', card.tag), name: write('name', card.name), meta: card.meta && write('meta', card.meta), fact: fact && write('fact', fact) };
  return {
    height,
    filters: (x, y) => [
      `drawbox=x=${x}:y=${y}:w=${CARD_W}:h=${height}:color=0x0B1420@0.88:t=fill`,
      `drawbox=x=${x}:y=${y}:w=${CARD_W}:h=6:color=0xF2C14E@1:t=fill`,
      `drawtext=fontfile='${bold}':textfile='${files.tag}':fontsize=30:fontcolor=0x1B1405:box=1:boxcolor=0xF2C14E@1:boxborderw=12:x=${x + 44}:y=${y + 36}`,
      `drawtext=fontfile='${bold}':textfile='${files.name}':fontsize=${nameSize}:fontcolor=white:x=${x + 38}:y=${y + yName}`,
      files.meta && `drawtext=fontfile='${reg}':textfile='${files.meta}':fontsize=${metaSize}:fontcolor=0xC9D6E3:x=${x + 40}:y=${y + yMeta}`,
      files.fact && `drawbox=x=${x + 42}:y=${y + yFact + 12}:w=12:h=12:color=0xF2C14E@1:t=fill`,
      files.fact && `drawtext=fontfile='${reg}':textfile='${files.fact}':fontsize=32:fontcolor=0xCFE3F2:line_spacing=10:x=${x + 70}:y=${y + yFact}`,
    ].filter(Boolean).join(',')
  };
}

async function render({ srcVideo, outPath, style, zoom, panX, fromEnd, card }) {
  // vertical 9:16, keeping the FULL buffer and its ORIGINAL audio (stream audio already carries the
  // live narration at the right moment). Two looks: 'pad' = blur-pad (nothing cropped); 'fill' =
  // crop the 16:9 to fill the whole 9:16 (bigger subject, but the far sides are cut).
  // With a ship card, the video sits higher so the card fits under it (above the phone's Shorts buttons).
  const st = style || CFG.clipStyle;
  let lay = null;
  const place = (fgH) => {                         // top of the video, and of the card under it
    if (!lay) return { top: Math.round((1920 - fgH) / 2) };
    const top = Math.max(250, Math.min(Math.round((1920 - fgH) / 2), CARD_BOTTOM_LIMIT - 30 - lay.height - fgH));
    return { top, cardY: top + fgH + 30 };
  };
  const bg = `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:4,eq=brightness=-0.05[bg]`;
  let fgChain, fgH, fgW = 1080;
  if (st === 'zoom' || st === 'fill') {
    // Zoom in on a BLURRED background (never black): scale the video up by `zoom`, crop the width to
    // the frame. Higher zoom = bigger subject + more side crop; lower = more of the scene + more blur.
    const zm = Math.max(1, +(zoom ?? CFG.clipZoom) || 1);
    const fw = Math.round(1080 * zm / 2) * 2;
    const pan = +(panX ?? CFG.clipPanX) || 0;
    const cx = Math.max(0, Math.min(fw - 1080, Math.round((fw - 1080) / 2 - pan)));   // + pan = picture moves right
    fgChain = `[0:v]scale=${fw}:-2,crop=1080:ih:${cx}:0[fg]`;
    fgH = Math.round(fw * 9 / 16 / 2) * 2;
  } else {
    fgW = Math.round(1080 * CFG.fgWidthPct / 2) * 2;   // inset so phone (Shorts) side-crop eats the margin, not the boat
    fgChain = `[0:v]scale=${fgW}:-2[fg]`;
    fgH = Math.round(fgW * 9 / 16 / 2) * 2;
  }
  if (CFG.nameCard) lay = cardLayout(card, path.basename(outPath, '.mp4'), CARD_BOTTOM_LIMIT - 30 - 250 - fgH);
  const p = place(fgH);
  const vf = [bg, fgChain,
    lay ? `[bg][fg]overlay=(W-w)/2:${p.top}[base];[base]${lay.filters(Math.max(40, Math.round((1080 - fgW) / 2)), p.cardY)}[v]`
        : `[bg][fg]overlay=(W-w)/2:${p.top}[v]`].join(';');
  const seek = fromEnd ? ['-sseof', '-' + fromEnd.toFixed(2)] : ['-ss', String(CFG.trimStart)];
  const args = ['-y', ...seek, '-i', srcVideo, '-filter_complex', vf, '-map', '[v]', '-map', '0:a?',
    '-r', '30', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', outPath];
  await run('ffmpeg', args);
}

// ── Haiku-written title + description ────────────────────────────
const noEmoji = s => String(s || '').replace(/[\p{Extended_Pictographic}️‍]/gu, '').replace(/[ \t]{2,}/g, ' ').trim();
async function writeTitle({ name, fact, flag, lengthM }) {
  const cta = CFG.liveUrl ? `\n\nJoin our 24/7 livestream to watch the Mackinac Bridge and passing freighters live: ${CFG.liveUrl}` : '';
  let out = {
    title: `${name} passes under the Mackinac Bridge #Shorts`,
    description: `${name} crossing the Straits of Mackinac.${fact ? ' ' + fact : ''}\n\n#Shorts #GreatLakes #MackinacBridge #ships #freighter`
  };
  if (anthropic) {
    try {
      const sys = 'You write short, punchy YouTube Shorts metadata for a live Great Lakes ship-cam. ' +
        'Return STRICT JSON {"title": "...", "description": "..."} and nothing else. ' +
        'Do NOT use any emojis anywhere. ' +
        'Title: <=90 chars, a scroll-stopping hook plus the ship name, end with #Shorts. ' +
        'Description: 1-2 lively sentences using the fact, then 4-6 relevant hashtags on a new line. No clickbait lies.';
      const facts = [`Ship: ${name}`, lengthM ? `Length: ~${Math.round(lengthM)} m` : '', flag ? `Flag: ${flag}` : '',
        fact ? `Fun fact: ${fact}` : ''].filter(Boolean).join('\n');
      const msg = await anthropic.messages.create({
        model: 'claude-haiku-4-5', max_tokens: 400,
        messages: [{ role: 'user', content: sys + '\n\n' + facts }]
      });
      const text = (msg.content.find(c => c.type === 'text') || {}).text || '';
      const j = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
      out = { title: j.title || out.title, description: j.description || out.description };
    } catch (e) { log('Haiku title failed, using fallback:', e.message); }
  }
  return { title: noEmoji(out.title), description: noEmoji(out.description) + cta };
}

// ── the pipeline for one passing ─────────────────────────────────
async function handlePassing(data) {
  const mmsi = data.mmsi;
  const now = Date.now();
  if (lastClipAt[mmsi] && now - lastClipAt[mmsi] < 90000) return; // debounce
  lastClipAt[mmsi] = now;

  const info = staticInfo[mmsi] || {};
  const name = (data.name || info.name || 'Unknown Vessel').trim();

  // No night passes (sunset to sunrise at the camera): nothing is recorded or posted for them.
  const sun = sunAlt(now);
  if (!TEST_MODE && CFG.skipNight && sun <= CFG.nightSunDeg) {
    return log(`  🌙 ${name}: night pass (sun ${sun.toFixed(1)}°) — no video`);
  }
  log(`🚢 passing: ${name} (${mmsi}) — clipping in ${CFG.saveDelayMs / 1000}s`);
  if (CFG.members) {   // runs on its own: a failed Short doesn't stop the members video
    log(`  members full pass: saving in ${CFG.membersAfter}s`);
    setTimeout(() => makeMembersVideo({ mmsi, name, direction: data.direction, passingAt: now })
      .catch(e => log(`  ✗ members video (${name}) failed:`, e.message)), CFG.membersAfter * 1000);
  }
  if (!CFG.shorts) return;   // SHORTS=0: members video only

  await new Promise(r => setTimeout(r, CFG.saveDelayMs)); // let the crossing settle near clip end

  let saved, savedAt;                               // savedAt = when the replay ends
  try { ({ file: saved, at: savedAt } = await saveReplay()); } catch (e) { return log('  replay save failed:', e.message); }
  log('  saved replay:', saved);

  // start the clip NARRATION_LEAD_S seconds before the narration began (if it played for this ship)
  let fromEnd = null;
  const heard = narrationHeardAt[mmsi];
  if (heard && savedAt - heard < 150000) {
    fromEnd = (savedAt - heard) / 1000 + CFG.narrationLead;
    const len = await probeSeconds(saved);
    if (len && fromEnd > len) {
      log(`  ⚠ the replay is only ${len.toFixed(0)}s but the narration started ${(fromEnd - CFG.narrationLead).toFixed(0)}s ago: ` +
          `raise OBS Settings > Output > Replay Buffer > Maximum Replay Time to at least ${Math.ceil(fromEnd + 10)}s. Using the whole replay.`);
      fromEnd = null;
    } else {
      log(`  clip starts ${CFG.narrationLead}s before the narration (${fromEnd.toFixed(1)}s before the end)`);
    }
  } else {
    // no narration for this ship (paused, or too fast to catch): the last CLIP_SECONDS, ending at the same spot
    fromEnd = CFG.clipSeconds;
    log(`  no narration for this ship: clip is the last ${CFG.clipSeconds}s`);
  }

  const fact = pickFact(name);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safe = normName(name).slice(0, 24) || 'vessel';
  const outPath = path.join(CFG.outDir, `${stamp}_${safe}.mp4`);

  try {
    await render({ srcVideo: saved, outPath, fromEnd,        // audio comes from the raw capture (already has narration)
                   card: nameCard({ mmsi, name, direction: data.direction, fact }) });
  } catch (e) { return log('  ✗ render failed:', e.message); }

  const meta = await writeTitle({ name, fact, flag: info.flag, lengthM: info.lengthM });
  const score = info.lengthM ? Math.min(info.lengthM / 10, 100) : 20; // bigger vessel = higher priority
  const metaOut = { mmsi, name, fact, flag: info.flag || '', lengthM: info.lengthM || null,
    score, ...meta, video: path.basename(outPath),
    createdAt: new Date().toISOString(), posted: false };
  fs.writeFileSync(outPath.replace(/\.mp4$/, '.json'), JSON.stringify(metaOut, null, 2));
  log(`  ✅ clip ready: ${outPath}`);
  log(`     title: ${meta.title}`);

  if (CFG.postEach && youtube) {   // upload every clip immediately (private) — you publish the good ones
    try {
      const id = await uploadClip(outPath, metaOut);
      Object.assign(metaOut, { posted: true, youtubeId: id, postedAt: new Date().toISOString() });
      fs.writeFileSync(outPath.replace(/\.mp4$/, '.json'), JSON.stringify(metaOut, null, 2));
      log(`  ✅ uploaded (${CFG.ytPrivacy}): https://youtu.be/${id}`);
    } catch (e) { log('  ✗ upload failed:', e.message); }
  }
}

// ── members-only full pass (16:9) ────────────────────────────────
// Saved MEMBERS_AFTER_S after the crossing, cut to MEMBERS_BEFORE_S + MEMBERS_AFTER_S, copied as-is (no
// re-encode: full stream quality, no CPU), uploaded PRIVATE. You switch each to "Members only" in YouTube Studio.
async function makeMembersVideo({ mmsi, name, direction, passingAt }) {
  let saved, savedAt;
  try { ({ file: saved, at: savedAt } = await saveReplay(obsMembers)); } catch (e) { return log(`  ✗ members replay save (${name}) failed:`, e.message); }
  let fromEnd = (savedAt - passingAt) / 1000 + CFG.membersBefore;
  const len = await probeSeconds(saved);
  if (len && fromEnd > len) {
    log(`  ⚠ members: the replay is only ${len.toFixed(0)}s but the full pass needs ${fromEnd.toFixed(0)}s: raise ` +
        `OBS Settings > Output > Replay Buffer > Maximum Replay Time to at least ${Math.ceil(fromEnd + 15)}s. Using the whole replay.`);
    fromEnd = len;
  }
  fs.mkdirSync(membersDir, { recursive: true });
  fs.mkdirSync(CFG.boatsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const metaPath = path.join(membersDir, `${stamp}_${normName(name).slice(0, 24) || 'vessel'}_full.json`);   // state stays here
  const dirWord = /east/i.test(direction || '') ? ' eastbound' : /west/i.test(direction || '') ? ' westbound' : '';
  const outPath = freeName(CFG.boatsDir, fileSafe(`Full pass ${localStamp(passingAt)} ${name}${dirWord}`));   // the video: Videos\boats replay
  const cut = ['-y', '-sseof', '-' + fromEnd.toFixed(2)];
  const copyArgs = [...cut, '-i', saved, '-map', '0:v:0', '-map', '0:a?',
    '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', outPath];
  if (CFG.membersBadge === 'remove' || CFG.membersBadge === 'replay') {
    try { await coverBadge(cut, saved, outPath); }
    catch (e) {
      log('  ⚠ members: covering the LIVE badge failed, keeping it this time:', e.message.slice(-400));
      await run('ffmpeg', copyArgs);
    }
  } else await run('ffmpeg', copyArgs);
  moveRaw(saved);   // this save was made for the members video only (a Short makes its own)

  const others = othersInFrame(mmsi, passingAt - CFG.membersBefore * 1000, passingAt + CFG.membersAfter * 1000);
  const { title, description } = await writeMembersMeta({ mmsi, name, direction, passingAt, others });
  const meta = { kind: 'members', mmsi, name, direction: direction || '', video: path.basename(outPath), title, description,
    others: others.map(o => o.name), createdAt: new Date().toISOString(), posted: false };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  log(`  ✅ members full pass ready (${len ? Math.min(len, fromEnd).toFixed(0) : '?'}s): ${outPath}`);
  sweepMembers();
}

// The red LIVE badge is in the Axis OBS picture itself, so it's covered here: blurred away from the surrounding
// sky (MEMBERS_LIVE_BADGE=remove) or replaced by a REPLAY badge in the same style (=replay). That needs a
// re-encode: NVENC HEVC at about the stream's quality, below-normal priority so the live streams sharing the GPU
// come first. Try it on any recording with:  node clip-poster.js --badge-test <video>
function badgeGraph() {
  const [bx, by, bw, bh] = CFG.membersBadgeBox;
  if (CFG.membersBadge === 'remove') return `[0:v]delogo=x=${bx}:y=${by}:w=${bw}:h=${bh}[v]`;
  // red (229,57,53) rounded box, white dot, bold white text
  const R = Math.round(bh * 0.2), cx = Math.round(bh * 0.38), cy = Math.round(bh / 2), dr = Math.round(bh * 0.12);
  const dot = `lt(hypot(X-${cx},Y-${cy}),${dr})`;
  const corner = `gt(hypot(max(max(0,${R}-X),X-(W-1-${R})),max(max(0,${R}-Y),Y-(H-1-${R}))),${R})`;
  const tx = Math.round(bh * 0.66);   // the text starts right of the dot
  return `color=c=black:s=${bw}x${bh}:r=30,format=rgba,` +
    `geq=r='if(${dot},255,229)':g='if(${dot},255,57)':b='if(${dot},255,53)':a='if(${corner},0,255)'[badge];` +
    `[0:v][badge]overlay=${bx}:${by}:shortest=1,` +
    `drawtext=fontfile='${escFilterPath(CFG.cardFont)}':text='REPLAY':fontsize=${Math.round(bh * 0.52)}:fontcolor=white:` +
    `x=${bx + tx}+(${bw - tx - Math.round(bh * 0.2)}-text_w)/2:y=${by}+(${bh}-text_h)/2[v]`;
}
// Encoders tried in MEMBERS_ENCODER order; the first that works is remembered. hevc_qsv = the Intel iGPU (idle on the
// streaming PC: the live streams use NVENC), hevc_nvenc needs an NVIDIA driver new enough for this ffmpeg, libx264
// runs on the CPU (4 threads, below normal priority) as the last resort.
const ENCODER_ARGS = {
  hevc_qsv:   ['-c:v', 'hevc_qsv', '-preset', 'medium', '-global_quality', '22', '-tag:v', 'hvc1'],
  hevc_nvenc: ['-c:v', 'hevc_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '23', '-b:v', '11M', '-maxrate', '16M', '-bufsize', '22M', '-tag:v', 'hvc1'],
  libx264:    ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-threads', '4', '-pix_fmt', 'yuv420p']
};
let goodEncoder = null;
async function coverBadge(inputOpts, src, outPath, extra = []) {
  const list = (process.env.MEMBERS_ENCODER || 'hevc_qsv,hevc_nvenc,libx264').split(',').map(s => s.trim()).filter(e => ENCODER_ARGS[e]);
  const order = goodEncoder ? [goodEncoder, ...list.filter(e => e !== goodEncoder)] : list;
  let lastErr = new Error('no usable encoder in MEMBERS_ENCODER');
  for (const enc of order) {
    try {
      await run('ffmpeg', [...inputOpts, '-i', src, '-filter_complex', badgeGraph(), '-map', '[v]', '-map', '0:a?',
        ...ENCODER_ARGS[enc], '-c:a', 'copy', ...extra, '-movflags', '+faststart', outPath], { low: true });
      if (goodEncoder !== enc) log(`  members: encoding with ${enc}`);
      goodEncoder = enc;
      return;
    } catch (e) {
      lastErr = e;
      log(`  members: encoder ${enc} didn't work${order.indexOf(enc) < order.length - 1 ? ', trying the next one' : ''}:`, e.message.slice(-200).replace(/\s+/g, ' '));
    }
  }
  throw lastErr;
}

// ── members title + description: researched, never repeated ─────
// The first time a ship gets a members video, Claude researches it on the web (builder, owner, history, records,
// fun facts) and the verified facts are saved in clips/members/research.json; later passes of the same ship reuse
// them without searching again (cheaper) and must pick a different angle. clips/members/history.json keeps every
// title and description so none repeats. The links and the pass details are added by the code (always correct).
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const tagText = (t, tag) => { const m = String(t).match(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>')); return m ? m[1].trim() : ''; };
const plainText = s => noEmoji(String(s || '').replace(/\*\*|__|`/g, '').replace(/^#+\s*/gm, '').replace(/\n{3,}/g, '\n\n')).trim();
// kind 'macki' = an older 2-minute Freighter Cam clip (Macki the bear tells viewers about the ship as it comes up to
// the bridge), from the backfill; mmsi may be unknown there (research is then found by name), weather from the tracker.
async function writeMembersMeta({ mmsi, name, direction, passingAt, others, kind = 'members', weather = null }) {
  const macki = kind === 'macki';
  const when = new Date(passingAt);
  const day = when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const time = when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const dirWord = /east/i.test(direction || '') ? 'eastbound' : /west/i.test(direction || '') ? 'westbound' : '';
  const info = staticInfo[mmsi] || {};
  const lenFt = lenFtByName[normName(name)] || (info.lengthM ? Math.round(info.lengthM * 3.28084) : null);
  const ourFacts = (factsByName && factsByName[normName(name)]) || [];
  const histFile = path.join(membersDir, 'history.json'), resFile = path.join(membersDir, 'research.json');
  const history = readJson(histFile, []), research = readJson(resFile, {});
  const mine = history.filter(h => (mmsi && +h.mmsi === +mmsi) || normName(h.name) === normName(name));
  const resKey = mmsi || 'name:' + normName(name);
  const fresh = r => r && Date.now() - new Date(r.at).getTime() < 120 * 864e5;
  const known = fresh(research[resKey]) ? research[resKey]
    : Object.values(research).find(r => fresh(r) && normName(r.name) === normName(name)) || null;
  const commercial = others.filter(o => /freighter|tanker|tug/i.test(o.type) || (o.lengthFt || 0) >= 200);

  const footer = '\n\n----------\n' +
    (macki ? `${name} came up to the Mackinac Bridge${dirWord ? ' ' + dirWord : ''} on ${day} at ${time} Eastern, with Macki telling viewers about her`
           : `${name} passed under the Mackinac Bridge${dirWord ? ' ' + dirWord : ''} on ${day} at ${time} Eastern`) +
    (others.length ? `, with ${others.map(o => o.name).join(' and ')} nearby.` : '.') +
    `\n\nFilmed live from the Riviera Motel in Mackinaw City, Michigan, next to the Mackinac Bridge. Stay with us: ${CFG.motelUrl}` +
    `\nTrack every ship near the bridge live: ${CFG.shipsUrl}` +
    (CFG.liveUrl ? `\nWatch the bridge live, 24/7: ${CFG.liveUrl}` : '') +
    '\n\nThank you for being a member! Your support keeps the bridge cam running all year.';
  const fallbackFact = noEmoji(pickFact(name));
  let title = macki ? `${name} with Macki at the Mackinac Bridge, ${day}`
    : `${name}${commercial.length ? ' and ' + commercial[0].name : ''}: full pass under the Mackinac Bridge, ${day}`;
  let body = (macki ? `${name}${dirWord ? ' ' + dirWord : ''} comes up to the Mackinac Bridge while Macki tells viewers about her.`
    : `The whole pass, start to finish: ${name}${dirWord ? ' ' + dirWord : ''} under the Mackinac Bridge.`) + (fallbackFact ? '\n\n' + fallbackFact : '');

  if (anthropic && (mmsi || macki)) {   // mmsi 0 = npm run test-clip: no research for a fake ship
    try {
      const system =
        (macki
          ? 'You write the YouTube title and description for a members-only video: a 2-minute clip from the Freighter Cam, the ship-following ' +
            'camera at the Riviera Motel in Mackinaw City, Michigan, as a ship comes up to the Mackinac Bridge while Macki, the stream\'s ' +
            'cartoon bear, appears on screen and tells viewers about the ship. '
          : 'You write the YouTube title and description for a members-only video: the full 6-minute pass of a ship under the Mackinac Bridge, ' +
            'filmed by a ship-following camera at the Riviera Motel in Mackinaw City, Michigan. ') +
        'Spell the city "Mackinaw City" and the bridge "Mackinac Bridge".\n' +
        (known ? 'Verified research on this ship is given below; write from it and the other facts given. Do not search.\n'
               : 'First research the ship with web search: builder and year built, owner/operator, length and capacity, the cargo it usually carries, ' +
                 'home port, former names, history (records, incidents, notable voyages, namesake) and fun facts. Prefer the operator, ' +
                 'boatnerd.com, Great Lakes Vessel Online, Wikipedia and news sources.\n') +
        'Only state facts that come from your sources or from the facts given. If you cannot confirm something, leave it out. Never guess.\n' +
        'Reply in exactly this format and nothing else:\n<title>...</title>\n<description>...</description>' +
        (known ? '' : '\n<research>a compact fact sheet of everything you verified about the ship, one fact per line, each with its source site</research>') +
        '\nTitle: at most 85 characters, no emojis, no hashtags. Name the ship' + (commercial.length ? ' and the other ship in the frame' : '') +
        '. Make it specific to this pass and different from every earlier title listed.\n' +
        'Description: plain text for YouTube (no markdown, no asterisks, no headings, no links, no hashtags), ' +
        (macki ? '900 to 2,000' : '1,200 to 2,500') + ' characters in short paragraphs. Open with what members see in this ' +
        (macki ? 'clip (the ship coming up to the bridge, direction, time of day, the weather if given, Macki telling the story; do not ' +
                 'invent what Macki says or what is on screen beyond that)'
               : 'pass (direction, time of day' + (others.length ? ', the other ships nearby' : '') + ')') +
        ', then the ship: what it is, who built and runs it, what it carries, its history, and two or three fun facts. ' +
        'Use a different opening, angle and set of facts from the earlier descriptions listed for this ship. The links and pass details are added after it.';
      const facts = [
        `Ship: ${name}${mmsi ? ` (MMSI ${mmsi})` : ''}`, mmsi && countryFromMmsi(mmsi) ? `Flag: ${countryFromMmsi(mmsi)}` : '',
        typeName(info.type) ? `AIS type: ${typeName(info.type)}` : '', lenFt ? `Length: about ${lenFt.toLocaleString('en-US')} ft` : '',
        info.destination ? `AIS destination: ${info.destination}` : '', info.draughtM ? `AIS draught: ${info.draughtM} m` : '',
        `This ${macki ? 'clip' : 'pass'}: ${dirWord || 'direction unknown'}, ${day} at ${time} Eastern`,
        weather && weather.desc ? `Weather at the bridge then: ${weather.desc}${weather.tempF != null ? ', ' + weather.tempF + ' F' : ''}` +
          `${weather.windMph != null ? ', wind ' + weather.windMph + ' mph' : ''}${weather.gustMph ? ' gusting ' + weather.gustMph : ''}` : '',
        macki ? '' : others.length ? 'Other vessels near the bridge during the video: ' + others.map(o => `${o.name} (${o.type}${o.lengthFt ? ', ' + o.lengthFt + ' ft' : ''}, closest ${o.closestMi} mi from the bridge)`).join('; ') : 'No other ships near the bridge during the video.',
        ourFacts.length ? 'Facts from our own ship list:\n- ' + ourFacts.join('\n- ') : '',
        known ? 'Verified research (from an earlier pass):\n' + known.notes : '',
        mine.length ? 'Earlier titles for this ship (do not repeat):\n- ' + mine.map(h => h.title).join('\n- ') : '',
        mine.length ? 'Openings of earlier descriptions for this ship (use a different angle):\n- ' + mine.slice(-5).map(h => h.opening).join('\n- ') : '',
        'Recent titles for other ships (do not copy their wording):\n- ' + history.slice(-15).map(h => h.title).join('\n- ')
      ].filter(Boolean).join('\n\n');
      const req = { model: CFG.membersModel, max_tokens: 16000, system, output_config: { effort: 'medium' }, fallbacks: 'default',
        tools: known ? undefined : [{ type: 'web_search_20260209', name: 'web_search', max_uses: 6 }] };
      const messages = [{ role: 'user', content: facts }];
      let res;
      for (let i = 0; i < 5; i++) {
        res = await anthropic.messages.create({ ...req, messages }, { headers: { 'anthropic-beta': 'server-side-fallback-2026-07-01' } });
        if (res.stop_reason !== 'pause_turn') break;
        messages.push({ role: 'assistant', content: res.content });   // server tool still working: let it continue
      }
      if (res.stop_reason === 'refusal') throw new Error('the model declined');
      const text = res.content.filter(c => c.type === 'text').map(c => c.text).join('');
      const t = plainText(tagText(text, 'title')), d = plainText(tagText(text, 'description'));
      if (!t || d.length < 200) throw new Error('no usable title/description in the reply');
      title = t; body = d;
      const notes = tagText(text, 'research');
      if (!known && notes) { research[resKey] = { name, at: new Date().toISOString(), notes }; fs.writeFileSync(resFile, JSON.stringify(research, null, 2)); }
      log(`  members: wrote the title and description${known ? ' (saved research)' : ' (web research)'}`);
    } catch (e) { log('  members: AI title/description failed, using the plain one:', e.message); }
  }
  // never the same title twice
  const used = new Set(history.map(h => String(h.title).toLowerCase()));
  title = noEmoji(title).slice(0, 100);
  for (const extra of [`, ${day}`, `, ${day} ${time}`]) {
    if (!used.has(title.toLowerCase())) break;
    title = (title.slice(0, 100 - extra.length) + extra);
  }
  history.push({ mmsi, name, kind, at: new Date(passingAt).toISOString(), title, opening: body.slice(0, 300) });
  fs.writeFileSync(histFile, JSON.stringify(history.slice(-1000), null, 2));
  return { title, description: (body + footer).slice(0, 4900) };
}

// Uploads every members video not uploaded yet, oldest first. Runs after each new one and every 30 min, so
// one that failed (YouTube's daily upload quota, no internet) goes up on a later try. Also deletes local
// copies MEMBERS_KEEP_DAYS after they uploaded (each is a few hundred MB).
let membersBusy = false;
async function sweepMembers() {
  if (membersBusy || !youtube || !fs.existsSync(membersDir)) return;
  membersBusy = true;
  try {
    const items = [];
    for (const f of fs.readdirSync(membersDir)) {
      if (!f.endsWith('.json')) continue;
      const file = path.join(membersDir, f);
      let m; try { m = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
      const video = videoPathOf(m);
      if (m.posted) {
        if (CFG.membersKeepDays > 0 && m.postedAt && Date.now() - new Date(m.postedAt).getTime() > CFG.membersKeepDays * 864e5 && fs.existsSync(video)) {
          try { fs.unlinkSync(video); log(`  members: deleted the local copy of ${m.name} (uploaded ${CFG.membersKeepDays}+ days ago)`); } catch {}
        }
      } else if (m.uploadingAt && Date.now() - new Date(m.uploadingAt).getTime() < 3 * 3600e3) {
        // an upload started less than 3 h ago (maybe by a clip poster that was restarted mid-upload): don't send it twice
      } else if (m.video && fs.existsSync(video)) items.push({ file, video, m });
    }
    items.sort((a, b) => String(a.m.createdAt).localeCompare(String(b.m.createdAt)));
    for (const { file, video, m } of items) {
      log(`  members: uploading ${m.name} (${(fs.statSync(video).size / 1e6).toFixed(0)} MB)…`);
      m.uploadingAt = new Date().toISOString();
      fs.writeFileSync(file, JSON.stringify(m, null, 2));
      try {
        const id = await uploadClip(video, m, { privacy: 'private', playlist: CFG.membersPlaylist,
          tags: ['MackinacBridge', 'GreatLakes', 'freighter', 'ships', 'members'] });
        Object.assign(m, { posted: true, youtubeId: id, postedAt: new Date().toISOString() });
        delete m.uploadingAt;
        fs.writeFileSync(file, JSON.stringify(m, null, 2));
        log(`  ✅ members video uploaded (private): https://youtu.be/${id} → in YouTube Studio set Visibility to "Members only"`);
      } catch (e) {
        delete m.uploadingAt;   // it failed here (not a restart): the next sweep may try again
        fs.writeFileSync(file, JSON.stringify(m, null, 2));
        const quota = /quota/i.test(e.message || '') || (e.errors || []).some(x => /quota|uploadLimit/i.test(x.reason || ''));
        log(quota ? '  members: YouTube daily upload limit reached, trying again in 30 min' : `  ✗ members upload failed (trying again in 30 min): ${e.message}`);
        break;
      }
    }
  } finally { membersBusy = false; }
}

// ── backfill: the older Freighter Cam clips for the members gallery (Kevin, Dec 14 2026) ──
// "Freighter Cam <date> <HH-MM> <SHIP>.mp4" in boatsDir (2-min clips the follower saved each time Macki talked about a
// ship, Oct 29 - Dec 13 2026). State in clips/members/backfill.json, one entry per file: night (sun down at the clip,
// never uploaded), queued, ready (REPLAY badge + title/description done), done (youtubeId), failed (3 tries) or
// missing. Uploads run oldest first, only in BACKFILL_HOURS, and stop on YouTube's daily limit until the next night.
const backfillFile = path.join(membersDir, 'backfill.json');
const MACKI_CLIP = /^Freighter Cam (\d{4})-(\d\d)-(\d\d) (\d\d)-(\d\d) (.+)\.mp4$/;
let backfillPausedUntil = 0;
function inBackfillHours(h = new Date().getHours()) {
  const [a, b] = CFG.backfillHours;
  return a <= b ? h >= a && h < b : h >= a || h < b;
}
function backfillScan() {
  const st = readJson(backfillFile, {});
  if (!fs.existsSync(CFG.boatsDir)) return st;
  let added = 0;
  for (const f of fs.readdirSync(CFG.boatsDir)) {
    const m = f.match(MACKI_CLIP);
    if (!m || st[f]) continue;
    const clipMs = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
    const sun = sunAlt(clipMs + 60000);   // the ship reaches the bridge about a minute into the clip
    st[f] = { status: sun <= CFG.nightSunDeg ? 'night' : 'queued', name: m[6].trim(), clipAt: new Date(clipMs).toISOString(), sun: +sun.toFixed(1) };
    added++;
  }
  if (added) fs.writeFileSync(backfillFile, JSON.stringify(st, null, 2));
  return st;
}
// the tracker's record of this pass (direction, time, weather), matched by name within 20 min of the clip
async function trackerPass(name, clipMs) {
  try {
    const r = await fetch(`${CFG.serverHttp}/api/passages?ship=${encodeURIComponent(name)}`);
    const j = await r.json();
    let best = null;
    for (const p of j.passes || []) {
      const dt = Math.abs(p.at - (clipMs + 60000));
      if (dt < 20 * 60000 && (!best || dt < best.dt)) best = { ...p, dt };
    }
    return best;
  } catch { return null; }
}
async function prepareBackfill(f, it) {
  const video = path.join(CFG.boatsDir, f);
  const clipMs = Date.parse(it.clipAt);
  if (!it.badge) {   // the red REPLAY badge over the Axis LIVE badge: re-encode, check the length, then replace the file
    const tmp = video.replace(/\.mp4$/, '.replay-tmp.mp4');
    const len0 = await probeSeconds(video);
    try {
      await coverBadge(['-y'], video, tmp);
      const len1 = await probeSeconds(tmp);
      if (!len1 || (len0 && Math.abs(len0 - len1) > 1.5)) throw new Error(`badge copy is ${len1}s, the clip ${len0}s`);
      fs.renameSync(tmp, video);
    } finally { try { fs.unlinkSync(tmp); } catch {} }
    it.badge = true;
  }
  const pass = await trackerPass(it.name, clipMs);
  const research = readJson(path.join(membersDir, 'research.json'), {});
  const known = Object.entries(research).find(([k, r]) => /^\d+$/.test(k) && normName(r.name) === normName(it.name));
  const { title, description } = await writeMembersMeta({ mmsi: known ? +known[0] : 0, name: it.name,
    direction: pass ? pass.direction : '', passingAt: pass ? pass.at : clipMs + 60000, others: [], kind: 'macki',
    weather: pass ? pass.weather : null });
  Object.assign(it, { status: 'ready', title, description, direction: pass ? pass.direction : '', passingAt: pass ? new Date(pass.at).toISOString() : null });
}
async function backfillTick({ force = false, upload = true, only = null } = {}) {
  if (!CFG.backfill || membersBusy || (upload && !youtube)) return;
  if (!force && (!inBackfillHours() || Date.now() < backfillPausedUntil)) return;
  const st = backfillScan();
  const save = () => fs.writeFileSync(backfillFile, JSON.stringify(st, null, 2));
  const queue = Object.keys(st).filter(f => (st[f].status === 'queued' || st[f].status === 'ready') && (!only || f === only))
    .sort((a, b) => String(st[a].clipAt).localeCompare(String(st[b].clipAt)));
  if (!queue.length) return;
  membersBusy = true;
  try {
    for (const f of queue) {
      if (!force && !inBackfillHours()) break;
      const it = st[f], video = path.join(CFG.boatsDir, f);
      if (!fs.existsSync(video)) { it.status = 'missing'; save(); continue; }
      if (it.uploadingAt && Date.now() - Date.parse(it.uploadingAt) < 3 * 3600e3) continue;   // a restart mid-upload: not twice
      try {
        if (it.status === 'queued') { log(`  backfill: preparing ${f}`); await prepareBackfill(f, it); save(); }
      } catch (e) {
        it.fails = (it.fails || 0) + 1;
        if (it.fails >= 3) it.status = 'failed';
        save();
        log(`  ✗ backfill: ${f} could not be prepared (try ${it.fails}):`, (e.message || '').slice(-300));
        continue;
      }
      if (!upload) continue;
      log(`  backfill: uploading ${it.name} (${(fs.statSync(video).size / 1e6).toFixed(0)} MB)…`);
      it.uploadingAt = new Date().toISOString(); save();
      try {
        const id = await uploadClip(video, it, { privacy: 'private', playlist: CFG.membersPlaylist,
          tags: ['MackinacBridge', 'GreatLakes', 'freighter', 'ships', 'members', 'Macki'] });
        Object.assign(it, { status: 'done', youtubeId: id, postedAt: new Date().toISOString() });
        delete it.uploadingAt; save();
        const left = Object.values(st).filter(x => x.status === 'queued' || x.status === 'ready').length;
        log(`  ✅ backfill uploaded (private): https://youtu.be/${id} ${it.name}, ${left} to go → set it to "Members only" in YouTube Studio`);
      } catch (e) {
        delete it.uploadingAt; save();
        const quota = /quota|limit/i.test(e.message || '') || (e.errors || []).some(x => /quota|uploadLimit/i.test(x.reason || ''));
        if (quota) {
          backfillPausedUntil = Date.now() + 6 * 3600e3;   // past the 3 AM reset; the next night goes on
          log('  backfill: YouTube daily limit reached, going on the next night');
        } else log(`  ✗ backfill upload of ${f} failed (trying again later): ${e.message}`);
        break;
      }
    }
  } finally { membersBusy = false; }
}

// ── YouTube posting + 2/day scheduler (Phase 2) ──────────────────
let youtube = null;
function initYouTube() {
  const tokenPath = path.join(process.cwd(), 'token.json');
  if (!fs.existsSync(tokenPath)) { log('YouTube: no token.json — run "node youtube-auth.js" to enable posting'); return false; }
  try {
    youtube = google.youtube({ version: 'v3', auth: google.auth.fromJSON(JSON.parse(fs.readFileSync(tokenPath, 'utf8'))) });
    return true;
  } catch (e) { log('YouTube auth load failed:', e.message); return false; }
}
async function uploadClip(videoPath, meta, { privacy = CFG.ytPrivacy, playlist = CFG.ytPlaylist,
    tags = ['Shorts', 'GreatLakes', 'MackinacBridge', 'ships', 'freighter'] } = {}) {
  const res = await youtube.videos.insert({
    part: ['snippet', 'status'],
    requestBody: {
      snippet: { title: (meta.title || meta.name).slice(0, 100),
        description: (meta.description || '').slice(0, 4900), categoryId: CFG.ytCategory, tags },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: false }
    },
    media: { body: fs.createReadStream(videoPath) }
  });
  const id = res.data.id;
  if (playlist) {
    try {
      await youtube.playlistItems.insert({ part: ['snippet'],
        requestBody: { snippet: { playlistId: playlist, resourceId: { kind: 'youtube#video', videoId: id } } } });
      log('  added to playlist');
    } catch (e) { log('  (playlist add failed:', e.message + ')'); }
  }
  return id;
}
function bestUnposted(sinceMs) {
  let best = null;
  for (const f of fs.readdirSync(CFG.outDir)) {
    if (!f.endsWith('.json') || f.startsWith('.')) continue;
    let m; try { m = JSON.parse(fs.readFileSync(path.join(CFG.outDir, f), 'utf8')); } catch { continue; }
    if (m.posted || !m.video) continue;
    if (new Date(m.createdAt).getTime() < sinceMs) continue;
    if (!fs.existsSync(path.join(CFG.outDir, m.video))) continue;
    if (!best || (m.score || 0) > (best.m.score || 0)) best = { file: path.join(CFG.outDir, f), m };
  }
  return best;
}
async function postSlot(slot, windowHours) {
  const pick = bestUnposted(Date.now() - windowHours * 3600e3);
  if (!pick) return false;   // nothing to post yet — caller keeps the slot armed and retries next minute
  log(`🕒 ${slot} slot: posting "${pick.m.name}" (score ${pick.m.score})`);
  try {
    const id = await uploadClip(path.join(CFG.outDir, pick.m.video), pick.m);
    Object.assign(pick.m, { posted: true, postedSlot: slot, youtubeId: id, postedAt: new Date().toISOString() });
    fs.writeFileSync(pick.file, JSON.stringify(pick.m, null, 2));
    log(`  ✅ uploaded (${CFG.ytPrivacy}): https://youtu.be/${id}`);
    if (CFG.ytPrivacy !== 'public') log('     → open YouTube Studio and hit Publish when ready.');
    return true;
  } catch (e) { log(`  ✗ ${slot} upload failed:`, e.message); return false; }
}
const slotFile = path.join(CFG.outDir, '.slots.json');
const readSlots = () => { try { return JSON.parse(fs.readFileSync(slotFile, 'utf8')); } catch { return {}; } };
const writeSlots = s => { try { fs.writeFileSync(slotFile, JSON.stringify(s)); } catch {} };
// A slot stays ARMED from its time until SLOT_ARM_MIN later (6h). We check hourly: if the pool was
// empty at slot time, it posts the first good clip that lands on a later hourly check — so a 9am
// boat still gets a morning post instead of waiting for evening. Marked done only once it posts.
const SLOT_ARM_MIN = 6 * 60;
let slotBusy = false;
async function checkSlots() {
  if (slotBusy) return;
  slotBusy = true;
  try {
    const now = new Date(), today = now.toISOString().slice(0, 10);
    let st = readSlots(); if (st.date !== today) { st = { date: today }; writeSlots(st); }
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const armed = t => { const [h, m] = t.split(':').map(Number); const s = h * 60 + m; return nowMin >= s && nowMin < s + SLOT_ARM_MIN; };
    if (!st.morning && armed(CFG.morningHM)) { if (await postSlot('morning', 14)) { st.morning = true; writeSlots(st); } }
    if (!st.evening && armed(CFG.eveningHM)) { if (await postSlot('evening', 10)) { st.evening = true; writeSlots(st); } }
  } finally { slotBusy = false; }
}

// ── boot ─────────────────────────────────────────────────────────
(async () => {
  fs.mkdirSync(CFG.outDir, { recursive: true });
  log(`Mackinac Clip Poster — capturing to ${path.resolve(CFG.outDir)}`);
  if (POST_NOW) {   // one-shot: upload the best recent clip immediately, then exit
    if (initYouTube()) { log('POST-NOW: uploading the best clip from the last 48h…'); if (!(await postSlot('manual', 48))) log('POST-NOW: no clip in the last 48h to post'); }
    else log('POST-NOW: no token.json — run "node youtube-auth.js" first');
    return process.exit(0);
  }
  if (BADGE_TEST) {   // one-shot: 15 s of a video with the LIVE badge covered (MEMBERS_LIVE_BADGE, default replay here) + a PNG
    if (!fs.existsSync(BADGE_TEST)) { log('--badge-test: file not found:', BADGE_TEST); return process.exit(1); }
    if (CFG.membersBadge === 'keep') CFG.membersBadge = 'replay';
    const out = path.join(CFG.outDir, 'badge-test.mp4');
    fs.mkdirSync(CFG.outDir, { recursive: true });
    try {
      await coverBadge(['-y', '-ss', '5'], BADGE_TEST, out, ['-t', '15']);
      await run('ffmpeg', ['-y', '-ss', '2', '-i', out, '-frames:v', '1', out.replace(/\.mp4$/, '.png')]);
      log(`--badge-test (${CFG.membersBadge}): wrote ${out} and ${out.replace(/\.mp4$/, '.png')}`);
    } catch (e) { log('--badge-test failed:', e.message.slice(-800)); return process.exit(1); }
    return process.exit(0);
  }
  if (process.argv.includes('--backfill-status')) {   // one-shot: what the backfill has done and what's left
    const st = backfillScan(), by = {};
    for (const [f, x] of Object.entries(st)) (by[x.status] = by[x.status] || []).push(f);
    for (const [s, l] of Object.entries(by)) log(`${s}: ${l.length}`);
    return process.exit(0);
  }
  const PREP = argVal('--backfill-prepare');   // one-shot: badge + title/description for one clip in boatsDir, no upload
  if (PREP) {
    await loadFacts();
    backfillScan();
    await backfillTick({ force: true, upload: false, only: PREP });
    const it = readJson(backfillFile, {})[PREP];
    log('backfill-prepare:', it ? JSON.stringify(it, null, 1) : 'not found');
    return process.exit(0);
  }
  if (RENDER_FILE) {   // one-shot: render a raw replay file into the pool, then exit
    if (!fs.existsSync(RENDER_FILE)) { log('--render: file not found:', RENDER_FILE); return process.exit(1); }
    await loadFacts();
    const nm = (RENDER_NAME || 'Great Lakes Freighter').trim();
    log(`RENDER: "${nm}" from ${RENDER_FILE}`);
    const outPath = path.join(CFG.outDir, `${new Date().toISOString().replace(/[:.]/g, '-')}_${normName(nm).slice(0, 24) || 'vessel'}.mp4`);
    const fct = pickFact(nm);
    try { await render({ srcVideo: RENDER_FILE, outPath, style: RENDER_STYLE, zoom: RENDER_ZOOM, panX: RENDER_PAN,
                         card: nameCard({ mmsi: 0, name: nm, direction: argVal('--dir') || '', fact: fct }) }); }
    catch (e) { log('  render failed:', e.message); return process.exit(1); }
    const meta = await writeTitle({ name: nm, fact: fct, flag: '', lengthM: null });
    fs.writeFileSync(outPath.replace(/\.mp4$/, '.json'), JSON.stringify(
      { mmsi: 0, name: nm, score: 50, ...meta, video: path.basename(outPath), createdAt: new Date().toISOString(), posted: false }, null, 2));
    log(`  ✅ rendered: ${outPath}`);
    log('  now upload it:  node clip-poster.js --post-now');
    return process.exit(0);
  }
  await loadFacts();
  if (CFG.shorts || !membersOwnObs) await connectObs();   // SHORTS=0 with the Axis OBS for members: the main OBS isn't needed
  if (membersOwnObs) await connectMembersObs();
  if (CFG.members) log(`Members full pass ON — ${CFG.membersBefore}s before to ${CFG.membersAfter}s after each crossing, from ` +
    (membersOwnObs ? CFG.membersObsUrl : 'the main OBS') + ` (replay buffer must hold ${CFG.membersBefore + CFG.membersAfter + 15}s+)`);
  if (CFG.ytEnabled && initYouTube()) {
    if (CFG.members) { sweepMembers(); setInterval(sweepMembers, 30 * 60000); }
    if (CFG.backfill) {
      const st = backfillScan(), n = s => Object.values(st).filter(x => x.status === s).length;
      log(`Backfill of the older Freighter Cam clips: ${n('done')} uploaded, ${n('queued') + n('ready')} to go, ${n('night')} night ones kept ` +
          `but not uploaded; uploads ${CFG.backfillHours[0]}:00–${CFG.backfillHours[1]}:00`);
      setTimeout(() => backfillTick().catch(e => log('backfill error:', e.message)), 60000);
      setInterval(() => backfillTick().catch(e => log('backfill error:', e.message)), 10 * 60000);
    }
    if (!CFG.shorts) {
      log('Shorts OFF (SHORTS=0): no Shorts are made or uploaded');
    } else if (CFG.postEach) {
      log(`YouTube posting ON — uploading EVERY clip as ${CFG.ytPrivacy} (you publish the good ones)`);
    } else {
      log(`YouTube posting ON — slots ${CFG.morningHM} & ${CFG.eveningHM} local (${CFG.ytPrivacy}); checking hourly`);
      checkSlots();                        // check once at startup, then every hour
      setInterval(checkSlots, 60 * 60000);
    }
  } else if (!CFG.ytEnabled) {
    log('YouTube posting OFF (set YT_ENABLED=1 in .env once authorized)');
  }
  connectServer();                         // start listening AFTER YouTube is ready
  if (TEST_MODE) {
    log('TEST MODE: rendering the current replay buffer now…');
    setTimeout(() => handlePassing({ mmsi: 0, name: 'Test Vessel' }).catch(e => log(e.message)), 2500);
  }
})();
