// DPG Video Editor - main process
// © 2026 DPGCore. All rights reserved.
'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, session } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');
const { buildExportArgs } = require('./export-args');

let win;
let exportProc = null;
const proxyJobs = new Map(); // srcPath -> Promise<string|null>

// Limit how many FFmpeg jobs run in the background so the laptop stays smooth.
function makeQueue(limit) {
  let running = 0; const q = [];
  const next = () => {
    while (running < limit && q.length) {
      const { fn, resolve } = q.shift(); running++;
      Promise.resolve().then(fn).then(resolve, () => resolve(null)).finally(() => { running--; next(); });
    }
  };
  return (fn) => new Promise((resolve) => { q.push({ fn, resolve }); next(); });
}
const bgQueue = makeQueue(2);     // thumbnails, filmstrips, waveforms
const proxyQueue = makeQueue(1);  // preview copies, one at a time

// Only one copy of the app at a time (two copies would fight over the autosave).
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

// ---------- paths & logging ----------
const userDir = () => app.getPath('userData');
const proxyDir = () => { const d = path.join(userDir(), 'preview-cache'); fs.mkdirSync(d, { recursive: true }); return d; };
const voiceDir = () => {
  const d = path.join(app.getPath('documents'), 'DPG Video Editor', 'Voice Recordings');
  fs.mkdirSync(d, { recursive: true }); return d;
};
function log(...a) {
  try { fs.appendFileSync(path.join(userDir(), 'dpg-log.txt'), new Date().toISOString() + ' ' + a.join(' ') + '\n'); } catch (_) {}
}

function ffmpegPath() {
  const c = [];
  if (app.isPackaged) c.push(path.join(process.resourcesPath, 'ffmpeg.exe'));
  c.push(path.join(__dirname, '..', 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'));
  for (const p of c) if (fs.existsSync(p)) return p;
  return 'ffmpeg';
}

function runFfmpeg(args, { onStderr, onStdout } = {}) {
  return new Promise((resolve) => {
    let p;
    try { p = spawn(ffmpegPath(), args, { windowsHide: true }); }
    catch (e) { log('spawn failed', e); return resolve({ code: -1, stdout: Buffer.alloc(0), stderr: String(e) }); }
    const out = []; let err = '';
    p.stdout.on('data', (d) => { out.push(d); if (onStdout) onStdout(d.toString()); });
    p.stderr.on('data', (d) => { const s = d.toString(); err = (err + s).slice(-20000); if (onStderr) onStderr(s); });
    p.on('error', (e) => { log('ffmpeg error', e); resolve({ code: -1, stdout: Buffer.alloc(0), stderr: String(e) }); });
    p.on('close', (code) => resolve({ code, stdout: Buffer.concat(out), stderr: err }));
  });
}
const parseTime = (s) => { const m = /(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(s); return m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0; };

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1100, minHeight: 680,
    backgroundColor: '#101217', title: 'DPG Video Editor', show: false, autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.loadFile(path.join(__dirname, 'index.html'));
  // If the page crashes or freezes, still let the user close the window.
  win.webContents.on('render-process-gone', () => { win.__canClose = true; });
  win.on('unresponsive', () => { win.__canClose = true; });
  win.on('close', (e) => {
    if (win.__canClose) return;
    e.preventDefault();
    win.webContents.send('request-close');
  });
}

app.whenReady().then(() => {
  // Allow the microphone for voice-over recording only; nothing else.
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => perm === 'media');
  // Block navigation / new windows: the app never goes online.
  app.on('web-contents-created', (_e, wc) => {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e) => e.preventDefault());
  });
  createWindow();
});
app.on('window-all-closed', () => { if (exportProc) try { exportProc.kill(); } catch (_) {} app.quit(); });
ipcMain.on('really-close', () => { if (win) { win.__canClose = true; win.close(); } });

