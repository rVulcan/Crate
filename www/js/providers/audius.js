// Audius: a free, open music platform (mostly independent artists, electronic and hip-hop heavy).
// Its public API needs no account or key, just an app name. Full songs, free.
import { audioEngine as A } from './audio.js';

const APP = 'crate';
let host = null;
// Audius runs many API nodes; api.audius.co lists the healthy ones.
async function node() {
  if (host) return host;
  let r;
  try { r = await fetch('https://api.audius.co'); } catch { throw new Error("Can't reach Audius right now. Check your internet connection."); }
  const list = (await r.json()).data || [];
  if (!list.length) throw new Error('Audius has no servers available right now');
  host = list[Math.floor(Math.random() * list.length)];
  return host;
}
async function call(path, params = {}) {
  const q = new URLSearchParams({ ...params, app_name: APP });
  let r;
  try { r = await fetch(`${await node()}/v1${path}?${q}`); }
  catch { host = null; throw new Error("Can't reach Audius right now. Check your internet connection."); }
  if (!r.ok) { if (r.status >= 500) host = null; throw new Error(`Audius answered ${r.status}`); }
  return (await r.json()).data;
}

const pic = (o, size) => o?.[size] || o?.['480x480'] || o?.['150x150'] || null;
const toTrack = t => ({
  provider: 'audius', id: t.id, title: t.title, artist: t.user?.name || 'Unknown artist',
  artists: [{ id: t.user?.id, name: t.user?.name }], album: '', art: pic(t.artwork, '480x480'), thumb: pic(t.artwork, '150x150'),
  duration: (t.duration || 0) * 1000,
});
const toAlbum = p => ({
  provider: 'audius', id: p.id, title: p.playlist_name, artist: p.user?.name || '', artistId: p.user?.id,
  art: pic(p.artwork, '480x480'), thumb: pic(p.artwork, '150x150'), year: '', count: p.track_count,
});
const playable = t => t.is_streamable !== false && !t.is_stream_gated && !t.is_delete;

export const audius = {
  id: 'audius', name: 'Audius', color: 'var(--audius)',
  blurb: 'Free full songs from Audius, an open platform for independent artists. No account needed.',
  // Off until you turn it on under Services, since its songs mix into your search results.
  ready: () => localStorage.getItem('crate.audius.on') === '1',
  setOn(on) { if (on) localStorage.setItem('crate.audius.on', '1'); else localStorage.removeItem('crate.audius.on'); },
  async search(q) { return (await this.searchAll(q)).tracks; },
  async searchAll(q) {
    const [t, p, u] = await Promise.all([
      call('/tracks/search', { query: q, limit: 20 }),
      call('/playlists/search', { query: q, limit: 10 }).catch(() => []),
      call('/users/search', { query: q, limit: 6 }).catch(() => []),
    ]);
    return {
      tracks: (t || []).filter(playable).map(toTrack),
      albums: (p || []).map(toAlbum),
      artists: (u || []).map(a => ({ provider: 'audius', id: a.id, name: a.name, art: pic(a.profile_picture, '480x480') })),
    };
  },
  async album(id) {
    const [p] = await call(`/playlists/${id}`);
    if (!p) throw new Error('Playlist not found');
    const t = await call(`/playlists/${id}/tracks`);
    return { ...toAlbum(p), tracks: (t || []).filter(playable).map(toTrack) };
  },
  async artist(id) {
    const [u, t, al] = await Promise.all([call(`/users/${id}`), call(`/users/${id}/tracks`, { sort: 'plays', limit: 20 }), call(`/users/${id}/albums`).catch(() => [])]);
    const list = (al || []).map(toAlbum);
    return {
      provider: 'audius', id, name: u.name, art: pic(u.profile_picture, '1000x1000'),
      tracks: (t || []).filter(playable).slice(0, 10).map(toTrack), albums: list, singles: [],
    };
  },
  async play(t) { return A.play(`${await node()}/v1/tracks/${t.id}/stream?app_name=${APP}`); },
  pause: () => A.pause(), resume: () => A.resume(), seek: m => A.seek(m),
  stop: () => A.stop(), state: () => A.state(), setVolume: v => A.setVolume(v),
};
