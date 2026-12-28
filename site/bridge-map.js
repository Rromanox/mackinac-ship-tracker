// The Mackinac Bridge for the live map, from its real measurements (metres from midspan, heights above the water).
// Seen from above it is drawn the way it looks from a plane: everything high leans up and to the left, and the sun lays its shadow on
// the water. When the map tilts to follow a ship, solid towers, deck and cables take over.
window.mapBridge = (() => {
  const TOWER = 579.12, BENT = 1127.76, ANCHOR = 1262, TOP = 168, MID = 60.7, SOUTH = -3300, NORTH = 2399, lerp = (a, b, t) => a + (b - a) * t;
  const deck = u => { const a = Math.abs(u); return a <= TOWER ? MID - 5.2 * (a / TOWER) ** 2 : a <= 1290 ? lerp(55.5, 43, (a - TOWER) / (1290 - TOWER)) : u < 0 ? lerp(43, 0, (a - 1290) / (-SOUTH - 1290)) : lerp(43, 0, (a - 1290) / (NORTH - 1290)); };
  const cable = u => { const a = Math.abs(u), top = TOP - .6, low = MID + 2.6; if (a <= TOWER) return low + (top - low) * (a / TOWER) ** 2; if (a <= BENT) { const t = (a - TOWER) / (BENT - TOWER); return lerp(top, deck(BENT) + .6, t) - 96 * t * (1 - t); } return lerp(deck(BENT) + .6, 33, (a - BENT) / (ANCHOR - BENT)); };
  const half = u => Math.abs(u) < ANCHOR ? 10.4 : 8, truss = u => Math.abs(u) < ANCHOR ? 11.6 : Math.min(9, Math.max(2, deck(u) * .34));
  const PIERS = [-1395, -1485, -1580, -1680, -1850, -2020, -2120, -2215, -2310, -2405, -2500, -2595, -2690, -2785, -2880, -2975, 1395, 1485, 1580, 1680, 1780, 1880, 1980, 2080, 2180];
  const range = (a, b, step) => { const n = Math.max(1, Math.round((b - a) / step)); return Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n); };

  return {
    data(lat0, lon0, axis) {
      const r = axis * Math.PI / 180, kLat = 111320, kLon = 111320 * Math.cos(lat0 * Math.PI / 180);
      const at = (u, x) => [lon0 + (u * Math.sin(r) + x * Math.cos(r)) / kLon, lat0 + (u * Math.cos(r) - x * Math.sin(r)) / kLat];
      const lean = (u, x, h) => at(u + h * .62, x - h * 1.05), shade = (u, x, h) => at(u + h * .5, x + h * 1.25), flat = (u, x) => at(u, x);
      const out = [], line = (k, c, p) => out.push({ type: 'Feature', properties: { k, ...p }, geometry: { type: 'LineString', coordinates: c } });
      const poly = (k, c, p) => out.push({ type: 'Feature', properties: { k, ...p }, geometry: { type: 'Polygon', coordinates: [[...c, c[0]]] } });
      const way = range(SOUTH, NORTH, 40), main = range(-ANCHOR, ANCHOR, 20);

      // Shadow on the water
      poly('shade', [...way.map(u => shade(u, -half(u), deck(u))), ...way.slice().reverse().map(u => shade(u, half(u), deck(u) - truss(u)))]);
      for (const x of [-10.4, 10.4]) line('shade-cable', main.map(u => shade(u, x, cable(u))));
      for (const s of [-1, 1]) for (const x of [-1, 1]) poly('shade', [shade(s * TOWER - 4, x * 12.7 - 2, 0), shade(s * TOWER + 4, x * 12.7 + 2, 0), shade(s * TOWER + 3, x * 10.4 + 2, TOP), shade(s * TOWER - 3, x * 10.4 - 2, TOP)]);

      // Under the deck: the piers, the two great anchor blocks and the round tower footings
      const column = (u, du, dx, top, k = 'stone') => { poly(k + '-dark', [at(u - du, dx), at(u + du, dx), lean(u + du, dx, top), lean(u - du, dx, top)]); poly(k, [at(u - du, -dx), at(u - du, dx), lean(u - du, dx, top), lean(u - du, -dx, top)]); };
      for (const u of PIERS) column(u, 3, 7, Math.max(1, deck(u) - truss(u))); for (const s of [-1, 1]) column(s * BENT, 4, 12, deck(BENT) - 12);
      for (const s of [-1, 1]) { const a = s * ANCHOR, b = s * (ANCHOR + 46), lo = Math.min(a, b), hi = Math.max(a, b); poly('stone-dark', [at(lo, 14), at(hi, 14), lean(hi, 14, 30), lean(lo, 14, 30)]); poly('stone', [at(lo, -14), at(lo, 14), lean(lo, 14, 30), lean(lo, -14, 30)]); poly('stone-top', [lean(lo, -14, 30), lean(hi, -14, 30), lean(hi, 14, 30), lean(lo, 14, 30)]);
        for (const x of [-12.7, 12.7]) poly('stone', Array.from({ length: 24 }, (_, i) => at(s * TOWER + 11 * Math.sin(i / 12 * Math.PI), x + 11 * Math.cos(i / 12 * Math.PI)))); }

      // The deck: its green steel side, then the road
      poly('steel', [...way.map(u => lean(u, half(u), deck(u))), ...way.slice().reverse().map(u => lean(u, half(u), deck(u) - truss(u)))]);
      const web = range(-ANCHOR, ANCHOR, 11.9); line('web', web.map((u, i) => lean(u, 10.4, deck(u) - (i % 2 ? 11 : .6))));
      poly('road', [...way.map(u => lean(u, -half(u), deck(u))), ...way.slice().reverse().map(u => lean(u, half(u), deck(u)))]);
      line('deck', way.map(u => lean(u, 0, deck(u)))); for (const x of [-1, 1]) line('edge', way.map(u => lean(u, x * half(u), deck(u))));
      for (const x of [-3.6, 3.6]) line('lane', way.map(u => lean(u, x, deck(u)))); line('middle', way.map(u => lean(u, 0, deck(u))));

      // Towers, cables and hangers. The side away from the viewer goes first
      const tower = (s, x) => { const u = s * TOWER, L = (h, du, dx) => lean(u + du, x * lerp(12.7, 10.4, h / TOP) + dx, h); poly('ivory-dark', [L(6, -4.7, 2.6), L(6, 4.7, 2.6), L(TOP, 2.8, 2), L(TOP, -2.8, 2)]); poly('ivory', [L(6, -4.7, -2.6), L(6, -4.7, 2.6), L(TOP, -2.8, 2), L(TOP, -2.8, -2)]); poly('ivory', [L(TOP, -3.5, -2.5), L(TOP, 3.5, -2.5), L(TOP, 3.5, 2.5), L(TOP, -3.5, 2.5)]); };
      const hangers = x => { for (const u of range(-BENT + 24, BENT - 24, 23.8)) if (Math.abs(Math.abs(u) - TOWER) > 12 && cable(u) - deck(u) > 3) line('hanger', [lean(u, x, deck(u)), lean(u, x, cable(u))]); };
      hangers(-10.4); line('cable', main.map(u => lean(u, -10.4, cable(u)))); for (const s of [-1, 1]) tower(s, -1);
      for (const s of [-1, 1]) for (const [t, h] of [[166, 10], [132, 9], [95, 10], [37, 8]]) { const w = lerp(12.7, 10.4, t / TOP); poly('ivory', [lean(s * TOWER - 1.8, -w, t), lean(s * TOWER - 1.8, w, t), lean(s * TOWER - 1.8, w, t - h), lean(s * TOWER - 1.8, -w, t - h)]); }
      for (const s of [-1, 1]) tower(s, 1); hangers(10.4); line('cable', main.map(u => lean(u, 10.4, cable(u))));
      for (const s of [-1, 1]) line('tower-far', [lean(s * TOWER, 0, 0), lean(s * TOWER, 0, TOP)]);

      // Solid parts for the tilted map
      const box = (u0, u1, xa, xb, b, h, c) => poly('solid', [flat(u0, xa), flat(u1, xa), flat(u1, xb), flat(u0, xb)], { b: Math.max(0, b), h: Math.max(.5, h), c });
      const GREEN = '#2f7a58', CABLE = '#79bd9c', IVORY = '#f1ead6', STONE = '#a9a496';
      way.slice(1).forEach((u, i) => { const v = way[i], m = (u + v) / 2, w = half(m); box(v, u, -w, w, deck(m) - truss(m), deck(m) - .8, GREEN); box(v, u, -w + .8, w - .8, deck(m) - .8, deck(m), '#9aa3a4'); });
      const seg = range(-ANCHOR, ANCHOR, 9); for (const x of [-10.4, 10.4]) { seg.slice(1).forEach((u, i) => { const v = seg[i], a = cable(v), b = cable(u); box(v, u, x - 1.2, x + 1.2, Math.min(a, b) - 1, Math.max(a, b) + 1, CABLE); }); for (const u of range(-BENT + 24, BENT - 24, 23.8)) if (cable(u) - deck(u) > 3) box(u - .4, u + .4, x - .4, x + .4, deck(u), cable(u), CABLE); }
      for (const s of [-1, 1]) { const u = s * TOWER; for (const x of [-1, 1]) for (const [a, b] of [[0, 56], [56, 112], [112, TOP]]) { const c = lerp(12.7, 10.4, (a + b) / 2 / TOP), d = lerp(4.7, 2.9, (a + b) / 2 / TOP); box(u - d, u + d, x * c - 2.4, x * c + 2.4, a, b, IVORY); }
        for (const [t, h] of [[166, 10], [132, 9], [95, 10], [37, 8]]) box(u - 1.8, u + 1.8, -11, 11, t - h, t, IVORY); box(u - 11, u + 11, -23, 23, 0, 7, STONE); box(Math.min(s * ANCHOR, s * (ANCHOR + 46)), Math.max(s * ANCHOR, s * (ANCHOR + 46)), -14, 14, 0, 30, STONE); }
      for (const u of PIERS) box(u - 3, u + 3, -6, 6, 0, deck(u) - truss(u), STONE);
      return { type: 'FeatureCollection', features: out };
    },
    layers() {
      const by = (...s) => ['interpolate', ['exponential', 2], ['zoom'], ...s], is = (...k) => ['match', ['get', 'k'], k, true, false], round = { 'line-join': 'round', 'line-cap': 'round' };
      const fill = (id, color, more) => ({ id: 'mb-' + id, type: 'fill', source: 'span', filter: is(id), minzoom: 11, paint: { 'fill-color': color, ...more } });
      const stroke = (id, color, width, more, min = 11) => ({ id: 'mb-' + id, type: 'line', source: 'span', filter: is(id), minzoom: min, layout: round, paint: { 'line-color': color, 'line-width': width, ...more } });
      // widths double with every zoom step, so they stay true to size: 16.5 is .59 m per dot
      return [
        fill('shade', '#03141f', { 'fill-opacity': by(11, .25, 13, .42) }), stroke('shade-cable', '#03141f', by(11, .8, 14, 1.3, 18, 7), { 'line-opacity': .36 }),
        fill('stone-dark', '#6f6c62'), fill('stone', '#a9a496'), fill('stone-top', '#c3beaf'),
        fill('steel', '#2f7a58'), stroke('web', '#7cc7a2', by(14, .5, 18, 4), {}, 14), 
        stroke('deck', '#123c2d', by(7, 2.4, 10, 5, 13, 7, 14.4, 8.5), {}, 0), { ...stroke('deck', '#dfe4e2', by(7, 1.2, 10, 2.6, 13, 4, 14.4, 5.5), {}, 0), id: 'mb-deck-top' },
        fill('road', '#8b9498'), stroke('edge', '#5fb58c', by(12, 1, 14.5, 1.4, 18, 7)), stroke('lane', '#e9edec', by(15, .5, 18, 3), { 'line-dasharray': [4, 5] }, 15), stroke('middle', '#f6c24f', by(14, .7, 18, 4), {}, 14),
        stroke('hanger', '#a9d3bd', by(12, .4, 14, .6, 18, 2.4), { 'line-opacity': by(12, .25, 14, .75) }, 12.2),
        stroke('cable', '#0e3325', by(10.5, 1.6, 13, 2.8, 15, 4.2, 18, 11), {}, 10.5), { ...stroke('cable', '#a6dcc0', by(10.5, .8, 13, 1.6, 15, 2.6, 18, 8), {}, 10.5), id: 'mb-cable-top' },
        stroke('tower-far', '#0a1c26', by(8, 3.6, 11, 6, 13, 7), {}, 8), { ...stroke('tower-far', '#f6efda', by(8, 2, 11, 4, 13, 5), {}, 8), id: 'mb-tower-top' },
        fill('ivory-dark', '#c9bf9f'), fill('ivory', '#fbf5e2', { 'fill-outline-color': '#8d8263' }),
        { id: 'mb-solid', type: 'fill-extrusion', source: 'span', filter: is('solid'), minzoom: 10, layout: { visibility: 'none' }, paint: { 'fill-extrusion-color': ['get', 'c'], 'fill-extrusion-base': ['get', 'b'], 'fill-extrusion-height': ['get', 'h'] } }
      ].map(l => (l.id === 'mb-deck' || l.id === 'mb-deck-top' ? { ...l, paint: { ...l.paint, 'line-opacity': ['interpolate', ['linear'], ['zoom'], 13.6, 1, 14.4, 0] } } : l.id === 'mb-tower-far' || l.id === 'mb-tower-top' ? { ...l, paint: { ...l.paint, 'line-opacity': ['interpolate', ['linear'], ['zoom'], 13, 1, 13.8, 0] } } : l));
    },
    // Flat map: the drawn bridge. Tilted map: the solid one
    tilt(map, on) { for (const l of this.layers()) if (map.getLayer(l.id)) map.setLayoutProperty(l.id, 'visibility', (l.id === 'mb-solid') === on ? 'visible' : 'none'); }
  };
})();
