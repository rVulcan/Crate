// Spotify: sign in with your own app's Client ID (PKCE, no secret needed).
// Desktop: plays inside Crate via the Web Playback SDK (Premium).
// Android: Spotify's SDK doesn't run in mobile browsers, so Crate remote-controls the Spotify app on your phone.
const K = { id: 'crate.spotify.client', tok: 'crate.spotify.token', ver: 'crate.spotify.verifier' };
const SCOPES = 'streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state user-library-read playlist-read-private playlist-read-collaborative';
const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
// Installed desktop/Android builds (Tauri, Capacitor) lack the DRM Spotify's in-page player needs.
const native = !!(window.__TAURI_INTERNALS__ || window.Capacitor?.isNativePlatform?.());
const connect = mobile || native;  // true: remote-control the Spotify app instead of playing in Crate
// Android app (Capacitor): Spotify's login stalls inside the app's built-in browser, so sign-in opens in
// Chrome (a Custom Tab) and Spotify sends you back with the crate://callback app link.
const capacitor = !!window.Capacitor?.isNativePlatform?.();
export const APP_LINK = 'crate://callback';
// location.origin is "null" for app schemes like tauri://, so build it by hand.
export const redirectUri = capacitor ? APP_LINK
  : `${location.protocol}//${location.host}${location.pathname.replace(/index\.html$/, '')}`;

// Call a Capacitor plugin (Browser, App) without a bundler: use its proxy if present, else the raw bridge.
export function capCall(plugin, method, opts = {}) {
  const C = window.Capacitor;
  const p = C?.Plugins?.[plugin];
  if (p && typeof p[method] === 'function') return Promise.resolve(p[method](opts));
  if (C?.nativePromise) return C.nativePromise(plugin, method, opts);
  return Promise.reject(new Error(`${plugin} plugin unavailable`));
}
export function capListen(plugin, eventName, cb) {
  const C = window.Capacitor;
  const p = C?.Plugins?.[plugin];
  if (p && typeof p.addListener === 'function') return p.addListener(eventName, cb);
  if (C?.nativeCallback) return C.nativeCallback(plugin, 'addListener', { eventName }, cb);
}

let sdk, deviceId, sdkP, onEnded = () => {}, vol = 0.8;
let snap = { position: 0, duration: 0, paused: true, at: 0, uri: null };
let playingUri = null, startedAt = 0, poll;

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const tokenData = () => { try { return JSON.parse(localStorage.getItem(K.tok)); } catch { return null; } };

async function tokenRequest(body) {
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: localStorage.getItem(K.id), ...body }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`Spotify sign-in: ${j.error_description || j.error}`);
  const prev = tokenData() || {};
  localStorage.setItem(K.tok, JSON.stringify({ access: j.access_token, refresh: j.refresh_token || prev.refresh, exp: Date.now() + (j.expires_in - 60) * 1000 }));
}

async function token() {
  const t = tokenData();
  if (!t) throw new Error('Connect Spotify under Services first.');
  if (Date.now() > t.exp) { await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh }); return tokenData().access; }
  return t.access;
}

async function api(path, opts = {}) {
  const r = await fetch(path.startsWith('https://') ? path : `https://api.spotify.com/v1${path}`, {
    ...opts, headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json', ...opts.headers },
  });
  if (r.status === 204 || r.status === 202) return null;
  const txt = await r.text();
  const j = txt ? JSON.parse(txt) : null;
  if (!r.ok) {
    if (r.status === 403 && /premium/i.test(txt)) throw new Error('Spotify playback needs a Premium account.');
    if (r.status === 404 && path.startsWith('/me/player')) throw new Error('No Spotify device found. Open the Spotify app, play anything for a second, then try again.');
    throw new Error(`Spotify: ${j?.error?.message || r.status}`);
  }
  return j;
}

function loadSdk() {
  if (sdkP) return sdkP;
  sdkP = new Promise((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = () => {
      sdk = new Spotify.Player({ name: 'Crate', volume: vol, getOAuthToken: cb => token().then(cb) });
      sdk.addListener('ready', ({ device_id }) => { deviceId = device_id; resolve(); });
      sdk.addListener('initialization_error', ({ message }) => reject(new Error(message)));
      sdk.addListener('authentication_error', ({ message }) => reject(new Error(message)));
      sdk.addListener('account_error', () => reject(new Error('Spotify playback needs a Premium account.')));
      sdk.addListener('player_state_changed', s => {
        if (!s) return;
        const was = snap;
        snap = { position: s.position, duration: s.duration, paused: s.paused, at: Date.now(), uri: s.track_window.current_track?.uri };
        if (playingUri && Date.now() - startedAt > 2500 && s.paused && s.position === 0 && !was.paused) { playingUri = null; onEnded(); }
      });
      sdk.connect();
    };
    if (window.Spotify) window.onSpotifyWebPlaybackSDKReady();
    else {
      const s = document.createElement('script');
      s.src = 'https://sdk.scdn.co/spotify-player.js';
      s.onerror = () => reject(new Error('Could not load the Spotify player'));
      document.head.append(s);
    }
    setTimeout(() => reject(new Error('Spotify player timed out. Is this a Premium account?')), 15000);
  }).catch(e => { sdkP = null; throw e; });
  return sdkP;
}

