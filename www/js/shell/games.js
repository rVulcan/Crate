// Games in console mode: the list of installed Steam games, the Games grid and a game's page.
// The Windows app (window.crateGames, see electron/games.js) does the reading and starting.
import { esc, cover, at, ICON } from './util.js';

const COLS = 6, MAX_HOME = 4;

// One list shared by every screen. Nothing waits for it, because a sleeping drive can take seconds to answer:
// screens draw what is known and are told when it changes.
export function gameLibrary(api) {
  const told = new Set(), tell = () => told.forEach(fn => fn());
  let reading = null, again = false, later = 0;
  const lib = {
    status: api ? 'loading' : 'noapp',   // loading, ready, nosteam, error, noapp
    games: [], active: null,             // active: { id, state }: starting, running, updating, opening, updated or failed
    onChange(fn) { told.add(fn); return () => told.delete(fn); },
    refresh() {
      if (!api) return;
      if (reading) { again = true; return reading; }
      reading = api.list().then(r => {
        lib.status = r.steam ? 'ready' : 'nosteam'; lib.games = r.games;
        if (r.active && !lib.active) lib.active = r.active;
      }, () => { if (lib.status !== 'ready') lib.status = 'error'; })
        .then(() => { reading = null; tell(); if (again) { again = false; return lib.refresh(); } });
      return reading;
    },
    play(id) {
      if (busy(lib.active, id)) return;
      const update = lib.games.find(g => g.id === id)?.updateNeeded && !(lib.active?.id === id && lib.active.state === 'updated');
      lib.active = { id, state: update ? 'updating' : 'starting' }; tell();
      api.play(id).catch(() => { if (lib.active?.id === id) { lib.active = { id, state: 'failed' }; tell(); } });
    },
    close() { clearTimeout(later); stop(); },
  };
  const stop = api ? api.onState(s => {
      lib.active = s.state === 'closed' ? null : s; tell();
      if (s.state !== 'closed' && s.state !== 'updated') return;                      // "last played" has changed; Steam may write it a little later
      lib.refresh(); clearTimeout(later); later = setTimeout(lib.refresh, 5000);
    }) : () => {};
  lib.refresh();
  return lib;
}
const busy = (active, id) => active?.id === id && active.state !== 'failed' && active.state !== 'updated';

// What the one button on a game's page says.
export function playState(game, active) {
  if (busy(active, game.id)) return {
    running: { text: 'Running', note: '' },
    updating: { text: 'Updating…', note: 'Steam is updating the game, and may open it when the update is done.' },
    opening: { text: 'Starting…', note: 'Update finished. Steam may ask for permission before the game opens.' },
  }[active.state] || { text: 'Starting…', note: 'Steam is starting the game.' };
  const mine = active?.id === game.id && active.state;
  if (mine === 'updated') return { text: 'Play', note: 'Update finished. Ready to play.' };
  if (game.updateNeeded) return { text: 'Update', note: mine ? "The update didn't start. Steam may need your attention." : 'This game needs an update before you can play.' };
  if (mine) return { text: 'Play', note: "The game didn't start. Steam may need your attention." };
  return { text: 'Play', note: '' };
}
export function playedText(ms, now = Date.now()) {
  if (!ms) return 'Never played';
  const midnight = d => new Date(d).setHours(0, 0, 0, 0), days = Math.round((midnight(now) - midnight(ms)) / 864e5);
  return days <= 0 ? 'Played today' : days === 1 ? 'Played yesterday' : `Played ${new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}`;
}

export const gameSource = lib => ({
  id: 'games',
  async list() { return (lib?.games || []).filter(g => g.lastPlayed).slice(0, MAX_HOME).map(g => ({ key: g.id, kind: 'game', title: g.name, sub: playedText(g.lastPlayed), art: g.art })); },
  open(tile, ctx) { ctx.go('game', { id: tile.key }); },
});

const SAY = {
  loading: ['Games', 'Looking for your Steam games…'],
  noapp: ['Games', 'Your Steam games show up here in Crate for Windows.'],
  nosteam: ['Games', "Steam isn't installed on this PC. Install it, and your games will show up here."],
  error: ['Games', "Crate couldn't read Steam's library. Your music isn't affected."],
  ready: ['Games', 'No installed Steam games yet. Install one in Steam, and it will show up here.'],
};
// A game without a picture shows its name instead.
const art = g => cover(g.art, `<span class="nm">${esc(g.name)}</span>`);

function games(ctx) {
  const lib = ctx.games;
  let list = [], status = '';
  lib.refresh();                                             // something may have been installed since
  return {
    id: 'games', section: 'games',
    load() { list = lib.games; status = lib.status; },
    sig: () => JSON.stringify(list.length ? list : status),
    zones: () => list.length ? [{ id: 'games', keys: list.map(g => g.id), cols: COLS }] : [{ id: 'buttons', keys: ['home'], cols: 1 }],
    html: () => list.length ? '<div class="cs-scroll"><div class="cs-grid cs-games" data-list="games"></div></div>'
      : `<div class="cs-soon">${ICON.games}<h1>${SAY[status][0]}</h1><p>${SAY[status][1]}</p><button class="cs-btn" ${at('buttons', 0)}>Back to Home</button></div>`,
    rows: (z, a, b) => list.slice(a, b).map((g, j) => `<button class="cs-card" ${at('games', a + j)}>${art(g)}<b>${esc(g.name)}</b><small>${g.updateNeeded ? 'Update needed' : playedText(g.lastPlayed)}</small></button>`).join(''),
    select: (z, i) => z === 'games' ? ctx.go('game', { id: list[i].id }) : ctx.go('home'),
    art: (z, i) => z === 'games' ? list[i]?.art : '',
  };
}

function game(ctx, { id }) {
  const lib = ctx.games;
  let g = null, st = null;
  return {
    id: `game:${id}`, section: 'games',
    load() { g = lib.games.find(x => x.id === id) || null; st = g && playState(g, lib.active); },
    gone: () => !g,
    sig: () => JSON.stringify([g, st]),
    zones: () => [{ id: 'play', keys: ['play'], cols: 1 }],
    html: () => `<div class="cs-game">${g.hero ? `<img class="hero" src="${esc(g.hero)}" alt="" draggable="false">` : ''}
      <div class="info"><h1>${esc(g.name)}</h1><p>${playedText(g.lastPlayed)}</p><button class="cs-btn" ${at('play', 0)}>${st.text === 'Play' ? ICON.play : ''}${st.text}</button><p class="note" role="status">${st.note}</p></div></div>`,
    select: () => lib.play(id),
    art: () => g?.hero || g?.art,
  };
}
export const gameScreens = { games, game };
