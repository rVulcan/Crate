// Unit tests for games in console mode: reading Steam's files, starting a game and noticing when it closes.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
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
  const t = { opened: [], sent: [], front: 0, now: 0, timer: null, reg: { Running: 0, Updating: 0 }, regs: {}, hold: null, files };
  const low = t.low = Object.fromEntries(Object.entries(files).map(([k, v]) => [k.toLowerCase(), [k, v]]));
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
    readReg: async key => {
      if (t.regFails) throw new Error('timed out');
      if (key === 'HKCU\\Software\\Valve\\Steam') return steam ? { SteamPath: steam } : {};
      const id = key.match(/^HKCU\\Software\\Valve\\Steam\\Apps\\(\d+)$/)[1];
      if (t.hold) await t.hold;
      return { ...(t.regs[id] || t.reg) };
    },
    openExternal: async u => { if (noOpen) throw new Error('no handler'); t.opened.push(u); }, send: s => t.sent.push(s), front: force => { t.front++; t.forced = (t.forced || 0) + (force ? 1 : 0); },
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
  t.reg.Running = 0; for (let i = 0; i < 3; i++) await t.tick();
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
  assert.equal(t.front, 0);
});
test('games: starting another game stops watching the first', async () => {
  const t = setup(); await t.games.list(); await t.games.play('570');
  t.regs = { 570: { Running: 1 }, 10: { Running: 0 } };
  let go; t.hold = new Promise(r => (go = r));
  const pending = t.tick();                                  // still reading game 570...
  await t.games.play('10'); go(); t.hold = null; await pending;
  assert.deepEqual(t.states(), ['570 starting', '10 updating']);
  t.regs[10].Running = 1; await t.tick();
  assert.deepEqual(t.states(), ['570 starting', '10 updating', '10 running']);
});
test('games: a failed read or a short gap does not count as closed', async () => {
  const t = setup(); await t.games.list(); await t.games.play('570');
  t.reg.Running = 1; await t.tick();
  t.regFails = true; for (let i = 0; i < 10; i++) await t.tick();
  t.regFails = false; t.reg.Running = 0; await t.tick(); await t.tick();
  t.reg.Running = 1; await t.tick(); t.reg.Running = 0; await t.tick(); await t.tick();   // a launcher handing over
  assert.deepEqual(t.states(), ['570 starting', '570 running']); assert.equal(t.front, 0);
  await t.tick(); assert.equal(t.states().at(-1), '570 closed'); assert.equal(t.front, 1);
});
test('games: a slow start is still noticed after giving up, and Play works meanwhile', async () => {
  const t = setup(); await t.games.list(); await t.games.play('570');
  await t.tick(121000); assert.equal(t.states().at(-1), '570 failed');
  t.reg.Running = 1; await t.tick(); assert.equal(t.states().at(-1), '570 running');
  const u = setup(); await u.games.list(); await u.games.play('570'); await u.tick(121000); await u.games.play('570');
  assert.equal(u.opened.length, 2);
  await u.tick(121000); await u.tick(16 * 60000); assert.equal(u.timer, null);            // not for ever
});
const flags = (t, id, name, f) => { t.low[`${LIB}\\appmanifest_${id}.acf`.toLowerCase()][1] = manifest(id, name, f); };
test('update: asks Steam once, takes the screen back, and offers Play if Steam does not open the game', async () => {
  const t = setup(); await t.games.list(); await t.games.play('10');
  assert.deepEqual(t.opened, ['steam://rungameid/10']); assert.deepEqual(t.states(), ['10 updating']);
  t.reg.Updating = 1; flags(t, 10, 'CS', 1030); for (let i = 0; i < 30; i++) await t.tick();
  assert.equal(t.front, 3); assert.equal(t.forced, 3);        // only in the first seconds, while Steam opens its window
  t.reg.Updating = 0; await t.tick();                         // a pause between two parts of the update
  assert.deepEqual(t.states(), ['10 updating']);
  t.reg.Updating = 1; await t.tick(); t.reg.Updating = 0; flags(t, 10, 'CS', 4); await t.tick();
  assert.deepEqual(t.states(), ['10 updating', '10 opening']);
  for (let i = 0; i < 14; i++) await t.tick(); assert.equal(t.states().at(-1), '10 opening');
  await t.games.play('10'); assert.equal(t.opened.length, 1);   // Steam may still be opening it
  await t.tick(); await t.tick(); assert.deepEqual(t.states(), ['10 updating', '10 opening', '10 updated']);
  assert.equal(t.front, 3); assert.equal(t.opened.length, 1);
  await t.games.play('10'); assert.equal(t.states().at(-1), '10 starting');
});
test('update: over before the first look still brings Crate back', async () => {
  const t = setup(); await t.games.list(); await t.games.play('10'); flags(t, 10, 'CS', 4); await t.tick();
  assert.equal(t.states().at(-1), '10 opening'); assert.equal(t.forced, 1);
});
// What The Division 2 did: a short update, a permission prompt, and then Steam opened the game by itself.
const updated = async () => { const t = setup(); await t.games.list(); await t.games.play('10'); flags(t, 10, 'CS', 4); await t.tick(); return t; };
test('update: Steam opens the game itself, and Crate comes back when it closes', async () => {
  const t = await updated(); for (let i = 0; i < 4; i++) await t.tick();
  t.reg.Running = 1; await t.tick(); await t.games.play('10');
  t.reg.Running = 0; for (let i = 0; i < 3; i++) await t.tick();
  assert.deepEqual(t.states(), ['10 updating', '10 opening', '10 running', '10 closed']);
  assert.equal(t.opened.length, 1); assert.equal(t.front, 2); assert.equal(t.timer, null);
});
test('update: Steam opens the game after Crate already offers Play', async () => {
  const t = await updated(); await t.tick(31000); assert.equal(t.states().at(-1), '10 updated');
  await t.tick(200000); assert.equal(t.states().at(-1), '10 updated');                     // not "failed"
  t.reg.Running = 1; await t.games.play('10');                                             // before the next look
  assert.equal(t.opened.length, 1); assert.equal(t.states().at(-1), '10 running');
  t.reg.Running = 0; for (let i = 0; i < 3; i++) await t.tick(); assert.equal(t.states().at(-1), '10 closed');
  const u = await updated(); await u.tick(31000); await u.tick(16 * 60000); assert.equal(u.timer, null);   // not for ever
});
test('update: Crate did not know the game needed one', async () => {
  const t = setup(); await t.games.list(); flags(t, 570, 'Dota 2', 1030); await t.games.play('570');
  t.reg.Updating = 1; await t.tick(); assert.deepEqual(t.states(), ['570 starting', '570 updating']); assert.equal(t.forced, 1);
});
test('update: work before a normal start (shaders) does not pull Crate in front of the game', async () => {
  const t = setup(); await t.games.list(); await t.games.play('570'); t.reg.Updating = 1; await t.tick(); await t.tick();
  t.reg.Updating = 0; t.reg.Running = 1; await t.tick(); assert.deepEqual(t.states(), ['570 starting', '570 running']); assert.equal(t.front, 0);
});
test('update: never starts, or its file cannot be read', async () => {
  const t = setup(); await t.games.list(); await t.games.play('10');
  t.low[`${LIB}\\appmanifest_10.acf`.toLowerCase()][1] = ''; await t.tick(); assert.deepEqual(t.states(), ['10 updating']);
  await t.tick(121000); assert.equal(t.states().at(-1), '10 failed');
});
test('games: a failed registry read is an error, not "no Steam"', async () => { const t = setup(); t.regFails = true; await assert.rejects(t.games.list()); });
test('games: a file Steam is rewriting keeps its game; an uninstalled one goes', async () => {
  const t = setup(); await t.games.list(); const file = `${LIB}\\appmanifest_570.acf`.toLowerCase();
  t.low[file][1] = '"AppState"\n{\n\t"appid"'; assert.equal((await t.games.list()).games.length, 2);
  t.low[file][1] = manifest(570, 'Dota 2', 1042); assert.equal((await t.games.list()).games.length, 1);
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
  assert.deepEqual(await regReader((f, a, o, cb) => cb(Object.assign(new Error('no key'), { code: 1 }), ''), 'C:\\Windows')('k'), {});
  await assert.rejects(regReader((f, a, o, cb) => cb(Object.assign(new Error('timed out'), { code: null, killed: true }), ''), 'C:\\Windows')('k'));
});

