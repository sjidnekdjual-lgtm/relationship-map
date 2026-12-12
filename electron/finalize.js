"use strict";
const path = require("path");
const fs = require("fs");
const { rcedit } = require("rcedit");

const projRoot = path.resolve(__dirname, "..");
const unpackedDir = path.join(projRoot, "dist", "win-unpacked");
const exePath = path.join(unpackedDir, "关系星图Atlas.exe");
const iconPath = path.join(projRoot, "assets", "icon.ico");

async function main() {
  // 1. 注入图三高清图标与 Windows 文件元数据
  await rcedit(exePath, {
    icon: iconPath,
    "file-version": "1.0.0.0",
    "product-version": "1.0.0.0",
    "version-string": {
      ProductName: "关系星图 Atlas",
      FileDescription: "关系星图 Atlas — 离线人物关系星图与名录软件",
      CompanyName: "三日",
      LegalCopyright: "Copyright © 2026 三日",
      OriginalFilename: "关系星图Atlas.exe"
    }
  });
  console.log("1. 已成功注入图三高清 ICO 图标与版本/作者元数据！");

  // 2. 精简非中英文语言包（减少约 25 MB 冗余体积）
  const localesDir = path.join(unpackedDir, "locales");
  if (fs.existsSync(localesDir)) {
    const keep = new Set(["zh-CN.pak", "zh-TW.pak", "en-US.pak"]);
    let removed = 0;
    for (const f of fs.readdirSync(localesDir)) {
      if (!keep.has(f)) { fs.unlinkSync(path.join(localesDir, f)); removed++; }
    }
    console.log(`2. 已精简 ${removed} 个无用语言包，保留 zh-CN / zh-TW / en-US。`);
  }

  // 3. 写入简洁便携使用说明
  const readme = [
    "================================================",
    "  关系星图 Atlas v1.0（Windows 绿色免安装便携版）",
    "  制作者：三日",
    "================================================",
    "",
    "【快速开始】",
    "1. 双击「关系星图Atlas.exe」即可直接运行，无需安装。",
    "2. 首次打开会进入启动台，可选择 4 套普适模板新建关系图，或直接把旧版 .html 关系图拖进窗口一键导入。",
    "3. 在软件内点击「ℹ️ 关于与更新 -> 创建桌面快捷方式」可一键生成桌面图标。",
    "",
    "【数据与便携目录】",
    "- 本软件为纯绿色便携版，所有配置、默认项目与自动备份全部保存在同级 data\\ 目录，不向 C 盘写入垃圾：",
    "  * data\\projects\\  默认保存的 .atlas 关系图项目文件",
    "  * data\\backups\\   自动生成的历史快照备份（可在软件内一键恢复）",
    "  * data\\config.json 软件配置与最近打开列表",
    "- 换电脑或发给他人复用：",
    "  * 分享空白软件给他人：只需把本文件夹（不含 data\\ 目录）打包发给对方即可。",
    "  * 个人整套带走：连同 data\\ 目录一起复制到 U 盘或网盘即可无缝延续。",
    "",
    "【隐私与加密】",
    "- 菜单「文件与更多 -> 加密与密码设置」支持 AES-256-GCM 强加密，未输入正确密码无法读取任何数据。",
    "- 请妥善保管密码，软件完全离线运行，无云端找回机制。",
    ""
  ].join("\r\n");
  fs.writeFileSync(path.join(unpackedDir, "使用说明.txt"), readme, "utf8");
  console.log("3. 已写入便携版「使用说明.txt」。");
}

main().catch(err => { console.error(err); process.exit(1); });
