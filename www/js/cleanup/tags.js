// Reading and writing tags of MP3 (ID3v2.3 / 2.4), FLAC (Vorbis comments + PICTURE) and M4A (iTunes ilst)
// in plain JavaScript, so it works the same in every Crate app (Android WebView, Electron, Tauri, browsers).
//
// Only the tag area is rebuilt; the audio is copied byte for byte. Tags Crate doesn't know are kept.
// writeTags() returns a backup of the original tag area, and restoreTags() puts it back exactly,
// after checking the audio is still the same.
import { norm } from './match.js';

const enc = new TextEncoder();
const utf8 = new TextDecoder('utf-8');
const latin1 = b => { let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return s; };
const ascii = (b, i, n) => latin1(b.subarray(i, i + n));
const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const u32le = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const u24 = (b, i) => (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
const syncsafe = (b, i) => ((b[i] & 0x7f) << 21) | ((b[i + 1] & 0x7f) << 14) | ((b[i + 2] & 0x7f) << 7) | (b[i + 3] & 0x7f);
const be32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = n => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const ss32 = n => [(n >>> 21) & 127, (n >>> 14) & 127, (n >>> 7) & 127, n & 127];
const bytesOf = s => Uint8Array.from(s, c => c.charCodeAt(0) & 255);
function concat(parts) {
  const arrs = parts.map(p => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
}

// Fingerprint of the audio part (length + FNV-1a of its first and last 64 KB): restore refuses to write old
// tags onto a file whose audio changed since the backup.
function audioSig(b, start, end) {
  let h = 0x811c9dc5;
  const mix = (from, to) => { for (let i = from; i < to; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193) >>> 0; } };
  const W = 65536;
  mix(start, Math.min(end, start + W));
  mix(Math.max(start + W, end - W), end);
  return `${end - start}:${h.toString(16)}`;
}

export const FIELDS = ['title', 'artist', 'album', 'albumArtist', 'trackNo', 'year'];

export function detectFormat(b) {
  if (b.length >= 4 && ascii(b, 0, 3) === 'ID3') {
    const end = 10 + syncsafe(b, 6) + (b[5] & 0x10 ? 10 : 0);
    if (ascii(b, end, 4) === 'fLaC') return 'flac';
    return 'mp3';
  }
  if (ascii(b, 0, 4) === 'fLaC') return 'flac';
  if (ascii(b, 4, 4) === 'ftyp') return 'm4a';
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'mp3';
  return null;
}

/* ================= MP3: ID3v2 ================= */
function parseId3(b) {
  if (b.length < 10 || ascii(b, 0, 3) !== 'ID3') return { end: 0, major: 0, frames: [], ok: true };
  const major = b[3], flags = b[5], size = syncsafe(b, 6);
  const end = 10 + size + (flags & 0x10 ? 10 : 0);
  if (end > b.length) throw new Error('damaged ID3 tag');
  if ((major !== 3 && major !== 4) || flags & 0xc0) return { end, major, frames: [], ok: false };
  const frames = [];
  let p = 10;
  while (p + 10 <= 10 + size) {
    const id = ascii(b, p, 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;            // padding
    const fsize = major === 4 ? syncsafe(b, p + 4) : u32(b, p + 4);
    if (p + 10 + fsize > 10 + size) throw new Error('damaged ID3 frame');
    const f1 = b[p + 9];
    const plain = major === 4 ? !(f1 & 0x0f) : !(f1 & 0xc0);
    frames.push({ id, raw: b.subarray(p, p + 10 + fsize), data: b.subarray(p + 10, p + 10 + fsize), plain });
    p += 10 + fsize;
  }
  return { end, major, frames, ok: true };
}
function id3Text(data) {
  if (!data.length) return '';
  const e = data[0], body = data.subarray(1);
  let s;
  if (e === 0) s = latin1(body);
  else if (e === 3) s = utf8.decode(body);
  else if (e === 1 || e === 2) {
    let le = e === 1, o = 0;
    if (body[0] === 0xff && body[1] === 0xfe) { le = true; o = 2; } else if (body[0] === 0xfe && body[1] === 0xff) { le = false; o = 2; }
    s = '';
    for (let i = o; i + 1 < body.length; i += 2) {
      const c = le ? body[i] | (body[i + 1] << 8) : (body[i] << 8) | body[i + 1];
      if (c === 0xfeff) continue;
      s += String.fromCharCode(c);
    }
  } else return '';
  return s.split('\0').map(x => x.trim()).filter(Boolean).join(', ');
}
const ID3_MAP = { TIT2: 'title', TPE1: 'artist', TALB: 'album', TPE2: 'albumArtist', TRCK: 'trackNo', TYER: 'year', TDRC: 'year', TSRC: 'isrc' };
function readMp3(b) {
  const tag = parseId3(b), tags = {};
  let hasPicture = false;
  for (const f of tag.frames) {
    if (f.id === 'APIC') hasPicture = true;
    const k = ID3_MAP[f.id];
    if (k && f.plain && !tags[k]) tags[k] = id3Text(f.data);
  }
  if (tags.year) tags.year = tags.year.slice(0, 4);
  return { format: 'mp3', tags, hasPicture, writable: tag.ok, audioStart: tag.end };
}
function id3Frame(id, data, major) {
  return concat([bytesOf(id), major === 4 ? ss32(data.length) : be32(data.length), [0, 0], data]);
}
function id3TextFrame(id, value, major) {
  if (major === 4) return id3Frame(id, concat([[3], enc.encode(value)]), 4);
  const u = []; for (const ch of String(value)) { const c = ch.charCodeAt(0); u.push(c & 255, c >> 8); if (ch.length > 1) { const d = ch.charCodeAt(1); u.push(d & 255, d >> 8); } }
  return id3Frame(id, concat([[1, 0xff, 0xfe], u]), 3);
}
const PAD = 2048;
function writeMp3(b, change) {
  const tag = parseId3(b);
  if (!tag.ok) throw new Error(`ID3v2.${tag.major} tags with this layout can't be edited`);
  const major = tag.major || 3;
  const ids = { title: 'TIT2', artist: 'TPE1', album: 'TALB', albumArtist: 'TPE2', trackNo: 'TRCK', year: major === 4 ? 'TDRC' : 'TYER' };
  const replace = new Set(FIELDS.filter(k => change[k] != null).map(k => ids[k]));
  if (change.year != null) replace.add('TYER').add('TDRC');
  const frames = tag.frames.filter(f => !replace.has(f.id)).map(f => f.raw);
  for (const k of FIELDS) if (change[k] != null) frames.push(id3TextFrame(ids[k], String(change[k]), major));
  if (change.picture) {
    const p = change.picture;
    frames.push(id3Frame('APIC', concat([[0], bytesOf(p.mime || 'image/jpeg'), [0, 3, 0], p.data]), major));
  }
  const body = concat(frames);
  const size = body.length + PAD;
  if (size >= 1 << 28) throw new Error('tag too large');
  const head = concat([bytesOf('ID3'), [major, 0, 0], ss32(size)]);
  const out = concat([head, body, new Uint8Array(PAD), b.subarray(tag.end)]);
  return { bytes: out, backup: { format: 'mp3', region: b.slice(0, tag.end), audio: audioSig(b, tag.end, b.length) } };
}

/* ================= FLAC ================= */
function parseFlac(b) {
  let start = 0;
  if (ascii(b, 0, 3) === 'ID3') start = 10 + syncsafe(b, 6) + (b[5] & 0x10 ? 10 : 0);
  if (ascii(b, start, 4) !== 'fLaC') throw new Error('not a FLAC file');
  const blocks = [];
  let p = start + 4, last = false;
  while (!last) {
    if (p + 4 > b.length) throw new Error('damaged FLAC metadata');
    last = !!(b[p] & 0x80);
    const type = b[p] & 0x7f, len = u24(b, p + 1);
    if (p + 4 + len > b.length) throw new Error('damaged FLAC metadata');
    blocks.push({ type, data: b.subarray(p + 4, p + 4 + len) });
    p += 4 + len;
  }
  if (blocks[0]?.type !== 0) throw new Error('FLAC file without STREAMINFO');
  return { prefix: b.subarray(0, start), blocks, audioStart: p };
}
function parseVorbis(d) {
  let p = 0;
  const vlen = u32le(d, p); p += 4;
  const vendor = utf8.decode(d.subarray(p, p + vlen)); p += vlen;
  const n = u32le(d, p); p += 4;
  const list = [];
  for (let i = 0; i < n && p + 4 <= d.length; i++) {
    const len = u32le(d, p); p += 4;
    const s = utf8.decode(d.subarray(p, p + len)); p += len;
    const eq = s.indexOf('=');
    if (eq > 0) list.push([s.slice(0, eq), s.slice(eq + 1)]);
  }
  return { vendor, list };
}
const VORBIS = { title: ['TITLE'], artist: ['ARTIST'], album: ['ALBUM'], albumArtist: ['ALBUMARTIST', 'ALBUM ARTIST'], trackNo: ['TRACKNUMBER'], year: ['DATE', 'YEAR'], isrc: ['ISRC'] };
function readFlac(b) {
  const f = parseFlac(b), tags = {};
  const vc = f.blocks.find(x => x.type === 4);
  if (vc) {
    const { list } = parseVorbis(vc.data);
    for (const [k, keys] of Object.entries(VORBIS)) {
      const vals = list.filter(([n]) => keys.includes(n.toUpperCase())).map(([, v]) => v.trim()).filter(Boolean);
      if (vals.length) tags[k] = k === 'artist' ? vals.join(', ') : vals[0];
    }
    if (tags.year) tags.year = tags.year.slice(0, 4);
  }
  return { format: 'flac', tags, hasPicture: f.blocks.some(x => x.type === 6), writable: true, audioStart: f.audioStart };
}
function flacBlock(type, data, last) {
  if (data.length >= 1 << 24) throw new Error('FLAC metadata block too large');
  return concat([[(last ? 0x80 : 0) | type, (data.length >> 16) & 255, (data.length >> 8) & 255, data.length & 255], data]);
}
function writeFlac(b, change) {
  const f = parseFlac(b);
  const vc = f.blocks.find(x => x.type === 4);
  const { vendor, list } = vc ? parseVorbis(vc.data) : { vendor: 'Crate', list: [] };
  let entries = list;
  for (const k of FIELDS) if (change[k] != null) {
    entries = entries.filter(([n]) => !VORBIS[k].includes(n.toUpperCase()));
    entries.push([VORBIS[k][0], String(change[k])]);
  }
  const vd = concat([le32(enc.encode(vendor).length), enc.encode(vendor), le32(entries.length),
    ...entries.map(([n, v]) => { const s = enc.encode(`${n}=${v}`); return concat([le32(s.length), s]); })]);
  const out = [{ type: 0, data: f.blocks[0].data }];
  for (const x of f.blocks.slice(1)) if (x.type !== 4 && x.type !== 1) out.push(x);
  out.push({ type: 4, data: vd });
  if (change.picture) {
    const p = change.picture, mime = bytesOf(p.mime || 'image/jpeg');
    out.push({ type: 6, data: concat([be32(3), be32(mime.length), mime, be32(0), be32(0), be32(0), be32(0), be32(0), be32(p.data.length), p.data]) });
  }
  out.push({ type: 1, data: new Uint8Array(PAD) });
  const meta = concat(out.map((x, i) => flacBlock(x.type, x.data, i === out.length - 1)));
  const bytes = concat([f.prefix, bytesOf('fLaC'), meta, b.subarray(f.audioStart)]);
  return { bytes, backup: { format: 'flac', region: b.slice(0, f.audioStart), audio: audioSig(b, f.audioStart, b.length) } };
}

/* ================= M4A / MP4 ================= */
function boxes(b, start, end) {
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = u32(b, p), hdr = 8;
    const type = ascii(b, p + 4, 4);
    if (size === 1) { size = u32(b, p + 8) * 2 ** 32 + u32(b, p + 12); hdr = 16; }
    else if (size === 0) size = end - p;
    if (size < hdr || p + size > end) throw new Error(`damaged MP4 box ${JSON.stringify(type)}`);
    out.push({ type, start: p, size, hdr, end: p + size });
    p += size;
  }
  return out;
}
const kids = (b, box, skip = 0) => boxes(b, box.start + box.hdr + skip, box.end);
const box = (type, ...parts) => { const body = concat(parts); return concat([be32(body.length + 8), bytesOf(type), body]); };
function metaSkip(b, meta) { return ascii(b, meta.start + meta.hdr + 4, 4) === 'hdlr' ? 0 : 4; }   // QuickTime style meta has no version/flags
function mp4Layout(b) {
  const top = boxes(b, 0, b.length);
  if (top.some(x => x.type === 'moof')) throw new Error('fragmented MP4 files can\'t be edited');
  const moovs = top.filter(x => x.type === 'moov');
  if (moovs.length !== 1) throw new Error('MP4 file without one moov box');
  const moov = moovs[0];
  if (moov.hdr !== 8) throw new Error('MP4 file with a 64-bit moov box');
  const udta = kids(b, moov).find(x => x.type === 'udta') || null;
  const meta = udta ? kids(b, udta).find(x => x.type === 'meta') || null : null;
  const ilst = meta ? kids(b, meta, metaSkip(b, meta)).find(x => x.type === 'ilst') || null : null;
  return { top, moov, udta, meta, ilst, mdats: top.filter(x => x.type === 'mdat') };
}
const MP4 = { '\xa9nam': 'title', '\xa9ART': 'artist', '\xa9alb': 'album', aART: 'albumArtist', trkn: 'trackNo', '\xa9day': 'year' };
const MP4_IDS = Object.fromEntries(Object.entries(MP4).map(([a, b]) => [b, a]));
function readM4a(b) {
  const L = mp4Layout(b), tags = {};
  let hasPicture = false;
  if (L.ilst) for (const item of kids(b, L.ilst)) {
    if (item.type === 'covr') hasPicture = true;
    const k = MP4[item.type]; if (!k || tags[k]) continue;
    const data = kids(b, item).find(x => x.type === 'data'); if (!data) continue;
    const v = b.subarray(data.start + data.hdr + 8, data.end);
    if (k === 'trackNo') { const n = v.length >= 6 ? (v[2] << 8) | v[3] : 0, tot = v.length >= 6 ? (v[4] << 8) | v[5] : 0; if (n) tags.trackNo = tot ? `${n}/${tot}` : String(n); }
    else tags[k] = utf8.decode(v).trim();
  }
  if (tags.year) tags.year = tags.year.slice(0, 4);
  return { format: 'm4a', tags, hasPicture, writable: true };
}
// Rebuild moov with a new udta box (or none), fixing chunk offsets when moov sits before the audio.
function replaceUdta(b, newUdta) {
  const L = mp4Layout(b);
  const parts = [];
  let placed = false;
  for (const c of kids(b, L.moov)) {
    if (c.type === 'udta') { if (newUdta) parts.push(newUdta); placed = true; }
    else parts.push(b.subarray(c.start, c.end));
  }
  if (!placed && newUdta) parts.push(newUdta);
  const moov = box('moov', ...parts);
  const delta = moov.length - L.moov.size;
  if (delta && L.mdats.some(m => m.start > L.moov.start)) shiftOffsets(moov, delta, L.moov.start);
  return { bytes: concat([b.subarray(0, L.moov.start), moov, b.subarray(L.moov.end)]), layout: L };
}
function shiftOffsets(moov, delta, after) {
  const walk = (start, end) => {
    for (const c of boxes(moov, start, end)) {
      if (['trak', 'mdia', 'minf', 'stbl'].includes(c.type)) walk(c.start + c.hdr, c.end);
      else if (c.type === 'stco' || c.type === 'co64') {
        const p0 = c.start + c.hdr + 4, n = u32(moov, p0);
        const w = c.type === 'stco' ? 4 : 8;
        if (p0 + 4 + n * w > c.end) throw new Error('damaged chunk offset table');
        for (let i = 0; i < n; i++) {
          const p = p0 + 4 + i * w;
          let v = w === 4 ? u32(moov, p) : u32(moov, p) * 2 ** 32 + u32(moov, p + 4);
          if (v <= after) continue;
          v += delta;
          if (w === 4) { if (v > 0xffffffff) throw new Error('file too large to edit'); moov.set(be32(v), p); }
          else { moov.set(be32(Math.floor(v / 2 ** 32)), p); moov.set(be32(v >>> 0), p + 4); }
        }
      }
    }
  };
  walk(8, moov.length);
}
const HDLR = box('hdlr', [0, 0, 0, 0, 0, 0, 0, 0], bytesOf('mdirappl'), new Uint8Array(9));
function mp4Sig(b, L) {
  // Fingerprint of all audio boxes together.
  return L.mdats.map(m => audioSig(b, m.start + m.hdr, m.end)).join(',');
}
function writeM4a(b, change) {
  const L = mp4Layout(b);
  const replace = new Set(FIELDS.filter(k => change[k] != null).map(k => MP4_IDS[k]));
  const items = L.ilst ? kids(b, L.ilst).filter(x => !replace.has(x.type)).map(x => b.subarray(x.start, x.end)) : [];
  for (const k of FIELDS) {
    if (change[k] == null) continue;
    if (k === 'trackNo') {
      const [n, tot] = String(change.trackNo).split('/').map(x => parseInt(x, 10) || 0);
      items.push(box('trkn', box('data', [0, 0, 0, 0, 0, 0, 0, 0], [0, 0, n >> 8, n & 255, tot >> 8, tot & 255, 0, 0])));
    } else items.push(box(MP4_IDS[k], box('data', [0, 0, 0, 1, 0, 0, 0, 0], enc.encode(String(change[k])))));
  }
  if (change.picture) items.push(box('covr', box('data', [0, 0, 0, /png/i.test(change.picture.mime) ? 14 : 13, 0, 0, 0, 0], change.picture.data)));
  const ilst = box('ilst', ...items);
  let meta;
  if (L.meta) {
    const skip = metaSkip(b, L.meta);
    const parts = []; let placed = false;
    for (const c of kids(b, L.meta, skip)) {
      if (c.type === 'ilst') { parts.push(ilst); placed = true; } else parts.push(b.subarray(c.start, c.end));
    }
    if (!placed) parts.push(ilst);
    meta = box('meta', skip ? b.subarray(L.meta.start + L.meta.hdr, L.meta.start + L.meta.hdr + 4) : [], ...parts);
  } else meta = box('meta', [0, 0, 0, 0], HDLR, ilst);
  let udta;
  if (L.udta) {
    const parts = []; let placed = false;
    for (const c of kids(b, L.udta)) { if (c.type === 'meta') { parts.push(meta); placed = true; } else parts.push(b.subarray(c.start, c.end)); }
    if (!placed) parts.push(meta);
    udta = box('udta', ...parts);
  } else udta = box('udta', meta);
  const { bytes } = replaceUdta(b, udta);
  return { bytes, backup: { format: 'm4a', udta: L.udta ? b.slice(L.udta.start, L.udta.end) : null, audio: mp4Sig(b, L) } };
}

/* ================= public ================= */
// { format: 'mp3'|'flac'|'m4a'|null, tags: {title, artist, album, albumArtist, trackNo, year, isrc}, hasPicture, writable }
export function readTags(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const f = detectFormat(b);
  if (f === 'mp3') return readMp3(b);
  if (f === 'flac') return readFlac(b);
  if (f === 'm4a') return readM4a(b);
  return { format: null, tags: {}, hasPicture: false, writable: false };
}
// change: any of FIELDS (strings) plus picture: { mime, data: Uint8Array }.
// Returns { bytes, backup } where backup restores the original tags with restoreTags().
export function writeTags(bytes, change) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const f = detectFormat(b);
  if (f === 'mp3') return writeMp3(b, change);
  if (f === 'flac') return writeFlac(b, change);
  if (f === 'm4a') return writeM4a(b, change);
  throw new Error('only MP3, FLAC and M4A files can be tagged');
}
export function restoreTags(bytes, backup) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (detectFormat(b) !== backup.format) throw new Error('the file changed type since its tags were backed up');
  if (backup.format === 'm4a') {
    const L = mp4Layout(b);
    if (mp4Sig(b, L) !== backup.audio) throw new Error('the file\'s audio changed since its tags were backed up');
    return replaceUdta(b, backup.udta ? new Uint8Array(backup.udta) : null).bytes;
  }
  const start = backup.format === 'mp3' ? parseId3(b).end : parseFlac(b).audioStart;
  if (audioSig(b, start, b.length) !== backup.audio) throw new Error('the file\'s audio changed since its tags were backed up');
  return concat([new Uint8Array(backup.region), b.subarray(start)]);
}

