// Unit tests for the library cleanup tool. Run: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { sameRecording, findDuplicates, titleParts, trackKey } from '../www/js/cleanup/match.js';
import { createCleanup } from '../www/js/cleanup/engine.js';
import { readTags, writeTags, restoreTags, planTagFix } from '../www/js/cleanup/tags.js';

/* ---------------- helpers ---------------- */
const sp = (id, title, artist, ms, extra = {}) => ({ provider: 'spotify', id, title, artist, artists: artist.split(', ').map(name => ({ name })), duration: ms, ...extra });
const yt = (id, title, channel, ms) => ({ provider: 'youtube', id, title, artist: channel, duration: ms });
const ap = (id, title, artist, ms) => ({ provider: 'apple', id, title, artist, artists: [{ name: artist }], duration: 30000, trackMs: ms });
const lo = (id, title, artist, ms, extra = {}) => ({ provider: 'local', id, title, artist, artists: [{ name: artist }], duration: ms, ...extra });
const memStore = () => { let v = null; return { load: () => (v ? JSON.parse(JSON.stringify(v)) : null), save: s => { v = JSON.parse(JSON.stringify(s)); }, get: () => v }; };

/* ---------------- duplicate matching ---------------- */
test('same song across services is merged', () => {
  const a = sp('s1', 'Mr. Brightside', 'The Killers', 222075);
  assert.equal(sameRecording(a, ap('a1', 'Mr. Brightside', 'The Killers', 222200)), 'match');
  assert.equal(sameRecording(a, lo('f1', 'Mr Brightside', 'Killers', 223000)), 'match');
  assert.equal(sameRecording(a, yt('y1', 'The Killers - Mr. Brightside (Official Audio)', 'TheKillersVEVO', 221500)), 'match');
  assert.equal(sameRecording(a, sp('s2', 'Mr. Brightside', 'The Killers', 222075)), 'match');   // same service twice
  assert.equal(sameRecording(sp('s3', 'Song (feat. Guest)', 'Main, Guest', 200000), lo('f3', 'Song', 'Main', 201000)), 'match');
  assert.equal(sameRecording(sp('s4', 'Héroes', 'Bowie', 200000), lo('f4', 'heroes', 'bowie', 200500)), 'match');
});

test('ISRC is a strong id', () => {
  const a = sp('s1', 'Song', 'A', 200000, { isrc: 'USABC1234567' });
  assert.equal(sameRecording(a, sp('s2', 'Song - Single Version', 'A', 200400, { isrc: 'USABC1234567' })), 'isrc');
  assert.equal(sameRecording(a, lo('f', 'Totally different name', 'B', 0, { isrc: 'us-abc-12-34567' })), 'isrc');
  // different ISRCs are never merged, even with the same name and length
  assert.equal(sameRecording(a, sp('s3', 'Song', 'A', 200000, { isrc: 'USABC7654321' })), null);
  // same ISRC but very different length: one is mislabelled, don't merge
  assert.equal(sameRecording(a, lo('f2', 'Song', 'A', 260000, { isrc: 'USABC1234567' })), null);
});

test('different versions are not merged', () => {
  const studio = sp('s1', 'Song', 'Band', 200000);
  for (const t of [
    sp('s2', 'Song - Live', 'Band', 200500),
    sp('s3', 'Song - Remix', 'Band', 200000),
    sp('s4', 'Song (Acoustic)', 'Band', 199000),
    sp('s5', 'Song - Radio Edit', 'Band', 200000),
    yt('y1', 'Band - Song (Live at Wembley)', 'Band', 200000),
    lo('f1', 'Song [Extended Mix]', 'Band', 200000),
    sp('s6', 'Song (Instrumental)', 'Band', 200000),
    sp('s7', 'Song - Sped Up', 'Band', 200000),
    sp('s8', "Song (Taylor's Version)", 'Band', 200000),
  ]) assert.equal(sameRecording(studio, t), null, t.title);
  // remaster with a different length
  assert.equal(sameRecording(studio, sp('r1', 'Song - 2011 Remaster', 'Band', 206000)), null);
  // remaster with the same length is the same recording
  assert.equal(sameRecording(studio, sp('r2', 'Song - 2011 Remaster', 'Band', 200900)), 'match');
  // both live: same versions, still merged when lengths agree
  assert.equal(sameRecording(sp('l1', 'Song - Live', 'Band', 300000), lo('l2', 'Song (Live)', 'Band', 301000)), 'match');
});

