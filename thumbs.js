// Small copies of the pass pictures, for thumbnails: about 20 KB instead of 120. Made the first time one is asked for and
// kept in memory (browsers keep them for a month). One at a time and off the main thread, so the overlays never wait for it.
// Without the image library, or if a picture can't be read, the answer is null and the full picture is sent instead.
let sharp = null; try { sharp = require('sharp'); sharp.cache(false); sharp.concurrency(1); } catch (e) { console.warn('🖼️ No small pictures, sending full ones:', e.message); }
const WIDTH = 640, KEEP = 400, made = new Map(), making = new Map(); let line = Promise.resolve();

function small(id, read) {   // read(): the full picture as a Buffer, or null
  const have = made.get(id); if (have) { made.delete(id); made.set(id, have); return Promise.resolve(have); }
  if (!sharp) return Promise.resolve(null); if (making.has(id)) return making.get(id);
  const job = (async () => {
    const full = await read(); if (!full) return null;
    const turn = line.then(() => sharp(full).resize(WIDTH, null, { withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer()); line = turn.catch(() => {});   // reading goes side by side, only the shrinking waits its turn
    const out = await turn; made.set(id, out); if (made.size > KEEP) made.delete(made.keys().next().value); return out;
  })().catch(e => { console.error('🖼️ small picture failed:', e.message); return null; }).finally(() => making.delete(id));
  making.set(id, job); return job;
}
module.exports = { small, WIDTH };
