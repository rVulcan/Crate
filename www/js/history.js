// Crate's own listening history: every play on this device, whichever service it came from.
// It starts the day this feature was installed, never imports Spotify's history and never syncs between
// devices. Pure logic only (no DOM), so it can be unit-tested; app.js wires it to playback.

/* ---- when a play counts ---- */
// A play counts toward history once 30 seconds or half the song has played, whichever is less.
// 30-second previews (Apple, TIDAL) follow the same rule, so they count after 15 seconds.
export const PLAY_THRESHOLD_MS = 30000;
export const PLAY_THRESHOLD_FRACTION = 0.5;
// A play is "finished" when the player reported the end, or it stopped within 5 s of the end.
export const FINISH_MARGIN_MS = 5000;
// Anything under 1 s is a skip-through, not a play: not written down at all.
export const MIN_LOG_MS = 1000;

/* ---- keeping storage bounded ---- */
// The play-by-play log keeps the newest 5,000 plays (~40 bytes each, about 200 KB).
// Older plays live on in the per-song totals, which is all the album views need.
export const MAX_LOG = 5000;
// Per-song totals: one small entry per distinct song played (~80 bytes). Past 20,000 songs the least
// recently played are dropped, so history can never fill the device's storage for playlists and likes.
export const MAX_SONGS = 20000;

export const trackKey = t => `${t.provider}:${t.id}`;
export const albumKeyOf = t => (t && t.albumId ? `${t.provider}:${t.albumId}` : null);

export function thresholdMs(durationMs) {
  const half = durationMs > 0 ? durationMs * PLAY_THRESHOLD_FRACTION : Infinity;
  return Math.min(PLAY_THRESHOLD_MS, half);
}
export const countsAsPlay = (playedMs, durationMs) => playedMs >= thresholdMs(durationMs);
export const isFinished = ({ ended, positionMs, durationMs }) =>
  !!ended || (durationMs > 0 && positionMs >= durationMs - FINISH_MARGIN_MS);

/* ---- measuring one play ----
   Time is counted only while the song is playing, from tick to tick (wall clock), so pauses don't count.
   Phones can freeze timers while Crate is in the background; the gap is still counted if the song was
   playing at the last tick, and the total is capped at the song's length. */
export function createTracker(now = () => Date.now()) {
  let cur = null;
  const tick = st => {
    if (!cur) return;
    const t = now();
    if (cur.playing) cur.played += Math.max(0, t - cur.at);
    cur.at = t;
    if (st) {
      cur.playing = !st.paused;
      if (st.position != null && isFinite(st.position)) cur.pos = st.position;
      if (st.duration > 0) cur.dur = st.duration;
    }
  };
  return {
    get current() { return cur; },
    start(track) {
      cur = { track, start: now(), at: now(), played: 0, playing: true, pos: 0, dur: track.duration || 0 };
    },
    tick,
    // Ends the current play and returns it (or null). `ended` = the player said the song finished.
    stop(st, ended = false) {
      if (!cur) return null;
      tick(st);
      const p = cur; cur = null;
      const playedMs = p.dur > 0 ? Math.min(p.played, p.dur) : p.played;
      return { track: p.track, start: p.start, playedMs, positionMs: ended ? p.dur : p.pos, durationMs: p.dur, ended };
    },
    // For saving a play that's in progress, so it isn't lost if the app is closed mid-song.
    snapshot() { tick(); return cur && { ...cur, track: slim(cur.track) }; },
    restore(s) { cur = s ? { ...s, at: now(), playing: false } : null; },
  };
}
// Only what history needs from a track.
const slim = t => ({ provider: t.provider, id: t.id, albumId: t.albumId, duration: t.duration });

/* ---- the stored history ----
   { v, since, log: [[key, startSec, playedSec, finished, counted]], songs: { key: { n, last, first, al } } }
   n = plays that counted, last/first = times (ms), al = album key from the service (if any). */
export function createHistory(storage, now = () => Date.now()) {
  const KEY = 'crate.history';
  let h = storage.get(KEY, null);
  if (!h || h.v !== 1) { h = { v: 1, since: now(), log: [], songs: {} }; storage.set(KEY, h); }
  const save = () => storage.set(KEY, h);
  return {
    get since() { return h.since; },
    get log() { return h.log; },
    get songs() { return h.songs; },
    // Writes one play down. Returns { counted, finished } or null when it was too short to record.
    record({ track, start, playedMs, positionMs, durationMs, ended }) {
      if (!track || !(playedMs >= MIN_LOG_MS)) return null;
      const k = trackKey(track);
      const counted = countsAsPlay(playedMs, durationMs);
      const finished = isFinished({ ended, positionMs, durationMs });
      h.log.push([k, Math.round(start / 1000), Math.round(playedMs / 1000), finished ? 1 : 0, counted ? 1 : 0]);
      if (h.log.length > MAX_LOG) h.log.splice(0, h.log.length - MAX_LOG);
      if (counted) {
        const s = h.songs[k] || (h.songs[k] = { n: 0, first: start });
        s.n++; s.last = Math.max(s.last || 0, start);
        const al = albumKeyOf(track); if (al) s.al = al;
        pruneSongs(h.songs);
      }
      save();
      return { counted, finished };
    },
    plays() { return h.log.length; },
  };
}
function pruneSongs(songs) {
  const keys = Object.keys(songs);
  if (keys.length <= MAX_SONGS) return;
  keys.sort((a, b) => (songs[a].last || 0) - (songs[b].last || 0));
  for (const k of keys.slice(0, keys.length - MAX_SONGS)) delete songs[k];
}

/* ---- album history (computed from the history above, nothing stored twice) ---- */
// Distinct songs of this album played at least once (a counted play), out of the album's total track count.
// A play counts for the album whether it came from the album, a playlist or Liked songs.
// album key -> song keys played with that album key (build once per render, not once per album)
export function albumIndex(songs) {
  const m = new Map();
  for (const [k, s] of Object.entries(songs)) if (s.al && s.n > 0) (m.get(s.al) || m.set(s.al, []).get(s.al)).push(k);
  return m;
}
export function albumProgress(album, songs, index = albumIndex(songs)) {
  const seen = new Set();
  let last = 0;
  for (const t of album.tracks || []) {
    const s = songs[trackKey(t)];
    if (s?.n > 0) { seen.add(trackKey(t)); last = Math.max(last, s.last || 0); }
  }
  // Spotify sometimes plays a relinked copy with a different id; the album key still matches.
  for (const k of index.get(album.id) || []) {
    if (!seen.has(k)) { seen.add(k); last = Math.max(last, songs[k].last || 0); }
  }
  const total = album.count || (album.tracks || []).length;
  return { played: Math.min(seen.size, total), total, last };
}
// Albums in the library with at least one counted play, most recently played first.
export function listenedAlbums(albums, songs, index = albumIndex(songs)) {
  return albums.map(a => ({ a, p: albumProgress(a, songs, index) }))
    .filter(x => x.p.played > 0)
    .sort((x, y) => y.p.last - x.p.last)
    .map(x => x.a);
}
