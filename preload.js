const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('island', {
  onState: (cb) => ipcRenderer.on('state', (_e, d) => cb(d)),
  onLayout: (cb) => ipcRenderer.on('layout', (_e, d) => cb(d)),
  onTheme: (cb) => ipcRenderer.on('theme', (_e, t) => cb(t)),
  onOpen: (cb) => ipcRenderer.on('open', (_e, v) => cb(v)),
  getState: () => ipcRenderer.invoke('state'),
  hover: () => ipcRenderer.send('hover'),
  chipClick: () => ipcRenderer.send('chipClick'),
  flyH: (h) => ipcRenderer.send('flyH', h),
  menu: () => ipcRenderer.send('menu'),
  login: (svc) => ipcRenderer.send('login', svc),
  logout: (svc) => ipcRenderer.send('logout', svc),
  accounts: () => ipcRenderer.send('accounts'),
  set: (key, value) => ipcRenderer.send('set', { key, value }),
  quit: () => ipcRenderer.send('quit')
});
