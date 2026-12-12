"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const FORMAT_TAG = "relation-atlas";
const PBKDF2_ITERATIONS = 210000;

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function safeName(s) {
  return String(s || "未命名星图")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[ .]+$/, "")
    .slice(0, 60) || "未命名星图";
}

function atomicWrite(filePath, content) {
  ensureDir(path.dirname(filePath));
  const tmp = filePath + ".tmp." + process.pid + "." + Date.now();
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, filePath);
}

function getPortableRoot(isPackaged, appPath) {
  return isPackaged ? path.dirname(process.execPath) : appPath;
}

class PortableStorage {
  constructor(portableRoot) {
    this.root = portableRoot;
    this.dataDir = ensureDir(path.join(portableRoot, "data"));
    this.projectsDir = ensureDir(path.join(this.dataDir, "projects"));
    this.backupsDir = ensureDir(path.join(this.dataDir, "backups"));
    this.configPath = path.join(this.dataDir, "config.json");
  }

  readConfig() {
    const defaults = {
      recent: [],
      autoBackup: {
        enabled: true,
        onSave: true,
        intervalMinutes: 10,
        maxKeep: 20
      },
      updateUrl: "",
      autoCheckUpdate: false
    };
    try {
      if (!fs.existsSync(this.configPath)) return defaults;
      const raw = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
      return {
        ...defaults,
        ...raw,
        autoBackup: { ...defaults.autoBackup, ...(raw.autoBackup || {}) }
      };
    } catch {
      return defaults;
    }
  }

  writeConfig(patch) {
    const cur = this.readConfig();
    const next = {
      ...cur,
      ...patch,
      autoBackup: { ...cur.autoBackup, ...(patch.autoBackup || {}) }
    };
    atomicWrite(this.configPath, JSON.stringify(next, null, 2));
    return next;
  }

  recordRecent(filePath, meta = {}) {
    const cfg = this.readConfig();
    const abs = path.resolve(filePath);
    const list = (cfg.recent || []).filter(r => r.path.toLowerCase() !== abs.toLowerCase());
    list.unshift({
      path: abs,
      title: meta.title || path.basename(abs, path.extname(abs)),
      nodes: meta.nodes ?? 0,
      edges: meta.edges ?? 0,
      encrypted: !!meta.encrypted,
      updatedAt: new Date().toISOString()
    });
    return this.writeConfig({ recent: list.slice(0, 15) });
  }

  removeRecent(filePath) {
    const cfg = this.readConfig();
    const abs = path.resolve(filePath).toLowerCase();
    return this.writeConfig({ recent: (cfg.recent || []).filter(r => r.path.toLowerCase() !== abs) });
  }

