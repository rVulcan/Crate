import { gameSource } from './games.js';
// What the home screen shows. Each source has list() -> tiles and open(tile, ctx), so another one can be added
// without changing the home screen.
// Tile: { key, title, sub, art, kind }   ctx: { bridge, go(name, arg), openQuick() }
const MAX_ALBUMS = 8;
const keyOf = t => `${t.provider}:${t.id}`;

// Crate remembers the queue between runs but not the place in it, so use the newest play that is still queued.
export function resumeIndex(queue, log) {
  if (!queue.length) return -1;
  const at = new Map();
  queue.forEach((t, i) => { if (!at.has(keyOf(t))) at.set(keyOf(t), i); });
  for (let i = log.length - 1; i >= 0; i--) if (at.has(log[i][0])) return at.get(log[i][0]);
  return 0;
}
// Starts the saved queue. False when there is nothing to start.
export function resumeQueue(bridge) {
  const i = resumeIndex(bridge.queue(), bridge.playLog());
  if (i < 0) return false;
  bridge.playIndex(i);
  return true;
}

const continueSource = bridge => ({
  id: 'continue',
  async list() {
    const queue = bridge.queue(), t = bridge.now().track || queue[resumeIndex(queue, bridge.playLog())];
    return [{ key: 'continue', kind: 'continue', title: 'Continue Listening', art: t?.art || t?.thumb,
      sub: t ? `${t.title} · ${t.artist}` : 'Nothing to continue yet. Pick something in Music.' }];
  },
  open(tile, ctx) {
    const { track, paused } = bridge.now();
    if (track) return paused ? bridge.toggle() : ctx.openQuick();
    if (!resumeQueue(bridge)) ctx.go('music');
  },
});
const albumSource = bridge => ({
  id: 'albums',
  async list() { return bridge.recentAlbums().slice(0, MAX_ALBUMS).map(a => ({ key: a.id, kind: 'album', title: a.name, sub: a.by || '', art: a.art || a.thumb })); },
  open(tile, ctx) { ctx.go('collection', { kind: 'albums', id: tile.key }); },
});
const SECTIONS = [['games', 'Games', 'Your Steam library'], ['music', 'Music', 'Albums, playlists and queue'], ['web', 'Web', 'Coming in stage 3'], ['settings', 'Settings', 'Coming in stage 3']];
const sectionSource = () => ({
  id: 'sections',
  async list() { return SECTIONS.map(([key, title, sub]) => ({ key, kind: 'section', title, sub })); },
  open(tile, ctx) { ctx.go(tile.key); },
});
export const homeSources = (bridge, games) => [continueSource(bridge), gameSource(games), albumSource(bridge), sectionSource()];
