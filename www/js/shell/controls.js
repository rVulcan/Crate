// Reads the controller and keyboard and sends actions to the shell. Timing rules live in input.js.
import { stickDir, padActions, padKind, createRepeater } from './input.js';

const KEYS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'select', Escape: 'back', q: 'menu', Q: 'menu', PageUp: 'prevSection', PageDown: 'nextSection' };
const FAST = 16, SLOW = 40, IDLE_AFTER = 10000;   // ms between controller checks: in use, and after 10 s without input

// emit(action, device) with device 'keys', 'ps' or 'xbox'. Returns the function that stops everything.
export function startControls(emit) {
  const off = new AbortController(), on = (t, type, fn, o = {}) => t.addEventListener(type, fn, { ...o, signal: off.signal });

  /* ---- keyboard ---- */
  const keys = new Set(), keyRepeat = createRepeater(a => emit(a, 'keys'));
  let keyTimer = 0;
  const keyTick = () => { keyRepeat.update(keys, performance.now()); if (!keys.size) { clearInterval(keyTimer); keyTimer = 0; } };
  const clearKeys = () => { keys.clear(); keyTick(); };
  on(window, 'keydown', e => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;        // leave Alt+F4 and friends alone
    e.stopImmediatePropagation();                          // normal Crate's shortcuts are off in console mode
    const a = KEYS[e.key]; if (!a) return;
    e.preventDefault();
    if (e.repeat) return;                                  // our own steady repeat instead of the system's
    keys.add(a); keyTick();
    if (keys.size && !keyTimer) keyTimer = setInterval(keyTick, 25);
  }, { capture: true });
  on(window, 'keyup', e => { const a = KEYS[e.key]; if (a && keys.delete(a)) keyTick(); }, { capture: true });

  /* ---- controller ---- */
  let kind = 'xbox';                                       // of the controller used last
  const padRepeat = createRepeater(a => emit(a, kind)), sticks = new Map();
  let timer = 0, lastInput = 0;
  const pads = () => [...(navigator.getGamepads?.() || [])].filter(p => p?.connected);
  // Only while this window is in front, so a controller used in a game doesn't also move the shell.
  const awake = () => !document.hidden && document.hasFocus();
  function poll() {
    timer = 0;
    const list = awake() ? pads() : [];
    if (!list.length) { sticks.clear(); padRepeat.block(); return; }   // starts again on focus or when one is plugged in
    const now = performance.now(), held = new Set();
    for (const p of list) {
      const dir = stickDir(p.axes[0] || 0, p.axes[1] || 0, sticks.get(p.index) || null);
      sticks.set(p.index, dir);
      const acts = padActions(p, dir);
      if (acts.size) kind = padKind(p);
      for (const a of acts) held.add(a);
    }
    if (held.size) lastInput = now;
    try { padRepeat.update(held, now); }
    finally { if (!off.signal.aborted) timer = setTimeout(poll, now - lastInput < IDLE_AFTER ? FAST : SLOW); }   // an error in a screen must not switch the controller off
  }
  // Anything already held (the button that opened the shell, or one pressed elsewhere) is ignored until let go.
  const wake = () => { if (timer || off.signal.aborted) return; padRepeat.block(); lastInput = performance.now(); poll(); };
  on(window, 'gamepadconnected', wake);
  on(window, 'gamepaddisconnected', e => sticks.delete(e.gamepad.index));
  on(window, 'focus', wake);
  on(window, 'blur', clearKeys);
  on(document, 'visibilitychange', () => { if (document.hidden) clearKeys(); else wake(); });
  wake();

  return () => { off.abort(); clearTimeout(timer); clearInterval(keyTimer); };
}
