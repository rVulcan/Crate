// Visualizer background: abstract shapes in the cover's colours that move with the music.
// In the Windows app it listens to what the PC is playing (system audio loopback, only measured for the
// animation, never recorded or sent anywhere). Spotify's protected audio can't be listened to elsewhere, so on
// Android and the web it follows a gentle made-up beat while a song plays.
// Styles: glow, rings, bars, horizon, orb, nebula.
// It draws at most 30 times a second, and stops after a short fade when the music pauses.
import { frameDue, frameMark, fadeLevel } from './viz-timing.js';
const root = document.documentElement;
const KEY = 'crate.viz';
export const STYLES = [['glow', 'Glow'], ['rings', 'Rings'], ['bars', 'Bars'], ['horizon', 'Horizon'], ['orb', 'Orb'], ['nebula', 'Nebula']];
const demo = new URLSearchParams(location.search).get('vizdemo');   // preview helper: ?vizdemo=<style>
let style = demo || (() => { try { return localStorage.getItem(KEY) || 'glow'; } catch { return 'glow'; } })();
let canvas = null, g = null, active = false, raf = 0, covered = false;
let pausedAt = demo ? null : -Infinity;   // null while music plays, otherwise when it paused
let analyser = null, stream = null, actx = null, asking = false;
const data = new Uint8Array(512);
let cols = [[90, 96, 120], [70, 74, 92], [110, 100, 92]], bg = [18, 18, 20], colAt = 0, lastStyle = '';
const sparks = [];
let clock = 0, lastFrame = 0, mark = 0;   // clock: animation time, which stands still while stopped

export const canHear = () => !!window.crateWin?.loopback;

function rgb(str) {
  // Let the canvas normalise any CSS colour (hsl(), rgb(), names) to #rrggbb, then read the numbers.
  g.fillStyle = '#000'; g.fillStyle = str || '#000';
  const s = g.fillStyle;
  if (s[0] === '#') return [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
  const m = s.match(/[\d.]+/g); return m ? m.slice(0, 3).map(Number) : [0, 0, 0];
}
const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
const lift = (c, k) => c.map(v => Math.min(255, v * k + 18));
const mix = (a, b, u) => a.map((v, i) => v + (b[i] - v) * u);

function readColors() {
  const cs = getComputedStyle(root);
  cols = ['--c1', '--c2', '--c3'].map(v => rgb(cs.getPropertyValue(v).trim()));
  bg = rgb(cs.getPropertyValue('--bg').trim());
}
function resize() {
  if (!canvas) return;
  const s = 0.5;   // drawn at half size: softer edges and cheap to draw
  canvas.width = Math.max(2, Math.ceil(innerWidth * 1.12 * s));
  canvas.height = Math.max(2, Math.ceil(innerHeight * 1.12 * s));
  lastStyle = '';
}

async function listen() {
  if (!canHear() || analyser || asking || !active) return;
  asking = true;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    stream.getVideoTracks().forEach(t => t.stop());           // only the sound is used
    const track = stream.getAudioTracks()[0];
    if (!track) throw new Error('no system audio');
    actx = new AudioContext();
    const src = actx.createMediaStreamSource(new MediaStream([track]));
    analyser = actx.createAnalyser(); analyser.fftSize = 1024; analyser.smoothingTimeConstant = 0.75;
    src.connect(analyser);                                    // not connected to the speakers: no echo
    track.addEventListener('ended', release);
    if (pausedAt != null || covered) actx.suspend();
  } catch (e) {
    console.warn('Visualizer can\'t listen to this PC\'s audio:', e);
    release();
  } finally { asking = false; }
}
function release() {
  stream?.getTracks().forEach(t => t.stop()); stream = null;
  analyser = null;
  actx?.close().catch(() => {}); actx = null;
}