// ---------- media ----------
const MEDIA_EXT = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'wmv', 'flv', '3gp', 'ts', 'mts', 'm2ts', 'mpg', 'mpeg',
  'mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wma', 'aiff', 'aif',
  'jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'jfif', 'tif', 'tiff'];
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'jfif', 'tif', 'tiff'];
const AUDIO_EXT = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wma', 'aiff', 'aif'];

ipcMain.handle('open-media', async (_e, kind) => {
  const filters = kind === 'audio'
    ? [{ name: 'Audio', extensions: AUDIO_EXT }, { name: 'All files', extensions: ['*'] }]
    : kind === 'image'
      ? [{ name: 'Photos', extensions: IMAGE_EXT }, { name: 'All files', extensions: ['*'] }]
      : [{ name: 'Videos, photos and audio', extensions: MEDIA_EXT }, { name: 'Videos', extensions: MEDIA_EXT.filter((e) => !IMAGE_EXT.includes(e) && !AUDIO_EXT.includes(e)) }, { name: 'Photos', extensions: IMAGE_EXT }, { name: 'All files', extensions: ['*'] }];
  const r = await dialog.showOpenDialog(win, {
    title: kind === 'audio' ? 'Choose music or audio' : kind === 'image' ? 'Add photos' : 'Import videos and photos', properties: ['openFile', 'multiSelections'], filters,
  });
  return r.canceled ? [] : r.filePaths;
});

function jpegOrientation(file) {
  try {
    const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(131072); const n = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd);
    if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
    let i = 2;
    while (i + 4 < n) {
      if (b[i] !== 0xff) return 1;
      const marker = b[i + 1], size = b.readUInt16BE(i + 2);
      if (marker === 0xe1 && b.toString('ascii', i + 4, i + 8) === 'Exif') {
        const t = i + 10, le = b.toString('ascii', t, t + 2) === 'II';
        const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
        const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
        const ifd = t + u32(t + 4), count = u16(ifd);
        for (let k = 0; k < count; k++) {
          const e = ifd + 2 + k * 12;
          if (e + 12 > n) break;
          if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 1; }
        }
        return 1;
      }
      if (marker === 0xda) return 1;
      i += 2 + size;
    }
  } catch (_) {}
  return 1;
}

