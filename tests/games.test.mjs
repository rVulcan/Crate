// Unit tests for games in console mode: reading Steam's files, starting a game and noticing when it closes.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { parseVdf, libraryPaths, gameFrom, sortGames } = require('../electron/steam.js');
const { createGames, regReader } = require('../electron/games.js');

const manifest = (id, name, flags = 4, played = 0) => `"AppState"\n{\n\t"appid"\t\t"${id}"\n\t"name"\t\t"${name}"\n\t"StateFlags"\t\t"${flags}"\n\t"LastPlayed"\t\t"${played}"\n\t"UserConfig"\n\t{\n\t\t"name"\t\t"inner"\n\t}\n}\n`;
const FOLDERS = `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"\n\t\t"apps"\n\t\t{\n\t\t\t"10"\t\t"5"\n\t\t}\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"D:\\\\SteamLibrary"\n\t}\n}\n`;

/* ---- Steam's files ---- */
test('steam: library folders', () => assert.deepEqual(libraryPaths(FOLDERS), ['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary']));
test('steam: ready, needs an update, still downloading', () => {
  assert.deepEqual(gameFrom(manifest(570, 'Dota 2', 4, 1797953188)), { id: '570', name: 'Dota 2', updateNeeded: false, lastPlayed: 1797953188000 });
  assert.equal(gameFrom(manifest(570, 'Dota 2', 6)).updateNeeded, true);
  assert.equal(gameFrom(manifest(570, 'Dota 2', 1042)), null);
});
test("steam: its own support files are not a game", () => assert.equal(gameFrom(manifest(228980, 'Steamworks Common Redistributables')), null));
test('steam: names come out as written', () => {
  assert.equal(gameFrom(manifest(1, 'Battlefield™ V')).name, 'Battlefield™ V');
  assert.equal(gameFrom(manifest(1, 'Say \\"Hi\\" & <b>')).name, 'Say "Hi" & <b>');
});
test('steam: cut-off, empty or odd files never throw', () => {
  const whole = manifest(570, 'Dota 2');
  for (let i = 0; i <= whole.length; i++) { const g = gameFrom(whole.slice(0, i)); assert.ok(g === null || g.id === '570'); }
  for (const t of ['', '}}}{{{', '"a"', '"AppState" "x"', '"libraryfolders" { "0" "x" }', '"__proto__" { "x" "1" }']) { assert.equal(gameFrom(t), null); assert.deepEqual(libraryPaths(t), []); parseVdf(t); }
  assert.equal(({}).x, undefined);
  assert.equal(gameFrom(manifest('../5', 'x')), null);
});
test('steam: newest first, never played by name, no doubles', () => {
  const g = (id, name, lastPlayed) => ({ id, name, lastPlayed });
  assert.deepEqual(sortGames([g('1', 'Zed', 0), g('2', 'Old', 5), g('3', 'alpha', 0), g('4', 'New', 9), g('2', 'Old', 7)]).map(x => x.id), ['4', '2', '3', '1']);
});

