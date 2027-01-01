// Sideways on a phone that is held upright: a web page may not turn an iPhone's screen, so the page turns itself a quarter to the right.
// It works with the phone's own rotation lock on. Turning the phone itself works as always, and then nothing here is needed.
// The styles are read again as if the screen were lying down: widths, heights, notches and the rules for small screens all change places.
const root = document.documentElement, own = [], list = []; let on = false, sheet = null, tell = () => {};
export const lying = () => innerWidth > innerHeight;
export const side = { get on() { return on; } };
// Where a finger is on the page, whichever way it lies
export const at = e => on ? { x: e.clientY, y: innerWidth - e.clientX } : { x: e.clientX, y: e.clientY };
export const leftOf = el => { const r = el.getBoundingClientRect(); return on ? r.top : r.left; };

const NOTCH = { left: 'top', right: 'bottom', top: 'right', bottom: 'left' };
function turned(css, w, h, notch) {
  const c = css.replace(/@media([^{]+)\{/g, (_, q) => '@media' + q.replace(/\((min|max)-(width|height):\s*([\d.]+)px\)/g, (_, m, d, n) => { const v = d === 'width' ? w : h; return (m === 'min' ? v >= +n : v <= +n) ? '(min-width:0px)' : '(max-width:0px)'; }) + '{')
    .replace(/(-?\d*\.?\d+)[dsl]?v([wh])\b/g, 'calc($1 * var(--v$2))');
  return notch ? c.replace(/safe-area-inset-(left|right|top|bottom)/g, (_, k) => 'safe-area-inset-' + NOTCH[k]) : c;
}
let was = '';
function dress() {
  const w = Math.max(innerWidth, innerHeight), h = Math.min(innerWidth, innerHeight), key = on + ' ' + w + 'x' + h; if (key === was) return; was = key;
  /* A short phone that lies down by itself needs the same rules, without the turn */
  const first = `:root { --vw:${w / 100}px; --vh:${h / 100}px; }\n`, last = !on ? '' : `\nbody { position:fixed; left:0; top:0; right:auto; bottom:auto; width:${w}px; height:${h}px; transform-origin:0 0; transform:rotate(90deg) translateY(-100%); } #list, #card, #views, #wxmenu { touch-action:pan-x pan-y; }`;
  sheet.textContent = first + list.map(c => turned(c, Math.max(w, 780), h, on)).join('\n') + last;   // 780: always the rules for a phone that lies down
}
const tiny = () => lying() && innerWidth < 769 && innerHeight <= 520 && matchMedia('(pointer: coarse)').matches;
let loading = null; const load = () => loading ??= (async () => { const q = [...document.querySelectorAll('head style, head link[rel=stylesheet][href^="/"]')]; for (const el of q) { list.push(el.tagName === 'STYLE' ? el.textContent : await (await fetch(el.href)).text()); own.push(el); } sheet = document.createElement('style'); own.at(-1).after(sheet); })().catch(e => { loading = null; list.length = own.length = 0; throw e; });
async function wear() { const need = () => on || tiny(); if (need()) { try { await load(); } catch { on = false; } } if (!sheet) return; const v = need(); if (v) dress(); sheet.media = v ? 'all' : 'not all'; for (const el of own) el.media = v ? 'not all' : 'all'; root.classList.toggle('side', on); }
export async function turn(v) { if (v === on || v && lying()) return; on = v; await wear(); tell(); }
export function watch(f) { tell = f; wear(); addEventListener('resize', () => { if (on && lying()) on = false; wear().then(tell); }); }   // once the phone itself is turned, the page need not be
