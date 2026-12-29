// The Settings window's only way out: these calls to the shell, nothing else.
const { contextBridge, ipcRenderer } = require('electron');
const call = (name) => (...a) => ipcRenderer.invoke('settings:' + name, ...a);
contextBridge.exposeInMainWorld('settings', { get: call('get'), save: call('save'), close: call('close'), choose: call('choose'), find: call('find'), test: call('test'), load: call('import') });
