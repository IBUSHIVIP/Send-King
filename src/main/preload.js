'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('sendking', {
  isElectron: true,
  platform: process.platform,
  /** Resolve the absolute path of a dropped File (Electron 32+ removed File.path). */
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  pickFiles: () => ipcRenderer.invoke('dialog:pick-files'),
  pickFolder: () => ipcRenderer.invoke('dialog:pick-folder'),
  pickSaveDir: () => ipcRenderer.invoke('dialog:pick-save-dir'),
  openPath: (p) => ipcRenderer.invoke('shell:open-path', p),
  showInFolder: (p) => ipcRenderer.invoke('shell:show-in-folder', p),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  setTheme: (theme) => ipcRenderer.send('app:set-theme', theme),
});