// Installed Steam games for console mode: lists them, starts one through Steam, and notices when it closes.
// Only reads Steam's files, and never the ones with account details. Never starts a game's program itself and never
// touches a running game: whether it runs is what Steam writes in the registry.
const { libraryPaths, gameFrom, sortGames } = require('./steam.js');

const STEAM_KEY = 'HKCU\\Software\\Valve\\Steam';
const LOOK_EVERY = 2000, GIVE_UP = 120000, FORGET = 900000;   // still looks for 15 minutes after giving up
const OPENS = 30000;                                          // how long Steam gets to open a game by itself after updating it
const BACK = 3;                                               // looks during which Crate takes the screen back from Steam
const GONE = 3;                                               // looks in a row; launchers leave short gaps
const PICTURES = { cover: ['library_600x900.jpg', 'library_capsule.jpg'], hero: ['library_hero.jpg'] };

// Everything from outside comes in here, so it can be tested without Steam:
//   readReg(key) -> { name: value }   send({ id, state }) tells the page   front(force) brings Crate's window forward
//   key: a secret made at each start, so a website can't ask Crate's local address which games are installed
function createGames({ fsp, path, readReg, openExternal, send, front, key, now, setTimer, clearTimer }) {
  let known = new Map(), files = new Map(), art = new Map(), watch = null, timer = null;

  async function pictures(dir) {
    const ls = d => fsp.readdir(d, { withFileTypes: true }).catch(() => []);
    const top = await ls(dir), files = new Map();
    // Newer pictures are one folder down, in folders with random-looking names.
    const inner = await Promise.all(top.filter(e => e.isDirectory()).map(async e => (await ls(path.join(dir, e.name))).filter(f => f.isFile()).map(f => [f.name, path.join(dir, e.name, f.name)])));
    for (const [name, file] of [...top.filter(e => e.isFile()).map(e => [e.name, path.join(dir, e.name)]), ...inner.flat()]) if (!files.has(name)) files.set(name, file);
    const out = new Map();
    for (const [kind, names] of Object.entries(PICTURES)) { const hit = names.find(n => files.has(n)); if (hit) out.set(kind, files.get(hit)); }
    return out;
  }

  async function list() {
    const active = () => watch && { id: watch.id, state: watch.state };
    const { SteamPath } = await readReg(STEAM_KEY);
    if (!SteamPath) return { steam: false, games: [], active: active() };
    const steam = path.normalize(SteamPath);
    const text = await fsp.readFile(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8').catch(() => '');
    const libs = [...new Map([steam, ...libraryPaths(text)].map(p => [path.normalize(p).toLowerCase(), path.normalize(p)])).values()];
    let read = 0;
    const found = await Promise.all(libs.map(async lib => {
      const dir = path.join(lib, 'steamapps');
      let names; try { names = await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; }   // that drive isn't there
      read++;
      return Promise.all(names.filter(e => /^appmanifest_\d+\.acf$/i.test(e.name)).map(async e => {
        const file = path.join(dir, e.name), text = await fsp.readFile(file, 'utf8').catch(() => '');
        files.set(e.name.match(/\d+/)[0], file);
        // Half a file: Steam is writing it right now, so go by what it said last time.
        return /"StateFlags"/.test(text) ? gameFrom(text) : known.get(e.name.match(/\d+/)[0]) || null;
      }));
    }));
    if (!read) throw new Error("Steam's library could not be read");
    const games = sortGames(found.flat().filter(Boolean));
    const pics = new Map(await Promise.all(games.map(async g => [g.id, await pictures(path.join(steam, 'appcache', 'librarycache', g.id))])));
    known = new Map(games.map(g => [g.id, g])); art = pics;
    const url = (g, kind) => pics.get(g.id).has(kind) ? `/game-art/${key}/${g.id}/${kind}` : '';
    return { steam: true, games: games.map(g => ({ ...g, art: url(g, 'cover'), hero: url(g, 'hero') })), active: active() };
  }

  // The file behind an address from list(), or null.
  function artFile(address) {
    const [, root, k, id, kind, ...rest] = String(address).split('/');
    return root === 'game-art' && k === key && !rest.length && art.get(id)?.get(kind) || null;
  }

  // true, false, or undefined when Steam's file can't be read right now.
  async function needsUpdate(id) {
    return gameFrom(await fsp.readFile(files.get(id), 'utf8').catch(() => ''))?.updateNeeded;
  }
  function stop() { clearTimer(timer); timer = null; watch = null; }
  function change(w, state) { w.state = state; send({ id: w.id, state }); }
  async function look(w) {
    const reg = await readReg(`${STEAM_KEY}\\Apps\\${w.id}`).catch(() => null);
    const needs = w.update || reg?.Updating ? await needsUpdate(w.id) : false;
    if (watch !== w) return;                                 // another game was started meanwhile
    if (!reg) {}                                             // the read failed, which says nothing about the game
    else if (reg.Running) { w.gone = 0; if (w.state !== 'running') change(w, 'running'); }
    else if (w.state === 'running') { if (++w.gone >= GONE) { stop(); change(w, 'closed'); return front(); } }
    else if (w.update && needs === false && !reg.Updating) {
      // Steam opens some games by itself now, after a permission prompt if the game has a setup step, and others not
      // at all. Wait for that before offering Play, and keep looking afterwards: asking twice gives an error in Steam.
      if (known.has(w.id)) known.get(w.id).updateNeeded = false;
      w.update = false; w.since = now(); change(w, 'opening');
      if (w.back === BACK) { w.back = 0; front(true); }
    } else if (reg.Updating) {
      w.since = now();
      // Asked to start a game that needs an update, Steam puts its own window in front, so come back to Crate.
      if (needs) {
        w.update = true;
        if (w.state !== 'updating') change(w, 'updating');
        if (w.back) { w.back--; front(true); }
      }
    }
    else if (now() - w.since > FORGET) return stop();
    else if (w.state === 'opening') { if (now() - w.since > OPENS) change(w, 'updated'); }
    else if (w.state !== 'updated' && w.state !== 'failed' && now() - w.since > GIVE_UP) change(w, 'failed');
    timer = setTimer(() => look(w), LOOK_EVERY);
  }
  async function play(id) {
    if (typeof id !== 'string' || !known.has(id)) throw new Error('Crate can only start a game from its list');
    const again = watch?.id === id;
    if (again && !['failed', 'updated'].includes(watch.state)) return;
    stop();
    const w = watch = { id, state: '', since: now(), gone: 0, back: BACK, update: known.get(id).updateNeeded };
    change(w, w.update ? 'updating' : 'starting');
    timer = setTimer(() => look(w), LOOK_EVERY);
    // Steam may have opened it since the last look.
    if (again && (await readReg(`${STEAM_KEY}\\Apps\\${id}`).catch(() => null))?.Running) { if (watch === w) change(w, 'running'); return; }
    if (watch !== w) return;
    try { await openExternal(`steam://rungameid/${id}`); }
    catch (e) { if (watch === w) { stop(); change(w, 'failed'); } throw e; }
  }

  return { list, play, artFile };
}

// `reg query` prints lines like "    Running    REG_DWORD    0x1". A key that doesn't exist gives {}
// (reg.exe answers 1); a read that failed or timed out is an error.
function regReader(execFile, systemRoot) {
  return key => new Promise((done, no) => execFile(`${systemRoot}\\System32\\reg.exe`, ['query', key], { windowsHide: true, timeout: 5000 }, (err, out) => {
    if (err && err.code !== 1) return no(err);
    const values = {};
    for (const [, name, type, value] of String(out || '').matchAll(/^ {4}(\S.*?) {4}(REG_\w+) {4}(.*?)\r?$/gm)) values[name] = type === 'REG_DWORD' ? parseInt(value, 16) : value;
    done(values);
  }));
}

module.exports = { createGames, regReader };
