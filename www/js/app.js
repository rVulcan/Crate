import { spotify, redirectUri, capCall, capListen } from './providers/spotify.js';
import { youtube } from './providers/youtube.js';
import { apple } from './providers/apple.js';
import { local } from './providers/local.js';
import { audioEngine } from './providers/audio.js';
import { background } from './bg.js';
import { viz, STYLES } from './viz.js';
import { createHistory, createTracker, albumIndex, albumProgress, listenedAlbums } from './history.js';
import { albumEntry, libraryAlbums, isLegacy, visibleTracks as visibleIn, hideTrack } from './albums.js';
import { createCleanup } from './cleanup/engine.js';
import { files, backups } from './cleanup/files.js';

/* ================= basics ================= */
const P = { spotify, youtube, apple, local };
const ORDER = ['spotify', 'youtube', 'apple', 'local'];
// Fingerprint of the key every Android build is signed with (needed once in Spotify's developer dashboard).
const ANDROID_SHA1 = '40:5B:4A:5C:1F:10:F9:61:76:DA:49:9B:D4:4C:90:96:8E:26:F8:7B';
const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = ms => { if (!ms || !isFinite(ms)) return '0:00'; const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const key = t => `${t.provider}:${t.id}`;
const mobile = matchMedia('(max-width:760px)');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
// Galaxy Z Flip front screen (Flex Window): a small, nearly square screen.
const coverMQ = matchMedia('(max-width:540px) and (max-height:560px)');
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const S = {
  results: { tracks: [], albums: [], artists: [] }, filter: 'all', kind: 'all', lastQ: '', albumMore: {},
  queue: store.get('crate.queue', []).filter(t => t.provider !== 'local'),
  index: -1, cur: null, shuffle: false, repeat: false,
  liked: store.get('crate.liked', []),
  playlists: store.get('crate.playlists', []),     // Crate playlists + synced Spotify playlists
  saved: store.get('crate.savedAlbums', []),        // albums saved from album pages
  // Things removed from Crate's library. Spotify sync respects these, so automatic sync can stay on.
  hidden: { playlists: [], albums: [], likes: [], tracks: {}, ...store.get('crate.hidden', {}) },
  volume: store.get('crate.volume', 0.8),
  view: 'playlists', prevView: 'playlists', pages: [],
  sel: { albums: null, playlists: 'liked' }, libFilter: { albums: '', playlists: '' },
  libView: store.get('crate.libView', 'wheel'),   // 'wheel' (cover wheel) or 'list'
  albumsMode: store.get('crate.albumsMode', 'all'), // 'all' or 'listened' (albums you've listened to)
};
// Crate's own listening history (this device only; see history.js).
const hist = createHistory(store);
// Tells console mode that the song, queue, volume or library changed (at most once per task).
const watchers = new Set();
let telling = false;
function emitChange() {
  if (telling || !watchers.size) return;
  telling = true;
  queueMicrotask(() => { telling = false; watchers.forEach(fn => fn()); });
}
let version = 0;   // bumps whenever library data changes (cache key for derived albums)
// Library cleanup (merged duplicates, fixed tags on your files). See js/cleanup/.
const cleanup = createCleanup({ load: () => store.get('crate.cleanup', null), save: s => store.set('crate.cleanup', s) });
const canon = t => cleanup.canonical(key(t));   // one id for every source of a merged song
let cleanT = 0, cleaning = false, cleanedSig = '';   // cleanup runner state (see "library cleanup" below)
let likedKeys = new Set(S.liked.map(key));
let likedCanon = new Set(S.liked.map(canon));
const relike = () => { likedCanon = new Set(S.liked.map(canon)); };
const saveLiked = () => { likedKeys = new Set(S.liked.map(key)); relike(); store.set('crate.liked', S.liked); version++; scheduleCleanup(); emitChange(); };
const savePl = () => { store.set('crate.playlists', S.playlists); version++; scheduleCleanup(); emitChange(); };
const saveSaved = () => { store.set('crate.savedAlbums', S.saved); version++; scheduleCleanup(); emitChange(); };
const saveHidden = () => { store.set('crate.hidden', S.hidden); version++; emitChange(); };
const saveQ = () => { store.set('crate.queue', S.queue.filter(t => t.provider !== 'local')); emitChange(); };
const isLiked = t => likedCanon.has(canon(t));

function toast(msg, undo) {
  const t = $('#toast');
  t.innerHTML = esc(msg) + (undo ? ' <button class="undo">Undo</button>' : '');
  t.style.pointerEvents = undo ? 'auto' : 'none';
  if (undo) t.querySelector('.undo').onclick = () => { undo(); t.classList.remove('on'); };
  t.classList.add('on');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), undo ? 6000 : 3800);
}
window.addEventListener('crate:error', e => { toast(e.detail); next(); });
window.addEventListener('crate:info', e => toast(e.detail));

/* ================= small html pieces ================= */
const I = {
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/></svg>',
  dots: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg>',
  note: '<svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path class="fill" d="M7 4l13 8-13 8z"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  shuffle: '<svg viewBox="0 0 24 24"><path d="M16 4h4v4M4 20 20 4M20 16v4h-4M15 15l5 5M4 4l5 5"/></svg>',
};
const dot = p => P[p] ? `<i class="dot" style="--c:${P[p].color}"></i>` : '';
const img = (src, cls = '') => src ? `<img class="${cls}" src="${esc(src)}" alt="" loading="lazy" decoding="async">` : '';
// big = cover shown large (wheel, headers): use full-size art; small = list rows: use thumbnails.
function mosaicHtml(tracks, name, big) {
  const arts = [...new Set(tracks.map(t => (big ? t.art || t.thumb : t.thumb || t.art)).filter(Boolean))].slice(0, 4);
  if (arts.length >= 4) return `<span class="mosaic">${arts.map(a => img(a)).join('')}</span>`;
  if (arts.length) return `<span class="mosaic">${img(arts[0], 'one')}</span>`;
  return `<span class="mosaic"><span class="none">${name ? esc(name.trim()[0]?.toUpperCase() || '♪') : I.note}</span></span>`;
}
const coverOf = (c, big) => {
  if (c.type !== 'album') return mosaicHtml(c.tracks, c.name, big);
  const src = big ? c.art || c.thumb : c.thumb || c.art;
  return src ? `<span class="mosaic">${img(src, 'one')}</span>` : mosaicHtml(c.tracks, '', big);
};
const artistLinks = t => {
  const list = t.artists?.length ? t.artists.slice(0, 2) : [{ name: t.artist }];
  return list.map((a, i) => `<button class="lnk" data-act="artist" data-a="${i}">${esc(a.name)}</button>`).join(', ');
};

/* ================= track lists (drawn in chunks so big playlists stay fast) ================= */
const lists = new Map();   // ctx -> tracks currently shown with that ctx
function rowHtml(t, i) {
  const cur = S.cur && canon(S.cur) === canon(t);
  return `<div class="row${cur ? ' cur' : ''}" data-i="${i}" data-k="${esc(canon(t))}" style="--i:${i}">
    <span class="no">${i + 1}</span>
    <button class="th" data-act="play" aria-label="Play ${esc(t.title)}">${img(t.thumb || t.art) || I.note}${dot(t.provider)}</button>
    <div class="rt"><button class="ttl" data-act="play">${esc(t.title)}</button>
      <span class="meta">${artistLinks(t)}${t.album ? ` · <button class="lnk" data-act="album">${esc(t.album)}</button>` : ''}</span></div>
    <span class="dur">${t.duration ? fmt(t.duration) : ''}</span>
    <span class="acts">${t.provider !== 'local' ? `<button data-act="like" class="${isLiked(t) ? 'liked' : ''}" aria-label="Like">${I.heart}</button>` : ''}<button data-act="more" aria-label="More options">${I.dots}</button></span>
  </div>`;
}
function mountList(el, tracks, ctx, emptyHtml = '') {
  lists.set(ctx, tracks);
  el.dataset.ctx = ctx;
  el._io?.disconnect();
  if (!tracks.length) { el.innerHTML = emptyHtml; return; }
  let n = 0;
  const sentinel = document.createElement('div'); sentinel.className = 'more-rows';
  const step = () => {
    const end = Math.min(tracks.length, n + (n ? 150 : 60));
    sentinel.insertAdjacentHTML('beforebegin', tracks.slice(n, end).map((t, j) => rowHtml(t, n + j)).join(''));
    n = end;
    if (n >= tracks.length) { el._io?.disconnect(); sentinel.remove(); }
  };
  el.innerHTML = ''; el.append(sentinel); step();
  if (n < tracks.length) {
    el._io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) step(); }, { rootMargin: '600px' });
    el._io.observe(sentinel);
  }
}
function markCurrent() {
  $$('.row.cur').forEach(r => r.classList.remove('cur'));
  if (S.cur) $$(`.row[data-k="${CSS.escape(canon(S.cur))}"]`).forEach(r => r.classList.add('cur'));
}
function markLiked(t) {
  const on = isLiked(t);
  $$(`.row[data-k="${CSS.escape(canon(t))}"] [data-act=like]`).forEach(b => b.classList.toggle('liked', on));
  if (S.cur && canon(S.cur) === canon(t)) $('#nowLike').classList.toggle('liked', on);
}

/* ================= library data ================= */
const isSpotifyList = p => p.source === 'spotify' || String(p.id).startsWith('sp-');
const visibleTracks = p => visibleIn(p.tracks, S.hidden.tracks, p.id);
function allPlaylists() {
  const hid = new Set(S.hidden.playlists);
  // A merged song (same recording from several sources) shows once, where it first appears.
  return [{ id: 'liked', type: 'playlist', name: 'Liked songs', by: 'You', tracks: cleanup.dedupe(S.liked), builtin: true },
    ...S.playlists.filter(p => !hid.has(p.id)).map(p => ({ ...p, type: 'playlist', tracks: cleanup.dedupe(visibleTracks(p)) }))];
}
const albumKey = t => t.albumId ? `${t.provider}:${t.albumId}` : `n:${(t.album || '').toLowerCase()}|${(t.artist || '').split(',')[0].trim().toLowerCase()}`;
// Albums are only whole albums added from Search or an album page, and only while complete (albums.js).
// Liked songs and playlist songs stay songs: they no longer build albums automatically.
let albumCache = { v: -1, list: [] };
function allAlbums() {
  if (albumCache.v === version) return albumCache.list;
  albumCache = {
    v: version,
    list: libraryAlbums(S.saved, S.hidden.albums).map(a => {
      const k = `${a.provider}:${a.id}`;
      // tracks = what's shown (minus removed songs); allTracks = the whole album, for progress.
      return { ...a, type: 'album', id: k, albumId: a.id, name: a.title, by: a.artist, allTracks: a.tracks || [], tracks: cleanup.dedupe(visibleIn(a.tracks || [], S.hidden.tracks, k)), saved: true };
    }).sort((a, b) => a.name.localeCompare(b.name)),
  };
  return albumCache.list;
}
// Progress through an album, from the listening history.
// The album -> played songs index is rebuilt only when a new counted play is recorded.
let histV = 0, idxCache = { v: -1, idx: null };
// Song totals seen through cleanup's merges: a play of any source of a merged song counts once for it.
let songsCache = { v: '', songs: null };
const histSongs = () => { const v = `${histV}|${version}`; return songsCache.v === v ? songsCache.songs : (songsCache = { v, songs: cleanup.foldSongs(hist.songs) }).songs; };
const songIdx = () => idxCache.v === `${histV}|${version}` ? idxCache.idx : (idxCache = { v: `${histV}|${version}`, idx: albumIndex(histSongs()) }).idx;
const progressOf = c => albumProgress({ id: c.id, tracks: c.allTracks, count: c.count }, histSongs(), songIdx());
const progressText = p => p && p.played ? `${p.played} of ${p.total} played` : '';
const heardAlbums = () => listenedAlbums(allAlbums().map(c => ({ ...c, tracks: c.allTracks, real: c })), histSongs(), songIdx()).map(x => x.real);
const shownAlbums = () => S.albumsMode === 'listened' ? heardAlbums() : allAlbums();
const collections = kind => kind === 'albums' ? shownAlbums() : allPlaylists();
const findColl = (kind, id) => collections(kind).find(c => c.id === id);

