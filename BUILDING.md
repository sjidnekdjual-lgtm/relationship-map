# 从源码运行与打包 / Building from source

在 Windows x64 上构建。需要 Node.js 22 和 npm。首次安装依赖会下载 Electron。

Build on Windows x64 with Node.js 22 and npm. The initial dependency install downloads Electron.

```powershell
npm ci
npm start
```

生成 Windows 便携版 / Build the Windows portable app:

```powershell
npm run pack:portable
node electron/finalize.js
```

打包结果在 `dist/win-unpacked/`。双击 `关系星图Atlas.exe` 即可启动。首次启动时，软件会创建同级的 `data/`。分享软件时，压缩整个输出文件夹并排除 `data/`，以免带入已有的项目、配置和备份。

The portable build is in `dist/win-unpacked/`. Double-click `关系星图Atlas.exe` to start it. On first launch the app creates a sibling `data/` folder. When distributing the portable app, zip the output folder without `data/` to leave out existing projects, settings, and backups.
