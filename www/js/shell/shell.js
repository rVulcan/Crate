// Crate Shell (console mode): a full-screen interface for a controller, keyboard or mouse.
// It has no player of its own. Everything goes through `bridge`, which app.js makes from the same functions
// normal Crate uses, so there is always one player and one queue.
import { move, restore } from './focus.js';
import { startControls } from './controls.js';
import { screens, SECTIONS } from './screens.js';
import { quickMenu } from './quick.js';
import { gameLibrary } from './games.js';
import { esc } from './util.js';

const CHUNK = 100;                       // rows added at a time to long lists
// Button prompts for Select, Back and Menu: [shown, name read aloud].
const shape = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const PROMPTS = {
  keys: [['Enter'], ['Esc'], ['Q']],
  xbox: [['A'], ['B'], ['Y']],
  ps: [[shape('M5 5l14 14M19 5L5 19'), 'Cross'], [shape('M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16z'), 'Circle'], [shape('M12 4l9 15.5H3z'), 'Triangle']],
};
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let shell = null;                        // everything that exists only while the shell is open

export const isOpen = () => !!shell;
export function openShell(bridge) {
  if (shell) return;
  const root = document.createElement('div');
  root.id = 'shell';
  root.innerHTML = `<div class="cs-bg"></div>
    <div class="cs-page"><header class="cs-top"><span class="cs-brand">Crate</span><nav>${SECTIONS.map(([id, name]) => `<button data-go="${id}" tabindex="-1">${name}</button>`).join('')}</nav><time></time></header>
    <main class="cs-main"></main>
    <footer class="cs-foot"><button class="cs-song" data-menu tabindex="-1"></button><span class="cs-hints"></span></footer></div>
    <div class="cs-shade" data-shade></div><aside class="cs-quick" aria-label="Quick menu"></aside>`;
  document.body.append(root);
  const $ = s => root.querySelector(s);
  const app = document.querySelector('.app'), cleanup = [];

  /* ---- what is showing ----
     A layer is a screen on the page, or the quick menu over it. `saved` remembers focus for each screen. */
  const saved = new Map();
  const layerOf = (el, screen) => ({ el, screen, pos: null, sig: null, places: saved.get(screen.id) || saved.set(screen.id, { zone: null, at: {} }).get(screen.id) });
  let stack = [], quick = null, device = 'keys';
  const page = () => stack.at(-1), layer = () => quick || page();

  const ctx = {
    bridge,
    games: gameLibrary(window.crateGames),
    go(name, arg) {
      closeQuick();
      const next = layerOf($('.cs-main'), screens[name](ctx, arg));
      stack = name === 'collection' || name === 'game' ? [...stack, next] : [next];
      draw(next, true);
    },
    back() {
      if (quick) return closeQuick();
      if (stack.length > 1) { stack.pop(); page().sig = null; draw(page(), true); }
      else if (page().screen.id !== 'home') ctx.go('home');
    },
    refresh: () => draw(layer()),
    openQuick() {
      if (quick) return;
      quick = layerOf($('.cs-quick'), quickMenu(ctx));
      quick.places.zone = null;              // always opens on Play / Pause
      root.classList.add('quick');
      $('.cs-page').inert = true;
      draw(quick, true);
      tickers();
    },
    close: () => closeShell(),
  };
  function closeQuick() {
    if (!quick) return;
    quick = null;
    root.classList.remove('quick');
    $('.cs-page').inert = false;
    tickers();
    if (page()?.pos) focusAt(page(), page().pos);
  }

  /* ---- drawing ---- */
  const zonesOf = l => l.screen.zones().map(z => ({ ...z, count: z.keys.length }));
  async function draw(l, entering) {
    await l.screen.load();
    if (!shell || l !== page() && l !== quick) return;       // moved on while it loaded
    if (l.screen.gone?.()) { stack.pop(); page().sig = null; return draw(page(), true); }   // it was removed from the library
    const sig = l.screen.sig();
    if (sig !== l.sig) {
      l.sig = sig;
      const scroll = entering ? 0 : l.el.querySelector('.cs-scroll')?.scrollTop || 0;
      const had = entering ? 0 : l.el.querySelector('[data-list]')?.childElementCount || 0, before = entering ? null : l.pos && { ...l.pos, key: l.places.at[l.pos.zone]?.key };
      const row = entering ? null : l.el.querySelector('.cs-tiles'), left = row && row.scrollLeft - (row.children[before?.index]?.offsetLeft || 0);
      l.el.innerHTML = l.screen.html();
      if (entering && !calm.matches) l.el.firstElementChild?.parentElement.animate([{ opacity: 0 }, { opacity: 1 }], 180);
      for (const box of l.el.querySelectorAll('[data-list]')) fill(l, box.dataset.list, Math.max(CHUNK, had));
      const zones = zonesOf(l), { places } = l;
      let zone = zones.find(z => z.id === places.zone && z.count);
      let index = zone ? restore(zone.keys, places.at[zone.id]) : 0;
      if (!zone) {
        const f = l.screen.first;
        zone = (f && zones.find(z => z.id === f.zone)) || zones.filter(z => z.count).at(l.screen.id === 'music' ? -1 : 0);
        index = f ? f.index : Math.max(0, restore(zone.keys, places.at[zone.id]));
      }
      l.pos = { zone: zone.id, index };
      fill(l, zone.id, index + CHUNK / 2);
      const box = l.el.querySelector('.cs-scroll'); if (box) box.scrollTop = scroll;
      // Same item as before: leave the scroll position alone, it may have been moved with the mouse.
      const same = before && before.zone === zone.id && before.key === zone.keys[index];
      if (l === layer()) focusAt(l, l.pos, true, same && (row || before.index === index));
      // Home's row: the focused tile stays where it was on screen, even when tiles were added before it.
      const tile = same && row && l.el.querySelector('.cs-tiles').children[index]; if (tile) l.el.querySelector('.cs-tiles').scrollLeft = left + tile.offsetLeft;
    }
    l.screen.patch?.(l.el);
    if (l !== quick) for (const b of root.querySelectorAll('[data-go]')) b.classList.toggle('sel', b.dataset.go === l.screen.section);
  }
  // Long lists: make sure rows up to `to` exist.
  function fill(l, zone, to) {
    const box = l.el.querySelector(`[data-list="${zone}"]`); if (!box) return;
    const have = box.childElementCount, total = l.screen.zones().find(z => z.id === zone).keys.length;
    if (have < Math.min(to, total)) box.insertAdjacentHTML('beforeend', l.screen.rows(zone, have, Math.min(total, Math.ceil(to / CHUNK) * CHUNK)));
  }

  /* ---- focus ---- */
  function focusAt(l, pos, jump, byMouse) {
    l.pos = pos;
    const keys = l.screen.zones().find(z => z.id === pos.zone)?.keys || [];
    l.places.zone = pos.zone; l.places.at[pos.zone] = { key: keys[pos.index], index: pos.index };
    fill(l, pos.zone, pos.index + CHUNK / 2);
    root.querySelectorAll('.on').forEach(e => e.classList.remove('on'));
    const el = l.el.querySelector(`[data-z="${pos.zone}"][data-i="${pos.index}"]`);
    if (el) {
      el.classList.add('on');
      if (document.activeElement !== el) el.focus({ preventScroll: true });
      if (!byMouse) {
        const behavior = jump || calm.matches ? 'auto' : 'smooth';
        // The first row brings the page header back into view with it.
        if (pos.zone === 'buttons') l.el.querySelector('.cs-scroll')?.scrollTo({ top: 0, behavior });
        else el.scrollIntoView({ block: 'nearest', inline: 'center', behavior });
      }
    }
    if (l !== quick) tint(l.screen.art(pos.zone, pos.index));
  }
  function step(dir) {
    const l = layer(), memory = Object.fromEntries(Object.entries(l.places.at).map(([z, p]) => [z, p.index]));
    const next = move(zonesOf(l), l.pos, dir, memory);
    if (next.zone !== l.pos.zone || next.index !== l.pos.index) focusAt(l, next);
  }
  function section(delta) {
    if (quick) return;
    const i = SECTIONS.findIndex(([id]) => id === page().screen.section);
    ctx.go(SECTIONS[(i + delta + SECTIONS.length) % SECTIONS.length][0]);
  }
  function act(action, from) {
    if (from !== device) { device = from; hints(); }
    root.classList.add('nomouse');
    const l = layer(); if (!l?.pos) return;
    if (l.screen.key?.(action, l.pos.zone)) return;
    if (action === 'select') l.screen.select(l.pos.zone, l.pos.index);
    else if (action === 'back') ctx.back();
    else if (action === 'menu') quick ? closeQuick() : ctx.openQuick();
    else if (action === 'prevSection') section(-1);
    else if (action === 'nextSection') section(1);
    else step(action);
  }

  /* ---- mouse: moving focuses, clicking selects ---- */
  const spot = e => {
    const el = e.target.closest?.('[data-z]'), l = layer();
    return el && l?.el.contains(el) ? { el, l, pos: { zone: el.dataset.z, index: +el.dataset.i } } : null;
  };
  root.addEventListener('pointermove', e => {
    if (!e.movementX && !e.movementY) return;                // the page scrolled under a still mouse
    root.classList.remove('nomouse');
    const s = spot(e);
    if (s && (s.pos.zone !== s.l.pos?.zone || s.pos.index !== s.l.pos.index)) focusAt(s.l, s.pos, false, true);
  });
  root.addEventListener('click', e => {
    if (e.target.closest('[data-shade]')) return closeQuick();
    const go = e.target.closest('[data-go]'); if (go) return ctx.go(go.dataset.go);
    if (e.target.closest('[data-menu]')) return ctx.openQuick();
    const s = spot(e); if (!s) return;
    focusAt(s.l, s.pos, false, true);
    s.l.screen.select(s.pos.zone, s.pos.index, { detail: e.detail, clientX: e.clientX, currentTarget: s.el });
  });

  // The wheel moves Home's row sideways, and long lists grow as they are scrolled.
  root.addEventListener('wheel', e => {
    const row = e.target.closest?.('.cs-tiles');
    if (row && Math.abs(e.deltaY) > Math.abs(e.deltaX)) row.scrollLeft += e.deltaY;
  }, { passive: true });
  root.addEventListener('scroll', e => {
    const box = e.target, l = layer(), list = box.querySelector?.('[data-list]');
    if (list && l?.el.contains(box) && box.scrollHeight - box.scrollTop - box.clientHeight < 2000) fill(l, list.dataset.list, list.childElementCount + 1);
  }, { capture: true, passive: true });

  /* ---- background in the focused cover's colours ---- */
  const tints = new Map();
  let tintT = 0, wanted = null;
  function tint(url) {
    url = url || '';
    if (url === wanted) return;
    wanted = url;
    clearTimeout(tintT);
    tintT = setTimeout(async () => {
      if (!tints.has(url)) tints.set(url, url ? await bridge.colors(url) : null);
      if (wanted !== url) return;                            // focus moved on while the cover loaded
      (tints.get(url) || ['', '', '']).forEach((c, i) => root.style.setProperty(`--cs${i + 1}`, c || null));
    }, 150);
  }

  /* ---- clock, current song, hints ---- */
  let clockT = 0, progT = 0;
  function clock() {
    $('time').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    clearTimeout(clockT); clockT = setTimeout(clock, 60000 - Date.now() % 60000 + 50);
  }
  function song() {
    const { track, playing } = bridge.now();
    $('.cs-song').innerHTML = track ? `<i class="${playing ? 'live' : ''}">♪</i> <b>${esc(track.title)}</b> · ${esc(track.artist)}${playing ? '' : ' · Paused'}` : '';
  }
  function hints() {
    $('.cs-hints').innerHTML = ['Select', 'Back', 'Menu'].map((t, i) => {
      const [show, name = show] = PROMPTS[device][i];
      return `<span><kbd class="${device}" aria-label="${name}">${show}</kbd>${t}</span>`;
    }).join('');
  }
  // Progress moves only while the quick menu is open, music is playing and the window can be seen.
  function tickers() {
    clearInterval(progT);
    if (quick && !document.hidden && bridge.now().playing) progT = setInterval(() => quick?.screen.patch(quick.el), 1000);
  }

  /* ---- open, and what to put back afterwards ---- */
  const onVis = () => { tickers(); if (!document.hidden) clock(); };
  document.addEventListener('visibilitychange', onVis);
  app.inert = true;
  document.documentElement.classList.add('shell-open');
  cleanup.push(
    bridge.onChange(() => { song(); tickers(); if (page()) draw(page()); if (quick) draw(quick); }),
    ctx.games.onChange(() => { if (page()) draw(page()); }),
    () => ctx.games.close(),
    startControls(act),
    () => document.removeEventListener('visibilitychange', onVis),
    () => { clearTimeout(clockT); clearTimeout(tintT); clearInterval(progT); },
    () => { app.inert = false; document.documentElement.classList.remove('shell-open'); root.remove(); },
    () => bridge.onClose(),
  );
  shell = { cleanup };
  clock(); song(); hints();
  ctx.go('home');
}

export function closeShell() {
  if (!shell) return;
  const { cleanup } = shell; shell = null;
  cleanup.forEach(fn => fn());
}
