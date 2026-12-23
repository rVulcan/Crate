// The quick menu: slides in over any console mode screen. Same shape as a screen (see screens.js), plus
//   key(action)  handles left / right on the volume row; true = handled
//   patch(el)    updates progress and volume in place
import { resumeQueue } from './sources.js';
import { esc, fmt, keyOf, cover, at, ICON } from './util.js';

const UP_NEXT = 50, STEP = 0.05;

export function quickMenu(ctx) {
  const { bridge } = ctx;
  let now = bridge.now(), next = [];
  return {
    id: 'quick',
    load() {
      now = bridge.now();
      const all = bridge.queue().map((t, i) => ({ t, i }));
      // Shuffle picks the next song at random, so show the queue itself instead of promising an order.
      next = (now.shuffle ? all.filter(x => x.i !== now.index) : all.slice(now.index + 1)).slice(0, UP_NEXT);
    },
    sig: () => JSON.stringify([now.track && keyOf(now.track), now.playing, now.shuffle, now.index, next.map(x => keyOf(x.t))]),
    zones: () => [
      { id: 'controls', keys: ['prev', 'play', 'next'], cols: 3, down: 'volume' },
      { id: 'volume', keys: ['volume'], cols: 1, up: 'controls', down: 'next' },
      { id: 'next', keys: next.map(x => keyOf(x.t)), cols: 1, up: 'volume', down: 'leave' },
      { id: 'leave', keys: ['leave'], cols: 1, up: 'next' },
    ],
    first: { zone: 'controls', index: 1 },
    html: () => `<div class="cs-now">${cover(now.track?.art || now.track?.thumb)}<div><b>${esc(now.track?.title || 'Nothing playing')}</b><small>${esc(now.track?.artist || '')}</small></div></div>
      <div class="cs-prog"><i></i></div><div class="cs-times"><span></span><span></span></div>
      <div class="cs-ctl"><button aria-label="Previous" ${at('controls', 0)}>${ICON.prev}</button><button class="big" aria-label="${now.playing ? 'Pause' : 'Play'}" ${at('controls', 1)}>${now.playing ? ICON.pause : ICON.play}</button><button aria-label="Next" ${at('controls', 2)}>${ICON.next}</button></div>
      <button class="cs-vol" aria-label="Volume" ${at('volume', 0)}><span>Volume</span><span class="cs-prog"><i></i></span><span class="n"></span></button>
      <h2>${now.shuffle ? 'Queue (shuffled)' : 'Up next'}</h2>
      <div class="cs-scroll">${next.length ? next.map(({ t }, i) => `<button class="cs-row" ${at('next', i)}>${cover(t.thumb || t.art)}<span class="t"><b>${esc(t.title)}</b><small>${esc(t.artist)}</small></span></button>`).join('') : '<p class="cs-empty">Nothing after this.</p>'}</div>
      <button class="cs-btn cs-leave" ${at('leave', 0)}>Leave console mode</button>`,
    patch(el) {
      const n = bridge.now(), dur = (isFinite(n.duration) && n.duration) || n.track?.duration || 0, [a, b] = el.querySelectorAll('.cs-times span');
      el.querySelector('.cs-prog i').style.width = `${dur ? Math.min(100, n.position / dur * 100) : 0}%`;
      a.textContent = fmt(n.position); b.textContent = fmt(dur);
      el.querySelector('.cs-vol i').style.width = `${n.volume * 100}%`;
      el.querySelector('.cs-vol .n').textContent = Math.round(n.volume * 100);
    },
    key(action, zone) {
      if (zone !== 'volume' || (action !== 'left' && action !== 'right')) return false;
      bridge.setVolume(Math.round((bridge.now().volume + (action === 'left' ? -STEP : STEP)) * 100) / 100);
      return true;
    },
    select(z, i, e) {
      if (z === 'controls') {
        if (i === 0) return bridge.prev();
        if (i === 2) return bridge.next();
        return bridge.now().track ? bridge.toggle() : resumeQueue(bridge);
      }
      if (z === 'volume' && e?.detail) {   // a mouse click on the bar
        const r = e.currentTarget.querySelector('.cs-prog').getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right) bridge.setVolume(Math.round((e.clientX - r.left) / r.width * 100) / 100);
      }
      if (z === 'next') bridge.playIndex(next[i].i);
      if (z === 'leave') ctx.close();
    },
    art: () => now.track?.art || now.track?.thumb,
  };
}
