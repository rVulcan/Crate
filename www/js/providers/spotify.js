// Spotify: sign in with your own app's Client ID (PKCE, no secret needed). Playback needs Premium.
// Three ways to play, picked automatically:
//  - 'remote'  Android app: Spotify's App Remote SDK starts the Spotify app in the background and controls it
//  - 'sdk'     Desktop: Spotify's Web Playback SDK plays inside Crate (needs Widevine DRM, e.g. the Electron build)
//  - 'connect' Fallback: control a running Spotify app through the Web API
const K = { id: 'crate.spotify.client', tok: 'crate.spotify.token', ver: 'crate.spotify.verifier' };
const SCOPES = 'app-remote-control streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state user-library-read playlist-read-private playlist-read-collaborative';
const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
// Android app (Capacitor): Spotify's login stalls inside the app's built-in browser, so sign-in opens in
// Chrome (a Custom Tab) and Spotify sends you back with the crate://callback app link.
const capacitor = !!window.Capacitor?.isNativePlatform?.();
export const APP_LINK = 'crate://callback';
// location.origin is "null" for app schemes like tauri://, so build it by hand.
export const redirectUri = capacitor ? APP_LINK
  : `${location.protocol}//${location.host}${location.pathname.replace(/index\.html$/, '')}`;

// Call a Capacitor plugin (Browser, App) without a bundler: use its proxy if present, else the raw bridge.
// Native plugins (Android). Use Capacitor's registerPlugin proxy (the supported way since Capacitor 3);
// window.Capacitor.Plugins is a legacy object that may not route calls for plugins with no JavaScript package.
const capPlugins = {};
function capPlugin(name) {
  const C = window.Capacitor;
  if (!C) return null;
  if (!capPlugins[name]) capPlugins[name] = typeof C.registerPlugin === 'function' ? C.registerPlugin(name) : C.Plugins?.[name];
  return capPlugins[name];
}
export function capCall(plugin, method, opts = {}) {
  const C = window.Capacitor;
  const p = capPlugin(plugin);
  if (p && typeof p[method] === 'function') return Promise.resolve(p[method](opts));
  if (C?.nativePromise) return C.nativePromise(plugin, method, opts);
  return Promise.reject(new Error(`${plugin} plugin unavailable`));
}
export function capListen(plugin, eventName, cb) {
  const C = window.Capacitor;
  const p = capPlugin(plugin);
  if (p && typeof p.addListener === 'function') return p.addListener(eventName, cb);
  if (C?.nativeCallback) return C.nativeCallback(plugin, 'addListener', { eventName }, cb);
}
const withTimeout = (promise, ms, what) => Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what}: no answer after ${ms / 1000}s`)), ms))]);

let sdk, deviceId, sdkP, onEnded = () => {}, vol = 0.8;
let mode = null, current = null, sdkBroken = false, remoteListening = false, remoteMissing = false;
// Tauri (Linux) webviews have no Widevine, so skip straight to controlling the Spotify app there.
const sdkPossible = () => !mobile && !capacitor && !window.__TAURI_INTERNALS__ && !sdkBroken;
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
  localStorage.setItem(K.tok, JSON.stringify({ access: j.access_token, refresh: j.refresh_token || prev.refresh, exp: Date.now() + (j.expires_in - 60) * 1000, scope: j.scope || prev.scope || '' }));
}

async function token() {
  const t = tokenData();
  if (!t) throw new Error('Connect Spotify under Services first.');
  if (Date.now() > t.exp) { await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh }); return tokenData().access; }
  return t.access;
}

// "Restriction violated" = the Spotify app is already in that state (e.g. pausing something already paused).
const benign = e => { if (e?.status === 403 && /restriction/i.test(e.message)) return null; throw e; };
async function api(path, opts = {}) {
  const r = await fetch(path.startsWith('https://') ? path : `https://api.spotify.com/v1${path}`, {
    ...opts, headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json', ...opts.headers },
  });
  if (r.status === 204 || r.status === 202) return null;
  const txt = await r.text();
  // Player commands (play/pause/seek/volume) sometimes answer with plain text, not JSON: treat that as success.
  let j = null;
  try { j = txt ? JSON.parse(txt) : null; } catch { j = null; }
  if (!r.ok) {
    if (r.status === 403 && /premium/i.test(txt)) throw new Error('Spotify playback needs a Premium account.');
    if (r.status === 404 && path.startsWith('/me/player')) throw new Error('No Spotify device found. Open the Spotify app, play anything for a second, then try again.');
    { const err = new Error(`Spotify: ${j?.error?.message || r.status}`); err.status = r.status; throw err; }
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
      // Licence/DRM failures show up here: switch to controlling the Spotify app and retry the song.
      sdk.addListener('playback_error', ({ message }) => { if (mode === 'sdk' && current) fallBack(message); });
      sdk.addListener('player_state_changed', s => {
        if (!s) return;
        const was = snap;
        const ct = s.track_window.current_track || {};
        snap = { position: s.position, duration: s.duration, paused: s.paused, at: Date.now(), uri: ct.uri };
        if (mode === 'sdk') checkEnd(was, { uri: ct.uri, linked: ct.linked_from?.uri, name: ct.name, paused: s.paused, position: s.position });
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
    setTimeout(() => reject(new Error('Spotify player timed out. Is this a Premium account?')), 10000);
  }).catch(e => { sdkP = null; throw e; });
  return sdkP;
}