/* ================= navigation ================= */
const isLib = v => v === 'albums' || v === 'playlists';
function show(view) {
  if (view !== 'page') { S.pages = []; if (view !== 'now') S.prevView = view; }
  S.view = view; document.documentElement.dataset.view = view;
  $$('.nav').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  const id = isLib(view) ? 'v-library' : `v-${view}`;
  $$('.view').forEach(v => v.classList.toggle('on', v.id === id));
  closeMenu();
  $('#libTools').hidden = !isLib(view);
  if (isLib(view)) { $('#lib').classList.remove('open'); renderLibrary(true); }
  if (view === 'queue') renderQueue();
  if (view === 'services') renderServices();
  if (view === 'search' && !mobile.matches) setTimeout(() => $('#q').focus(), 0);
  if (['albums', 'playlists', 'search', 'queue'].includes(view)) try { localStorage.setItem('crate.view', view); } catch {}
}
$$('.nav').forEach(b => b.addEventListener('click', () => show(b.dataset.view)));
$('#miniOpen').onclick = () => show('now');

function openPage(entry) {
  $('#libTools').hidden = true;
  if (S.view !== 'page' && S.view !== 'now') S.prevView = S.view;
  S.pages.push(entry);
  S.view = 'page'; document.documentElement.dataset.view = 'page';
  $$('.nav').forEach(b => b.classList.remove('on'));
  $$('.view').forEach(v => v.classList.toggle('on', v.id === 'v-page'));
  closeMenu();
  renderPage();
}
function back() {
  if (closeMenu()) return true;
  const d = [...$$('dialog')].find(x => x.open); if (d) { d.close(); return true; }
  if (S.view === 'page') { S.pages.pop(); if (S.pages.length) renderPage(); else show(S.prevView || 'playlists'); return true; }
  if (isLib(S.view) && $('#lib').classList.contains('open') && mobile.matches) { $('#lib').classList.remove('open'); return true; }
  if (S.view === 'now') { show(S.prevView || 'playlists'); return true; }
  return false;
}

/* ================= library view: wheel or list on the left, songs on the right ================= */
function libItemHtml(c, on) {
  const n = c.tracks.length;
  const pr = c.type === 'album' ? progressText(progressOf(c)) : '';
  const sub = c.type === 'album'
    ? `${dot(c.provider)}${esc(c.by || '')}${pr ? ` · ${pr}` : ''}`
    : `${isSpotifyList(c) ? dot('spotify') : ''}${c.builtin ? 'Your likes' : 'Playlist'} · ${n} song${n === 1 ? '' : 's'}`;
  return `<div class="li${on ? ' on' : ''}" role="option" aria-selected="${on}" tabindex="0" data-sel="${esc(c.id)}">
    <span class="cv">${coverOf(c)}</span><span><b>${esc(c.name)}</b><small>${sub}</small></span>
    <button class="more" data-limore="${esc(c.id)}" aria-label="Options for ${esc(c.name)}">${I.dots}</button></div>`;
}
function renderLibrary(anim) {
  const kind = S.view;
  $('#libNew').hidden = kind !== 'playlists';
  $('#albMode').hidden = kind !== 'albums';
  $$('#albMode [data-amode]').forEach(b => b.classList.toggle('on', b.dataset.amode === S.albumsMode));
  $('#libFilter').value = S.libFilter[kind];
  $('.lf').classList.toggle('has', !!S.libFilter[kind]);
  const all = collections(kind);
  if (!all.some(c => c.id === S.sel[kind])) S.sel[kind] = all[0]?.id || null;
  renderLibList();
  renderLibMain(anim);
}
function renderLibList() {
  const kind = S.view, f = S.libFilter[kind].toLowerCase();
  const all = collections(kind);
  const shown = f ? all.filter(c => `${c.name} ${c.by || ''}`.toLowerCase().includes(f)) : all;
  const empty = `<div class="empty">${f ? 'Nothing matches.' : kind === 'albums' ? (S.albumsMode === 'listened' ? `Albums you play show up here, most recent first. Crate's history on this device started ${new Date(hist.since).toLocaleDateString()}.` : 'Albums appear here when you add a whole album from Search or an album page.') : 'No playlists yet.'}</div>`;
  const foot = '';   // restoring removed items lives in Settings → Library
  const wheelOn = S.libView === 'wheel';
  $('#vWheel').classList.toggle('on', wheelOn); $('#vList').classList.toggle('on', !wheelOn);
  $('#libList').hidden = wheelOn; $('#libWheel').hidden = !wheelOn;
  if (wheelOn) renderWheel(shown, empty, foot);
  else $('#libList').innerHTML = (shown.length ? shown.map(c => libItemHtml(c, c.id === S.sel[kind])).join('') : empty) + foot;
}

/* ---- cover wheel: an endless semicircle of covers; whatever sits in the middle is selected ----
   Drawn as a fixed set of slots that are re-filled as it turns, so it loops forever and stays fast. */