  // AES-256-GCM 认证加密
  encryptDoc(docObj, password) {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, "sha256");
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const plain = Buffer.from(JSON.stringify(docObj), "utf8");
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      format: FORMAT_TAG,
      formatVersion: 1,
      encrypted: true,
      titleHint: docObj.title || "加密星图",
      kdf: "PBKDF2-SHA256",
      iterations: PBKDF2_ITERATIONS,
      salt: salt.toString("base64"),
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      ciphertext: ciphertext.toString("base64")
    };
  }

  decryptEnvelope(env, password) {
    const salt = Buffer.from(env.salt, "base64");
    const iv = Buffer.from(env.iv, "base64");
    const tag = Buffer.from(env.tag, "base64");
    const ciphertext = Buffer.from(env.ciphertext, "base64");
    const iterations = Number(env.iterations) || PBKDF2_ITERATIONS;
    const key = crypto.pbkdf2Sync(password, salt, iterations, 32, "sha256");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    try {
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return JSON.parse(plain.toString("utf8"));
    } catch {
      throw new Error("密码不正确，或文件数据已损坏。");
    }
  }

  saveProjectFile(filePath, docObj, password = null) {
    const abs = path.resolve(filePath);
    const envelope = password
      ? this.encryptDoc(docObj, password)
      : { format: FORMAT_TAG, formatVersion: 1, encrypted: false, data: docObj };
    atomicWrite(abs, JSON.stringify(envelope));
    this.recordRecent(abs, {
      title: docObj.title,
      nodes: docObj.nodes?.length || 0,
      edges: docObj.edges?.length || 0,
      encrypted: !!password
    });
    return { path: abs, encrypted: !!password, size: fs.statSync(abs).size };
  }

  openProjectFile(filePath, password = null) {
    const abs = path.resolve(filePath);
    if (!fs.existsSync(abs)) throw new Error("找不到该文件：" + abs);
    const raw = fs.readFileSync(abs, "utf8");
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("文件格式无效，不是标准的 .atlas 项目文件。");
    }
    if (parsed.format === FORMAT_TAG && parsed.encrypted) {
      if (!password) {
        return { needsPassword: true, path: abs, titleHint: parsed.titleHint || path.basename(abs) };
      }
      const docObj = this.decryptEnvelope(parsed, password);
      this.recordRecent(abs, {
        title: docObj.title,
        nodes: docObj.nodes?.length || 0,
        edges: docObj.edges?.length || 0,
        encrypted: true
      });
      return { needsPassword: false, path: abs, encrypted: true, doc: docObj };
    }
    const docObj = parsed.format === FORMAT_TAG ? parsed.data : parsed;
    if (!docObj || !Array.isArray(docObj.nodes) || !Array.isArray(docObj.edges)) {
      throw new Error("文件缺少有效的星图数据结构。");
    }
    this.recordRecent(abs, {
      title: docObj.title,
      nodes: docObj.nodes.length,
      edges: docObj.edges.length,
      encrypted: false
    });
    return { needsPassword: false, path: abs, encrypted: false, doc: docObj };
  }

  // 一键解析旧版 HTML 文件（原版与焕新优化版均兼容）
  importLegacyHtml(htmlPath) {
    const abs = path.resolve(htmlPath);
    if (!fs.existsSync(abs)) throw new Error("找不到所选 HTML 文件。");
    const text = fs.readFileSync(abs, "utf8");
    const m = /<script\s+type="application\/json"\s+id="payload">([\s\S]*?)<\/script>/i.exec(text);
    if (!m) throw new Error("该 HTML 文件中未找到关系星图数据（script#payload）。");
    const data = JSON.parse(m[1]);
    if (!Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
      throw new Error("HTML 中的数据结构不完整。");
    }
    return { sourcePath: abs, doc: data };
  }

  // 自动备份管理
  projectBackupDir(projectKeyOrTitle) {
    return ensureDir(path.join(this.backupsDir, safeName(projectKeyOrTitle)));
  }

  createBackup(projectTitle, docObj, password = null, reason = "auto") {
    const cfg = this.readConfig();
    const dir = this.projectBackupDir(projectTitle);
    const now = new Date();
    const pad = n => String(n).padStart(2, "0");
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
    const fname = `${stamp}_${reason}.atlas`;
    const fullPath = path.join(dir, fname);
    const envelope = password
      ? this.encryptDoc(docObj, password)
      : { format: FORMAT_TAG, formatVersion: 1, encrypted: false, data: docObj };
    atomicWrite(fullPath, JSON.stringify(envelope));

    // 按上限自动清理旧备份
    const maxKeep = Math.max(3, Math.min(100, Number(cfg.autoBackup?.maxKeep) || 20));
    const entries = fs.readdirSync(dir)
      .filter(f => f.endsWith(".atlas"))
      .map(f => ({ f, mtime: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const stale of entries.slice(maxKeep)) {
      try { fs.unlinkSync(path.join(dir, stale.f)); } catch {}
    }
    return { path: fullPath, name: fname, createdAt: now.toISOString() };
  }

  listBackups(projectTitle) {
    const dir = this.projectBackupDir(projectTitle);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter(f => f.endsWith(".atlas"))
      .map(f => {
        const fp = path.join(dir, f);
        const st = fs.statSync(fp);
        let encrypted = false, nodes = null, edges = null;
        try {
          const head = JSON.parse(fs.readFileSync(fp, "utf8"));
          encrypted = !!head.encrypted;
          if (!encrypted && head.data) {
            nodes = head.data.nodes?.length ?? null;
            edges = head.data.edges?.length ?? null;
          }
        } catch {}
        return {
          name: f,
          path: fp,
          size: st.size,
          mtime: st.mtime.toISOString(),
          encrypted,
          nodes,
          edges
        };
      })
      .sort((a, b) => b.mtime.localeCompare(a.mtime));
  }
}

module.exports = { PortableStorage, getPortableRoot, safeName, ensureDir };
