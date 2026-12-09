// Albums in Crate's library. Pure logic only (no DOM), so it can be unit-tested.
// Rules (approved 2026-12-09):
//  - An album is in the library only when every one of its tracks is. Completeness is a count: the
//    service's total track count (Spotify `total_tracks`, Apple `trackCount`) against the tracks Crate holds.
//    Partial albums are never shown, and there is no "incomplete" label.
//  - Albums come only from adding a whole album (search or album page). Liked songs and playlist songs stay
//    songs; they never turn into albums.
//  - Removing one track from a complete album keeps the album showing. The track is hidden with the same
//    removal list playlists use (S.hidden.tracks[collectionId]), so Undo and Settings → Library →
//    Restore everything bring it back. History is never touched.

const tk = t => `${t.provider}:${t.id}`;
export const albumId = a => `${a.provider}:${a.id}`;

// Saved before total counts were stored (older Crate versions saved albums from the full album page,
// so they hold every playable track). They are shown, and their count is filled in from the service later.
export const isLegacy = a => a.count == null;

export function isComplete(a) {
  if (isLegacy(a)) return (a.tracks || []).length > 0;
  if (!(a.count > 0)) return false;
  return new Set((a.tracks || []).map(tk)).size >= a.count;
}

// What to store when adding an album from the service's album data ({ provider, id, count, tracks, ... }).
// Returns { ok, entry } or { ok: false, got, total } when the service didn't give every track.
export function albumEntry(d) {
  const entry = { provider: d.provider, id: d.id, title: d.title, artist: d.artist, artistId: d.artistId, art: d.art, thumb: d.thumb,
    year: d.year, type: d.type, count: d.count ?? null, tracks: d.tracks || [], added: Date.now() };
  if (entry.count == null) return { ok: false, got: entry.tracks.length, total: null };
  if (!isComplete(entry)) return { ok: false, got: new Set(entry.tracks.map(tk)).size, total: entry.count };
  return { ok: true, entry };
}

// Library albums: complete and not removed (hiddenAlbums = ids removed with the ⋯ menu).
export function libraryAlbums(saved, hiddenAlbums = []) {
  const hid = new Set(hiddenAlbums);
  return saved.filter(a => isComplete(a) && !hid.has(albumId(a)));
}

// Tracks shown for a collection, minus the ones removed from it.
export function visibleTracks(tracks, hiddenTracks = {}, collId) {
  const h = hiddenTracks[collId];
  if (!h?.length) return tracks;
  const set = new Set(h); return tracks.filter(t => !set.has(tk(t)));
}

// Remove one track from an album (or playlist) in Crate. Returns the undo.
export function hideTrack(hiddenTracks, collId, t) {
  const k = tk(t), list = hiddenTracks[collId] || (hiddenTracks[collId] = []);
  if (!list.includes(k)) list.push(k);
  return () => { hiddenTracks[collId] = (hiddenTracks[collId] || []).filter(x => x !== k); };
}