const W = { items: [], pos: 0, target: null, raf: 0, center: -1, settle: 0, foot: '', slots: [], size: 0, step: 0, R: 0, left: 0, drag: null, wheelT: 0 };
const WH = 6;                                        // covers drawn on each side of the middle one
const endless = () => W.items.length >= 7;           // short lists just stop at the ends
const wmod = i => ((i % W.items.length) + W.items.length) % W.items.length;
const wheelW = () => $('#wheel').clientWidth || 320;
const clampPos = p => endless() ? p : Math.max(-0.35, Math.min(W.items.length - 0.65, p));
function renderWheel(shown, empty, foot) {
  const wheel = $('#wheel'), cap = $('#wcap');
  cancelAnimationFrame(W.raf); W.raf = 0; W.target = null; clearTimeout(W.settle);
  W.items = shown; W.foot = foot; W.center = -1;
  if (!shown.length) { wheel.innerHTML = ''; W.slots = []; cap.className = 'wcap alone'; cap.style.right = ''; cap.innerHTML = empty + foot; return; }
  cap.className = 'wcap';
  wheel.innerHTML = Array.from({ length: WH * 2 + 1 }, () => '<button class="wi" tabindex="-1"></button>').join('');
  W.slots = [...wheel.children];
  W.pos = Math.max(0, shown.findIndex(c => c.id === S.sel[S.view]));
  measureWheel(); drawWheel();
}
function measureWheel() {
  const wheel = $('#wheel'); if (!W.slots.length) return;
  const w = wheel.clientWidth || 320, h = wheel.clientHeight || 600;
  W.size = Math.round(Math.min(176, w * 0.46, h * (coverMQ.matches ? 0.46 : 0.3))); W.step = W.size * 0.5; W.R = Math.max(240, h * 0.6); W.left = Math.round(w * 0.06);
  W.slots.forEach(el => { el.style.width = el.style.height = `${W.size}px`; });
  $('#wcap').style.right = `${W.left + W.size + 16}px`;
}
function drawWheel() {
  const n = W.items.length; if (!n || !W.slots.length) return;
  const H = $('#wheel').clientHeight || 600, base = Math.round(W.pos);
  W.slots.forEach((el, s) => {
    const raw = base + s - WH;
    if (!endless() && (raw < 0 || raw >= n)) { el.style.visibility = 'hidden'; el._i = -1; return; }
    const i = endless() ? wmod(raw) : raw;
    if (el._i !== i) { el._i = i; el.innerHTML = coverOf(W.items[i], true); el.setAttribute('aria-label', W.items[i].name); }
    const d = raw - W.pos, a = Math.abs(d);
    const th = Math.max(-1.5, Math.min(1.5, (d * W.step) / W.R));        // angle on the arc
    const x = (wheelW() - W.left - W.size) - W.R * (1 - Math.cos(th));   // middle cover sits next to the songs; the rest curve away left
    const y = H / 2 + W.R * Math.sin(th) - W.size / 2;
    el.style.visibility = '';
    el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) rotate(${(-th * 24).toFixed(2)}deg) scale(${(1 - Math.min(a, 5) * 0.075).toFixed(3)})`;
    el.style.opacity = String(Math.max(0, 1 - Math.max(0, a - 0.5) * 0.16).toFixed(3));
    el.style.zIndex = String(100 - Math.round(a * 10));
    el.classList.toggle('center', a < 0.5);
  });
  const ci = endless() ? wmod(base) : Math.max(0, Math.min(n - 1, base));
  if (ci !== W.center) { W.center = ci; captionWheel(); }
}
function captionWheel() {
  const c = W.items[W.center], cap = $('#wcap'); if (!c) return;
  const n = c.tracks.length;
  const pr = c.type === 'album' ? progressText(progressOf(c)) : '';
  cap.innerHTML = `<b>${esc(c.name)}</b><small>${c.type === 'album' ? `${dot(c.provider)}${esc(c.by || '')}` : `${isSpotifyList(c) ? dot('spotify') : ''}${n} song${n === 1 ? '' : 's'}`}</small>${pr ? `<small>${pr}</small>` : ''}${W.foot}`;
}
function wheelGo(t, free) {
  if (!W.items.length) return;
  W.target = endless() ? t : free ? clampPos(t) : Math.max(0, Math.min(W.items.length - 1, t));
  clearTimeout(W.settle);
  if (!W.raf) { W.last = performance.now(); W.raf = requestAnimationFrame(wheelTick); }
}
// Glide toward the target at the same speed whatever the screen's refresh rate (60, 120, 144 Hz…).
function wheelTick(now) {
  W.raf = 0; if (W.target == null) return;
  const dt = Math.min(64, Math.max(1, now - (W.last || now))); W.last = now;
  const diff = W.target - W.pos;
  const landed = Math.abs(W.target - Math.round(W.target)) < 1e-6;
  if (Math.abs(diff) < 0.002) {
    W.pos = W.target; drawWheel();
    if (landed) { W.target = null; W.settle = setTimeout(wheelSettled, 160); }
    return;                                        // still between covers: wait for the scroll to finish
  }
  W.pos += diff * (1 - Math.pow(1 - 0.12, dt / 16.7)); drawWheel();
  W.raf = requestAnimationFrame(wheelTick);
}
// The cover in the middle becomes the selection once the wheel stops.
function wheelSettled() {
  const c = W.items[W.center];
  if (c && c.id !== S.sel[S.view]) selectItem(c.id, { open: false, fly: true });
}
// Turn the shortest way round to item i.
function wheelToIndex(i) {
  if (!endless()) return wheelGo(i);
  const n = W.items.length, base = Math.round(W.target ?? W.pos);
  let delta = i - wmod(base); if (delta > n / 2) delta -= n; if (delta < -n / 2) delta += n;
  wheelGo(base + delta);
}
const stopWheel = () => { cancelAnimationFrame(W.raf); W.raf = 0; W.target = null; clearTimeout(W.settle); clearTimeout(W.wheelT); };
{
  const wheel = $('#wheel');
  wheel.addEventListener('wheel', e => {
    if (!W.items.length) return;
    e.preventDefault(); clearTimeout(W.wheelT); clearTimeout(W.settle);
    const px = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    // Each notch moves the wheel's destination by one cover; the wheel glides there instead of jumping.
    wheelGo((W.target ?? W.pos) + px / 100, true);
    W.wheelT = setTimeout(() => wheelGo(Math.round(W.target ?? W.pos)), 140);  // then rest on the nearest cover
  }, { passive: false });
  wheel.addEventListener('pointerdown', e => {
    if (e.button > 0 || !W.items.length) return;
    stopWheel();
    W.drag = { y: e.clientY, pos: W.pos, moved: false, t: performance.now(), ly: e.clientY, v: 0 };
  });
  wheel.addEventListener('pointermove', e => {
    const d = W.drag; if (!d) return;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dy) > 6) { d.moved = true; try { wheel.setPointerCapture(e.pointerId); } catch {} wheel.classList.add('drag'); }
    if (!d.moved) return;
    const now = performance.now(), dt = Math.max(1, now - d.t);
    d.v = 0.75 * d.v + 0.25 * ((e.clientY - d.ly) / dt); d.ly = e.clientY; d.t = now;
    W.pos = clampPos(d.pos - dy / W.step); drawWheel();
  });
  const endDrag = (e, cancelled) => {
    const d = W.drag; if (!d) return; W.drag = null; wheel.classList.remove('drag');
    if (d.moved || cancelled) {                                      // fling: keep turning a little, then land on a cover
      const v = performance.now() - d.t > 90 ? 0 : d.v;
      return wheelGo(Math.round(W.pos - (v * 240) / W.step));
    }
    const b = e.target.closest?.('.wi'); if (!b || b._i < 0) return wheelGo(Math.round(W.pos));
    if (b._i === W.center) selectItem(W.items[b._i].id, { fly: true }); // tap the middle cover: open it (phones) / keep it
    else wheelToIndex(b._i);
  };
  wheel.addEventListener('pointerup', e => endDrag(e));
  wheel.addEventListener('pointercancel', e => endDrag(e, true));
  wheel.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); wheelGo(Math.round(W.target ?? W.pos) + (e.key === 'ArrowDown' ? 1 : -1)); }
    if (e.key === 'Enter' && W.items[W.center]) selectItem(W.items[W.center].id, { fly: true });
  });
  $('#wcap').addEventListener('click', e => { const r = e.target.closest('[data-restore]'); if (r) restoreHidden(r.dataset.restore); });
  addEventListener('resize', () => { measureWheel(); drawWheel(); });
}

// Selecting from the wheel: the cover flies from the wheel into place and the songs unfold from where it was.
let flying = null;
function flyFrom(from, detail) {
  const cv = detail.querySelector('.hero .cv'); if (!cv || !from?.width) return;
  flying?.finish();
  detail.classList.add('fly');
  const to = cv.getBoundingClientRect(); if (!to.width) return;
  const clone = cv.cloneNode(true); clone.className = 'flycv';
  Object.assign(clone.style, { position: 'fixed', left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px`, zIndex: 50 });
  document.body.append(clone); cv.style.visibility = 'hidden';
  const s = from.width / to.width, ease = 'cubic-bezier(.2,.8,.2,1)';
  flying = clone.animate([
    { transform: `translate(${from.left - to.left}px,${from.top - to.top}px) scale(${s})`, borderRadius: `${10 / s}px` },
    { transform: 'none', borderRadius: '12px' },
  ], { duration: 560, easing: ease });
  flying.onfinish = flying.oncancel = () => { clone.remove(); cv.style.visibility = ''; flying = null; };
  const box = detail.getBoundingClientRect(), vh = $('#libMain').clientHeight;
  const ox = from.left + from.width / 2 - box.left, oy = from.top + from.height / 2 - box.top;
  const r = Math.hypot(Math.max(ox, box.width - ox), Math.max(oy, vh - oy)) + 60;
  detail.animate([
    { clipPath: `circle(${from.width / 2}px at ${ox}px ${oy}px)`, opacity: 0.4 },
    { clipPath: `circle(${r}px at ${ox}px ${oy}px)`, opacity: 1 },
  ], { duration: 640, easing: 'cubic-bezier(.3,.7,.2,1)' });
}
function setLibView(v) { S.libView = v; store.set('crate.libView', v); renderLibList(); }
$('#vWheel').onclick = () => setLibView('wheel');
$('#vList').onclick = () => setLibView('list');
function heroHtml({ cover, round, kind, title, sub, buttons, backBtn }) {
  return `${backBtn || ''}<div class="hero"><span class="cv${round ? ' round' : ''}">${cover}</span><div>
    <div class="kind">${kind}</div><h1>${esc(title)}</h1><p class="sub">${sub}</p><div class="btns">${buttons}</div></div></div>`;
}
const playBtns = extra => `<button class="btn" data-col="play">${I.play}Play</button><button class="btn alt" data-col="shuffle">${I.shuffle}Shuffle</button>${extra || ''}`;
// "7 of 12 played" with a thin bar, from the listening history.
function albumProgressHtml(c) {
  const p = progressOf(c);
  if (!p.total) return '';
  return `<span class="prog" title="Songs on this album you've played in Crate"><i style="--p:${(p.played / p.total * 100).toFixed(1)}%"></i>${p.played} of ${p.total} played</span>`;
}
function renderLibMain(anim, from) {
  const kind = S.view, el = $('#libMain');
  const c = findColl(kind, S.sel[kind]);
  if (!c) { el.innerHTML = `<div class="empty">${kind === 'albums' ? 'No albums yet.' : 'Pick a playlist.'}</div>`; el._coll = null; return; }
  const keepScroll = anim ? 0 : el.scrollTop;
  const n = c.tracks.length, mins = Math.round(c.tracks.reduce((s, t) => s + (t.duration || 0), 0) / 60000);
  const count = `${n} song${n === 1 ? '' : 's'}${mins ? ` · ${mins} min` : ''}`;
  let hero;
  if (c.type === 'album') {
    const artist = c.artists?.[0] || (c.artistId ? { id: c.artistId, name: c.by } : { name: c.by });
    el._artist = { provider: c.provider, ...artist };
    hero = heroHtml({
      cover: coverOf(c, true), kind: `${dot(c.provider)}Album`, title: c.name,
      sub: `<button data-col="artist">${esc(c.by || '')}</button>${c.year ? ` · ${esc(c.year)}` : ''} · ${count}${albumProgressHtml(c)}`,
      buttons: playBtns(`${c.albumId && P[c.provider]?.album ? '<button class="btn alt" data-col="full">Full album</button>' : ''}<button class="round-btn" data-col="more" aria-label="More">${I.dots}</button>`),
      backBtn: `<button class="back m" data-libback>${I.back}Albums</button>`,
    });
  } else {
    hero = heroHtml({
      cover: coverOf(c, true), kind: isSpotifyList(c) ? `${dot('spotify')}From Spotify` : c.builtin ? 'Your likes' : 'Playlist', title: c.name,
      sub: `${c.builtin ? '' : `by ${esc(c.by || 'You')} · `}${count}`,
      buttons: playBtns(`<button class="round-btn" data-col="more" aria-label="More">${I.dots}</button>`),
      backBtn: `<button class="back m" data-libback>${I.back}Playlists</button>`,
    });
  }
  el.innerHTML = `<div class="detail">${hero}<div class="list" id="libTracks"></div></div>`;
  const empty = c.builtin ? '<div class="empty">Tap the heart on any song to keep it here.</div>'
    : isSpotifyList(c) ? '<div class="empty">Nothing to show: this Spotify playlist is empty, or its songs were removed from Crate.</div>'
    : '<div class="empty">Empty playlist. Use a song\'s ⋯ menu → Add to playlist.</div>';
  mountList($('#libTracks'), c.tracks, (c.type === 'album' ? 'al:' : 'pl:') + c.id, empty);
  el._coll = c;
  if (anim) { el.firstElementChild.classList.add('enter'); el.scrollTop = 0; if (from && !mobile.matches && !reduceMotion.matches) flyFrom(from, el.firstElementChild); }
  else el.scrollTop = keepScroll;
}
function refreshLibrary() { if (isLib(S.view)) { renderLibList(); renderLibMain(false); } }

$('#libList').addEventListener('click', e => {
  const restore = e.target.closest('[data-restore]');
  if (restore) return restoreHidden(restore.dataset.restore);
  const item = e.target.closest('[data-sel]'); if (!item) return;
  const more = e.target.closest('[data-limore]');
  if (more) { e.stopPropagation(); return collectionMenu(more, findColl(S.view, item.dataset.sel)); }
  selectItem(item.dataset.sel);
});
$('#libList').addEventListener('keydown', e => {
  const item = e.target.closest('[data-sel]'); if (!item || e.target !== item) return;
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectItem(item.dataset.sel); }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); (e.key === 'ArrowDown' ? item.nextElementSibling : item.previousElementSibling)?.focus?.(); }
});
function selectItem(id, { open = true, fly = false } = {}) {
  const kind = S.view, changed = S.sel[kind] !== id;
  S.sel[kind] = id;
  $$('#libList .li').forEach(li => { const on = li.dataset.sel === id; li.classList.toggle('on', on); li.setAttribute('aria-selected', on); });
  const wheelOn = S.libView === 'wheel';
  if (wheelOn) { const i = W.items.findIndex(c => c.id === id); if (i >= 0 && i !== W.center) wheelToIndex(i); }
  const from = wheelOn && fly ? W.slots.find(el => el.classList.contains('center'))?.getBoundingClientRect() : null;
  if (changed || (open && mobile.matches)) renderLibMain(true, from);
  if (open) $('#lib').classList.add('open');
}
$('#libFilter').addEventListener('input', e => { S.libFilter[S.view] = e.target.value; $('.lf').classList.toggle('has', !!e.target.value); renderLibList(); });
$('#libNew').onclick = () => openPlDialog(null);
$('#albMode').addEventListener('click', e => {
  const b = e.target.closest('[data-amode]'); if (!b || b.dataset.amode === S.albumsMode) return;
  S.albumsMode = b.dataset.amode; store.set('crate.albumsMode', S.albumsMode); renderLibrary(true);
});
$('#libMain').addEventListener('click', e => {
  if (e.target.closest('[data-libback]')) return $('#lib').classList.remove('open');
  const b = e.target.closest('[data-col]'); if (!b) return;
  const c = $('#libMain')._coll; if (!c) return;
  const act = b.dataset.col;
  if (act === 'play' && c.tracks.length) playList(c.tracks, 0);
  if (act === 'shuffle' && c.tracks.length) playList(c.tracks, 0, true);
  if (act === 'more') collectionMenu(b, c);
  if (act === 'full') openPage({ type: 'album', provider: c.provider, id: c.albumId });
  if (act === 'artist') openArtist($('#libMain')._artist);
});

