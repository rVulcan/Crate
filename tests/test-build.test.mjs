// Only on the branch test/crate-test-build: the test installer must share nothing with the installed Crate.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const cfg = JSON.parse(read('electron/builder.json'));

test('its own app ID, name, data folder and install folder', () => {
  assert.equal(cfg.appId, 'app.crate.player.test');
  assert.equal(cfg.productName, 'Crate Test');
  assert.equal(cfg.nsis.shortcutName, 'Crate Test');
  assert.equal(cfg.extraMetadata.productName, 'Crate Test');        // Electron names the data folder and the lock after this
  assert.ok(!cfg.extraMetadata.name.startsWith('crate'));           // install folder: must not begin with the real one's
  assert.equal(cfg.nsis.artifactName, 'Crate-Windows-Setup.exe');   // the build collects the installer by this name
});

test('its own local address, and Spotify sees a plain Chrome', async () => {
  const ports = [], urls = [];
  const app = { commandLine: { appendSwitch() {} }, userAgentFallback: 'Mozilla/5.0 CrateTest/1.0.0 Chrome/140.0 Electron/38.0 Safari/537.36',
    requestSingleInstanceLock: () => true, on() {}, quit() {}, getPath: () => '.', whenReady: () => Promise.resolve() };
  class BrowserWindow { webContents = { setWindowOpenHandler() {}, on() {} }; loadURL(u) { urls.push(u); } }
  const electron = { app, BrowserWindow, ipcMain: { on() {}, handle() {} }, session: { defaultSession: { setDisplayMediaRequestHandler() {}, setPermissionRequestHandler() {} } } };
  const http = { createServer: () => ({ once() {}, listen(p, h, cb) { ports.push(p); cb(); } }) };
  const require = m => ({ electron, http, fs, path: { join: (...a) => a.join('/') }, child_process: {}, crypto: { randomBytes: () => 'key' }, './games.js': { createGames: () => ({}), regReader() {} } })[m];
  vm.runInNewContext(read('electron/main.js'), { require, console: { log() {}, error() {} }, process, URL, setTimeout, clearTimeout, __dirname: 'electron' });
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(urls, ['http://127.0.0.1:43127/']);
  assert.equal(app.userAgentFallback, 'Mozilla/5.0 Chrome/140.0 Safari/537.36');
});
