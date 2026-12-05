'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const on = (ch, cb) => {
  const h = (_e, v) => cb(v);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('hc', {
  platform: 'windows',
  state: () => ipcRenderer.invoke('state:get'),
  onState: (cb) => on('state', cb),
  onOta: (cb) => on('ota:progress', cb),
  req: (id, method, path, body, opts) => ipcRenderer.invoke('board:req', { id, method, path, body, ...(opts || {}) }),
  cfgGet: () => ipcRenderer.invoke('cfg:get'),
  cfgSave: (v) => ipcRenderer.invoke('cfg:save', v),
  cfgTest: (v) => ipcRenderer.invoke('cfg:test', v),
  reconnect: (id) => ipcRenderer.invoke('board:reconnect', id),
  csv: (id) => ipcRenderer.invoke('board:csv', id),
  ota: (id) => ipcRenderer.invoke('board:ota', id),
  unlock: () => ipcRenderer.invoke('auth:unlock'),
  lock: () => ipcRenderer.invoke('auth:lock'),
  setAuthMethod: (m) => ipcRenderer.invoke('auth:setMethod', m),
  setAuthRequired: (on) => ipcRenderer.invoke('auth:setRequired', on),
  checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  openRelease: (url) => ipcRenderer.invoke('app:openRelease', url),
  notifyGet: () => ipcRenderer.invoke('notify:get'),
  notifySet: (p) => ipcRenderer.invoke('notify:set', p),
  notifyTest: () => ipcRenderer.invoke('notify:test'),
  soundPick: (cat) => ipcRenderer.invoke('sound:pick', cat),
  soundPreview: (cat) => ipcRenderer.invoke('sound:preview', cat),
  info: () => ipcRenderer.invoke('app:info'),
});
