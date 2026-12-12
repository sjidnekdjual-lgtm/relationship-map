"use strict";

const path = require("path");
const fs = require("fs");
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require("electron");
const { PortableStorage, getPortableRoot, safeName, ensureDir } = require("./storage");

const pkg = require("../package.json");
const portableRoot = getPortableRoot(app.isPackaged, path.resolve(__dirname, ".."));
const storage = new PortableStorage(portableRoot);

// 真正的绿色便携模式：将 Electron 运行时缓存也放在同级 data/runtime 中，不在 C 盘留垃圾
app.setPath("userData", ensureDir(path.join(storage.dataDir, "runtime")));

let mainWindow = null;

function compareSemver(a, b) {
  const pa = String(a || "0").replace(/^v/i, "").split(".").map(n => parseInt(n, 10) || 0);
  const pb = String(b || "0").replace(/^v/i, "").split(".").map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

function createWindow() {
  Menu.setApplicationMenu(null);
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 920,
    minHeight: 620,
    title: `${pkg.productName} v${pkg.version.slice(0, 3)}`,
    icon: path.join(__dirname, "..", "assets", "icon.png"),
    backgroundColor: "#0c1722",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, "..", "src", "index.html"));

  // 防止外链在软件窗口内直接跳转
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/* ===================== IPC 接口 ===================== */
ipcMain.handle("app:info", () => ({
  name: pkg.productName,
  version: pkg.version,
  displayVersion: "v" + pkg.version.split(".").slice(0, 2).join("."),
  author: pkg.author,
  portableRoot: storage.root,
  dataDir: storage.dataDir,
  projectsDir: storage.projectsDir,
  backupsDir: storage.backupsDir,
  isPackaged: app.isPackaged
}));

ipcMain.handle("config:get", () => storage.readConfig());
ipcMain.handle("config:update", (_, patch) => storage.writeConfig(patch));
ipcMain.handle("config:removeRecent", (_, fp) => storage.removeRecent(fp));

ipcMain.handle("dialog:openProject", async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: "打开关系星图项目",
    defaultPath: storage.projectsDir,
    properties: ["openFile"],
    filters: [
      { name: "关系星图项目 (*.atlas)", extensions: ["atlas"] },
      { name: "所有文件", extensions: ["*"] }
    ]
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle("dialog:saveProject", async (_, defaultName) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    title: "保存关系星图项目",
    defaultPath: path.join(storage.projectsDir, safeName(defaultName) + ".atlas"),
    filters: [{ name: "关系星图项目 (*.atlas)", extensions: ["atlas"] }]
  });
  return res.canceled ? null : res.filePath;
});

ipcMain.handle("dialog:importHtml", async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: "选择旧版关系图 HTML 文件",
    properties: ["openFile"],
    filters: [{ name: "HTML 网页文件 (*.html, *.htm)", extensions: ["html", "htm"] }]
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle("project:open", (_, filePath, password) => storage.openProjectFile(filePath, password));

ipcMain.handle("project:save", (_, filePath, docObj, password, makeBackup) => {
  const result = storage.saveProjectFile(filePath, docObj, password);
  const cfg = storage.readConfig();
  if (makeBackup && cfg.autoBackup?.enabled && cfg.autoBackup?.onSave) {
    try { storage.createBackup(docObj.title || path.basename(filePath, ".atlas"), docObj, password, "save"); } catch {}
  }
  return result;
});

ipcMain.handle("project:importHtml", (_, htmlPath) => storage.importLegacyHtml(htmlPath));

ipcMain.handle("backup:list", (_, projectTitle) => storage.listBackups(projectTitle));
ipcMain.handle("backup:create", (_, projectTitle, docObj, password) => storage.createBackup(projectTitle, docObj, password, "manual"));
ipcMain.handle("backup:openFolder", (_, projectTitle) => {
  const dir = projectTitle ? storage.projectBackupDir(projectTitle) : storage.backupsDir;
  shell.openPath(dir);
  return dir;
});

ipcMain.handle("file:saveBinary", async (_, defaultName, filters, base64Data) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    title: "导出文件",
    defaultPath: path.join(app.getPath("desktop"), defaultName),
    filters: filters || [{ name: "所有文件", extensions: ["*"] }]
  });
  if (res.canceled || !res.filePath) return null;
  fs.writeFileSync(res.filePath, Buffer.from(base64Data, "base64"));
  return res.filePath;
});

