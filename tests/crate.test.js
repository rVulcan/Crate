// Unit tests for listening history and albums. No dependencies: runs in Node (`npm test`) or a browser
// (open tests/index.html through any local web server).
import {
  PLAY_THRESHOLD_MS, MAX_LOG, thresholdMs, countsAsPlay, isFinished, createTracker, createHistory,
  albumProgress, listenedAlbums,
} from '../www/js/history.js';
import { isComplete, albumEntry, libraryAlbums, visibleTracks, hideTrack } from '../www/js/albums.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const eq = (a, b, msg = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, msg = 'expected true') => { if (!v) throw new Error(msg); };
const memStore = () => { const m = {}; return { m, get: (k, d) => (k in m ? JSON.parse(m[k]) : d), set: (k, v) => { m[k] = JSON.stringify(v); } }; };
const tr = (id, extra = {}) => ({ provider: 'spotify', id, title: id, albumId: 'A1', duration: 200000, ...extra });
const album = (n, count = n, extra = {}) => ({ provider: 'spotify', id: 'A1', title: 'Album', count, tracks: Array.from({ length: n }, (_, i) => tr(`t${i}`)), ...extra });

/* ---- play threshold ---- */
test('threshold: 30 s for normal songs', () => { eq(thresholdMs(200000), 30000); eq(PLAY_THRESHOLD_MS, 30000); });
test('threshold: half the song when that is shorter', () => { eq(thresholdMs(40000), 20000); });
test('threshold: 30-second previews count after 15 s', () => { eq(thresholdMs(30000), 15000); ok(!countsAsPlay(14999, 30000)); ok(countsAsPlay(15000, 30000)); });
test('threshold: unknown length falls back to 30 s', () => { eq(thresholdMs(0), 30000); ok(!countsAsPlay(29000, 0)); ok(countsAsPlay(30000, 0)); });
test('threshold: just under / at the line', () => { ok(!countsAsPlay(29999, 200000)); ok(countsAsPlay(30000, 200000)); });
test('finished: player said ended, or stopped within 5 s of the end', () => {
  ok(isFinished({ ended: true, positionMs: 0, durationMs: 0 }));
  ok(isFinished({ ended: false, positionMs: 196000, durationMs: 200000 }));
  ok(!isFinished({ ended: false, positionMs: 100000, durationMs: 200000 }));
});

/* ---- tracker ---- */
test('tracker: pauses do not count as listening time', () => {
  let t = 0; const k = createTracker(() => t);
  k.start(tr('x'));
  t = 10000; k.tick({ paused: false, position: 10000, duration: 200000 });
  t = 20000; k.tick({ paused: true, position: 20000, duration: 200000 });   // paused at 20 s
  t = 80000; k.tick({ paused: true, position: 20000, duration: 200000 });   // a minute paused
  t = 90000; k.tick({ paused: false, position: 20000, duration: 200000 });
  t = 95000; const p = k.stop({ paused: false, position: 25000, duration: 200000 });
  eq(p.playedMs, 25000);
});
test('tracker: played time is capped at the song length', () => {
  let t = 0; const k = createTracker(() => t);
  k.start(tr('x', { duration: 30000 }));
  t = 600000; const p = k.stop({ paused: false, position: 30000, duration: 30000 }, true);
  eq(p.playedMs, 30000); eq(p.ended, true);
});

/* ---- history ---- */
test('history: short skips are not recorded, counted plays update the song totals', () => {
  const s = memStore(); const h = createHistory(s, () => 1);
  eq(h.record({ track: tr('a'), start: 1000, playedMs: 500, positionMs: 500, durationMs: 200000 }), null);
  eq(h.record({ track: tr('a'), start: 2000, playedMs: 10000, positionMs: 10000, durationMs: 200000 }), { counted: false, finished: false });
  eq(h.songs['spotify:a'], undefined);
  eq(h.record({ track: tr('a'), start: 3000, playedMs: 200000, positionMs: 200000, durationMs: 200000, ended: true }), { counted: true, finished: true });
  eq(h.songs['spotify:a'].n, 1); eq(h.songs['spotify:a'].al, 'spotify:A1');
  eq(h.log.length, 2);
  ok(JSON.parse(s.m['crate.history']).log.length === 2, 'saved to storage');
});
test('history: a playlist song with no album in the library still counts', () => {
  const h = createHistory(memStore());
  h.record({ track: { provider: 'youtube', id: 'v1', duration: 180000 }, start: 5, playedMs: 60000, positionMs: 60000, durationMs: 180000 });
  eq(h.songs['youtube:v1'].n, 1);
});
test('history: the play log stays bounded', () => {
  const h = createHistory(memStore());
  for (let i = 0; i < MAX_LOG + 25; i++) h.record({ track: tr('a'), start: i * 1000, playedMs: 40000, positionMs: 40000, durationMs: 200000 });
  eq(h.log.length, MAX_LOG); eq(h.songs['spotify:a'].n, MAX_LOG + 25);
});

