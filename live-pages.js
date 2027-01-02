/*!
 * Mackinac Bridge Ship Tracker
 * Copyright (c) 2026 Kevin Salazar Fernandes. All rights reserved.
 * Proprietary and confidential -- see LICENSE.
 */
// live-pages.js — one page for each camera: /live (the bridge) and /live/freighter.
// Google shows its red LIVE badge only for a page made to watch one video, which also says since when it has been live.
// That is why each camera has a page of its own, and why the facts are written in here: the video's ID changes when a stream
// restarts. Nothing is claimed that is not so: no "live" while YouTube says the stream is off, no start time we do not know.
const DAY = 864e5, PLAYER = 'https://www.youtube-nocookie.com/embed/';
const CAMS = {
  bridge: { path: '/live', name: 'Mackinac Bridge Live Cam', title: 'Mackinac Bridge Live Cam: 24/7 View from Mackinaw City', text: 'Live camera on the Mackinac Bridge, day and night, from the Riviera Motel in Mackinaw City. With the wind, the weather and the official bridge status.', say: 'The whole bridge, day and night, from the Riviera Motel in Mackinaw City.', other: 'freighter', ask: 'Ships up close' },
  freighter: { path: '/live/freighter', name: 'Live Freighter Cam', title: 'Live Freighter Cam: Ships at the Mackinac Bridge, 24/7', text: 'Live camera on the freighters passing under the Mackinac Bridge, day and night. With the name of the next ship and when she gets there.', say: 'Freighters up close as they pass under the Mackinac Bridge, day and night.', other: 'bridge', ask: 'The whole bridge' }
};
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
// Started, according to YouTube, for the streams on air when this was written; used only if YouTube does not tell our server
const known = new Map([['oDDBvHSIBcA', { start: '2026-10-26T19:17:35+00:00', posted: '2026-10-26T12:14:17-07:00', at: 0 }], ['Mf_qId_7mlM', { start: '2026-02-12T23:41:56+00:00', posted: '2026-02-12T15:40:29-08:00', at: 0 }]]);

function readWatch(html) {   // YouTube's page for one video: on air or not, since when, and when it was posted
  const b = (html.match(/"liveBroadcastDetails":(\{[^}]*\})/) || [])[1], posted = (html.match(/"publishDate":"([^"]+)"/) || [])[1]; if (!b) return null;
  let d; try { d = JSON.parse(b); } catch (e) { return null; }
  return d.startTimestamp ? { live: !!d.isLiveNow, start: d.startTimestamp, end: d.endTimestamp || null, posted: posted || d.startTimestamp } : null;
}
// What we know now; anything older than 10 minutes is looked up again behind the visitor's back. get(url) gives a page's text
const busy = new Map();
function details(id, get) {
  const k = known.get(id);
  if ((!k || Date.now() - k.at > 6e5) && !busy.has(id)) busy.set(id, get('https://www.youtube.com/watch?v=' + id).then(h => readWatch(h)).catch(() => null).then(d => { known.set(id, d ? { ...d, at: Date.now() } : { ...known.get(id), live: undefined, at: Date.now() - 48e4 }); if (known.size > 40) known.delete(known.keys().next().value); busy.delete(id); return known.get(id); }));
  return k && k.at ? Promise.resolve(k) : Promise.race([busy.get(id), new Promise(r => setTimeout(r, 2500, known.get(id) || {}))]);
}
// html: live.html. d: what details() gave. onAir: whether the channel's Live tab lists it, for when YouTube does not say
function livePage(html, key, id, d, onAir, site, now = Date.now()) {
  const c = CAMS[key], o = CAMS[c.other], live = d.live ?? onAir, pic = id ? 'https://i.ytimg.com/vi/' + id + '/maxresdefault.jpg' : site + '/brand/share-home.jpg'; let data = '';
  if (id && d.start && (live || d.end)) data = '<script type="application/ld+json">' + JSON.stringify({ '@context': 'https://schema.org', '@type': 'VideoObject', name: c.name, description: c.text, thumbnailUrl: [pic], uploadDate: d.posted || d.start, embedUrl: PLAYER + id,
    publication: { '@type': 'BroadcastEvent', isLiveBroadcast: true, startDate: d.start, endDate: live ? new Date(now + 7 * DAY).toISOString() : d.end } }).replace(/</g, '\\u003c') + '</script>';   // no end is planned: Google asks for a guess then, so always a week ahead
  const fill = { title: esc(c.title), text: esc(c.text), url: site + c.path, pic: esc(pic), name: esc(c.name), say: esc(c.say), other: o.path, ask: esc(c.ask), key, id: id || '', since: live && d.start ? esc(d.start) : '', data };
  return html.replace(/\{\{(\w+)\}\}/g, (m, k) => k in fill ? fill[k] : m);
}
module.exports = { CAMS, details, livePage, readWatch };