test('unsure means no merge', () => {
  const a = sp('s1', 'Song', 'Band', 200000);
  assert.equal(sameRecording(a, lo('f1', 'Song', 'Band', 0)), null, 'unknown length');
  assert.equal(sameRecording(a, ap('a1', 'Song', 'Band', 0)), null, 'apple preview without full length');
  assert.equal(sameRecording(a, sp('s2', 'Song', 'Band', 203500)), null, 'more than 2 s apart');
  assert.equal(sameRecording(a, sp('s3', 'Song', 'Other Band', 200000)), null, 'different artist');
  assert.equal(sameRecording(a, lo('f2', 'Song', 'Local file', 200000)), null, 'placeholder artist');
  assert.equal(sameRecording(a, sp('s4', 'Song (Part 2)', 'Band', 200000)), null, 'unknown bracket words');
  assert.equal(sameRecording(a, yt('y1', 'Song', 'Some Label Records', 200000)), null, 'YouTube channel is not the artist');
});

test('title parts', () => {
  assert.deepEqual(titleParts({ title: 'Song (feat. X) [Official Video]' }).versions, []);
  assert.deepEqual(titleParts({ title: 'Song - Live at the BBC' }).versions, ['live']);
  assert.equal(titleParts({ title: 'Live Forever' }).base, 'live forever');
  assert.deepEqual(titleParts({ title: 'Live Forever' }).versions, []);
});

test('findDuplicates groups only when every member matches', () => {
  const a = sp('s1', 'Song', 'Band', 200000), b = lo('f1', 'Song', 'Band', 201800), c = yt('y1', 'Band - Song', 'Band', 203500);
  // a~b, b~c (1.7 s) but a≁c (3.5 s): c must not be chained in
  const { joins } = findDuplicates([a, b, c]);
  assert.equal(joins.length, 1);
  assert.deepEqual(joins[0].tracks.map(trackKey).sort(), [trackKey(a), trackKey(b)].sort());
});

/* ---------------- merged song keeps history and playlist membership ---------------- */
test('merged song keeps playlist membership and likes, plays the best source, undo splits it', () => {
  const store = memStore();
  const c = createCleanup(store);
  const spot = sp('s1', 'Song', 'Band', 200000), file = lo('f1', 'Song', 'Band', 200500), prev = ap('a1', 'Song', 'Band', 200100);
  const other = sp('s9', 'Other', 'Band', 180000);
  const playlist = [spot, other, prev];          // a playlist holding two sources of the same song
  const liked = [file];
  const run = c.newRun();
  const made = c.mergeDuplicates([...playlist, ...liked], run.id);
  c.finishRun(run, made, []);
  assert.equal(c.members('spotify:s1').length, 3);
  // shown once, in the place of its first appearance; the other song stays
  const shown = c.dedupe(playlist);
  assert.deepEqual(shown.map(t => t.id), ['s1', 's9']);
  assert.ok(shown[0].group);
  // the liked file and the playlist song are one song
  assert.equal(c.canonical('local:f1'), c.canonical('spotify:s1'));
  // play order: own file, then Spotify, preview last; a preview never beats a full song
  assert.deepEqual(c.playOrder(spot, () => true).map(t => t.provider), ['local', 'spotify', 'apple']);
  assert.deepEqual(c.playOrder(spot, t => t.provider !== 'local').map(t => t.provider), ['spotify', 'apple']);
  // survives a reload
  const again = createCleanup(store);
  assert.equal(again.dedupe(playlist).length, 2);
  // undo splits it back apart, and it isn't merged again on the next run
  return again.undoRun(again.lastRun().id, null, () => null).then(problems => {
    assert.deepEqual(problems, []);
    assert.deepEqual(again.dedupe(playlist).map(t => t.id), ['s1', 's9', 'a1']);
    assert.equal(again.mergeDuplicates([...playlist, ...liked], 'r-next').length, 0);
  });
});

