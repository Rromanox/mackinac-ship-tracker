/*!
 * Mackinac Bridge Ship Tracker
 * Copyright (c) 2026 Kevin Salazar Fernandes. All rights reserved.
 * Proprietary and confidential -- see LICENSE.
 */
// previews.js — what Facebook, Messages and the others show for a link to one ship: her name, her pass and her picture.
// The pages carry their own preview between <!-- preview --> and <!-- /preview -->; for /passages?ship=NAME it is swapped for hers.
const { shipUrl } = require('./search');
const TZ = 'America/Detroit', esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const when = t => new Date(t).toLocaleString('en-US', { timeZone: TZ, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

// passes: hers, newest first, as /api/passages gives them. at: the pass that was shared, if any
function shipPreview(html, passes, at, site) {
  if (!passes || !passes.length) return html;
  const one = passes.find(p => p.at === at), p = one || passes[0], pic = one ? one.photo && one : passes.find(x => x.photo), name = esc(p.name);
  const title = name + (one ? ' under the Mackinac Bridge' : ' at the Mackinac Bridge');
  const text = (one ? 'She passed ' + (p.direction === 'eastbound' ? 'eastbound, to Lake Huron' : 'westbound, to Lake Michigan') + ', ' + when(p.at) + '.' : passes.length + (passes.length === 1 ? ' pass' : ' passes') + ' on record. Last seen ' + when(p.at) + '.') + ' Pictures from our live Freighter Cam.';
  const url = esc(site + '/passages?ship=' + encodeURIComponent(p.name) + (one ? '&pass=' + one.at : '')), img = esc(site + (pic ? pic.photo : '/brand/share-home.jpg'));
  const tags = '<!-- preview -->\n<meta property="og:type" content="website"><meta property="og:site_name" content="Ships Under the Mackinac Bridge"><meta property="og:title" content="' + title + '"><meta property="og:description" content="' + text + '"><meta property="og:url" content="' + url + '"><meta property="og:image" content="' + img + '"><meta property="og:image:alt" content="' + (pic ? name + ' passing the Mackinac Bridge' : 'The Mackinac Bridge') + '"><meta name="twitter:card" content="summary_large_image">\n<!-- /preview -->';
  const own = esc(shipUrl(site, p.name));   // every link to one of her passes is, for a search engine, her page
  return html.replace(/<!-- preview -->[\s\S]*?<!-- \/preview -->/, () => tags)
    .replace(/<title>[^<]*<\/title>/, () => '<title>' + name + ' at the Mackinac Bridge: Photos and Passes</title>')
    .replace(/<link rel="canonical"[^>]*>/, () => '<link rel="canonical" href="' + own + '">').replace(/<meta name="description"[^>]*>/, () => '<meta name="description" content="' + text + '">');
}
module.exports = { shipPreview };