// Android / Connect mode: poll the Spotify app's state.
function startPoll() {
  clearInterval(poll);
  poll = setInterval(async () => {
    try {
      const s = await api('/me/player');
      if (!s?.item) return;
      const was = snap;
      snap = { position: s.progress_ms, duration: s.item.duration_ms, paused: !s.is_playing, at: Date.now(), uri: s.item.uri };
      const finished = s.item.uri !== playingUri || (!s.is_playing && s.progress_ms === 0 && !was.paused);
      if (playingUri && Date.now() - startedAt > 4000 && finished) { playingUri = null; api('/me/player/pause', { method: 'PUT' }).catch(() => {}); onEnded(); }
    } catch {}
  }, 1500);
}

async function connectDevice() {
  const { devices } = await api('/me/player/devices');
  const d = devices.find(x => x.is_active) || devices.find(x => x.type === (mobile ? 'Smartphone' : 'Computer')) || devices[0];
  if (!d) throw new Error(`No Spotify device found. Open the Spotify app on this ${mobile ? 'phone' : 'computer'}, play anything for a second, then try again.`);
  return d.id;
}

// Spotify track -> Crate track (null for podcasts, local files and removed songs).
// `album` is passed in for album track lists, whose items don't carry their album.
const imgs = o => o?.images || [];
function toTrack(t, album) {
  if (!t || t.type !== 'track' || !t.uri || t.is_local) return null;
  const al = t.album || album || {};
  return {
    provider: 'spotify', id: t.id, uri: t.uri, title: t.name, artist: (t.artists || []).map(a => a.name).join(', '),
    artists: (t.artists || []).map(a => ({ id: a.id, name: a.name })),
    album: al.name || '', albumId: al.id, art: imgs(al)[0]?.url, thumb: imgs(al).at(-1)?.url || imgs(al)[0]?.url,
    duration: t.duration_ms,
  };
}
const toAlbum = a => ({
  provider: 'spotify', id: a.id, title: a.name, artist: (a.artists || []).map(x => x.name).join(', '),
  artistId: a.artists?.[0]?.id, art: imgs(a)[0]?.url, thumb: imgs(a)[1]?.url || imgs(a)[0]?.url,
  year: (a.release_date || '').slice(0, 4), count: a.total_tracks, type: a.album_type,
});
const toArtist = a => ({ provider: 'spotify', id: a.id, name: a.name, art: imgs(a)[0]?.url || null, thumb: imgs(a)[1]?.url || imgs(a)[0]?.url || null });

