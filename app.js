// Crate, bundled into one file for easy uploading.

const { audioEngine } = (() => {
// Shared <audio> element engine, used by Apple previews and local files.
const el = document.getElementById('audio');
let onEnded = () => {};
el.addEventListener('ended', () => onEnded());

const audioEngine = {
  el,
  setEnded(fn) { onEnded = fn; },
  async play(src) { if (el.src !== src) el.src = src; await el.play(); },
  pause() { el.pause(); },
  resume() { return el.play(); },
  seek(ms) { el.currentTime = ms / 1000; },
  setVolume(v) { el.volume = v; },
  stop() { el.pause(); el.removeAttribute('src'); el.load(); },
  state() {
    return { position: el.currentTime * 1000, duration: (el.duration || 0) * 1000, paused: el.paused };
  },
};

return { audioEngine };
})();

const { apple } = (() => {
// Apple Music catalog via the public iTunes Search API: no account or key, 30-second previews.
const A = audioEngine;

const apple = {
  id: 'apple', name: 'Apple previews', color: 'var(--apple)',
  blurb: 'Search the Apple Music catalog and hear 30-second previews. Works with no account, so the app is useful the moment it opens.',
  ready: () => localStorage.getItem('crate.apple.off') !== '1',
  async search(q) {
    const r = await fetch(`https://itunes.apple.com/search?media=music&entity=song&limit=12&term=${encodeURIComponent(q)}`);
    if (!r.ok) throw new Error('Apple search failed');
    const { results } = await r.json();
    return results.filter(t => t.previewUrl).map(t => ({
      provider: 'apple', id: String(t.trackId), title: t.trackName, artist: t.artistName,
      album: t.collectionName, art: t.artworkUrl100?.replace('100x100', '600x600'),
      duration: 30000, src: t.previewUrl,
    }));
  },
  play: t => A.play(t.src), pause: () => A.pause(), resume: () => A.resume(),
  seek: ms => A.seek(ms), stop: () => A.stop(), state: () => A.state(), setVolume: v => A.setVolume(v),
};

return { apple };
})();

const { local } = (() => {
// Music files on this device. Added each session (browsers don't keep file access between visits).
const A = audioEngine;

const tracks = [];
const urls = new Map();

function parseName(name) {
  const base = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').replace(/^\d+[\s.-]+/, '');
  const m = base.split(/\s+-\s+/);
  return m.length > 1 ? { artist: m[0].trim(), title: m.slice(1).join(' - ').trim() } : { artist: 'Local file', title: base.trim() };
}

const local = {
  id: 'local', name: 'This device', color: 'var(--local)',
  blurb: 'Play MP3, FLAC, M4A, OGG or WAV files from your computer or phone. Files named "Artist - Title" show up nicely.',
  ready: () => tracks.length > 0,
  count: () => tracks.length,
  all: () => tracks.slice(),
  add(fileList) {
    for (const f of fileList) {
      if (!f.type.startsWith('audio') && !/\.(mp3|flac|m4a|ogg|opus|wav|aac)$/i.test(f.name)) continue;
      const id = `${f.name}:${f.size}`;
      if (urls.has(id)) continue;
      urls.set(id, URL.createObjectURL(f));
      tracks.push({ provider: 'local', id, ...parseName(f.name), album: '', art: '', duration: 0 });
    }
    return tracks.length;
  },
  async search(q) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return tracks.filter(t => words.every(w => `${t.title} ${t.artist}`.toLowerCase().includes(w)));
  },
  play(t) {
    const src = urls.get(t.id);
    if (!src) throw new Error('Add this file again under Services; local files reset each session.');
    return A.play(src);
  },
  pause: () => A.pause(), resume: () => A.resume(), seek: ms => A.seek(ms),
  stop: () => A.stop(), state: () => A.state(), setVolume: v => A.setVolume(v),
};

return { local };
})();