test('history counts follow the merged song, never lost or double counted', () => {
  const c = createCleanup(memStore());
  c.mergeDuplicates([sp('s1', 'Song', 'Band', 200000), lo('f1', 'Song', 'Band', 200500), sp('s2', 'Else', 'X', 100000)], 'r1');
  const counts = { 'spotify:s1': 5, 'local:f1': 3, 'spotify:s2': 2 };
  const folded = c.foldCounts(counts);
  const total = o => Object.values(o).reduce((a, b) => a + b, 0);
  assert.equal(total(folded), total(counts));
  assert.equal(folded[c.canonical('spotify:s1')], 8);
  assert.equal(folded['spotify:s2'], 2);
  assert.equal(Object.keys(folded).length, 2);
});

test('a new source joins an existing merge and can be undone on its own', () => {
  const c = createCleanup(memStore());
  const a = sp('s1', 'Song', 'Band', 200000), b = lo('f1', 'Song', 'Band', 200500), d = yt('y1', 'Band - Song (Official Audio)', 'Band', 199500);
  c.mergeDuplicates([a, b], 'r1');
  const [link] = c.mergeDuplicates([a, b, d], 'r2');
  assert.equal(c.members('spotify:s1').length, 3);
  c.undoLink(link.id);
  assert.equal(c.members('spotify:s1').length, 2);
  assert.equal(c.groupOf('youtube:y1'), null);
});

/* ---------------- tag files ---------------- */
const rnd = (n, seed = 7) => { const b = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 24; } return b; };
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
const s2b = s => Uint8Array.from(Buffer.from(s, 'latin1'));
const be = n => Uint8Array.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const le = n => Uint8Array.from([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
const ss = n => Uint8Array.from([(n >>> 21) & 127, (n >>> 14) & 127, (n >>> 7) & 127, n & 127]);
const box = (t, ...p) => { const body = cat(...p); return cat(be(body.length + 8), s2b(t), body); };

function mp3(withTag) {
  const audio = cat(Uint8Array.from([0xff, 0xfb, 0x90, 0x64]), rnd(5000));
  if (!withTag) return audio;
  const fr = (id, data) => cat(s2b(id), ss(data.length), Uint8Array.from([0, 0]), data);
  const frames = cat(
    fr('TIT2', cat(Uint8Array.from([3]), Buffer.from('mr brightside'))),
    fr('TXXX', cat(Uint8Array.from([3]), Buffer.from('MOOD\0happy'))),
    fr('TYER', cat(Uint8Array.from([0]), Buffer.from('2004'))),
  );
  return cat(s2b('ID3'), Uint8Array.from([4, 0, 0]), ss(frames.length + 100), frames, new Uint8Array(100), audio);
}
function flac() {
  const vc = (() => {
    const v = Buffer.from('ref'), e = [Buffer.from('ARTIST=The Killers'), Buffer.from('COMMENT=keep me')];
    return cat(le(v.length), v, le(e.length), ...e.flatMap(x => [le(x.length), x]));
  })();
  const blk = (type, d, last) => cat(Uint8Array.from([(last ? 0x80 : 0) | type, d.length >> 16, (d.length >> 8) & 255, d.length & 255]), d);
  return cat(s2b('fLaC'), blk(0, rnd(34, 3)), blk(4, vc), blk(1, new Uint8Array(64), true), cat(Uint8Array.from([0xff, 0xf8]), rnd(6000, 9)));
}
// M4A with moov before mdat; the chunk offsets point at marked audio chunks.
function m4a(withMeta) {
  const chunks = [s2b('CHUNK-ONE'), s2b('CHUNK-TWO'), s2b('CHUNK-THREE')];
  const build = offsets => {
    const stco = box('stco', Uint8Array.from([0, 0, 0, 0]), be(offsets.length), ...offsets.map(be));
    const trak = box('trak', box('mdia', box('minf', box('stbl', stco))));
    const udta = withMeta ? box('udta', box('meta', Uint8Array.from([0, 0, 0, 0]),
      box('hdlr', new Uint8Array(8), s2b('mdirappl'), new Uint8Array(9)),
      box('ilst', box('\xa9nam', box('data', Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 0]), Buffer.from('mr brightside'))),
        box('\xa9cmt', box('data', Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 0]), Buffer.from('keep me')))))) : new Uint8Array(0);
    return box('moov', box('mvhd', new Uint8Array(100)), trak, udta);
  };
  const ftyp = box('ftyp', s2b('M4A '), be(0), s2b('isomM4A '));
  let moov = build([0, 0, 0]);
  const mdatStart = ftyp.length + moov.length + 8;
  const offs = []; let p = mdatStart;
  for (const c of chunks) { offs.push(p); p += c.length + 100; }
  moov = build(offs);
  const mdat = box('mdat', ...chunks.flatMap(c => [c, rnd(100, c.length)]));
  return { bytes: cat(ftyp, moov, mdat), chunks };
}
function chunkOffsets(b) {
  // find stco and read its entries
  for (let i = 0; i < b.length - 4; i++) if (b[i] === 0x73 && b[i + 1] === 0x74 && b[i + 2] === 0x63 && b[i + 3] === 0x6f) {
    const n = (b[i + 8] << 24) | (b[i + 9] << 16) | (b[i + 10] << 8) | b[i + 11];
    return Array.from({ length: n }, (_, k) => ((b[i + 12 + k * 4] << 24) | (b[i + 13 + k * 4] << 16) | (b[i + 14 + k * 4] << 8) | b[i + 15 + k * 4]) >>> 0);
  }
  return [];
}
const pic = { mime: 'image/jpeg', data: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]) };
const change = { title: 'Mr. Brightside', artist: 'The Killers', album: 'Hot Fuss', albumArtist: 'The Killers', trackNo: '2', year: '2004', picture: pic };
const audioOf = (b, start) => Buffer.from(b.subarray(start)).toString('hex');

