import { spotify, redirectUri, capCall, capListen } from './providers/spotify.js';
import { youtube } from './providers/youtube.js';
import { apple } from './providers/apple.js';
import { local } from './providers/local.js';
import { audioEngine } from './providers/audio.js';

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
  const pl = ctx.startsWith('pl:') ? S.playlists.find(p => p.id === ctx.slice(3)) : null;
  const removable = ctx === 'queue' || (pl && !isSpotifyList(pl));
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
  const own = S.playlists.map((p, i) => [p, i]).filter(([p]) => !isSpotifyList(p));
  $('#plChoices').innerHTML = !t ? '' : own.length
    ? own.map(([p, i]) => `<button data-i="${i}"><span class="mosaic sm">${mosaic(p)}</span><span><b>${esc(p.name)}</b><small>${p.tracks.length} songs</small></span></button>`).join('')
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
    <p class="by">${kind === 'albums' ? esc(c.by) : isSpotifyList(c) ? `${dot('spotify')} From Spotify · by ${esc(c.by)}` : `by ${esc(c.by)}`} · ${c.tracks.length} song${c.tracks.length === 1 ? '' : 's'}${mins ? ` · ${mins} min` : ''}</p>
    <div class="shelfbtns">
      <button class="btn" data-sh="play" ${c.tracks.length ? '' : 'disabled'}>${I.play}Play</button>
      <button class="btn alt" data-sh="shuffle" ${c.tracks.length ? '' : 'disabled'}>Shuffle</button>
      ${kind === 'playlists' && !c.builtin && !isSpotifyList(c) ? '<button class="ghost" data-sh="delete">Delete</button>' : ''}
      ${kind === 'playlists' ? '<button class="ghost" data-sh="new">New playlist</button>' : ''}
      ${kind === 'playlists' && spotify.ready() ? `<button class="ghost" data-sh="sync" ${syncing ? 'disabled' : ''}>${syncing ? 'Syncing…' : 'Sync Spotify'}</button>` : ''}
    </div>
    <p class="hint">${kind === 'playlists' && spotify.ready() ? `Spotify synced ${ago(store.get('crate.spotify.lastSync', 0))} · ` : ''}Scroll, drag or use ← → to flip through · Enter plays</p>`;
  $(`#tracks-${kind}`).innerHTML = c.tracks.length ? c.tracks.map((t, i) => row(t, i, ctx)).join('')
    : `<div class="empty">${c.builtin ? 'Tap the heart on any song to keep it here.' : isSpotifyList(c) ? 'This Spotify playlist is empty, or has only podcasts or local files.' : 'Empty playlist. Add songs from search with the playlist button.'}</div>`;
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
    if (b.dataset.sh === 'sync') syncSpotify();
  });
}
addEventListener('resize', () => { if (S.view === 'albums' || S.view === 'playlists') layoutFlow(S.view); });

/* ================= Spotify sync =================
   One-way: Spotify -> Crate. Runs on open, when the app comes back to the front, and every 15 minutes.
   Synced playlists mirror Spotify exactly (adds, removals, renames, deletions); unchanged ones are skipped
   using Spotify's snapshot ids. New Spotify likes are added to Crate's Liked songs. */
