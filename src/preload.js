// © 2026 DPGCore. All rights reserved.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = (ch) => (cb) => ipcRenderer.on(ch, (_e, ...a) => cb(...a));

contextBridge.exposeInMainWorld('api', {
  openMedia: (kind) => ipcRenderer.invoke('open-media', kind),
  probe: (f) => ipcRenderer.invoke('probe', f),
  fileUrl: (f) => ipcRenderer.invoke('file-url', f),
  thumb: (f, t) => ipcRenderer.invoke('thumb', f, t),
  filmstrip: (f, d, n) => ipcRenderer.invoke('filmstrip', f, d, n),
  waveform: (f, c) => ipcRenderer.invoke('waveform', f, c),
  makeProxy: (f, kind, d) => ipcRenderer.invoke('make-proxy', f, kind, d),
  saveRecording: (bytes) => ipcRenderer.invoke('save-recording', bytes),
  saveProject: (json, p) => ipcRenderer.invoke('save-project', json, p),
  openProject: () => ipcRenderer.invoke('open-project'),
  autosave: (json) => ipcRenderer.invoke('autosave', json),
  loadAutosave: () => ipcRenderer.invoke('load-autosave'),
  fileExists: (p) => ipcRenderer.invoke('file-exists', p),
  writeTempPng: (bytes) => ipcRenderer.invoke('write-temp-png', bytes),
  chooseExport: (name) => ipcRenderer.invoke('choose-export', name),
  hwEncoders: () => ipcRenderer.invoke('hw-encoders'),
  exportVideo: (job) => ipcRenderer.invoke('export', job),
  cancelExport: () => ipcRenderer.invoke('cancel-export'),
  showInFolder: (p) => ipcRenderer.invoke('show-in-folder', p),
  openFile: (p) => ipcRenderer.invoke('open-file', p),
  openLogFolder: () => ipcRenderer.invoke('open-log-folder'),
  reallyClose: () => ipcRenderer.send('really-close'),
  onExportProgress: on('export-progress'),
  onExportNote: on('export-note'),
  onProxyProgress: on('proxy-progress'),
  onRequestClose: on('request-close'),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch (_) { return ''; } },
});