const { youtube } = (() => {
// YouTube: search with your own Data API key, play through the official embedded player.
const KEY = 'crate.youtube.key';
let player, readyP, onEnded = () => {}, vol = 80;

function loadPlayer() {
  if (readyP) return readyP;
  readyP = new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => {
      player = new YT.Player('yt', {
        width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
        events: {
          onReady: () => { player.setVolume(vol); resolve(); },
          onStateChange: e => { if (e.data === YT.PlayerState.ENDED) onEnded(); },
          onError: e => window.dispatchEvent(new CustomEvent('crate:error', { detail: `YouTube can't play this one (code ${e.data}). Skipping.` })),
        },
      });
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => reject(new Error('Could not load the YouTube player'));
    document.head.append(s);
  });
  return readyP;
}

const decode = s => { const d = document.createElement('textarea'); d.innerHTML = s; return d.value; };
const iso = s => { const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(s || '') || []; return ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000; };

const youtube = {
  id: 'youtube', name: 'YouTube', color: 'var(--youtube)',
  blurb: 'Full songs, live sets and music videos. Needs a free YouTube Data API key from Google Cloud (about 100 searches a day on the free quota).',
  ready: () => !!localStorage.getItem(KEY),
  getKey: () => localStorage.getItem(KEY) || '',
  setKey: k => k ? localStorage.setItem(KEY, k.trim()) : localStorage.removeItem(KEY),
  setEnded(fn) { onEnded = fn; },
  async search(q) {
    const key = localStorage.getItem(KEY);
    const r = await fetch(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10&maxResults=10&q=${encodeURIComponent(q)}&key=${key}`);
    const j = await r.json();
    if (j.error) throw new Error(`YouTube: ${j.error.message}`);
    const ids = j.items.map(i => i.id.videoId).join(',');
    const durs = {};
    try {
      const d = await (await fetch(`https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${ids}&key=${key}`)).json();
      d.items?.forEach(v => durs[v.id] = iso(v.contentDetails.duration));
    } catch {}
    return j.items.map(i => ({
      provider: 'youtube', id: i.id.videoId, title: decode(i.snippet.title),
      artist: decode(i.snippet.channelTitle).replace(/ - Topic$/, ''), album: '',
      art: i.snippet.thumbnails?.high?.url || i.snippet.thumbnails?.default?.url, duration: durs[i.id.videoId] || 0,
    }));
  },
  async play(t) { await loadPlayer(); player.loadVideoById(t.id); },
  pause: () => player?.pauseVideo(),
  resume: () => player?.playVideo(),
  seek: ms => player?.seekTo(ms / 1000, true),
  stop: () => player?.stopVideo?.(),
  setVolume: v => { vol = Math.round(v * 100); player?.setVolume?.(vol); },
  state() {
    if (!player?.getCurrentTime) return { position: 0, duration: 0, paused: true };
    return { position: player.getCurrentTime() * 1000, duration: player.getDuration() * 1000, paused: player.getPlayerState() !== 1 };
  },
};

return { youtube };
})();

const { spotify, redirectUri } = (() => {
// Spotify: sign in with your own app's Client ID (PKCE, no secret needed).
// Desktop: plays inside Crate via the Web Playback SDK (Premium).
// Android: Spotify's SDK doesn't run in mobile browsers, so Crate remote-controls the Spotify app on your phone.
const K = { id: 'crate.spotify.client', tok: 'crate.spotify.token', ver: 'crate.spotify.verifier' };
const SCOPES = 'streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state user-library-read playlist-read-private playlist-read-collaborative';
const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const redirectUri = location.origin + location.pathname.replace(/index\.html$/, '');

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
  const r = await fetch(`https://api.spotify.com/v1${path}`, {
    ...opts, headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json', ...opts.headers },
  });
  if (r.status === 204 || r.status === 202) return null;
  const txt = await r.text();
  const j = txt ? JSON.parse(txt) : null;
  if (!r.ok) {
    if (r.status === 403 && /premium/i.test(txt)) throw new Error('Spotify playback needs a Premium account.');
    if (r.status === 404 && path.startsWith('/me/player')) throw new Error('No Spotify device found. Open the Spotify app on this phone, play anything for a second, then try again.');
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
  const d = devices.find(x => x.is_active) || devices.find(x => x.type === 'Smartphone') || devices[0];
  if (!d) throw new Error('No Spotify device found. Open the Spotify app on this phone, play anything for a second, then try again.');
  return d.id;
}

const spotify = {
  id: 'spotify', name: 'Spotify', color: 'var(--spotify)',
  blurb: mobile
    ? 'Search Spotify here; songs play through the Spotify app on this phone (Spotify does not allow in-browser playback on mobile). Needs Premium.'
    : 'Search and play Spotify inside Crate. Needs Spotify Premium and your own free Spotify developer app.',
  mobile,
  ready: () => !!tokenData(),
  getClient: () => localStorage.getItem(K.id) || '',
  setEnded(fn) { onEnded = fn; },

  async login(clientId) {
    localStorage.setItem(K.id, clientId.trim());
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
    localStorage.setItem(K.ver, verifier);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
      client_id: clientId.trim(), response_type: 'code', redirect_uri: redirectUri,
      code_challenge_method: 'S256', code_challenge: challenge, scope: SCOPES,
    });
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
    return j.tracks.items.map(t => ({
      provider: 'spotify', id: t.id, uri: t.uri, title: t.name, artist: t.artists.map(a => a.name).join(', '),
      album: t.album.name, art: t.album.images[0]?.url, duration: t.duration_ms,
    }));
  },
  async likes() {
    const j = await api('/me/tracks?limit=50');
    return j.items.map(({ track: t }) => ({
      provider: 'spotify', id: t.id, uri: t.uri, title: t.name, artist: t.artists.map(a => a.name).join(', '),
      album: t.album.name, art: t.album.images[0]?.url, duration: t.duration_ms,
    }));
  },

  // Your Spotify playlists with up to 100 songs each.
  async playlists() {
    const j = await api('/me/playlists?limit=50');
    const out = [];
    for (const p of j.items.filter(Boolean)) {
      let items;
      try { items = (await api(`/playlists/${p.id}/items?limit=100`)).items; }
      catch { items = (await api(`/playlists/${p.id}/tracks?limit=100`)).items; }
      const tracks = items.map(x => x.item || x.track).filter(t => t && t.type === 'track' && t.uri).map(t => ({
        provider: 'spotify', id: t.id, uri: t.uri, title: t.name, artist: t.artists.map(a => a.name).join(', '),
        album: t.album?.name || '', art: t.album?.images?.[0]?.url, duration: t.duration_ms,
      }));
      out.push({ id: `sp-${p.id}`, name: p.name, by: p.owner?.display_name || 'Spotify', tracks });
    }
    return out;
  },

  async play(t) {
    let dev;
    if (mobile) { dev = await connectDevice(); startPoll(); }
    else { await loadSdk(); dev = deviceId; sdk.activateElement?.(); }
    playingUri = t.uri; startedAt = Date.now();
    snap = { position: 0, duration: t.duration, paused: false, at: Date.now(), uri: t.uri };
    await api(`/me/player/play?device_id=${dev}`, { method: 'PUT', body: JSON.stringify({ uris: [t.uri] }) });
  },
  pause() { snap.paused = true; return mobile ? api('/me/player/pause', { method: 'PUT' }) : sdk?.pause(); },
  resume() { snap.paused = false; snap.at = Date.now(); return mobile ? api('/me/player/play', { method: 'PUT' }) : sdk?.resume(); },
  seek(ms) { snap.position = ms; snap.at = Date.now(); return mobile ? api(`/me/player/seek?position_ms=${Math.round(ms)}`, { method: 'PUT' }) : sdk?.seek(ms); },
  stop() { playingUri = null; clearInterval(poll); if (!snap.paused) this.pause()?.catch?.(() => {}); snap.paused = true; },
  setVolume(v) { vol = v; if (!mobile) sdk?.setVolume(v); },
  state() {
    const pos = snap.paused ? snap.position : snap.position + (Date.now() - snap.at);
    return { position: Math.min(pos, snap.duration || pos), duration: snap.duration, paused: snap.paused };
  },
};

