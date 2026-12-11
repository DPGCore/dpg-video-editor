// DPG Video Editor - main process
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { buildExportArgs } = require('./export-args');

let win;
let exportProc = null;

function ffmpegPath() {
  const candidates = [];
  if (app.isPackaged) candidates.push(path.join(process.resourcesPath, 'ffmpeg.exe'));
  candidates.push(path.join(__dirname, '..', 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'));
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return 'ffmpeg'; // fall back to system ffmpeg
}

function runFfmpeg(args, { onStderr } = {}) {
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath(), args, { windowsHide: true });
    const out = [];
    let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { const s = d.toString(); err += s; if (onStderr) onStderr(s); });
    p.on('error', (e) => resolve({ code: -1, stdout: Buffer.alloc(0), stderr: String(e) }));
    p.on('close', (code) => resolve({ code, stdout: Buffer.concat(out), stderr: err, proc: p }));
  });
}

function parseTime(str) {
  const m = /(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(str);
  return m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#14161c',
    title: 'DPG Video Editor',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  if (exportProc) try { exportProc.kill(); } catch (_) {}
  app.quit();
});

// ---------- IPC ----------
const VIDEO_EXT = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'wmv', 'flv', '3gp', 'ts'];

ipcMain.handle('open-videos', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Import videos',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Videos', extensions: VIDEO_EXT }, { name: 'All files', extensions: ['*'] }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('probe', async (_e, file) => {
  const r = await runFfmpeg(['-hide_banner', '-i', file]);
  const s = r.stderr;
  const dur = /Duration:\s*(\d+:\d+:\d+(?:\.\d+)?)/.exec(s);
  const vid = /Stream #[^\n]*Video:[^\n]*?(\d{2,5})x(\d{2,5})/.exec(s);
  const fps = /(\d+(?:\.\d+)?) fps/.exec(s);
  return {
    ok: !!vid,
    duration: dur ? parseTime(dur[1]) : 0,
    width: vid ? +vid[1] : 0,
    height: vid ? +vid[2] : 0,
    fps: fps ? parseFloat(fps[1]) : 30,
    hasAudio: /Stream #[^\n]*Audio:/.test(s),
  };
});

ipcMain.handle('thumb', async (_e, file, t) => {
  const r = await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, t)), '-i', file,
    '-frames:v', '1', '-vf', 'scale=192:-2', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '5', '-']);
  return r.stdout.length ? 'data:image/jpeg;base64,' + r.stdout.toString('base64') : null;
});

ipcMain.handle('save-project', async (_e, json, currentPath) => {
  let p = currentPath;
  if (!p) {
    const r = await dialog.showSaveDialog(win, {
      title: 'Save project', defaultPath: 'My Project.dpgvideo',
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
    title: 'Open project', properties: ['openFile'],
    filters: [{ name: 'DPG Video Project', extensions: ['dpgvideo'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return { path: r.filePaths[0], json: fs.readFileSync(r.filePaths[0], 'utf8') };
});

ipcMain.handle('file-exists', (_e, p) => fs.existsSync(p));

ipcMain.handle('choose-export', async (_e, name) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Export video', defaultPath: (name || 'My Video') + '.mp4',
    filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('show-in-folder', (_e, p) => shell.showItemInFolder(p));

ipcMain.handle('cancel-export', () => {
  if (exportProc) { exportProc.__cancelled = true; try { exportProc.kill(); } catch (_) {} }
});

ipcMain.handle('export', async (_e, job) => {
  if (exportProc) return { ok: false, error: 'An export is already running.' };
  const total = job.clips.reduce((s, c) => s + (c.out - c.in), 0);
  const args = buildExportArgs(job);
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath(), args, { windowsHide: true });
    exportProc = p;
    let tail = '';
    p.stderr.on('data', (d) => {
      const s = d.toString();
      tail = (tail + s).slice(-4000);
      const m = /time=(\d+:\d+:\d+(?:\.\d+)?)/g;
      let last, x;
      while ((x = m.exec(s))) last = x;
      if (last && win) win.webContents.send('export-progress', Math.min(1, parseTime(last[1]) / total));
    });
    p.on('error', (e) => { exportProc = null; resolve({ ok: false, error: String(e) }); });
    p.on('close', (code) => {
      const cancelled = p.__cancelled;
      exportProc = null;
      if (cancelled) { try { fs.unlinkSync(job.output); } catch (_) {} return resolve({ ok: false, cancelled: true }); }
      resolve(code === 0 ? { ok: true, output: job.output } : { ok: false, error: tail.split('\n').slice(-12).join('\n') });
    });
  });
});

