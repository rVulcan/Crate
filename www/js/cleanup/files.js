// Access to your own music files that Crate may write tags to, per platform:
//  - Windows (Electron): files are chosen in Windows' own file dialog; the app remembers which paths you
//    chose and only ever reads or writes those (see electron/main.js).
//  - Android: files are chosen in Android's file picker (Storage Access Framework) with lasting read/write
//    permission (CrateFiles in native/android/MainActivity.java).
//  - Linux app and browsers: files come in through the browser's file picker as read-only copies, so their
//    tags can be read but not written. Cleanup says so in its log.
import { capCall } from '../providers/spotify.js';

const electron = () => (typeof window !== 'undefined' && window.crateFiles) || null;
const android = () => typeof window !== 'undefined' && !!window.Capacitor?.isNativePlatform?.() && window.Capacitor?.getPlatform?.() === 'android';

function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b64) {
  const s = atob(b64), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export const files = {
  // 'electron' | 'android' | null (read-only copies only)
  kind: electron() ? 'electron' : android() ? 'android' : null,
  canPick() { return !!this.kind; },
  whyNot() {
    return this.kind ? 'Crate no longer has permission to change this file. Add it again with Add music files.'
      : "this app can only read files added this way, not change them (tags can be fixed in the Windows and Android apps)";
  },
  // -> [{ handle: {path} | {uri}, name, size, writable }]
  async pick() {
    if (this.kind === 'electron') return (await electron().pick()) || [];
    if (this.kind === 'android') {
      const r = await capCall('CrateFiles', 'pick');
      return (r?.files || []).map(f => ({ handle: { uri: f.uri }, name: f.name || decodeURIComponent(f.uri.split('/').pop()), size: f.size || 0, writable: f.writable !== false }));
    }
    return [];
  },
  async read(handle) {
    if (handle.path) return new Uint8Array(await electron().read(handle.path));
    if (handle.uri) {
      // Capacitor serves content:// files to the web view directly; the plugin is the fallback.
      try {
        const r = await fetch(window.Capacitor.convertFileSrc(handle.uri));
        if (r.ok) return new Uint8Array(await r.arrayBuffer());
      } catch {}
      const r = await capCall('CrateFiles', 'read', { uri: handle.uri });
      return fromB64(r.data);
    }
    throw new Error('no file');
  },
  async write(handle, bytes) {
    if (handle.path) return electron().write(handle.path, bytes);
    if (handle.uri) return capCall('CrateFiles', 'write', { uri: handle.uri, data: toB64(bytes) });
    throw new Error('no file');
  },
  // Address the audio player can play the file from.
  async url(handle) {
    if (handle.uri) {
      const u = window.Capacitor.convertFileSrc(handle.uri);
      try { const r = await fetch(u, { method: 'HEAD' }); if (r.ok) return u; } catch {}
    }
    return URL.createObjectURL(new Blob([await this.read(handle)]));
  },
  // Electron: forget paths that were removed from Crate.
  forget(handle) { if (handle.path) electron()?.forget?.(handle.path); },
};

// Tag backups, kept in IndexedDB (they can include cover art, too big for localStorage).
const DB = 'crate-cleanup', OS = 'backups';
let dbP = null;
function db() {
  if (!dbP) dbP = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no IndexedDB'));
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(OS);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbP;
}
const tx = async (mode, fn) => {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(OS, mode), req = fn(t.objectStore(OS));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = t.onabort = () => reject(t.error);
  });
};
export const backups = {
  put: (id, value) => tx('readwrite', s => s.put(value, id)),
  get: id => tx('readonly', s => s.get(id)),
  del: id => tx('readwrite', s => s.delete(id)),
};
