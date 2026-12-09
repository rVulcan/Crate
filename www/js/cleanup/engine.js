// Library cleanup engine: merges duplicate songs and fixes tags on your own files, automatically,
// with a log of every change and Undo / Restore. Plain code, no AI, never writes to Spotify or any service.
//
// State (saved as one JSON object by the caller's `save`):
//   links:   [{ id, run, group, keys, tracks: {key: snapshot}, reason, at }]
//            A link adds `keys` to merge group `group`. A group's members are the union of its links.
//   split:   [pairKey]  pairs the user split apart; never merged again
//   tagEdits:[{ id, run, fileId, name, fields: [names], before, after, backupId, at, restored }]
//   skipped: { fileId: { name, reason, at } }   files cleanup couldn't change, with the reason
//   noTouch: [fileId]   files whose tag fix the user undid; left alone from then on
//   runs:    [{ id, at, merged, tagged }]  newest last (kept short)
import { findDuplicates, trackKey, pairKey, rankSources } from './match.js';
import { readTags, writeTags, restoreTags, planTagFix } from './tags.js';

const SNAP = ['provider', 'id', 'uri', 'title', 'artist', 'artists', 'album', 'albumId', 'art', 'thumb', 'duration', 'trackMs', 'isrc', 'trackNo', 'year', 'albumArtist', 'src'];
const snapshot = t => Object.fromEntries(SNAP.filter(k => t[k] !== undefined).map(k => [k, t[k]]));
const META_RANK = { spotify: 4, apple: 3, local: 2, youtube: 1 };
const empty = () => ({ links: [], split: [], tagEdits: [], skipped: {}, noTouch: [], runs: [], seq: 0 });

