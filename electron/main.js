// Crate for Windows: Electron (castLabs build with Widevine DRM) so Spotify's Web Playback SDK can play inside Crate.
// The app is served from a private, secure crate:// address instead of file:// (DRM and sign-in need a real origin).
const { app, BrowserWindow, components, protocol, net, shell } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

const WWW = path.join(__dirname, '..', 'www');
protocol.registerSchemesAsPrivileged([
  { scheme: 'crate', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();
let win = null;

function serveApp() {
  protocol.handle('crate', req => {
    const url = new URL(req.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(WWW, rel));
    if (!file.startsWith(WWW)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 840, minWidth: 380, minHeight: 600,
    backgroundColor: '#121214', autoHideMenuBar: true, title: 'Crate',
    icon: path.join(__dirname, '..', 'www', 'icons', 'icon-512.png'),
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  // Links meant for the browser (help pages, etc.) open outside Crate.
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.loadURL('crate://app/index.html');
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
  serveApp();
  // castLabs: wait until the Widevine module is installed/updated before opening the window.
  try { if (components?.whenReady) await components.whenReady(); }
  catch (e) { console.error('Widevine not available; Spotify will fall back to controlling the Spotify app.', e); }
  createWindow();
});