/* ================= album & artist pages ================= */
const pageCache = new Map();
async function renderPage() {
  const p = S.pages.at(-1); if (!p) return;
  const el = $('#pageBody');
  const backBtn = `<button class="back" data-back>${I.back}Back</button>`;
  const ck = `${p.type}:${p.provider}:${p.id || p.name}`;
  let data = pageCache.get(ck);
  if (!data) {
    el.innerHTML = `${backBtn}<div class="loading">Loading…</div>`;
    try { data = await loadPage(p); pageCache.set(ck, data); }
    catch (err) { if (S.pages.at(-1) === p) el.innerHTML = `${backBtn}<div class="empty">Couldn't load this page. ${esc(err.message)}</div>`; return; }
    if (S.pages.at(-1) !== p) return;   // moved on while it loaded
  }
  el._data = data;
  if (p.type === 'album') {
    const saved = inLibrary(data);
    el.innerHTML = `<div class="detail enter">${heroHtml({
      cover: `<span class="mosaic">${img(data.art, 'one') || `<span class="none">${I.note}</span>`}</span>`,
      kind: `${dot(data.provider)}${data.type === 'single' ? 'Single' : 'Album'}`, title: data.title,
      sub: `<button data-col="artist">${esc(data.artist)}</button>${data.year ? ` · ${esc(data.year)}` : ''} · ${data.tracks.length} songs`,
      buttons: playBtns(`<button class="btn alt" data-col="save">${saved ? 'In your library ✓' : 'Add album'}</button><button class="round-btn" data-col="more" aria-label="More">${I.dots}</button>`),
      backBtn,
    })}<div class="list" id="pageTracks"></div></div>`;
    mountList($('#pageTracks'), data.tracks, `page:${ck}`, '<div class="empty">No playable songs on this album.</div>');
  } else {
    const sec = (title, list) => list?.length ? `<h3 class="sect">${title}</h3><div class="grid-cards">${list.map(albumCard).join('')}</div>` : '';
    el.innerHTML = `<div class="detail enter">${heroHtml({
      cover: data.art ? `<span class="mosaic">${img(data.art, 'one')}</span>` : `<span class="mosaic"><span class="none">${esc((data.name || '?')[0])}</span></span>`,
      round: true, kind: `${dot(data.provider)}Artist`, title: data.name, sub: esc(data.note || ''),
      buttons: data.tracks.length ? playBtns() : '', backBtn,
    })}${data.tracks.length ? '<h3 class="sect">Songs</h3><div class="list" id="pageTracks"></div>' : ''}
      ${sec('Albums', data.albums)}${sec('Singles &amp; EPs', data.singles)}
      ${!data.tracks.length && !data.albums?.length && !data.singles?.length ? '<div class="empty">Nothing found for this artist.</div>' : ''}</div>`;
    if (data.tracks.length) mountList($('#pageTracks'), data.tracks, `page:${ck}`);
  }
  $('#v-page').scrollTop = 0;
}
async function loadPage(p) {
  if (p.type === 'album') return P[p.provider].album(p.id);
  if (p.id && P[p.provider]?.artist) return P[p.provider].artist(p.id);
  // No artist pages for this source (YouTube, your files, older saved songs): build one from what's available.
  const name = p.name || '';
  if (p.provider === 'local') return { provider: 'local', name, tracks: local.all().filter(t => t.artist.toLowerCase() === name.toLowerCase()), note: 'Songs from your files' };
  for (const prov of [p.provider, 'spotify', 'apple']) {   // find the artist on a service that has artist pages
    if (!P[prov]?.artist || !P[prov].ready()) continue;
    const r = await P[prov].searchAll(name).catch(() => null);
    const a = r?.artists?.find(x => x.name.toLowerCase() === name.toLowerCase()) || r?.artists?.[0];
    if (a) return P[prov].artist(a.id);
  }
  if (youtube.ready()) return { provider: 'youtube', name, tracks: await youtube.search(name), note: 'YouTube results' };
  throw new Error('No artist page available.');
}
function openArtist(a) {
  if (!a?.name && !a?.id) return;
  openPage({ type: 'artist', provider: a.provider, id: a.id, name: a.name });
}
function openAlbumFor(t) {
  if (t.albumId && P[t.provider]?.album) return openPage({ type: 'album', provider: t.provider, id: t.albumId });
  if (S.albumsMode !== 'all' && allAlbums().some(a => a.id === albumKey(t))) S.albumsMode = 'all';
  const k = albumKey(t);
  if (allAlbums().some(a => a.id === k)) { S.sel.albums = k; show('albums'); $('#lib').classList.add('open'); return; }
  toast('No album page for this song');
}
$('#pageBody').addEventListener('click', e => {
  if (e.target.closest('[data-back]')) return back();
  const b = e.target.closest('[data-col]'); if (!b) return;
  const d = $('#pageBody')._data; if (!d) return;
  const act = b.dataset.col;
  if (act === 'play' && d.tracks.length) playList(d.tracks, 0);
  if (act === 'shuffle' && d.tracks.length) playList(d.tracks, 0, true);
  if (act === 'artist') openArtist({ provider: d.provider, id: d.artistId, name: d.artist });
  if (act === 'save') toggleSaveAlbum(d, b);
  if (act === 'more') openMenu(b, [
    { label: 'Add album to queue', fn: () => { S.queue.push(...d.tracks); saveQ(); toast(`Added ${d.tracks.length} songs to the queue`); } },
    { label: 'Go to artist', fn: () => openArtist({ provider: d.provider, id: d.artistId, name: d.artist }) },
  ], d.title);
});
/* ---- adding whole albums (albums.js has the rules) ---- */
const inLibrary = d => allAlbums().some(a => a.id === `${d.provider}:${d.id}`);
// Adds every track of the album at once, or nothing if the service didn't return the whole album.
function addAlbum(d) {
  const k = `${d.provider}:${d.id}`;
  if (S.saved.some(a => `${a.provider}:${a.id}` === k) && !inLibrary(d)) {
    // Removed earlier with the ⋯ menu (kept so Restore works): adding again brings it back whole.
    S.hidden.albums = S.hidden.albums.filter(x => x !== k); delete S.hidden.tracks[k]; saveHidden();
    toast(`Added ${d.title} to your albums`); return true;
  }
  if (inLibrary(d)) return true;
  const r = albumEntry(d);
  if (!r.ok) {
    toast(r.total ? `${P[d.provider].name} returned ${r.got} of ${r.total} songs on ${d.title}, so it wasn't added (only whole albums go in your library).` : `Couldn't tell how many songs ${d.title} has, so it wasn't added.`);
    return false;
  }
  S.saved.unshift(r.entry); saveSaved();
  S.hidden.albums = S.hidden.albums.filter(x => x !== k); delete S.hidden.tracks[k]; saveHidden();
  toast(`Added ${d.title} (${r.entry.tracks.length} songs) to your albums`);
  return true;
}
function toggleSaveAlbum(d, btn) {
  if (inLibrary(d)) { removeAlbum(allAlbums().find(a => a.id === `${d.provider}:${d.id}`), () => { btn.textContent = 'In your library ✓'; }); btn.textContent = 'Add album'; return; }
  if (addAlbum(d)) btn.textContent = 'In your library ✓';
}
// Search results: add an album straight from its card (loads the album first).
async function addAlbumById(provider, id, btn) {
  if (btn) btn.disabled = true;
  try {
    const ck = `album:${provider}:${id}`;
    let d = pageCache.get(ck);
    if (!d) { d = await P[provider].album(id); pageCache.set(ck, d); }
    if (addAlbum(d) && btn) { btn.classList.add('in'); btn.setAttribute('aria-label', 'In your library'); }
  } catch (err) { toast(`Couldn't load that album. ${err.message}`); }
  finally { if (btn) btn.disabled = false; }
}
const albumCard = a => `<button class="card" data-open="album" data-p="${esc(a.provider)}" data-id="${esc(a.id)}">
  <span class="cv">${img(a.thumb || a.art) || `<span class="initial">${I.note}</span>`}</span><b>${esc(a.title)}</b><small>${dot(a.provider)}${esc(a.artist)}${a.year ? ` · ${esc(a.year)}` : ''}</small></button>`;
const artistCard = a => `<button class="card artist" data-open="artist" data-p="${esc(a.provider)}" data-id="${esc(a.id)}" data-name="${esc(a.name)}">
  <span class="cv">${img(a.thumb || a.art) || `<span class="initial">${esc((a.name || '?')[0])}</span>`}</span><b>${esc(a.name)}</b><small>${dot(a.provider)}Artist</small></button>`;
document.addEventListener('click', e => {
  const c = e.target.closest('[data-open]'); if (!c) return;
  if (c.dataset.open === 'album') openPage({ type: 'album', provider: c.dataset.p, id: c.dataset.id });
  else openArtist({ provider: c.dataset.p, id: c.dataset.id, name: c.dataset.name });
});

/* ================= row actions (every track list) ================= */
document.addEventListener('click', e => {
  const b = e.target.closest('.row [data-act]'); if (!b) return;
  const row = b.closest('.row'), box = row.closest('[data-ctx]'); if (!box) return;
  const ctx = box.dataset.ctx, list = lists.get(ctx) || [], i = +row.dataset.i, t = list[i];
  if (!t) return;
  const act = b.dataset.act;
  if (act === 'play') { if (ctx === 'queue') playIndex(i); else playList(list, i); }
  if (act === 'like') toggleLike(t);
  if (act === 'more') trackMenu(b, t, ctx, i);
  if (act === 'artist') { const a = t.artists?.[+b.dataset.a] || { name: t.artist }; openArtist({ provider: t.provider, ...a }); }
  if (act === 'album') openAlbumFor(t);
});

function toggleLike(t) {
  const k = key(t);
  if (isLiked(t)) {
    // Unliking a merged song unlikes every source of it.
    const c = canon(t), removed = [];
    S.liked.forEach((x, i) => { if (canon(x) === c) removed.push([i, x]); });
    for (let j = removed.length - 1; j >= 0; j--) S.liked.splice(removed[j][0], 1);
    const hid = removed.filter(([, x]) => x.provider === 'spotify' && !S.hidden.likes.includes(key(x))).map(([, x]) => key(x));
    if (hid.length) { S.hidden.likes.push(...hid); saveHidden(); }
    saveLiked(); markLiked(t); refreshLibrary();
    toast('Removed from Liked songs', () => {
      for (const [i, x] of removed) S.liked.splice(i, 0, x);
      S.hidden.likes = S.hidden.likes.filter(x => !hid.includes(x)); saveHidden(); saveLiked(); markLiked(t); refreshLibrary();
    });
  } else {
    const { group, ...plain } = t; S.liked.unshift(plain);
    S.hidden.likes = S.hidden.likes.filter(x => x !== k); saveHidden();
    saveLiked(); markLiked(t); refreshLibrary();
  }
}
$('#nowLike').onclick = () => S.cur && S.cur.provider !== 'local' && toggleLike(S.cur);
$('#nowMore').onclick = e => S.cur && trackMenu(e.currentTarget, S.cur, 'now', -1);

function trackMenu(anchor, t, ctx, i) {
  const items = [
    { label: 'Play next', fn: () => { S.queue.splice(S.index + 1, 0, t); saveQ(); toast('Playing next'); } },
    { label: 'Add to queue', fn: () => { S.queue.push(t); saveQ(); toast('Added to the queue'); } },
  ];
  if (t.provider !== 'local') items.push({ label: 'Add to playlist…', fn: () => openPlDialog(t) });
  items.push('-');
  if (t.album) items.push({ label: 'Go to album', fn: () => openAlbumFor(t) });
  items.push({ label: 'Go to artist', fn: () => openArtist({ provider: t.provider, ...(t.artists?.[0] || { name: t.artist }) }) });
  if (t.provider !== 'local') items.push({ label: isLiked(t) ? 'Remove from Liked songs' : 'Add to Liked songs', fn: () => toggleLike(t) });
  // removal depends on where the song is shown
  if (ctx === 'queue') items.push('-', { label: 'Remove from queue', danger: true, fn: () => removeFromQueue(i) });
  else if (ctx.startsWith('pl:') && ctx !== 'pl:liked') {
    const p = S.playlists.find(x => x.id === ctx.slice(3));
    if (p) items.push('-', { label: isSpotifyList(p) ? 'Remove from this playlist (in Crate)' : 'Remove from this playlist', danger: true, fn: () => removeFromPlaylist(p, t) });
  } else if (ctx.startsWith('al:')) {
    const c = allAlbums().find(a => a.id === ctx.slice(3));
    if (c) items.push('-', { label: 'Remove from this album (in Crate)', danger: true, fn: () => removeFromAlbum(c, t) });
  }
  openMenu(anchor, items, t.title);
}
function removeFromQueue(i) {
  const [t] = S.queue.splice(i, 1);
  if (i < S.index) S.index--; else if (i === S.index) S.index = -1;
  saveQ(); renderQueue();
  toast('Removed from the queue', () => { S.queue.splice(i, 0, t); if (i <= S.index) S.index++; saveQ(); renderQueue(); });
}
function removeFromPlaylist(p, t) {
  // A merged song is one row: removing it removes every source of it from this playlist.
  const c = canon(t);
  if (isSpotifyList(p)) {
    // Spotify playlists are rebuilt on every sync, so remember the removal instead of editing the copy.
    const undos = [t, ...p.tracks.filter(x => canon(x) === c && key(x) !== key(t))].map(x => hideTrack(S.hidden.tracks, p.id, x));
    saveHidden(); refreshLibrary();
    toast(`Removed from ${p.name} in Crate (still in Spotify)`, () => { undos.forEach(u => u()); saveHidden(); refreshLibrary(); });
  } else {
    const removed = [];
    p.tracks.forEach((x, i) => { if (canon(x) === c) removed.push([i, x]); });
    if (!removed.length) return;
    for (let j = removed.length - 1; j >= 0; j--) p.tracks.splice(removed[j][0], 1);
    savePl(); refreshLibrary();
    toast(`Removed from ${p.name}`, () => { for (const [i, x] of removed) p.tracks.splice(i, 0, x); savePl(); refreshLibrary(); });
  }
}