return { spotify, redirectUri };
})();


const P = { spotify, youtube, apple, local };
const ORDER = ['spotify', 'youtube', 'apple', 'local'];
const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = ms => { if (!ms || !isFinite(ms)) return '0:00'; const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const key = t => `${t.provider}:${t.id}`;
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const S = {
  results: [], filter: 'all', lastQ: '',
  queue: store.get('crate.queue', []).filter(t => t.provider !== 'local'),
  index: -1, cur: null, shuffle: false, repeat: false,
  liked: store.get('crate.liked', []),
  playlists: store.get('crate.playlists', []),   // [{id, name, by, tracks}]
  volume: store.get('crate.volume', 0.8),
  focus: { albums: 0, playlists: 0 },
  view: 'albums',
};
const savePl = () => store.set('crate.playlists', S.playlists);
const saveQ = () => store.set('crate.queue', S.queue.filter(t => t.provider !== 'local'));

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 3800);
}
window.addEventListener('crate:error', e => { toast(e.detail); next(); });

/* ================= views ================= */
function show(view) {
  S.view = view;
  $$('.nav').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  $$('.view').forEach(v => v.classList.toggle('on', v.id === `v-${view}`));
  if (view === 'albums' || view === 'playlists') renderShelf(view);
  if (view === 'queue') renderQueue();
  if (view === 'services') renderServices();
  if (view === 'search') setTimeout(() => $('#q').focus(), 0);
  try { localStorage.setItem('crate.view', view); } catch {}
}
$$('.nav').forEach(b => b.onclick = () => show(b.dataset.view));
$('#miniOpen').onclick = () => show('now');

const dot = p => `<i class="dot" style="--c:${P[p].color}"></i>`;
const I = {
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  cross: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  note: '<svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>',
  pl: '<svg viewBox="0 0 24 24"><path d="M4 6h12M4 12h12M4 18h7M18 14v8M14 18h8"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z"/></svg>',
};
const isLiked = t => S.liked.some(l => key(l) === key(t));
const bg = url => url ? `background-image:url('${esc(url)}')` : '';

function acts(t, ctx) {
  const removable = ctx === 'queue' || (ctx.startsWith('pl:') && ctx !== 'pl:liked');
  return `<span class="acts">
    ${removable ? `<button data-act="remove" aria-label="Remove">${I.cross}</button>` : `<button data-act="add" aria-label="Add to queue">${I.plus}</button>`}
    ${t.provider !== 'local' ? `<button data-act="pl" aria-label="Add to playlist">${I.pl}</button>
    <button data-act="like" class="${isLiked(t) ? 'liked' : ''}" aria-label="Like">${I.heart}</button>` : ''}</span>`;
}
function row(t, i, ctx) {
  const cur = S.cur && key(S.cur) === key(t);
  return `<div class="row${cur ? ' cur' : ''}" data-i="${i}" data-ctx="${esc(ctx)}">
    <button class="thumb" data-act="play" aria-label="Play ${esc(t.title)}" style="${bg(t.art)}">${t.art ? '' : I.note}<span class="dot" style="--c:${P[t.provider].color}"></span></button>
    <button class="rt" data-act="play"><b>${esc(t.title)}</b><small>${esc(t.artist)}${t.album ? ' · ' + esc(t.album) : ''}</small></button>
    <span class="dur">${t.duration ? fmt(t.duration) : ''}</span>${acts(t, ctx)}</div>`;
}
function tile(t, i) {
  const cur = S.cur && key(S.cur) === key(t);
  return `<div class="tile${cur ? ' cur' : ''}" data-i="${i}" data-ctx="results">
    <button class="cover" data-act="play" aria-label="Play ${esc(t.title)}" style="${bg(t.art)}">
      ${t.art ? '' : I.note}<span class="tag">${dot(t.provider)}${esc(P[t.provider].name)}</span><span class="pbtn">${I.play}</span></button>
    <div class="tmeta"><button class="rt" data-act="play"><b>${esc(t.title)}</b><small>${esc(t.artist)}</small></button>${acts(t, 'results')}</div></div>`;
}