// Fill `data` with the current spectrum (real, or a made-up one that follows a steady beat).
function spectrum(t) {
  if (analyser) { analyser.getByteFrequencyData(data); return; }
  const beat = Math.pow(Math.max(0, Math.sin(t * Math.PI * 1.9)), 6);
  for (let i = 0; i < 200; i++) {
    const shape = Math.exp(-i / 55) * 0.85 + 0.08;
    const wob = 0.5 + 0.5 * Math.sin(t * 1.4 + i * 0.09) * Math.sin(t * 0.6 - i * 0.045);
    const snare = Math.pow(Math.max(0, Math.sin(t * Math.PI * 0.95 + 1.2)), 10), hat = Math.pow(Math.max(0, Math.sin(t * Math.PI * 3.8)), 4);
    const kick = i < 6 ? beat * 0.7 : i < 20 ? beat * 0.15 : i < 60 ? snare * 0.35 : hat * 0.22;
    data[i] = Math.min(255, 255 * (shape * (0.45 + 0.4 * wob) + kick));
  }
}
const avg = (a, z) => { let s = 0; for (let i = a; i < z; i++) s += data[i]; return s / ((z - a) * 255); };
// smoothed value of the spectrum at position u (0..1 across bins lo..hi)
const at = (u, lo = 1, hi = 150) => { const x = lo + u * (hi - lo), i = x | 0, f = x - i; return (data[i] * (1 - f) + data[i + 1] * f) / 255; };

const soft = (u, lo, hi) => { let s = 0; for (let k = -2; k <= 2; k++) s += at(Math.max(0, Math.min(1, u + k * 0.02)), lo, hi); return s / 5; };
function clear(a = 1) {
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = rgba(bg, a); g.fillRect(0, 0, canvas.width, canvas.height);
}
function glowAt(x, y, r, c, a) {
  const gr = g.createRadialGradient(x, y, 0, x, y, r);
  gr.addColorStop(0, rgba(c, a)); gr.addColorStop(0.55, rgba(c, a * 0.32)); gr.addColorStop(1, rgba(c, 0));
  g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
}
function doSparks(Wd, Ht, mn, h, t, fromY = 0.55) {
  if (sparks.length < 140 && Math.random() < h * 1.4) {
    sparks.push({ x: Math.random() * Wd, y: Ht * (fromY + Math.random() * (1 - fromY)), v: (0.25 + Math.random()) * mn * 0.0035, r: mn * (0.003 + Math.random() * 0.005), life: 1 });
  }
  for (let i = sparks.length - 1; i >= 0; i--) {
    const p = sparks[i];
    p.y -= p.v * (1 + h * 2); p.x += Math.sin(t * 2 + i) * 0.3; p.life -= 0.006;
    if (p.life <= 0 || p.y < -10) { sparks.splice(i, 1); continue; }
    g.fillStyle = rgba([255, 255, 255], p.life * (0.25 + h * 0.5));
    g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fill();
  }
}