/* ---- the app window's own rules (electron/main.js) ---- */
async function app() {
  const t = { opened: [], sent: [], ipc: {}, on: {}, did: [], url: 'http://127.0.0.1:43127/' };
  class BrowserWindow {
    static fromWebContents() { return t.win; }
    constructor() { t.win = this; t.min = false; t.focused = false; }
    webContents = { setWindowOpenHandler: f => (t.open = f), on: (n, f) => (t.on[n] = f), send: (...a) => t.sent.push(a), getURL: () => t.url };
    loadURL() {} isDestroyed() { return false; } isFullScreen() { return false; } setFullScreen() {} isMinimized() { return t.min; } once() {}
    minimize() { t.did.push('minimize'); } restore() { t.did.push('restore'); } show() { t.did.push('show'); } focus() { t.did.push('focus'); } isFocused() { return t.focused; } flashFrame(on) { t.did.push('flash ' + on); }
  }
  const electron = { BrowserWindow, app: { commandLine: { appendSwitch() {} }, userAgentFallback: '', requestSingleInstanceLock: () => true, on() {}, quit() {}, whenReady: () => Promise.resolve() },
    ipcMain: { on: (n, f) => (t.ipc[n] = f), handle: (n, f) => (t.ipc[n] = f) }, shell: { openExternal: u => t.opened.push(u) }, desktopCapturer: {}, dialog: {},
    session: { defaultSession: { setDisplayMediaRequestHandler() {}, setPermissionRequestHandler: f => (t.permission = f) } } };
  const http = { createServer: h => { t.http = h; return { once() {}, listen: (p, a, cb) => cb() }; } };
  const fs = { promises: {}, readFile: (f, cb) => { t.file = f; cb(null, 'data'); } };
  const own = { './games.js': { createGames: d => { t.deps = d; return { list: async () => 'list', play: async id => 'play ' + id, artFile: a => a === '/game-art/K/1/cover' ? 'C:\\art.jpg' : null }; }, regReader() {} } };
  vm.runInNewContext(readFileSync(new URL('../electron/main.js', import.meta.url), 'utf8'), { require: m => own[m] || { electron, http, fs, path: path.win32 }[m] || require(m), console: { log() {}, error() {} }, process: { env: {} }, URL, Buffer, setTimeout, clearTimeout, __dirname: 'C:\\app\\electron' });
  await new Promise(r => setTimeout(r, 10));
  t.get = url => { const r = {}; t.file = null; t.http({ url }, { writeHead: (c, h) => { r.code = c; r.type = h?.['Content-Type']; }, end() {} }); return { ...r, file: t.file }; };
  return t;
}
const frame = (url, parent = null) => ({ senderFrame: { url, parent } });
test("app: only Crate's own page may list or start games", async () => {
  const t = await app(), play = e => t.ipc['crate:games:play'](e, '1'), list = e => t.ipc['crate:games:list'](e);
  assert.equal(await play(frame('http://127.0.0.1:43127/?shell=1')), 'play 1'); assert.equal(await list(frame('http://127.0.0.1:43127/')), 'list');
  for (const e of [frame('https://accounts.spotify.com/'), frame('http://127.0.0.1:43127/', {}), frame('http://127.0.0.1:431279/'), frame('http://127.0.0.1:43127.evil.com/'), { senderFrame: null }]) { await assert.rejects(play(e)); await assert.rejects(list(e)); }
});
test('app: a page can open web links, never other programs', async () => {
  const t = await app();
  for (const url of ['steam://rungameid/570', 'file:///C:/x.exe', 'ms-settings:', 'javascript:1', 'nonsense']) assert.equal(t.open({ url }).action, 'deny');
  assert.deepEqual(t.opened, []);
  t.open({ url: 'https://github.com/' }); assert.deepEqual(t.opened, ['https://github.com/']);
  const may = p => { let r; t.permission(null, p, x => (r = x)); return r; };
  assert.equal(may('openExternal'), false); assert.equal(may('mediaKeySystem'), true); assert.equal(may('display-capture'), true);
});
test('app: game news goes only to Crate, not to a sign-in page', async () => {
  const t = await app(); t.deps.send({ id: '1', state: 'running' }); assert.equal(t.sent.length, 1);
  t.url = 'https://accounts.spotify.com/'; t.deps.send({ id: '1', state: 'closed' }); assert.equal(t.sent.length, 1);
});
test('app: comes back only in console mode, and does not pop up when minimised', async () => {
  const t = await app(), did = () => t.did.splice(0);
  t.deps.front(); assert.deepEqual(did(), []);
  t.ipc['crate:win']({}, 'full'); t.deps.front(); assert.deepEqual(did(), ['show', 'focus', 'flash true']);
  t.focused = true; t.deps.front(); assert.deepEqual(did(), ['show', 'focus']);
  t.min = true; t.deps.front(); assert.deepEqual(did(), ['flash true']); t.min = false;
  t.deps.front(true); await new Promise(r => setTimeout(r, 400)); assert.deepEqual(did(), ['show', 'focus']);
  t.focused = false; t.deps.front(true); await new Promise(r => setTimeout(r, 400));      // Windows refused the polite way
  assert.deepEqual(did(), ['show', 'focus', 'minimize', 'restore', 'focus', 'flash true']);
  t.on['did-navigate'](); t.deps.front(); assert.deepEqual(did(), []);      // reloaded: normal Crate is showing
});
test('app: the local server gives art and its own files, nothing else', async () => {
  const t = await app();
  assert.deepEqual(t.get('/game-art/K/1/cover'), { code: 200, type: 'image/jpeg', file: 'C:\\art.jpg' });
  assert.equal(t.get('/game-art/NO/1/cover').code, 404); assert.equal(t.get('/game-art/NO/1/cover').file, null);
  assert.deepEqual(t.get('/'), { code: 200, type: 'text/html; charset=utf-8', file: 'C:\\app\\www\\index.html' });
  assert.equal(t.get('/..%5c..%5csecret.txt').code, 404);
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
test('play: Update, Updating, then Play', async () => {
  const a = fakeApi([G(1, 'A', 0, { updateNeeded: true })]), l = gameLibrary(a); await settle();
  const st = () => playState(l.games[0], l.active);
  assert.equal(st().text, 'Update'); assert.match(st().note, /update/i);
  l.play('1'); assert.equal(st().text, 'Updating…'); l.play('1'); assert.deepEqual(a.played, ['1']);
  a.hear({ id: '1', state: 'failed' }); assert.equal(st().text, 'Update'); assert.match(st().note, /update didn't start/);
  l.play('1'); a.hear({ id: '1', state: 'opening' }); assert.equal(st().text, 'Starting…'); assert.match(st().note, /Update finished/);
  l.play('1'); assert.equal(a.played.length, 2);
  await settle(); const before = a.listed; a.hear({ id: '1', state: 'updated' });
  assert.equal(st().text, 'Play'); assert.match(st().note, /Ready to play/); assert.equal(a.listed, before + 1);
  l.play('1'); assert.equal(st().text, 'Starting…');
  l.close();
});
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
