import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.AM_PORT ?? 4310);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const DEV_URL = process.env.AM_DESKTOP_URL;

let serverProc = null;
let mainWindow = null;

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
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

/** 生产模式下由桌面端自动托管本地 @am/server 守护进程 */
async function ensureLocalServer() {
  if (DEV_URL) return;
  const alreadyUp = await waitForServer(SERVER_URL, 600);
  if (alreadyUp) return;

  const serverEntry = path.resolve(__dirname, '../../server/dist/cli.js');
  serverProc = spawn(process.execPath, [serverEntry], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      AM_PORT: String(PORT),
      AM_HOST: '127.0.0.1',
    },
    stdio: 'inherit',
  });

  const ready = await waitForServer(SERVER_URL, 15_000);
  if (!ready) {
    throw new Error(`本地服务未能在 ${SERVER_URL} 及时启动，请先运行 npm run build`);
  }
}

const ICON_PATH = path.resolve(__dirname, '../assets/icon.png');

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#FAF6F0',
    icon: ICON_PATH,
    title: 'Agent Manager (AM)',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  void mainWindow.loadURL(DEV_URL || SERVER_URL);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('am:pick-directory', async () => {
  const res = await dialog.showOpenDialog({
    title: '选择项目工作目录',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  return res.filePaths[0];
});

app.whenReady().then(async () => {
  if (process.platform === 'darwin' && app.dock) {
    app.dock.setIcon(ICON_PATH);
  }
  await ensureLocalServer();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  if (serverProc && !serverProc.killed) {
    serverProc.kill('SIGTERM');
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
