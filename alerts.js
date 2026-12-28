/*!
 * Mackinac Bridge Ship Tracker
 * Copyright (c) 2026 Kevin Salazar Fernandes. All rights reserved.
 * Proprietary and confidential -- see LICENSE.
 */
// alerts.js — "a ship is coming" notifications for visitors who asked for them.
//
// A visitor's browser gives us an address at its own push service (Google, Apple, Mozilla or Microsoft) and two keys. About 15
// minutes before a ship reaches the bridge every matching visitor gets one encrypted message there. Standards: RFC 8030 (sending),
// 8291 (encryption), 8292 (who we are). It needs nothing beyond Node, so there is no extra package to install on the server.
// We keep the address, the keys and the visitor's choices, nothing else. Nothing here may ever stop the tracker: errors are caught and logged.
const crypto = require('crypto');

const LEAD_MIN = 15, LATE_MIN = 2;              // tell people this many minutes ahead, and not at all when she is already here
const AGAIN_MS = 3 * 60 * 60 * 1000;            // one alert per ship and direction in this time
const EVERY_MS = 30 * 1000, MAX_SUBS = 5000, MAX_SHIPS = 30, AT_ONCE = 20;
const TZ = 'America/Detroit', NIGHT_FROM = 22, NIGHT_TO = 7;
// Only real push services: the address comes from the visitor, and the server must not be sent just anywhere
const SERVICES = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];

const b64 = b => Buffer.from(b).toString('base64url'), un64 = s => Buffer.from(String(s || ''), 'base64url');
const letters = s => String(s || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
const idOf = endpoint => crypto.createHash('sha256').update(endpoint).digest('hex');
const hkdf = (salt, key, info, n) => Buffer.from(crypto.hkdfSync('sha256', key, salt, info, n));

// One message, readable only by the browser that owns the keys. `fixed` is for the test with the published example.
function encrypt(text, p256dh, auth, fixed = {}) {
  const theirs = un64(p256dh), me = crypto.createECDH('prime256v1'), salt = fixed.salt || crypto.randomBytes(16);
  if (fixed.priv) me.setPrivateKey(fixed.priv); else me.generateKeys();
  const mine = me.getPublicKey();
  const ikm = hkdf(un64(auth), me.computeSecret(theirs), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, mine]), 32);
  const c = crypto.createCipheriv('aes-128-gcm', hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12));
  const size = Buffer.alloc(5); size.writeUInt32BE(4096); size[4] = mine.length;
  return Buffer.concat([salt, size, mine, c.update(Buffer.from(text)), c.update(Buffer.from([2])), c.final(), c.getAuthTag()]);
}
function newKeys() { const e = crypto.createECDH('prime256v1'); e.generateKeys(); return { pub: b64(e.getPublicKey()), priv: b64(e.getPrivateKey()) }; }
function signed(endpoint, keys, site) {
  const p = un64(keys.pub), key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64(p.subarray(1, 33)), y: b64(p.subarray(33)), d: keys.priv } });
  const body = b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' })) + '.' + b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: site }));
  return 'vapid t=' + body + '.' + b64(crypto.sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' })) + ', k=' + keys.pub;
}
// What the visitor's browser sent, checked and cut to size; null when it is not a push address
function clean(body) {
  const s = body && body.sub, k = s && s.keys; let host = '';
  try { const u = new URL(s.endpoint); host = u.protocol === 'https:' && !u.port && !u.username ? u.hostname : ''; } catch (e) { return null; }
  if (!SERVICES.some(r => r.test(host)) || s.endpoint.length > 1000 || !k || un64(k.p256dh).length !== 65 || un64(k.p256dh)[0] !== 4 || un64(k.auth).length !== 16) return null;
  const ships = [...new Map((Array.isArray(body.ships) ? body.ships : []).slice(0, MAX_SHIPS).map(n => [letters(n), String(n).trim().slice(0, 60)])).entries()].filter(e => e[0]).map(e => e[1]);
  return { endpoint: s.endpoint, keys: { p256dh: String(k.p256dh), auth: String(k.auth) }, all: body.all !== false, ships, quiet: body.quiet !== false };
}
const hourAt = t => Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(t));
const isNight = t => { const h = hourAt(t); return h >= NIGHT_FROM || h < NIGHT_TO; };
function wants(sub, name, now) { return !(sub.quiet && isNight(now)) && (sub.all || sub.ships.some(n => letters(n) === letters(name))); }
function words(s) {
  const at = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(new Date(s.etaAt));
  return { title: s.name + ' is about ' + s.etaMin + ' minutes away', body: (s.direction === 'eastbound' ? 'Eastbound, to Lake Huron' : 'Westbound, to Lake Michigan') + '. At the Mackinac Bridge around ' + at + '. Tap to watch live.', url: '/passages#watch', tag: letters(s.name) };
}

