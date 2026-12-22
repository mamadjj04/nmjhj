const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bermoodaLocal', Object.freeze({
  status: (payload) => ipcRenderer.invoke('bermooda:local-status', payload),
  chat: (payload) => ipcRenderer.invoke('bermooda:local-chat', payload),
  generateImage: (payload) => ipcRenderer.invoke('bermooda:local-image', payload)
}));