/* ---- collections: playlists (incl. Liked) and albums built from everything you've saved ---- */
function allPlaylists() {
  return [{ id: 'liked', name: 'Liked songs', by: 'You', tracks: S.liked, builtin: true }, ...S.playlists];
}
function allAlbums() {
  const map = new Map();
  for (const t of [...S.liked, ...S.playlists.flatMap(p => p.tracks)]) {
    if (!t.album || t.provider === 'local') continue;
    const k = `${t.album.toLowerCase()}|${t.artist.split(',')[0].toLowerCase()}`;
    if (!map.has(k)) map.set(k, { id: k, name: t.album, by: t.artist.split(',')[0], art: t.art, tracks: [] });
    const a = map.get(k);
    if (!a.tracks.some(x => key(x) === key(t))) a.tracks.push(t);
    if (!a.art && t.art) a.art = t.art;
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}
const coll = kind => kind === 'albums' ? allAlbums() : allPlaylists();

function listFor(ctx) {
  if (ctx === 'results') return S.filter === 'all' ? S.results : S.results.filter(t => t.provider === S.filter);
  if (ctx === 'queue') return S.queue;
  if (ctx.startsWith('pl:')) return allPlaylists().find(p => p.id === ctx.slice(3))?.tracks || [];
  if (ctx.startsWith('al:')) return allAlbums().find(a => a.id === ctx.slice(3))?.tracks || [];
  return [];
}

function onListClick(e) {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const r = b.closest('.row,.tile'); const ctx = r.dataset.ctx; const list = listFor(ctx); const i = +r.dataset.i; const t = list[i];
  if (!t) return;
  const act = b.dataset.act;
  if (act === 'play') { if (ctx === 'queue') playIndex(i); else playList(list, i); }
  if (act === 'add') { S.queue.push(t); saveQ(); toast(`Added "${t.title}" to the queue`); }
  if (act === 'like') toggleLike(t);
  if (act === 'pl') openPlDialog(t);
  if (act === 'remove') {
    if (ctx === 'queue') { S.queue.splice(i, 1); if (i < S.index) S.index--; else if (i === S.index) S.index = -1; saveQ(); renderQueue(); }
    else { const p = S.playlists.find(p => p.id === ctx.slice(3)); p.tracks.splice(i, 1); savePl(); renderShelf('playlists'); }
  }
}
['#results', '#queue', '#tracks-albums', '#tracks-playlists'].forEach(s => $(s).addEventListener('click', onListClick));

function playList(list, i, shuffle) {
  S.queue = list.slice(); saveQ();
  S.shuffle = !!shuffle; $('#shuffle').classList.toggle('on', S.shuffle);
  playIndex(shuffle ? Math.floor(Math.random() * list.length) : i);
}

function toggleLike(t) {
  const i = S.liked.findIndex(l => key(l) === key(t));
  if (i >= 0) S.liked.splice(i, 1); else S.liked.unshift({ ...t });
  store.set('crate.liked', S.liked); renderAll();
}

/* ---- add-to-playlist dialog ---- */
let dlgTrack = null;
function openPlDialog(t) {
  dlgTrack = t;
  $('#plDlgT').textContent = t ? `Add "${t.title}" to…` : 'New playlist';
  $('#plChoices').innerHTML = !t ? '' : S.playlists.length
    ? S.playlists.map((p, i) => `<button data-i="${i}"><span class="mosaic sm">${mosaic(p)}</span><span><b>${esc(p.name)}</b><small>${p.tracks.length} songs</small></span></button>`).join('')
    : '<p class="muted">No playlists yet. Name one below.</p>';
  $('#plName').value = '';
  $('#plDlg').showModal();
}
$('#plChoices').onclick = e => {
  const b = e.target.closest('[data-i]'); if (!b || !dlgTrack) return;
  const p = S.playlists[+b.dataset.i];
  if (!p.tracks.some(x => key(x) === key(dlgTrack))) p.tracks.push({ ...dlgTrack });
  savePl(); $('#plDlg').close(); toast(`Added to ${p.name}`); renderAll();
};
$('#plNew').onsubmit = e => {
  e.preventDefault();
  const name = $('#plName').value.trim(); if (!name) return;
  const p = { id: `u${Date.now().toString(36)}`, name, by: 'You', tracks: dlgTrack ? [{ ...dlgTrack }] : [] };
  S.playlists.push(p); savePl(); $('#plDlg').close();
  toast(dlgTrack ? `Created ${name} with "${dlgTrack.title}"` : `Created ${name}`);
  if (S.view === 'playlists') { S.focus.playlists = allPlaylists().length - 1; renderShelf('playlists'); }
};
$('#plClose').onclick = () => $('#plDlg').close();
$('#nowAddPl').onclick = () => S.cur && S.cur.provider !== 'local' && openPlDialog(S.cur);
$('#nowLike').onclick = () => S.cur && S.cur.provider !== 'local' && toggleLike(S.cur);

/* ================= cover-stack carousel ================= */
function mosaic(c) {
  const arts = [...new Set(c.tracks.map(t => t.art).filter(Boolean))].slice(0, 4);
  if (arts.length >= 4) return arts.map(a => `<i style="${bg(a)}"></i>`).join('');
  if (arts.length) return `<i class="one" style="${bg(arts[0])}"></i>`;
  return `<i class="none">${esc((c.name || '?').trim()[0]?.toUpperCase() || '♪')}</i>`;
}
const coverHtml = (kind, c) => kind === 'albums'
  ? `<span class="mosaic"><i class="one" style="${bg(c.art)}">${c.art ? '' : I.note}</i></span>`
  : `<span class="mosaic">${mosaic(c)}</span>`;

function renderShelf(kind) {
  const items = coll(kind);
  const flow = $(`#flow-${kind}`);
  S.focus[kind] = Math.min(S.focus[kind], Math.max(0, items.length - 1));
  if (!items.length) {
    flow.innerHTML = '';
    $(`#info-${kind}`).innerHTML = `<div class="kind">${kind === 'albums' ? 'Albums' : 'Playlists'}</div>
      <h1>${kind === 'albums' ? 'No albums yet' : 'No playlists yet'}</h1>
      <p class="by">${kind === 'albums' ? 'Albums appear here as you like songs or add them to playlists.' : 'Search for a song and tap the playlist button to start one.'}</p>`;
    $(`#tracks-${kind}`).innerHTML = '';
    return;
  }
  flow.innerHTML = items.map((c, i) => `<button class="fc" data-i="${i}" aria-label="${esc(c.name)}">${coverHtml(kind, c)}</button>`).join('');
  requestAnimationFrame(() => { scrollToItem(kind, S.focus[kind], 'instant'); layoutFlow(kind); renderFocus(kind); });
}

function layoutFlow(kind) {
  const flow = $(`#flow-${kind}`); const mid = flow.scrollLeft + flow.clientWidth / 2;
  let best = 0, bestD = Infinity;
  flow.querySelectorAll('.fc').forEach((el, i) => {
    const step = el.offsetWidth * 0.42;
    const d = (el.offsetLeft + el.offsetWidth / 2 - mid) / step;
    const a = Math.min(Math.abs(d), 4), s = Math.sign(d);
    el.style.transform = `translateX(${-s * Math.max(0, a - 1) * 8}px) rotateY(${-s * Math.min(a, 1) * 38}deg) scale(${1 - Math.min(a, 3) * 0.1})`;
    el.style.zIndex = String(100 - Math.round(a * 10));
    el.style.filter = `brightness(${1 - Math.min(a, 3) * 0.18})`;
    el.classList.toggle('focus', a < 0.5);
    if (Math.abs(d) < bestD) { bestD = Math.abs(d); best = i; }
  });
  if (best !== S.focus[kind]) { S.focus[kind] = best; clearTimeout(layoutFlow.t); layoutFlow.t = setTimeout(() => renderFocus(kind), 90); }
}
function scrollToItem(kind, i, behavior = 'smooth') {
  const flow = $(`#flow-${kind}`); const el = flow.children[i]; if (!el) return;
  flow.scrollTo({ left: el.offsetLeft + el.offsetWidth / 2 - flow.clientWidth / 2, behavior });
}
function renderFocus(kind) {
  const c = coll(kind)[S.focus[kind]]; if (!c) return;
  const ctx = (kind === 'albums' ? 'al:' : 'pl:') + c.id;
  const mins = Math.round(c.tracks.reduce((s, t) => s + (t.duration || 0), 0) / 60000);
  $(`#info-${kind}`).innerHTML = `
    <div class="kind">${kind === 'albums' ? 'Album' : 'Playlist'}</div>
    <h1>${esc(c.name)}</h1>
    <p class="by">${kind === 'albums' ? esc(c.by) : `by ${esc(c.by)}`} · ${c.tracks.length} song${c.tracks.length === 1 ? '' : 's'}${mins ? ` · ${mins} min` : ''}</p>
    <div class="shelfbtns">
      <button class="btn" data-sh="play" ${c.tracks.length ? '' : 'disabled'}>${I.play}Play</button>
      <button class="btn alt" data-sh="shuffle" ${c.tracks.length ? '' : 'disabled'}>Shuffle</button>
      ${kind === 'playlists' && !c.builtin ? '<button class="ghost" data-sh="delete">Delete</button>' : ''}
      ${kind === 'playlists' ? '<button class="ghost" data-sh="new">New playlist</button>' : ''}
      ${kind === 'playlists' && spotify.ready() ? '<button class="ghost" data-sh="import">Import from Spotify</button>' : ''}
    </div>
    <p class="hint">Scroll, drag or use ← → to flip through · Enter plays</p>`;
  $(`#tracks-${kind}`).innerHTML = c.tracks.length ? c.tracks.map((t, i) => row(t, i, ctx)).join('')
    : `<div class="empty">${c.builtin ? 'Tap the heart on any song to keep it here.' : 'Empty playlist. Add songs from search with the playlist button.'}</div>`;
}

for (const kind of ['albums', 'playlists']) {
  const flow = $(`#flow-${kind}`);
  flow.addEventListener('scroll', () => requestAnimationFrame(() => layoutFlow(kind)), { passive: true });
  flow.addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); flow.scrollLeft += e.deltaY; } }, { passive: false });
  flow.addEventListener('click', e => {
    const b = e.target.closest('.fc'); if (!b || Date.now() - dragEnd < 300) return;
    const i = +b.dataset.i;
    if (i === S.focus[kind]) { const c = coll(kind)[i]; if (c.tracks.length) playList(c.tracks, 0); }
    else scrollToItem(kind, i);
  });
  flow.addEventListener('keydown', e => {
    const n = coll(kind).length;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); scrollToItem(kind, Math.max(0, Math.min(n - 1, S.focus[kind] + (e.key === 'ArrowRight' ? 1 : -1)))); }
    if (e.key === 'Enter') { const c = coll(kind)[S.focus[kind]]; if (c?.tracks.length) playList(c.tracks, 0); }
  });
  // Mouse drag to flip, like a record crate.
  let drag = null, dragEnd = 0;
  flow.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse') drag = { x: e.clientX, s: flow.scrollLeft, moved: false }; });
  addEventListener('pointermove', e => { if (!drag) return; const dx = e.clientX - drag.x; if (Math.abs(dx) > 4) { drag.moved = true; flow.classList.add('dragging'); } flow.scrollLeft = drag.s - dx; });
  addEventListener('pointerup', () => { if (!drag) return; const moved = drag.moved; drag = null; flow.classList.remove('dragging'); if (moved) { dragEnd = Date.now(); scrollToItem(kind, S.focus[kind]); } });

  $(`#info-${kind}`).addEventListener('click', async e => {
    const b = e.target.closest('[data-sh]'); if (!b) return;
    const c = coll(kind)[S.focus[kind]];
    if (b.dataset.sh === 'play') playList(c.tracks, 0);
    if (b.dataset.sh === 'shuffle') playList(c.tracks, 0, true);
    if (b.dataset.sh === 'new') { dlgTrack = null; openPlDialog(null); }
    if (b.dataset.sh === 'delete') {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to delete'; return; }
      S.playlists = S.playlists.filter(p => p.id !== c.id); savePl(); S.focus.playlists = Math.max(0, S.focus.playlists - 1); renderShelf('playlists');
    }
    if (b.dataset.sh === 'import') {
      b.textContent = 'Importing…'; b.disabled = true;
      try {
        const [lists, liked] = await Promise.all([spotify.playlists(), spotify.likes().catch(() => [])]);
        for (const l of lists) { const ex = S.playlists.find(p => p.id === l.id); if (ex) Object.assign(ex, l); else S.playlists.push(l); }
        const have = new Set(S.liked.map(key)); S.liked.push(...liked.filter(t => !have.has(key(t))));
        store.set('crate.liked', S.liked); savePl(); renderShelf('playlists'); toast(`Imported ${lists.length} Spotify playlists`);
      } catch (err) { toast(err.message); renderFocus('playlists'); }
    }
  });
}
addEventListener('resize', () => { if (S.view === 'albums' || S.view === 'playlists') layoutFlow(S.view); });

