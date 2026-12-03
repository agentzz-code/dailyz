'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Narrow, named IPC methods only. The page never receives Node or shell access.
contextBridge.exposeInMainWorld('horizonDesktop', Object.freeze({
  isDesktop: true,
  getComputerStatus: () => ipcRenderer.invoke('horizon:computer-status'),
  requestComputerAccess: () => ipcRenderer.invoke('horizon:computer-enable'),
  revokeComputerAccess: () => ipcRenderer.invoke('horizon:computer-revoke'),
  chooseComputerFolders: () => ipcRenderer.invoke('horizon:choose-folders'),
  searchComputerFiles: query => ipcRenderer.invoke('horizon:search-files', query),
  readComputerFile: filePath => ipcRenderer.invoke('horizon:read-file', filePath),
  writeComputerFile: (filePath, content) => ipcRenderer.invoke('horizon:write-file', filePath, content),
  openComputerFile: filePath => ipcRenderer.invoke('horizon:open-file', filePath),
  listComputerApps: () => ipcRenderer.invoke('horizon:list-apps'),
  openComputerApp: appPath => ipcRenderer.invoke('horizon:open-app', appPath),
  captureComputerScreen: () => ipcRenderer.invoke('horizon:capture-screen')
}));
