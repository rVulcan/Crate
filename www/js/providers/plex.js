// Plex Media Server: your own music library through Plex. Playing music from your own server is free on the
// local network and, since 2025, remotely too (Plex left music out of the Plex Pass remote-play change).
// Two ways in: "Sign in with Plex" (Plex's PIN login, which finds your servers for you), or a server address
// with an optional Plex token for servers set to allow your home network without a sign-in.
import { audioEngine as A } from './audio.js';

const KEY = 'crate.plex';
const PLEX_TV = 'https://plex.tv';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } };
let cfg = load();

const clientId = () => {
  let id = localStorage.getItem('crate.deviceId');
  if (!id) { id = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('crate.deviceId', id); }
  return id;
};
const plexHeaders = token => ({
  Accept: 'application/json', 'X-Plex-Product': 'Crate', 'X-Plex-Version': '1.0', 'X-Plex-Client-Identifier': clientId(),
  'X-Plex-Platform': 'Web', 'X-Plex-Device-Name': 'Crate', ...(token ? { 'X-Plex-Token': token } : {}),
});
const base = c => c.url.replace(/\/+$/, '');
const tok = (c, sep = '?') => (c.token ? `${sep}X-Plex-Token=${encodeURIComponent(c.token)}` : '');

async function call(path, { method = 'GET', c = cfg } = {}) {
  if (!c) throw new Error('Connect Plex under Services first');
  let r;
  try { r = await fetch(base(c) + path, { method, headers: plexHeaders(c.token) }); }
  catch { throw new Error(`Can't reach ${base(c)}. Check the address, and that this device is on the same network.`); }
  if (r.status === 401) throw new Error('Plex needs you to sign in (or a token) for this server');
  if (!r.ok) throw new Error(`Plex answered ${r.status}`);
  const t = await r.text();
  return t ? (JSON.parse(t).MediaContainer || {}) : {};
}
async function plexTv(path, { method = 'GET', token } = {}) {
  let r;
  try { r = await fetch(PLEX_TV + path, { method, headers: plexHeaders(token) }); }
  catch { throw new Error("Can't reach plex.tv. Check your internet connection."); }
  if (!r.ok) throw new Error(`plex.tv answered ${r.status}`);
  return r.json();
}

const img = (thumb, size) => (thumb && cfg ? `${base(cfg)}/photo/:/transcode?width=${size}&height=${size}&minSize=1&url=${encodeURIComponent(thumb)}${tok(cfg, '&')}` : null);
const toTrack = m => ({
  provider: 'plex', id: String(m.ratingKey), title: m.title, artist: m.originalTitle || m.grandparentTitle || 'Unknown artist',
  artists: [{ id: m.grandparentRatingKey ? String(m.grandparentRatingKey) : undefined, name: m.originalTitle || m.grandparentTitle }],
  album: m.parentTitle || '', albumId: m.parentRatingKey ? String(m.parentRatingKey) : undefined,
  art: img(m.parentThumb || m.thumb, 600), thumb: img(m.parentThumb || m.thumb, 200), duration: m.duration || 0,
  part: m.Media?.[0]?.Part?.[0]?.key,
});
const toAlbum = m => ({
  provider: 'plex', id: String(m.ratingKey), title: m.title, artist: m.parentTitle || '', artistId: m.parentRatingKey ? String(m.parentRatingKey) : undefined,
  art: img(m.thumb, 600), thumb: img(m.thumb, 200), year: m.year ? String(m.year) : '', count: m.leafCount,
});
const meta = mc => mc.Metadata || [];

// Picks the first address of a server that answers from here: local addresses first, then remote, then Plex's relay.
async function pickConnection(server, token) {
  const order = [...(server.connections || [])].sort((a, b) => (b.local - a.local) || (a.relay - b.relay));
  for (const cn of order) {
    try { await call('/identity', { c: { url: cn.uri, token } }); return cn.uri; } catch {}
  }
  throw new Error(`Found ${server.name} but couldn't reach it from this device`);
}

