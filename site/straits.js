// Mackinac Bridge Ship Tracker · (c) 2026 Kevin Salazar Fernandes. All rights reserved.
// The chart of the Straits: the real lake bed and shore, the bridge, and every boat our antenna and AISHub hear, at her real position.
// <section class="straits" id="straits"></section> shows it. The picture is made by tools/chart.py and covers exactly BOX.
(function () {
  const box = document.getElementById('straits'); if (!box) return;
  const LAT = 45.8174, LON = -84.7278, BOX = { w: -85.62, s: 45.60, e: -83.835, n: 46.02 }, EVERY = 30000, NS = 'http://www.w3.org/2000/svg';
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const merc = a => Math.log(Math.tan(Math.PI / 4 + a * Math.PI / 360)), X = lon => (lon - BOX.w) / (BOX.e - BOX.w) * 100, Y = lat => (merc(BOX.n) - merc(lat)) / (merc(BOX.n) - merc(BOX.s)) * 100;
  const miles = (a, b) => { const r = Math.PI / 180, x = Math.sin((a - LAT) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(LAT * r) * Math.sin((b - LON) * r / 2) ** 2; return 2 * 3958.8 * Math.asin(Math.sqrt(x)); };
  const HULL = '<svg viewBox="0 0 54 21" aria-hidden="true"><path d="M2 3.5H38C45 3.5 50 7 52.5 10.5C50 14 45 17.5 38 17.5H2Z" fill="currentColor" stroke="#06202f" stroke-width="2"/><path d="M6 6.5H13V14.5H6Z" fill="#06202f"/></svg>', STILL = '<svg viewBox="0 0 54 21" aria-hidden="true"><circle cx="27" cy="10.5" r="7" fill="#06202f" stroke="currentColor" stroke-width="4"/></svg>';

  const head = make('div', 'straits-top'), count = make('h2', null, 'Ships near the bridge'), open = make('a', 'btn', 'Open the live map'); open.href = '/map'; head.append(count, open);
  const scroll = make('div', 'scroll'), chart = make('div', 'chart'); scroll.append(chart);
  // The bridge, drawn where it stands, and rings every ten miles
  const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 2427 820'); svg.setAttribute('aria-hidden', 'true');
  const px = (lat, lon) => [X(lon) * 24.27, Y(lat) * 8.2], A = 5.98 * Math.PI / 180, along = m => px(LAT + m * Math.cos(A) / 111132, LON + m * Math.sin(A) / 77700), P = q => q.map(v => v.toFixed(1)).join(' ');
  const across = m => { const [x, y] = along(m); return `M${(x - 11).toFixed(1)} ${y.toFixed(1)}h22`; };
  const c = px(LAT, LON), r10 = Math.abs(px(LAT, LON + 16093.4 / 77700)[0] - c[0]);
  svg.innerHTML = [1, 2, 3].map(k => `<circle cx="${c[0]}" cy="${c[1]}" r="${(r10 * k).toFixed(1)}" fill="none" stroke="#e7f3f8" stroke-opacity=".2" stroke-width="1.5"/>`).join('') + `<path d="M${P(along(-3187))}L${P(along(2399))}" stroke="#06202f" stroke-width="10"/><path d="M${P(along(-3187))}L${P(along(2399))}" stroke="#52d3a0" stroke-width="6"/><path d="${across(-579)}${across(579)}" stroke="#f6c24f" stroke-width="6"/>`; chart.append(svg);
  [['Lake Michigan', 45.93, -85.25, 'lake w'], ['Lake Huron', 45.8, -84.02, 'lake e'], ['Mackinac Island', 45.868, -84.615], ['Bois Blanc Island', 45.765, -84.47], ['St. Ignace', 45.878, -84.775], ['Mackinaw City', 45.765, -84.745], ['Beaver Island', 45.69, -85.56], ['Cheboygan', 45.63, -84.5]].forEach(([t, la, lo, cls]) => { const p = make('span', 'place ' + (cls || ''), t); p.style.left = X(lo) + '%'; p.style.top = Y(la) + '%'; if (cls) p.style.color = /w$/.test(cls) ? '#f6c24f' : '#52d3a0'; p.dataset.place = t; chart.append(p); });
  [10, 20, 30].forEach((m, i) => { const p = make('span', 'place', Units.far(m, 0)); p.style.left = (c[0] - r10 * (i + 1)) / 24.27 + '%'; p.style.top = c[1] / 8.2 + '%'; p.style.opacity = .8; chart.append(p); });
  const src = make('div', 'chart-src', 'Depths: NOAA. Land: USGS. Rings are ' + Units.farWords(10, 0) + ' apart. Data: '), hub = make('a', null, 'AISHub contributors'); hub.href = 'https://www.aishub.net'; hub.target = '_blank'; hub.rel = 'noopener'; src.append(hub, ' and our own antenna.');
  box.append(head, scroll, src);

  // Ferries, tugs, fishing and pleasure boats: drawn smaller, and named only where there is room after the ships
  const isLittle = s => { const d = s.dimension || {}, L = (d.A || 0) + (d.B || 0), t = s.shipType; return L ? L < 61 : t >= 30 && t < 70; };
  const marks = new Map(); let near = [];
  // Names go where there is room: above, below, right or left of the ship
  function names() {
    const W = chart.clientWidth, H = chart.clientHeight, taken = []; if (!W) return;
    const top = getComputedStyle(head).position === 'absolute' ? [...head.children].map(k => { const a = k.getBoundingClientRect(), b = chart.getBoundingClientRect(); return [a.left - b.left, a.top - b.top, a.right - b.left, a.bottom - b.top]; }) : [];
    near.forEach(v => taken.push([v.x / 100 * W - 16, v.y / 100 * H - 12, v.x / 100 * W + 16, v.y / 100 * H + 12]));
    [...near].sort((a, b) => a.little - b.little || a.mi - b.mi).forEach(v => {
      const x = v.x / 100 * W, y = v.y / 100 * H, w = v.t.offsetWidth, h = v.t.offsetHeight, g = 20, spots = [[-w / 2, -h - g], [-w / 2, g], [g + 8, -h / 2], [-w - g - 8, -h / 2], [g, g * .8], [-w - g, g * .8], [g, -h - g * .6], [-w - g, -h - g * .6], [-w / 2, -h * 2 - g - 4], [-w / 2, h + g + 4]];
      const hit = ([a, b]) => { const q = [x + a, y + b, x + a + w, y + b + h]; return (q[0] < 4 || q[1] < 4 || q[2] > W - 4 || q[3] > H - 4 ? 1e6 : 0) + taken.concat(top).reduce((s, r) => s + Math.max(0, Math.min(q[2], r[2]) - Math.max(q[0], r[0])) * Math.max(0, Math.min(q[3], r[3]) - Math.max(q[1], r[1])), 0); };
      const [over, best] = spots.map(s => [hit(s), s]).sort((a, b) => a[0] - b[0])[0]; v.t.style.visibility = v.little && over > 40 ? 'hidden' : ''; v.t.style.left = best[0] + 'px'; v.t.style.top = best[1] + 'px'; v.t.style.textAlign = best[0] < -w * .9 ? 'right' : best[0] > 0 ? 'left' : 'center';
      if (!v.t.style.visibility) taken.push([x + best[0], y + best[1], x + best[0] + w, y + best[1] + h]);
    });
    // A place name gives way to a ship, her name or the heading
    const box0 = chart.getBoundingClientRect(); chart.querySelectorAll('.place').forEach(p => { const a = p.getBoundingClientRect(), q = [a.left - box0.left, a.top - box0.top, a.right - box0.left, a.bottom - box0.top]; const off = q[0] < 0 || q[2] > W || taken.concat(top).some(r => q[0] < r[2] && q[2] > r[0] && q[1] < r[3] && q[3] > r[1]); p.style.visibility = off ? 'hidden' : ''; if (!off) taken.push(q); });
  }
  function draw(ships) {
    near = ships.filter(s => s.sog > .5 && s.ageSec < 1200 && s.lon > BOX.w && s.lon < BOX.e && s.lat > BOX.s && s.lat < BOX.n).map(s => ({ s, mi: miles(s.lat, s.lon), x: X(s.lon), y: Y(s.lat), little: isLittle(s) })).sort((a, b) => a.mi - b.mi);
    const seen = new Set();
    near.forEach(v => {
      const { s } = v, id = s.mmsi || s.name, moves = s.sog > .5, dir = moves ? (Math.sin(s.cog * Math.PI / 180) >= 0 ? 'east' : 'west') : 'still', toBridge = moves && (s.lon > LON ? dir === 'west' : dir === 'east'); seen.add(id);
      let a = marks.get(id); if (!a) { a = make('a'); a.append(make('i'), make('span')); a.lastChild.append(make('b'), ''); marks.set(id, a); chart.append(a); }
      a.className = 'vessel ' + dir + (v.little ? ' little' : ''); a.href = '/passages?ship=' + encodeURIComponent(s.name); a.style.left = v.x + '%'; a.style.top = v.y + '%'; if (a.dataset.k !== String(moves)) { a.firstChild.innerHTML = moves ? HULL : STILL; a.dataset.k = moves; }
      a.firstChild.firstChild.style.transform = moves ? 'rotate(' + (s.cog - 90) + 'deg)' : ''; v.t = a.lastChild; v.t.firstChild.textContent = s.name; v.t.lastChild.textContent = Units.far(v.mi) + ', ' + (moves ? s.sog.toFixed(0) + ' knots' : 'stopped');
      a.setAttribute('aria-label', s.name + ', ' + Units.farWords(v.mi, 1) + ' from the bridge, ' + (moves ? (toBridge ? 'heading for the bridge' : 'heading away') + ' at ' + s.sog.toFixed(0) + ' knots' : 'stopped'));
    });
    marks.forEach((a, id) => { if (!seen.has(id)) { a.remove(); marks.delete(id); } });
    count.textContent = near.length ? near.length + (near.length === 1 ? ' boat' : ' boats') + ' moving near the bridge now' : 'No boats moving near the bridge now'; names();
  }
  async function load() { try { const r = await fetch('/api/boats?near=1', { cache: 'no-store' }); if (r.ok) draw((await r.json()).ships || []); } catch (e) { /* keep the last picture */ } setTimeout(load, EVERY); }
  const center = () => { scroll.scrollLeft = c[0] / 2427 * scroll.scrollWidth - scroll.clientWidth / 2; }; center();
  let t; addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => { center(); names(); }, 120); }); document.fonts?.ready.then(names);
  load();
})();
