const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openPdf: () => ipcRenderer.invoke('dialog:openPdf'),
  openMultiplePdfs: () => ipcRenderer.invoke('dialog:openMultiplePdfs'),
  savePdfAs: (suggestedName, bytes) =>
    ipcRenderer.invoke('dialog:savePdf', { suggestedName, bytes }),
  writeFile: (filePath, bytes) => ipcRenderer.invoke('file:write', { filePath, bytes }),
  readFile: (filePath) => ipcRenderer.invoke('file:read', filePath),
  openImage: () => ipcRenderer.invoke('dialog:openImage'),
  statFile: (filePath) => ipcRenderer.invoke('file:stat', filePath),
  chooseFolder: () => ipcRenderer.invoke('dialog:chooseFolder'),
  printPdf: (bytes) => ipcRenderer.invoke('print:pdf', { bytes }),
  openAnyFiles: () => ipcRenderer.invoke('dialog:openAnyFiles'),
  signWithCertificate: (opts) => ipcRenderer.invoke('sign:certificate', opts),
  openImages: () => ipcRenderer.invoke('dialog:openImages'),
  savePdfProtected: (suggestedName, bytes, password) =>
    ipcRenderer.invoke('dialog:savePdfProtected', { suggestedName, bytes, password }),
  exportDoc: (format, blocks, suggestedName, title) =>
    ipcRenderer.invoke('doc:export', { format, blocks, suggestedName, title }),
  writeMany: (dir, files) => ipcRenderer.invoke('file:writeMany', { dir, files }),
  onMenu: (channel, cb) => {
    const valid = ['menu:open', 'menu:save', 'menu:saveas', 'menu:merge', 'menu:print'];
    if (valid.includes(channel)) ipcRenderer.on(channel, cb);
  },
  onOpenPath: (cb) => ipcRenderer.on('file:openpath', (_evt, payload) => cb(payload))
});