ipcMain.handle('probe', async (_e, file) => {
  if (!fs.existsSync(file)) return { ok: false, error: 'File not found' };
  const extI = path.extname(file).slice(1).toLowerCase();
  if (IMAGE_EXT.includes(extI)) {
    const r = await runFfmpeg(extI === 'gif' ? ['-hide_banner', '-i', file] : ['-hide_banner', '-f', 'image2', '-i', file]);
    const size = /Video:[^\n]*?\b(\d{1,5})x(\d{1,5})\b/.exec(r.stderr);
    if (!size) return { ok: false, error: 'This photo type can\u2019t be opened. Save it as JPG or PNG and try again.' };
    const orient = /^(jpe?g|jfif)$/.test(extI) ? jpegOrientation(file) : 1;
    let width = +size[1], height = +size[2];
    if (orient >= 5) [width, height] = [height, width];
    return { ok: true, kind: 'image', duration: 5, width, height, fps: 30, hasAudio: false, needsProxy: false,
      orient, url: pathToFileURL(file).href, error: '' };
  }
  const r = await runFfmpeg(['-hide_banner', '-i', file]);
  const s = r.stderr;
  if (r.code === -1) return { ok: false, error: 'Could not start FFmpeg: ' + s };
  const dur = /Duration:\s*(\d+:\d+:\d+(?:\.\d+)?)/.exec(s);
  const vLine = (/Stream #0:\d+[^\n]*Video:([^\n]*)/.exec(s) || [])[1] || '';
  const aLine = (/Stream #0:\d+[^\n]*Audio:([^\n]*)/.exec(s) || [])[1] || '';
  const isPicture = /attached pic/.test(s) && /\b(mjpeg|png)\b/.test(vLine);
  const hasVideo = !!vLine && !isPicture;
  const size = /\b(\d{2,5})x(\d{2,5})\b/.exec(vLine);
  const fps = /(\d+(?:\.\d+)?) fps/.exec(vLine);
  const vcodec = (vLine.trim().split(/[\s,(]/)[0] || '').toLowerCase();
  const acodec = (aLine.trim().split(/[\s,(]/)[0] || '').toLowerCase();
  const pixfmt = (/,\s*(yuv[a-z0-9]+|nv12|p010le|gray[0-9a-z]*|rgb[a-z0-9]*|bgr[a-z0-9]*)/.exec(vLine) || [])[1] || '';
  const rot = /rotation of (-?\d+(?:\.\d+)?)/.exec(s) || /rotate\s*:\s*(-?\d+)/.exec(s);
  let width = size ? +size[1] : 0, height = size ? +size[2] : 0;
  if (rot && Math.abs(Math.round(parseFloat(rot[1]))) % 180 === 90) [width, height] = [height, width];
  const ext = path.extname(file).slice(1).toLowerCase();
  const okV = ['h264', 'vp8', 'vp9', 'av1'].includes(vcodec) && !/10|12|422|444/.test(pixfmt) && ['mp4', 'm4v', 'mov', 'webm'].includes(ext);
  const okA = !aLine || ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(acodec) || acodec.startsWith('pcm_');
  const duration = dur ? parseTime(dur[1]) : 0;
  return {
    ok: (hasVideo || !!aLine) && duration > 0,
    kind: hasVideo ? 'video' : 'audio',
    duration, width, height, fps: fps ? parseFloat(fps[1]) : 30,
    hasAudio: !!aLine, vcodec, acodec,
    needsProxy: hasVideo ? !(okV && okA) : !okA,
    url: pathToFileURL(file).href,
    error: duration > 0 ? '' : 'This file has no video or sound that can be read.',
  };
});

ipcMain.handle('file-url', (_e, p) => pathToFileURL(p).href);

// Filmstrip: N small frames, taken with fast keyframe seeks (quick even for 1-hour recordings).
async function grabFrame(file, t, w, h, keyOnly) {
  const args = ['-hide_banner', '-loglevel', 'error'];
  if (keyOnly) args.push('-skip_frame', 'nokey');
  args.push('-ss', Math.max(0, t).toFixed(3), '-i', file, '-an', '-sn', '-frames:v', '1',
    '-vf', `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`, '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '6', '-');
  const r = await runFfmpeg(args);
  return r.stdout.length ? 'data:image/jpeg;base64,' + r.stdout.toString('base64') : null;
}
ipcMain.handle('filmstrip', (_e, file, duration, frames) => bgQueue(async () => {
  frames = Math.max(1, Math.min(frames || 10, 40));
  const out = [];
  let last = null;
  for (let i = 0; i < frames; i++) {
    const t = Math.min(duration - 0.05, (i + 0.5) * duration / frames);
    let f = await grabFrame(file, t, 128, 72, true);
    if (!f) f = await grabFrame(file, t, 128, 72, false);
    out.push(f || last); if (f) last = f;
  }
  return out;
}));

ipcMain.handle('thumb', (_e, file, t) => bgQueue(() => grabFrame(file, t, 192, 108, false)));

ipcMain.handle('waveform', (_e, file, color) => bgQueue(async () => {
  const r = await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-i', file, '-vn',
    '-filter_complex', `aformat=channel_layouts=mono,compand,showwavespic=s=2000x80:colors=${color || '#ffffff'}`,
    '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']);
  return r.stdout.length ? 'data:image/png;base64,' + r.stdout.toString('base64') : null;
}));

// Preview copy for files the built-in player can't decode (HEVC, MKV, 10-bit, WMA...).
ipcMain.handle('make-proxy', async (_e, file, kind, duration) => {
  if (proxyJobs.has(file)) return proxyJobs.get(file);
  const st = fs.statSync(file);
  const key = crypto.createHash('sha1').update(file + '|' + st.size + '|' + st.mtimeMs).digest('hex').slice(0, 16);
  const out = path.join(proxyDir(), key + (kind === 'audio' ? '.m4a' : '.mp4'));
  const job = (async () => {
    if (fs.existsSync(out) && fs.statSync(out).size > 0) return pathToFileURL(out).href;
    const tmp = out + '.part' + (kind === 'audio' ? '.m4a' : '.mp4');
    const args = kind === 'audio'
      ? ['-hide_banner', '-y', '-i', file, '-vn', '-c:a', 'aac', '-b:a', '160k', '-progress', 'pipe:1', '-nostats', tmp]
      : ['-hide_banner', '-y', '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=-2:540,format=yuv420p',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '27', '-g', '15', '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
        '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', tmp];
    const r = await proxyQueue(() => runFfmpeg(args, {
      onStdout: (s) => {
        const m = /out_time_us=(\d+)/g; let x, last; while ((x = m.exec(s))) last = x;
        if (last && win) win.webContents.send('proxy-progress', file, Math.min(1, (+last[1] / 1e6) / Math.max(0.1, duration)));
      },
    }));
    if (!r) return null;
    if (r.code !== 0) { log('proxy failed', file, r.stderr.slice(-1500)); try { fs.unlinkSync(tmp); } catch (_) {} return null; }
    fs.renameSync(tmp, out);
    return pathToFileURL(out).href;
  })();
  proxyJobs.set(file, job);
  const res = await job;
  if (!res) proxyJobs.delete(file);
  return res;
});

// ---------- voice recording ----------
ipcMain.handle('save-recording', async (_e, bytes) => {
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const raw = path.join(voiceDir(), `Voice ${stamp}.webm`);
  const out = path.join(voiceDir(), `Voice ${stamp}.m4a`);
  fs.writeFileSync(raw, Buffer.from(bytes));
  const r = await runFfmpeg(['-hide_banner', '-y', '-i', raw, '-vn', '-c:a', 'aac', '-b:a', '192k', out]);
  if (r.code === 0) { try { fs.unlinkSync(raw); } catch (_) {} return out; }
  log('voice convert failed', r.stderr.slice(-1000));
  return raw;
});

// ---------- project files ----------
ipcMain.handle('save-project', async (_e, json, currentPath) => {
  let p = currentPath;
  if (!p) {
    const r = await dialog.showSaveDialog(win, {
      title: 'Save project', defaultPath: path.join(app.getPath('documents'), 'My Video.dpgvideo'),
      filters: [{ name: 'DPG Video Project', extensions: ['dpgvideo'] }],
    });
    if (r.canceled) return null;
    p = r.filePath;
  }
  fs.writeFileSync(p, json, 'utf8');
  return p;
});
ipcMain.handle('open-project', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open project', properties: ['openFile'], filters: [{ name: 'DPG Video Project', extensions: ['dpgvideo'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return { path: r.filePaths[0], json: fs.readFileSync(r.filePaths[0], 'utf8') };
});
const autosavePath = () => path.join(userDir(), 'autosave.dpgvideo');
ipcMain.handle('autosave', (_e, json) => { try { if (json) fs.writeFileSync(autosavePath(), json, 'utf8'); else fs.rmSync(autosavePath(), { force: true }); } catch (_) {} });
ipcMain.handle('load-autosave', () => { try { return fs.readFileSync(autosavePath(), 'utf8'); } catch (_) { return null; } });
ipcMain.handle('file-exists', (_e, p) => fs.existsSync(p));
// Text is drawn by the editor (so it looks exactly like the preview) and saved as a picture for the export.
ipcMain.handle('write-temp-png', (_e, bytes) => {
  const d = path.join(userDir(), 'text-cache'); fs.mkdirSync(d, { recursive: true });
  const buf = Buffer.from(bytes);
  const p = path.join(d, crypto.createHash('sha1').update(buf).digest('hex').slice(0, 20) + '.png');
  if (!fs.existsSync(p)) fs.writeFileSync(p, buf);
  return p;
});

// ---------- export ----------
ipcMain.handle('choose-export', async (_e, name) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Save your video as', defaultPath: path.join(app.getPath('videos'), (name || 'My Video') + '.mp4'),
    filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
  });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('show-in-folder', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('open-file', (_e, p) => shell.openPath(p));
ipcMain.handle('open-log-folder', () => shell.openPath(userDir()));
ipcMain.handle('cancel-export', () => { if (exportProc) { exportProc.__cancelled = true; try { exportProc.kill(); } catch (_) {} } });

let hwCache = null;
async function hardwareEncoders() {
  if (hwCache) return hwCache;
  const r = await runFfmpeg(['-hide_banner', '-encoders']);
  const all = r.stderr + r.stdout.toString();
  const list = ['h264_qsv', 'h264_nvenc', 'h264_amf'].filter((e) => all.includes(e));
  const works = [];
  for (const enc of list) { // make sure the graphics chip really works with a tiny test encode
    const t = await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=256x144:d=0.2',
      '-pix_fmt', 'nv12', '-c:v', enc, '-f', 'null', '-']);
    if (t.code === 0) works.push(enc);
  }
  hwCache = works;
  return works;
}
ipcMain.handle('hw-encoders', () => hardwareEncoders());