/* ---- the Windows side ---- */
const STEAM = 'C:\\Steam', LIB = `${STEAM}\\steamapps`, ART = `${STEAM}\\appcache\\librarycache`;
function setup({ files, steam = 'C:/Steam', noOpen } = {}) {
  files ??= { [`${LIB}\\libraryfolders.vdf`]: FOLDERS.replace('C:\\\\Program Files (x86)\\\\Steam', 'C:\\\\Steam'), [`${LIB}\\appmanifest_570.acf`]: manifest(570, 'Dota 2', 4, 50), [`${LIB}\\appmanifest_10.acf`]: manifest(10, 'CS', 6),
    [`${ART}\\570\\library_600x900.jpg`]: 'cover', [`${ART}\\570\\abc\\library_hero.jpg`]: 'hero', [`${ART}\\570\\library_hero_blur.jpg`]: 'blur' };
  const t = { opened: [], sent: [], front: 0, now: 0, timer: null, reg: { Running: 0, Updating: 0 }, asked: 0 };
  const low = Object.fromEntries(Object.entries(files).map(([k, v]) => [k.toLowerCase(), [k, v]]));
  const fail = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
  const fsp = {
    async readFile(f) { return (low[f.toLowerCase()] || fail())[1]; },
    async readdir(d) {
      const pre = d.toLowerCase() + '\\', seen = new Map();
      for (const [k, [name]] of Object.entries(low)) if (k.startsWith(pre)) { const rest = name.slice(pre.length).split('\\'); seen.set(rest[0], rest.length > 1); }
      if (!seen.size) fail();
      return [...seen].map(([name, dir]) => ({ name, isDirectory: () => dir, isFile: () => !dir }));
    },
  };
  t.games = createGames({
    fsp, path: path.win32, key: 'KEY',
    readReg: async key => { t.asked++; if (key.endsWith('\\Steam')) return steam ? { SteamPath: steam } : {}; return t.reg; },
    openExternal: async u => { if (noOpen) throw new Error('no handler'); t.opened.push(u); }, send: s => t.sent.push(s), front: () => t.front++,
    now: () => t.now, setTimer: fn => (t.timer = fn), clearTimer: () => { t.timer = null; },
  });
  t.tick = async (ms = 2000) => { t.now += ms; const fn = t.timer; t.timer = null; await fn?.(); };
  t.states = () => t.sent.map(s => `${s.id} ${s.state}`);
  return t;
}

test('games: lists what is installed, skipping a drive that is not there', async () => {
  const { steam, games } = await setup().games.list();
  assert.equal(steam, true);
  assert.deepEqual(games, [
    { id: '570', name: 'Dota 2', updateNeeded: false, lastPlayed: 50000, art: '/game-art/KEY/570/cover', hero: '/game-art/KEY/570/hero' },
    { id: '10', name: 'CS', updateNeeded: true, lastPlayed: 0, art: '', hero: '' }]);
});
test('games: no Steam', async () => assert.deepEqual(await setup({ steam: null, files: {} }).games.list(), { steam: false, games: [], active: null }));
test('games: Steam is there but nothing can be read', async () => assert.rejects(setup({ files: {} }).games.list()));
test('games: starts only a game it has listed, and only through Steam', async () => {
  const t = setup();
  await assert.rejects(t.games.play('570'));                 // nothing listed yet
  await t.games.list();
  for (const bad of ['571', '570/../x', 570, null, ['570'], '__proto__']) await assert.rejects(t.games.play(bad));
  assert.deepEqual(t.opened, []);
  await t.games.play('570');
  assert.deepEqual(t.opened, ['steam://rungameid/570']);
  await t.games.play('570');                                 // a second press while it starts
  assert.equal(t.opened.length, 1);
});
test('games: art only with the right key, a listed game and a known picture', async () => {
  const t = setup(); await t.games.list();
  assert.equal(t.games.artFile('/game-art/KEY/570/cover'), `${ART}\\570\\library_600x900.jpg`);
  assert.equal(t.games.artFile('/game-art/KEY/570/hero'), `${ART}\\570\\abc\\library_hero.jpg`);
  for (const bad of ['/game-art/NOPE/570/cover', '/game-art/KEY/999/cover', '/game-art/KEY/10/cover', '/game-art/KEY/570/..', '/game-art/KEY/570/cover/../../x', '/game-art/KEY/570/constructor', '/game-art/']) assert.equal(t.games.artFile(bad), null);
});
test('games: starting, running, closed, once each, then stops looking', async () => {
  const t = setup(); await t.games.list(); await t.games.play('570');
  await t.tick(); await t.tick(); t.reg.Running = 1; await t.tick(); await t.tick();
  assert.equal((await t.games.list()).active.state, 'running');
  t.reg.Running = 0; await t.tick();
  assert.deepEqual(t.states(), ['570 starting', '570 running', '570 closed']);
  assert.equal(t.front, 1);
  assert.equal(t.timer, null);
  assert.equal((await t.games.list()).active, null);
});
test('games: gives up after 2 minutes, but not while Steam is updating the game', async () => {
  const t = setup(); await t.games.list(); await t.games.play('570');
  t.reg.Updating = 1; for (let i = 0; i < 100; i++) await t.tick();
  assert.deepEqual(t.states(), ['570 starting']);
  t.reg.Updating = 0; for (let i = 0; i < 59; i++) await t.tick();
  assert.deepEqual(t.states(), ['570 starting']);
  await t.tick(); await t.tick();
  assert.deepEqual(t.states(), ['570 starting', '570 failed']);
  assert.equal(t.timer, null); assert.equal(t.front, 0);
});
test('games: starting another game stops watching the first', async () => {
  const t = setup(); await t.games.list(); await t.games.play('570'); await t.games.play('10');
  t.reg.Running = 1; await t.tick(); t.reg.Running = 0; await t.tick();
  assert.deepEqual(t.states(), ['570 starting', '10 starting', '10 running', '10 closed']);
});
test('games: Steam cannot be opened', async () => {
  const t = setup({ noOpen: true }); await t.games.list();
  await assert.rejects(t.games.play('570'));
  assert.deepEqual(t.states(), ['570 starting', '570 failed']);
  assert.equal(t.timer, null);
});
test('games: reads what reg.exe prints', async () => {
  const out = '\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\\Apps\\1172470\r\n    Installed    REG_DWORD    0x1\r\n    Running    REG_DWORD    0x0\r\n    Name    REG_SZ    Apex Legends\r\n\r\n';
  assert.deepEqual(await regReader((f, a, o, cb) => cb(null, out), 'C:\\Windows')('k'), { Installed: 1, Running: 0, Name: 'Apex Legends' });
  assert.deepEqual(await regReader((f, a, o, cb) => cb(new Error('no key'), ''), 'C:\\Windows')('k'), {});
});

