// Unit tests for Crate Shell (console mode) and the visualizer's timing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { frameDue, frameMark, fadeLevel } from '../www/js/viz-timing.js';
import { move, restore } from '../www/js/shell/focus.js';
import { stickDir, padActions, padKind, createRepeater } from '../www/js/shell/input.js';
import { resumeIndex, homeSources } from '../www/js/shell/sources.js';

/* ---- visualizer timing ---- */
test('visualizer: capped at 30 fps', () => {
  assert.equal(frameDue(16.7, 0), false);
  assert.equal(frameDue(33.3, 0), true);
});
test('visualizer: never more than 30 frames in a second, on any screen', () => {
  for (const hz of [60, 75, 120, 144, 165, 240, 500]) {
    let last = 0, n = 0;
    for (let i = 1; i <= hz * 10; i++) { const now = i * 1000 / hz; if (frameDue(now, last)) { n++; last = frameMark(now, last); } }
    assert.ok(n <= 301 && n >= 290, `${hz} Hz drew ${n / 10} a second`);
  }
});
test('visualizer: no catch-up burst after a long stop', () => { assert.equal(frameMark(9000, 0), 9000); });
test('visualizer: fades out, then stops', () => {
  assert.equal(fadeLevel(1000, null), 1);
  assert.equal(fadeLevel(1400, 1000), 0.5);
  assert.equal(fadeLevel(1800, 1000), 0);
  assert.equal(fadeLevel(990, 1000), 1);
});

/* ---- button prompts ---- */
test('prompts: PlayStation only when the controller registers as one', () => {
  const kind = id => padKind({ id });
  for (const id of ['DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)', 'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)',
    '054c-0ce6-DualSense Wireless Controller', 'Razer Raiju V3 Pro (Vendor: 1532 Product: 1026)', 'PLAYSTATION(R)3 Controller']) assert.equal(kind(id), 'ps', id);
  for (const id of ['Xbox 360 Controller (XInput STANDARD GAMEPAD)', 'xinput', 'Razer Raiju (XInput STANDARD GAMEPAD)', 'Razer Wolverine (Vendor: 1532 Product: 0a14)', '', undefined]) assert.equal(kind(id), 'xbox', String(id));
});

/* ---- focus ---- */
const zones = [
  { id: 'tabs', count: 3, cols: 3, down: 'grid' },
  { id: 'grid', count: 8, cols: 6, up: 'tabs' },
];
test('focus: moves inside a grid and stops at the edges', () => {
  assert.deepEqual(move(zones, { zone: 'grid', index: 0 }, 'right', {}), { zone: 'grid', index: 1 });
  assert.deepEqual(move(zones, { zone: 'grid', index: 0 }, 'left', {}), { zone: 'grid', index: 0 });
  assert.deepEqual(move(zones, { zone: 'grid', index: 5 }, 'right', {}), { zone: 'grid', index: 5 });
  assert.deepEqual(move(zones, { zone: 'grid', index: 5 }, 'down', {}), { zone: 'grid', index: 7 });   // short last row
  assert.deepEqual(move(zones, { zone: 'grid', index: 7 }, 'down', {}), { zone: 'grid', index: 7 });
});
test('focus: entering a zone returns to its last item', () => {
  assert.deepEqual(move(zones, { zone: 'grid', index: 2 }, 'up', { tabs: 1 }), { zone: 'tabs', index: 1 });
  assert.deepEqual(move(zones, { zone: 'grid', index: 2 }, 'up', { tabs: 9 }), { zone: 'tabs', index: 2 });
});
test('focus: skips an empty zone, and never lands in one', () => {
  const z = [{ id: 'a', count: 1, cols: 1, down: 'b' }, { id: 'b', count: 0, cols: 1, down: 'c' }, { id: 'c', count: 2, cols: 1 }];
  assert.deepEqual(move(z, { zone: 'a', index: 0 }, 'down', {}), { zone: 'c', index: 0 });
  assert.deepEqual(move(z.slice(0, 2), { zone: 'a', index: 0 }, 'down', {}), { zone: 'a', index: 0 });
});
test('focus restore: same item, else nearest, else first', () => {
  assert.equal(restore(['x', 'a', 'b'], { key: 'a', index: 0 }), 1);
  assert.equal(restore(['x', 'y'], { key: 'gone', index: 5 }), 1);
  assert.equal(restore(['x'], null), 0);
  assert.equal(restore([], { key: 'a', index: 2 }), -1);
});
test('focus restore: the same song twice in a list keeps its own place', () => {
  assert.equal(restore(['a', 'b', 'a'], { key: 'a', index: 2 }), 2);
});