/* ================= search ================= */
function renderChips() {
  const counts = {}; S.results.forEach(t => counts[t.provider] = (counts[t.provider] || 0) + 1);
  $('#chips').innerHTML = !S.results.length ? '' :
    `<button class="chip${S.filter === 'all' ? ' on' : ''}" data-f="all">All ${S.results.length}</button>` +
    ORDER.filter(p => counts[p]).map(p => `<button class="chip${S.filter === p ? ' on' : ''}" data-f="${p}">${dot(p)}${esc(P[p].name)} ${counts[p]}</button>`).join('');
}
$('#chips').onclick = e => { const c = e.target.closest('[data-f]'); if (c) { S.filter = c.dataset.f; renderChips(); renderResults(); } };

function renderResults() {
  const list = listFor('results');
  if (!S.lastQ) {
    const ready = ORDER.filter(p => P[p].ready()).map(p => P[p].name);
    $('#results').innerHTML = `<div class="empty">Searching ${ready.length ? esc(ready.join(', ')) : 'nothing yet'}.<br>Connect more under <b>Services</b>.</div>`;
    return;
  }
  $('#results').innerHTML = list.length ? list.map((t, i) => tile(t, i)).join('') : `<div class="empty">No results for "${esc(S.lastQ)}".</div>`;
}
$('#searchForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('#q').value.trim(); if (!q) return;
  $('#q').blur();
  S.lastQ = q; S.filter = 'all';
  $('#results').innerHTML = '<div class="empty">Searching…</div>';
  const active = ORDER.filter(p => P[p].ready());
  const settled = await Promise.allSettled(active.map(p => P[p].search(q)));
  const lists = settled.map((r, i) => r.status === 'rejected' ? (toast(r.reason.message || `${P[active[i]].name} search failed`), []) : r.value);
  S.results = [];
  for (let i = 0; lists.some(l => l[i]); i++) lists.forEach(l => l[i] && S.results.push(l[i]));
  renderChips(); renderResults();
};

