// Music files on this device.
// - Added through the browser's file picker (Linux app, browsers): read-only copies, kept for this session.
// - Added through the Windows or Android app's own file picker: Crate remembers them between sessions and may
//   write their tags (library cleanup). See ../cleanup/files.js.
import { audioEngine as A } from './audio.js';
import { readTags } from '../cleanup/tags.js';
import { files } from '../cleanup/files.js';

const tracks = [];
const urls = new Map();
const blobs = new Map();          // id -> File (browser picker)
const SAVED = 'crate.local.files';
let onChange = () => {};

function parseName(name) {
  const base = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').replace(/^\d+[\s.-]+/, '');
  const m = base.split(/\s+-\s+/);
  return m.length > 1 ? { artist: m[0].trim(), title: m.slice(1).join(' - ').trim() } : { artist: 'Local file', title: base.trim() };
}
// Track fields from the file's tags, falling back to its name.
function describe(name, tags = {}) {
  const fromName = parseName(name);
  const title = tags.title || fromName.title, artist = tags.artist || fromName.artist;
  return {
    title, artist, artists: artist.split(/\s*[,;]\s*/).filter(Boolean).map(n => ({ name: n })), album: tags.album || '',
    albumArtist: tags.albumArtist || '', trackNo: tags.trackNo || '', year: tags.year || '', isrc: tags.isrc || '',
  };
}
const save = () => {
  try { localStorage.setItem(SAVED, JSON.stringify(tracks.filter(t => t.handle).map(({ provider, art, thumb, ...t }) => t))); } catch {}
};
// Read tags from the start of a file (or all of it when the tags sit further in, as in some M4A files).
async function tagsOf(getBytes, size) {
  try { return readTags(await getBytes(1 << 20)); }
  catch { if (size && size > 300 * 1024 * 1024) return null; try { return readTags(await getBytes()); } catch { return null; } }
}
// Length of a file, from the audio player itself (works for every format the device can play).
function probeDuration(src) {
  return new Promise(resolve => {
    const a = new Audio(); let done = false;
    const end = ms => { if (done) return; done = true; a.removeAttribute('src'); try { a.load(); } catch {} resolve(ms); };
    a.preload = 'metadata';
    a.onloadedmetadata = () => end(isFinite(a.duration) ? Math.round(a.duration * 1000) : 0);
    a.onerror = () => end(0);
    setTimeout(() => end(0), 8000);
    a.src = src;
  });
}
// Fill in tags and length in the background, one file at a time.
let queue = Promise.resolve();
function enrich(t) {
  queue = queue.then(async () => {
    const get = t.handle ? async n => { const b = await files.read(t.handle); return n ? b.subarray(0, n) : b; }
      : async n => new Uint8Array(await (n ? blobs.get(t.id).slice(0, n) : blobs.get(t.id)).arrayBuffer());
    const info = await tagsOf(get, t.size);
    if (info?.format) { Object.assign(t, describe(t.fileName, info.tags)); t.hasPicture = info.hasPicture; }
    if (!t.duration) {
      const src = urls.get(t.id) || (t.handle ? await files.url(t.handle).catch(() => null) : null);
      if (src) { urls.set(t.id, src); t.duration = await probeDuration(src); }
    }
    t.scanned = true; save();
  }).catch(() => {}).then(() => onChange());
  return queue;
}

// Files Crate may write to, remembered from earlier sessions (Windows and Android apps).
try {
  for (const t of JSON.parse(localStorage.getItem(SAVED) || '[]')) if (t?.handle) tracks.push({ ...t, provider: 'local', art: '' });
} catch {}

export const local = {
  id: 'local', name: 'This device', color: 'var(--local)',
  blurb: files.canPick()
    ? 'Play MP3, FLAC, M4A, OGG or WAV files from this device. Crate remembers files you add here, and library cleanup fixes their tags (with a backup and Restore).'
    : 'Play MP3, FLAC, M4A, OGG or WAV files from your computer or phone. Files named "Artist - Title" show up nicely.',
  ready: () => tracks.length > 0,
  count: () => tracks.length,
  all: () => tracks.slice(),
  has: id => tracks.some(t => t.id === id && (t.handle || urls.has(id))),
  find: id => tracks.find(t => t.id === id) || null,
  setOnChange(fn) { onChange = fn; },
  // Browser file picker / drag and drop: read-only copies for this session.
  add(fileList) {
    for (const f of fileList) {
      if (!f.type.startsWith('audio') && !/\.(mp3|flac|m4a|ogg|opus|wav|aac)$/i.test(f.name)) continue;
      const id = `${f.name}:${f.size}`;
      if (urls.has(id)) continue;
      urls.set(id, URL.createObjectURL(f)); blobs.set(id, f);
      const t = { provider: 'local', id, fileName: f.name, size: f.size, ...describe(f.name), art: '', duration: 0 };
      tracks.push(t); enrich(t);
    }
    return tracks.length;
  },
  // The app's own file picker (Windows, Android): files Crate can write to and remembers.
  async pick() {
    const picked = await files.pick();
    let added = 0;
    for (const f of picked) {
      const id = `f:${f.handle.path || f.handle.uri}`;
      if (tracks.some(t => t.id === id)) continue;
      const t = { provider: 'local', id, fileName: f.name, size: f.size, handle: f.handle, writable: f.writable, ...describe(f.name), art: '', duration: 0 };
      tracks.push(t); added++; enrich(t);
    }
    save();
    return added;
  },
  // Files remembered from earlier sessions whose tags haven't been read yet.
  scanSaved() { for (const t of tracks) if (t.handle && !t.scanned) enrich(t); return queue; },
  // After cleanup changed a file's tags: read them again.
  async refresh(id) { const t = this.find(id); if (t) { t.scanned = false; await enrich(t); } },
  remove(id) {
    const i = tracks.findIndex(t => t.id === id); if (i < 0) return;
    const [t] = tracks.splice(i, 1);
    if (t.handle) files.forget(t.handle);
    save();
  },
  // Whole file, for library cleanup.
  async bytes(t) {
    if (t.handle) return files.read(t.handle);
    const f = blobs.get(t.id); if (!f) throw new Error('file not loaded');
    return new Uint8Array(await f.arrayBuffer());
  },
  async search(q) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return tracks.filter(t => words.every(w => `${t.title} ${t.artist} ${t.album || ''}`.toLowerCase().includes(w)));
  },
  async play(t) {
    let src = urls.get(t.id);
    const saved = tracks.find(x => x.id === t.id);
    if (!src && saved?.handle) { src = await files.url(saved.handle); urls.set(t.id, src); }
    if (!src) throw new Error('Add this file again under Services; files added this way reset each session.');
    return A.play(src);
  },
  pause: () => A.pause(), resume: () => A.resume(), seek: ms => A.seek(ms),
  stop: () => A.stop(), state: () => A.state(), setVolume: v => A.setVolume(v),
};
