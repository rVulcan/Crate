// Backgrounds: "visual" (music visualizer, see viz.js), "colors" (soft glow from the cover), "scene" (mountains tinted by the cover), "photo" (your own image), "off".
// Everything is drawn once; a song change only updates CSS color variables, which the browser cross-fades.
// No live blur filters, which were the main cause of slowness on phones.
import { viz } from './viz.js';
const KEY = 'crate.bg';
const root = document.documentElement;
const state = (() => {
  try { return { mode: 'scene', dim: 0.45, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
  catch { return { mode: 'scene', dim: 0.45 }; }
})();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ mode: state.mode, dim: state.dim })); } catch {} };

/* ---------- colours from the cover ---------- */
function toHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  let h = 0; const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: Math.round(h * 60 + 360) % 360, s, l };
}
const hsl = (c, s, l) => `hsl(${c.h} ${Math.round(Math.max(0, Math.min(1, s)) * 100)}% ${Math.round(Math.max(0, Math.min(1, l)) * 100)}%)`;

function palette(img) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 24;
  const x = cv.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 24, 24);
  const px = x.getImageData(0, 0, 24, 24).data;   // throws if the image host forbids reading pixels
  const bins = new Map();
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    const k = `${r >> 5},${g >> 5},${b >> 5}`;
    const e = bins.get(k) || { n: 0, r: 0, g: 0, b: 0 };
    e.n++; e.r += r; e.g += g; e.b += b; bins.set(k, e);
  }
  // Favour real colours over large grey/black areas, but only ones that cover a fair part of the cover.
  const all = [...bins.values()].map(e => ({ ...toHsl([e.r / e.n, e.g / e.n, e.b / e.n]), n: e.n }));
  const total = 24 * 24;
  const score = c => c.n / total * (0.15 + c.s * 2) * (c.l < 0.08 || c.l > 0.95 ? 0.3 : 1);
  const top = all.filter(c => c.n / total > 0.02).sort((a, b) => score(b) - score(a)).slice(0, 3);
  while (top.length < 3) top.push(top[0] || { h: 230, s: 0.1, l: 0.35 });
  return top;
}

const NEUTRAL = [{ h: 225, s: 0.12, l: 0.32 }, { h: 260, s: 0.1, l: 0.3 }, { h: 30, s: 0.1, l: 0.34 }];
const mute = x => Math.min(x.s, 0.42);
const glow = ([a, b, c]) => [
  hsl(a, mute(a), Math.min(Math.max(a.l, 0.32), 0.58)),
  hsl(b, mute(b), Math.min(Math.max(b.l, 0.3), 0.55)),
  hsl(c, mute(c), Math.min(Math.max(c.l, 0.3), 0.55)),
];
function applyColors(p) {
  const [a, b, c] = p, [c1, c2, c3] = glow(p);
  const vars = {
    // glow mode
    '--c1': c1, '--c2': c2, '--c3': c3,
    // mountain scene: sky from the main colour, ridges stepping darker toward the front
    '--sky1': hsl(a, mute(a) * 0.8, 0.2), '--sky2': hsl(b, mute(b) * 0.9, 0.46), '--sun': hsl(c, mute(c) + 0.1, 0.72),
    '--m1': hsl(b, mute(b) * 0.7, 0.4), '--m2': hsl(a, mute(a) * 0.75, 0.3),
    '--m3': hsl(c, mute(c) * 0.7, 0.2), '--m4': hsl(a, mute(a) * 0.6, 0.11),
  };
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
}

/* ---------- mountain scene (fixed shape, colours from variables) ---------- */
function ridge(seed, base, amp, rough) {
  let x = seed * 9301 + 49297; const rnd = () => ((x = (x * 9301 + 49297) % 233280) / 233280);
  const pts = []; const ph = [rnd() * 6, rnd() * 6, rnd() * 6];
  for (let px = -20; px <= 1620; px += 20) {
    const y = base - amp * (0.55 * Math.sin(px / 260 + ph[0]) + 0.3 * Math.sin(px / 113 + ph[1]) + 0.15 * Math.sin(px / 47 + ph[2])) - rough * (rnd() - 0.5);
    pts.push(`${px},${y.toFixed(1)}`);
  }
  return `M-20,900 L${pts.join(' L')} L1620,900 Z`;
}
function sceneSvg() {
  return `<svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="sky1"/><stop offset=".75" class="sky2"/></linearGradient>
      <radialGradient id="sun" cx=".68" cy=".42" r=".35"><stop offset="0" class="sun" stop-opacity=".85"/><stop offset="1" class="sun" stop-opacity="0"/></radialGradient>
      <linearGradient id="mist" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity=".12"/></linearGradient>
    </defs>
    <rect width="1600" height="900" fill="url(#sky)"/>
    <rect width="1600" height="900" fill="url(#sun)"/>
    <path d="${ridge(3, 520, 150, 18)}" class="m1"/>
    <rect y="420" width="1600" height="220" fill="url(#mist)"/>
    <path d="${ridge(7, 610, 120, 14)}" class="m2"/>
    <rect y="520" width="1600" height="200" fill="url(#mist)"/>
    <path d="${ridge(11, 700, 95, 10)}" class="m3"/>
    <path d="${ridge(19, 800, 70, 8)}" class="m4"/>
  </svg>`;
}

/* ---------- your own photo (kept in this device's storage) ---------- */
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('crate', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbGet(k) { const db = await idb(); return new Promise(res => { const q = db.transaction('files').objectStore('files').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(null); }); }
async function idbPut(k, v) { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction('files', 'readwrite'); t.objectStore('files').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); }
let photoUrl = null;
async function loadPhoto() {
  try {
    const blob = await idbGet('bgPhoto');
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    photoUrl = blob ? URL.createObjectURL(blob) : null;
    document.getElementById('bgPhoto').style.backgroundImage = photoUrl ? `url("${photoUrl}")` : '';
    return !!photoUrl;
  } catch { return false; }
}

/* ---------- public ---------- */
function applyMode() {
  root.dataset.bg = state.mode;
  root.style.setProperty('--dim', String(state.dim));
  viz.setActive(state.mode === 'visual');
}
export const background = {
  get mode() { return state.mode; },
  get dim() { return state.dim; },
  init() {
    document.getElementById('bgScene').innerHTML = sceneSvg();
    applyColors(NEUTRAL); applyMode();
    if (state.mode === 'photo') loadPhoto().then(ok => { if (!ok) this.setMode('scene'); });
  },
  setMode(m) { state.mode = m; save(); applyMode(); if (m === 'photo') loadPhoto(); },
  setDim(v) { state.dim = v; save(); applyMode(); },
  async setPhoto(file) {
    if (!file || !file.type.startsWith('image/')) throw new Error('Pick an image file');
    await idbPut('bgPhoto', file);
    await loadPhoto();
    this.setMode('photo');
  },
  // Called when the song changes.
  fromArt(url) {
    if (!url) { applyColors(NEUTRAL); return; }
    const img = new Image(); img.crossOrigin = 'anonymous';
    img.onload = () => { try { applyColors(palette(img)); } catch { /* host blocks pixel reads: keep current colours */ } };
    img.src = url;
  },
  // A cover's three glow colours, without changing the page (console mode). Null when they can't be read.
  colorsOf: url => new Promise(done => {
    const img = new Image(); img.crossOrigin = 'anonymous';
    img.onload = () => { try { done(glow(palette(img))); } catch { done(null); } };
    img.onerror = () => done(null);
    img.src = url;
  }),
};
