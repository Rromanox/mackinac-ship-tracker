// Mackinac Bridge Ship Tracker · (c) 2026 Kevin Salazar Fernandes. All rights reserved.
// The opening of the home page. The picture is our own 3D view of the bridge in the light outside right now; scrolling flies it over
// the bridge to the exact spot and zoom of the Freighter Cam, where it shrinks into the live video. Phones, reduced motion and
// data saving get the still picture, with the live video right below. window.flight.live resolves when the video should start.
(function () {
  const open = document.getElementById('open'), stage = document.getElementById('stage'), film = document.getElementById('film'), still = document.getElementById('still'), words = document.getElementById('words'), player = document.getElementById('player'), watch = document.getElementById('watch'), bar = document.querySelector('.top-bar');
  let start; window.flight = { live: new Promise(r => start = r) };
  if (document.documentElement.classList.contains('direct')) { bar.classList.add('solid'); return; }
  // How high the sun stands over the bridge, in degrees
  function sun(d = new Date()) { const R = Math.PI / 180, n = d / 864e5 - 10957.5, g = (357.529 + .98560028 * n) * R, l = (280.459 + .98564736 * n + 1.915 * Math.sin(g) + .02 * Math.sin(2 * g)) * R, e = 23.439 * R, ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)), dec = Math.asin(Math.sin(e) * Math.sin(l)), h = ((280.46062 + 360.98564737 * n - 84.7278) % 360) * R - ra; return Math.asin(Math.sin(45.8174 * R) * Math.sin(dec) + Math.cos(45.8174 * R) * Math.cos(dec) * Math.cos(h)) / R; }
  // The light follows the sun, and the clouds: under a closed sky there is no sunset, only a grey one
  const want = new URLSearchParams(location.search).get('light'), alt = sun(), clear = /^(day|gold|night|grey)$/.test(want) ? want : alt < -4 ? 'night' : alt < 7 ? 'gold' : 'day';
  const sky = clear === 'night' || clear === 'grey' ? Promise.resolve(clear) : Promise.race([window.sky.now, new Promise(r => setTimeout(r, 900))]).then(c => { if (!c || !(c.cloud_cover >= 88 || c.weather_code >= 45)) return clear; if (clear === 'gold') document.documentElement.dataset.dim = ''; return 'grey'; });
  const flies = matchMedia('(min-width:901px) and (min-height:520px) and (prefers-reduced-motion:no-preference)').matches;
  // Scrolled through: two screens of flight, then one screen where the live video stays put, going down and coming back up
  const run = () => (open.offsetHeight - innerHeight) * 2 / 3; window.flight.watch = () => open.offsetTop + run() * 1.25;
  const solid = () => bar.classList.toggle('solid', scrollY > (flies ? run() * .85 : 24)); addEventListener('scroll', solid, { passive: true });
  sky.then(name => { document.documentElement.dataset.light = name; still.onload = () => window.sky.start(name); still.src = '/open/' + name + (innerWidth / innerHeight < .85 ? '-tall' : innerWidth * devicePixelRatio > 2700 ? '-4k' : '') + '.webp'; if (flies && !navigator.connection?.saveData) load(name); });
  if (!flies) { start(); solid(); return; }

  let video = null, at = -1, busy = false;
  // 2560 wide in AV1 for big screens that can play it, 1920 wide in H.264 for the rest
  const big = innerWidth * devicePixelRatio > 1950 && document.createElement('video').canPlayType('video/mp4; codecs="av01.0.12M.08"');
  async function load(name, wide = big) {
    try {
      const r = await fetch('/open/' + name + (wide ? '-1440' : '') + '.mp4'); if (!r.ok) throw new Error(r.status);
      const b = await r.blob(), v = document.createElement('video'); Object.assign(v, { muted: true, playsInline: true, preload: 'auto', src: URL.createObjectURL(b) }); v.setAttribute('aria-hidden', 'true');
      await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = no; }); still.after(v); video = v; v.onseeked = () => { v.classList.add('on'); if (busy) { busy = false; seek(); } }; at = -1; seek();
    } catch (e) { if (wide) load(name, false); /* otherwise the still picture stays */ }
  }
  const clamp = v => Math.max(0, Math.min(1, v)), smooth = v => v * v * (3 - 2 * v), progress = () => clamp((scrollY - open.offsetTop) / run());
  let shown = progress(), raf = 0;
  function seek() { if (!video) return; if (video.seeking) { busy = true; return; } const t = Math.round(clamp(shown / .84) * 180) / 60 + .004; if (Math.abs(t - at) > .01) { at = t; video.currentTime = Math.min(t, video.duration - .01); } }
  function frame() {
    raf = 0; const p = progress(), d = p - shown; shown = Math.abs(d) < .0006 ? p : shown + d * .22; if (shown !== p) raf = requestAnimationFrame(frame); paint();
  }
  function paint() {
    const p = shown; seek(); window.sky.fly(p); film.classList.toggle('moving', p > .002);   // at rest the still shows, the sharpest picture we have
    if (p > .02) start();   // early, so the live picture is already sharp when the visitor gets to it
    const w = 1 - clamp(p / .16); words.style.opacity = w; film.style.setProperty('--shade', w); words.style.transform = `translateY(${(1 - w) * -40}px)`; words.style.visibility = w > .01 ? '' : 'hidden';
    // The last stretch: the picture shrinks onto the live video and gives way to it
    const k = smooth(clamp((p - .84) / .12)), W = stage.clientWidth, H = stage.clientHeight, r = player.offsetParent ? player.getBoundingClientRect() : null, s = stage.getBoundingClientRect(), b = r && r.width ? { l: r.left - s.left, t: r.top - s.top, w: r.width, h: r.height } : { l: 0, t: 0, w: W, h: H };
    film.style.left = b.l * k + 'px'; film.style.top = b.t * k + 'px'; film.style.width = W + (b.w - W) * k + 'px'; film.style.height = H + (b.h - H) * k + 'px'; film.style.borderRadius = 6 * k + 'px';
    const o = 1 - clamp((p - .95) / .045); film.style.opacity = o; film.style.visibility = o > .01 ? '' : 'hidden';
    const seen = k > .02; stage.classList.toggle('landed', seen); watch.style.visibility = seen ? '' : 'hidden';   // nothing behind the picture can take the keyboard focus
  }
  const go = () => { if (!raf) raf = requestAnimationFrame(frame); };
  addEventListener('scroll', go, { passive: true }); addEventListener('resize', () => { paint(); solid(); }); new ResizeObserver(() => paint()).observe(player); solid(); paint();
})();