for (const [name, make] of [['MP3 without tags', () => mp3(false)], ['MP3 with ID3v2.4', () => mp3(true)], ['FLAC', flac]]) {
  test(`tag write, backup and restore: ${name}`, () => {
    const orig = make();
    const before = readTags(orig);
    const { bytes, backup } = writeTags(orig, change);
    const after = readTags(bytes);
    assert.equal(after.tags.title, 'Mr. Brightside');
    assert.equal(after.tags.artist, 'The Killers');
    assert.equal(after.tags.album, 'Hot Fuss');
    assert.equal(after.tags.albumArtist, 'The Killers');
    assert.equal(after.tags.trackNo, '2');
    assert.equal(after.tags.year, '2004');
    assert.equal(after.hasPicture, true);
    // audio untouched
    assert.equal(audioOf(bytes, after.audioStart), audioOf(orig, before.audioStart));
    // tags Crate doesn't know are kept
    if (name.includes('2.4')) assert.ok(Buffer.from(bytes).includes(Buffer.from('MOOD\0happy')));
    if (name === 'FLAC') assert.ok(Buffer.from(bytes).includes(Buffer.from('COMMENT=keep me')));
    // restore gives back the original file exactly
    const restored = restoreTags(bytes, structuredClone(backup));
    assert.deepEqual(Buffer.from(restored), Buffer.from(orig));
    // refuses when the audio changed
    const tampered = bytes.slice(); tampered[tampered.length - 10] ^= 0xff;
    assert.throws(() => restoreTags(tampered, backup), /audio changed/);
  });
}