function collectionMenu(anchor, c) {
  if (!c) return;
  const items = [
    { label: 'Play', fn: () => c.tracks.length && playList(c.tracks, 0) },
    { label: 'Shuffle', fn: () => c.tracks.length && playList(c.tracks, 0, true) },
    { label: 'Add to queue', fn: () => { S.queue.push(...c.tracks); saveQ(); toast(`Added ${c.tracks.length} songs to the queue`); } },
  ];
  if (c.type === 'album') {
    if (c.albumId && P[c.provider]?.album) items.push({ label: 'Open full album', fn: () => openPage({ type: 'album', provider: c.provider, id: c.albumId }) });
    items.push('-', { label: 'Remove from library', danger: true, fn: () => removeAlbum(c) });
  } else if (!c.builtin) {
    const p = S.playlists.find(x => x.id === c.id);
    if (isSpotifyList(c)) items.push('-', { label: 'Remove from library (keeps it in Spotify)', danger: true, fn: () => hidePlaylist(p) });
    else items.push({ label: 'Rename…', fn: () => ask('Rename playlist', p.name, name => { p.name = name; savePl(); refreshLibrary(); }) },
      '-', { label: 'Delete playlist', danger: true, fn: () => deletePlaylist(p) });
  }
  openMenu(anchor, items, c.name);
}
// Removing an album hides it (like playlists), so Undo and Settings → Library → Restore bring it back.
function removeAlbum(c, onUndo) {
  if (!c) return;
  if (!S.hidden.albums.includes(c.id)) S.hidden.albums.push(c.id);
  saveHidden(); if (isLib(S.view)) renderLibrary(false);
  toast(`Removed ${c.name} from your albums`, () => {
    S.hidden.albums = S.hidden.albums.filter(k => k !== c.id); saveHidden(); S.sel.albums = c.id;
    if (isLib(S.view)) renderLibrary(false); onUndo?.();
  });
}
// Removing one song from an album: the album keeps showing; the song is hidden like a playlist removal.
function removeFromAlbum(c, t) {
  const undo = hideTrack(S.hidden.tracks, c.id, t); saveHidden(); refreshLibrary();
  toast(`Removed from ${c.name} in Crate`, () => { undo(); saveHidden(); refreshLibrary(); });
}
function hidePlaylist(p) {
  S.hidden.playlists.push(p.id); saveHidden(); renderLibrary(false);
  toast(`Removed ${p.name} from your library`, () => { S.hidden.playlists = S.hidden.playlists.filter(x => x !== p.id); saveHidden(); S.sel.playlists = p.id; renderLibrary(false); });
}
function deletePlaylist(p) {
  const i = S.playlists.indexOf(p); S.playlists.splice(i, 1); savePl(); renderLibrary(false);
  toast(`Deleted ${p.name}`, () => { S.playlists.splice(i, 0, p); savePl(); S.sel.playlists = p.id; renderLibrary(false); });
}
function restoreHidden(kind) {
  if (kind === 'albums') S.hidden.albums = [];
  else if (kind === 'playlists') S.hidden.playlists = [];
  else S.hidden = { playlists: [], albums: [], likes: [], tracks: {} };
  saveHidden(); refreshLibrary(); if (S.view === 'services') renderServices();
  toast(kind === 'all' ? 'Everything restored. Removed Spotify likes come back on the next sync.' : 'Restored');
}

/* ================= pop-up menu ================= */
function openMenu(anchor, items, header) {
  const m = $('#menu');
  m.innerHTML = (header ? `<div class="mh">${esc(header)}</div>` : '') + items.map((it, i) => it === '-' ? '<hr>'
    : `<button role="menuitem" data-mi="${i}" class="${it.danger ? 'danger' : ''}">${esc(it.label)}</button>`).join('');
  m.hidden = false;
  const r = anchor.getBoundingClientRect(), mw = m.offsetWidth, mh = m.offsetHeight;
  const x = Math.min(window.innerWidth - mw - 8, Math.max(8, r.right - mw));
  const y = r.bottom + mh + 8 < window.innerHeight ? r.bottom + 4 : Math.max(8, r.top - mh - 4);
  m.style.left = `${x}px`; m.style.top = `${y}px`;
  m.onclick = e => { const b = e.target.closest('[data-mi]'); if (!b) return; closeMenu(); items[+b.dataset.mi].fn(); };
  m.querySelector('button')?.focus({ preventScroll: true });
}
function closeMenu() { const m = $('#menu'); if (m.hidden) return false; m.hidden = true; return true; }
document.addEventListener('pointerdown', e => { if (!$('#menu').hidden && !e.target.closest('#menu') && !e.target.closest('[data-act=more],[data-col=more],[data-limore],#nowMore')) closeMenu(); });
document.addEventListener('scroll', e => { if (!e.target.closest?.('#menu')) closeMenu(); }, true);

/* ================= dialogs ================= */
let dlgTrack = null;
function openPlDialog(t) {
  dlgTrack = t;
  $('#plDlgT').textContent = t ? `Add "${t.title}" to…` : 'New playlist';
  const own = S.playlists.map((p, i) => [p, i]).filter(([p]) => !isSpotifyList(p));
  $('#plChoices').innerHTML = !t ? '' : own.length
    ? own.map(([p, i]) => `<button data-i="${i}"><span class="cv">${mosaicHtml(p.tracks, p.name)}</span><span><b>${esc(p.name)}</b><small>${p.tracks.length} songs</small></span></button>`).join('')
    : '<p class="muted">No playlists yet. Name one below.</p>';
  $('#plName').value = '';
  $('#plDlg').showModal();
}
$('#plChoices').onclick = e => {
  const b = e.target.closest('[data-i]'); if (!b || !dlgTrack) return;
  const p = S.playlists[+b.dataset.i];
  if (!p.tracks.some(x => canon(x) === canon(dlgTrack))) { const { group, ...t } = dlgTrack; p.tracks.push(t); }
  savePl(); $('#plDlg').close(); toast(`Added to ${p.name}`); refreshLibrary();
};
$('#plNew').onsubmit = e => {
  e.preventDefault();
  const name = $('#plName').value.trim(); if (!name) return;
  const p = { id: `u${Date.now().toString(36)}`, name, by: 'You', tracks: dlgTrack ? [{ ...dlgTrack }] : [] };
  S.playlists.push(p); savePl(); $('#plDlg').close();
  toast(dlgTrack ? `Created ${name} with "${dlgTrack.title}"` : `Created ${name}`);
  if (S.view === 'playlists') { S.sel.playlists = p.id; renderLibrary(true); }
};
$('#plClose').onclick = () => $('#plDlg').close();
function ask(title, value, done) {
  $('#askT').textContent = title; $('#askIn').value = value || '';
  $('#askForm').onsubmit = e => { e.preventDefault(); const v = $('#askIn').value.trim(); if (v) { $('#askDlg').close(); done(v); } };
  $('#askDlg').showModal(); $('#askIn').select();
}
$('#askClose').onclick = () => $('#askDlg').close();

/* ================= search: artists, albums and songs ================= */
function renderChips() {
  const counts = {};
  for (const x of [...S.results.tracks, ...S.results.albums, ...S.results.artists]) counts[x.provider] = (counts[x.provider] || 0) + 1;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const kinds = [['all', 'All'], ['tracks', 'Songs'], ['albums', 'Albums'], ['artists', 'Artists']].filter(([k]) => k === 'all' || S.results[k].length);
  $('#chips').innerHTML = !total ? '' :
    `<div class="kinds">${kinds.map(([k, l]) => `<button class="chip${S.kind === k ? ' on' : ''}" data-kind="${k}">${l}</button>`).join('')}</div>` +
    `<button class="chip${S.filter === 'all' ? ' on' : ''}" data-f="all">All</button>` +
    ORDER.filter(p => counts[p]).map(p => `<button class="chip${S.filter === p ? ' on' : ''}" data-f="${p}">${dot(p)}${esc(P[p].name)}</button>`).join('');
}
$('#chips').onclick = e => {
  const k = e.target.closest('[data-kind]'); if (k) { S.kind = k.dataset.kind; renderChips(); renderResults(); return; }
  const c = e.target.closest('[data-f]'); if (c) { S.filter = c.dataset.f; renderChips(); renderResults(); }
};
// Album search results as rows (like Spotify's Albums tab): cover, title, artist and year, and an add button.
const albumRow = a => {
  const inLib = inLibrary(a);
  return `<div class="arow"><button class="arow-main" data-open="album" data-p="${esc(a.provider)}" data-id="${esc(a.id)}">
    <span class="cv">${img(a.thumb || a.art) || I.note}</span><span><b>${esc(a.title)}</b><small>${dot(a.provider)}${a.type === 'single' ? 'Single' : a.type === 'compilation' ? 'Compilation' : 'Album'} · ${esc(a.artist)}${a.year ? ` · ${esc(a.year)}` : ''}${a.count ? ` · ${a.count} songs` : ''}</small></span></button>
    <button class="addalb${inLib ? ' in' : ''}" data-addalbum data-p="${esc(a.provider)}" data-id="${esc(a.id)}" aria-label="${inLib ? 'In your library' : `Add ${esc(a.title)} to your albums`}"><svg viewBox="0 0 24 24"><path class="plus" d="M12 6v12M6 12h12"/><path class="tick" d="m6 12 4 4 8-8"/></svg></button></div>`;
};
$('#results').addEventListener('click', e => {
  const add = e.target.closest('[data-addalbum]');
  if (add) { e.stopPropagation(); if (!add.classList.contains('in')) addAlbumById(add.dataset.p, add.dataset.id, add); return; }
  if (e.target.closest('[data-morealbums]')) moreAlbums(e.target.closest('[data-morealbums]'));
});
// Next page of album results (10 at a time, Spotify's page size).
async function moreAlbums(btn) {
  const q = S.lastQ; btn.disabled = true; btn.textContent = 'Loading…';
  try {
    const off = S.albumMore.spotify || 10;
    const r = await spotify.searchAlbums(q, off);
    if (q !== S.lastQ) return;
    const have = new Set(S.results.albums.map(a => `${a.provider}:${a.id}`));
    S.results.albums.push(...r.albums.filter(a => !have.has(`${a.provider}:${a.id}`)));
    S.albumMore.spotify = r.more ? off + 10 : null;
    renderResults();
  } catch (err) { toast(err.message); btn.disabled = false; btn.textContent = 'More albums'; }
}
function renderResults() {
  const el = $('#results');
  if (!S.lastQ) {
    const ready = ORDER.filter(p => P[p].ready()).map(p => P[p].name);
    el.innerHTML = `<div class="empty">Searching ${ready.length ? esc(ready.join(', ')) : 'nothing yet'}.<br>Connect more under <b>Settings</b>.</div>`;
    return;
  }
  const f = x => S.filter === 'all' || x.provider === S.filter;
  const want = k => S.kind === 'all' || S.kind === k;
  const tracks = want('tracks') ? S.results.tracks.filter(f) : [], albums = want('albums') ? S.results.albums.filter(f) : [], artists = want('artists') ? S.results.artists.filter(f) : [];
  if (!tracks.length && !albums.length && !artists.length) { el.innerHTML = `<div class="empty">No results for "${esc(S.lastQ)}".</div>`; return; }
  if (S.kind === 'albums') {
    const more = S.albumMore.spotify && (S.filter === 'all' || S.filter === 'spotify');
    el.innerHTML = `<div class="arows">${albums.map(albumRow).join('')}</div>${more ? '<button class="btn alt morebtn" data-morealbums>More albums</button>' : ''}`;
    return;
  }
  el.innerHTML = `${artists.length ? `<h3 class="sect">Artists</h3><div class="shelf-x">${artists.map(artistCard).join('')}</div>` : ''}
    ${albums.length ? `<h3 class="sect">Albums</h3><div class="shelf-x">${albums.map(albumCard).join('')}</div>` : ''}
    ${tracks.length ? '<h3 class="sect">Songs</h3><div class="list" id="resTracks"></div>' : ''}`;
  if (tracks.length) mountList($('#resTracks'), tracks, 'results');
}
const interleave = arrs => { const out = []; for (let i = 0; arrs.some(a => a[i]); i++) arrs.forEach(a => a[i] && out.push(a[i])); return out; };
$('#searchForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('#q').value.trim(); if (!q) return;
  $('#q').blur();
  S.lastQ = q; S.filter = 'all'; S.kind = 'all'; S.albumMore = {};
  $('#results').innerHTML = '<div class="loading">Searching…</div>'; $('#chips').innerHTML = '';
  const active = ORDER.filter(p => P[p].ready());
  const settled = await Promise.allSettled(active.map(p => P[p].searchAll ? P[p].searchAll(q) : P[p].search(q).then(tracks => ({ tracks }))));
  const res = settled.map((r, i) => r.status === 'rejected' ? (toast(r.reason?.message || `${P[active[i]].name} search failed`), {}) : r.value);
  S.results = {
    tracks: interleave(res.map(r => r.tracks || [])),
    albums: interleave(res.map(r => r.albums || [])),
    artists: interleave(res.map(r => r.artists || [])).slice(0, 12),
  };
  if (active.includes('spotify') && (res[active.indexOf('spotify')].albums || []).length >= 10) S.albumMore.spotify = 10;
  renderChips(); renderResults();
};

