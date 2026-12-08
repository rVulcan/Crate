// Jamendo: about 600,000 Creative Commons songs from independent artists. Free full songs for personal,
// non-commercial use with a free client ID from devportal.jamendo.com. Jamendo asks apps to credit it.
import { audioEngine as A } from './audio.js';

const KEY = 'crate.jamendo.client';
const API = 'https://api.jamendo.com/v3.0';
const client = () => localStorage.getItem(KEY) || '';

async function call(path, params = {}) {
  if (!client()) throw new Error('Add your Jamendo client ID under Services first');
  const q = new URLSearchParams({ client_id: client(), format: 'json', ...params });
  let r;
  try { r = await fetch(`${API}${path}/?${q}`); } catch { throw new Error("Can't reach Jamendo right now. Check your internet connection."); }
  if (!r.ok) throw new Error(`Jamendo answered ${r.status}`);
  const j = await r.json();
  if (j.headers?.status !== 'success') throw new Error(`Jamendo: ${j.headers?.error_message || 'request failed'}`);
  return j.results || [];
}

const toTrack = t => ({
  provider: 'jamendo', id: String(t.id), title: t.name, artist: t.artist_name,
  artists: [{ id: String(t.artist_id), name: t.artist_name }], album: t.album_name || '', albumId: t.album_id ? String(t.album_id) : undefined,
  art: t.album_image || t.image || null, thumb: t.image || t.album_image || null, duration: (t.duration || 0) * 1000,
  stream: t.audio,
});
const toAlbum = a => ({
  provider: 'jamendo', id: String(a.id), title: a.name, artist: a.artist_name, artistId: String(a.artist_id),
  art: a.image, thumb: a.image, year: (a.releasedate || '').slice(0, 4), count: undefined,
});

export const jamendo = {
  id: 'jamendo', name: 'Jamendo', color: 'var(--jamendo)',
  blurb: 'Free full songs from Jamendo\'s Creative Commons catalog of independent artists. Needs a free client ID.',
  ready: () => !!client(),
  getClient: client,
  setClient(id) { const v = String(id || '').trim(); if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); },
  async search(q) { return (await this.searchAll(q)).tracks; },
  async searchAll(q) {
    const [t, al, ar] = await Promise.all([
      call('/tracks', { search: q, limit: 20, audioformat: 'mp32', imagesize: 300, include: 'musicinfo' }),
      call('/albums', { namesearch: q, limit: 10, imagesize: 300 }).catch(() => []),
      call('/artists', { namesearch: q, limit: 6 }).catch(() => []),
    ]);
    return {
      tracks: t.filter(x => x.audiodownload_allowed !== false || x.audio).map(toTrack), albums: al.map(toAlbum),
      artists: ar.map(a => ({ provider: 'jamendo', id: String(a.id), name: a.name, art: a.image || null })),
    };
  },
  async album(id) {
    const [[a], t] = await Promise.all([call('/albums', { id, imagesize: 600 }), call('/tracks', { album_id: id, order: 'position', limit: 100, audioformat: 'mp32', imagesize: 600 })]);
    if (!a) throw new Error('Album not found');
    return { ...toAlbum(a), count: t.length, tracks: t.map(toTrack) };
  },
  async artist(id) {
    const [[a], t, al] = await Promise.all([
      call('/artists', { id }), call('/tracks', { artist_id: id, order: 'popularity_total', limit: 10, audioformat: 'mp32', imagesize: 300 }),
      call('/albums', { artist_id: id, limit: 50, imagesize: 300 }).catch(() => []),
    ]);
    if (!a) throw new Error('Artist not found');
    return { provider: 'jamendo', id, name: a.name, art: a.image || t[0]?.album_image || null, tracks: t.map(toTrack), albums: al.map(toAlbum), singles: [] };
  },
  async play(t) {
    let src = t.stream;
    if (!src) src = (await call('/tracks', { id: t.id, audioformat: 'mp32' }))[0]?.audio;
    if (!src) throw new Error('Jamendo has no stream for this song');
    return A.play(src);
  },
  pause: () => A.pause(), resume: () => A.resume(), seek: m => A.seek(m),
  stop: () => A.stop(), state: () => A.state(), setVolume: v => A.setVolume(v),
};