for (const withMeta of [false, true]) test(`tag write, backup and restore: M4A ${withMeta ? 'with' : 'without'} existing tags (moov before audio)`, () => {
  const { bytes: orig, chunks } = m4a(withMeta);
  const pointAt = b => chunkOffsets(b).map((o, i) => Buffer.from(b.subarray(o, o + chunks[i].length)).toString('latin1'));
  assert.deepEqual(pointAt(orig), ['CHUNK-ONE', 'CHUNK-TWO', 'CHUNK-THREE']);
  if (withMeta) assert.equal(readTags(orig).tags.title, 'mr brightside');
  const { bytes, backup } = writeTags(orig, change);
  const t = readTags(bytes);
  assert.equal(t.format, 'm4a');
  assert.deepEqual(t.tags, { title: 'Mr. Brightside', artist: 'The Killers', album: 'Hot Fuss', albumArtist: 'The Killers', trackNo: '2', year: '2004' });
  assert.equal(t.hasPicture, true);
  // the moov grew, so chunk offsets moved with the audio
  assert.ok(bytes.length > orig.length);
  assert.deepEqual(pointAt(bytes), ['CHUNK-ONE', 'CHUNK-TWO', 'CHUNK-THREE']);
  if (withMeta) assert.ok(Buffer.from(bytes).includes(Buffer.from('keep me')));
  const restored = restoreTags(bytes, structuredClone(backup));
  assert.deepEqual(Buffer.from(restored), Buffer.from(orig));
});

test('tag plan: fill missing, fix spelling, never overwrite real differences', () => {
  const catalog = { provider: 'spotify', title: 'Mr. Brightside', artist: 'The Killers', album: 'Hot Fuss', albumArtist: 'The Killers', trackNo: 2, year: '2004', art: 'https://i.scdn.co/x' };
  const p1 = planTagFix({ tags: { title: 'mr brightside', artist: 'Unknown Artist' }, hasPicture: false }, catalog);
  assert.deepEqual(p1.fields.sort(), ['album', 'albumArtist', 'artist', 'cover', 'title', 'trackNo', 'year'].sort());
  // a different album: keep it, and don't take track number, year or cover from another release
  const p2 = planTagFix({ tags: { title: 'Mr. Brightside', artist: 'The Killers', album: 'Greatest Hits' }, hasPicture: false }, catalog);
  assert.deepEqual(p2.fields, []);
  // existing year and track number are kept
  const p3 = planTagFix({ tags: { title: 'Mr. Brightside', artist: 'The Killers', album: 'Hot Fuss', trackNo: '7', year: '2003', albumArtist: 'X' }, hasPicture: true }, catalog);
  assert.deepEqual(p3.fields, []);
});

test('tags are fixed from the merged catalog source, backed up first, and restored', async () => {
  const files = new Map([['local:f1', mp3(true)]]);
  const backups = new Map();
  const order = [];
  const io = {
    canWrite: () => true,
    read: async t => files.get(trackKey(t)),
    write: async (t, b) => { order.push('write'); files.set(trackKey(t), b); },
    fetchArt: async () => pic,
    backups: { put: async (k, v) => { order.push('backup'); backups.set(k, structuredClone(v)); }, get: async k => backups.get(k), del: async k => backups.delete(k) },
  };
  const original = files.get('local:f1');
  const file = lo('f1', 'mr brightside', 'The Killers', 222500, { fileName: '01 mr brightside.mp3' });
  const spot = sp('s1', 'Mr. Brightside', 'The Killers', 222075, { album: 'Hot Fuss', albumArtist: 'The Killers', trackNo: 2, year: '2004', art: 'https://i.scdn.co/x' });
  const c = createCleanup(memStore());
  const run = c.newRun();
  c.mergeDuplicates([file, spot], run.id);
  const edits = await c.fixTags([file], io, run.id);
  c.finishRun(run, [], edits);
  assert.equal(edits.length, 1);
  assert.deepEqual(order, ['backup', 'write']);
  const now = readTags(files.get('local:f1'));
  assert.equal(now.tags.title, 'Mr. Brightside');
  assert.equal(now.tags.album, 'Hot Fuss');
  assert.equal(now.tags.year, '2004');           // already there: kept
  assert.equal(now.hasPicture, true);
  // running again changes nothing
  assert.equal((await c.fixTags([file], io, 'r2')).length, 0);
  // Undo writes the original tags back, and the file is left alone afterwards
  const problems = await c.undoRun(run.id, io, k => (k === 'local:f1' ? file : null));
  assert.deepEqual(problems, []);
  assert.deepEqual(Buffer.from(files.get('local:f1')), Buffer.from(original));
  assert.equal((await c.fixTags([file], io, 'r3')).length, 0);
});

