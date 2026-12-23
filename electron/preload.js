// Runs in every frame, including Spotify's embedded player frame (sdk.scdn.co).
// On Windows, Chromium offers Microsoft PlayReady, and Spotify's player picks it; Spotify's licence server then
// answers 403 for Crate. Hiding PlayReady makes the player use Widevine, which castLabs signed (VMP) for Crate.
const { contextBridge, webFrame, ipcRenderer } = require('electron');

function hidePlayReady() {
  const nav = window.navigator;
  if (!nav.requestMediaKeySystemAccess || nav.__cratePatched) return;
  const original = nav.requestMediaKeySystemAccess.bind(nav);
  Object.defineProperty(nav, 'requestMediaKeySystemAccess', {
    configurable: true,
    value: (keySystem, configs) => /playready/i.test(String(keySystem))
      ? Promise.reject(new DOMException('Unsupported keySystem or supportedConfigurations.', 'NotSupportedError'))
      : original(keySystem, configs),
  });
  Object.defineProperty(nav, '__cratePatched', { value: true });
}

try {
  if (contextBridge.executeInMainWorld) contextBridge.executeInMainWorld({ func: hidePlayReady });   // runs before page scripts
  else webFrame.executeJavaScript(`(${hidePlayReady.toString()})()`);
} catch (e) {
  webFrame.executeJavaScript(`(${hidePlayReady.toString()})()`).catch(() => {});
}

// Crate's own window buttons (the Windows title bar is hidden) and visualizer support, main page only.
let top = true; try { top = window.top === window; } catch { top = false; }
if (top) {
  try {
    contextBridge.exposeInMainWorld('crateWin', {
      min: () => ipcRenderer.send('crate:win', 'min'),
      max: () => ipcRenderer.send('crate:win', 'max'),
      close: () => ipcRenderer.send('crate:win', 'close'),
      full: on => ipcRenderer.send('crate:win', on ? 'full' : 'unfull'),
      loopback: process.platform === 'win32',
    });
  } catch (e) { console.warn('Crate window controls unavailable', e); }
  // Installed Steam games, for console mode (Windows only).
  if (process.platform === 'win32') try {
    contextBridge.exposeInMainWorld('crateGames', {
      list: () => ipcRenderer.invoke('crate:games:list'),
      play: id => ipcRenderer.invoke('crate:games:play', id),
      onState: fn => {
        const hear = (e, state) => fn(state);
        ipcRenderer.on('crate:games:state', hear);
        return () => { ipcRenderer.removeListener('crate:games:state', hear); };
      },
    });
  } catch (e) { console.warn('Crate games unavailable', e); }
  // Your own music files: chosen in Windows' file dialog; only those paths can be read or written.
  try {
    contextBridge.exposeInMainWorld('crateFiles', {
      pick: () => ipcRenderer.invoke('crate:files:pick'),
      read: p => ipcRenderer.invoke('crate:files:read', p),
      write: (p, bytes) => ipcRenderer.invoke('crate:files:write', p, bytes),
      forget: p => ipcRenderer.send('crate:files:forget', p),
    });
  } catch (e) { console.warn('Crate file access unavailable', e); }
}