/* ================= playback ================= */
let curProvider = null;
async function playIndex(i) {
  if (i < 0 || i >= S.queue.length) return;
  const t = S.queue[i];
  if (curProvider && curProvider !== P[t.provider]) curProvider.stop();
  S.index = i; S.cur = t; curProvider = P[t.provider];
  saveQ(); renderNow(); renderAll();
  try { curProvider.setVolume?.(S.volume); await curProvider.play(t); }
  catch (err) { toast(err.message || 'Could not play that track'); setPlayIcon(true); }
}
function next(auto) {
  if (!S.queue.length) return;
  if (auto && S.repeat === 'one') return playIndex(S.index);
  let i = S.shuffle ? Math.floor(Math.random() * S.queue.length) : S.index + 1;
  if (i >= S.queue.length) { if (S.repeat) i = 0; else { setPlayIcon(true); return; } }
  playIndex(i);
}
function prev() {
  const st = curProvider?.state();
  if (st && st.position > 3000) return curProvider.seek(0);
  playIndex(Math.max(0, S.index - 1));
}
const ended = () => next(true);
audioEngine.setEnded(ended); youtube.setEnded(ended); spotify.setEnded(ended);

function togglePlay() {
  if (!curProvider) { if (S.queue.length) playIndex(Math.max(0, S.index)); return; }
  const st = curProvider.state();
  Promise.resolve(st.paused ? curProvider.resume() : curProvider.pause()).catch(e => toast(e.message));
}
$$('[data-ctl]').forEach(b => b.onclick = () => ({ play: togglePlay, next: () => next(), prev })[b.dataset.ctl]());
$('#shuffle').onclick = () => { S.shuffle = !S.shuffle; $('#shuffle').classList.toggle('on', S.shuffle); };
$('#repeat').onclick = () => {
  S.repeat = S.repeat === false ? 'all' : S.repeat === 'all' ? 'one' : false;
  $('#repeat').classList.toggle('on', !!S.repeat);
  $('#repeat').setAttribute('aria-label', `Repeat: ${S.repeat || 'off'}`);
  toast(`Repeat ${S.repeat || 'off'}`);
};
$('#clearQ').onclick = () => { S.queue = S.cur ? [S.cur] : []; S.index = S.cur ? 0 : -1; saveQ(); renderQueue(); };
$('#vol').value = S.volume * 100;
$('#vol').oninput = e => { S.volume = e.target.value / 100; store.set('crate.volume', S.volume); curProvider?.setVolume?.(S.volume); };