const SOON_MS = 4001;
class Alerts {
  // store: { keys(), saveKeys(k), all(), put(id, sub), drop(id), sent(), saveSent(o) }   coming(): the ships on their way   site: our address
  constructor({ store, coming, site, fetcher = (...a) => fetch(...a), now = () => Date.now(), pause = ms => new Promise(r => setTimeout(r, ms)) }) { Object.assign(this, { store, coming, site, fetcher, now, pause, keys: null, subs: new Map(), sent: {}, hits: new Map(), busy: false }); }
  async start() {
    try {
      this.keys = await this.store.keys(); if (!this.keys) { this.keys = newKeys(); await this.store.saveKeys(this.keys); }
      for (const [id, s] of await this.store.all()) this.subs.set(id, s);
      this.sent = await this.store.sent() || {};
      setInterval(() => this.tick(), EVERY_MS).unref(); console.log('🔔 Ship alerts on, ' + this.subs.size + ' visitors');
    } catch (e) { this.keys = null; console.error('🔔 alerts are off:', e.message); }
  }
  async tick() {
    if (this.busy || !this.keys) return; this.busy = true;
    try {
      const now = this.now(); let changed = false;
      for (const k of Object.keys(this.sent)) if (now - this.sent[k] > AGAIN_MS) { delete this.sent[k]; changed = true; }
      for (const s of await this.coming()) {
        const k = letters(s.name) + (s.direction === 'eastbound' ? '-E' : '-W');
        if (!letters(s.name) || s.etaMin > LEAD_MIN || s.etaMin < LATE_MIN || this.sent[k]) continue;
        this.sent[k] = now; await this.store.saveSent(this.sent); changed = false;   // saved first: a restart must not send it twice
        const to = [...this.subs].filter(([, sub]) => wants(sub, s.name, now)); if (!to.length) continue;
        const ok = await this.deliver(to, words(s)); console.log('🔔 ' + s.name + ': ' + ok + ' of ' + to.length + ' alerts sent');
      }
      if (changed) await this.store.saveSent(this.sent);
    } catch (e) { console.error('🔔 alerts:', e.message); } finally { this.busy = false; }
  }
  async deliver(list, msg) { let ok = 0; for (let i = 0; i < list.length; i += AT_ONCE) ok += (await Promise.all(list.slice(i, i + AT_ONCE).map(([id, s]) => this.send(id, s, msg)))).filter(Boolean).length; return ok; }
  // Google's service can answer "expired" for the first seconds of a brand-new address, so that answer counts only when it stays
  async send(id, s, msg, waits = [3000]) {
    try {
      const post = async () => await this.fetcher(s.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), body: encrypt(JSON.stringify(msg), s.keys.p256dh, s.keys.auth), headers: { TTL: String(LEAD_MIN * 60), Urgency: 'high', 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', Authorization: signed(s.endpoint, this.keys, this.site) } });
      let r = await post(); for (const ms of waits) { if (r.status !== 404 && r.status !== 410) break; await this.pause(ms); r = await post(); }
      if (r.status === 404 || r.status === 410) { this.subs.delete(id); await this.store.drop(id); }   // she turned them off in her browser
      else if (!r.ok) console.error('🔔 push service said', r.status);
      return r.ok;
    } catch (e) { console.error('🔔 push failed:', e.message); return false; }
  }
  tooMany(ip) { const now = this.now(), l = (this.hits.get(ip) || []).filter(t => now - t < 3600000); l.push(now); this.hits.set(ip, l); if (this.hits.size > 5000) this.hits.delete(this.hits.keys().next().value); return l.length > 60; }
  // The three things a page may ask. Each gives [status, answer].
  key() { return this.keys ? [200, { key: this.keys.pub }] : [503, { error: 'Alerts are not available right now.' }]; }
  async save(body, ip) {
    if (!this.keys) return this.key(); if (this.tooMany(ip)) return [429, { error: 'Too many changes. Try again in an hour.' }];
    const s = clean(body); if (!s) return [400, { error: 'This browser did not give a usable alert address.' }];
    const id = idOf(s.endpoint), before = this.subs.has(id); if (!before && this.subs.size >= MAX_SUBS) return [503, { error: 'Alerts are full right now.' }];
    await this.store.put(id, s); this.subs.set(id, s);
    if (body.old && body.old !== s.endpoint) { const o = idOf(String(body.old)); if (this.subs.delete(o)) await this.store.drop(o); }
    // The first alert keeps trying for a minute, but the page gets its answer within SOON_MS
    const hello = !before && !body.quietly && await Promise.race([this.pause(SOON_MS).then(() => 'soon'), this.send(id, s, { title: 'Ship alerts are on', body: s.all ? 'We will tell you about 15 minutes before each ship reaches the bridge.' : 'We will tell you when ' + (s.ships.length === 1 ? s.ships[0] + ' is' : 'one of your ' + s.ships.length + ' ships is') + ' about 15 minutes away.', url: '/upcoming', tag: 'hello' }, [500, 1000, 1500, 3000, 5000, 8000, 12000, 15000, 20000])]);
    return before || body.quietly || hello ? [200, { ok: true, all: s.all, ships: s.ships, quiet: s.quiet, soon: hello === 'soon' }] : (this.subs.delete(id), await this.store.drop(id), [502, { error: 'The alert could not be sent to this browser. Try again.' }]);
  }
  async off(body) { const id = idOf(String(body && body.endpoint || '')); this.subs.delete(id); await this.store.drop(id); return [200, { ok: true }]; }
}
module.exports = { Alerts, encrypt, signed, newKeys, clean, wants, words, isNight };
