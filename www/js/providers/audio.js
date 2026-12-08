// Shared <audio> element engine, used by Apple previews and local files.
const el = document.getElementById('audio');
let onEnded = () => {};
el.addEventListener('ended', () => onEnded());

export const audioEngine = {
  el,
  setEnded(fn) { onEnded = fn; },
  // Picking a song always starts it from the top, even if that same song is already loaded.
  async play(src) { if (el.src !== src) el.src = src; else el.currentTime = 0; await el.play(); },
  pause() { el.pause(); },
  resume() { return el.play(); },
  seek(ms) { el.currentTime = ms / 1000; },
  setVolume(v) { el.volume = v; },
  stop() { el.pause(); el.removeAttribute('src'); el.load(); },
  state() {
    return { position: el.currentTime * 1000, duration: (el.duration || 0) * 1000, paused: el.paused };
  },
};