/* ================= listening history: recording plays =================
   Every song played in Crate is written down when it ends, is skipped, or another song starts (history.js
   decides whether it counts). The play in progress is saved every few seconds, so closing the app mid-song
   still keeps it. Auto-advance is untouched: recording sits beside the existing ended() callback. */
const tracker = createTracker();
const OPEN_KEY = 'crate.history.open';
const provState = () => { try { return curProvider?.state(); } catch { return null; } };
function endPlay(ended = false) {
  const p = tracker.stop(provState(), ended);
  try { localStorage.removeItem(OPEN_KEY); } catch {}
  if (!p) return;
  const r = hist.record(p);
  if (r?.counted) { histV++; emitChange(); }
  if (r?.counted && S.view === 'albums' && p.track.albumId) refreshLibrary();
}
{
  // A play left open when the app was last closed: write it down now.
  const open = store.get(OPEN_KEY, null);
  if (open?.track) { tracker.restore(open); const p = tracker.stop(null); if (p && hist.record(p)?.counted) histV++; }
  try { localStorage.removeItem(OPEN_KEY); } catch {}
}
let lastSnap = 0;
setInterval(() => {
  if (!tracker.current) return;
  const st = provState(); if (st) tracker.tick(st);
  if (Date.now() - lastSnap > 5000) { lastSnap = Date.now(); store.set(OPEN_KEY, tracker.snapshot()); }
}, 1000);
addEventListener('pagehide', () => { if (tracker.current) store.set(OPEN_KEY, tracker.snapshot()); });
document.addEventListener('visibilitychange', () => { if (document.hidden && tracker.current) store.set(OPEN_KEY, tracker.snapshot()); });

/* ================= playback ================= */
let curProvider = null;
function playList(list, i, shuffle) {
  S.queue = list.slice(); saveQ();
  S.shuffle = !!shuffle; $('#shuffle').classList.toggle('on', S.shuffle);
  playIndex(shuffle ? Math.floor(Math.random() * list.length) : i);
}
// Can this source play on this device right now?
const canPlayHere = m => (m.provider === 'local' ? local.has(m.id) : !!P[m.provider]?.ready?.());
async function playIndex(i) {
  if (i < 0 || i >= S.queue.length) return;
  const t = S.queue[i];
  endPlay();                       // the song that was playing (if any) goes into history first
  // A merged song plays its best full-length source available here (your file > Spotify > YouTube > Apple preview).
  // History records the song as shown (t); merged sources are counted together (cleanup.foldSongs).
  const order = cleanup.playOrder(t, canPlayHere);
  S.index = i; S.cur = t;
  saveQ(); markCurrent();
  if (S.view === 'queue') renderQueue();
  tracker.start(t);
  let lastErr = null;
  for (const src of order) {
    if (curProvider && curProvider !== P[src.provider]) curProvider.stop();
    S.src = src; curProvider = P[src.provider];
    renderNow();
    try {
      curProvider.setVolume?.(S.volume); await curProvider.play(src); curProvider.setVolume?.(S.volume);
      if (src.provider === 'spotify' && S.cur === t) $('#nowSvc').innerHTML = `${dot('spotify')}Spotify${spotify.connect ? ' · playing through the Spotify app' : ''}`;
      return;
    } catch (err) { lastErr = err; if (S.cur !== t) return; }
  }
  toast(lastErr?.message || 'Could not play that track'); setPlayIcon(true);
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
const ended = () => { endPlay(true); next(true); };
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
function setVolume(v) { S.volume = v; store.set('crate.volume', S.volume); curProvider?.setVolume?.(S.volume); emitChange(); }
$('#vol').oninput = e => setVolume(e.target.value / 100);
let seeking = false;
for (const id of ['#seek', '#bigSeek']) {
  $(id).oninput = () => { seeking = true; };
  $(id).onchange = e => { seeking = false; const st = curProvider?.state(); if (st?.duration) curProvider.seek(e.target.value / 1000 * st.duration); };
}
let lastPaused = null;
function setPlayIcon(paused) {
  if (paused === lastPaused) return; lastPaused = paused;
  viz.setPlaying(!paused);
  emitChange();
  $$('.playIco').forEach(s => s.innerHTML = paused ? '<path d="M7 4l13 8-13 8z"/>' : '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>');
  $$('[data-ctl=play]').forEach(b => b.setAttribute('aria-label', paused ? 'Play' : 'Pause'));
}
const setText = (el, v) => { if (el.textContent !== v) el.textContent = v; };
setInterval(() => {
  if (!curProvider || document.hidden) return;
  const st = curProvider.state();
  setPlayIcon(st.paused);
  const dur = st.duration || S.cur?.duration || 0, cur = fmt(st.position), total = fmt(dur);
  setText($('#tCur'), cur); setText($('#bCur'), cur); setText($('#tDur'), total); setText($('#bDur'), total);
  if (!seeking) {
    const p = dur ? st.position / dur : 0;
    for (const id of ['#seek', '#bigSeek']) { const el = $(id); el.value = Math.round(p * 1000); el.style.setProperty('--p', `${p * 100}%`); }
  }
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = st.paused ? 'paused' : 'playing';
}, 500);

function renderNow() {
  const t = S.cur; if (!t) return;
  const src = S.src || t, isYt = src.provider === 'youtube';   // src: the source actually playing
  $('#ytHost').classList.toggle('on', isYt);
  $('#art').style.backgroundImage = t.art && !isYt ? `url("${t.art}")` : '';
  $('#art').classList.toggle('blank', !t.art || isYt);
  $('#nowTitle').innerHTML = t.album ? `<button data-now="album">${esc(t.title)}</button>` : esc(t.title);
  $('#nowArtist').innerHTML = `<button data-now="artist">${esc(t.artist)}</button>${t.album ? ` · <button data-now="album">${esc(t.album)}</button>` : ''}`;
  $('#nowSvc').innerHTML = `${dot(src.provider)}${esc(P[src.provider].name)}${src.provider === 'spotify' && spotify.connect ? ' · playing through the Spotify app' : ''}${t.group ? ' · merged song' : ''}`;
  $('#nowLike').classList.toggle('liked', isLiked(t));
  $('#nowLike').hidden = t.provider === 'local';
  $('#miniTitle').textContent = t.title;
  $('#miniSub').innerHTML = `${dot(t.provider)}${esc(t.artist)}`;
  $('#miniArt').style.backgroundImage = t.thumb || t.art ? `url("${t.thumb || t.art}")` : '';
  document.title = `${t.title} · Crate`;
  background.fromArt(t.thumb || t.art);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album || P[t.provider].name, artwork: t.art ? [{ src: t.art, sizes: '512x512' }] : [] });
  }
}
$('#v-now').addEventListener('click', e => {
  const b = e.target.closest('[data-now]'); if (!b || !S.cur) return;
  if (b.dataset.now === 'album') openAlbumFor(S.cur);
  else openArtist({ provider: S.cur.provider, ...(S.cur.artists?.[0] || { name: S.cur.artist }) });
});
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', togglePlay); ms.setActionHandler('pause', togglePlay);
  ms.setActionHandler('nexttrack', () => next()); ms.setActionHandler('previoustrack', prev);
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { back(); return; }
  if (e.target.matches('input') || [...$$('dialog')].some(d => d.open)) return;
  if (e.code === 'Space' && !e.target.closest('button,[tabindex]')) { e.preventDefault(); togglePlay(); }
  if (e.key === '/') { e.preventDefault(); show('search'); }
});
function renderQueue() {
  mountList($('#queue'), S.queue, 'queue', '<div class="empty">The queue is empty. Play an album or playlist, or use a song\'s ⋯ menu.</div>');
}

/* ================= Spotify sync =================
   One-way: Spotify -> Crate. Runs on open, when the app comes back to the front, and every 15 minutes
   (unless turned off). Things you removed in Crate stay removed. */