/* ---- the screens ---- */
import { gameLibrary, playState, playedText, gameScreens } from '../www/js/shell/games.js';
import { homeSources } from '../www/js/shell/sources.js';
const G = (id, name, lastPlayed = 0, more) => ({ id: String(id), name, lastPlayed, updateNeeded: false, art: '', hero: '', ...more });
const settle = () => new Promise(r => setTimeout(r, 5));
function fakeApi(games, active = null) {
  const a = { listed: 0, played: [], hear: null, stopped: 0, games, active,
    list: async () => { a.listed++; if (a.broken) throw new Error('x'); return { steam: a.games !== null, games: a.games || [], active: a.active }; },
    play: async id => { a.played.push(id); if (a.refuse) throw new Error('no'); }, onState: fn => { a.hear = fn; return () => a.stopped++; } };
  return a;
}
const bridge = { queue: () => [], playLog: () => [], now: () => ({}), recentAlbums: () => [] };
const homeGames = async lib => (await Promise.all(homeSources(bridge, lib).map(s => s.list()))).flat().filter(t => t.kind === 'game');

test('home: up to 4 games that were played, right after Continue Listening', async () => {
  const lib = gameLibrary(fakeApi([...Array(6)].map((_, i) => G(i + 1, `G${i + 1}`, 100 - i)).concat(G(9, 'Never'))));
  assert.deepEqual(await homeGames(lib), []);                // Home never waits for a sleeping drive
  await settle();
  assert.deepEqual((await homeGames(lib)).map(t => t.key), ['1', '2', '3', '4']);
  assert.deepEqual(homeSources(bridge, lib).map(s => s.id).slice(0, 2), ['continue', 'games']);
  const two = gameLibrary(fakeApi([G(1, 'A', 5), G(2, 'Never')])); await settle();
  assert.equal((await homeGames(two)).length, 1);
  assert.deepEqual(await homeGames(gameLibrary(undefined)), []);
  assert.deepEqual(await homeGames(undefined), []);
});
test('library: what the Games screen can be', async () => {
  const s = async api => { const l = gameLibrary(api); const first = l.status; await settle(); return [first, l.status]; };
  assert.deepEqual(await s(undefined), ['noapp', 'noapp']);
  assert.deepEqual(await s(fakeApi(null)), ['loading', 'nosteam']);
  assert.deepEqual(await s(fakeApi([])), ['loading', 'ready']);
  const bad = fakeApi([]); bad.broken = true; assert.deepEqual(await s(bad), ['loading', 'error']);
});
test('library: a failed refresh keeps the games already shown', async () => {
  const a = fakeApi([G(1, 'A')]), l = gameLibrary(a); await settle();
  a.broken = true; await l.refresh();
  assert.equal(l.status, 'ready'); assert.equal(l.games.length, 1);
});
test('play: Play, Starting, Running, Play again', async () => {
  const a = fakeApi([G(1, 'A'), G(2, 'B')]), l = gameLibrary(a); let told = 0; l.onChange(() => told++); await settle();
  const text = (g = l.games[0]) => playState(g, l.active).text;
  assert.equal(text(), 'Play');
  l.play('1'); assert.equal(text(), 'Starting…'); assert.equal(text(l.games[1]), 'Play');
  l.play('1'); assert.deepEqual(a.played, ['1']);
  a.hear({ id: '1', state: 'running' }); assert.equal(text(), 'Running');
  l.play('1'); assert.deepEqual(a.played, ['1']);
  const before = a.listed; a.hear({ id: '1', state: 'closed' }); assert.equal(text(), 'Play'); assert.equal(a.listed, before + 1);
  l.play('1'); a.hear({ id: '1', state: 'failed' });
  assert.equal(text(), 'Play'); assert.match(playState(l.games[0], l.active).note, /didn't start/);
  l.play('1'); assert.equal(text(), 'Starting…');
  assert.ok(told >= 6);
  l.close(); assert.equal(a.stopped, 1);
});
test('play: refused by the app, and still running when the shell opens again', async () => {
  const a = fakeApi([G(1, 'A')]), l = gameLibrary(a); await settle(); a.refuse = true;
  l.play('1'); await settle(); assert.match(playState(l.games[0], l.active).note, /didn't start/);
  const again = gameLibrary(fakeApi([G(1, 'A')], { id: '1', state: 'running' })); await settle();
  assert.equal(playState(again.games[0], again.active).text, 'Running');
});
test('play: says when Steam has to update first', () => assert.match(playState(G(1, 'A', 0, { updateNeeded: true }), null).note, /update/i));
test('last played, in words', () => {
  const now = new Date(2026, 11, 22, 9).getTime(), day = 864e5;
  assert.equal(playedText(0, now), 'Never played');
  assert.equal(playedText(new Date(2026, 11, 22, 0, 5).getTime(), now), 'Played today');
  assert.equal(playedText(new Date(2026, 11, 21, 23, 55).getTime(), now), 'Played yesterday');
  assert.match(playedText(now - 40 * day, now), /^Played .*12/);
});
test('screens: names are shown as text, every state has something to select', async () => {
  const evil = '<b onclick=x>"&', a = fakeApi([G(1, evil, 5, { art: '/a"b' })]), l = gameLibrary(a), ctx = { bridge, games: l, go() {} };
  const grid = gameScreens.games(ctx); await grid.load();
  assert.equal(grid.zones().filter(z => z.keys.length).length, 1);          // still loading
  await settle(); await grid.load();
  const page = gameScreens.game(ctx, { id: '1' }); await page.load();
  for (const h of [grid.html() + grid.rows('games', 0, 9), page.html()]) { assert.ok(!h.includes('<b onclick')); assert.ok(h.includes('&lt;b onclick')); }
  assert.deepEqual(grid.zones().map(z => z.keys), [['1']]);
  a.games = []; await l.refresh(); await page.load(); assert.equal(page.gone(), true);
  for (const api of [undefined, fakeApi(null), fakeApi([])]) { const s = gameScreens.games({ ...ctx, games: gameLibrary(api) }); await settle(); await s.load(); assert.equal(s.zones()[0].keys.length, 1); assert.ok(s.html().length > 50); }
});