// Every style splits the sound into four bands and gives each moving part its own:
// B[0] bass · B[1] low mids · B[2] high mids · B[3] highs (see BANDS).
const draw = {
  // three drifting glows (bass, low mids, high mids), three ribbons (low mids, high mids, highs), sparks (highs)
  glow(t, Wd, Ht, mn, B) {
    clear(); g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 3; i++) {
      const e = B[i], a = t * (0.045 + i * 0.018) + i * 2.1;
      glowAt(Wd * (0.5 + 0.34 * Math.cos(a * 1.3 + i)), Ht * (0.5 + 0.3 * Math.sin(a)), mn * (0.42 + 0.1 * i) * (1 + e * 0.6), cols[i], 0.4 + e * 0.45);
    }
    g.lineCap = 'round';
    for (let k = 0; k < 3; k++) {
      const band = BANDS[k + 1], e = B[k + 1];
      const amp = Ht * (0.03 + e * 0.17) * (1 - k * 0.15), base = Ht * (0.56 + k * 0.08);
      g.beginPath();
      for (let s = 0; s <= 90; s++) {
        const u = s / 90, x = u * Wd;
        const y = base + Math.sin(u * 6.3 * (1 + k * 0.35) + t * (0.55 + k * 0.22)) * amp
          + Math.sin(u * 17 - t * 1.2 + k) * amp * 0.3 - soft(u, band.lo, band.hi) * band.gain * Ht * 0.08;
        s ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      g.lineWidth = Math.max(1.5, mn * (0.005 - k * 0.0008)) * (1 + e);
      g.strokeStyle = rgba(lift(cols[(k + 1) % 3], 1.5), 0.18 + e * 0.45);
      g.stroke();
    }
    doSparks(Wd, Ht, mn, B[3], t);
  },

  // rings from the middle out: bass, low mids, high mids, highs
  rings(t, Wd, Ht, mn, B) {
    clear(); g.globalCompositeOperation = 'lighter';
    const cx = Wd * 0.5, cy = Ht * 0.5;
    glowAt(cx, cy, mn * (0.5 + B[0] * 0.4), cols[0], 0.3 + B[0] * 0.45);
    for (let k = 0; k < 4; k++) {
      const band = BANDS[k], e = Math.min(1.3, B[k]);
      const r0 = mn * (0.15 + k * 0.09) * (1 + e * 0.22), n = 160, rot = t * (0.08 - k * 0.035);
      g.beginPath();
      for (let s = 0; s <= n; s++) {
        const u = s / n, sym = u < 0.5 ? u * 2 : (1 - u) * 2;          // mirrored so the ring closes smoothly
        const r = r0 + soft(sym, band.lo, band.hi) * band.gain * mn * (0.05 + k * 0.012) + Math.sin(u * Math.PI * (4 + k * 2) + t * 1.4 + k) * mn * 0.005 * (0.4 + e);
        const a = u * Math.PI * 2 + rot;
        const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
        s ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      g.closePath();
      g.lineWidth = Math.max(1.2, mn * (0.004 + e * 0.006));
      g.strokeStyle = rgba(lift(cols[k % 3], 1.5 + e * 0.5), 0.25 + e * 0.55);
      g.stroke();
    }
    doSparks(Wd, Ht, mn, B[3] * 0.5, t, 0.3);
  },

  // bars in four colour groups from the middle out (bass, low mids, high mids, highs); floor glow = bass
  bars(t, Wd, Ht, mn, B) {
    clear(); g.globalCompositeOperation = 'lighter';
    glowAt(Wd * 0.5, Ht * 0.72, mn * (0.6 + B[0] * 0.4), cols[0], 0.22 + B[0] * 0.35);
    const n = 48, gap = Wd / n, floor = Ht * 0.7, bw = gap * 0.56, half = n / 2;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(i + 0.5 - half) / half;                       // 0 at the middle, 1 at the edges
      const k = Math.min(3, Math.floor(d * 4)), band = BANDS[k], u = d * 4 - k;
      const v = Math.min(1.2, (soft(u, band.lo, band.hi) * band.gain * 0.7 + B[k] * 0.25) * [1, 0.85, 0.7, 0.55][k]);   // taller in the middle
      const hgt = (0.02 + v * 0.4) * Ht;
      const x = i * gap + (gap - bw) / 2, c = lift(cols[k % 3], 1.35 + B[k] * 0.4);
      const gr = g.createLinearGradient(0, floor - hgt, 0, floor);
      gr.addColorStop(0, rgba(c, 0.12 + B[k] * 0.2)); gr.addColorStop(1, rgba(c, 0.6 + B[k] * 0.25));
      g.fillStyle = gr; roundRect(x, floor - hgt, bw, hgt, bw / 2); g.fill();
      const rf = g.createLinearGradient(0, floor, 0, floor + hgt * 0.5);  // reflection
      rf.addColorStop(0, rgba(c, 0.22)); rf.addColorStop(1, rgba(c, 0));
      g.fillStyle = rf; g.fillRect(x, floor + 2, bw, hgt * 0.5);
    }
  },

  // sun = bass; hills from the back: highs, high mids, low mids, and the front hill = bass.
  // Each hill keeps its own smoothed outline (across the screen and over time) and is drawn as a curve,
  // so it rolls with the music instead of twitching.
  horizon(t, Wd, Ht, mn, B, dt) {
    clear(); g.globalCompositeOperation = 'source-over';
    const sky = g.createLinearGradient(0, 0, 0, Ht);
    sky.addColorStop(0, rgba(mix(bg, cols[0], 0.35), 1)); sky.addColorStop(0.7, rgba(mix(bg, cols[1], 0.6), 1));
    g.fillStyle = sky; g.fillRect(0, 0, Wd, Ht);
    g.globalCompositeOperation = 'lighter';
    glowAt(Wd * 0.66, Ht * 0.42, mn * (0.3 + B[0] * 0.3), lift(cols[2], 1.4), 0.5 + B[0] * 0.4);
    g.globalCompositeOperation = 'source-over';
    const N = HILL_PTS, ease = 1 - Math.pow(1 - 0.12, dt / 16.7);
    for (let k = 0; k < 4; k++) {
      const bi = 3 - k, band = BANDS[bi], e = B[bi], hill = hills[k];
      const base = Ht * (0.55 + k * 0.11), amp = Ht * (0.04 + k * 0.012) * (1 + e * 0.5), shade = 0.75 - k * 0.17;
      // music part of the outline: the band's spectrum laid out as a smooth back-and-forth (no seams)
      for (let i = 0; i <= N; i++) {
        const u = i / N, target = soft(tri(u * 1.6 + k * 0.37 + t * 0.015), band.lo, band.hi) * band.gain;
        hill[i] += (target - hill[i]) * ease;
      }
      for (let pass = 0; pass < 2; pass++) for (let i = 1; i < N; i++) hill[i] = (hill[i - 1] + hill[i] * 2 + hill[i + 1]) / 4;
      const y = i => {
        const u = i / N;
        return base - Math.sin(u * (4 + k) + k * 1.7 + t * 0.05 * (k + 1)) * amp - Math.sin(u * 13 + k * 3 + t * 0.03) * amp * 0.25
          - hill[i] * Ht * 0.07 - e * Ht * 0.03;
      };
      g.beginPath(); g.moveTo(0, Ht); g.lineTo(0, y(0));
      for (let i = 0; i < N; i++) {                                      // curve through the midpoints: no corners
        const x0 = i / N * Wd, x1 = (i + 1) / N * Wd, y0 = y(i), y1 = y(i + 1);
        g.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
      }
      g.lineTo(Wd, y(N)); g.lineTo(Wd, Ht); g.closePath();
      g.fillStyle = rgba(lift(mix(bg, cols[(k + 1) % 3], shade * 0.8), 1 + e * 0.35), 1);
      g.fill();
    }
  },

  // main shape = bass, echoes = low mids and high mids, sparks = highs
  orb(t, Wd, Ht, mn, B) {
    clear(); g.globalCompositeOperation = 'lighter';
    const cx = Wd * 0.5, cy = Ht * 0.52;
    for (let e = 2; e >= 0; e--) {
      const band = BANDS[e], lv = B[e];
      const r0 = mn * (0.24 + e * 0.06) * (1 + lv * 0.3), n = 120;
      g.beginPath();
      for (let s = 0; s <= n; s++) {
        const u = s / n, a = u * Math.PI * 2 + t * 0.1 * (e % 2 ? -1 : 1);
        const wob = Math.sin(a * (3 + e) + t * 0.9 + e) * 0.06 + Math.sin(a * 5 - t * 1.3) * 0.035;
        const sym = u < 0.5 ? u * 2 : (1 - u) * 2;
        const r = r0 * (1 + wob * (0.5 + lv) + soft(sym, band.lo, band.hi) * band.gain * 0.22);
        const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
        s ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      g.closePath();
      const gr = g.createRadialGradient(cx - r0 * 0.3, cy - r0 * 0.35, r0 * 0.1, cx, cy, r0 * 1.3);
      gr.addColorStop(0, rgba(lift(cols[e % 3], 1.6 + lv * 0.4), e ? 0.12 + lv * 0.18 : 0.65 + lv * 0.3));
      gr.addColorStop(1, rgba(lift(cols[(e + 1) % 3], 1.2), e ? 0.04 + lv * 0.06 : 0.25));
      g.fillStyle = gr; g.fill();
    }
    doSparks(Wd, Ht, mn, B[3] * 0.7, t, 0.2);
  },

  // four swarms of particles, one per band: each swarm's size, glow and speed follow its band
  nebula(t, Wd, Ht, mn, B) {
    if (lastStyle !== 'nebula') { clear(); motes.length = 0; }
    clear(0.1); g.globalCompositeOperation = 'lighter';
    glowAt(Wd * 0.35, Ht * 0.4, mn * 0.6, cols[0], 0.012 + B[0] * 0.02); glowAt(Wd * 0.7, Ht * 0.65, mn * 0.55, cols[2], 0.01 + B[2] * 0.018);   // trails build up, so keep these faint
    while (motes.length < 360) motes.push({ x: Math.random() * Wd, y: Math.random() * Ht, k: motes.length % 4, s: 0.5 + Math.random() });
    for (const p of motes) {
      const e = B[p.k], sp = mn * 0.0016 * (0.35 + e * 2.2);
      const a = Math.sin(p.x / Wd * 3.1 + t * 0.15) * 2.2 + Math.cos(p.y / Ht * 2.7 - t * 0.12) * 2.2 + p.k * 0.8;
      p.x += Math.cos(a) * sp * p.s; p.y += Math.sin(a) * sp * p.s;
      if (p.x < 0) p.x += Wd; if (p.x > Wd) p.x -= Wd; if (p.y < 0) p.y += Ht; if (p.y > Ht) p.y -= Ht;
      g.fillStyle = rgba(lift(cols[p.k % 3], 1.5 + (p.k === 3 ? 0.4 : 0)), 0.04 + e * 0.14);
      g.beginPath(); g.arc(p.x, p.y, mn * 0.0022 * p.s * (1 + e * (p.k ? 0.8 : 1.4)), 0, Math.PI * 2); g.fill();
    }
  },
};
const motes = [];
const HILL_PTS = 48;
const hills = Array.from({ length: 4 }, () => new Float32Array(HILL_PTS + 1));
const tri = x => 1 - Math.abs((((x % 2) + 2) % 2) - 1);     // 0→1→0→1… with no jumps
// The four bands (bins are about 47 Hz each): bass, low mids, high mids, highs, with extra boost for the quieter highs.
const BANDS = [{ lo: 1, hi: 5, gain: 1 }, { lo: 5, hi: 20, gain: 1.15 }, { lo: 20, hi: 60, gain: 1.6 }, { lo: 60, hi: 180, gain: 2.6 }];
const bandLvl = [0, 0, 0, 0];
function bandLevels(dt = 16.7) {
  const up = 1 - Math.pow(0.5, dt / 16.7), down = 1 - Math.pow(0.9, dt / 16.7);   // same feel at 60, 120 or 144 Hz
  BANDS.forEach((band, k) => {
    const e = Math.min(1.4, avg(band.lo, band.hi) * band.gain);
    bandLvl[k] += (e - bandLvl[k]) * (e > bandLvl[k] ? up : down);   // quick to rise, slow to fall
  });
  return bandLvl;
}
function roundRect(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2); g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.lineTo(x + w, y + h); g.lineTo(x, y + h); g.arcTo(x, y, x + r, y, r); g.closePath();
}

