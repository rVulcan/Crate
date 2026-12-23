// Console mode's screens. Each one is made by a function (ctx, arg) and gives the shell:
//   id        remembers focus under this name
//   section   which top-bar section is lit
//   load()    reads fresh data (called before every draw)
//   sig()     a string that changes when the screen has to be redrawn
//   zones()   [{ id, keys, cols, up, down, left, right }] for focus.js; keys name the items
//   html(), select(zone, index), art(zone, index)
//   rows(zone, from, to)   only for long lists: the shell adds rows as focus gets near them
//   gone()    true when what it shows no longer exists
import { homeSources } from './sources.js';
import { esc, fmt, keyOf, cover, at, ICON } from './util.js';

const COLS = 6;
const songs = n => `${n} song${n === 1 ? '' : 's'}`;
const artOf = c => c.art || c.thumb || c.tracks?.find(t => t.art || t.thumb)?.art || c.tracks?.find(t => t.thumb)?.thumb || '';
const trackRow = (t, zone, i, on) => `<button class="cs-row${on ? ' cur' : ''}" ${at(zone, i)}><span class="no">${i + 1}</span>${cover(t.thumb || t.art)}
  <span class="t"><b>${esc(t.title)}</b><small>${esc(t.artist)}</small></span><span class="dur">${t.duration ? fmt(t.duration) : ''}</span></button>`;

function home(ctx) {
  const sources = homeSources(ctx.bridge);
  let tiles = [];
  const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
  return {
    id: 'home', section: 'home',
    async load() {
      const lists = await Promise.all(sources.map(s => s.list().catch(() => [])));   // one failing source must not empty Home
      tiles = lists.flatMap((l, i) => l.map(tile => ({ tile, source: sources[i] })));
    },
    sig: () => JSON.stringify(tiles.map(x => x.tile)),
    zones: () => [{ id: 'tiles', keys: tiles.map(x => `${x.source.id}/${x.tile.key}`), cols: tiles.length }],
    html: () => `<h1 class="cs-hello">${greeting()}</h1><div class="cs-tiles">${tiles.map(({ tile: t }, i) => `<button class="cs-tile ${t.kind}" ${at('tiles', i)}>
      ${cover(t.art, ICON[t.key] || ICON.music)}<span class="cap"><b>${esc(t.title)}</b><small>${esc(t.sub)}</small></span></button>`).join('')}</div>`,
    select: (z, i) => tiles[i].source.open(tiles[i].tile, ctx),
    art: (z, i) => tiles[i]?.tile.art,
  };
}

const TABS = [['albums', 'Albums'], ['playlists', 'Playlists'], ['queue', 'Queue']];
let tab = 'albums';   // kept while Crate is open
function music(ctx) {
  const { bridge } = ctx;
  let items = [], current = '';
  const empty = { albums: 'No albums yet. Add whole albums from Search in Crate.', playlists: 'No playlists yet.', queue: 'The queue is empty.' };
  const card = (c, i) => `<button class="cs-card" ${at(tab, i)}>${cover(artOf(c))}<b>${esc(c.name)}</b><small>${esc(tab === 'albums' ? c.by : songs(c.tracks.length))}</small></button>`;
  const rows = (z, a, b) => items.slice(a, b).map((x, j) => tab === 'queue' ? trackRow(x, tab, a + j, a + j === current) : card(x, a + j)).join('');
  return {
    id: 'music', section: 'music',
    load() { items = tab === 'queue' ? bridge.queue() : bridge[tab](); current = bridge.now().index; },
    sig: () => JSON.stringify([tab, tab === 'queue' ? [current, items.map(keyOf)] : items.map(c => [c.id, c.name, artOf(c), c.tracks.length])]),
    // The list's zone is named after the tab, so each tab remembers its own place.
    zones: () => [{ id: 'tabs', keys: TABS.map(t => t[0]), cols: TABS.length, down: tab },
      { id: tab, keys: items.map(x => tab === 'queue' ? keyOf(x) : x.id), cols: tab === 'queue' ? 1 : COLS, up: 'tabs' }],
    html: () => `<div class="cs-tabs">${TABS.map(([id, name], i) => `<button class="cs-tab${id === tab ? ' sel' : ''}" ${at('tabs', i)}>${name}</button>`).join('')}</div>
      <div class="cs-scroll">${items.length ? `<div class="${tab === 'queue' ? 'cs-list' : 'cs-grid'}" data-list="${tab}"></div>` : `<p class="cs-empty">${empty[tab]}</p>`}</div>`,
    rows,
    select(z, i) {
      if (z === 'tabs') { tab = TABS[i][0]; return ctx.refresh(); }
      if (tab === 'queue') return bridge.playIndex(i);
      ctx.go('collection', { kind: tab, id: items[i].id });
    },
    art: (z, i) => z === 'tabs' ? '' : tab === 'queue' ? items[i]?.art || items[i]?.thumb : items[i] && artOf(items[i]),
  };
}