function runExport(job, encoder) {
  const total = job.video.reduce((s, c) => s + (c.out - c.in), 0);
  const args = buildExportArgs(job, encoder);
  log('export', encoder, JSON.stringify(args).slice(0, 3000));
  return new Promise((resolve) => {
    let p;
    try { p = spawn(ffmpegPath(), args, { windowsHide: true }); } catch (e) { return resolve({ ok: false, error: String(e) }); }
    exportProc = p;
    let tail = '';
    const t0 = Date.now();
    p.stdout.on('data', (d) => {
      const s = d.toString();
      const m = /out_time_us=(\d+)/g; let x, last; while ((x = m.exec(s))) last = x;
      if (last && win) {
        const done = Math.max(0, +last[1] / 1e6);
        const frac = Math.min(1, done / Math.max(0.1, total));
        const elapsed = (Date.now() - t0) / 1000;
        const eta = frac > 0.02 ? elapsed / frac - elapsed : null;
        win.webContents.send('export-progress', { frac, eta, speed: elapsed > 0 ? done / elapsed : 0 });
      }
    });
    p.stderr.on('data', (d) => { tail = (tail + d.toString()).slice(-6000); });
    p.on('error', (e) => { exportProc = null; resolve({ ok: false, error: String(e) }); });
    p.on('close', (code) => {
      const cancelled = p.__cancelled; exportProc = null;
      if (cancelled) { try { fs.unlinkSync(job.output); } catch (_) {} return resolve({ ok: false, cancelled: true }); }
      if (code === 0 && fs.existsSync(job.output) && fs.statSync(job.output).size > 1000) return resolve({ ok: true, output: job.output });
      log('export failed', encoder, tail);
      resolve({ ok: false, error: tail.split('\n').filter((l) => l.trim()).slice(-14).join('\n') });
    });
  });
}

ipcMain.handle('export', async (_e, job) => {
  if (exportProc) return { ok: false, error: 'An export is already running.' };
  const norm = (p) => path.resolve(p).toLowerCase();
  const inputs = new Set([...job.video, ...(job.audio || [])].map((c) => norm(c.path)));
  if (inputs.has(norm(job.output))) return { ok: false, error: 'You chose the same file as one of the videos or songs in your project. Please export with a different file name.' };
  try { fs.mkdirSync(path.dirname(job.output), { recursive: true }); } catch (_) {}
  let encoder = 'libx264';
  if (job.useGpu) { const hw = await hardwareEncoders(); if (hw.length) encoder = hw[0]; }
  let r = await runExport(job, encoder);
  if (!r.ok && !r.cancelled && encoder !== 'libx264') {
    if (win) win.webContents.send('export-note', 'Graphics export didn’t work – trying again with normal export…');
    encoder = 'libx264';
    r = await runExport(job, encoder);
  }
  if (r.ok) r.encoder = encoder;
  return r;
});

module.exports = { log };
