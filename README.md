# DPG Video Editor

A simple, free video editor for Windows, made by **DPGCore**.

## Download
Get **DPG-Video-Editor.exe** from the [Releases](../../releases) page. Double-click it to run, no install needed.
> The first time you open it, Windows may say "Windows protected your PC". Click **More info → Run anyway** (the app isn't code-signed).

## Features
- Import videos (button or drag & drop from File Explorer)
- Timeline: trim by dragging clip edges, split at playhead (**S**), delete, duplicate, reorder by dragging
- Undo / redo
- Mute or change volume per clip
- Formats: YouTube 16:9 (1080p / 720p), Shorts / Reels 9:16, Square 1:1, with Fit or Fill
- Export to MP4 (H.264 + AAC), High / Normal / Fast quality, 24 / 30 / 60 fps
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

## Build from source
```
npm install
npm start          # run the app
npm run dist       # build the Windows .exe (put ffmpeg.exe in bin/ first)
```
Built with Electron. Exporting uses [FFmpeg](https://ffmpeg.org) (GPL), which is bundled in the .exe.

## License
MIT. See LICENSE.
