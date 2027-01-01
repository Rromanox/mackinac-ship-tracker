// The time strip: a day laid out like a ruler that slides under a fixed needle. One hour is as wide as a thumb, so a minute is easy to hit.
import { clamp } from './util.js'; import { at as spot, leftOf } from './side.js';
const MIN = 60000, HOUR = 3600e3, DAY = 24 * HOUR, K = 1.25;   // K: pixels a minute

export function tape({ el, strip, time, go, touched, label, calm }) {
  let t0 = 0, sig = '', held = null, v = 0, slide = null, want = null, w = 0;
  const left = t => (t - t0) / MIN * K, limit = t => clamp(t, Date.now() - DAY + MIN, Date.now());
  new ResizeObserver(() => { w = el.clientWidth; }).observe(el);
  // Hours, quarter hours, and a mark in colour for every ship that passed under the bridge
  function build(passes) {
    const now = Date.now(), start = Math.floor((now - DAY) / HOUR) * HOUR, l = passes.filter(p => now - p.at < DAY && p.at < now), s = start + l.map(p => p.at).join(); if (s === sig) return; sig = s; t0 = start; let h = '';
    for (let t = start; t <= now; t += HOUR) h += `<span style="left:${left(t)}px">${label(t)}</span>`;
    strip.innerHTML = h + l.map(p => `<i class="${p.direction === 'eastbound' ? 'e' : 'w'}" style="left:${left(p.at).toFixed(1)}px" data-at="${p.at}"></i>`).join('');
  }
  const at = () => want ?? time(), ask = t => { want = limit(t); };
  el.addEventListener('pointerdown', e => { if (e.button) return; el.setPointerCapture(e.pointerId); touched(); slide = null; v = 0; held = { id: e.pointerId, x: spot(e).x, x0: spot(e).x, t: at(), moved: false, l: [] }; });
  el.addEventListener('pointermove', e => { if (held?.id !== e.pointerId) return; if (!held.moved) { if (Math.abs(spot(e).x - held.x0) < 4) return; held.moved = true; held.x = spot(e).x; } ask(held.t - (spot(e).x - held.x) / K * MIN); held.l.push({ x: spot(e).x, t: performance.now() }); if (held.l.length > 12) held.l.shift(); });
  const up = e => { if (held?.id !== e.pointerId) return; const h = held; held = null; if (e.type !== 'pointerup') return;
    if (!h.moved) { const x = spot(e).x - leftOf(el) - w / 2; let t = h.t + x / K * MIN; const near = [...strip.querySelectorAll('i')].map(i => +i.dataset.at).sort((a, b) => Math.abs(a - t) - Math.abs(b - t))[0]; if (near && Math.abs(near - t) < 14 / K * MIN) t = near; return to(t); }   // a tap goes there; on or near a mark, to that ship
    const now = performance.now(), l = h.l.filter(q => now - q.t < 90); if (l.length > 1 && now - l.at(-1).t < 40 && !calm) { v = (l.at(-1).x - l[0].x) / Math.max(now - l[0].t, 16); if (Math.abs(v) < .25) v = 0; } };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  el.addEventListener('wheel', e => { e.preventDefault(); touched(); slide = null; ask(at() + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / K * MIN * .5); }, { passive: false });
  el.addEventListener('keydown', e => { const d = { ArrowLeft: -MIN, ArrowDown: -MIN, ArrowRight: MIN, ArrowUp: MIN, PageDown: -HOUR, PageUp: HOUR }[e.key], t = d ? at() + d : e.key === 'Home' ? Date.now() - DAY : e.key === 'End' ? Date.now() : null; if (t == null) return; e.preventDefault(); touched(); slide = null; ask(t); });
  function to(t) { touched(); v = 0; slide = { a: at(), b: limit(t), k: calm ? 1 : 0 }; }
  function step(dt) {
    if (slide) { slide.k = Math.min(1, slide.k + dt / .45); const e = 1 - (1 - slide.k) ** 3; want = slide.a + (slide.b - slide.a) * e; if (slide.k >= 1) slide = null; }
    else if (v) { const ms = Math.min(dt * 1000, 50), t = at() - v * ms / K * MIN; ask(t); v *= Math.exp(-ms / 320); if (Math.abs(v) < .03 || want !== t) v = 0; }
    if (want != null) { const t = want; go(t); if (!held && !slide && !v) want = null; }
    strip.style.width = left(Date.now()).toFixed(1) + 'px'; strip.style.transform = `translateX(${(w / 2 - left(want ?? time())).toFixed(1)}px)`;
  }
  return { build, step, to, stop() { slide = held = want = null; v = 0; }, get busy() { return !!(held?.moved || slide || v); } };
}
