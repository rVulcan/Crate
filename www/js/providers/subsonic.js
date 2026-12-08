// Your own music server: anything that speaks the Subsonic / OpenSubsonic API (Navidrome, Gonic, Airsonic-Advanced,
// Ampache, LMS, Nextcloud Music, Funkwhale and others). Full songs at full quality, no developer program needed.
// Crate never keeps the password: it stores the server's salted token (md5(password + salt)) instead.
import { audioEngine as A } from './audio.js';

const KEY = 'crate.subsonic';
const API = '1.16.1';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } };
let cfg = load();

// Small MD5 (RFC 1321) for Subsonic's token login; browsers' WebCrypto has no MD5.
function md5(str) {
  const bytes = new TextEncoder().encode(str);
  const n = (((bytes.length + 8) >> 6) + 1) * 16;
  const w = new Array(n).fill(0);
  for (let i = 0; i < bytes.length; i++) w[i >> 2] |= bytes[i] << ((i % 4) * 8);
  w[bytes.length >> 2] |= 0x80 << ((bytes.length % 4) * 8);
  w[n - 2] = bytes.length * 8;
  const K = [], S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0;
  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let o = 0; o < n; o += 16) {
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      const r = i >> 4;
      let f, g;
      if (r === 0) { f = (b & c) | (~b & d); g = i; }
      else if (r === 1) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (r === 2) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const s = S[r * 4 + (i % 4)];
      const x = (a + f + K[i] + w[o + g]) | 0;
      a = d; d = c; c = b; b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  return [a0, b0, c0, d0].map(v => [0, 8, 16, 24].map(s => ((v >>> s) & 255).toString(16).padStart(2, '0')).join('')).join('');
}

const base = c => c.url.replace(/\/+$/, '');
const auth = c => `u=${encodeURIComponent(c.user)}&t=${c.t}&s=${c.s}&v=${API}&c=crate`;
const url = (c, method, params = {}) => {
  const q = Object.entries(params).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('');
  return `${base(c)}/rest/${method}?${auth(c)}${q}`;
};
async function call(method, params, c = cfg) {
  if (!c) throw new Error('Connect your music server under Services first');
  let r;
  try { r = await fetch(url(c, method, { ...params, f: 'json' })); }
  catch { throw new Error(`Can't reach ${base(c)}. Check the address, and that this device is on the same network.`); }
  if (!r.ok) throw new Error(`Music server answered ${r.status}`);
  const j = (await r.json())['subsonic-response'];
  if (!j || j.status !== 'ok') throw new Error(`Music server: ${j?.error?.message || 'unknown error'}`);
  return j;
}
const art = (id, size) => (id && cfg ? url(cfg, 'getCoverArt.view', { id, size }) : '');
const toTrack = s => ({
  provider: 'subsonic', id: String(s.id), title: s.title, artist: s.artist || s.displayArtist || 'Unknown artist',
  artists: s.artists?.length ? s.artists.map(a => ({ id: String(a.id), name: a.name })) : [{ id: s.artistId ? String(s.artistId) : undefined, name: s.artist }],
  album: s.album || '', albumId: s.albumId ? String(s.albumId) : undefined,
  art: art(s.coverArt, 600), thumb: art(s.coverArt, 200), duration: (s.duration || 0) * 1000,
});
const toAlbum = a => ({
  provider: 'subsonic', id: String(a.id), title: a.name || a.title, artist: a.artist, artistId: a.artistId ? String(a.artistId) : undefined,
  art: art(a.coverArt, 600), thumb: art(a.coverArt, 200), year: a.year ? String(a.year) : '', count: a.songCount,
});
const songs = j => (j.song || j.entry || []).filter(s => !s.isVideo);   // albums use song, playlists use entry

export const subsonic = {
  id: 'subsonic', name: 'Music server', color: 'var(--subsonic)',
  blurb: 'Full songs from your own music server: Navidrome, Gonic, Airsonic, Ampache or anything else that speaks the Subsonic API. Free, no developer account.',
  ready: () => !!cfg,
  info: () => (cfg ? { url: cfg.url, user: cfg.user, server: cfg.server || '' } : null),
  // Checks the login with the server before saving it. Only the salted token is kept.
  async connect(address, user, password) {
    let u = String(address || '').trim();
    if (!u) throw new Error('Enter your server address');
    if (!/^https?:\/\//i.test(u)) u = `http://${u}`;
    const s = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
    const next = { url: u.replace(/\/+$/, ''), user: String(user || '').trim(), s, t: md5(String(password || '') + s) };
    const j = await call('ping.view', {}, next);
    next.server = [j.type, j.serverVersion].filter(Boolean).join(' ');
    cfg = next; localStorage.setItem(KEY, JSON.stringify(cfg));
    return cfg.server;
  },
  disconnect() { cfg = null; localStorage.removeItem(KEY); },
  async search(q) { return (await this.searchAll(q)).tracks; },
  async searchAll(q) {
    const r = (await call('search3.view', { query: q, songCount: 20, albumCount: 10, artistCount: 6 })).searchResult3 || {};
    return {
      tracks: songs(r).map(toTrack),
      albums: (r.album || []).map(toAlbum),
      artists: (r.artist || []).map(a => ({ provider: 'subsonic', id: String(a.id), name: a.name, art: art(a.coverArt, 300) || null })),
    };
  },
  async album(id) {
    const a = (await call('getAlbum.view', { id })).album;
    if (!a) throw new Error('Album not found');
    return { ...toAlbum(a), tracks: songs(a).map(toTrack) };
  },
  async artist(id) {
    const a = (await call('getArtist.view', { id })).artist;
    if (!a) throw new Error('Artist not found');
    const list = (a.album || []).map(toAlbum);
    // Top songs need last.fm on most servers; fall back to the first album's songs.
    let top = [];
    try { top = songs((await call('getTopSongs.view', { artist: a.name, count: 10 })).topSongs || {}).map(toTrack); } catch {}
    if (!top.length && list[0]) top = (await this.album(list[0].id).catch(() => ({ tracks: [] }))).tracks.slice(0, 10);
    return {
      provider: 'subsonic', id: String(id), name: a.name, art: art(a.coverArt, 600) || list[0]?.art || null,
      tracks: top, albums: list.filter(x => (x.count || 0) > 3), singles: list.filter(x => (x.count || 0) <= 3),
    };
  },
  // Playlists saved on the server, for a later "sync from server" step like Spotify's.
  async playlists() {
    const ls = (await call('getPlaylists.view')).playlists?.playlist || [];
    return Promise.all(ls.map(async p => ({ id: 'ss-' + p.id, name: p.name, by: p.owner || 'Music server', source: 'subsonic', tracks: songs((await call('getPlaylist.view', { id: p.id })).playlist || {}).map(toTrack) })));
  },
  play(t) {
    if (!cfg) throw new Error('Connect your music server under Services first');
    // Scrobble "now playing" so the server's play counts stay right; never blocks playback.
    call('scrobble.view', { id: t.id, submission: false }).catch(() => {});
    return A.play(url(cfg, 'stream.view', { id: t.id }));
  },
  pause: () => A.pause(), resume: () => A.resume(), seek: ms => A.seek(ms),
  stop: () => A.stop(), state: () => A.state(), setVolume: v => A.setVolume(v),
};

export { md5 as _md5 };