// End-of-song detection, shared by all three modes.
// Spotify often plays a relinked copy of a song (different URI, e.g. a regional version), which used to look
// like "the song changed" and made Crate skip after a few seconds. Now a song only counts as finished when
// it was near its end; if Spotify switches mid-song (you picked something in Spotify), Crate just stops following.
let sawOurs = false;
const isOurs = st => !!playingUri && (st.uri === playingUri || st.linked === playingUri ||
  (!!current && !!st.name && st.name === current.title));
function checkEnd(was, st) {
  if (!playingUri || mode === null) return;
  // The in-app player and the Android remote only report on changes (play, pause, seek), not every second, so
  // the last report is usually from the start of the song. Count the time played since then, or a finished
  // song never looks "near its end" and Crate never moves on to the next one.
  const dur = was.duration || 0;
  const wasPos = was.paused ? was.position : was.position + (Date.now() - (was.at || Date.now()));
  const nearEnd = dur > 0 && wasPos > dur - 5000;
  if (isOurs(st)) {
    sawOurs = true;
    const stoppedAtEnd = st.paused && (!st.position || st.position >= (st.duration || dur) - 1500);
    if (stoppedAtEnd && !was.paused && nearEnd) finish();
    return;
  }
  if (!sawOurs) return;           // still starting up
  if (nearEnd) finish();          // Spotify moved on to its own next song
  else { playingUri = null; }     // changed from inside Spotify: stop following
}
function finish() {
  playingUri = null; sawOurs = false;
  if (mode === 'connect') api(`/me/player/pause${devQ('?')}`, { method: 'PUT' }).catch(() => {});
  if (mode === 'remote') capCall('SpotifyRemote', 'pause').catch(() => {});
  onEnded();
}

// Android: Spotify App Remote (native add-on). Wakes the Spotify app in the background; no need to open it.
function onRemoteState(st) {
  if (!st) return;
  const was = snap;
  snap = { position: st.position || 0, duration: st.duration || snap.duration, paused: !!st.paused, at: Date.now(), uri: st.uri };
  if (mode === 'remote') checkEnd(was, { uri: st.uri, name: st.name, paused: !!st.paused, position: st.position || 0 });
}
async function useRemote() {
  if (!capacitor || remoteMissing) return false;
  try {
    await withTimeout(capCall('SpotifyRemote', 'connect', { clientId: localStorage.getItem(K.id), redirectUri: APP_LINK }), 20000, 'Spotify app connection');
    if (!remoteListening) { capListen('SpotifyRemote', 'playerState', onRemoteState); remoteListening = true; }
    try { localStorage.removeItem('crate.spotify.remoteErr'); } catch {}
    return true;
  } catch (e) {
    const m = String(e?.message || e);
    console.warn('Spotify App Remote failed:', m);
    try { localStorage.setItem('crate.spotify.remoteErr', m.slice(0, 200)); } catch {}
    if (/not installed|CouldNotFindSpotifyApp/i.test(m)) throw new Error('Install the Spotify app (signed in with Premium) so Crate can play Spotify songs.');
    if (/not implemented|UNIMPLEMENTED|plugin is not/i.test(m)) { remoteMissing = true; return false; }
    if (/UserNotAuthorized|AUTHENTICATION|authoriz/i.test(m)) {
      // Not set up in Spotify's dashboard yet: keep playing by remote-controlling the Spotify app instead.
      remoteMissing = true;
      window.dispatchEvent(new CustomEvent('crate:info', { detail: 'Spotify needs a one-time setup for Crate (Settings → Spotify). Until then Crate controls the Spotify app.' }));
      return false;
    }
    // Anything else: say what Spotify answered, then keep going by remote-controlling the Spotify app.
    remoteMissing = true;
    window.dispatchEvent(new CustomEvent('crate:info', { detail: `Spotify app connection failed (${m.slice(0, 120)}). Crate will control the Spotify app instead.` }));
    return false;
  }
}
// Desktop: in-app player failed (no DRM / licence refused) -> control the Spotify app instead, once per session.
async function fallBack(why) {
  sdkBroken = true;
  window.dispatchEvent(new CustomEvent('crate:info', { detail: `Spotify refused to play inside Crate (${why || 'playback error'}). Controlling the Spotify app instead.` }));
  console.warn('Spotify in-app player unavailable:', why);
  if (current) await spotify.play(current).catch(e => window.dispatchEvent(new CustomEvent('crate:error', { detail: e.message })));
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
      if (mode === 'connect') checkEnd(was, { uri: s.item.uri, linked: s.item.linked_from?.uri, name: s.item.name, paused: !s.is_playing, position: s.progress_ms });
    } catch {}
  }, 1500);
}

