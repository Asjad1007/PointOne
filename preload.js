const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('engine', {
  togglePrivacy: (value) => ipcRenderer.invoke('toggle-privacy', value),
  nudgeResponse: (action) => ipcRenderer.invoke('nudge-response', action),
  openLogs: () => ipcRenderer.invoke('open-logs'),
  onStateChanged: (cb) => ipcRenderer.on('state-changed', (_, d) => cb(d)),
  onNudgeData: (cb) => ipcRenderer.on('nudge-data', (_, d) => cb(d)),
});
