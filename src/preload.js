'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bridgeApi', {
  getState: () => ipcRenderer.invoke('bridge:get-state'),
  link: () => ipcRenderer.invoke('bridge:link'),
  unlink: () => ipcRenderer.invoke('bridge:unlink'),
  setSources: (sources) => ipcRenderer.invoke('bridge:set-sources', sources),
  setApiUrl: (url) => ipcRenderer.invoke('bridge:set-api-url', url),
  setAutoLaunch: (enabled) => ipcRenderer.invoke('bridge:set-auto-launch', enabled),
  checkUpdates: () => ipcRenderer.invoke('bridge:check-updates'),
  installUpdate: () => ipcRenderer.invoke('bridge:install-update'),
  openExternal: (url) => ipcRenderer.invoke('bridge:open-external', url),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('bridge:state', listener);
    return () => ipcRenderer.removeListener('bridge:state', listener);
  },
  onUpdateStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('bridge:update-status', listener);
    return () => ipcRenderer.removeListener('bridge:update-status', listener);
  },
});
