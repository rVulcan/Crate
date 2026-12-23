// Crate for Windows: Electron (castLabs build with Widevine DRM, VMP-signed) so Spotify's Web Playback SDK
// can play inside Crate.
// To look like an ordinary website to Spotify, the app is served from a private local web address
// (http://127.0.0.1:43117/, which Spotify accepts as a redirect URI) and reports a plain Chrome user agent.
const { app, BrowserWindow, components, shell, ipcMain, session, desktopCapturer, dialog } = require('electron');
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { execFile } = require('child_process');
const { createGames, regReader } = require('./games.js');

const WWW = path.join(__dirname, '..', 'www');
// Crate Test: its own addresses. On 43117 it would push the installed Crate to another address, where its library looks empty.
const PORTS = [43127, 43128, 43129];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
};

// A music app should be allowed to start audio: Spotify's player starts a moment after your click, which
// Chromium's autoplay rule treats as "no user gesture" and silently mutes.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Drop the "Electron/x" and "Crate/x" parts so Spotify sees a normal Chrome browser.
app.userAgentFallback = app.userAgentFallback.replace(/ Electron\/\S+/i, '').replace(/ crate ?test\/\S+/i, '');

if (!app.requestSingleInstanceLock()) app.quit();
let win = null, home = '';   // home: Crate's own local address

function startServer() {
  const server = http.createServer((req, res) => {
    let rel = '/';
    try { rel = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); } catch {}
    if (rel === '/' || rel === '') rel = '/index.html';
    const art = rel.startsWith('/game-art/') ? games.artFile(rel) || '' : null;
    const file = art ?? path.normalize(path.join(WWW, rel));
    if (art === null ? !file.startsWith(WWW) : !art) { res.writeHead(404); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  });
  return new Promise((resolve, reject) => {
    const tryPort = i => {
      if (i >= PORTS.length) return reject(new Error('No free port for Crate'));
      server.once('error', () => tryPort(i + 1));
      server.listen(PORTS[i], '127.0.0.1', () => resolve(PORTS[i]));
    };
    tryPort(0);
  });
}

function createWindow(port) {
  win = new BrowserWindow({
    width: 1280, height: 840, minWidth: 820, minHeight: 600,
    backgroundColor: '#121214', autoHideMenuBar: true, title: 'Crate Test',
    frame: false,   // no title bar: Crate's own top bar is the drag area and has the window buttons
    icon: path.join(WWW, 'icons', 'icon-512.png'),
    // preload runs in Spotify's player frame too (nodeIntegrationInSubFrames only means "run preload in sub-frames" here; Node stays off)
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.js'), nodeIntegrationInSubFrames: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  // Ctrl+Shift+I opens developer tools, handy for seeing why Spotify refuses playback.
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') win.webContents.toggleDevTools();
  });
  win.webContents.on('did-navigate', () => { consoleOpen = false; });   // reloaded, or on a sign-in page
  home = `http://127.0.0.1:${port}/`;
  win.loadURL(home);
}

// Window buttons drawn by Crate (see preload.js).
let wasFull = false, consoleOpen = false;
ipcMain.on('crate:win', (e, action) => {
  const w = BrowserWindow.fromWebContents(e.sender); if (!w) return;
  if (action === 'min') w.minimize();
  if (action === 'max') w.isMaximized() ? w.unmaximize() : w.maximize();
  if (action === 'close') w.close();
  // Console mode. If Crate was already full screen, leaving console mode keeps it that way.
  if (action === 'full' || action === 'unfull') consoleOpen = action === 'full';
  if (action === 'full') { wasFull = w.isFullScreen(); w.setFullScreen(true); }
  if (action === 'unfull' && !wasFull) w.setFullScreen(false);
});

