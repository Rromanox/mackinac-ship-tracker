// The waves themselves. A dozen wave trains share out the measured height the way wind waves do (Pierson-Moskowitz: a quarter of the significant
// height is the spread of the surface), each running at the speed water gives its length. The picture and the ships use the same trains, so a hull rises on the crest one sees.
import { clamp, smooth } from './util.js';
const G = 9.81;
export class Sea {
  constructor(n) {
    this.n = n; this.now = null; this.want = null; this.level = 0; this.Hs = 0; this.dir = { x: 1, z: 0 }; this.time = 0;
    this.w = Array.from({ length: n }, (_, i) => { const u = (i + .5) / n, f = (1.25 / -Math.log(u)) ** (1 / 4.6), spread = ((i * .618034 + .31) % 1 - .5) * 2; return { f, turn: spread * (.42 + .3 * Math.max(0, f - 1)), k: 0, kx: 0, kz: 0, om: 0, A: 0, ph: i * 2.399 % 6.283 }; });
  }
  // height: significant height in metres; period: mean period in seconds; to: compass direction they run towards
  set(height, period, to, at) { const a = to * Math.PI / 180, q = { h: clamp(height, 0, 5), T: clamp((period || 2) * 1.2, 2, 11), a }; this.want = q; if (at || !this.now) { this.shape(q); this.level = q.h; this.spread(); } }
  shape(q) { this.now = q; this.dir = { x: Math.sin(q.a), z: -Math.cos(q.a) }; for (const w of this.w) { w.om = 2 * Math.PI / q.T * w.f; w.k = w.om ** 2 / G; const b = q.a + w.turn; w.kx = Math.sin(b) * w.k; w.kz = -Math.cos(b) * w.k; } }
  spread() { const A = this.level / 4 * Math.sqrt(2 / this.n); let j = 0; for (const w of this.w) { w.A = Math.min(A, .16 / Math.max(w.k, 1e-4)); j += (w.A * w.k) ** 2 / 2; } this.Hs = this.level; this.steep = Math.sqrt(j); }
  step(dt) {   // another length or direction comes in through calmer water, so that no wave jumps
    this.time += dt; const q = this.want, n = this.now; if (!q) return; let d = Math.abs(q.a - n.a) % 6.2832; d = Math.min(d, 6.2832 - d); const other = Math.abs(q.T - n.T) > .15 || d > .06;
    if (other) { this.level *= Math.exp(-dt * 1.6); if (this.level < .03 || this.level < q.h * .06) this.shape(q); } else this.level += (q.h - this.level) * (1 - Math.exp(-dt * .9)); this.spread();
    for (const w of this.w) w.ph = (w.ph - w.om * dt) % 6.283185307;
  }
  at(x, z) { let y = 0; for (const w of this.w) y += w.A * Math.cos(w.kx * x + w.kz * z + w.ph); return y; }
  // How a hull L by B lies on these waves: water pressing along the whole length evens out anything shorter than the ship, so a 1,000-footer hardly stirs where a tug is thrown about
  ride(x, z, hdg, L, B) {
    const fx = Math.sin(hdg), fz = -Math.cos(hdg), sx = Math.cos(hdg), sz = Math.sin(hdg); let y = 0, pitch = 0, roll = 0;
    const even = u => Math.abs(u) < .01 ? 1 : Math.sin(u) / u, lean = u => Math.abs(u) < .05 ? u / 3 : (Math.sin(u) - u * Math.cos(u)) / (u * u);
    for (const w of this.w) { const p = w.kx * x + w.kz * z + w.ph, u = (w.kx * fx + w.kz * fz) * L / 2, v = (w.kx * sx + w.kz * sz) * B / 2, c = Math.cos(p), s = Math.sin(p), deep = Math.exp(-w.k * Math.min(L * .025, 7));
      y += w.A * c * even(u) * even(v) * deep; pitch -= w.A * s * 6 / L * lean(u) * even(v) * deep; roll -= w.A * s * 6 / B * lean(v) * even(u) * deep; }
    return { y, pitch: clamp(pitch, -.16, .16), roll: clamp(roll * .8, -.2, .2) };
  }
}
export const calmBy = d => smooth(3, 80, d);   // waves die away over the last stretch to the shore; d: metres to it