// Ask for a frame. While paused this draws one still picture and stops again (see frame).
function kick() { if (active && !covered && !raf) raf = requestAnimationFrame(frame); }
function halt() { cancelAnimationFrame(raf); raf = 0; }
function frame(now) {
  raf = 0;
  if (!active || covered || !g) return;
  if (document.hidden || !frameDue(now, mark)) return kick();
  mark = frameMark(now, mark);
  const level = fadeLevel(now, pausedAt), dt = Math.min(64, Math.max(1, now - lastFrame)); lastFrame = now;
  if (now - colAt > 250 || !level) { colAt = now; readColors(); }
  // Nebula is made of trails, so a still picture needs a few passes to build them up.
  const passes = !level && style === 'nebula' && lastStyle !== 'nebula' ? 40 : 1;
  for (let i = 0; i < passes; i++) paint(level, dt);
  if (level) kick(); else actx?.suspend();
}
function paint(level, dt) {
  clock += dt;
  const t = clock / 1000;
  if (level) spectrum(t); else { data.fill(0); bandLvl.fill(0); sparks.length = 0; }
  if (level < 1) for (let i = 0; i < data.length; i++) data[i] *= level;
  (draw[style] || draw.glow)(t, canvas.width, canvas.height, Math.min(canvas.width, canvas.height), bandLevels(dt), dt);
  lastStyle = style;
}

