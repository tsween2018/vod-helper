# VOD Helper

A fast, zero-dependency local app for browsing, organizing, renaming, and clipping your personal videos and gaming VODs on Windows.

## Getting Started

### Option 1: Portable Release (Easiest — No Install Needed)
1. Download **`VODHelper-win64-portable.zip`** from the [**Releases**](https://github.com/tsween2018/vod-helper/releases) page.
2. Unzip it anywhere and double-click **`VODHelper.exe`**.

The portable zip is built publicly from this repository by [`.github/workflows/release.yml`](.github/workflows/release.yml) and bundles official `node.exe`, `ffmpeg.exe`, and `ffprobe.exe` binaries in `runtime/`.

### Option 2: Run & Build From Source (Recommended if you want to verify everything locally)
Requires **Windows 10/11**, **Node.js 20+**, and **FFmpeg** on `PATH` (or let `setup.ps1` install official packages via `winget`):

```powershell
# Installs Node.js & FFmpeg via winget if missing, and compiles VODHelper.exe locally
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

Then double-click **`VODHelper.exe`** (you can also pin it to your Taskbar or Start Menu).

Or run the server directly without compiling the launcher:
```powershell
npm start
# Then open http://127.0.0.1:3456
```

## Key Features

- **Multi-folder library**: Point at your OBS, ShadowPlay, Medal, or `Videos` folders (via native Windows folder picker or pasting paths) — everything in one searchable place.
- **Friendly titles, tags, notes & real file renaming**: Give videos memorable titles, `#tags`, notes, favorites, and reviewed checkmarks, OR rename the actual `.mp4`/`.mkv` file on disk in one click.
- **Audio waveform timeline**: Zoomable timeline with extracted audio peaks so you can visually spot hype moments, fights, and loud reactions in long VODs.
- **Fast clipping & batch export (FFmpeg)**:
  - **Accurate MP4 (H.264)**: Frame-accurate cuts (supports hardware NVENC / QSV / AMF or fast `libx264`).
  - **Fast Lossless Cut**: Near-instant stream copy with zero quality loss.
  - **Discord ≤ 10 MB / ≤ 25 MB**: Auto-calculates bitrate and smart resolution scaling so clips fit straight into Discord.
  - **Multi-track OBS audio support**: Mix all audio tracks into stereo (so Discord/browsers hear both game + mic), keep separate tracks, isolate a single track (e.g., mute mic), or mute completely.
- **Bookmarks & Screenshots**: Drop timestamped markers while skimming long VODs, or save full-resolution PNG frames (`S`).
- **Safe cleanup**: Move unwanted VODs straight to the Windows Recycle Bin.
- **Clean lifecycle**: Closing the app window automatically saves state and shuts down the local backend server cleanly.

## Studio Keyboard Shortcuts

| Action | Shortcut |
| --- | --- |
| Play / Pause | `Space` or `K` |
| Skip -5s / +5s | `J` / `L` (`Shift` for ±30s) |
| Fine Seek -2s / +2s | `←` / `→` |
| Frame Step Back / Forward | `,` / `.` |
| Set Clip In / Out | `[` / `]` (or `I` / `O`) |
| Queue Current Clip | `C` |
| Export Current Range Now | `E` |
| Loop Clip Selection | `R` |
| Drop Bookmark Marker | `M` |
| Save Full-Res Screenshot | `S` |
| Speed Slower / Faster | `-` / `=` |
| Mute / Fullscreen | `V` / `F` |
| Edit Display Title | `F2` |
| Search Library | `/` |
| Shortcuts Cheatsheet | `?` |

## Transparency & Security

- **Zero npm dependencies**: No `node_modules`, no bundlers, no minified blobs — the entire app is plain ES modules, HTML/CSS, and a single readable C# launcher ([`launcher/VODHelper.cs`](launcher/VODHelper.cs)).
- **100% local**: Binds strictly to `127.0.0.1:3456`, makes no outbound network requests, and rejects cross-origin / non-localhost requests.
- **Data stays local**: Metadata, tags, notes, clips, and cached thumbnails/waveforms are stored in `.vod-helper-data/`. Exported clips go to `exports/` by default (changeable in **Settings**).

## Releasing a Portable Zip (Maintainers)

Push a version tag (e.g. `git tag v1.0.0 && git push origin v1.0.0`) or trigger **Build Portable Windows Release** manually in GitHub Actions. It compiles `VODHelper.exe` from source, fetches verified official Node.js and FFmpeg binaries, and publishes `VODHelper-win64-portable.zip` + `SHA256SUMS.txt` to GitHub Releases.

## License

[MIT](LICENSE)
