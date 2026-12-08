// Music files on this device. Added each session (browsers don't keep file access between visits).
import { audioEngine as A } from './audio.js';

const tracks = [];
const urls = new Map();

function parseName(name) {
  const base = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').replace(/^\d+[\s.-]+/, '');
  const m = base.split(/\s+-\s+/);
  return m.length > 1 ? { artist: m[0].trim(), title: m.slice(1).join(' - ').trim() } : { artist: 'Local file', title: base.trim() };
}

export const local = {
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
      const meta = parseName(f.name);
      tracks.push({ provider: 'local', id, ...meta, artists: [{ name: meta.artist }], album: '', art: '', duration: 0 });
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
