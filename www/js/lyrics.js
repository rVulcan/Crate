// Lyrics on Now Playing, from LRCLIB (lrclib.net): a free, open lyrics library with no account or key.
// Time-synced lyrics scroll with the song and highlight the line being sung; tap a line to jump there.
// Plain lyrics show when no synced version exists, and for 30-second Apple previews (which start mid-song).
const API = 'https://lrclib.net/api';
const cache = new Map();          // "artist|title" -> Promise<{ synced, plain, instrumental } | null>
let box = null, lines = [], curLine = -1, onSeek = () => {}, shownKey = null;

const firstArtist = t => (t.artists?.[0]?.name || t.artist || '').split(',')[0].trim();
// "Song (Remastered 2011)" / "Song - Live" -> "Song": extras that lyric libraries rarely include in the title.
const cleanTitle = s => String(s || '').replace(/\s*[([](?:feat\.?|ft\.?|with|remaster|live|mono|stereo|radio edit|explicit)[^)\]]*[)\]]/ig, '')
  .replace(/\s+-\s+(?:\d{4}\s+)?(?:remaster(?:ed)?|live|mono|stereo|radio edit|single version).*$/i, '').trim();

export function parseLrc(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const words = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of stamps) {
      const frac = m[3] ? +m[3].padEnd(3, '0') : 0;
      out.push({ t: (+m[1] * 60 + +m[2]) * 1000 + frac, text: words });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

async function getJson(url) {
  const r = await fetch(url);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Lyrics lookup failed (${r.status})`);
  return r.json();
}

async function lookup(t) {
  const artist = firstArtist(t), title = cleanTitle(t.title);
  if (!artist || !title) return null;
  const full = (t.duration || 0) > 60000 ? Math.round(t.duration / 1000) : 0;   // Apple previews say 30 s: not the song's length
  const q = new URLSearchParams({ artist_name: artist, track_name: title });
  if (t.album) q.set('album_name', t.album);
  if (full) q.set('duration', full);
  // Exact match first (title, artist, album and length within 2 s), then a looser search picking the closest length.
  let hit = await getJson(`${API}/get?${q}`).catch(() => null);
  if (!hit) {
    const list = await getJson(`${API}/search?${new URLSearchParams({ artist_name: artist, track_name: title })}`) || [];
    const usable = list.filter(x => x.syncedLyrics || x.plainLyrics || x.instrumental);
    usable.sort((a, b) => (!!b.syncedLyrics - !!a.syncedLyrics) || (full ? Math.abs(a.duration - full) - Math.abs(b.duration - full) : 0));
    hit = usable.find(x => !full || Math.abs(x.duration - full) <= 8) || null;
  }
  if (!hit) return null;
  return { synced: hit.syncedLyrics ? parseLrc(hit.syncedLyrics) : null, plain: hit.plainLyrics || null, instrumental: !!hit.instrumental };
}

export const lyrics = {
  mount(el, seek) {
    box = el; onSeek = seek;
    box.addEventListener('click', e => { const l = e.target.closest('[data-t]'); if (l) onSeek(+l.dataset.t); });
  },
  // Show lyrics for a track (call when the song changes or the panel opens).
  async show(t) {
    if (!box || !t) return;
    const k = `${t.provider}:${t.id}`;
    if (k === shownKey) return;
    shownKey = k; lines = []; curLine = -1;
    if (t.provider === 'local' && !t.artists?.length) { box.innerHTML = '<p class="lmsg">No lyrics for this file.</p>'; return; }
    box.innerHTML = '<p class="lmsg">Looking for lyrics…</p>';
    const ck = `${firstArtist(t).toLowerCase()}|${cleanTitle(t.title).toLowerCase()}|${Math.round((t.duration || 0) / 1000)}`;
    if (!cache.has(ck)) cache.set(ck, lookup(t).catch(e => { cache.delete(ck); throw e; }));
    let res;
    try { res = await cache.get(ck); } catch (e) { if (shownKey === k) box.innerHTML = `<p class="lmsg">Couldn't reach the lyrics library. ${esc(e.message)}</p>`; return; }
    if (shownKey !== k) return;   // the song changed while we looked
    const preview = (t.duration || 0) <= 60000 && t.provider === 'apple';
    if (!res) { box.innerHTML = '<p class="lmsg">No lyrics found for this song.</p>'; return; }
    if (res.instrumental && !res.synced && !res.plain) { box.innerHTML = '<p class="lmsg">Instrumental</p>'; return; }
    if (res.synced?.length && !preview) {
      lines = res.synced;
      box.innerHTML = `<div class="lpad"></div>${lines.map((l, i) => `<p class="ll" data-i="${i}" data-t="${l.t}">${esc(l.text) || '♪'}</p>`).join('')}<div class="lpad"></div><p class="lsrc">Lyrics from LRCLIB</p>`;
    } else {
      const text = res.plain || res.synced?.map(l => l.text).join('\n') || '';
      box.innerHTML = `${preview ? '<p class="lmsg">Previews start mid-song, so these lyrics don\'t scroll.</p>' : ''}<div class="lplain">${esc(text).replace(/\n/g, '<br>')}</div><p class="lsrc">Lyrics from LRCLIB</p>`;
    }
    box.scrollTop = 0;
  },
  // Highlight the line at this position (ms) and keep it in view.
  update(pos) {
    if (!box || !lines.length || box.hidden) return;
    let i = lines.length - 1;
    while (i >= 0 && lines[i].t > pos + 250) i--;
    if (i === curLine) return;
    box.querySelector('.ll.on')?.classList.remove('on');
    curLine = i;
    const el = i >= 0 ? box.querySelector(`.ll[data-i="${i}"]`) : null;
    if (!el) return;
    el.classList.add('on');
    box.scrollTo({ top: el.offsetTop - box.clientHeight * 0.4, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  },
  reset() { shownKey = null; },
};

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
