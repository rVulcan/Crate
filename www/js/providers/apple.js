// Apple Music catalog via the public iTunes Search API: no account or key, 30-second previews.
import { audioEngine as A } from './audio.js';

const BASE = 'https://itunes.apple.com';
const big = u => u?.replace('100x100', '600x600');
const small = u => u?.replace('100x100', '200x200');
async function get(path) {
  const r = await fetch(`${BASE}${path}`);
  if (!r.ok) throw new Error('Apple Music lookup failed');
  return (await r.json()).results || [];
}
const toTrack = t => ({
  provider: 'apple', id: String(t.trackId), title: t.trackName, artist: t.artistName,
  artists: [{ id: String(t.artistId), name: t.artistName }],
  album: t.collectionName, albumId: t.collectionId ? String(t.collectionId) : undefined,
  art: big(t.artworkUrl100), thumb: small(t.artworkUrl100), duration: 30000, src: t.previewUrl,
  // For library cleanup: the full song's length (the preview is 30 s) and album details for tagging your files.
  trackMs: t.trackTimeMillis, trackNo: t.trackNumber, year: (t.releaseDate || '').slice(0, 4) || undefined,
  albumArtist: t.collectionArtistName || t.artistName,
});
const toAlbum = c => ({
  provider: 'apple', id: String(c.collectionId), title: c.collectionName, artist: c.artistName,
  artistId: String(c.artistId), art: big(c.artworkUrl100), thumb: small(c.artworkUrl100),
  year: (c.releaseDate || '').slice(0, 4), count: c.trackCount,
});
const playable = t => t.wrapperType === 'track' && t.previewUrl;

export const apple = {
  id: 'apple', name: 'Apple previews', color: 'var(--apple)',
  blurb: 'Search the Apple Music catalog and hear 30-second previews. Works with no account, so the app is useful the moment it opens.',
  ready: () => localStorage.getItem('crate.apple.off') !== '1',
  async search(q) {
    return (await get(`/search?media=music&entity=song&limit=12&term=${encodeURIComponent(q)}`)).filter(playable).map(toTrack);
  },
  // Songs, albums and artists in one go.
  async searchAll(q) {
    const term = encodeURIComponent(q);
    const [songs, albums, artists] = await Promise.all([
      get(`/search?media=music&entity=song&limit=12&term=${term}`),
      get(`/search?media=music&entity=album&limit=10&term=${term}`).catch(() => []),
      get(`/search?media=music&entity=musicArtist&limit=6&term=${term}`).catch(() => []),
    ]);
    return {
      tracks: songs.filter(playable).map(toTrack),
      albums: albums.filter(a => a.collectionId).map(toAlbum),
      artists: artists.filter(a => a.artistId).map(a => ({ provider: 'apple', id: String(a.artistId), name: a.artistName, art: null })),
    };
  },
  async album(id) {
    const res = await get(`/lookup?id=${encodeURIComponent(id)}&entity=song`);
    const head = res.find(r => r.wrapperType === 'collection');
    if (!head) throw new Error('Album not found');
    return { ...toAlbum(head), tracks: res.filter(playable).map(toTrack) };
  },
  async artist(id) {
    const [albums, songs] = await Promise.all([
      get(`/lookup?id=${encodeURIComponent(id)}&entity=album&limit=60`),
      get(`/lookup?id=${encodeURIComponent(id)}&entity=song&limit=20`).catch(() => []),
    ]);
    const head = albums.find(r => r.wrapperType === 'artist');
    if (!head) throw new Error('Artist not found');
    const list = albums.filter(r => r.wrapperType === 'collection').map(toAlbum);
    return {
      provider: 'apple', id: String(id), name: head.artistName, art: list[0]?.art || null,
      tracks: songs.filter(playable).map(toTrack).slice(0, 10),
      albums: list.filter(a => (a.count || 0) > 3), singles: list.filter(a => (a.count || 0) <= 3),
    };
  },
  play: t => A.play(t.src), pause: () => A.pause(), resume: () => A.resume(),
  seek: ms => A.seek(ms), stop: () => A.stop(), state: () => A.state(), setVolume: v => A.setVolume(v),
};
