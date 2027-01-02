/*!
 * Mackinac Bridge Ship Tracker
 * Copyright (c) 2026 Kevin Salazar Fernandes. All rights reserved.
 * Proprietary and confidential -- see LICENSE.
 */
// search.js — what Google and the other search engines read first: /robots.txt and /sitemap.xml.
// The sitemap lists the public pages, and one page for every ship that has passed under the bridge.
const PAGES = [['/passages', 'hourly'], ['/3d', 'weekly'], ['/water', 'hourly'], ['/deep', 'weekly'], ['/upcoming', 'always'], ['/map', 'always'], ['/traffic', 'daily'], ['/conditions', 'always'], ['/live', 'daily'], ['/live/freighter', 'daily']];
const xml = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const letters = s => String(s || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
const shipUrl = (site, name) => site + '/passages?ship=' + encodeURIComponent(name);

const robots = site => 'User-agent: *\nAllow: /\n\nSitemap: ' + site + '/sitemap.xml\n';

// ships: [{ name, last }], last = time of her newest pass. The same name written two ways (with or without a dot) is one ship.
function sitemap(site, ships, now = Date.now()) {
  const one = new Map();
  for (const s of ships || []) {
    const k = letters(s.name), t = +new Date(s.last); if (k.length < 3 || /^UNKNOWN|^\d+$/.test(k) || !Number.isFinite(t) || t > now + 864e5) continue;
    const o = one.get(k); if (!o || t > o.t) one.set(k, { name: s.name, t });
  }
  const list = [...one.values()].sort((a, b) => b.t - a.t), day = t => new Date(t).toISOString().slice(0, 10), newest = list.length ? day(list[0].t) : null;
  const row = (loc, last, often) => '  <url><loc>' + xml(loc) + '</loc>' + (last ? '<lastmod>' + last + '</lastmod>' : '') + (often ? '<changefreq>' + often + '</changefreq>' : '') + '</url>\n';
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + PAGES.map(([p, often]) => row(site + p, p === '/passages' || p === '/traffic' ? newest : null, often)).join('')
    + list.map(s => row(shipUrl(site, s.name), day(s.t))).join('') + '</urlset>\n';
}
module.exports = { robots, sitemap, shipUrl };
