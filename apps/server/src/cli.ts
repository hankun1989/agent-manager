#!/usr/bin/env node
import path from 'node:path';
import { createServer } from './index.js';

const port = Number(process.env.AM_PORT ?? 4310);
const host = process.env.AM_HOST ?? '127.0.0.1';

createServer()
  .then(async ({ app, db }) => {
    await app.listen({ port, host });
    console.log(`\n🚀 Agent Manager (AM) 已启动：http://${host}:${port}`);
    console.log(`📦 本地数据目录：${db.dataDir}`);
    console.log(`🧩 自定义 CLI 适配器目录：${path.join(db.dataDir, 'adapters')}\n`);
  })
  .catch((err) => {
    console.error('启动 Agent Manager (AM) 失败：', err);
    process.exit(1);
  });
