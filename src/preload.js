const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openVideos: () => ipcRenderer.invoke('open-videos'),
  probe: (f) => ipcRenderer.invoke('probe', f),
  thumb: (f, t) => ipcRenderer.invoke('thumb', f, t),
  saveProject: (json, p) => ipcRenderer.invoke('save-project', json, p),
  openProject: () => ipcRenderer.invoke('open-project'),
  fileExists: (p) => ipcRenderer.invoke('file-exists', p),
  chooseExport: (name) => ipcRenderer.invoke('choose-export', name),
  exportVideo: (job) => ipcRenderer.invoke('export', job),
  cancelExport: () => ipcRenderer.invoke('cancel-export'),
  showInFolder: (p) => ipcRenderer.invoke('show-in-folder', p),
  onExportProgress: (cb) => ipcRenderer.on('export-progress', (_e, v) => cb(v)),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch (_) { return file.path || ''; } },
  fileUrl: (p) => 'file:///' + p.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:'),
});
