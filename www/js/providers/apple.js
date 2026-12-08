// Apple Music catalog via the public iTunes Search API: no account or key, 30-second previews.
import { audioEngine as A } from './audio.js';

export const apple = {
  id: 'apple', name: 'Apple previews', color: 'var(--apple)',
  blurb: 'Search the Apple Music catalog and hear 30-second previews. Works with no account, so the app is useful the moment it opens.',
  ready: () => localStorage.getItem('crate.apple.off') !== '1',
  async search(q) {
    const r = await fetch(`https://itunes.apple.com/search?media=music&entity=song&limit=12&term=${encodeURIComponent(q)}`);
    if (!r.ok) throw new Error('Apple search failed');
    const { results } = await r.json();
    return results.filter(t => t.previewUrl).map(t => ({
      provider: 'apple', id: String(t.trackId), title: t.trackName, artist: t.artistName,
      album: t.collectionName, art: t.artworkUrl100?.replace('100x100', '600x600'),
      duration: 30000, src: t.previewUrl,
    }));
  },
  play: t => A.play(t.src), pause: () => A.pause(), resume: () => A.resume(),
  seek: ms => A.seek(ms), stop: () => A.stop(), state: () => A.state(), setVolume: v => A.setVolume(v),
};
