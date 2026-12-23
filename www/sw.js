// Caches the app itself so it opens instantly and installs as an app. Music and API calls always go to the network.
const V = 'crate-v9';
const SHELL = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/bg.js', 'js/viz.js', 'js/viz-timing.js', 'js/history.js', 'js/albums.js', 'js/providers/audio.js', 'js/providers/apple.js', 'js/providers/local.js', 'js/providers/youtube.js', 'js/providers/spotify.js',
  'js/cleanup/engine.js', 'js/cleanup/match.js', 'js/cleanup/tags.js', 'js/cleanup/files.js',
  'js/shell/shell.js', 'js/shell/shell.css', 'js/shell/controls.js', 'js/shell/input.js', 'js/shell/focus.js', 'js/shell/screens.js', 'js/shell/sources.js', 'js/shell/quick.js', 'js/shell/games.js', 'js/shell/util.js'];

self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== 'GET' || u.searchParams.has('code') || u.pathname.startsWith('/game-art/')) return;
  // Network first, so updates show up; cache when offline.
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(V).then(x => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