// Your own music files ("This device"). Files are chosen in Windows' file dialog; Crate remembers those paths
// and will only read or write a path that you chose (library cleanup fixes their tags). Never renames, moves or
// deletes them: a tag change is written to a temporary copy next to the file, then swapped in, so a failed write
// can't leave half a file.
const AUDIO = ['mp3', 'flac', 'm4a', 'mp4', 'aac', 'ogg', 'opus', 'wav'];
const allowFile = () => path.join(app.getPath('userData'), 'crate-files.json');
let allowed = null;
function allowedSet() {
  if (!allowed) { try { allowed = new Set(JSON.parse(fs.readFileSync(allowFile(), 'utf8'))); } catch { allowed = new Set(); } }
  return allowed;
}
const saveAllowed = () => fs.promises.writeFile(allowFile(), JSON.stringify([...allowedSet()])).catch(() => {});
function checkAllowed(p) { if (typeof p !== 'string' || !allowedSet().has(p)) throw new Error('Crate may only open files you chose'); }
ipcMain.handle('crate:files:pick', async e => {
  const w = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(w, { title: 'Add music files', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Music', extensions: AUDIO }] });
  if (r.canceled) return [];
  const out = [];
  for (const p of r.filePaths) {
    let size = 0, writable = true;
    try { size = (await fs.promises.stat(p)).size; } catch {}
    try { await fs.promises.access(p, fs.constants.W_OK); } catch { writable = false; }
    allowedSet().add(p);
    out.push({ handle: { path: p }, name: path.basename(p), size, writable });
  }
  saveAllowed();
  return out;
});
ipcMain.handle('crate:files:read', async (e, p) => { checkAllowed(p); return fs.promises.readFile(p); });
ipcMain.handle('crate:files:write', async (e, p, bytes) => {
  checkAllowed(p);
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error('nothing to write');
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.crate-tmp`);
  try {
    await fs.promises.writeFile(tmp, bytes);
    await fs.promises.rename(tmp, p);
  } catch (err) {
    await fs.promises.unlink(tmp).catch(() => {});
    throw err;
  }
  return true;
});
ipcMain.on('crate:files:forget', (e, p) => { if (allowedSet().delete(p)) saveAllowed(); });

// Installed Steam games, for console mode (see games.js). Only Crate's own page may ask.
const games = createGames({
  fsp: fs.promises, path, readReg: regReader(execFile, process.env.SystemRoot || 'C:\\Windows'), key: crypto.randomBytes(16).toString('hex'),
  openExternal: url => shell.openExternal(url),
  send: state => { if (win && !win.isDestroyed() && win.webContents.getURL().startsWith(home)) win.webContents.send('crate:games:state', state); },
  // The game closed: show console mode again. Windows may only allow the taskbar button to flash.
  // force: Steam's window came up because of a button just pressed in Crate, so take the screen back from it.
  front(force) {
    if (!consoleOpen || !win || win.isDestroyed()) return;
    if (!win.isMinimized()) { win.show(); win.focus(); }     // minimised on purpose: don't pop up
    const flash = () => { if (win.isMinimized() || !win.isFocused()) { win.flashFrame(true); win.once('focus', () => win.flashFrame(false)); } };
    if (!force || win.isMinimized()) return flash();
    setTimeout(() => {
      if (!win || win.isDestroyed() || win.isFocused() || win.isMinimized()) return;
      win.minimize(); win.restore(); win.focus();            // Windows gives a restored window the keyboard and controller
      flash();
    }, 300);
  },
  now: Date.now, setTimer: setTimeout, clearTimer: clearTimeout,
});
const ownPage = e => { if (!home || !e.senderFrame || e.senderFrame.parent || !e.senderFrame.url.startsWith(home)) throw new Error('not allowed'); };
ipcMain.handle('crate:games:list', async e => { ownPage(e); return games.list(); });
ipcMain.handle('crate:games:play', async (e, id) => { ownPage(e); return games.play(id); });

// Visualizer: lets Crate listen to what the PC is playing (system audio loopback). The audio is only
// measured for the animation; the screen picture that comes with the request is dropped straight away.
function allowLoopback() {
  // Everything as before, except that no page may start another program on this PC (steam:, ms-settings: ...).
  session.defaultSession.setPermissionRequestHandler((contents, permission, done) => done(permission !== 'openExternal'));
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    desktopCapturer.getSources({ types: ['screen'] })
      .then(sources => callback(sources[0] ? { video: sources[0], audio: 'loopback' } : {}))
      .catch(() => callback({}));
  });
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
  try { if (components?.whenReady) await components.whenReady(); }
  catch (e) { console.error('Widevine not available; Spotify will fall back to controlling the Spotify app.', e); }
  console.log('Widevine status:', components?.status ? JSON.stringify(components.status()) : 'n/a');
  allowLoopback();
  const port = await startServer();
  createWindow(port);
});
