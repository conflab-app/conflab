// The only bridge between the welcome page and the app: twelve calls, nothing else.
// CommonJS on purpose: a sandboxed preload cannot be an ES module.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('conflab', {
  openFolder: () => ipcRenderer.invoke('conflab:open-folder'),
  openRecent: (folder) => ipcRenderer.invoke('conflab:open-recent', folder),
  listRecent: () => ipcRenderer.invoke('conflab:list-recent'),
  readInvite: (text) => ipcRenderer.invoke('conflab:read-invite', text),
  join: (folder) => ipcRenderer.invoke('conflab:join', folder),
  copyClone: () => ipcRenderer.invoke('conflab:copy-clone'),
  check: () => ipcRenderer.invoke('conflab:check'),
  copyCommand: (id) => ipcRenderer.invoke('conflab:copy-command', id),
  openFix: (id) => ipcRenderer.invoke('conflab:open-fix', id),
  // The page gets a version (or null) and names a version; never the address or the event.
  onUpdate: (show) => { ipcRenderer.on('conflab:update', (_event, version) => show(version)); },
  openUpdate: (version) => ipcRenderer.invoke('conflab:open-update', version),
  dismissUpdate: (version) => ipcRenderer.invoke('conflab:dismiss-update', version),
});