let seeking = false;
for (const id of ['#seek', '#bigSeek']) {
  $(id).oninput = () => { seeking = true; };
  $(id).onchange = e => { seeking = false; const st = curProvider?.state(); if (st?.duration) curProvider.seek(e.target.value / 1000 * st.duration); };
}
function setPlayIcon(paused) {
  $$('.playIco').forEach(s => s.innerHTML = paused ? '<path d="M7 4l13 8-13 8z"/>' : '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>');
  $$('[data-ctl=play]').forEach(b => b.setAttribute('aria-label', paused ? 'Play' : 'Pause'));
}
setInterval(() => {
  if (!curProvider) return;
  const st = curProvider.state();
  setPlayIcon(st.paused);
  const dur = st.duration || S.cur?.duration || 0;
  $('#tCur').textContent = $('#bCur').textContent = fmt(st.position);
  $('#tDur').textContent = $('#bDur').textContent = fmt(dur);
  if (!seeking) {
    const p = dur ? st.position / dur : 0;
    for (const id of ['#seek', '#bigSeek']) { $(id).value = Math.round(p * 1000); $(id).style.setProperty('--p', `${p * 100}%`); }
  }
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = st.paused ? 'paused' : 'playing';
}, 400);

function renderNow() {
  const t = S.cur; if (!t) return;
  const isYt = t.provider === 'youtube';
  $('#ytHost').classList.toggle('on', isYt);
  $('#art').style.backgroundImage = t.art && !isYt ? `url("${t.art}")` : '';
  $('#art').classList.toggle('blank', !t.art || isYt);
  $('#nowTitle').textContent = t.title; $('#nowArtist').textContent = [t.artist, t.album].filter(Boolean).join(' · ');
  $('#nowSvc').innerHTML = `${dot(t.provider)}${esc(P[t.provider].name)}${t.provider === 'spotify' && spotify.mobile ? ' · playing in the Spotify app' : ''}`;
  $('#nowLike').classList.toggle('liked', isLiked(t));
  $('#miniTitle').textContent = t.title;
  $('#miniSub').innerHTML = `${dot(t.provider)}${esc(t.artist)}`;
  $('#miniArt').style.backgroundImage = t.art ? `url("${t.art}")` : '';
  document.title = `${t.title} · Crate`;
  setBackdrop(t.art);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album || P[t.provider].name, artwork: t.art ? [{ src: t.art, sizes: '512x512' }] : [] });
  }
}
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', togglePlay); ms.setActionHandler('pause', togglePlay);
  ms.setActionHandler('nexttrack', () => next()); ms.setActionHandler('previoustrack', prev);
}
document.addEventListener('keydown', e => {
  if (e.target.matches('input') || $('#plDlg').open) return;
  if (e.code === 'Space' && !e.target.closest('button')) { e.preventDefault(); togglePlay(); }
  if (e.key === '/') { e.preventDefault(); show('search'); }
});

/* ================= reactive backdrop =================
   Pull 3 colours from the cover, mute them, and let them drift slowly behind everything.
   If the image host blocks pixel reads, the blurred cover itself still tints the page. */