export const spotify = {
  id: 'spotify', name: 'Spotify', color: 'var(--spotify)',
  blurb: connect
    ? `Search Spotify here; songs play through the Spotify app on this ${mobile ? 'phone' : 'computer'}, which Crate controls. Keep Spotify open in the background. Needs Premium.`
    : 'Search and play Spotify inside Crate. Needs Spotify Premium and your own free Spotify developer app.',
  mobile, connect,
  ready: () => !!tokenData(),
  getClient: () => localStorage.getItem(K.id) || '',
  setEnded(fn) { onEnded = fn; },

  async login(clientId) {
    localStorage.setItem(K.id, clientId.trim());
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
    localStorage.setItem(K.ver, verifier);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const url = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
      client_id: clientId.trim(), response_type: 'code', redirect_uri: redirectUri,
      code_challenge_method: 'S256', code_challenge: challenge, scope: SCOPES,
    });
    if (capacitor) await capCall('Browser', 'open', { url, presentationStyle: 'popover' });
    else location.href = url;
  },
  // Android app: finish sign-in from the crate://callback?code=… link Spotify sent us back with.
  async finishFromLink(link) {
    if (!link || !link.startsWith(APP_LINK)) return false;
    const p = new URL(link.replace(/^crate:/, 'https:')).searchParams;
    if (p.get('error')) throw new Error(`Spotify sign-in cancelled (${p.get('error')})`);
    if (!p.get('code')) return false;
    const ver = localStorage.getItem(K.ver);
    if (!ver) return false;  // already used (links can arrive twice)
    localStorage.removeItem(K.ver);
    await tokenRequest({ grant_type: 'authorization_code', code: p.get('code'), redirect_uri: APP_LINK, code_verifier: ver });
    return true;
  },
  // Called on page load: finishes sign-in if we just came back from Spotify.
  async handleRedirect() {
    const p = new URLSearchParams(location.search);
    if (!p.has('code') && !p.has('error')) return false;
    history.replaceState(null, '', redirectUri);
    if (p.get('error')) throw new Error(`Spotify sign-in cancelled (${p.get('error')})`);
    await tokenRequest({ grant_type: 'authorization_code', code: p.get('code'), redirect_uri: redirectUri, code_verifier: localStorage.getItem(K.ver) });
    localStorage.removeItem(K.ver);
    return true;
  },
  logout() { localStorage.removeItem(K.tok); sdk?.disconnect(); sdk = null; sdkP = null; },

  async search(q) {
    const j = await api(`/search?type=track&limit=10&q=${encodeURIComponent(q)}`);
    return j.tracks.items.map(t => toTrack(t)).filter(Boolean);
  },
  // Songs, albums and artists in one request.
  async searchAll(q) {
    const j = await api(`/search?type=track,album,artist&limit=10&q=${encodeURIComponent(q)}`);
    return {
      tracks: (j.tracks?.items || []).map(t => toTrack(t)).filter(Boolean),
      albums: (j.albums?.items || []).filter(Boolean).map(toAlbum),
      artists: (j.artists?.items || []).filter(Boolean).map(toArtist),
    };
  },
  async album(id) {
    const a = await api(`/albums/${id}`);
    let items = a.tracks?.items || [];
    if (a.tracks?.next) items = items.concat(await this.pages(a.tracks.next, 500));
    return { ...toAlbum(a), tracks: items.map(t => toTrack(t, a)).filter(Boolean) };
  },
  // Spotify's "top tracks" isn't available to hobby apps any more, so songs come from an artist search.
  async artist(id) {
    const a = await api(`/artists/${id}`);
    const [rel, songs] = await Promise.all([
      this.pages(`/artists/${id}/albums?include_groups=album,single&limit=50`, 150).catch(() => []),
      api(`/search?type=track&limit=10&q=${encodeURIComponent(`artist:"${a.name}"`)}`).catch(() => null),
    ]);
    const list = rel.filter(Boolean).map(toAlbum);
    return {
      ...toArtist(a),
      tracks: (songs?.tracks?.items || []).filter(t => t?.artists?.some(x => x.id === id)).map(t => toTrack(t)).filter(Boolean),
      albums: list.filter(x => x.type === 'album'), singles: list.filter(x => x.type !== 'album'),
    };
  },
  // Every page of a Spotify list, following "next" links, up to `max` items.
  async pages(path, max = 2000) {
    const out = [];
    let url = path;
    while (url && out.length < max) {
      const j = await api(url);
      out.push(...(j?.items || []));
      url = j?.next || null;
    }
    return out;
  },
  // All your Liked Songs (newest first).
  async likes() {
    const items = await this.pages('/me/tracks?limit=50');
    return items.map(x => toTrack(x.track)).filter(Boolean);
  },

  // All your playlists with every song. `known` maps playlist id -> {snapshot, tracks} from the last sync;
  // playlists whose snapshot hasn't changed are reused instead of downloaded again.
  async playlists(known = {}) {
    const metas = (await this.pages('/me/playlists?limit=50')).filter(Boolean);
    const lists = [], skipped = [];
    for (const p of metas) {
      const id = `sp-${p.id}`;
      const base = { id, name: p.name, by: p.owner?.display_name || 'Spotify', source: 'spotify', snapshot: p.snapshot_id };
      if (known[id] && known[id].snapshot === p.snapshot_id) { lists.push({ ...base, tracks: known[id].tracks }); continue; }
      try {
        let items;
        try { items = await this.pages(`/playlists/${p.id}/items?limit=100`); }
        catch { items = await this.pages(`/playlists/${p.id}/tracks?limit=100`); }
        lists.push({ ...base, tracks: items.map(x => toTrack(x.item || x.track)).filter(Boolean) });
      } catch { skipped.push(p.name); }
    }
    return { lists, skipped };
  },

  async play(t) {
    let dev;
    if (connect) { dev = await connectDevice(); startPoll(); }
    else { await loadSdk(); dev = deviceId; sdk.activateElement?.(); }
    playingUri = t.uri; startedAt = Date.now();
    snap = { position: 0, duration: t.duration, paused: false, at: Date.now(), uri: t.uri };
    await api(`/me/player/play?device_id=${dev}`, { method: 'PUT', body: JSON.stringify({ uris: [t.uri] }) });
  },
  pause() { snap.paused = true; return connect ? api('/me/player/pause', { method: 'PUT' }) : sdk?.pause(); },
  resume() { snap.paused = false; snap.at = Date.now(); return connect ? api('/me/player/play', { method: 'PUT' }) : sdk?.resume(); },
  seek(ms) { snap.position = ms; snap.at = Date.now(); return connect ? api(`/me/player/seek?position_ms=${Math.round(ms)}`, { method: 'PUT' }) : sdk?.seek(ms); },
  stop() { playingUri = null; clearInterval(poll); if (!snap.paused) this.pause()?.catch?.(() => {}); snap.paused = true; },
  setVolume(v) { vol = v; if (!connect) sdk?.setVolume(v); },
  state() {
    const pos = snap.paused ? snap.position : snap.position + (Date.now() - snap.at);
    return { position: Math.min(pos, snap.duration || pos), duration: snap.duration, paused: snap.paused };
  },
};
