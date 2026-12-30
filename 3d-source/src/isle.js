// The Grand Hotel's front on Mackinac Island: the long porch with its tall white columns, the flags along it and the lookout on the roof.
// Its wings, walls and roofs come with the rest of the village (village.bin). Metres east (x) and north (n) of the middle of the bridge.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { snowy, bounce } from './util.js';

const A = [7826, 3926.2], B = [7987, 3944.1], DEEP = 2.6, FLOOR = 29.4, TOP = 42.7, WHITE = 0xf4f2ec;

export function grandHotel() {
  const parts = [], c = new THREE.Color(), L = Math.hypot(B[0] - A[0], B[1] - A[1]), t = Math.atan2(B[1] - A[1], B[0] - A[0]), ux = Math.cos(t), un = Math.sin(t);
  const put = (g, x, y, n, col, turn = 0) => { if (g.index) g = g.toNonIndexed(); g.deleteAttribute('uv'); g.rotateY(turn); g.translate(x, y, -n); c.set(col); const k = g.attributes.position.count, a = new Float32Array(k * 3); for (let i = 0; i < k; i++) c.toArray(a, i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(g); };
  const on = (u, out) => [A[0] + ux * u + un * out, A[1] + un * u - ux * out], box = (w, h, d, u, out, y, col) => { const [x, n] = on(u, out); put(new THREE.BoxGeometry(w, h, d), x, y, n, col, t); };
  box(L, .35, DEEP + .3, L / 2, DEEP / 2, FLOOR, 0xb9b5aa); box(L, FLOOR - 22, .2, L / 2, DEEP, (FLOOR + 22) / 2, 0xe4e1d6); box(L + .6, .9, DEEP + .8, L / 2, DEEP / 2, TOP + .3, WHITE);   // floor, skirt, porch roof
  for (const y of [.55, 1.05]) box(L, .07, .07, L / 2, DEEP - .1, FLOOR + y, WHITE);
  const N = 36; for (let i = 0; i <= N; i++) { const [x, n] = on(.6 + (L - 1.2) * i / N, DEEP - .35); put(new THREE.CylinderGeometry(.24, .3, TOP - FLOOR, 8), x, (TOP + FLOOR) / 2, n, WHITE); box(.8, .35, .8, .6 + (L - 1.2) * i / N, DEEP - .35, TOP - .3, WHITE);
    if (i % 3 === 1) { const u = .6 + (L - 1.2) * i / N; box(.07, .07, 2.6, u, DEEP + 1.1, TOP - 2.6, 0xd8d6cf); for (let k = 0; k < 7; k++) box(.05, .24, 1.9, u, DEEP + 1.3, TOP - 2.8 - k * .24, k % 2 ? WHITE : 0xa3242f); box(.07, .95, .8, u, DEEP + .75, TOP - 3.15, 0x27386b); } }   // the American flags along the porch
  const [cx, cn] = [7894, 3941.5]; put(new THREE.BoxGeometry(5, 3.4, 5), cx, 51.6, cn, WHITE, t); put(new THREE.CylinderGeometry(0, 3.7, 2.2, 4, 1), cx, 54.4, cn, 0x565b62, t + Math.PI / 4); put(new THREE.CylinderGeometry(.06, .09, 6, 6), cx, 58, cn, WHITE);
  const m = new THREE.Mesh(mergeGeometries(parts), snowy(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .72 }))); m.castShadow = m.receiveShadow = true; bounce(m.material); return m;
}
