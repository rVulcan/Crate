// Turns controller state into actions with steady repeat. Pure logic (no DOM), so it can be unit-tested.
// Actions: up, down, left, right, select, back, menu, prevSection, nextSection.
const DIRS = new Set(['up', 'down', 'left', 'right']);
const ENGAGE = 0.5, RELEASE = 0.35;               // stick dead zone, with a gap so it can't flicker
export const REPEAT_DELAY = 400, REPEAT_EVERY = 110;

const dirOf = (x, y) => Math.abs(x) >= Math.abs(y) ? (x > 0 ? 'right' : 'left') : (y > 0 ? 'down' : 'up');

// held: the direction this stick was giving at the last check.
export function stickDir(x, y, held) {
  const size = Math.max(Math.abs(x), Math.abs(y));
  if (size >= ENGAGE) return dirOf(x, y);
  if (held && size >= RELEASE && dirOf(x, y) === held) return held;
  return null;
}

// Positions in the standard gamepad layout: 0 bottom, 1 right, 3 top, 4/5 bumpers, 12-15 D-pad.
const BUTTONS = { 0: 'select', 1: 'back', 3: 'menu', 4: 'prevSection', 5: 'nextSection', 12: 'up', 13: 'down', 14: 'left', 15: 'right' };
export function padActions(pad, stick) {
  const out = new Set(stick ? [stick] : []);
  for (const [i, action] of Object.entries(BUTTONS)) if (pad.buttons[i]?.pressed) out.add(action);
  return out;
}

// Which button prompts to show: 'ps' or 'xbox'. In Xbox mode a PlayStation-style controller only says "Xbox 360 Controller",
// so it gets Xbox prompts. 054c is Sony; the Raiju is Razer's PlayStation controller.
export function padKind(pad) {
  const id = pad.id || '';
  return !/xbox|xinput/i.test(id) && /\b054c\b|playstation|dualsense|dualshock|raiju/i.test(id) ? 'ps' : 'xbox';
}

// Call update() with everything held right now. Each press is emitted once; directions then repeat.
export function createRepeater(emit) {
  let due = new Map(), blocked = new Set(), blockNext = false;
  return {
    update(actions, now) {
      if (blockNext) { blocked = new Set(actions); blockNext = false; }
      for (const a of blocked) if (!actions.has(a)) blocked.delete(a);
      for (const a of due.keys()) if (!actions.has(a)) due.delete(a);
      for (const a of actions) {
        if (blocked.has(a)) continue;
        const at = due.get(a);
        if (at === undefined) { due.set(a, now + REPEAT_DELAY); emit(a); }
        else if (DIRS.has(a) && now >= at) { due.set(a, Math.max(at, now - REPEAT_EVERY / 2) + REPEAT_EVERY); emit(a); }
      }
    },
    // Whatever is held at the next update is ignored until it is let go.
    block() { due = new Map(); blockNext = true; },
  };
}