export const viz = {
  canHear,
  get style() { return style; },
  get hearing() { return !!analyser; },
  setStyle(s) { if (!draw[s]) return; style = s; sparks.length = 0; try { localStorage.setItem(KEY, s); } catch {} kick(); },
  setPlaying(p) {
    if (demo) return;
    if (p) { pausedAt = null; if (!covered) actx?.resume(); }
    else if (pausedAt == null) pausedAt = performance.now();
    kick();
  },
  // Something opaque is in front (console mode): stop drawing, but keep the permission to listen.
  setCovered(on) {
    covered = !!on;
    if (covered) { halt(); actx?.suspend(); return; }
    if (pausedAt == null) actx?.resume();
    kick();
  },
  // Turn on/off with the background mode. Listening needs a click first (browser rule), see listen().
  setActive(on) {
    active = !!on;
    if (active) {
      if (!canvas) {
        canvas = document.getElementById('bgViz'); g = canvas.getContext('2d');
        resize(); addEventListener('resize', () => { resize(); kick(); });
        matchMedia('(prefers-color-scheme: light)').addEventListener('change', kick);   // the background colour changed
        // Chromium only lets an app start listening right after a click, so try again on the next click.
        addEventListener('pointerdown', () => { if (active && !covered && !analyser) listen(); }, { capture: true, passive: true });
      }
      kick();
    } else {
      halt(); release();
    }
  },
  listen,
};
