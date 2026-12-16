# DPG Video Editor

A simple, free video editor for Windows, made by **DPGCore**.

## Download
**Website and guide: https://dpgcore.github.io/dpg-video-editor/**

From the [Releases](https://github.com/DPGCore/dpg-video-editor/releases/latest) page, get:
- **DPG-Video-Editor-Setup.exe**: the installer (recommended). Opens fastest and adds a desktop shortcut.
- **DPG-Video-Editor.exe**: portable, runs without installing.
- **DPG-Video-Editor-Windows.zip**: the folder version.
> The first time you open it, Windows may say "Windows protected your PC". Click **More info → Run anyway** (the app isn't code-signed).

## Features
- Import videos and photos (JPG, PNG, WEBP, GIF) by button or drag & drop from File Explorer
- ⏱ Speed per clip: 0.25× slow motion to 4× fast, pitch-correct sound, 🐢 Slow / 🐇 Fast buttons
- 🔤 Text on video: fonts, size, colour, bold/italic, outline / shadow / box, drag to place, corner to resize
- 🧩 Overlays: pictures or videos on top (facecam, logo), move, resize, opacity, own sound
- ✨ Animations: fade / pop / slide in & out for text and overlays; fade from black/white, zoom, slide transitions and slow zoom for clips and photos
- What you see in the preview is what you get in the MP4
- Photos show for 5 s by default (drag the edge or choose 2/3/5/10 s); phone photos keep the right rotation
- Timeline: trim by dragging clip edges, split at playhead (**S**), delete, duplicate, reorder by dragging
- Undo / redo
- 🎵 Background music track: auto-fit to video length, fade in/out, repeat to fill
- 🎙 Voice-over: record with your microphone (3-2-1 countdown, level meter) or import a file
- Volume (0–200%), fades and mute for every clip
- Plays almost any video (MP4, MKV, MOV, AVI, HEVC); automatic preview copies for hard formats
- Fast export with Intel / NVIDIA / AMD graphics, with automatic fallback
- Autosave and crash recovery
- Formats: YouTube 16:9 (1080p / 720p), Shorts / Reels 9:16, Square 1:1, with Fit or Fill
- Export to MP4 (H.264 + AAC), Best / Good / Fast quality, 24 / 30 / 60 fps
- Save and open projects (`.dpgvideo`)

## Shortcuts
| Key | Action |
|---|---|
| Space | Play / pause |
| S | Split at playhead |
| Delete | Delete selected clip |
| ← / → | Move 1 frame (Shift = 1 second) |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| Ctrl+S / Ctrl+O | Save / open project |
| Ctrl+mouse wheel | Zoom timeline |

## Credits
Built with Electron. Video export uses [FFmpeg](https://ffmpeg.org) (GPL), which is bundled in the .exe and keeps its own license.

## Privacy
The app works 100% offline. It never connects to the internet, never uploads your videos and collects no data.

## License
© 2026 DPGCore. All rights reserved. You can download and use the official release for free. Copying, modifying or redistributing it is not allowed. See [LICENSE](LICENSE).