const SYNC_EVERY = 15 * 60 * 1000;
let syncing = null;
const autoSync = () => store.get('crate.spotify.auto', true);
const ago = t => { if (!t) return 'never'; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const maybeSync = () => { if (autoSync() && spotify.ready() && !syncing && Date.now() - store.get('crate.spotify.lastSync', 0) > SYNC_EVERY) syncSpotify({ quiet: true }); };
function syncSpotify({ quiet = false } = {}) {
  if (!spotify.ready()) return Promise.resolve();
  if (syncing) return syncing;
  syncing = (async () => {
    if (S.view === 'services') renderServices();
    const known = Object.fromEntries(S.playlists.filter(isSpotifyList).map(p => [p.id, p]));
    try {
      const [{ lists: fetched, skipped }, liked] = await Promise.all([spotify.playlists(known), spotify.likes().catch(() => null)]);
      const fresh = new Map(fetched.map(l => [l.id, l]));
      const changed = fetched.filter(l => !known[l.id] || known[l.id].snapshot !== l.snapshot).length;
      const removed = Object.keys(known).filter(id => !fresh.has(id)).length;
      const nextLists = [];
      for (const p of S.playlists) {
        if (!isSpotifyList(p)) nextLists.push(p);
        else if (fresh.has(p.id)) { nextLists.push(fresh.get(p.id)); fresh.delete(p.id); }
      }
      nextLists.push(...fresh.values());
      S.playlists = nextLists; savePl();
      let newLikes = 0;
      if (liked) {
        const gone = new Set(S.hidden.likes);
        const add = liked.filter(t => !likedKeys.has(key(t)) && !gone.has(key(t)));
        newLikes = add.length; S.liked.unshift(...add); saveLiked();
      }
      store.set('crate.spotify.lastSync', Date.now());
      const parts = [];
      if (changed) parts.push(`${changed} playlist${changed === 1 ? '' : 's'} updated`);
      if (removed) parts.push(`${removed} removed`);
      if (newLikes) parts.push(`${newLikes} new liked song${newLikes === 1 ? '' : 's'}`);
      if (skipped.length) parts.push(`couldn't read ${skipped.length}: ${skipped.slice(0, 2).join(', ')}${skipped.length > 2 ? '…' : ''}`);
      if (parts.length || !quiet) toast(parts.length ? `Spotify sync: ${parts.join(', ')}` : 'Spotify is up to date');
      if (parts.length) refreshLibrary();
    } catch (err) { if (!quiet) toast(err.message); }
    finally { syncing = null; if (S.view === 'services') renderServices(); }
  })();
  return syncing;
}

/* ================= library cleanup =================
   Runs by itself after every library change (Spotify sync, likes, playlists, saved albums, added files) and on
   start: merges duplicate songs and fixes tags on your own files. Never writes to Spotify or any other service.
   Every change is logged; one Undo for the last run, and Settings → Library lists everything to restore. */

function scheduleCleanup(ms = 2500) { clearTimeout(cleanT); cleanT = setTimeout(runCleanup, ms); }
const findLocal = fileId => local.find(fileId.replace(/^local:/, ''));
const fileIO = {
  canWrite: t => !!(t.handle && t.writable !== false && files.canPick()),
  whyNot: t => (files.canPick() && !t.handle ? 'added by dragging it in, so Crate can only read it. Add it with Add music files to let Crate fix its tags'
    : t.handle && t.writable === false ? 'this file is read-only' : files.whyNot()),
  read: t => local.bytes(t),
  write: (t, bytes) => files.write(t.handle, bytes),
  async fetchArt(url) {
    if (!url) return null;
    const r = await fetch(url); if (!r.ok) return null;
    return { mime: (r.headers.get('content-type') || 'image/jpeg').split(';')[0], data: new Uint8Array(await r.arrayBuffer()) };
  },
  backups,
};
const libraryTracks = () => [...S.liked, ...S.playlists.flatMap(p => p.tracks || []), ...S.saved.flatMap(a => a.tracks || []), ...local.all()];
const cleanSig = () => `${version}|${local.all().filter(t => t.scanned).length}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
function afterCleanupChange() { version++; emitChange(); relike(); refreshLibrary(); markCurrent(); if (S.view === 'services') renderServices(); if (S.lastQ === 'your files') showLocal(true); }
async function runCleanup() {
  if (cleaning) return scheduleCleanup();
  if (cleanSig() === cleanedSig) return;
  cleaning = true;
  try {
    const run = cleanup.newRun();
    const merged = cleanup.mergeDuplicates(libraryTracks(), run.id);
    if (merged.length) afterCleanupChange();
    let tagged = [];
    try { tagged = await cleanup.fixTags(local.all().filter(t => t.scanned), fileIO, run.id); } catch (e) { console.warn('Cleanup: tags', e); }
    for (const e of tagged) await local.refresh(e.fileId.replace(/^local:/, ''));
    cleanup.finishRun(run, merged, tagged);
    if (tagged.length) afterCleanupChange();
    cleanedSig = cleanSig();
    if (merged.length || tagged.length) {
      const songs = merged.reduce((n, l) => n + l.keys.length, 0);
      const parts = [];
      if (merged.length) parts.push(`merged ${plural(songs, 'copy', 'copies')} of ${plural(new Set(merged.map(l => l.group)).size, 'song')}`);
      if (tagged.length) parts.push(`fixed tags in ${plural(tagged.length, 'file')}`);
      toast(`Library cleanup: ${parts.join(', ')}`, () => undoCleanup(run.id));
    }
  } catch (e) { console.warn('Cleanup failed', e); }
  finally { cleaning = false; }
}
async function undoCleanup(runId) {
  const touched = cleanup.state.tagEdits.filter(e => e.run === runId && !e.restored).map(e => e.fileId);
  const problems = await cleanup.undoRun(runId, fileIO, findLocal);
  for (const f of touched) await local.refresh(f.replace(/^local:/, '')).catch(() => {});
  afterCleanupChange(); cleanedSig = cleanSig();
  toast(problems.length ? `Cleanup undone, except: ${problems[0]}` : 'Cleanup undone');
}
const srcName = m => (m.provider === 'local' ? 'This device' : P[m.provider]?.name || m.provider);
function cleanupHtml() {
  const log = cleanup.log(), skipped = cleanup.skippedFiles();
  const merges = log.filter(x => x.kind === 'merge').length, tags = log.length - merges;
  const when = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const item = x => x.kind === 'merge'
    ? `<li><span><b>${esc(x.members[0].title)}</b> · ${esc(x.members[0].artist || '')}<small>Merged ${esc(x.members.map(srcName).join(' + '))} · ${x.reason === 'isrc' ? 'same ISRC' : 'same title, artist and length'} · ${when(x.at)}</small></span><button class="btn alt" data-clsplit="${esc(x.id)}">Split</button></li>`
    : `<li><span><b>${esc(x.name)}</b><small>Tags fixed: ${esc(x.fields.map(f => ({ albumArtist: 'album artist', trackNo: 'track number', cover: 'cover art' }[f] || f)).join(', '))} · ${when(x.at)}</small></span><button class="btn alt" data-clrestore="${esc(x.id)}">Restore tags</button></li>`;
  return `<h4>Library cleanup</h4>
    <p>Crate tidies your library by itself: the same song from several places shows once and plays from the best full-length source here, and your own files get missing tags filled in (a backup of their tags is saved first). It never changes Spotify or any other service.</p>
    <p>${log.length ? `${plural(merges, 'merged song')}, ${plural(tags, 'file')} with fixed tags.` : 'Nothing changed so far.'}</p>
    ${log.length ? `<div class="row2">${cleanup.lastRun() ? '<button class="btn alt" id="clUndo">Undo last cleanup</button>' : ''}<button class="btn alt" id="clAll">Restore all cleanup changes</button></div>
    <details class="cl"><summary>See what cleanup changed</summary><ul class="cllog">${log.slice(0, 200).map(item).join('')}</ul>${log.length > 200 ? `<p class="muted">and ${log.length - 200} more</p>` : ''}</details>` : ''}
    ${skipped.length ? `<details class="cl"><summary>${plural(skipped.length, 'file')} cleanup couldn't change</summary><ul class="cllog">${skipped.slice(0, 200).map(s => `<li><span><b>${esc(s.name)}</b><small>${esc(s.reason)}</small></span></li>`).join('')}</ul></details>` : ''}`;
}
function bindCleanup() {
  $('#clUndo')?.addEventListener('click', () => { const r = cleanup.lastRun(); if (r) undoCleanup(r.id); });
  $('#clAll')?.addEventListener('click', async () => {
    const fs = cleanup.state.tagEdits.filter(e => !e.restored).map(e => e.fileId);
    const problems = await cleanup.restoreAll(fileIO, findLocal);
    for (const f of fs) await local.refresh(f.replace(/^local:/, '')).catch(() => {});
    afterCleanupChange(); cleanedSig = cleanSig();
    toast(problems.length ? `Restored, except: ${problems[0]}` : 'All cleanup changes restored. Crate won\'t merge those songs or change those files again.');
  });
  $$('#services [data-clsplit]').forEach(b => b.onclick = () => { cleanup.splitGroup(b.dataset.clsplit); afterCleanupChange(); cleanedSig = cleanSig(); toast('Split apart. Crate won\'t merge these again.'); });
  $$('#services [data-clrestore]').forEach(b => b.onclick = async () => {
    const e = cleanup.state.tagEdits.find(x => x.id === b.dataset.clrestore);
    try { await cleanup.restoreTagEdit(b.dataset.clrestore, fileIO, findLocal); if (e) await local.refresh(e.fileId.replace(/^local:/, '')); toast('Original tags written back'); }
    catch (err) { toast(err.message); }
    afterCleanupChange();
  });
}

/* ================= console mode (Crate Shell, js/shell/) =================
   A full-screen interface for a controller. It gets this bridge and nothing else, so it always uses the same
   player and queue as the rest of Crate. Its code and styles load the first time it is opened. */
const canShell = !window.Capacitor && !window.__TAURI_INTERNALS__;
let plCache = { v: -1, list: [] };
const bridge = {
  now() {
    // paused: the player this instant (it is briefly true between two songs). playing: what the interface shows.
    const st = curProvider?.state();
    return { track: S.cur, index: S.index, shuffle: S.shuffle, volume: S.volume, paused: st ? st.paused : true, playing: lastPaused === false, position: st?.position || 0, duration: st?.duration || 0 };
  },
  queue: () => S.queue,
  playLog: () => hist.log,
  albums: allAlbums,
  recentAlbums: heardAlbums,
  playlists: () => (plCache.v === version ? plCache : (plCache = { v: version, list: allPlaylists() })).list,
  playList, playIndex, toggle: togglePlay, next: () => next(), prev,
  setVolume(v) { setVolume(Math.max(0, Math.min(1, v))); $('#vol').value = S.volume * 100; },
  colors: url => background.colorsOf(url),
  onChange(fn) { watchers.add(fn); return () => watchers.delete(fn); },
  onClose() {
    viz.setCovered(false);
    if (window.crateWin?.full) window.crateWin.full(false);
    else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    $('#consoleMode')?.focus();
  },
};
let shellCss = null;
async function openConsole() {
  if (window.crateWin?.full) window.crateWin.full(true);
  // In a browser: allowed only right after a click, so ?shell=1 may stay windowed. Escape is asked for as the Back key.
  else document.documentElement.requestFullscreen?.().then(() => navigator.keyboard?.lock?.(['Escape'])).catch(() => {});
  try {
    shellCss ??= new Promise((ok, no) => {
      const l = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'js/shell/shell.css', onload: ok, onerror: () => no(new Error('its styles did not load')) });
      document.head.append(l);
    });
    const [{ openShell }] = await Promise.all([import('./shell/shell.js'), shellCss]);
    closeMenu(); [...$$('dialog')].forEach(d => d.open && d.close());
    viz.setCovered(true);
    openShell(bridge);
  } catch (e) { shellCss = null; bridge.onClose(); toast(`Couldn't open console mode: ${e.message}`); }
}

