// Small sums that also run beside the page (slopes.worker.js), so nothing of three.js in here
export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
