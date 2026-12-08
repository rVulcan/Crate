// SoundCloud: full songs where the uploader allows it, plus 30-second previews of SoundCloud Go+ tracks.
// Needs your own SoundCloud app (client ID + secret). Registering an app currently requires SoundCloud Artist Pro,
// and each app gets about 15,000 plays a day. Uses SoundCloud's app-only sign-in (client credentials), so it
// searches and plays public tracks; your own likes and playlists would need the full user sign-in later.
import { audioEngine as A } from './audio.js';

const KEY = 'crate.soundcloud';
const API = 'https://api.soundcloud.com';
const TOKEN_URL = 'https://secure.soundcloud.com/oauth/token';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } };
let cfg = load();
const save = () => (cfg ? localStorage.setItem(KEY, JSON.stringify(cfg)) : localStorage.removeItem(KEY));

async function token(force = false) {
  if (!cfg) throw new Error('Add your SoundCloud app under Services first');
  if (!force && cfg.token && cfg.expires > Date.now() + 60000) return cfg.token;
  let r;
  try {
    r = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${btoa(`${cfg.id}:${cfg.secret}`)}`, Accept: 'application/json; charset=utf-8' },
      body: 'grant_type=client_credentials',
    });
  } catch { throw new Error("Can't reach SoundCloud right now. Check your internet connection."); }
  if (r.status === 401 || r.status === 400) throw new Error('SoundCloud refused this client ID and secret');
  if (!r.ok) throw new Error(`SoundCloud answered ${r.status}`);
  const j = await r.json();
  cfg.token = j.access_token; cfg.expires = Date.now() + (j.expires_in || 3600) * 1000; save();
  return cfg.token;
}
async function call(path, params = {}, retry = true) {
  const q = new URLSearchParams(params);
  let r;
  try { r = await fetch(`${API}${path}${q.toString() ? `?${q}` : ''}`, { headers: { Authorization: `OAuth ${await token()}`, Accept: 'application/json; charset=utf-8' } }); }
  catch (e) { if (/SoundCloud/.test(e.message)) throw e; throw new Error("Can't reach SoundCloud right now. Check your internet connection."); }
  if (r.status === 401 && retry) { await token(true); return call(path, params, false); }
  if (r.status === 429) throw new Error("SoundCloud's daily play limit for this app is used up. It resets within a day.");
  if (!r.ok) throw new Error(`SoundCloud answered ${r.status}`);
  return r.json();
}

const big = u => (u ? u.replace('-large.', '-t500x500.') : null);
const toTrack = t => ({
  provider: 'soundcloud', id: t.urn || String(t.id), title: t.title, artist: t.user?.username || 'Unknown artist',
  artists: [{ id: t.user?.urn || String(t.user?.id || ''), name: t.user?.username }], album: '',
  art: big(t.artwork_url || t.user?.avatar_url), thumb: t.artwork_url || t.user?.avatar_url || null,
  duration: (t.access === 'preview' ? 30000 : t.duration) || 0, preview: t.access === 'preview',
});
const toAlbum = p => ({
  provider: 'soundcloud', id: p.urn || String(p.id), title: p.title, artist: p.user?.username || '', artistId: p.user?.urn || String(p.user?.id || ''),
  art: big(p.artwork_url), thumb: p.artwork_url, year: (p.release_date || p.created_at || '').slice(0, 4), count: p.track_count,
});
const list = j => (Array.isArray(j) ? j : j?.collection || []);
const playable = t => t.access !== 'blocked' && t.streamable !== false;

export const soundcloud = {
  id: 'soundcloud', name: 'SoundCloud', color: 'var(--soundcloud)',
  blurb: 'Songs from SoundCloud: full length where the artist allows it, 30-second previews of Go+ songs. Needs your own SoundCloud app.',
  ready: () => !!cfg,
  info: () => (cfg ? { id: cfg.id } : null),
  async connect(id, secret) {
    id = String(id || '').trim(); secret = String(secret || '').trim();
    if (!id || !secret) throw new Error('Enter both the client ID and the client secret');
    const prev = cfg; cfg = { id, secret };
    try { await token(true); } catch (e) { cfg = prev; save(); throw e; }
    save();
  },
  disconnect() { cfg = null; save(); },
  async search(q) { return (await this.searchAll(q)).tracks; },
  async searchAll(q) {
    const [t, p, u] = await Promise.all([
      call('/tracks', { q, limit: 20, linked_partitioning: true, access: 'playable,preview' }),
      call('/playlists', { q, limit: 10, linked_partitioning: true, show_tracks: false }).catch(() => []),
      call('/users', { q, limit: 6, linked_partitioning: true }).catch(() => []),
    ]);
    return {
      tracks: list(t).filter(playable).map(toTrack), albums: list(p).map(toAlbum),
      artists: list(u).map(a => ({ provider: 'soundcloud', id: a.urn || String(a.id), name: a.username, art: big(a.avatar_url) })),
    };
  },
  async album(id) {
    const p = await call(`/playlists/${encodeURIComponent(id)}`, { show_tracks: true });
    return { ...toAlbum(p), tracks: (p.tracks || []).filter(playable).map(toTrack) };
  },
  async artist(id) {
    const e = encodeURIComponent(id);
    const [u, t, p] = await Promise.all([call(`/users/${e}`), call(`/users/${e}/tracks`, { limit: 20, linked_partitioning: true, access: 'playable,preview' }), call(`/users/${e}/playlists`, { limit: 20, linked_partitioning: true, show_tracks: false }).catch(() => [])]);
    return { provider: 'soundcloud', id, name: u.username, art: big(u.avatar_url), tracks: list(t).filter(playable).slice(0, 10).map(toTrack), albums: list(p).map(toAlbum), singles: [] };
  },
  async play(t) {
    // The streams endpoint answers with short-lived stream addresses; the plain MP3 one plays everywhere.
    const s = await call(`/tracks/${encodeURIComponent(t.id)}/streams`);
    const src = s.http_mp3_128_url || s.preview_mp3_128_url;
    if (!src) throw new Error('SoundCloud has no playable stream for this song here');
    return A.play(src);
  },
  pause: () => A.pause(), resume: () => A.resume(), seek: m => A.seek(m),
  stop: () => A.stop(), state: () => A.state(), setVolume: v => A.setVolume(v),
};