export const plex = {
  id: 'plex', name: 'Plex', color: 'var(--plex)',
  blurb: 'Full songs from your own Plex Media Server. Sign in with your Plex account and Crate finds your server.',
  ready: () => !!cfg,
  info: () => (cfg ? { url: cfg.url, user: cfg.user || 'Plex', server: cfg.server || '' } : null),
  // Address + optional token (servers that allow your home network without a sign-in, or a token you copied).
  async connect(address, _user, token) {
    let u = String(address || '').trim();
    if (!u) throw new Error('Enter your Plex server address');
    if (!/^https?:\/\//i.test(u)) u = `http://${u}`;
    if (!/:\d+$/.test(u.replace(/\/+$/, ''))) u = `${u.replace(/\/+$/, '')}:32400`;
    const next = { url: u.replace(/\/+$/, ''), token: String(token || '').trim() };
    await call('/library/sections', { c: next });   // proves the address and the access work
    const id = await call('/identity', { c: next });
    next.server = `Plex Media Server ${id.version || ''}`.trim();
    cfg = next; localStorage.setItem(KEY, JSON.stringify(cfg));
    return cfg.server;
  },
  // Plex's own PIN sign-in: opens Plex's sign-in page, waits for you to approve, then finds your server.
  async signIn(open = u => window.open(u, '_blank'), { wait = 2000, tries = 150 } = {}) {
    const pin = await plexTv('/api/v2/pins?strong=true', { method: 'POST' });
    open(`https://app.plex.tv/auth#?${new URLSearchParams({ clientID: clientId(), code: pin.code, 'context[device][product]': 'Crate' })}`);
    let token = null;
    for (let i = 0; i < tries && !token; i++) {
      await new Promise(r => setTimeout(r, wait));
      token = (await plexTv(`/api/v2/pins/${pin.id}`)).authToken || null;
    }
    if (!token) throw new Error('Plex sign-in timed out. Try again.');
    const [user, resources] = await Promise.all([plexTv('/api/v2/user', { token }).catch(() => ({})), plexTv('/api/v2/resources?includeHttps=1&includeRelay=1', { token })]);
    const servers = resources.filter(r => String(r.provides).split(',').includes('server'));
    if (!servers.length) throw new Error('Signed in, but this Plex account has no server');
    const server = servers.find(s => s.owned) || servers[0];
    const url = await pickConnection(server, server.accessToken || token);
    cfg = { url, token: server.accessToken || token, user: user.username || user.title || 'Plex', server: server.name };
    localStorage.setItem(KEY, JSON.stringify(cfg));
    return cfg.server;
  },
  disconnect() { cfg = null; localStorage.removeItem(KEY); },
  async search(s) { return (await this.searchAll(s)).tracks; },
  async searchAll(s) {
    const hubs = (await call(`/hubs/search?${new URLSearchParams({ query: s, limit: 20 })}`)).Hub || [];
    const hub = t => meta(hubs.find(h => h.type === t) || {});
    return {
      tracks: hub('track').map(toTrack), albums: hub('album').slice(0, 10).map(toAlbum),
      artists: hub('artist').slice(0, 6).map(a => ({ provider: 'plex', id: String(a.ratingKey), name: a.title, art: img(a.thumb, 300) })),
    };
  },
  async album(id) {
    const [a] = meta(await call(`/library/metadata/${id}`));
    if (!a) throw new Error('Album not found');
    const t = meta(await call(`/library/metadata/${id}/children`)).map(toTrack);
    return { ...toAlbum({ ...a, leafCount: a.leafCount ?? t.length }), tracks: t };
  },
  async artist(id) {
    const [a] = meta(await call(`/library/metadata/${id}`));
    if (!a) throw new Error('Artist not found');
    const [albums, all] = await Promise.all([call(`/library/metadata/${id}/children`), call(`/library/metadata/${id}/allLeaves`)]);
    const list = meta(albums).map(toAlbum);
    const top = meta(all).sort((x, y) => (y.viewCount || 0) - (x.viewCount || 0)).slice(0, 10).map(toTrack);
    return {
      provider: 'plex', id: String(id), name: a.title, art: img(a.thumb, 600) || list[0]?.art || null,
      tracks: top, albums: list.filter(x => (x.count ?? 4) > 3), singles: list.filter(x => (x.count ?? 4) <= 3),
    };
  },
  async playlists() {
    const ls = meta(await call('/playlists?playlistType=audio')).filter(p => !p.smart || p.leafCount < 1000);
    return Promise.all(ls.map(async p => ({
      id: 'px-' + p.ratingKey, name: p.title, by: 'Plex', source: 'plex',
      tracks: meta(await call(`/playlists/${p.ratingKey}/items`)).filter(m => m.type === 'track').map(toTrack),
    })));
  },
  async play(t) {
    if (!cfg) throw new Error('Connect Plex under Services first');
    let part = t.part;
    if (!part) part = meta(await call(`/library/metadata/${t.id}`))[0]?.Media?.[0]?.Part?.[0]?.key;
    if (!part) throw new Error('Plex has no file for this song');
    // Tell Plex what's playing (play counts, "Now Playing"); never blocks playback.
    call(`/:/timeline?${new URLSearchParams({ ratingKey: t.id, key: `/library/metadata/${t.id}`, state: 'playing', time: 0, duration: t.duration || 0 })}`).catch(() => {});
    return A.play(`${base(cfg)}${part}${tok(cfg)}`);
  },
  pause: () => A.pause(), resume: () => A.resume(), seek: m => A.seek(m),
  stop: () => A.stop(), state: () => A.state(), setVolume: v => A.setVolume(v),
};
