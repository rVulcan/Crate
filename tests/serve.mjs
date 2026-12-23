// Try Crate in a browser: `node tests/serve.mjs`, then open http://127.0.0.1:43117/ (add ?shell=1 for console mode).
// Same address as the Windows app, which Spotify already accepts for sign-in, so close the app first.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const WWW = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'www');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const port = +process.argv[2] || 43117;
http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(WWW, rel === '/' ? 'index.html' : rel);
  if (!file.startsWith(WWW + path.sep)) return res.writeHead(404).end();
  fs.readFile(file, (err, data) => err ? res.writeHead(404).end('Not found')
    : res.writeHead(200, { 'Content-Type': `${TYPES[path.extname(file)] || 'application/octet-stream'}; charset=utf-8`, 'Cache-Control': 'no-cache' }).end(data));
}).on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use. Close Crate first.` : e.message); process.exit(1); })
  .listen(port, '127.0.0.1', () => console.log(`Crate: http://127.0.0.1:${port}/   Console mode: http://127.0.0.1:${port}/?shell=1`));
