// The Runs window's only way out: these calls to the shell, nothing else.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('runs', {
  list: () => ipcRenderer.invoke('runs:list'),
  log: (id) => ipcRenderer.invoke('runs:log', id),
  cancel: (id) => ipcRenderer.invoke('runs:cancel', id),
  result: (id) => ipcRenderer.invoke('runs:result', id),
  open: (folder) => ipcRenderer.invoke('runs:open', folder),
  settings: () => ipcRenderer.invoke('runs:settings'),
  onChange: (f) => ipcRenderer.on('runs-changed', () => f()),
});
