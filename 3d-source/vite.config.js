import { defineConfig } from 'vite';
// Phones and tablets (window.__small) use a coarser sky, hard to tell apart from the full one;
// normally that sky comes ready-made from public/sky/air.bin (same grid); it is only worked out if that file cannot be read
const SKY = process.env.SKY || '16,64,4', [R, MU, ORDER] = SKY.split(',');
const lightSky = { name: 'light-sky', enforce: 'pre', transform(code, id) {
  if (!/three-atmosphere[\\/]build[\\/]shared2?\.js/.test(id)) return;
  const swap = (a, b) => { if (code.split(a).length !== 2) throw new Error('three-atmosphere changed: check the light sky (' + a + ')'); code = code.replace(a, b); };
  if (/shared2\.js/.test(id)) { swap(/\bi = 32\b/, `i = globalThis.__small ? ${R} : 32`); swap(/\b_ = 128\b/, `_ = globalThis.__small ? ${MU} : 128`); }
  else swap('for (let r = 2; r <= 4; ++r)', `for (let r = 2; r <= (globalThis.__small ? ${ORDER} : 4); ++r)`);
  return { code, map: null }; } };
export default defineConfig({ plugins: [lightSky], base: '/', build: { outDir: 'dist', emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 3000, rollupOptions: { input: '3d.html' } } });