/* ================= settings ================= */
function renderServices() {
  const st = on => `<span class="status ${on ? 'ok' : ''}">${on ? 'Connected' : 'Not connected'}</span>`;
  // Only albums that can come back count (removals of the old automatic albums no longer apply).
  const savedIds = new Set(S.saved.map(a => `${a.provider}:${a.id}`));
  const h = { ...S.hidden, albums: S.hidden.albums.filter(k => savedIds.has(k)) }, removedCount = h.playlists.length + h.albums.length + h.likes.length + Object.values(h.tracks).reduce((a, b) => a + b.length, 0);
  const modes = [['scene', 'Mountains'], ['colors', 'Album colors'], ['visual', 'Visualizer'], ['photo', 'Your photo'], ['off', 'Plain']];
  $('#services').innerHTML = `
  <div class="set"><h3>Background</h3><p>Mountains, Album colors and Visualizer take their colors from the song that's playing. ${viz.canHear() ? 'Visualizer moves with whatever this PC is playing, and rests while Crate is paused.' : 'On this device Visualizer can\'t hear Spotify, so it pulses gently while music plays.'}</p>
    <div class="seg">${modes.map(([m, l]) => `<button data-bg="${m}" class="${background.mode === m ? 'on' : ''}">${l}</button>`).join('')}</div>
    ${background.mode === 'visual' ? `<label>Visualizer style</label><div class="seg">${STYLES.map(([v, l]) => `<button data-vstyle="${v}" class="${viz.style === v ? 'on' : ''}">${l}</button>`).join('')}</div>` : ''}
    <div class="row2"><button class="btn alt" id="bgPick">Choose a photo…</button></div>
    <label for="bgDim">Dim the background</label><input type="range" id="bgDim" min="0" max="85" value="${Math.round(background.dim * 100)}"></div>
  ${canShell ? `<div class="set"><h3>Console mode</h3><p>A full-screen home for the couch, made for a controller. A keyboard and mouse work too. Your music keeps playing.</p>
    <button class="btn" id="consoleMode">Open console mode</button></div>` : ''}
  <div class="set"><h3>${dot('spotify')}Spotify</h3>${st(spotify.ready())}<p>${spotify.blurb}</p>
    ${window.Capacitor?.isNativePlatform?.() ? `<p>One-time Spotify setup for Android: in your Spotify developer app → Settings → Edit, tick <b>Android</b> and add package <code>app.crate.player</code> with SHA1 fingerprint <code>${ANDROID_SHA1}</code>, then Save and restart Crate.</p>${localStorage.getItem('crate.spotify.remoteErr') ? `<p>Last direct-connection error from the Spotify app: <code>${esc(localStorage.getItem('crate.spotify.remoteErr'))}</code></p>` : ''}<button class="btn alt" id="spTest">Test connection to the Spotify app</button><pre id="spTestOut" class="testout" hidden></pre>` : ''}
    ${spotify.ready() && spotify.needsRemoteScope() ? `<p><b>One more step:</b> Crate needs Spotify's permission to control the Spotify app on this phone. Tap <b>Disconnect</b>, then <b>Connect Spotify</b> and sign in again.</p>` : ''}${spotify.ready() ? `<p>Your playlists and Liked Songs sync into Crate. Last synced ${ago(store.get('crate.spotify.lastSync', 0))}.</p>
    <label class="check"><input type="checkbox" id="spAuto" ${autoSync() ? 'checked' : ''}> Sync automatically</label>
    <div class="row2"><button class="btn" id="spSync" ${syncing ? 'disabled' : ''}>${syncing ? 'Syncing…' : 'Sync now'}</button><button class="btn alt" id="spOut">Disconnect</button></div>` : `
    <label for="spId">Client ID from developer.spotify.com/dashboard</label>
    <input type="text" id="spId" value="${esc(spotify.getClient())}" placeholder="32-character Client ID" spellcheck="false">
    <p>Add this exact Redirect URI to your Spotify app: <code>${esc(redirectUri)}</code></p>
    <button class="btn" id="spIn">Connect Spotify</button>`}</div>
  <div class="set"><h3>${dot('youtube')}YouTube</h3>${st(youtube.ready())}<p>${youtube.blurb}</p>
    <label for="ytKey">YouTube Data API v3 key</label>
    <input type="text" id="ytKey" value="${esc(youtube.getKey())}" placeholder="AIza…" spellcheck="false">
    <button class="btn" id="ytSave">${youtube.ready() ? 'Update key' : 'Save key'}</button></div>
  <div class="set"><h3>${dot('apple')}Apple previews</h3>${st(apple.ready())}<p>${apple.blurb}</p>
    <button class="btn alt" id="apTog">${apple.ready() ? 'Turn off' : 'Turn on'}</button></div>
  <div class="set"><h3>${dot('local')}This device</h3><span class="status ${local.count() ? 'ok' : ''}">${local.count()} files loaded</span><p>${local.blurb}</p>
    <button class="btn" id="addFiles">Add music files</button></div>
  <div class="set"><h3>Listening history</h3><p>Crate keeps its own history of what you play here, from every service. It started ${esc(new Date(hist.since).toLocaleDateString())} and stays on this device (no Spotify import, no syncing). ${hist.plays()} play${hist.plays() === 1 ? '' : 's'} recorded; a song counts once 30 seconds or half of it has played.</p></div>
  <div class="set"><h3>Library</h3><p>${removedCount ? `${removedCount} item${removedCount === 1 ? '' : 's'} removed from Crate's library (playlists, albums, songs). Removing never changes Spotify.` : 'Nothing removed. Use the ⋯ menu on a playlist, album or song to remove it from Crate.'}</p>
    ${removedCount ? `<div class="row2">${h.playlists.length ? `<button class="btn alt" data-restore="playlists">Restore ${h.playlists.length} playlist${h.playlists.length === 1 ? '' : 's'}</button>` : ''}${h.albums.length ? `<button class="btn alt" data-restore="albums">Restore ${h.albums.length} album${h.albums.length === 1 ? '' : 's'}</button>` : ''}<button class="btn alt" id="restoreAll">Restore everything</button></div>` : ''}
    ${cleanupHtml()}</div>`;
  bindCleanup();
  $$('#services [data-bg]').forEach(b => b.onclick = () => {
    if (b.dataset.bg === 'photo' && !$('#bgPhoto').style.backgroundImage) return $('#photoIn').click();
    background.setMode(b.dataset.bg); if (b.dataset.bg === 'visual') viz.listen(); renderServices();
  });
  $('#bgPick').onclick = () => $('#photoIn').click();
  $('#consoleMode')?.addEventListener('click', openConsole);
  // Enter still held from "Leave console mode" must not open it again.
  $('#consoleMode')?.addEventListener('keydown', e => { if (e.repeat) e.preventDefault(); });
  $$('#services [data-vstyle]').forEach(b => b.onclick = () => { viz.setStyle(b.dataset.vstyle); renderServices(); });
  $('#bgDim').oninput = e => background.setDim(e.target.value / 100);
  $('#spIn')?.addEventListener('click', () => { const id = $('#spId').value.trim(); if (!/^[0-9a-f]{32}$/i.test(id)) return toast('That doesn\'t look like a Spotify Client ID'); spotify.login(id).catch(e => toast(e.message)); });
  $('#spOut')?.addEventListener('click', () => { spotify.logout(); renderServices(); });
  $('#spSync')?.addEventListener('click', () => syncSpotify());
  $('#spTest')?.addEventListener('click', async e => {
    const out = $('#spTestOut'); e.target.disabled = true; out.hidden = false; out.textContent = 'Testing… (Spotify may open or ask you to allow Crate)';
    out.textContent = await spotify.testRemote().catch(err => `Test failed: ${err?.message || err}`);
    e.target.disabled = false;
  });
  $('#spAuto')?.addEventListener('change', e => { store.set('crate.spotify.auto', e.target.checked); toast(e.target.checked ? 'Spotify will sync automatically' : 'Spotify syncs only when you tap Sync now'); });
  $('#ytSave').onclick = () => { youtube.setKey($('#ytKey').value); toast(youtube.ready() ? 'YouTube key saved' : 'YouTube key removed'); renderServices(); };
  $('#apTog').onclick = () => { localStorage.setItem('crate.apple.off', apple.ready() ? '1' : '0'); renderServices(); };
  // Windows and Android apps: their own file picker, so Crate can remember the files and fix their tags.
  $('#addFiles').onclick = () => {
    if (!files.canPick()) return $('#files').click();
    local.pick().then(n => { toast(n ? `Added ${plural(n, 'file')}` : 'No new files added'); if (n) showLocal(); renderServices(); })
      .catch(e => toast(e?.message || 'Couldn\'t open the file picker'));
  };
  $('#restoreAll')?.addEventListener('click', () => restoreHidden('all'));
  $$('#services [data-restore]').forEach(b => b.onclick = () => restoreHidden(b.dataset.restore));
}
$('#photoIn').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  try { await background.setPhoto(f); toast('Background photo set'); } catch (err) { toast(err.message); }
  if (S.view === 'services') renderServices();
};
// quiet: refresh the list in place (after tags were read or fixed) without switching views
function showLocal(quiet) {
  if (quiet && (S.view !== 'search' || S.lastQ !== 'your files')) return;
  S.results = { tracks: cleanup.dedupe(local.all()), albums: [], artists: [] }; S.lastQ = 'your files';
  if (quiet) return renderResults();
  S.filter = 'all'; S.kind = 'all'; S.albumMore = {}; show('search'); renderChips(); renderResults();
}
// Tags and lengths of added files are read in the background; then cleanup looks at them.
local.setOnChange(() => { showLocal(true); scheduleCleanup(); });
$('#files').onchange = e => { const n = local.add(e.target.files); e.target.value = ''; toast(`${n} local files ready`); showLocal(); };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) { local.add(e.dataTransfer.files); toast(`${local.count()} local files ready`); showLocal(); } });

/* ================= start ================= */
// Phones have no top bar: the library's filter and view toggle sit above the wheel instead.
const placeLibTools = () => (mobile.matches ? $('.libside') : $('.tools')).prepend($('#libTools'));
mobile.addEventListener('change', () => { placeLibTools(); measureWheel(); drawWheel(); });
placeLibTools();
// Windows app: no title bar, so the top bar carries the minimise / maximise / close buttons.
if (window.crateWin) {
  document.documentElement.classList.add('frameless');
  $('.top').insertAdjacentHTML('beforeend', `<div class="winbtns">
    <button data-win="min" aria-label="Minimize"><svg viewBox="0 0 12 12"><path d="M1.5 6h9"/></svg></button>
    <button data-win="max" aria-label="Maximize"><svg viewBox="0 0 12 12"><rect x="1.5" y="1.5" width="9" height="9" rx="1"/></svg></button>
    <button data-win="close" class="x" aria-label="Close"><svg viewBox="0 0 12 12"><path d="M2 2l8 8M10 2l-8 8"/></svg></button></div>`);
  $('.winbtns').addEventListener('click', e => { const b = e.target.closest('[data-win]'); if (b) window.crateWin[b.dataset.win](); });
  $('.brand').addEventListener('dblclick', () => window.crateWin.max());
}
background.init();
const onSpotifyConnected = () => { toast('Spotify connected. Syncing your playlists…'); show('playlists'); syncSpotify(); };
spotify.handleRedirect().then(ok => { if (ok) onSpotifyConnected(); else maybeSync(); })
  .catch(e => { toast(e.message); show('services'); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) maybeSync(); });
setInterval(maybeSync, 5 * 60 * 1000);
if (window.Capacitor?.isNativePlatform?.()) {
  // Spotify sign-in happens in Chrome and comes back through the crate://callback link.
  const fromLink = url => spotify.finishFromLink(url)
    .then(ok => { if (ok) { capCall('Browser', 'close').catch(() => {}); onSpotifyConnected(); } })
    .catch(e => { toast(e.message); show('services'); });
  capListen('App', 'appUrlOpen', e => fromLink(e?.url));
  capCall('App', 'getLaunchUrl').then(r => fromLink(r?.url)).catch(() => {});
  // Android back button: step back inside Crate first, then send the app to the background.
  capListen('App', 'backButton', () => { if (!back()) capCall('App', 'minimizeApp').catch(() => {}); });
}
// Albums saved by older versions of Crate have no total track count yet: fill it in from the service,
// a few at a time, so the completeness rule can apply to them too.
async function backfillAlbumCounts() {
  let changed = false;
  for (const a of S.saved.filter(isLegacy).slice(0, 25)) {
    if (!P[a.provider]?.album || !P[a.provider].ready()) continue;
    try { const d = await P[a.provider].album(a.id); if (d.count > 0) { a.count = d.count; if (d.tracks.length > a.tracks.length) a.tracks = d.tracks; changed = true; } }
    catch {}
  }
  if (changed) { saveSaved(); refreshLibrary(); }
}
setTimeout(backfillAlbumCounts, 8000);
renderResults(); setPlayIcon(true);
// Library cleanup on start: read tags of remembered files, then tidy up.
local.scanSaved(); scheduleCleanup(4000);
let lastView = null; try { lastView = localStorage.getItem('crate.view'); } catch {}
show(['albums', 'playlists', 'search', 'queue'].includes(lastView) ? lastView : (S.liked.length || S.playlists.length ? 'playlists' : 'search'));
// On the Flip's front screen Crate opens straight to a compact Now Playing; unfolding returns to where you were.
let beforeCover = null;
function applyCover() {
  const on = coverMQ.matches;
  document.documentElement.classList.toggle('cover', on);
  if (on && S.view !== 'now') { beforeCover = S.view === 'page' ? 'playlists' : S.view; show('now'); }
  else if (!on && beforeCover) { const v = beforeCover; beforeCover = null; if (S.view === 'now') show(v); }
  measureWheel(); drawWheel();
}
coverMQ.addEventListener('change', applyCover);
applyCover();
if (canShell && new URLSearchParams(location.search).get('shell') === '1') openConsole();
if ('serviceWorker' in navigator && isSecureContext && location.protocol.startsWith('http') && location.hostname !== '127.0.0.1' && !window.__TAURI_INTERNALS__ && !window.Capacitor) navigator.serviceWorker.register('sw.js').catch(() => {});
