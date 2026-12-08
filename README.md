# Crate: standalone apps

Crate packaged as real apps, with every file inside the app and no website or GitHub Pages involved.

| Platform | File | Built with |
|---|---|---|
| Android | `Crate-Android.apk` | Capacitor |
| Windows | `Crate-Windows-Setup.exe` | Tauri |
| Linux | `Crate-Linux-x86_64.AppImage` (any distro, including Arch) and `Crate-Linux-amd64.deb` | Tauri |

## Getting the apps

GitHub builds all of them automatically whenever this repo changes, which takes about 10–15 minutes.

1. Open the repo's **Actions** tab to watch the build. A green check means it finished.
2. Open **Releases** and pick the newest "Crate (built …)" release and download the file for your device.

To rebuild without changing anything, go to **Actions → Build apps → Run workflow**.

### Installing
- **Android:** open `Crate-Android.apk` and allow installs from your browser or Files app when asked. New builds install over the old one and keep your playlists, because every build is signed with the same key from `signing/`.
- **Windows:** run `Crate-Windows-Setup.exe`. If SmartScreen appears, choose **More info → Run anyway**. The app isn't code-signed, which costs money.
- **Arch Linux:** `chmod +x Crate-Linux-x86_64.AppImage && ./Crate-Linux-x86_64.AppImage`. If playback is silent, run `sudo pacman -S gst-plugins-good gst-libav`.

## What's new in v2
- **Faster:** no live blur effects, long playlists draw in chunks as you scroll, small thumbnails in lists
- **Cover wheel:** the AURA-style 3D cover stack is back on the left of Albums / Playlists (scroll, drag or ↑ ↓; on phones tap the centre cover); the corner button switches to a plain list
- **Library layout:** Albums / Playlists list on the left, the selected one's songs on the right with an animation (on phones the songs slide in over the list)
- **Album and artist pages:** search shows artists, albums and songs; tap any artist or album name to open its page; save albums to your library (Spotify and Apple Music)
- **Backgrounds:** Mountains or Album colors (both tinted by the current song), your own photo, or plain, with a dim slider (Settings)
- **Remove things:** every song, playlist and album has a ⋯ menu with Remove (with Undo). Crate remembers removals so Spotify sync doesn't bring them back; restore them under Settings → Library. Auto-sync can be turned off

## Spotify without opening Spotify
- **Android:** Crate uses Spotify's official App Remote SDK to start the Spotify app in the background and control it. Spotify must be installed and signed in (Premium), but you never have to open it. One-time setup in your Spotify developer app → Settings → Edit: tick **Android**, add package `app.crate.player` and SHA1 `40:5B:4A:5C:1F:10:F9:61:76:DA:49:9B:D4:4C:90:96:8E:26:F8:7B`.
- **Windows:** the Electron build tries to play Spotify **inside Crate** with Spotify's Web Playback SDK (Widevine). If Spotify refuses the licence, Crate automatically falls back to controlling the Spotify desktop app. If that happens, a free castLabs EVS account (secrets `EVS_ACCOUNT_NAME` / `EVS_PASSWD`) lets the build sign the app for Widevine VMP, which may fix it.
- **Linux:** controls the Spotify desktop app.

## Services in the apps

- **Apple previews and local files** work exactly as before, including offline for local files.
- **YouTube** works, though some videos refuse to play inside apps. Crate shows a message and skips them.
- **Spotify** search works in the app, and songs play through the **Spotify app** on the same device, with Crate as the remote. Spotify's in-page player needs DRM that app frameworks don't include. Keep Spotify open in the background (Premium is required).
- **Spotify playlists sync automatically.** Every playlist in your Spotify library, at full length, plus your Liked Songs. Crate syncs when it opens, when you switch back to it, and every 15 minutes, or right away with **Sync Spotify** on the Playlists tab. Changes made in Spotify (added, removed or reordered songs, renamed or deleted playlists) show up in Crate. Sync is one-way: synced playlists are read-only in Crate, so build mixed playlists as Crate playlists.

### Spotify setup for the apps
Each app has its own return address. Open **Services** in the app; the Spotify card shows the exact address to add in your Spotify developer dashboard under **Redirect URIs**:

| App | Redirect URI |
|---|---|
| Android | `crate://callback` (sign-in opens in Chrome, then returns to Crate) |
| Windows | `http://127.0.0.1:43117/` (since 2026-12-08; was `crate://app/`) |
| Linux | `tauri://localhost/` |

You can add all three to the same Spotify developer app. On Android, sign-in happens in Chrome, so any Spotify login method works. On desktop, sign in with your Spotify email and password ("Continue with Google" is blocked inside apps by Google).

## What's in this repo

```
www/                  the Crate web app (shared by every platform)
src-tauri/            Windows/Linux wrapper (Tauri)
capacitor.config.json Android wrapper settings (the android/ project is generated during the build)
assets/logo.png       app icon source
signing/              personal Android signing key (fine for sideloading; make a private one before any Play Store release)
.github/workflows/    the automatic build
```

To change how Crate looks or works, edit the files in `www/` and commit. GitHub rebuilds every app.

## Building on your own computer (optional)
```bash
npm install
npx tauri icon assets/logo.png
npx tauri build                 # desktop app for the computer you're on
npx cap add android && npx cap sync android   # Android project (needs Android Studio to build)
```
