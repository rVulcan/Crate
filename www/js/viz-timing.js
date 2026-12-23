// When the visualizer draws. Pure logic (no DOM), so it can be unit-tested.
export const MAX_FPS = 30;
const EVERY = 1000 / MAX_FPS;
export const FADE_MS = 800;   // how long it takes to settle after the music pauses

// 2 ms of slack, so a 60 Hz screen draws exactly every second frame.
export const frameDue = (now, last) => now - last >= EVERY - 2;
// What to pass as `last` after drawing: the time the frame was due, so the slack never adds up to extra frames.
export const frameMark = (now, last) => now - last < EVERY * 2 ? last + EVERY : now;

// 1 while music plays (pausedAt = null), then down to 0. At 0 the visualizer stops drawing.
export const fadeLevel = (now, pausedAt) => pausedAt == null ? 1 : Math.max(0, Math.min(1, 1 - (now - pausedAt) / FADE_MS));
