import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, screen, shell } from 'electron';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEV_URL = process.env.AM_DESKTOP_URL;
const ICON_PNG_PATH = path.resolve(__dirname, '../assets/icon.png');
const ICON_ICO_PATH = path.resolve(__dirname, '../assets/icon.ico');
const ICON_PATH =
  process.platform === 'win32' && fs.existsSync(ICON_ICO_PATH) ? ICON_ICO_PATH : ICON_PNG_PATH;
/** 本次桌面端启动专属的本机控制面会话凭证，防止外部网页跨站调用本地端口 */
const AUTH_TOKEN = DEV_URL ? '' : crypto.randomBytes(24).toString('hex');

let serverProc = null;
let serverExited = false;
let mainWindow = null;
let isQuitting = false;

/** 读取上次持久化的窗口尺寸与坐标（自动校验屏幕可见区域，防止外接显示器拔出后窗口跑出屏幕外） */
function loadWindowBounds() {
  const defaults = { width: 1440, height: 920 };
  try {
    const stateFile = path.join(app.getPath('userData'), 'window-state.json');
    if (!fs.existsSync(stateFile)) return defaults;
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const width = Number.isFinite(raw.width) && raw.width >= 1024 ? Math.round(raw.width) : defaults.width;
    const height = Number.isFinite(raw.height) && raw.height >= 680 ? Math.round(raw.height) : defaults.height;
    if (Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
      const candidate = { x: Math.round(raw.x), y: Math.round(raw.y), width, height };
      const display = screen.getDisplayMatching(candidate);
      const wa = display?.workArea;
      if (
        wa &&
        candidate.x + candidate.width > wa.x + 80 &&
        candidate.x < wa.x + wa.width - 80 &&
        candidate.y + candidate.height > wa.y + 80 &&
        candidate.y < wa.y + wa.height - 80
      ) {
        return candidate;
      }
    }
    return { width, height };
  } catch {
    return defaults;
  }
}

/** 保存当前窗口尺寸与位置，冷启动重开也能保持原位 */
function saveWindowBounds(win) {
  if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
  try {
    const bounds = win.getBounds();
    const stateFile = path.join(app.getPath('userData'), 'window-state.json');
    fs.writeFileSync(stateFile, JSON.stringify(bounds), 'utf8');
  } catch {
    // ignore
  }
}

/** 补全桌面端启动时默认缺失的常用 CLI PATH 目录（自动适配 macOS/Linux 与 Windows 分隔符） */
function buildDesktopEnv(extra = {}) {
  const home = os.homedir();
  const isWin = process.platform === 'win32';
  const extraPaths = isWin
    ? [
        path.join(home, '.local', 'bin'),
        process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : '',
        path.join(home, 'AppData', 'Roaming', 'npm'),
        path.join(home, 'scoop', 'shims'),
        path.join(home, '.cargo', 'bin'),
      ].filter(Boolean)
    : [
        path.join(home, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
      ];
  const currentPath = process.env.PATH ?? process.env.Path ?? '';
  const mergedPath = Array.from(
    new Set([...extraPaths, ...currentPath.split(path.delimiter).filter(Boolean)]),
  ).join(path.delimiter);
  return {
    ...process.env,
    PATH: mergedPath,
    ...(isWin ? { Path: mergedPath } : {}),
    ...extra,
  };
}

/** 探测可用的本地监听端口（优先 4318，被占时自动顺延） */
async function findAvailablePort(startPort = 4318) {
  for (let p = startPort; p < startPort + 30; p += 1) {
    const ok = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', () => resolve(false));
      srv.listen(p, '127.0.0.1', () => {
        srv.close(() => resolve(true));
      });
    });
    if (ok) return p;
  }
  return 0;
}

/** 寻找最合适的 Node 运行时（Windows 直接复用 Electron 内置 Node 22 免安装且不弹黑窗；macOS/Linux 优先校验本机 Node >=22） */
function resolveNodeBinary() {
  if (process.platform === 'win32') {
    return { bin: process.execPath, useElectronAsNode: true };
  }
  const candidates = ['/opt/homebrew/bin/node', '/usr/local/bin/node'];
  for (const c of candidates) {
    if (!fs.existsSync(c)) continue;
    try {
      const ver = execFileSync(c, ['-v'], { encoding: 'utf8', timeout: 2000 }).trim();
      const major = Number.parseInt(ver.replace(/^v/, '').split('.')[0] ?? '', 10);
      if (Number.isFinite(major) && major >= 22) {
        return { bin: c, useElectronAsNode: false };
      }
    } catch {
      // 跳过异常或低版本 Node
    }
  }
  return { bin: process.execPath, useElectronAsNode: true };
}

/** 解析打包态与开发态下的后端入口与前端静态目录 */
function resolveBundlePaths() {
  const localBundle = path.resolve(__dirname, '../bundle');
  const unpackedBundle = path.join(process.resourcesPath, 'app.asar.unpacked', 'bundle');

  if (fs.existsSync(path.join(localBundle, 'server.cjs'))) {
    return {
      serverEntry: path.join(localBundle, 'server.cjs'),
      webDist: path.join(localBundle, 'web'),
    };
  }
  if (app.isPackaged && fs.existsSync(path.join(unpackedBundle, 'server.cjs'))) {
    return {
      serverEntry: path.join(unpackedBundle, 'server.cjs'),
      webDist: path.join(unpackedBundle, 'web'),
    };
  }
  return {
    serverEntry: path.resolve(__dirname, '../../server/dist/cli.js'),
    webDist: path.resolve(__dirname, '../../web/dist'),
  };
}