const SYNC_EVERY = 15 * 60 * 1000;
let syncing = null;
const isSpotifyList = p => p.source === 'spotify' || String(p.id).startsWith('sp-');
const ago = t => { if (!t) return 'never'; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const maybeSync = () => { if (spotify.ready() && !syncing && Date.now() - store.get('crate.spotify.lastSync', 0) > SYNC_EVERY) syncSpotify({ quiet: true }); };

function syncSpotify({ quiet = false } = {}) {
  if (!spotify.ready()) return Promise.resolve();
  if (syncing) return syncing;
  syncing = (async () => {
    refreshSyncUi();
    const known = Object.fromEntries(S.playlists.filter(isSpotifyList).map(p => [p.id, p]));
    try {
      const [{ lists, skipped }, liked] = await Promise.all([spotify.playlists(known), spotify.likes().catch(() => null)]);
      const fresh = new Map(lists.map(l => [l.id, l]));
      const changed = lists.filter(l => !known[l.id] || known[l.id].snapshot !== l.snapshot).length;
      const removed = Object.keys(known).filter(id => !fresh.has(id)).length;
      // Keep Crate's own playlists and the order you see; replace synced ones in place, drop deleted, add new at the end.
      const next = [];
      for (const p of S.playlists) {
        if (!isSpotifyList(p)) next.push(p);
        else if (fresh.has(p.id)) { next.push(fresh.get(p.id)); fresh.delete(p.id); }
      }
      next.push(...fresh.values());
      S.playlists = next; savePl();
      let newLikes = 0;
      if (liked) {
        const have = new Set(S.liked.map(key));
        const add = liked.filter(t => !have.has(key(t)));
        newLikes = add.length; S.liked.unshift(...add); store.set('crate.liked', S.liked);
      }
      store.set('crate.spotify.lastSync', Date.now());
      const parts = [];
      if (changed) parts.push(`${changed} playlist${changed === 1 ? '' : 's'} updated`);
      if (removed) parts.push(`${removed} removed`);
      if (newLikes) parts.push(`${newLikes} new liked song${newLikes === 1 ? '' : 's'}`);
      if (skipped.length) parts.push(`couldn't read ${skipped.length}: ${skipped.slice(0, 2).join(', ')}${skipped.length > 2 ? '…' : ''}`);
      if (parts.length || !quiet) toast(parts.length ? `Spotify sync: ${parts.join(', ')}` : 'Spotify is up to date');
      if (parts.length && (S.view === 'playlists' || S.view === 'albums')) renderShelf(S.view);
    } catch (err) {
      if (!quiet) toast(err.message);
    } finally {
      syncing = null; refreshSyncUi();
    }
  })();
  return syncing;
}
function refreshSyncUi() {
  if (S.view === 'playlists') renderFocus('playlists');
  if (S.view === 'services') renderServices();
}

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
  $('#nowSvc').innerHTML = `${dot(t.provider)}${esc(P[t.provider].name)}${t.provider === 'spotify' && spotify.connect ? ' · playing in the Spotify app' : ''}`;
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
    ${spotify.ready() ? `<p>Your Spotify playlists and Liked Songs sync into Crate automatically. Last synced ${ago(store.get('crate.spotify.lastSync', 0))}.</p>
    <button class="btn" id="spSync" ${syncing ? 'disabled' : ''}>${syncing ? 'Syncing…' : 'Sync now'}</button><button class="btn alt" id="spOut">Disconnect</button>` : `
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
  $('#spSync')?.addEventListener('click', () => syncSpotify());
  $('#ytSave').onclick = () => { youtube.setKey($('#ytKey').value); toast(youtube.ready() ? 'YouTube key saved' : 'YouTube key removed'); renderServices(); };
  $('#apTog').onclick = () => { localStorage.setItem('crate.apple.off', apple.ready() ? '1' : '0'); renderServices(); };
  $('#addFiles').onclick = () => $('#files').click();
}
function showLocal() { S.results = local.all(); S.lastQ = 'your files'; S.filter = 'all'; renderChips(); renderResults(); show('search'); }
$('#files').onchange = e => { const n = local.add(e.target.files); e.target.value = ''; toast(`${n} local files ready`); showLocal(); };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) { local.add(e.dataTransfer.files); toast(`${local.count()} local files ready`); showLocal(); } });

/* ================= start ================= */
const onSpotifyConnected = () => { toast('Spotify connected. Syncing your playlists…'); show('playlists'); syncSpotify(); };
spotify.handleRedirect().then(ok => {
  if (ok) onSpotifyConnected();
  else maybeSync();
}).catch(e => { toast(e.message); show('services'); });
// Android app: Spotify sign-in happens in Chrome and comes back through the crate://callback link.
if (window.Capacitor?.isNativePlatform?.()) {
  const fromLink = url => spotify.finishFromLink(url)
    .then(ok => { if (ok) { capCall('Browser', 'close').catch(() => {}); onSpotifyConnected(); } })
    .catch(e => { toast(e.message); show('services'); });
  capListen('App', 'appUrlOpen', e => fromLink(e?.url));
  capCall('App', 'getLaunchUrl').then(r => fromLink(r?.url)).catch(() => {});  // app was closed while signing in
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) maybeSync(); });
setInterval(maybeSync, 5 * 60 * 1000);
renderResults(); setPlayIcon(true);
let lastView = null; try { lastView = localStorage.getItem('crate.view'); } catch {}
show(['albums', 'playlists', 'search', 'queue'].includes(lastView) ? lastView : (S.liked.length || S.playlists.length ? 'playlists' : 'search'));
if ('serviceWorker' in navigator && isSecureContext && !window.__TAURI_INTERNALS__ && !window.Capacitor) navigator.serviceWorker.register('sw.js').catch(() => {});
