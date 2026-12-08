// Visualizer background: soft abstract shapes in the cover's colours that move with the music.
// In the Windows app it listens to what the PC is playing (system audio loopback, analysed only, never recorded
// or sent anywhere). Spotify's protected audio can't be listened to elsewhere, so on Android and the web it
// breathes to a gentle steady pulse while a song plays.
const root = document.documentElement;
let canvas = null, g = null, active = false, raf = 0, playing = false;
let analyser = null, data = null, stream = null, actx = null, asking = false;
let cols = [[90, 96, 120], [70, 74, 92], [110, 100, 92]], bg = [18, 18, 20], colAt = 0;
const lvl = { b: 0, m: 0, h: 0 };
const sparks = [];
const t0 = performance.now();

export const canHear = () => !!window.crateWin?.loopback;

function rgb(str) {
  // Let the canvas normalise any CSS colour (hsl(), rgb(), names) to #rrggbb, then read the numbers.
  g.fillStyle = '#000'; g.fillStyle = str || '#000';
  const s = g.fillStyle;
  if (s[0] === '#') return [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
  const m = s.match(/[\d.]+/g); return m ? m.slice(0, 3).map(Number) : [0, 0, 0];
}
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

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
    data = new Uint8Array(analyser.frequencyBinCount);
    track.addEventListener('ended', release);
  } catch (e) {
    console.warn('Visualizer can\'t listen to this PC\'s audio:', e);
    release();
  } finally { asking = false; }
}
function release() {
  stream?.getTracks().forEach(t => t.stop()); stream = null;
  analyser = null; data = null;
  actx?.close().catch(() => {}); actx = null;
}

function levels(t) {
  let b, m, h;
  if (analyser) {
    analyser.getByteFrequencyData(data);
    const avg = (a, z) => { let s = 0; for (let i = a; i < z; i++) s += data[i]; return s / ((z - a) * 255); };
    b = avg(1, 6); m = avg(6, 48); h = avg(48, 160);          // ~45-280 Hz, 280 Hz-2 kHz, 2-7.5 kHz
  } else {
    const p = playing ? 1 : 0.3, beat = Math.pow(Math.max(0, Math.sin(t * Math.PI * 1.9)), 8);
    b = p * (0.28 + 0.32 * beat); m = p * (0.32 + 0.12 * Math.sin(t * 0.7)); h = p * (0.18 + 0.1 * Math.sin(t * 1.3 + 1));
  }
  // quick to rise, slow to fall
  for (const [k, v] of [['b', b], ['m', m], ['h', h]]) lvl[k] += (v - lvl[k]) * (v > lvl[k] ? 0.45 : 0.08);
  return lvl;
}

function frame(now) {
  raf = requestAnimationFrame(frame);
  if (document.hidden || !g) return;
  if (now - colAt > 250) { colAt = now; readColors(); }
  const t = (now - t0) / 1000, Wd = canvas.width, Ht = canvas.height, mn = Math.min(Wd, Ht);
  const { b, m, h } = levels(t);

  g.globalCompositeOperation = 'source-over';
  g.fillStyle = rgba(bg, 1); g.fillRect(0, 0, Wd, Ht);
  g.globalCompositeOperation = 'lighter';

  // three slow, drifting glows that swell with the bass
  for (let i = 0; i < 3; i++) {
    const a = t * (0.045 + i * 0.018) + i * 2.1;
    const x = Wd * (0.5 + 0.34 * Math.cos(a * 1.3 + i)), y = Ht * (0.5 + 0.3 * Math.sin(a));
    const r = mn * (0.42 + 0.1 * i) * (1 + b * 0.6);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, rgba(cols[i], 0.5 + b * 0.35));
    gr.addColorStop(0.55, rgba(cols[i], 0.16 + b * 0.12));
    gr.addColorStop(1, rgba(cols[i], 0));
    g.fillStyle = gr; g.fillRect(0, 0, Wd, Ht);
  }

  // flowing ribbons shaped by the music
  g.lineCap = 'round';
  for (let k = 0; k < 3; k++) {
    const amp = Ht * (0.035 + m * 0.17) * (1 - k * 0.18), base = Ht * (0.56 + k * 0.08);
    g.beginPath();
    for (let s = 0; s <= 90; s++) {
      const u = s / 90, x = u * Wd;
      const f = data ? data[2 + Math.floor(u * 100)] / 255 : 0;
      const y = base + Math.sin(u * 6.3 * (1 + k * 0.35) + t * (0.55 + k * 0.22)) * amp
        + Math.sin(u * 17 - t * 1.2 + k) * amp * 0.3 - f * Ht * 0.09 * (1 - k * 0.25);
      s ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.lineWidth = Math.max(1.5, mn * (0.006 - k * 0.0012)) * (1 + m);
    g.strokeStyle = rgba(cols[(k + 1) % 3].map(c => Math.min(255, c * 1.5)), 0.2 + m * 0.35);
    g.stroke();
  }

  // sparks rise with the highs
  if (sparks.length < 140 && Math.random() < h * 1.4) {
    sparks.push({ x: Math.random() * Wd, y: Ht * (0.55 + Math.random() * 0.45), v: (0.25 + Math.random()) * mn * 0.0035, r: mn * (0.003 + Math.random() * 0.005), life: 1 });
  }
  for (let i = sparks.length - 1; i >= 0; i--) {
    const p = sparks[i];
    p.y -= p.v * (1 + h * 2); p.x += Math.sin(t * 2 + i) * 0.3; p.life -= 0.006;
    if (p.life <= 0 || p.y < -10) { sparks.splice(i, 1); continue; }
    g.fillStyle = rgba([255, 255, 255], p.life * (0.25 + h * 0.5));
    g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fill();
  }
}

export const viz = {
  canHear,
  get hearing() { return !!analyser; },
  setPlaying(p) { playing = !!p; },
  // Turn on/off with the background mode. Listening needs a click first (browser rule), see listen().
  setActive(on) {
    active = !!on;
    if (active) {
      if (!canvas) {
        canvas = document.getElementById('bgViz'); g = canvas.getContext('2d');
        resize(); addEventListener('resize', resize);
        // Chromium only lets an app start listening right after a click, so try again on the next click.
        addEventListener('pointerdown', () => { if (active && !analyser) listen(); }, { capture: true, passive: true });
      }
      if (!raf) raf = requestAnimationFrame(frame);
    } else {
      cancelAnimationFrame(raf); raf = 0; release();
    }
  },
  listen,
};
