import { DataUtils } from 'three/src/extras/DataUtils.js';
import { rng, clamp } from './rng.js';

export function slopes(size = 512) {   // tileable wave slopes: a sum of sines on whole wave numbers (size: a power of two)
  const r = rng(11), d = new Float32Array(size * size * 4), w = []; let vx = 0;
  for (let i = 0; i < 90; i++) { const k = 2 + Math.floor(r() ** 1.7 * 46), a = (r() + r() + r() - 1.5) * 1.5, x = Math.round(k * Math.cos(a)), y = Math.round(k * Math.sin(a)); const m = Math.hypot(x, y) || 1; w.push([x, y, r() * 6.283, 1 / m ** 1.25]); }
  const T = new Float32Array(size); for (let i = 0; i < size; i++) T[i] = Math.cos(i / size * 6.283185);
  const hx = new Float32Array(size * size), hy = new Float32Array(size * size);
  for (const [kx, ky, ph, amp] of w) { const off = Math.round(ph / 6.283185 * size); for (let j = 0; j < size; j++) { const b = ky * j + off; for (let i = 0; i < size; i++) { const c = T[(kx * i + b) & (size - 1)] * amp; hx[j * size + i] += c * kx; hy[j * size + i] += c * ky; } } }
  for (let i = 0; i < hx.length; i++) vx += hx[i] ** 2 + hy[i] ** 2; vx = Math.sqrt(vx / hx.length / 2);
  for (let i = 0; i < hx.length; i++) { d[i * 4] = hx[i] / vx; d[i * 4 + 1] = hy[i] / vx; d[i * 4 + 3] = 1; }
  { // third channel: foam, a lace of bubbles (bright where two cells meet), in two sizes
    for (const [C, share] of [[34, .62], [83, .38]]) { const px = new Float32Array(C * C), py = new Float32Array(C * C); for (let i = 0; i < C * C; i++) { px[i] = r(); py[i] = r(); }
      for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) { const x = i / size * C, y = j / size * C, cx = x | 0, cy = y | 0; let a = 9, b = 9; for (let v = -1; v < 2; v++) for (let u = -1; u < 2; u++) { const q = ((cy + v + C) % C) * C + (cx + u + C) % C, dx = cx + u + px[q] - x, dy = cy + v + py[q] - y, e = dx * dx + dy * dy; if (e < a) { b = a; a = e; } else if (e < b) b = e; } d[(j * size + i) * 4 + 2] += share * clamp(1 - (Math.sqrt(b) - Math.sqrt(a)) * 1.7); } } }
  const h = new Uint16Array(d.length); for (let i = 0; i < d.length; i++) h[i] = DataUtils.toHalfFloat(d[i]);
  return h;
}