ipcMain.handle("file:saveText", async (_, defaultName, filters, textData) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    title: "导出文件",
    defaultPath: path.join(app.getPath("desktop"), defaultName),
    filters: filters || [{ name: "所有文件", extensions: ["*"] }]
  });
  if (res.canceled || !res.filePath) return null;
  fs.writeFileSync(res.filePath, textData, "utf8");
  return res.filePath;
});

// 原生静默导出 PDF（无需弹浏览器打印框，直接生成清晰排版 PDF）
ipcMain.handle("export:pdf", async (_, htmlContent, defaultName, landscape) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    title: "导出 PDF 名录",
    defaultPath: path.join(app.getPath("desktop"), safeName(defaultName) + ".pdf"),
    filters: [{ name: "PDF 文档 (*.pdf)", extensions: ["pdf"] }]
  });
  if (res.canceled || !res.filePath) return null;

  const printWin = new BrowserWindow({
    show: false,
    width: landscape ? 1122 : 794,
    height: landscape ? 794 : 1122,
    webPreferences: { sandbox: true }
  });
  try {
    await printWin.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(htmlContent));
    const pdfBuf = await printWin.webContents.printToPDF({
      printBackground: true,
      landscape: !!landscape,
      pageSize: "A4",
      margins: { top: 0.45, bottom: 0.45, left: 0.38, right: 0.38 }
    });
    fs.writeFileSync(res.filePath, pdfBuf);
    return res.filePath;
  } finally {
    printWin.destroy();
  }
});

// 内置检查更新
ipcMain.handle("app:checkUpdate", async (_, customUrl) => {
  const cfg = storage.readConfig();
  const url = (customUrl ?? cfg.updateUrl ?? "").trim();
  if (!url) {
    return { status: "unconfigured", currentVersion: pkg.version };
  }
  if (!/^https?:\/\//i.test(url)) {
    return { status: "error", currentVersion: pkg.version, message: "更新源地址必须以 http:// 或 https:// 开头。" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(url, { signal: controller.signal, headers: { "Cache-Control": "no-cache" } });
    if (!resp.ok) throw new Error(`服务器返回 HTTP ${resp.status}`);
    const data = await resp.json();
    const remoteVer = String(data.version || "").trim();
    if (!remoteVer) throw new Error("更新清单中缺少 version 字段。");
    const hasUpdate = compareSemver(remoteVer, pkg.version) > 0;
    return {
      status: hasUpdate ? "available" : "latest",
      currentVersion: pkg.version,
      latestVersion: remoteVer,
      date: data.date || "",
      notes: Array.isArray(data.notes) ? data.notes : (data.notes ? [String(data.notes)] : []),
      downloadUrl: data.downloadUrl || ""
    };
  } catch (err) {
    return {
      status: "error",
      currentVersion: pkg.version,
      message: err.name === "AbortError" ? "检查更新超时（请检查网络连接）。" : (err.message || "无法获取更新信息。")
    };
  } finally {
    clearTimeout(timer);
  }
});

ipcMain.handle("shell:openExternal", (_, url) => {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
});

ipcMain.handle("shell:openDataFolder", () => {
  shell.openPath(storage.dataDir);
  return storage.dataDir;
});

ipcMain.handle("shell:createShortcut", () => {
  if (process.platform !== "win32") return { ok: false, message: "仅支持 Windows 系统。" };
  const target = app.isPackaged ? process.execPath : process.execPath;
  const desktop = app.getPath("desktop");
  const shortcutPath = path.join(desktop, `${pkg.productName}.lnk`);
  const ok = shell.writeShortcutLink(shortcutPath, "replace", {
    target,
    args: app.isPackaged ? "" : `"${path.resolve(__dirname, "..")}"`,
    cwd: portableRoot,
    description: `${pkg.productName} — 离线人物关系星图与名录软件（制作者：${pkg.author}）`,
    icon: path.join(__dirname, "..", "assets", "icon.ico"),
    iconIndex: 0
  });
  return { ok, path: shortcutPath };
});

ipcMain.handle("window:setTitle", (_, title) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setTitle(title ? `${title} — ${pkg.productName}` : `${pkg.productName} v${pkg.version.slice(0, 3)}`);
  }
});