function collection(ctx, { kind, id }) {
  const { bridge } = ctx;
  let c = null, current = '';
  return {
    id: `collection:${kind}:${id}`, section: 'music',
    load() { c = bridge[kind]().find(x => x.id === id) || null; const t = bridge.now().track; current = t ? keyOf(t) : ''; },
    gone: () => !c,
    sig: () => JSON.stringify([c.name, current, c.tracks.map(keyOf)]),
    zones: () => [{ id: 'buttons', keys: c.tracks.length ? ['play', 'shuffle'] : ['back'], cols: c.tracks.length ? 2 : 1, down: 'tracks' },
      { id: 'tracks', keys: c.tracks.map(keyOf), cols: 1, up: 'buttons' }],
    html: () => `<div class="cs-scroll cs-coll"><header>${cover(artOf(c))}<div><h1>${esc(c.name)}</h1><p>${c.by ? `${esc(c.by)} · ` : ''}${songs(c.tracks.length)}</p>
      <div class="cs-btns">${c.tracks.length ? `<button class="cs-btn" ${at('buttons', 0)}>${ICON.play}Play</button><button class="cs-btn" ${at('buttons', 1)}>Shuffle</button>` : `<button class="cs-btn" ${at('buttons', 0)}>Back</button>`}</div></div></header>
      ${c.tracks.length ? '<div class="cs-list" data-list="tracks"></div>' : '<p class="cs-empty">No songs here yet.</p>'}</div>`,
    rows: (z, a, b) => c.tracks.slice(a, b).map((t, j) => trackRow(t, 'tracks', a + j, keyOf(t) === current)).join(''),
    select(z, i) {
      if (!c.tracks.length) return ctx.back();
      if (z === 'tracks') bridge.playList(c.tracks, i); else bridge.playList(c.tracks, 0, i === 1);
    },
    art: () => artOf(c),
  };
}

const placeholder = (id, title, text) => ctx => ({
  id, section: id, load() {}, sig: () => id,
  zones: () => [{ id: 'buttons', keys: ['home'], cols: 1 }],
  html: () => `<div class="cs-soon">${ICON[id]}<h1>${title}</h1><p>${text}</p><button class="cs-btn" ${at('buttons', 0)}>Back to Home</button></div>`,
  select: () => ctx.go('home'), art: () => '',
});

export const SECTIONS = [['home', 'Home'], ['games', 'Games'], ['music', 'Music'], ['web', 'Web'], ['settings', 'Settings']];
export const screens = {
  home, music, collection,
  games: placeholder('games', 'Coming in stage 2', 'Your Steam library and other games will show up here.'),
  web: placeholder('web', 'Web', 'A browser tile is planned for stage 3.'),
  settings: placeholder('settings', 'Settings', "Console settings are planned for stage 3. Leave console mode to change Crate's settings."),
};
