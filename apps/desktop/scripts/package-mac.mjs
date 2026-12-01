import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '../..');
const releaseDir = path.join(desktopRoot, 'release');
const appName = 'Agent Manager';
const appBundlePath = path.join(releaseDir, `${appName}.app`);

async function run(cmd, args) {
  const { stdout } = await execFileAsync(cmd, args, { maxBuffer: 20 * 1024 * 1024 });
  return stdout;
}

/** 按 Apple 官方 ICNS 二进制规范（ic07/ic08/ic09/ic10 嵌入标准 PNG）生成高分 macOS .icns，零依赖且兼容所有 macOS 版本 */
async function buildMacIcns(pngPath, outIcnsPath) {
  const tmpDir = path.join(releaseDir, '.icns-tmp');
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });

  const entries = [
    ['ic07', 128],
    ['ic08', 256],
    ['ic09', 512],
    ['ic10', 1024],
  ];

  const chunks = [];
  for (const [type, px] of entries) {
    const outPng = path.join(tmpDir, `${type}.png`);
    await run('sips', ['-s', 'format', 'png', '-z', String(px), String(px), pngPath, '--out', outPng]);
    const data = await fs.readFile(outPng);
    const header = Buffer.alloc(8);
    header.write(type, 0, 4, 'ascii');
    header.writeUInt32BE(8 + data.length, 4);
    chunks.push(header, data);
  }

  const body = Buffer.concat(chunks);
  const fileHeader = Buffer.alloc(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(8 + body.length, 4);

  await fs.writeFile(outIcnsPath, Buffer.concat([fileHeader, body]));
  await fs.rm(tmpDir, { recursive: true, force: true });
}

async function packageMac() {
  const electronAppSrc = path.join(repoRoot, 'node_modules/electron/dist/Electron.app');
  try {
    await fs.access(path.join(electronAppSrc, 'Contents/Frameworks'));
  } catch {
    throw new Error(
      `Electron.app 不完整或未安装（缺少 Contents/Frameworks：${electronAppSrc}）。若使用 Node 26+，请用 ditto -xk 从 ~/Library/Caches/electron 解压至 node_modules/electron/dist 后重试。`,
    );
  }

  const pkg = JSON.parse(await fs.readFile(path.join(desktopRoot, 'package.json'), 'utf8'));
  const version = pkg.version || '0.2.0';

  await fs.mkdir(releaseDir, { recursive: true });
  await fs.rm(appBundlePath, { recursive: true, force: true });

  // 1. 生成标准 macOS .icns 图标
  const pngIcon = path.join(desktopRoot, 'assets/icon.png');
  const icnsPath = path.join(desktopRoot, 'assets/icon.icns');
  await buildMacIcns(pngIcon, icnsPath);
  console.log('✅ Generated macOS icon.icns');

  // 2. 使用 ditto 完整保留符号链接与权限拷贝 Electron.app 框架
  await run('ditto', [electronAppSrc, appBundlePath]);

  // 3. 放入我们的应用代码与单文件打包产物（零外部 node_modules）
  const resourcesDir = path.join(appBundlePath, 'Contents/Resources');
  await fs.rm(path.join(resourcesDir, 'default_app.asar'), { force: true });

  const appResourcesDir = path.join(resourcesDir, 'app');
  await fs.mkdir(appResourcesDir, { recursive: true });
  await fs.cp(path.join(desktopRoot, 'src'), path.join(appResourcesDir, 'src'), { recursive: true });
  await fs.cp(path.join(desktopRoot, 'assets'), path.join(appResourcesDir, 'assets'), { recursive: true });
  await fs.cp(path.join(desktopRoot, 'bundle'), path.join(appResourcesDir, 'bundle'), { recursive: true });

  // 写入精简版运行期 package.json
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

  // 4. 替换 App 图标与 Info.plist 品牌信息
  await fs.copyFile(icnsPath, path.join(resourcesDir, 'electron.icns'));
  const plistPath = path.join(appBundlePath, 'Contents/Info.plist');
  const plistUpdates = [
    ['Set :CFBundleDisplayName', appName],
    ['Set :CFBundleName', appName],
    ['Set :CFBundleIdentifier', 'com.agentmanager.am'],
    ['Set :CFBundleShortVersionString', version],
    ['Set :CFBundleVersion', version],
  ];
  for (const [cmd, val] of plistUpdates) {
    await run('/usr/libexec/PlistBuddy', ['-c', `${cmd} ${val}`, plistPath]).catch(() => {});
  }

  // 5. 执行本地 ad-hoc 深度签名（Apple Silicon ARM64 macOS 必备）
  await run('codesign', ['--force', '--deep', '--sign', '-', appBundlePath]);
  console.log(`✅ Built and signed ${appBundlePath}`);

  // 6. 使用 macOS 原生 hdiutil 打包带 Applications 快捷方式的 .dmg 安装镜像
  const dmgStageDir = path.join(releaseDir, 'dmg-stage');
  await fs.mkdir(dmgStageDir, { recursive: true });
  await run('ditto', [appBundlePath, path.join(dmgStageDir, `${appName}.app`)]);
  await fs.symlink('/Applications', path.join(dmgStageDir, 'Applications'));

  const dmgPath = path.join(releaseDir, `Agent-Manager-${version}-arm64.dmg`);
  await run('hdiutil', [
    'create',
    '-volname',
    appName,
    '-srcfolder',
    dmgStageDir,
    '-ov',
    '-format',
    'UDZO',
    dmgPath,
  ]);
  await fs.rm(dmgStageDir, { recursive: true, force: true });

  console.log(`\n🎉 macOS 打包完成！`);
  console.log(`   App: ${appBundlePath}`);
  console.log(`   DMG: ${dmgPath}\n`);
}

packageMac().catch((err) => {
  console.error('❌ macOS 打包失败:', err);
  process.exit(1);
});
