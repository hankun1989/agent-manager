import fs from 'node:fs/promises';
import path from 'node:path';
import { expandHomePath } from '@am/drivers';
import type { AttachmentItem, AttachmentKind } from '@am/shared';
import { nanoid } from 'nanoid';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.heic']);
const SHEET_EXTS = new Set(['.csv', '.tsv', '.xlsx', '.xls', '.numbers', '.ods']);
const TEXT_PREVIEW_EXTS = new Set([
  '.csv',
  '.tsv',
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.css',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.go',
  '.rs',
  '.sql',
  '.sh',
]);

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
};

export function inferKind(fileName: string, mimeType = ''): AttachmentKind {
  const ext = path.extname(fileName).toLowerCase();
  if (mimeType.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image';
  if (SHEET_EXTS.has(ext) || mimeType.includes('spreadsheet') || mimeType.includes('excel') || mimeType.includes('csv')) {
    return 'spreadsheet';
  }
  return 'file';
}

export function inferMime(fileName: string, fallback = 'application/octet-stream'): string {
  const ext = path.extname(fileName).toLowerCase();
  return MIME_BY_EXT[ext] ?? fallback;
}

/** 清理用户从终端或 Finder 复制过来的路径（去引号、还原反斜杠空格、展开 ~） */
export function normalizeUserPath(rawPath: string): string {
  let cleaned = rawPath.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1);
  }
  cleaned = cleaned.replace(/\\ /g, ' ');
  return expandHomePath(cleaned);
}

async function readTextSnippet(filePath: string, fileName: string): Promise<string | undefined> {
  const ext = path.extname(fileName).toLowerCase();
  if (!TEXT_PREVIEW_EXTS.has(ext)) return undefined;
  try {
    const stat = await fs.stat(filePath);
    if (stat.size > 2 * 1024 * 1024) return undefined;
    const content = await fs.readFile(filePath, 'utf8');
    const trimmed = content.trim();
    if (!trimmed) return undefined;
    return trimmed.length > 2800 ? `${trimmed.slice(0, 2800)}\n...（已截断，完整内容请读取原文件）` : trimmed;
  } catch {
    return undefined;
  }
}

/** 扫描目录内前若干个相对文件路径与总数（忽略 .git 与 node_modules） */
async function scanFolderSummary(
  dirPath: string,
  maxDepth = 3,
): Promise<{ fileCount: number; sampleFiles: string[]; totalSize: number }> {
  let fileCount = 0;
  let totalSize = 0;
  const sampleFiles: string[] = [];

  const walk = async (cur: string, relBase: string, depth: number) => {
    if (depth > maxDepth || fileCount >= 500) return;
    let entries;
    try {
      entries = await fs.readdir(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === '.git' || ent.name === 'node_modules' || ent.name === '.DS_Store') continue;
      const full = path.join(cur, ent.name);
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        await walk(full, rel, depth + 1);
      } else if (ent.isFile()) {
        fileCount += 1;
        if (sampleFiles.length < 18) sampleFiles.push(rel);
        try {
          const st = await fs.stat(full);
          totalSize += st.size;
        } catch {
          // 忽略单文件 stat 失败
        }
      }
    }
  };

  await walk(dirPath, '', 0);
  return { fileCount, sampleFiles, totalSize };
}

export interface UploadedFilePayload {
  name: string;
  /** 若拖入的是文件夹，relativePath 形如 "my-folder/sub/a.csv" */
  relativePath?: string;
  mimeType?: string;
  dataBase64: string;
}

/**
 * 附件管理器：同时支持「浏览器拖放/粘贴落盘」与「零拷贝本机路径引用」，并维护图片预览映射
 */
export class AttachmentStore {
  private previewMap = new Map<string, { path: string; mimeType: string }>();
  private readonly baseDir: string;

  constructor(dataDir: string) {
    this.baseDir = path.join(dataDir, 'attachments');
  }

  getPreviewTarget(id: string): { path: string; mimeType: string } | undefined {
    return this.previewMap.get(id);
  }

  /** 注册已有附件的预览映射（服务重启后从历史消息恢复时可调用） */
  registerPreview(item: AttachmentItem) {
    if (item.kind === 'image' && item.storedPath) {
      this.previewMap.set(item.id, {
        path: item.storedPath,
        mimeType: item.mimeType || inferMime(item.name, 'image/png'),
      });
    }
  }

