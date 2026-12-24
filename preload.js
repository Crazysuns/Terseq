const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tp', {
  platform: process.platform,
  openFolder: () => ipcRenderer.invoke('dialog:openFolder'),
  openFile: () => ipcRenderer.invoke('dialog:openFile'),
  readDir: (dir) => ipcRenderer.invoke('fs:readDir', dir),
  readFile: (filePath) => ipcRenderer.invoke('fs:readFile', filePath),
  writeFile: (filePath, content) => ipcRenderer.invoke('fs:writeFile', filePath, content),
  saveAs: (content, defaultPath) => ipcRenderer.invoke('dialog:saveAs', content, defaultPath),
  saveImage: (payload) => ipcRenderer.invoke('fs:saveImage', payload),
  exportHTML: (html, defaultPath) => ipcRenderer.invoke('dialog:exportHTML', html, defaultPath),
  exportPDF: (html, defaultPath) => ipcRenderer.invoke('export:pdf', { html, defaultPath }),
  exportPandoc: (markdown, defaultPath, format) =>
    ipcRenderer.invoke('export:pandoc', { markdown, defaultPath, format }),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  showItem: (target) => ipcRenderer.invoke('shell:showItem', target),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  pickImage: (dir) => ipcRenderer.invoke('image:pick', dir),
  listThemes: () => ipcRenderer.invoke('theme:list'),
  readTheme: (name) => ipcRenderer.invoke('theme:read', name),
  getInfo: () => ipcRenderer.invoke('app:info'),
  createFile: (dir, name) => ipcRenderer.invoke('fs:createFile', { dir, name }),
  createDir: (dir, name) => ipcRenderer.invoke('fs:createDir', { dir, name }),
  rename: (target, name) => ipcRenderer.invoke('fs:rename', { target, name }),
  remove: (target) => ipcRenderer.invoke('fs:delete', target),
  searchFiles: (dir, query) => ipcRenderer.invoke('fs:search', { dir, query }),
  openInNewWindow: (filePath) => ipcRenderer.invoke('window:new', filePath || null),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  onMenu: (callback) => {
    ipcRenderer.on('menu:action', (_event, action) => callback(action));
  },
  setTitle: (title) => ipcRenderer.send('window:setTitle', title),
  closeWindow: () => ipcRenderer.send('window:close'),
});
