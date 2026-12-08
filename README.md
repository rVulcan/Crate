# Crate: one music app for every service

Crate is an installable web app (PWA). The same files run as an app on **Android**, **Windows** and **Linux**. Search runs across every connected service at once. Results are mixed together, and one queue plays across services back to back.

| Service | What you get | What you need |
|---|---|---|
| Apple previews | Search the Apple Music catalog, 30-second previews | Nothing. Works right away |
| This device | Your MP3/FLAC/M4A/OGG/WAV files | Nothing. Add files or drag them in |
| YouTube | Full songs, live sets, videos | A free YouTube Data API key |
| Spotify | Full Spotify catalog + import your Liked Songs | Spotify **Premium** + a free Spotify developer app |

**What's in it**
- **Albums / Playlists** tabs, each with a 3D cover stack you flip through by scrolling, dragging, swiping or using the ← → keys. Enter or a click on the front cover plays it.
- **Playlists** can mix songs from every service. Use the playlist button on any song to add it. "Liked songs" is always first in the stack. If Spotify is connected, the Playlists tab can import your Spotify playlists.
- **Albums** are built automatically from the songs you've liked or added to playlists.
- **Now Playing** shows a large floating cover with a big title, progress bar and controls beside it.
- **The background** reacts to each song. It pulls three colors from the cover, dulls them, and lets them drift slowly behind everything, so the cover stays the brightest thing on screen.

Liked songs, playlists and the queue are saved on each device.

> Connected Spotify before this update? Disconnect and reconnect once so Crate can read your playlists.

---

## 1. Put it online (free, about 5 minutes)

Spotify sign-in and Android install both need a real `https://` address. GitHub Pages gives you one for free:

1. Create a GitHub account and a new **public** repository called `crate`.
2. Upload everything in this folder to it: **Add file → Upload files**, then drag in the folder contents.
3. Go to **Settings → Pages → Source: Deploy from a branch → main / (root) → Save**.
4. After about a minute, your app is live at `https://YOUR-USERNAME.github.io/crate/`

> To test on your own computer only, you can skip this step. Run `python3 -m http.server 8000 --bind 127.0.0.1` in this folder and open `http://127.0.0.1:8000/`.

## 2. Install it as an app

- **Windows / Linux (Chrome, Edge, Brave):** open your URL and click the install icon at the right end of the address bar, or open the menu and choose **Install Crate**. It then gets its own window, a Start menu or app-launcher entry, and media-key support.
- **Android (Chrome):** open your URL, tap **⋮ → Add to Home screen → Install**. Lock-screen and notification controls work for Apple previews, local files and YouTube.

## 3. Connect YouTube

1. Go to https://console.cloud.google.com → create a project.
2. Under **APIs & Services → Library**, enable **YouTube Data API v3**.
3. Go to **Credentials → Create credentials → API key**. Then click **Edit API key**:
   - Application restrictions: **Websites** → add `https://YOUR-USERNAME.github.io/*`
   - API restrictions: **YouTube Data API v3**
4. Paste the key into **Crate → Services → YouTube**.

The free quota allows roughly 100 searches a day. Each search costs about 101 quota units out of 10,000. Playback doesn't use any quota.

## 4. Connect Spotify (Premium only)

1. Go to https://developer.spotify.com/dashboard → **Create app**.
2. **Redirect URI:** paste the exact address shown on Crate's Services card, such as `https://YOUR-USERNAME.github.io/crate/`
3. Under the APIs used, tick **Web API** and **Web Playback SDK**. Save.
4. Copy the **Client ID** into **Crate → Services → Spotify → Connect**.

Spotify's rules to know about (as of Feb 2026):
- The developer app's owner must have **Premium**, and the app can have at most **5 users**. That's fine for personal use.
- **Desktop:** Spotify plays inside Crate.
- **Android:** Spotify doesn't allow in-browser playback on phones, so Crate plays the song through the **Spotify app** on your phone. Open Spotify once first so your phone shows up as a device. Crate still shows the track, progress and controls.

## Keyboard
`Space` play/pause · `/` jump to search · media keys work on desktop.

## Files
```
index.html            app layout
styles.css            look and feel (light/dark follows your system)
js/app.js             search, queue, liked list, player controls
js/providers/*.js     one file per service. Copy one to add a new service
sw.js, manifest.webmanifest, icons/   what makes it installable
```

### Adding another service
Each provider exports `search(q)`, `play(track)`, `pause()`, `resume()`, `seek(ms)`, `stop()`, `state()` and `ready()`. To add one, copy `apple.js` and import it in `app.js`. Then add it to `P` and `ORDER`.

Services left out, and why:
- **SoundCloud:** API keys now require an Artist Pro subscription.
- **YouTube Music:** has no official API. The YouTube provider already covers its catalog.
- **Apple Music full tracks:** need a paid Apple Developer account ($99/yr) for MusicKit.
- **Tidal and Deezer:** don't offer full-track playback to hobby apps.