/* ---- controller and keyboard timing ---- */
test('stick: drift is ignored, and release needs a clear return', () => {
  assert.equal(stickDir(0.2, 0.1, null), null);
  assert.equal(stickDir(0.6, 0.1, null), 'right');
  assert.equal(stickDir(0.4, 0, 'right'), 'right');
  assert.equal(stickDir(0.3, 0, 'right'), null);
  assert.equal(stickDir(-0.2, -0.9, null), 'up');
  assert.equal(stickDir(-0.9, 0, 'right'), 'left');
});
test('pad: standard buttons map to actions; a pad with missing parts is fine', () => {
  const pad = (...on) => ({ axes: [0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: on.includes(i) })) });
  assert.deepEqual([...padActions(pad(0, 13), null)].sort(), ['down', 'select']);
  assert.deepEqual([...padActions(pad(1, 3, 4, 5), null)].sort(), ['back', 'menu', 'nextSection', 'prevSection']);
  assert.deepEqual([...padActions({ axes: [], buttons: [] }, null)], []);
});
test('repeat: once, then steady after a delay; select never repeats', () => {
  const out = [], r = createRepeater(a => out.push(a));
  for (const t of [0, 399, 400, 509, 510]) r.update(new Set(['down', 'select']), t);
  assert.equal(out.filter(a => a === 'down').length, 3);
  assert.equal(out.filter(a => a === 'select').length, 1);
});
test('repeat: a long gap between checks gives one move, not a burst', () => {
  const out = [], r = createRepeater(a => out.push(a));
  r.update(new Set(['down']), 0); r.update(new Set(['down']), 5000); r.update(new Set(['down']), 5016);
  assert.equal(out.length, 2);
});
test('held buttons are ignored after block() until released', () => {
  const out = [], r = createRepeater(a => out.push(a));
  r.block(); r.update(new Set(['select']), 0); assert.deepEqual(out, []);
  r.update(new Set(), 10); r.update(new Set(['select']), 20); assert.deepEqual(out, ['select']);
});

/* ---- home tiles ---- */
const q = ['a', 'b', 'c'].map(id => ({ provider: 'spotify', id, title: id, artist: 'x' }));
const bridgeOf = over => ({ now: () => ({ track: null }), queue: () => [], recentAlbums: () => [], playLog: () => [], ...over });
const tilesOf = async b => (await Promise.all(homeSources(b).map(s => s.list()))).flat();
test('continue: resumes at the last played song still in the queue', () => {
  assert.equal(resumeIndex(q, [['spotify:a'], ['spotify:b'], ['spotify:zzz']]), 1);
  assert.equal(resumeIndex(q, []), 0);
  assert.equal(resumeIndex([], []), -1);
});
test('home: works with an empty library', async () => {
  const tiles = await tilesOf(bridgeOf());
  assert.deepEqual(tiles.map(t => t.title), ['Continue Listening', 'Games', 'Music', 'Web', 'Settings']);
  assert.equal(tiles[0].sub, 'Nothing to continue yet. Pick something in Music.');
});
test('home: at most 8 recent albums, after Continue Listening', async () => {
  const albums = Array.from({ length: 12 }, (_, i) => ({ id: `spotify:${i}`, name: `Album ${i}`, by: 'x' }));
  const tiles = await tilesOf(bridgeOf({ recentAlbums: () => albums }));
  assert.equal(tiles.filter(t => t.kind === 'album').length, 8);
  assert.equal(tiles[1].title, 'Album 0');
});
test('continue: what opening it does in each state', () => {
  const run = over => { const did = []; const b = bridgeOf({ playIndex: i => did.push(`play ${i}`), toggle: () => did.push('toggle'), ...over });
    homeSources(b)[0].open(null, { bridge: b, go: n => did.push(`go ${n}`), openQuick: () => did.push('quick') }); return did; };
  assert.deepEqual(run({}), ['go music']);
  assert.deepEqual(run({ queue: () => q, playLog: () => [['spotify:b']] }), ['play 1']);
  assert.deepEqual(run({ now: () => ({ track: q[0], paused: true }) }), ['toggle']);
  assert.deepEqual(run({ now: () => ({ track: q[0], paused: false }) }), ['quick']);
});