export function createCleanup({ load = () => null, save = () => {}, now = () => Date.now() } = {}) {
  let st = { ...empty(), ...(load() || {}) };
  let index = null;   // key -> group id, group id -> member snapshots
  const persist = () => { index = null; save(st); };
  const nextId = p => `${p}${(++st.seq).toString(36)}`;

  function build() {
    if (index) return index;
    const groupOf = new Map(), members = new Map();
    for (const l of st.links) {
      let m = members.get(l.group); if (!m) members.set(l.group, m = new Map());
      for (const k of l.keys) { m.set(k, l.tracks[k]); groupOf.set(k, l.group); }
    }
    // A group left with one member after an undo is no group.
    for (const [g, m] of members) if (m.size < 2) { members.delete(g); for (const k of m.keys()) groupOf.delete(k); }
    return (index = { groupOf, members });
  }

  const api = {
    get state() { return st; },
    // Merge group id for a track key, or null.
    groupOf: k => build().groupOf.get(k) || null,
    // Same id for every source of one merged song (the track's own key when it isn't merged).
    canonical: k => build().groupOf.get(k) || k,
    members(gOrKey) {
      const ix = build(), g = ix.groupOf.get(gOrKey) || gOrKey;
      return [...(ix.members.get(g)?.values() || [])];
    },
    groups: () => [...build().members.entries()].map(([id, m]) => ({ id, members: [...m.values()] })),

    // Show each song once: later sources of an already shown merged song are left out.
    // The first one stays in its place and carries the group id, so lists keep their order.
    dedupe(list) {
      const ix = build(); if (!ix.groupOf.size) return list;
      const seen = new Set(), out = [];
      for (const t of list) {
        const g = ix.groupOf.get(trackKey(t));
        if (!g) { out.push(t); continue; }
        if (seen.has(g)) continue;
        // Show the cleanest name and cover: Spotify, then Apple, then your file, then YouTube.
        const best = [...ix.members.get(g).values()].sort((a, b) => (META_RANK[b.provider] || 0) - (META_RANK[a.provider] || 0))[0];
        const show = best && trackKey(best) !== trackKey(t) ? best : t;
        seen.add(g); out.push({ ...show, group: g });
      }
      return out;
    },

    // Sources to try for playing t, best first. `available(track)` says whether a source can play here.
    playOrder(t, available) {
      const ms = api.members(trackKey(t));
      if (!ms.length) return [t];
      const own = ms.find(m => trackKey(m) === trackKey(t));
      const order = rankSources(ms, available);
      if (!order.length) return [t];
      // Fresh copy of the track the user picked (snapshots can be older than the library).
      return order.map(m => (own && trackKey(m) === trackKey(t) ? t : m));
    },

    // Listening history: add up counts of every source of a merged song exactly once.
    // counts: { trackKey: n } -> { canonicalKey: n }
    foldCounts(counts) {
      const out = {};
      for (const [k, n] of Object.entries(counts || {})) { const c = api.canonical(k); out[c] = (out[c] || 0) + n; }
      return out;
    },

    // Listening history per-song totals ({ key: { n, first, last, al } }, see history.js) seen through merges:
    // every source of a merged song shows the song's combined plays, and keeps its own album key, so album
    // progress counts a play of any source once and no album gains songs it doesn't have.
    foldSongs(songs) {
      const ix = build(); if (!ix.groupOf.size) return songs;
      const out = { ...songs };
      for (const m of ix.members.values()) {
        let n = 0, first = Infinity, last = 0;
        for (const k of m.keys()) { const s = songs[k]; if (s) { n += s.n || 0; first = Math.min(first, s.first ?? Infinity); last = Math.max(last, s.last || 0); } }
        if (!n) continue;
        for (const k of m.keys()) { const own = songs[k] || {}; out[k] = { ...own, n, first, last }; if (!own.al) delete out[k].al; }
      }
      return out;
    },

    // Merge duplicates among `tracks` (the whole library). Returns the new links.
    mergeDuplicates(tracks, run) {
      const ix = build();
      const existing = new Map([...ix.members].map(([g, m]) => [g, [...m.values()]]));
      const { joins } = findDuplicates(tracks, existing, new Set(st.split));
      const made = [];
      for (const j of joins) {
        const group = j.group || nextId('g:');
        const keys = j.tracks.map(trackKey);
        const link = { id: nextId('m'), run, group, keys, tracks: Object.fromEntries(j.tracks.map(t => [trackKey(t), snapshot(t)])), reason: j.reason, at: now() };
        st.links.push(link); made.push(link);
      }
      if (made.length) persist();
      return made;
    },

    // Split a merge group apart (all its links), and remember not to merge those songs again.
    splitGroup(g) {
      const ms = api.members(g).map(trackKey);
      if (!ms.length) return false;
      for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) st.split.push(pairKey(ms[i], ms[j]));
      st.split = [...new Set(st.split)];
      st.links = st.links.filter(l => l.group !== g);
      persist(); return true;
    },
    // Undo one link (what one run added to a group).
    undoLink(id) {
      const l = st.links.find(x => x.id === id); if (!l) return false;
      const others = api.members(l.group).map(trackKey).filter(k => !l.keys.includes(k));
      for (const a of l.keys) for (const b of [...others, ...l.keys]) if (a !== b) st.split.push(pairKey(a, b));
      st.split = [...new Set(st.split)];
      st.links = st.links.filter(x => x !== l);
      persist(); return true;
    },

    /* ---------- tags on your own files ---------- */
    // io: { canWrite(t), read(t) -> Uint8Array, write(t, bytes), fetchArt(url) -> {mime, data} | null,
    //       backups: { put(id, value), get(id), del(id) } }
    // Returns the tag edits made.
    async fixTags(localTracks, io, run) {
      const made = [];
      for (const t of localTracks) {
        const fileId = trackKey(t);
        if (st.noTouch.includes(fileId)) continue;
        if (st.tagEdits.some(e => e.fileId === fileId && !e.restored)) continue;   // already fixed
        // Catalog data comes from the song's merge group: a Spotify or Apple source of the same recording.
        const catalog = api.members(fileId).filter(m => m.provider === 'spotify' || m.provider === 'apple')
          .sort((a, b) => (b.provider === 'spotify') - (a.provider === 'spotify'))[0];
        if (!catalog) continue;
        const skip = reason => { st.skipped[fileId] = { name: t.fileName || t.title, reason, at: now() }; };
        if (!io.canWrite(t)) { skip(io.whyNot?.(t) || "Crate can't write to this file here"); continue; }
        let bytes;
        try { bytes = await io.read(t); } catch (e) { skip(`couldn't read the file (${e.message || e})`); continue; }
        let current;
        try { current = readTags(bytes); } catch (e) { skip(`couldn't read its tags (${e.message || e})`); continue; }
        if (!current.format) { skip('only MP3, FLAC and M4A files can be tagged'); continue; }
        const plan = planTagFix(current, catalog, t);
        if (!plan.fields.length) { delete st.skipped[fileId]; continue; }
        const change = { ...plan.values };
        if (plan.fields.includes('cover')) {
          const pic = await Promise.resolve(io.fetchArt?.(catalog.art)).catch(() => null);
          if (pic?.data?.length) change.picture = pic; else plan.fields.splice(plan.fields.indexOf('cover'), 1);
        }
        if (!plan.fields.length) continue;
        let out;
        try { out = writeTags(bytes, change); } catch (e) { skip(`couldn't update its tags (${e.message || e})`); continue; }
        const backupId = nextId('b');
        // The original tags are saved before the file is touched.
        try { await io.backups.put(backupId, out.backup); } catch (e) { skip(`couldn't save a backup of its tags, so it was left alone (${e.message || e})`); continue; }
        try { await io.write(t, out.bytes); }
        catch (e) { await io.backups.del(backupId).catch(() => {}); skip(`couldn't write the file (${e.message || e})`); continue; }
        delete st.skipped[fileId];
        const edit = { id: nextId('e'), run, fileId, name: t.fileName || t.title, fields: plan.fields, before: plan.before, after: plan.after, backupId, at: now(), restored: false };
        st.tagEdits.push(edit); made.push(edit);
        persist();
      }
      persist();
      return made;
    },
    // Write a file's original tags back.
    async restoreTagEdit(id, io, findTrack) {
      const e = st.tagEdits.find(x => x.id === id); if (!e || e.restored) return false;
      const t = findTrack(e.fileId);
      if (!t) throw new Error(`${e.name} isn't loaded in Crate right now. Add the file again, then restore.`);
      if (!io.canWrite(t)) throw new Error(io.whyNot?.(t) || "Crate can't write to this file here");
      const backup = await io.backups.get(e.backupId);
      if (!backup) throw new Error(`The tag backup for ${e.name} is missing.`);
      const bytes = await io.read(t);
      await io.write(t, restoreTags(bytes, backup));
      e.restored = true;
      if (!st.noTouch.includes(e.fileId)) st.noTouch.push(e.fileId);
      persist();
      return true;
    },

    /* ---------- runs, undo and the log ---------- */
    newRun() { const r = { id: nextId('r'), at: now(), merged: 0, tagged: 0 }; return r; },
    finishRun(r, merged, tagged) {
      r.merged = merged.length; r.tagged = tagged.length;
      if (r.merged || r.tagged) { st.runs.push(r); st.runs = st.runs.slice(-30); persist(); }
      return r;
    },
    lastRun: () => st.runs.at(-1) || null,
    // Undo everything one run did: split its merges and write back its files' tags.
    async undoRun(runId, io, findTrack) {
      const problems = [];
      for (const l of st.links.filter(x => x.run === runId)) api.undoLink(l.id);
      for (const e of st.tagEdits.filter(x => x.run === runId && !x.restored)) {
        try { await api.restoreTagEdit(e.id, io, findTrack); } catch (err) { problems.push(err.message); }
      }
      st.runs = st.runs.filter(r => r.id !== runId);
      persist();
      return problems;
    },
    // Everything cleanup changed that can still be undone, newest first.
    log() {
      const merges = api.groups().map(g => {
        const links = st.links.filter(l => l.group === g.id);
        return { kind: 'merge', id: g.id, at: Math.max(...links.map(l => l.at)), members: g.members, reason: links.some(l => l.reason === 'isrc') ? 'isrc' : 'match' };
      });
      const tags = st.tagEdits.filter(e => !e.restored).map(e => ({ kind: 'tags', ...e }));
      return [...merges, ...tags].sort((a, b) => b.at - a.at);
    },
    skippedFiles: () => Object.entries(st.skipped).map(([fileId, s]) => ({ fileId, ...s })),
    // Restore everything: split every merge and write back every file's tags.
    async restoreAll(io, findTrack) {
      const problems = [];
      for (const g of api.groups()) api.splitGroup(g.id);
      for (const e of st.tagEdits.filter(x => !x.restored)) {
        try { await api.restoreTagEdit(e.id, io, findTrack); } catch (err) { problems.push(err.message); }
      }
      st.runs = []; persist();
      return problems;
    },
  };
  return api;
}