// Pick the Spotify app on *this* device. Previously the last-active device won, so songs could start on
// your phone (or another PC) while the Spotify app here stayed silent until "listen on this device".
let connectDev = null;
const devQ = sep => connectDev ? `${sep}device_id=${connectDev}` : '';
async function findDevice() {
  const { devices = [] } = await api('/me/player/devices');
  const usable = devices.filter(x => !x.is_restricted && x.name !== 'Crate');
  const here = usable.filter(x => x.type === (mobile ? 'Smartphone' : 'Computer'));
  // On the phone app, only ever use this phone's Spotify app (never send music to a PC or speaker).
  if (capacitor) return here.find(x => x.is_active) || here[0];
  return here.find(x => x.is_active) || here[0] || usable.find(x => x.is_active) || usable[0];
}
async function verifySwitched(t, dev, playOn, tries = 2) {
  if (current !== t || mode !== 'connect') return;
  try {
    const st = await api('/me/player');
    const it = st?.item;
    const ours = it && (it.uri === t.uri || it.linked_from?.uri === t.uri || it.name === t.title);
    if (ours && st.is_playing) return;
    await api(`/me/player/pause?device_id=${dev}`, { method: 'PUT' }).catch(() => {});
    await playOn(dev);
    if (tries > 1) setTimeout(() => verifySwitched(t, dev, playOn, tries - 1), 1800);
  } catch (e) { console.warn('Spotify switch check failed', e); }
}
async function connectDevice() {
  let d = await findDevice();
  if (!d && capacitor) {
    // Android: open the Spotify app ourselves, then wait for it to show up as a device.
    window.dispatchEvent(new CustomEvent('crate:info', { detail: 'Opening Spotify… come back to Crate once it opens.' }));
    await capCall('SpotifyRemote', 'launch').catch(() => {});
    for (let i = 0; i < 10 && !d; i++) { await new Promise(r => setTimeout(r, 1500)); d = await findDevice().catch(() => null); }
  }
  if (!d) throw new Error(`No Spotify device found. Open the Spotify app on this ${mobile ? 'phone' : 'computer'}, then try again.`);
  connectDev = d.id;
  return d.id;
}
// Volume for the Spotify app being controlled (debounced so dragging the slider doesn't flood Spotify).
let volTimer = null;
function connectVolume(v) {
  clearTimeout(volTimer);
  volTimer = setTimeout(() => {
    api(`/me/player/volume?volume_percent=${Math.round(v * 100)}${devQ('&')}`, { method: 'PUT' }).catch(() => {});
  }, 250);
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
    // For library cleanup: ISRC to recognise the same recording elsewhere, and album details for tagging your files.
    isrc: t.external_ids?.isrc, trackNo: t.track_number, year: (al.release_date || '').slice(0, 4) || undefined,
    albumArtist: (al.artists || []).map(a => a.name).join(', ') || undefined,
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
  blurb: capacitor
    ? 'Search and play Spotify in Crate. Crate starts the Spotify app in the background and controls it, so you don\'t need to open it (it must be installed). Needs Premium.'
    : !mobile && !sdkBroken
    ? 'Search and play Spotify inside Crate. If this computer can\'t play it directly, Crate controls the Spotify app instead. Needs Premium.'
    : 'Search and play Spotify inside Crate. Needs Spotify Premium and your own free Spotify developer app.',
  mobile,
  get connect() { return mode ? mode !== 'sdk' : !sdkPossible(); },
  get mode() { return mode || 'not started'; },
  // Signed in before Crate asked for permission to control the Spotify app (needed on Android): sign in again once.
  needsRemoteScope() {
    if (!capacitor) return false;
    try { const t = JSON.parse(localStorage.getItem(K.tok) || 'null'); return !!t && !/app-remote-control/.test(t.scope || ''); } catch { return false; }
  },
  // Settings → "Test connection to the Spotify app" (Android): try the direct link now and report exactly what happened.
  async testRemote() {
    if (!capacitor) return 'Only available in the Android app.';
    const C = window.Capacitor, legacy = C?.Plugins?.SpotifyRemote;
    const lines = [
      `Current mode: ${mode || 'not started'}${remoteMissing ? ' (direct link given up for this session)' : ''}`,
      `Bridge: registerPlugin ${typeof C?.registerPlugin}, legacy plugin ${legacy ? Object.keys(legacy).slice(0, 8).join(',') || 'empty' : 'missing'}, nativePromise ${typeof C?.nativePromise}`,
    ];
    try { const r = await withTimeout(capCall('SpotifyRemote', 'isInstalled'), 6000, 'isInstalled'); lines.push(`Spotify app installed: ${r?.installed ? 'yes' : 'no'}`); }
    catch (e) { lines.push(`Bridge check failed: ${e?.message || e}`); return lines.join('\n'); }
    try {
      await withTimeout(capCall('SpotifyRemote', 'connect', { clientId: localStorage.getItem(K.id), redirectUri: APP_LINK }), 25000, 'connect');
      if (!remoteListening) { capListen('SpotifyRemote', 'playerState', onRemoteState); remoteListening = true; }
      remoteMissing = false; mode = null;
      try { localStorage.removeItem('crate.spotify.remoteErr'); } catch {}
      lines.push('Direct link: CONNECTED. Songs will now play through the Spotify app without opening it.');
    } catch (e) {
      const m = String(e?.message || e);
      try { localStorage.setItem('crate.spotify.remoteErr', m.slice(0, 200)); } catch {}
      lines.push(`Direct link failed: ${m}`);
    }
    return lines.join('\n');
  },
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
  // One page of album results (Spotify search returns at most 10 per page). Album objects carry total_tracks.
  async searchAlbums(q, offset = 0) {
    const j = await api(`/search?type=album&limit=10&offset=${offset}&q=${encodeURIComponent(q)}`);
    return { albums: (j.albums?.items || []).filter(Boolean).map(toAlbum), more: !!j.albums?.next };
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
    // Spotify blocks reading songs of some playlists (ones you follow but don't own) for apps in development mode.
    // Remember those so every sync doesn't ask again; retry only when the playlist changes.
    let blocked = {};
    try { blocked = JSON.parse(localStorage.getItem('crate.spotify.blocked') || '{}'); } catch {}
    for (const p of metas) {
      const id = `sp-${p.id}`;
      const base = { id, name: p.name, by: p.owner?.display_name || 'Spotify', source: 'spotify', snapshot: p.snapshot_id };
      if (known[id] && known[id].snapshot === p.snapshot_id) { lists.push({ ...base, tracks: known[id].tracks }); continue; }
      if (blocked[id] === p.snapshot_id) { skipped.push(p.name); continue; }
      try {
        let items;
        try { items = await this.pages(`/playlists/${p.id}/items?limit=100`); }
        catch (e) {
          if (e.status === 403) throw e;
          items = await this.pages(`/playlists/${p.id}/tracks?limit=100`);
        }
        lists.push({ ...base, tracks: items.map(x => toTrack(x.item || x.track)).filter(Boolean) });
        delete blocked[id];
      } catch (e) {
        skipped.push(p.name);
        if (e.status === 403) blocked[id] = p.snapshot_id;
      }
    }
    try { localStorage.setItem('crate.spotify.blocked', JSON.stringify(blocked)); } catch {}
    return { lists, skipped };
  },

  async play(t) {
    current = t;
    let dev;
    clearInterval(poll);
    if (await useRemote()) {
      mode = 'remote';
      playingUri = t.uri; startedAt = Date.now(); sawOurs = false;
      snap = { position: 0, duration: t.duration, paused: false, at: Date.now(), uri: t.uri };
      return capCall('SpotifyRemote', 'play', { uri: t.uri });
    }
    if (sdkPossible()) {
      try { await loadSdk(); dev = deviceId; sdk.activateElement?.(); mode = 'sdk'; }
      catch (e) {
        sdkBroken = true; console.warn('Spotify in-app player unavailable:', e.message);
        window.dispatchEvent(new CustomEvent('crate:info', { detail: `Spotify won't play inside Crate (${e.message}). Controlling the Spotify app instead.` }));
      }
    }
    if (mode !== 'sdk' || sdkBroken) { mode = 'connect'; dev = await connectDevice(); startPoll(); }
    playingUri = t.uri; startedAt = Date.now(); sawOurs = false;
    snap = { position: 0, duration: t.duration, paused: false, at: Date.now(), uri: t.uri };
    const playOn = id => api(`/me/player/play?device_id=${id}`, { method: 'PUT', body: JSON.stringify({ uris: [t.uri] }) });
    // The Spotify phone app sometimes accepts a new song but keeps playing the old one until it's paused,
    // so pause it first, then check a moment later that it really switched.
    if (mode === 'connect' && capacitor) await api(`/me/player/pause?device_id=${dev}`, { method: 'PUT' }).catch(() => {});
    if (mode === 'connect') setTimeout(() => verifySwitched(t, dev, playOn), 1800);
    try { await playOn(dev); }
    catch (e) {
      if (mode === 'connect' && e.status === 403 && /restriction/i.test(e.message)) {
        // The Spotify app refused to switch songs from where it is. Hand playback to it, pause, then ask again.
        for (const step of [
          () => api('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [dev], play: false }) }),
          () => api(`/me/player/pause?device_id=${dev}`, { method: 'PUT' }),
        ]) {
          await step().catch(() => {});
          await new Promise(r => setTimeout(r, 700));
          try { await playOn(dev); return; } catch (e2) { if (!(e2.status === 403 && /restriction/i.test(e2.message))) throw e2; }
        }
        throw new Error('The Spotify app won\'t let Crate change songs from here. Finish the Spotify setup in Settings → Spotify so Crate can talk to the app directly.');
      }
      if (mode !== 'connect' || e.status !== 404) throw e;
      // The Spotify app is listed but asleep. Wake it (on Android, open it), hand playback to it, try again.
      if (capacitor) {
        window.dispatchEvent(new CustomEvent('crate:info', { detail: 'Waking up Spotify… come back to Crate once it opens.' }));
        await capCall('SpotifyRemote', 'launch').catch(() => {});
      }
      for (let i = 0; i < 8; i++) {
        await new Promise(r => setTimeout(r, 1500));
        try {
          const d = await findDevice(); if (!d) continue;
          connectDev = dev = d.id;
          await api('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [dev], play: false }) }).catch(() => {});
          await playOn(dev); return;
        } catch (e2) { if (e2.status !== 404) throw e2; }
      }
      throw new Error('Spotify didn\'t respond. Open the Spotify app, play any song for a moment, then try again in Crate.');
    }
  },
  pause() {
    snap.paused = true;
    if (mode === 'remote') return capCall('SpotifyRemote', 'pause');
    return mode === 'sdk' ? sdk?.pause() : api(`/me/player/pause${devQ('?')}`, { method: 'PUT' }).catch(benign);
  },
  resume() {
    snap.paused = false; snap.at = Date.now();
    if (mode === 'remote') return capCall('SpotifyRemote', 'resume');
    if (mode === 'sdk') return sdk?.resume();
    // Controlling the Spotify app: it may have moved on to something else (or been paused from its own screen),
    // so ask for *this* song at *this* spot rather than a bare "resume", which Spotify can refuse.
    if (!current) return api(`/me/player/play${devQ('?')}`, { method: 'PUT' }).catch(benign);
    playingUri = current.uri; sawOurs = false;
    return api(`/me/player/play${devQ('?')}`, { method: 'PUT', body: JSON.stringify({ uris: [current.uri], position_ms: Math.max(0, Math.round(snap.position || 0)) }) });
  },
  seek(ms) {
    snap.position = ms; snap.at = Date.now();
    if (mode === 'remote') return capCall('SpotifyRemote', 'seek', { position: Math.round(ms) });
    return mode === 'sdk' ? sdk?.seek(ms) : api(`/me/player/seek?position_ms=${Math.round(ms)}${devQ('&')}`, { method: 'PUT' });
  },
  stop() { playingUri = null; current = null; clearInterval(poll); if (!snap.paused) Promise.resolve(this.pause()).catch(() => {}); snap.paused = true; },
  setVolume(v) {
    vol = v;
    if (mode === 'sdk') sdk?.setVolume(v);
    else if (mode === 'connect') connectVolume(v);
    // Android (remote): use the phone's volume buttons; App Remote doesn't expose Spotify's volume.
  },
  state() {
    const pos = snap.paused ? snap.position : snap.position + (Date.now() - snap.at);
    return { position: Math.min(pos, snap.duration || pos), duration: snap.duration, paused: snap.paused };
  },
};