  /**
   * 方式 1：零拷贝引用本机绝对路径（文件 / 照片 / 表格 / 文件夹）
   */
  async referenceLocalPath(rawPath: string): Promise<AttachmentItem> {
    const resolved = path.resolve(normalizeUserPath(rawPath));
    let stat;
    try {
      stat = await fs.stat(resolved);
    } catch {
      throw new Error(`本机未找到该路径：${resolved}`);
    }

    const id = `att_${nanoid(10)}`;
    const name = path.basename(resolved) || resolved;

    if (stat.isDirectory()) {
      const { fileCount, sampleFiles, totalSize } = await scanFolderSummary(resolved);
      return {
        id,
        name,
        kind: 'folder',
        mimeType: 'inode/directory',
        size: totalSize,
        storedPath: resolved,
        fileCount,
        sampleFiles,
      };
    }

    const mimeType = inferMime(name);
    const kind = inferKind(name, mimeType);
    const textSnippet = await readTextSnippet(resolved, name);
    const item: AttachmentItem = {
      id,
      name,
      kind,
      mimeType,
      size: stat.size,
      storedPath: resolved,
      previewUrl: kind === 'image' ? `/api/attachments/preview/${id}` : undefined,
      textSnippet,
    };
    this.registerPreview(item);
    return item;
  }

  /**
   * 方式 2：保存浏览器拖放 / 粘贴 / 选择上传的文件、照片、表格或递归文件夹
   */
  async saveUploadedBatch(
    scope: string,
    files: UploadedFilePayload[],
  ): Promise<AttachmentItem[]> {
    if (files.length === 0) return [];
    const safeScope = scope.replace(/[^a-zA-Z0-9_-]/g, '_') || 'draft';

    // 将带目录结构的上传文件按顶层文件夹分组，独立单文件保持独立条目
    const folderGroups = new Map<string, UploadedFilePayload[]>();
    const standaloneFiles: UploadedFilePayload[] = [];

    for (const f of files) {
      const rel = (f.relativePath || '').replace(/^\/+/, '');
      if (rel.includes('/')) {
        const rootFolder = rel.split('/')[0] || 'folder';
        const list = folderGroups.get(rootFolder) ?? [];
        list.push({ ...f, relativePath: rel });
        folderGroups.set(rootFolder, list);
      } else {
        standaloneFiles.push(f);
      }
    }

    const items: AttachmentItem[] = [];

    // 1. 落盘每个递归拖入的文件夹（严格防御目录名与相对路径穿越）
    for (const [rawFolderName, groupFiles] of folderGroups) {
      const id = `att_${nanoid(10)}`;
      const cleanFolderName = path
        .basename(rawFolderName.replace(/\\/g, '/'))
        .replace(/[\\/:*?"<>|]/g, '_');
      const folderName =
        !cleanFolderName || cleanFolderName === '.' || cleanFolderName === '..'
          ? 'folder'
          : cleanFolderName;
      const batchRoot = path.join(this.baseDir, safeScope, id);
      const folderRoot = path.resolve(batchRoot, folderName);
      await fs.mkdir(folderRoot, { recursive: true });

      let totalSize = 0;
      const sampleFiles: string[] = [];

      for (const gf of groupFiles) {
        const relInside = (gf.relativePath || gf.name).replace(/\\/g, '/').split('/').slice(1).join('/') || gf.name;
        const safeRel = path
          .normalize(relInside)
          .replace(/^(\.\.(\/|\\|$))+/, '')
          .replace(/^\/+/, '');
        const dest = path.resolve(folderRoot, safeRel);
        if (!dest.startsWith(`${folderRoot}${path.sep}`)) {
          throw new Error(`检测到非法上传路径：${gf.relativePath || gf.name}`);
        }
        await fs.mkdir(path.dirname(dest), { recursive: true });
        const buf = Buffer.from(gf.dataBase64, 'base64');
        await fs.writeFile(dest, buf);
        totalSize += buf.byteLength;
        if (sampleFiles.length < 18) sampleFiles.push(safeRel);
      }

      items.push({
        id,
        name: folderName,
        kind: 'folder',
        mimeType: 'inode/directory',
        size: totalSize,
        storedPath: folderRoot,
        fileCount: groupFiles.length,
        sampleFiles,
      });
    }

    // 2. 落盘每个独立文件 / 照片 / 表格
    for (const f of standaloneFiles) {
      const id = `att_${nanoid(10)}`;
      const safeName = path.basename(f.name || 'file').replace(/[\\/:*?"<>|]/g, '_');
      const dir = path.join(this.baseDir, safeScope, id);
      await fs.mkdir(dir, { recursive: true });
      const dest = path.join(dir, safeName);
      const buf = Buffer.from(f.dataBase64, 'base64');
      await fs.writeFile(dest, buf);

      const mimeType = f.mimeType || inferMime(safeName);
      const kind = inferKind(safeName, mimeType);
      const textSnippet = await readTextSnippet(dest, safeName);

      const item: AttachmentItem = {
        id,
        name: safeName,
        kind,
        mimeType,
        size: buf.byteLength,
        storedPath: dest,
        previewUrl: kind === 'image' ? `/api/attachments/preview/${id}` : undefined,
        textSnippet,
      };
      this.registerPreview(item);
      items.push(item);
    }

    return items;
  }
}
