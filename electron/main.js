// Crate for Windows: Electron (castLabs build with Widevine DRM, VMP-signed) so Spotify's Web Playback SDK
// can play inside Crate.
// To look like an ordinary website to Spotify, the app is served from a private local web address
// (http://127.0.0.1:43117/, which Spotify accepts as a redirect URI) and reports a plain Chrome user agent.
const { app, BrowserWindow, components, shell, ipcMain, session, desktopCapturer } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');

const WWW = path.join(__dirname, '..', 'www');
const PORTS = [43117, 43118, 43119];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
};

// A music app should be allowed to start audio: Spotify's player starts a moment after your click, which
// Chromium's autoplay rule treats as "no user gesture" and silently mutes.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Drop the "Electron/x" and "Crate/x" parts so Spotify sees a normal Chrome browser.
app.userAgentFallback = app.userAgentFallback.replace(/ Electron\/\S+/i, '').replace(/ crate\/\S+/i, '');

if (!app.requestSingleInstanceLock()) app.quit();
let win = null;

function startServer() {
  const server = http.createServer((req, res) => {
    let rel = '/';
    try { rel = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); } catch {}
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(WWW, rel));
    if (!file.startsWith(WWW)) { res.writeHead(404); return res.end(); }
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
    backgroundColor: '#121214', autoHideMenuBar: true, title: 'Crate',
    frame: false,   // no title bar: Crate's own top bar is the drag area and has the window buttons
    icon: path.join(WWW, 'icons', 'icon-512.png'),
    // preload runs in Spotify's player frame too (nodeIntegrationInSubFrames only means "run preload in sub-frames" here; Node stays off)
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.js'), nodeIntegrationInSubFrames: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  // Ctrl+Shift+I opens developer tools, handy for seeing why Spotify refuses playback.
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') win.webContents.toggleDevTools();
  });
  win.loadURL(`http://127.0.0.1:${port}/`);
}

// Window buttons drawn by Crate (see preload.js).
ipcMain.on('crate:win', (e, action) => {
  const w = BrowserWindow.fromWebContents(e.sender); if (!w) return;
  if (action === 'min') w.minimize();
  if (action === 'max') w.isMaximized() ? w.unmaximize() : w.maximize();
  if (action === 'close') w.close();
});

// Visualizer: lets Crate listen to what the PC is playing (system audio loopback). The audio is only
// measured for the animation; the screen picture that comes with the request is dropped straight away.
function allowLoopback() {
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
