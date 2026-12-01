const { contextBridge, ipcRenderer, webUtils } = require('electron');

const authToken = (() => {
  try {
    return ipcRenderer.sendSync('am:get-auth-token') || '';
  } catch {
    return '';
  }
})();

/**
 * 向前端安全暴露最小原生桌面能力（原生文件夹选择弹窗 + 拖放获取本地真实绝对路径 + 本机会话令牌）
 */
contextBridge.exposeInMainWorld('amDesktop', {
  isElectron: true,
  platform: process.platform,
  authToken,
  pickDirectory: () => ipcRenderer.invoke('am:pick-directory'),
  getPathForFile: (file) => {
    try {
      return webUtils?.getPathForFile ? webUtils.getPathForFile(file) : null;
    } catch {
      return null;
    }
  },
  onWindowShown: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('am:window-shown', listener);
    return () => ipcRenderer.removeListener('am:window-shown', listener);
  },
  setTheme: (mode) => {
    ipcRenderer.invoke('am:set-theme', mode).catch(() => {});
  },
});
