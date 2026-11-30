const { contextBridge, ipcRenderer, webUtils } = require('electron');

/**
 * 向前端安全暴露最小原生桌面能力（原生文件夹选择弹窗 + 拖放获取本地真实绝对路径）
 */
contextBridge.exposeInMainWorld('amDesktop', {
  isElectron: true,
  platform: process.platform,
  pickDirectory: () => ipcRenderer.invoke('am:pick-directory'),
  getPathForFile: (file) => {
    try {
      return webUtils?.getPathForFile ? webUtils.getPathForFile(file) : null;
    } catch {
      return null;
    }
  },
});
