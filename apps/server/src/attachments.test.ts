import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AttachmentStore } from './attachments.js';

test('AttachmentStore 支持零拷贝本机路径引用（表格/文件夹）与拖放上传落盘', async () => {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'am-att-test-'));
  const store = new AttachmentStore(path.join(baseDir, 'am-data'));

  try {
    // 1. 准备本地 CSV 表格与文件夹
    const sampleDir = path.join(baseDir, 'my-folder');
    await fs.mkdir(sampleDir, { recursive: true });
    const csvPath = path.join(sampleDir, 'scores.csv');
    await fs.writeFile(csvPath, 'name,score\n小明,98\n小红,95\n', 'utf8');

    // 零拷贝引用单文件表格
    const csvRef = await store.referenceLocalPath(csvPath);
    assert.equal(csvRef.kind, 'spreadsheet');
    assert.equal(csvRef.storedPath, csvPath);
    assert.ok(csvRef.textSnippet?.includes('小明,98'));

    // 零拷贝引用本地文件夹
    const dirRef = await store.referenceLocalPath(sampleDir);
    assert.equal(dirRef.kind, 'folder');
    assert.equal(dirRef.fileCount, 1);
    assert.ok(dirRef.sampleFiles?.includes('scores.csv'));

    // 2. 模拟浏览器拖放上传（照片 + 递归文件夹）
    const uploaded = await store.saveUploadedBatch('room_demo', [
      {
        name: 'demo.png',
        mimeType: 'image/png',
        dataBase64: Buffer.from('fake-png-bytes').toString('base64'),
      },
      {
        name: 'a.md',
        relativePath: 'docs-bundle/sub/a.md',
        mimeType: 'text/markdown',
        dataBase64: Buffer.from('# hello').toString('base64'),
      },
    ]);
    assert.equal(uploaded.length, 2);
    const folderItem = uploaded.find((i) => i.kind === 'folder');
    const imgItem = uploaded.find((i) => i.kind === 'image');
    assert.ok(folderItem && folderItem.fileCount === 1);
    assert.ok(imgItem && imgItem.previewUrl?.startsWith('/api/attachments/preview/'));
    assert.ok(store.getPreviewTarget(imgItem.id));

    // 3. 验证顶层目录名包含 .. 时不会发生路径穿越，安全限制在附件目录内
    const safeUpload = await store.saveUploadedBatch('room_demo', [
      {
        name: 'note.txt',
        relativePath: '../escape/note.txt',
        mimeType: 'text/plain',
        dataBase64: Buffer.from('safe').toString('base64'),
      },
    ]);
    assert.equal(safeUpload.length, 1);
    assert.ok(safeUpload[0].storedPath.startsWith(path.join(baseDir, 'am-data', 'attachments')));
  } finally {
    await fs.rm(baseDir, { recursive: true, force: true });
  }
});
