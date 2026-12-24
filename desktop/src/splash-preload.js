const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("rsdwSplash", {
  enter: () => ipcRenderer.send("rsdw:splash-enter"),
});
