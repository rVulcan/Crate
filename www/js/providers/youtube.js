// YouTube: search with your own Data API key, play through the official embedded player.
const KEY = 'crate.youtube.key';
let player, readyP, onEnded = () => {}, vol = 80;

function loadPlayer() {
  if (readyP) return readyP;
  readyP = new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => {
      player = new YT.Player('yt', {
        width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
        events: {
          onReady: () => { player.setVolume(vol); resolve(); },
          onStateChange: e => { if (e.data === YT.PlayerState.ENDED) onEnded(); },
          onError: e => window.dispatchEvent(new CustomEvent('crate:error', { detail: `YouTube can't play this one (code ${e.data}). Skipping.` })),
        },
      });
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => reject(new Error('Could not load the YouTube player'));
    document.head.append(s);
  });
  return readyP;
}

const decode = s => { const d = document.createElement('textarea'); d.innerHTML = s; return d.value; };
const iso = s => { const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(s || '') || []; return ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000; };

export const youtube = {
  id: 'youtube', name: 'YouTube', color: 'var(--youtube)',
  blurb: 'Full songs, live sets and music videos. Needs a free YouTube Data API key from Google Cloud (about 100 searches a day on the free quota).',
  ready: () => !!localStorage.getItem(KEY),
  getKey: () => localStorage.getItem(KEY) || '',
  setKey: k => k ? localStorage.setItem(KEY, k.trim()) : localStorage.removeItem(KEY),
  setEnded(fn) { onEnded = fn; },
  async search(q) {
    const key = localStorage.getItem(KEY);
    const r = await fetch(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10&maxResults=10&q=${encodeURIComponent(q)}&key=${key}`);
    const j = await r.json();
    if (j.error) throw new Error(`YouTube: ${j.error.message}`);
    const ids = j.items.map(i => i.id.videoId).join(',');
    const durs = {};
    try {
      const d = await (await fetch(`https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${ids}&key=${key}`)).json();
      d.items?.forEach(v => durs[v.id] = iso(v.contentDetails.duration));
    } catch {}
    return j.items.map(i => ({
      provider: 'youtube', id: i.id.videoId, title: decode(i.snippet.title),
      artist: decode(i.snippet.channelTitle).replace(/ - Topic$/, ''), album: '',
      art: i.snippet.thumbnails?.high?.url || i.snippet.thumbnails?.default?.url,
      thumb: i.snippet.thumbnails?.medium?.url || i.snippet.thumbnails?.default?.url, duration: durs[i.id.videoId] || 0,
    }));
  },
  async play(t) { await loadPlayer(); player.loadVideoById(t.id); },
  pause: () => player?.pauseVideo(),
  resume: () => player?.playVideo(),
  seek: ms => player?.seekTo(ms / 1000, true),
  stop: () => player?.stopVideo?.(),
  setVolume: v => { vol = Math.round(v * 100); player?.setVolume?.(vol); },
  state() {
    if (!player?.getCurrentTime) return { position: 0, duration: 0, paused: true };
    return { position: player.getCurrentTime() * 1000, duration: player.getDuration() * 1000, paused: player.getPlayerState() !== 1 };
  },
};
