// Mackinac Bridge Ship Tracker · (c) 2026 Kevin Salazar Fernandes. All rights reserved.
// Shared by all public pages: miles or kilometers (Units), sharing a ship (Share) and ship alerts (Alerts). Loaded before each page's own code.
(function () {
  const keep = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private window: the choice lasts for this page */ } } };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const ready = f => document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', f) : f();

  // ── Miles, °F and feet, or kilometers, °C and meters. Ship speeds stay in knots everywhere ──
  const km = keep.get('units') === 'km';
  const Units = window.Units = { km,
    far(mi, digits) { const v = km ? mi * 1.609344 : mi; return v.toFixed(digits ?? (v < 10 ? 1 : 0)) + (km ? ' km' : ' mi'); },
    farWords(mi, digits) { const v = km ? mi * 1.609344 : mi; return v.toFixed(digits ?? (v < 10 ? 1 : 0)) + (km ? ' kilometers' : ' miles'); },
    deg: f => Math.round(km ? (f - 32) / 1.8 : f), degSign: km ? '°C' : '°F',
    wind: mph => Math.round(km ? mph * 1.609344 : mph), windSign: km ? 'km/h' : 'mph',
    long: ft => km ? Math.round(ft * .3048).toLocaleString('en-US') + ' m' : Math.round(ft).toLocaleString('en-US') + ' ft' };
  ready(() => document.querySelectorAll('.units').forEach(b => {
    b.textContent = km ? 'km °C' : 'mi °F'; b.setAttribute('aria-label', km ? 'Showing kilometers and Celsius. Change to miles and Fahrenheit' : 'Showing miles and Fahrenheit. Change to kilometers and Celsius'); b.title = km ? 'Change to miles, °F' : 'Change to kilometers, °C';
    b.onclick = () => { keep.set('units', km ? 'mi' : 'km'); location.reload(); };
  }));

  let bye; function toast(t) { document.querySelectorAll('.toast').forEach(x => x.remove()); const n = el('div', 'toast', t); n.setAttribute('role', 'status'); document.body.append(n); clearTimeout(bye); bye = setTimeout(() => n.remove(), 3500); }

  // ── Share: the phone's own share sheet, or the link copied ──
  const SITE = /onrender\.com$/.test(location.hostname) ? 'https://ships.shadowofthebridge.com' : location.origin;
  const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" class="ic" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3.500M7.500 8 12 3.500 16.500 8M5 12.500V20.500H19V12.500"/></svg>';
  const BELL = '<svg viewBox="0 0 24 24" aria-hidden="true" class="ic" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"><path d="M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 2h-15zM10 21.500h4"/></svg>';
  async function share(path, title, text) {
    const url = SITE + path;
    if (navigator.share && matchMedia('(pointer:coarse)').matches) { try { await navigator.share({ title, text, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(url); toast('Link copied. Paste it anywhere.'); } catch (e) { prompt('Copy this link', url); }
  }
  const when = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Detroit', weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  window.Share = { icon: ICON, toast,
    ship: (name, pass) => share('/passages?ship=' + encodeURIComponent(name) + (pass ? '&pass=' + pass.at : ''), name, pass ? 'Look who just went under the Mackinac Bridge: ' + name + ', ' + when.format(pass.at) + '.' : name + ' at the Mackinac Bridge: every pass, with pictures.'),
    coming: s => share('/upcoming', s.name, s.name + ' is on her way to the Mackinac Bridge, there around ' + new Intl.DateTimeFormat('en-US', { timeZone: 'America/Detroit', hour: 'numeric', minute: '2-digit' }).format(new Date(s.etaAt)) + '.'),
    button(label, fn, cls = 'share-b') { const b = el('button', cls); b.type = 'button'; b.innerHTML = ICON; b.append('Share'); b.setAttribute('aria-label', label); b.onclick = e => { e.stopPropagation(); fn(); }; return b; } };

  // ── Alerts ──
  const can = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window, ua = navigator.userAgent;
  const apple = /iP(hone|ad|od)/.test(ua) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1, inApp = /FBAN|FBAV|Instagram|Line\/|Twitter/.test(ua);
  let mine = { all: true, ships: [], quiet: true }; try { mine = Object.assign(mine, JSON.parse(keep.get('alerts') || '{}')); } catch (e) { /* the defaults */ }
  const letters = s => s.replace(/[^A-Za-z0-9]/g, '').toUpperCase(), un64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const current = async () => { const r = can && await navigator.serviceWorker.getRegistration('/'); return r ? r.pushManager.getSubscription() : null; };
  async function ask(path, body) { const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'The site did not answer. Try again in a minute.'); return j; }
  async function remember() { keep.set('alerts', JSON.stringify(mine)); try { await (await caches.open('alerts')).put('/choices', new Response(JSON.stringify(mine))); } catch (e) { /* only used when the browser changes its address */ } }
  async function save(sub, quietly) { const a = await ask('/api/alerts', { ...mine, sub: sub.toJSON(), quietly }); await remember(); keep.set('alertsAt', Date.now()); return a; }

  let box = null;
  function build() {
    box = el('dialog', 'alerts'); box.setAttribute('aria-labelledby', 'alertsT'); const x = el('button', 'x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.onclick = () => box.close(); const h = el('h2', null, 'Ship alerts'); h.id = 'alertsT'; h.tabIndex = -1; h.autofocus = true; const body = el('div'); box.append(x, h, body); box.addEventListener('click', e => { if (e.target === box) box.close(); }); document.body.append(box); return body;
  }
  async function open(ship) {
    const body = box ? box.lastChild : build(); body.replaceChildren(el('p', null, 'Checking')); if (!box.open) { box.showModal(); box.querySelector('h2').focus(); }
    if (!can || Notification.permission === 'denied') return cannot(body);
    const sub = await current().catch(() => null), on = !!sub && Notification.permission === 'granted'; let all = ship ? on && mine.all : mine.all, list = [...mine.ships];
    if (ship && !list.some(n => letters(n) === letters(ship))) list.push(ship);
    const lead = el('p', null, 'Get a notification about 15 minutes before a ship reaches the bridge, even when this page is closed.');
    const radio = (text, small, value) => { const l = el('label'), i = el('input'), t = el('span', null, text); i.type = 'radio'; i.name = 'who'; i.checked = all === value; i.onchange = () => { all = value; draw(); }; t.append(el('small', null, small)); l.append(i, t); return l; };
    const pick = el('div', 'pick'), add = el('form', 'add'), inp = el('input'), plus = el('button', null, 'Add'), names = el('datalist'), ul = el('ul'); names.id = 'alertNames'; inp.setAttribute('list', 'alertNames'); inp.placeholder = 'Name on the hull'; inp.setAttribute('aria-label', 'Ship to add'); inp.autocomplete = 'off'; inp.maxLength = 60; add.append(inp, plus, names); pick.append(add, ul);
    const put = () => { const n = inp.value.trim().toUpperCase(); if (!letters(n)) return false; if (!list.some(o => letters(o) === letters(n)) && list.length < 30) list.push(n); inp.value = ''; draw(); return true; }; add.onsubmit = e => { e.preventDefault(); put(); };
    const night = el('label'), nb = el('input'); nb.type = 'checkbox'; nb.checked = mine.quiet; const nt = el('span', null, 'Quiet at night'); nt.append(el('small', null, 'No alerts from 10 PM to 7 AM, Michigan time')); night.append(nb, nt);
    const say = el('p', 'say'), go = el('div', 'go'), main = el('button', 'main', on ? 'Save changes' : 'Turn on alerts'), stop = el('button', null, 'Turn off'); main.type = stop.type = 'button'; go.append(main); if (on) go.append(stop); say.setAttribute('role', 'status');
    function draw() { pick.hidden = all; ul.replaceChildren(...list.map(n => { const li = el('li'), b = el('button', null, n + ' ×'); b.type = 'button'; b.setAttribute('aria-label', 'Remove ' + n); b.onclick = () => { list = list.filter(o => o !== n); draw(); }; li.append(b); return li; })); }
    const tell = (t, good) => { say.textContent = t; say.classList.toggle('good', !!good); };
    main.onclick = async () => {
      if (!all) put(); if (!all && !list.length) { tell('Add at least one ship, or choose every ship.'); inp.focus(); return; }
      main.disabled = true; tell('One moment', true);
      try {
        // The browser's question must come straight from the tap, so it goes first
        const ok = await Notification.requestPermission(); if (ok === 'denied') return cannot(body); if (ok !== 'granted') { tell('Your browser has not allowed notifications yet. Tap the button again and choose Allow.'); return; }
        const { key } = await ask('/api/alerts/key'); await navigator.serviceWorker.register('/sw.js', { scope: '/' }); const reg = await navigator.serviceWorker.ready;
        let s = await reg.pushManager.getSubscription(); if (s && s.options.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(s.options.applicationServerKey))) !== btoa(String.fromCharCode(...un64(key)))) { await s.unsubscribe(); s = null; }
        s = s || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: un64(key) }); mine = { all, ships: list, quiet: nb.checked }; const got = await save(s);
        mark(true); await open(); const t = box.querySelector('.say'); t.textContent = on ? 'Saved.' : got && got.soon ? 'Alerts are on. One to try will arrive within a minute.' : 'Alerts are on. We just sent you one to try.'; t.classList.add('good');
      } catch (e) { tell(e.name === 'AbortError' || e.name === 'NotAllowedError' ? 'Your browser could not turn on notifications. In a private window they do not work.' : e.message); } finally { main.disabled = false; }
    };
    stop.onclick = async () => { stop.disabled = true; try { const s = await current(); if (s) { const endpoint = s.endpoint; await s.unsubscribe(); await ask('/api/alerts/off', { endpoint }).catch(() => {}); } mark(false); await open(); box.querySelector('.say').textContent = 'Alerts are off.'; } catch (e) { tell(e.message); stop.disabled = false; } };
    body.replaceChildren(lead, radio('Every ship', 'About a dozen on a busy day', true), radio('Only ships I pick', 'Good for a favorite, or a family member aboard', false), pick, night, go, say, el('p', 'fine', 'We keep only this device’s alert address and your choices, no name or email. Turn them off here any time.')); draw();
    fetch('/api/passages').then(r => r.json()).then(d => names.replaceChildren(...[...new Set((d.passes || []).map(p => p.name))].sort().map(n => { const o = el('option'); o.value = n; return o; }))).catch(() => {});
  }
  function cannot(body) {
    const steps = (...l) => { const o = el('ol'); l.forEach(t => o.append(el('li', null, t))); return o; };
    if (can) body.replaceChildren(el('p', null, 'Notifications from this site are blocked in your browser. To get ship alerts, allow notifications for this site in your browser’s settings, then come back here.'));
    else if (inApp) body.replaceChildren(el('p', null, 'This page is open inside another app, which cannot show alerts. Open it in ' + (apple ? 'Safari' : 'Chrome') + ' first: tap the menu (…) and choose to open it in your browser.'));
    else if (apple) body.replaceChildren(el('p', null, 'On an iPhone or iPad, alerts work once the site is on your home screen:'), steps('Open this page in Safari and tap the Share button (the square with an arrow).', 'Choose Add to Home Screen, then Add.', 'Open Bridge Ships from your home screen and tap Ship alerts again.'), el('p', 'fine', 'It needs iOS 16.4 or newer.'));
    else body.replaceChildren(el('p', null, 'This browser cannot show alerts. Chrome, Edge and Firefox can, and so can Safari on a Mac.'));
  }
  function mark(on) { document.querySelectorAll('[data-alerts]').forEach(b => { const t = b.querySelector('span'); if (t && !b.dataset.alerts) t.textContent = on ? 'Alerts are on' : 'Ship alerts'; }); }
  window.Alerts = { open, icon: BELL, button(ship, cls = 'btn') { const b = el('button', cls); b.type = 'button'; b.innerHTML = BELL; b.append(el('span', null, ship ? 'Tell me when she is coming' : 'Ship alerts')); b.dataset.alerts = ship || ''; b.onclick = () => open(ship); return b; } };
  ready(async () => {
    document.querySelectorAll('[data-alerts-here]').forEach(p => p.replaceWith(window.Alerts.button('', p.className || 'btn')));
    const sub = await current().catch(() => null); if (!sub || Notification.permission !== 'granted') return; mark(true);
    if (Date.now() - (+keep.get('alertsAt') || 0) > 7 * 864e5) save(sub, true).catch(() => {});   // once a week, so a lost list on the server mends itself
  });
})();