/** 等待本地守护服务就绪 */
async function waitForServer(url, timeoutMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return true;
    } catch {
      // 尚未就绪
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

/** 启动内置 @am/server 本地守护服务 */
async function ensureLocalServer() {
  if (DEV_URL) return DEV_URL;

  const port = Number(process.env.AM_PORT) || (await findAvailablePort(4318));
  const serverUrl = `http://127.0.0.1:${port}`;
  const { serverEntry, webDist } = resolveBundlePaths();
  const { bin, useElectronAsNode } = resolveNodeBinary();

  serverExited = false;
  serverProc = spawn(bin, [serverEntry, '--port', String(port)], {
    cwd: os.homedir(),
    env: buildDesktopEnv({
      ...(useElectronAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      AM_PORT: String(port),
      AM_HOST: '127.0.0.1',
      AM_WEB_DIST: webDist,
      AM_AUTH_TOKEN: AUTH_TOKEN,
      // 避免新建任务群默认工作目录落成整个用户主目录 ~
      AM_DEFAULT_WORKSPACE: '',
    }),
    stdio: 'pipe',
    windowsHide: true,
  });
  serverProc.on('exit', () => {
    serverExited = true;
  });

  let stderrLog = '';
  serverProc.stderr?.on('data', (chunk) => {
    stderrLog += chunk.toString('utf8');
  });

  const ready = await waitForServer(serverUrl, 15_000);
  if (!ready) {
    throw new Error(
      `内置本地服务启动失败（${serverUrl}）：\n${stderrLog.slice(-600) || '请检查本机 Node 环境'}`,
    );
  }
  return serverUrl;
}

/** 注册 macOS 标准应用与编辑菜单（确保 Cmd+C / Cmd+V / Cmd+A / Cmd+Z 全部丝滑可用） */
function setupNativeMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: 'Agent Manager',
            submenu: [
              { role: 'about', label: '关于 Agent Manager' },
              { type: 'separator' },
              { role: 'services', label: '服务' },
              { type: 'separator' },
              { role: 'hide', label: '隐藏 Agent Manager' },
              { role: 'hideOthers', label: '隐藏其他' },
              { role: 'unhide', label: '全部显示' },
              { type: 'separator' },
              { role: 'quit', label: '退出 Agent Manager' },
            ],
          },
        ]
      : []),
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '刷新界面' },
        { role: 'forceReload', label: '强制刷新' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '进入全屏' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'close', label: '关闭窗口' },
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        ...(isMac ? [{ type: 'separator' }, { role: 'front', label: '前置全部窗口' }] : []),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function currentWindowBgColor() {
  return nativeTheme.shouldUseDarkColors ? '#131417' : '#FFFFFF';
}

function createWindow(targetUrl) {
  const isMac = process.platform === 'darwin';
  const savedBounds = loadWindowBounds();
  mainWindow = new BrowserWindow({
    ...savedBounds,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: currentWindowBgColor(),
    icon: ICON_PATH,
    title: 'Agent Manager (AM)',
    autoHideMenuBar: !isMac,
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    ...(isMac ? { trafficLightPosition: { x: 15, y: 20 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  let boundsSaveTimer = null;
  const scheduleBoundsSave = () => {
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
    boundsSaveTimer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) saveWindowBounds(mainWindow);
    }, 250);
  };
  mainWindow.on('resize', scheduleBoundsSave);
  mainWindow.on('move', scheduleBoundsSave);

  mainWindow.on('show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('am:window-shown');
    }
  });

  // macOS 原生体验：点击红叉或 Cmd+W 仅隐藏窗口而不销毁页面，从 Dock 再次点开 0ms 秒回原位免刷新！
  mainWindow.on('close', (event) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      saveWindowBounds(mainWindow);
    }
    if (process.platform === 'darwin' && !isQuitting && mainWindow && !mainWindow.isDestroyed()) {
      event.preventDefault();
      if (mainWindow.isFullScreen()) {
        mainWindow.once('leave-full-screen', () => {
          if (mainWindow && !mainWindow.isDestroyed() && !isQuitting) {
            mainWindow.hide();
          }
        });
        mainWindow.setFullScreen(false);
      } else {
        mainWindow.hide();
      }
    }
  });

  void mainWindow.loadURL(targetUrl);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.on('am:get-auth-token', (event) => {
  event.returnValue = AUTH_TOKEN;
});

ipcMain.handle('am:set-theme', (_event, mode) => {
  const valid = mode === 'light' || mode === 'dark' || mode === 'system' ? mode : 'system';
  nativeTheme.themeSource = valid;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(currentWindowBgColor());
  }
  return { ok: true, isDark: nativeTheme.shouldUseDarkColors };
});

nativeTheme.on('updated', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(currentWindowBgColor());
  }
});

ipcMain.handle('am:pick-directory', async () => {
  const res = await dialog.showOpenDialog({
    title: '选择项目工作目录或文件夹',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  return res.filePaths[0];
});

let runningUrl = null;

app.whenReady().then(async () => {
  setupNativeMenu();
  if (process.platform === 'darwin' && app.dock && fs.existsSync(ICON_PATH)) {
    app.dock.setIcon(ICON_PATH);
  }
  try {
    runningUrl = await ensureLocalServer();
    createWindow(runningUrl);
  } catch (err) {
    dialog.showErrorBox('Agent Manager 启动失败', err instanceof Error ? err.message : String(err));
    app.quit();
  }

  app.on('activate', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (!mainWindow.isVisible()) {
        mainWindow.show();
      }
      mainWindow.focus();
      return;
    }
    if (runningUrl) {
      createWindow(runningUrl);
    }
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  if (serverProc && !serverExited) {
    const proc = serverProc;
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    setTimeout(() => {
      if (!serverExited) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }, 1000).unref();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
