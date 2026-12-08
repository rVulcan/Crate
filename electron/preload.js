// Runs in every frame, including Spotify's embedded player frame (sdk.scdn.co).
// On Windows, Chromium offers Microsoft PlayReady, and Spotify's player picks it; Spotify's licence server then
// answers 403 for Crate. Hiding PlayReady makes the player use Widevine, which castLabs signed (VMP) for Crate.
const { contextBridge, webFrame } = require('electron');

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