/* ---- album completeness ---- */
test('completeness: all tracks present = complete', () => { ok(isComplete(album(12, 12))); });
test('completeness: a missing track = not complete, and not in the library', () => {
  ok(!isComplete(album(11, 12)));
  eq(libraryAlbums([album(11, 12)]).length, 0);
});
test('completeness: duplicate tracks do not make up for a missing one', () => {
  const a = album(11, 12); a.tracks.push(a.tracks[0]); ok(!isComplete(a));
});
test('completeness: adding refuses an album the service did not fully return', () => {
  const r = albumEntry({ ...album(9, 10) }); eq(r.ok, false); eq(r.got, 9); eq(r.total, 10);
  const r2 = albumEntry({ ...album(10, 10) }); eq(r2.ok, true); eq(r2.entry.tracks.length, 10);
  eq(albumEntry({ ...album(10, null) }).ok, false);
});
test('completeness: albums saved before counts existed still show', () => { ok(isComplete(album(5, undefined, { count: undefined }))); });

/* ---- removing a track from a complete album ---- */
test('removing a track keeps the whole album showing; the track stays hidden; undo restores it', () => {
  const a = album(10, 10), hidden = { albums: [], tracks: {} };
  const undo = hideTrack(hidden.tracks, 'spotify:A1', a.tracks[3]);
  eq(libraryAlbums([a], hidden.albums).length, 1, 'album still in library');
  const vis = visibleTracks(a.tracks, hidden.tracks, 'spotify:A1');
  eq(vis.length, 9); ok(!vis.some(t => t.id === 't3'), 'removed track hidden');
  ok(isComplete(a), 'album still counts as complete');
  undo();
  eq(visibleTracks(a.tracks, hidden.tracks, 'spotify:A1').length, 10);
});
test('removing a track does not change history or album progress', () => {
  const a = album(4, 4), hidden = { tracks: {} }, h = createHistory(memStore());
  h.record({ track: a.tracks[1], start: 10, playedMs: 60000, positionMs: 60000, durationMs: 200000 });
  const before = JSON.stringify(h.songs);
  hideTrack(hidden.tracks, 'spotify:A1', a.tracks[1]);
  eq(JSON.stringify(h.songs), before);
  eq(albumProgress({ ...a, id: 'spotify:A1' }, h.songs).played, 1);
});
test('Restore everything (clearing the removal lists) brings removed album tracks back', () => {
  const a = album(3, 3); let hidden = { playlists: [], albums: [], likes: [], tracks: {} };
  hideTrack(hidden.tracks, 'spotify:A1', a.tracks[0]);
  hidden = { playlists: [], albums: [], likes: [], tracks: {} };       // what restoreHidden('all') does
  eq(visibleTracks(a.tracks, hidden.tracks, 'spotify:A1').length, 3);
});

/* ---- album history views ---- */
test('album progress: distinct tracks played out of the total; repeats count once', () => {
  const a = { ...album(10, 10), id: 'spotify:A1' }, h = createHistory(memStore());
  for (const i of [0, 0, 0, 4]) h.record({ track: a.tracks[i], start: 100 + i, playedMs: 40000, positionMs: 40000, durationMs: 200000 });
  eq(albumProgress(a, h.songs), { played: 2, total: 10, last: 104 });
});
test('albums you have listened to: only played albums, most recent first', () => {
  const mk = id => ({ provider: 'spotify', id, count: 2, tracks: [tr(`${id}a`, { albumId: id }), tr(`${id}b`, { albumId: id })] });
  const A = { ...mk('A'), id: 'spotify:A' }, B = { ...mk('B'), id: 'spotify:B' }, C = { ...mk('C'), id: 'spotify:C' };
  const h = createHistory(memStore());
  h.record({ track: A.tracks[0], start: 100, playedMs: 40000, positionMs: 0, durationMs: 200000 });
  h.record({ track: C.tracks[1], start: 300, playedMs: 40000, positionMs: 0, durationMs: 200000 });
  eq(listenedAlbums([A, B, C], h.songs).map(a => a.id), ['spotify:C', 'spotify:A']);
});

export async function run(log = console.log) {
  let failed = 0;
  for (const t of tests) {
    try { await t.fn(); log(`ok   ${t.name}`); }
    catch (e) { failed++; log(`FAIL ${t.name}\n     ${e.message}`); }
  }
  log(`\n${tests.length - failed}/${tests.length} passed`);
  return failed;
}
