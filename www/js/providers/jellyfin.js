// Jellyfin (and Emby, which shares most of this API): your own media server. Full songs at full quality,
// free and open source, no developer program. Only the access token Jellyfin gives back is kept, never the password.
import { audioEngine as A } from './audio.js';

const KEY = 'crate.jellyfin';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } };
let cfg = load();

const deviceId = () => {
  let id = localStorage.getItem('crate.deviceId');
  if (!id) { id = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('crate.deviceId', id); }
  return id;
};
const authHeader = token => `MediaBrowser Client="Crate", Device="Crate", DeviceId="${deviceId()}", Version="1.0"${token ? `, Token="${token}"` : ''}`;
const base = c => c.url.replace(/\/+$/, '');

async function call(path, { method = 'GET', body, c = cfg } = {}) {
  if (!c) throw new Error('Connect Jellyfin under Services first');
  let r;
  try {
    r = await fetch(base(c) + path, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: { 'Content-Type': 'application/json', Authorization: authHeader(c.token) },
    });
  } catch { throw new Error(`Can't reach ${base(c)}. Check the address, and that this device is on the same network.`); }
  if (r.status === 401) throw new Error('Jellyfin: wrong username or password, or the sign-in has expired');
  if (!r.ok) throw new Error(`Jellyfin answered ${r.status}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

const img = (id, tag, h) => (id && tag && cfg ? `${base(cfg)}/Items/${id}/Images/Primary?maxHeight=${h}&tag=${tag}&quality=90` : null);
const artOf = (i, h) => img(i.AlbumId && i.AlbumPrimaryImageTag ? i.AlbumId : i.Id, i.AlbumId && i.AlbumPrimaryImageTag ? i.AlbumPrimaryImageTag : i.ImageTags?.Primary, h);
const ms = ticks => Math.round((ticks || 0) / 10000);   // Jellyfin counts time in 100-nanosecond ticks

const toTrack = i => ({
  provider: 'jellyfin', id: i.Id, title: i.Name, artist: (i.Artists || [])[0] || i.AlbumArtist || 'Unknown artist',
  artists: (i.ArtistItems || []).map(a => ({ id: a.Id, name: a.Name })),
  album: i.Album || '', albumId: i.AlbumId || undefined,
  art: artOf(i, 600), thumb: artOf(i, 200), duration: ms(i.RunTimeTicks),
});
const toAlbum = a => ({
  provider: 'jellyfin', id: a.Id, title: a.Name, artist: a.AlbumArtist || (a.Artists || [])[0] || '',
  artistId: a.AlbumArtists?.[0]?.Id, art: img(a.Id, a.ImageTags?.Primary, 600), thumb: img(a.Id, a.ImageTags?.Primary, 200),
  year: a.ProductionYear ? String(a.ProductionYear) : '', count: a.ChildCount,
});
const q = o => Object.entries(o).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
const items = async params => (await call(`/Items?${q({ userId: cfg.userId, Recursive: true, Fields: 'PrimaryImageAspectRatio,ChildCount', ...params })}`)).Items || [];

export const jellyfin = {
  id: 'jellyfin', name: 'Jellyfin', color: 'var(--jellyfin)',
  blurb: 'Full songs from your own Jellyfin server. Free and open source, no developer account.',
  ready: () => !!cfg,
  info: () => (cfg ? { url: cfg.url, user: cfg.user, server: cfg.server || '' } : null),
  async connect(address, user, password) {
    let u = String(address || '').trim();
    if (!u) throw new Error('Enter your Jellyfin address');
    if (!/^https?:\/\//i.test(u)) u = `http://${u}`;
    const probe = { url: u.replace(/\/+$/, '') };
    const a = await call('/Users/AuthenticateByName', { method: 'POST', body: { Username: String(user || '').trim(), Pw: String(password || '') }, c: probe });
    const sys = await call('/System/Info/Public', { c: probe }).catch(() => ({}));
    cfg = { url: probe.url, user: a.User.Name, userId: a.User.Id, token: a.AccessToken, server: [sys.ProductName, sys.Version].filter(Boolean).join(' ') };
    localStorage.setItem(KEY, JSON.stringify(cfg));
    return cfg.server;
  },
  disconnect() {
    if (cfg) call('/Sessions/Logout', { method: 'POST' }).catch(() => {});
    cfg = null; localStorage.removeItem(KEY);
  },
  async search(s) { return (await this.searchAll(s)).tracks; },
  async searchAll(s) {
    const [t, al, ar] = await Promise.all([
      items({ searchTerm: s, IncludeItemTypes: 'Audio', Limit: 20 }),
      items({ searchTerm: s, IncludeItemTypes: 'MusicAlbum', Limit: 10 }),
      call(`/Artists?${q({ userId: cfg.userId, searchTerm: s, Limit: 6 })}`).then(r => r.Items || []),
    ]);
    return {
      tracks: t.map(toTrack), albums: al.map(toAlbum),
      artists: ar.map(a => ({ provider: 'jellyfin', id: a.Id, name: a.Name, art: img(a.Id, a.ImageTags?.Primary, 300) })),
    };
  },
  async album(id) {
    const [a] = await items({ Ids: id });
    if (!a) throw new Error('Album not found');
    const t = await items({ ParentId: id, IncludeItemTypes: 'Audio', SortBy: 'ParentIndexNumber,IndexNumber,SortName' });
    return { ...toAlbum(a), tracks: t.map(toTrack) };
  },
  async artist(id) {
    const [a] = await items({ Ids: id });
    if (!a) throw new Error('Artist not found');
    const [albums, top] = await Promise.all([
      items({ AlbumArtistIds: id, IncludeItemTypes: 'MusicAlbum', SortBy: 'ProductionYear,SortName', SortOrder: 'Descending' }),
      items({ ArtistIds: id, IncludeItemTypes: 'Audio', SortBy: 'PlayCount,SortName', SortOrder: 'Descending', Limit: 10 }),
    ]);
    const list = albums.map(toAlbum);
    return {
      provider: 'jellyfin', id, name: a.Name, art: img(a.Id, a.ImageTags?.Primary, 600) || list[0]?.art || null,
      tracks: top.map(toTrack), albums: list.filter(x => (x.count || 0) > 3), singles: list.filter(x => (x.count || 0) <= 3),
    };
  },
  async playlists() {
    const ls = await items({ IncludeItemTypes: 'Playlist' });
    return Promise.all(ls.map(async p => ({
      id: 'jf-' + p.Id, name: p.Name, by: 'Jellyfin', source: 'jellyfin',
      tracks: ((await call(`/Playlists/${p.Id}/Items?${q({ userId: cfg.userId })}`)).Items || []).filter(i => i.Type === 'Audio').map(toTrack),
    })));
  },
  play(t) {
    if (!cfg) throw new Error('Connect Jellyfin under Services first');
    // Tell Jellyfin what's playing so its play counts and "Recently played" stay right; never blocks playback.
    call('/Sessions/Playing', { method: 'POST', body: { ItemId: t.id, CanSeek: true } }).catch(() => {});
    // "universal" sends the original file when this device can play it and converts it (to MP3) when it can't.
    const src = `${base(cfg)}/Audio/${t.id}/universal?${q({
      UserId: cfg.userId, DeviceId: deviceId(), ApiKey: cfg.token, MaxStreamingBitrate: 320000000,
      Container: 'mp3,aac,m4a|aac,m4b|aac,flac,webma,webm|webma,wav,ogg,opus', TranscodingContainer: 'mp3', TranscodingProtocol: 'http', AudioCodec: 'mp3',
    })}`;
    return A.play(src);
  },
  pause: () => A.pause(), resume: () => A.resume(), seek: m => A.seek(m),
  stop: () => A.stop(), state: () => A.state(), setVolume: v => A.setVolume(v),
};