function muted([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  let h = 0, s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = Math.round(h * 60 + 360) % 360;
  return `hsl(${h} ${Math.round(Math.min(s, 0.42) * 100)}% ${Math.round(Math.min(Math.max(l, 0.32), 0.6) * 100)}%)`;
}
function palette(img) {
  const c = document.createElement('canvas'); c.width = c.height = 24;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 24, 24);
  const px = x.getImageData(0, 0, 24, 24).data;   // throws if the host doesn't allow reading
  const bins = new Map();
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    const k = `${r >> 5},${g >> 5},${b >> 5}`;
    const sat = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    const e = bins.get(k) || { n: 0, w: 0, r: 0, g: 0, b: 0 };
    e.n++; e.w += 0.4 + sat; e.r += r; e.g += g; e.b += b; bins.set(k, e);
  }
  const top = [...bins.values()].sort((a, b) => b.w - a.w).slice(0, 3).map(e => [e.r / e.n, e.g / e.n, e.b / e.n]);
  while (top.length < 3) top.push(top[0] || [90, 90, 100]);
  return top.map(muted);
}
function setBackdrop(url) {
  const root = document.documentElement;
  $('#bgart').style.backgroundImage = url ? `url("${url}")` : '';
  $('#bgart').classList.toggle('on', !!url);
  if (!url) return;
  const img = new Image(); img.crossOrigin = 'anonymous';
  img.onload = () => {
    try { palette(img).forEach((c, i) => root.style.setProperty(`--c${i + 1}`, c)); root.classList.add('tinted'); }
    catch { root.classList.remove('tinted'); }
  };
  img.onerror = () => root.classList.remove('tinted');
  img.src = url;
}

/* ================= queue & services ================= */
function renderQueue() {
  $('#queue').innerHTML = S.queue.length ? S.queue.map((t, i) => row(t, i, 'queue')).join('') : '<div class="empty">The queue is empty. Play an album or playlist, or tap + on any song.</div>';
}
function renderAll() {
  renderResults();
  if (S.view === 'queue') renderQueue();
  if (S.view === 'albums' || S.view === 'playlists') renderFocus(S.view);
  if (S.cur) $('#nowLike').classList.toggle('liked', isLiked(S.cur));
}
function renderServices() {
  const st = on => `<span class="status ${on ? 'ok' : ''}">${on ? 'Connected' : 'Not connected'}</span>`;
  $('#services').innerHTML = `
  <div class="card"><h3>${dot('spotify')}Spotify</h3>${st(spotify.ready())}<p>${spotify.blurb}</p>
    ${spotify.ready() ? '<p>Import your playlists from the Playlists tab.</p><button class="btn alt" id="spOut">Disconnect</button>' : `
    <label for="spId">Client ID from developer.spotify.com/dashboard</label>
    <input type="text" id="spId" value="${esc(spotify.getClient())}" placeholder="32-character Client ID" spellcheck="false">
    <p>Add this exact Redirect URI to your Spotify app: <code>${esc(redirectUri)}</code></p>
    <button class="btn" id="spIn">Connect Spotify</button>`}</div>
  <div class="card"><h3>${dot('youtube')}YouTube</h3>${st(youtube.ready())}<p>${youtube.blurb}</p>
    <label for="ytKey">YouTube Data API v3 key</label>
    <input type="text" id="ytKey" value="${esc(youtube.getKey())}" placeholder="AIza…" spellcheck="false">
    <button class="btn" id="ytSave">${youtube.ready() ? 'Update key' : 'Save key'}</button></div>
  <div class="card"><h3>${dot('apple')}Apple previews</h3>${st(apple.ready())}<p>${apple.blurb}</p>
    <button class="btn alt" id="apTog">${apple.ready() ? 'Turn off' : 'Turn on'}</button></div>
  <div class="card"><h3>${dot('local')}This device</h3><span class="status ${local.count() ? 'ok' : ''}">${local.count()} files loaded</span><p>${local.blurb}</p>
    <button class="btn" id="addFiles">Add music files</button></div>`;
  $('#spIn')?.addEventListener('click', () => { const id = $('#spId').value.trim(); if (!/^[0-9a-f]{32}$/i.test(id)) return toast('That doesn\'t look like a Spotify Client ID'); spotify.login(id); });
  $('#spOut')?.addEventListener('click', () => { spotify.logout(); renderServices(); });
  $('#ytSave').onclick = () => { youtube.setKey($('#ytKey').value); toast(youtube.ready() ? 'YouTube key saved' : 'YouTube key removed'); renderServices(); };
  $('#apTog').onclick = () => { localStorage.setItem('crate.apple.off', apple.ready() ? '1' : '0'); renderServices(); };
  $('#addFiles').onclick = () => $('#files').click();
}
function showLocal() { S.results = local.all(); S.lastQ = 'your files'; S.filter = 'all'; renderChips(); renderResults(); show('search'); }
$('#files').onchange = e => { const n = local.add(e.target.files); e.target.value = ''; toast(`${n} local files ready`); showLocal(); };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) { local.add(e.dataTransfer.files); toast(`${local.count()} local files ready`); showLocal(); } });

/* ================= start ================= */
spotify.handleRedirect().then(ok => { if (ok) { toast('Spotify connected'); show('services'); } }).catch(e => { toast(e.message); show('services'); });
renderResults(); setPlayIcon(true);
let lastView = null; try { lastView = localStorage.getItem('crate.view'); } catch {}
show(['albums', 'playlists', 'search', 'queue'].includes(lastView) ? lastView : (S.liked.length || S.playlists.length ? 'playlists' : 'search'));
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
