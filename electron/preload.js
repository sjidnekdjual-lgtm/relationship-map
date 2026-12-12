"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("atlasDesktop", {
  getAppInfo: () => ipcRenderer.invoke("app:info"),
  getConfig: () => ipcRenderer.invoke("config:get"),
  updateConfig: patch => ipcRenderer.invoke("config:update", patch),
  removeRecent: filePath => ipcRenderer.invoke("config:removeRecent", filePath),

  chooseOpenProject: () => ipcRenderer.invoke("dialog:openProject"),
  chooseSaveProject: defaultName => ipcRenderer.invoke("dialog:saveProject", defaultName),
  chooseImportHtml: () => ipcRenderer.invoke("dialog:importHtml"),

  openProject: (filePath, password) => ipcRenderer.invoke("project:open", filePath, password),
  saveProject: (filePath, docObj, password, makeBackup) => ipcRenderer.invoke("project:save", filePath, docObj, password, makeBackup),
  importLegacyHtml: htmlPath => ipcRenderer.invoke("project:importHtml", htmlPath),

  listBackups: projectTitle => ipcRenderer.invoke("backup:list", projectTitle),
  createBackupNow: (projectTitle, docObj, password) => ipcRenderer.invoke("backup:create", projectTitle, docObj, password),
  openBackupFolder: projectTitle => ipcRenderer.invoke("backup:openFolder", projectTitle),

  saveBinaryFile: (defaultName, filters, base64Data) => ipcRenderer.invoke("file:saveBinary", defaultName, filters, base64Data),
  saveTextFile: (defaultName, filters, textData) => ipcRenderer.invoke("file:saveText", defaultName, filters, textData),
  printHtmlToPdf: (htmlContent, defaultName, landscape) => ipcRenderer.invoke("export:pdf", htmlContent, defaultName, landscape),

  checkUpdate: customUrl => ipcRenderer.invoke("app:checkUpdate", customUrl),
  openExternal: url => ipcRenderer.invoke("shell:openExternal", url),
  openDataFolder: () => ipcRenderer.invoke("shell:openDataFolder"),
  createDesktopShortcut: () => ipcRenderer.invoke("shell:createShortcut"),
  setWindowTitle: title => ipcRenderer.invoke("window:setTitle", title)
});
