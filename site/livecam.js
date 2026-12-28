// The live camera player, shared by the home page, the map and the 3D view.
// YouTube picks the picture quality from the size of its player: a small player gets 480p or 720p. So the player is
// laid out at full HD and drawn smaller to fit its place, and every visitor whose connection can carry it gets 1080p,
// the best YouTube gives to players on other websites. A picture that freezes is started again by itself.
(() => {
  const HD = 1920, YT = 'https://www.youtube-nocookie.com';
  const icon = { off: '<path d="M4 8v4h3l4 3.5v-11L7 8zM14 8l4 4m0-4-4 4"/>', on: '<path d="M4 8v4h3l4 3.5v-11L7 8zM14 7.5a4 4 0 0 1 0 5M16 5.2a7 7 0 0 1 0 9.6"/>', full: '<path d="M4 8V4h4M12 4h4v4M16 12v4h-4M8 16H4v-4"/>' };
  const svg = n => '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true">' + icon[n] + '</svg>';

  // box: where the picture goes. tools (optional): where the sound and full-screen buttons go. words: buttons with text
  function player(box, { tools, words, cls = '' } = {}) {
    let f = null, id = null, title = '', muted = true, seen = 0, clock = -1, state = -1, began = 0, sound, full;
    const say = (func, ...args) => f && f.contentWindow && f.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args }), YT);
    const fit = () => {
      if (!f || document.fullscreenElement === f) return; const w = box.clientWidth; if (!w) return;
      const saver = navigator.connection && navigator.connection.saveData, wide = saver ? w : Math.max(w, Math.ceil(HD / (devicePixelRatio || 1)));
      Object.assign(f.style, { position: 'absolute', inset: '0 auto auto 0', width: wide + 'px', height: Math.ceil(wide * 9 / 16) + 'px', transformOrigin: '0 0', transform: 'scale(' + w / wide + ')' });
    };
    const label = () => { if (!sound) return; const t = muted ? 'Turn sound on' : 'Turn sound off'; sound.innerHTML = svg(muted ? 'off' : 'on') + (words ? '<span>' + (muted ? 'Sound on' : 'Sound off') + '</span>' : ''); sound.setAttribute('aria-label', t); sound.title = t; };
    if (tools) {
      const make = (t, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = ('lc ' + cls).trim(); b.title = t; b.setAttribute('aria-label', t); b.onclick = fn; return b; };
      sound = make('', () => { muted = !muted; say(muted ? 'mute' : 'unMute'); if (!muted) { say('setVolume', 100); say('playVideo'); } label(); });
      full = make('Full screen', () => { if (f && f.requestFullscreen) f.requestFullscreen().catch(() => {}); else if (id) open('https://www.youtube.com/watch?v=' + encodeURIComponent(id), '_blank', 'noopener'); });
      full.innerHTML = svg('full') + (words ? '<span>Full screen</span>' : ''); label(); tools.prepend(sound, full);
    }
    function load() {
      f = document.createElement('iframe'); f.title = title; f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'; f.allowFullscreen = true;
      f.src = YT + '/embed/' + encodeURIComponent(id) + '?autoplay=1&mute=1&playsinline=1&rel=0&enablejsapi=1&origin=' + encodeURIComponent(location.origin);
      f.dataset.quality = ''; clock = -1; state = -1; began = seen = Date.now(); muted = true; label(); box.replaceChildren(f); fit();
    }
    addEventListener('message', e => {
      if (!f || e.source !== f.contentWindow || e.origin !== YT) return; let d; try { d = JSON.parse(e.data).info; } catch { return; } if (!d || typeof d !== 'object') return;
      if (typeof d.playerState === 'number') state = d.playerState; if (typeof d.muted === 'boolean' && Date.now() - began > 3000 && d.muted !== muted) { muted = d.muted; label(); }
      if (d.playbackQuality) f.dataset.quality = d.playbackQuality; if (typeof d.currentTime === 'number' && d.currentTime !== clock) { clock = d.currentTime; seen = Date.now(); }
    });
    // asks the player how it is doing; 20 seconds of a frozen picture (not paused by the visitor) starts it again
    let last = Date.now(); setInterval(() => {
      const now = Date.now(), woke = now - last > 9000; last = now; if (!f) return; if (document.hidden || woke || state === 2 || !box.clientWidth) { seen = now; return; }
      if (f.contentWindow) f.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), YT);
      if (clock >= 0 && state !== 0 && now - seen > 20000 && now - began > 40000 && document.fullscreenElement !== f) load();
    }, 2500);
    new ResizeObserver(fit).observe(box); document.addEventListener('fullscreenchange', fit);
    return { play(videoId, name) { id = videoId; title = name; load(); }, stop() { f = null; id = null; box.replaceChildren(); }, get id() { return id; } };
  }
  window.LiveCam = { player };
})();
