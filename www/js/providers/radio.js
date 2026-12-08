// Internet radio: tens of thousands of live stations from the free, open Radio Browser directory
// (radio-browser.info). No account, no key. Stations play live, so there's no seeking and no "next song".
import { audioEngine as A } from './audio.js';

// Radio Browser runs several mirrors; try them in turn.
const MIRRORS = ['https://de1.api.radio-browser.info', 'https://de2.api.radio-browser.info', 'https://fi1.api.radio-browser.info', 'https://nl1.api.radio-browser.info'];
let good = 0;

async function api(path) {
  for (let i = 0; i < MIRRORS.length; i++) {
    const m = MIRRORS[(good + i) % MIRRORS.length];
    try {
      const r = await fetch(m + path);
      if (r.ok) { good = (good + i) % MIRRORS.length; return r.json(); }
    } catch {}
  }
  throw new Error("Can't reach the radio directory right now. Check your internet connection.");
}

// Pages served over https (the phone app) can't play plain-http streams, so prefer https ones there.
const httpsOnly = () => location.protocol === 'https:';
const toTrack = s => ({
  provider: 'radio', id: s.stationuuid, title: s.name.trim(), artist: [s.country, (s.tags || '').split(',').slice(0, 2).join(', ')].filter(Boolean).join(' · ') || 'Internet radio',
  artists: [{ name: s.name.trim() }], album: 'Live radio', art: s.favicon || '', thumb: s.favicon || '', duration: 0,
  stream: s.url_resolved || s.url, live: true,
});

export const radio = {
  id: 'radio', name: 'Radio', color: 'var(--radio)',
  blurb: 'Live internet radio from the free Radio Browser directory. Nothing to set up.',
  // On unless turned off under Services.
  ready: () => localStorage.getItem('crate.radio.off') !== '1',
  setOn(on) { if (on) localStorage.removeItem('crate.radio.off'); else localStorage.setItem('crate.radio.off', '1'); },
  async search(q) {
    const params = new URLSearchParams({ name: q, limit: 30, hidebroken: 'true', order: 'clickcount', reverse: 'true' });
    let list = await api(`/json/stations/search?${params}`);
    if (!list.length) list = await api(`/json/stations/search?${new URLSearchParams({ tag: q, limit: 30, hidebroken: 'true', order: 'clickcount', reverse: 'true' })}`);
    if (httpsOnly()) list = list.filter(s => /^https:/i.test(s.url_resolved || s.url));
    return list.slice(0, 20).map(toTrack);
  },
  // Stations get their own section in search results, apart from songs.
  // A directory outage never spoils a song search, so failures here stay quiet.
  async searchAll(q) { return { stations: await this.search(q).catch(() => []) }; },
  async play(t) {
    let src = t.stream;
    if (!src) src = (await api(`/json/stations/byuuid/${t.id}`))[0]?.url_resolved;
    if (!src) throw new Error('This station is off the air');
    api(`/json/url/${t.id}`).catch(() => {});   // counts the listen, as Radio Browser asks apps to
    return A.play(src);
  },
  pause: () => A.pause(), resume: () => A.resume(), seek: () => {},
  stop: () => A.stop(), setVolume: v => A.setVolume(v),
  // A live stream has no length; report 0 so the seek bar stays still.
  state: () => ({ ...A.state(), duration: 0 }),
};