test('files Crate cannot write are skipped and logged', async () => {
  const c = createCleanup(memStore());
  const file = lo('f1', 'Song', 'Band', 200000, { fileName: 'song.mp3' });
  c.mergeDuplicates([file, sp('s1', 'Song', 'Band', 200000, { album: 'A' })], 'r1');
  const io = { canWrite: () => false, whyNot: () => 'added through the file picker', read: async () => { throw new Error('no'); }, write: async () => { throw new Error('no'); }, backups: {} };
  assert.equal((await c.fixTags([file], io, 'r1')).length, 0);
  assert.deepEqual(c.skippedFiles().map(s => s.reason), ['added through the file picker']);
});

/* ---------------- albums page completeness (the rule from albums.js, reused) ---------------- */
import { libraryAlbums, isComplete } from '../www/js/albums.js';
import { albumIndex, albumProgress } from '../www/js/history.js';

test('albums page: only full albums, and merging never changes that', () => {
  const tracks = Array.from({ length: 3 }, (_, i) => sp(`t${i}`, `Track ${i}`, 'Band', 200000 + i * 10000, { albumId: 'A1', album: 'Record' }));
  const full = { provider: 'spotify', id: 'A1', title: 'Record', count: 3, tracks };
  const partial = { provider: 'spotify', id: 'A2', title: 'Half', count: 3, tracks: tracks.slice(0, 2) };
  assert.deepEqual(libraryAlbums([full, partial]).map(a => a.id), ['A1']);
  // merge one album track with your own file and a YouTube copy
  const c = createCleanup(memStore());
  c.mergeDuplicates([...tracks, lo('f1', 'Track 1', 'Band', 210500), yt('y1', 'Band - Track 1', 'Band', 209800)], 'r1');
  assert.equal(c.members('spotify:t1').length, 3);
  // the album is still complete, still listed, and still shows all its songs, the album's own copy first
  assert.ok(isComplete(full));
  assert.deepEqual(libraryAlbums([full, partial]).map(a => a.id), ['A1']);
  assert.deepEqual(c.dedupe(full.tracks).map(t => t.id), ['t0', 't1', 't2']);
  // songs merged elsewhere never turn a partial album into a full one
  assert.deepEqual(libraryAlbums([{ ...partial, tracks: c.dedupe([...partial.tracks, lo('f1', 'Track 1', 'Band', 210500)]) }]).map(a => a.id), []);
});

test('album progress counts a play of any source of a merged song, once', () => {
  const tracks = Array.from({ length: 3 }, (_, i) => sp(`t${i}`, `Track ${i}`, 'Band', 200000 + i * 10000, { albumId: 'A1' }));
  const album = { id: 'spotify:A1', tracks, count: 3 };
  const c = createCleanup(memStore());
  c.mergeDuplicates([...tracks, lo('f1', 'Track 1', 'Band', 210500), sp('s9', 'Track 1', 'Band', 210000, { albumId: 'SINGLE' })], 'r1');
  // played the local file twice and the album's own copy once; another album's copy of the song too
  const songs = { 'local:f1': { n: 2, first: 1, last: 5 }, 'spotify:t1': { n: 1, first: 3, last: 3, al: 'spotify:A1' }, 'spotify:s9': { n: 1, first: 4, last: 4, al: 'spotify:SINGLE' } };
  const folded = c.foldSongs(songs);
  const p = albumProgress(album, folded, albumIndex(folded));
  assert.equal(p.played, 1);                   // one song of the album, not three
  assert.equal(p.last, 5);
  assert.equal(folded['spotify:t1'].n, 4);     // every play of the song, counted once each
  assert.equal(folded['spotify:s9'].al, 'spotify:SINGLE');
  assert.equal(albumProgress({ id: 'spotify:SINGLE', tracks: [], count: 1 }, folded, albumIndex(folded)).played, 1);
  // the stored history itself is untouched
  assert.equal(songs['spotify:t1'].n, 1);
});
