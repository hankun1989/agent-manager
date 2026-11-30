const { contextBridge, ipcRenderer } = require('electron');

/**
 * 向前端安全暴露最小原生桌面能力（原生文件夹选择弹窗 + 平台标识）
 */
contextBridge.exposeInMainWorld('amDesktop', {
  isElectron: true,
  platform: process.platform,
  pickDirectory: () => ipcRenderer.invoke('am:pick-directory'),
});
