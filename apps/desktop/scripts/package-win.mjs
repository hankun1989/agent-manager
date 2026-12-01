import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '../..');
const releaseDir = path.join(desktopRoot, 'release');
const appName = 'Agent Manager';

async function run(cmd, args, opts = {}) {
  const { stdout } = await execFileAsync(cmd, args, {
    maxBuffer: 50 * 1024 * 1024,
    ...opts,
  });
  return stdout;
}

/** 按 Microsoft ICO 规范（PNG-in-ICO，支持 Vista/Win10/Win11 高 DPI）生成多分辨率 icon.ico */
async function buildWinIco(pngPath, outIcoPath) {
  if (process.platform !== 'darwin') {
    // 非 macOS 宿主若已存在仓库预生成好的 icon.ico 则直接复用
    try {
      await fs.access(outIcoPath);
      console.log(`ℹ️  Reusing existing Windows icon: ${outIcoPath}`);
      return;
    } catch {
      // 回退为单尺寸 256px PNG-in-ICO
      const pngBuf = await fs.readFile(pngPath);
      const header = Buffer.alloc(6 + 16);
      header.writeUInt16LE(0, 0);
      header.writeUInt16LE(1, 2);
      header.writeUInt16LE(1, 4);
      header.writeUInt8(0, 6); // 0 表示 256px
      header.writeUInt8(0, 7);
      header.writeUInt8(0, 8);
      header.writeUInt8(0, 9);
      header.writeUInt16LE(1, 10);
      header.writeUInt16LE(32, 12);
      header.writeUInt32LE(pngBuf.length, 14);
      header.writeUInt32LE(header.length, 18);
      await fs.writeFile(outIcoPath, Buffer.concat([header, pngBuf]));
      return;
    }
  }

  const tmpDir = path.join(releaseDir, '.ico-tmp');
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });

  const sizes = [16, 32, 48, 64, 128, 256];
  const images = [];
  for (const px of sizes) {
    const outPng = path.join(tmpDir, `${px}.png`);
    await run('sips', ['-s', 'format', 'png', '-z', String(px), String(px), pngPath, '--out', outPng]);
    const buf = await fs.readFile(outPng);
    images.push({ px, buf });
  }

  const count = images.length;
  const headerSize = 6 + count * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(count, 4);

  let offset = headerSize;
  images.forEach(({ px, buf }, idx) => {
    const pos = 6 + idx * 16;
    header.writeUInt8(px >= 256 ? 0 : px, pos);
    header.writeUInt8(px >= 256 ? 0 : px, pos + 1);
    header.writeUInt8(0, pos + 2); // palette
    header.writeUInt8(0, pos + 3); // reserved
    header.writeUInt16LE(1, pos + 4); // planes
    header.writeUInt16LE(32, pos + 6); // bpp
    header.writeUInt32LE(buf.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += buf.length;
  });

  await fs.writeFile(outIcoPath, Buffer.concat([header, ...images.map((i) => i.buf)]));
  await fs.rm(tmpDir, { recursive: true, force: true });
  console.log('✅ Generated multi-resolution Windows icon.ico');
}

/** 读取本仓库实际安装的 Electron 版本号 */
async function resolveElectronVersion() {
  try {
    const electronPkg = JSON.parse(
      await fs.readFile(path.join(repoRoot, 'node_modules/electron/package.json'), 'utf8'),
    );
    if (electronPkg.version) return String(electronPkg.version);
  } catch {
    // fallback
  }
  const desktopPkg = JSON.parse(await fs.readFile(path.join(desktopRoot, 'package.json'), 'utf8'));
  return String(desktopPkg.devDependencies?.electron ?? '35.1.5').replace(/^[^0-9]*/, '');
}

/** 下载并缓存官方 Windows x64 Electron 运行时（优先使用 ELECTRON_MIRROR 或 npmmirror，再回退 GitHub Releases） */
async function ensureWinElectronZip(electronVersion) {
  const filename = `electron-v${electronVersion}-win32-x64.zip`;
  const cacheDir = path.join(os.homedir(), '.cache', 'am-electron');
  await fs.mkdir(cacheDir, { recursive: true });
  const cachedZip = path.join(cacheDir, filename);

  try {
    const st = await fs.stat(cachedZip);
    if (st.size > 50 * 1024 * 1024) {
      console.log(`✅ Reusing cached Electron Windows runtime: ${cachedZip}`);
      return cachedZip;
    }
  } catch {
    // 尚未缓存
  }

  const mirrorBase = (process.env.ELECTRON_MIRROR ?? '').replace(/\/+$/, '');
  const urls = [
    ...(mirrorBase ? [`${mirrorBase}/v${electronVersion}/${filename}`, `${mirrorBase}/${electronVersion}/${filename}`] : []),
    `https://github.com/electron/electron/releases/download/v${electronVersion}/${filename}`,
    `https://npmmirror.com/mirrors/electron/v${electronVersion}/${filename}`,
  ];

  const tmpZip = `${cachedZip}.downloading`;
  let lastErr;
  for (const url of urls) {
    console.log(`⬇️  Downloading Electron Windows x64 runtime from ${url} ...`);
    try {
      await run('curl', ['-fL', '--retry', '2', '--connect-timeout', '20', '-o', tmpZip, url]);
      const st = await fs.stat(tmpZip);
      if (st.size < 50 * 1024 * 1024) {
        throw new Error(`Downloaded file too small (${st.size} bytes)`);
      }
      await fs.rename(tmpZip, cachedZip);
      console.log(`✅ Cached Electron Windows runtime (${(st.size / 1024 / 1024).toFixed(1)} MB)`);
      return cachedZip;
    } catch (err) {
      lastErr = err;
      await fs.rm(tmpZip, { force: true }).catch(() => {});
      console.warn(`⚠️  Failed from ${url}, trying next mirror...`);
    }
  }
  throw new Error(`无法下载 Windows Electron 运行时（${filename}）：${lastErr}`);
}