/* ================= what to change ================= */
const PLACEHOLDER = /^(track ?\d*|unknown( artist| album| title)?|untitled|local file|artist|title|album)$/i;
const blank = v => !String(v ?? '').trim() || PLACEHOLDER.test(String(v).trim());
const missing = v => !String(v ?? '').trim();
// Same words, different spelling or capitals: safe to correct to the catalog's spelling.
const respell = (cur, cat) => cur !== cat && norm(cur) === norm(cat) && norm(cat) !== '';

// Decide which tags to fill in or correct from matching catalog data (Spotify or Apple).
//  - title, artist: filled when missing or a placeholder; corrected when only spelling/capitals differ
//  - album: same rules
//  - album artist, track number, year, cover: filled only when missing, and only when the file's album is the
//    catalog's album (or the file has none), so numbers from a different release never land on it
export function planTagFix(current, catalog, track = {}) {
  const cur = current.tags || {};
  const cat = {
    title: catalog.title, artist: catalog.artist, album: catalog.album,
    albumArtist: catalog.albumArtist || catalog.artists?.[0]?.name || '',
    trackNo: catalog.trackNo ? String(catalog.trackNo) : '', year: catalog.year ? String(catalog.year) : '',
  };
  const fields = [], values = {}, before = {}, after = {};
  const set = (k, v) => { fields.push(k); values[k] = v; before[k] = cur[k] || ''; after[k] = v; };
  for (const k of ['title', 'artist', 'album']) {
    if (!cat[k]) continue;
    if (blank(cur[k]) || respell(cur[k], cat[k])) set(k, cat[k]);
  }
  const sameAlbum = !!cat.album && (blank(cur.album) || norm(cur.album) === norm(cat.album));
  if (sameAlbum) {
    for (const k of ['albumArtist', 'trackNo', 'year']) if (cat[k] && missing(cur[k])) set(k, cat[k]);
    if (!current.hasPicture && catalog.art) { fields.push('cover'); before.cover = 'none'; after.cover = 'added'; }
  }
  return { fields, values, before, after };
}
