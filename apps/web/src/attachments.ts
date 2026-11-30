import type { AttachmentItem } from '@am/shared';
import { api } from './api';

interface RawUploadFile {
  name: string;
  relativePath?: string;
  mimeType?: string;
  dataBase64: string;
}

const IGNORED_NAMES = new Set(['.git', 'node_modules', '.DS_Store', 'dist', '.next']);

/** 将浏览器 File 对象编码为 base64 */
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const idx = result.indexOf(',');
      resolve(idx !== -1 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`));
    reader.readAsDataURL(file);
  });
}

/** 递归读取浏览器 DataTransferItem 拖入的文件夹与文件（最多 150 个文件防卡顿） */
async function collectEntryFiles(
  entry: FileSystemEntry,
  prefix = '',
  out: Array<{ file: File; relativePath?: string }> = [],
): Promise<Array<{ file: File; relativePath?: string }>> {
  if (out.length >= 150 || IGNORED_NAMES.has(entry.name)) return out;

  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) => {
      fileEntry.file(resolve, reject);
    });
    const rel = prefix ? `${prefix}/${entry.name}` : undefined;
    out.push({ file, relativePath: rel });
    return out;
  }

  if (entry.isDirectory) {
    const dirEntry = entry as FileSystemDirectoryEntry;
    const reader = dirEntry.createReader();
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const readBatch = (): Promise<FileSystemEntry[]> =>
      new Promise((resolve, reject) => reader.readEntries(resolve, reject));

    while (out.length < 150) {
      const batch = await readBatch();
      if (batch.length === 0) break;
      for (const child of batch) {
        if (out.length >= 150) break;
        await collectEntryFiles(child, nextPrefix, out);
      }
    }
  }
  return out;
}

/** 上传一组 File 对象（含可选文件夹相对路径），在 Electron 下优先走零拷贝路径引用 */
export async function processFileList(
  scope: string,
  fileList: Array<{ file: File; relativePath?: string }>,
): Promise<AttachmentItem[]> {
  if (fileList.length === 0) return [];

  // Electron 桌面端直接获取本机绝对路径，零拷贝秒引用（大文件/大文件夹也零负担）
  if (window.amDesktop?.getPathForFile) {
    const nativePaths = fileList
      .map((item) => window.amDesktop?.getPathForFile?.(item.file))
      .filter((p): p is string => Boolean(p));
    if (nativePaths.length === fileList.length) {
      const res = await api.referencePaths(nativePaths);
      return res.attachments;
    }
  }

  const payloads: RawUploadFile[] = [];
  for (const { file, relativePath } of fileList) {
    if (file.size > 20 * 1024 * 1024) {
      throw new Error(`文件「${file.name}」超过 20MB，建议直接点击「引用路径」零拷贝引用！`);
    }
    const dataBase64 = await fileToBase64(file);
    payloads.push({
      name: file.name,
      relativePath: relativePath || (file.webkitRelativePath || undefined),
      mimeType: file.type || undefined,
      dataBase64,
    });
  }

  const res = await api.uploadAttachments(scope, payloads);
  return res.attachments;
}

/** 处理窗口拖放事件（支持单/多文件、照片、表格、递归文件夹，Electron 自动零拷贝引用） */
export async function processDataTransfer(
  scope: string,
  dt: DataTransfer,
): Promise<AttachmentItem[]> {
  // 1. Electron 桌面端拖入时优先直接提取原生绝对路径
  if (window.amDesktop?.getPathForFile && dt.files.length > 0) {
    const paths: string[] = [];
    for (let i = 0; i < dt.files.length; i += 1) {
      const p = window.amDesktop.getPathForFile(dt.files[i]);
      if (p) paths.push(p);
    }
    if (paths.length > 0) {
      const res = await api.referencePaths(paths);
      return res.attachments;
    }
  }

  // 2. 浏览器中优先使用 webkitGetAsEntry 支持递归拖放文件夹
  const collected: Array<{ file: File; relativePath?: string }> = [];
  if (dt.items && dt.items.length > 0) {
    const entries: FileSystemEntry[] = [];
    for (let i = 0; i < dt.items.length; i += 1) {
      const item = dt.items[i];
      if (item.kind !== 'file') continue;
      const entry = item.webkitGetAsEntry?.();
      if (entry) {
        entries.push(entry);
      } else {
        const f = item.getAsFile();
        if (f) collected.push({ file: f });
      }
    }
    for (const entry of entries) {
      await collectEntryFiles(entry, '', collected);
    }
  } else if (dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i += 1) {
      collected.push({ file: dt.files[i] });
    }
  }

  if (collected.length > 0) {
    return processFileList(scope, collected);
  }

  return [];
}

/** 格式化文件体积 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