async function extractZip(zipPath, destDir) {
  await fs.mkdir(destDir, { recursive: true });
  if (process.platform === 'win32') {
    await run('powershell', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
    ]);
  } else {
    await run('unzip', ['-q', '-o', zipPath, '-d', destDir]);
  }
}

async function createCleanWindowsZip(folderName, outZipPath) {
  await fs.rm(outZipPath, { force: true });
  if (process.platform === 'win32') {
    await run('powershell', [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${path.join(releaseDir, folderName).replace(/'/g, "''")}' -DestinationPath '${outZipPath.replace(/'/g, "''")}' -Force`,
    ]);
  } else {
    // 使用标准 zip 压缩（绝不生成 __MACOSX 元数据文件夹，Windows 资源管理器可直接解压运行）
    await run('zip', ['-rq', outZipPath, folderName], { cwd: releaseDir });
  }
}

async function packageWin() {
  const pkg = JSON.parse(await fs.readFile(path.join(desktopRoot, 'package.json'), 'utf8'));
  const version = pkg.version || '0.2.0';
  const electronVersion = await resolveElectronVersion();

  await fs.mkdir(releaseDir, { recursive: true });

  // 1. 生成 Windows 多分辨率 icon.ico
  const pngIcon = path.join(desktopRoot, 'assets/icon.png');
  const icoPath = path.join(desktopRoot, 'assets/icon.ico');
  await buildWinIco(pngIcon, icoPath);

  // 2. 确保 Windows x64 Electron 运行时已就绪
  const electronWinZip = await ensureWinElectronZip(electronVersion);

  const folderName = `Agent-Manager-${version}-win-x64`;
  const winAppDir = path.join(releaseDir, folderName);
  await fs.rm(winAppDir, { recursive: true, force: true });

  // 3. 解压 Electron Win64 框架
  await extractZip(electronWinZip, winAppDir);

  // 4. 放入应用源码与 esbuild 单文件产物（零外部 node_modules、免装 Node.js）
  const resourcesDir = path.join(winAppDir, 'resources');
  await fs.rm(path.join(resourcesDir, 'default_app.asar'), { force: true });

  const appResourcesDir = path.join(resourcesDir, 'app');
  await fs.mkdir(appResourcesDir, { recursive: true });
  await fs.cp(path.join(desktopRoot, 'src'), path.join(appResourcesDir, 'src'), { recursive: true });
  await fs.cp(path.join(desktopRoot, 'assets'), path.join(appResourcesDir, 'assets'), { recursive: true });
  await fs.cp(path.join(desktopRoot, 'bundle'), path.join(appResourcesDir, 'bundle'), { recursive: true });

  const runtimePkg = {
    name: 'agent-manager-desktop',
    version,
    type: 'module',
    main: './src/main.mjs',
  };
  await fs.writeFile(
    path.join(appResourcesDir, 'package.json'),
    `${JSON.stringify(runtimePkg, null, 2)}\n`,
    'utf8',
  );

  // 5. 将 electron.exe 重命名为 Agent Manager.exe
  const oldExe = path.join(winAppDir, 'electron.exe');
  const newExe = path.join(winAppDir, `${appName}.exe`);
  await fs.rename(oldExe, newExe);

  // 6. 附带简明 Windows 使用说明
  const winReadme = [
    `Agent Manager (AM) v${version} — Windows x64 免安装绿色版`,
    '====================================================',
    '',
    '使用方式：',
    '1. 请将本压缩包完整解压到任意本地目录（不要直接在压缩包预览窗口内双击运行）。',
    '2. 双击目录中的 "Agent Manager.exe" 即可启动（内置 Node 22 运行时，无需额外安装 Node.js）。',
    '3. 若 Windows Defender SmartScreen 弹出未签名提醒，点击「更多信息」→「仍要运行」即可。',
    '4. 首次打开后，点击左下角「成员」自动扫描本机已安装的 Codex / Claude / Grok / Gemini 等 CLI 工具。',
    '',
    '项目主页：https://github.com/hankun1989/agent-manager',
    '',
  ].join('\r\n');
  await fs.writeFile(path.join(winAppDir, '使用说明-Windows.txt'), winReadme, 'utf8');

  // 7. 打包为纯净 Windows 便携压缩包
  const outZipPath = path.join(releaseDir, `${folderName}.zip`);
  await createCleanWindowsZip(folderName, outZipPath);

  console.log(`\n🎉 Windows x64 绿色版打包完成！`);
  console.log(`   Dir: ${winAppDir}`);
  console.log(`   ZIP: ${outZipPath}\n`);
}

packageWin().catch((err) => {
  console.error('❌ Windows 打包失败:', err);
  process.exit(1);
});
