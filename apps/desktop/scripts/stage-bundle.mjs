import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '../..');
const bundleDir = path.join(desktopRoot, 'bundle');
const webSrcDir = path.join(repoRoot, 'apps/web/dist');
const webDestDir = path.join(bundleDir, 'web');

async function stageBundle() {
  await fs.rm(bundleDir, { recursive: true, force: true });
  await fs.mkdir(bundleDir, { recursive: true });

  // 1. 将 @am/server + @am/drivers + @am/shared + fastify 等全部纯 JS 依赖单文件打包，彻底告别 asar/monorepo 路径问题
  await esbuild.build({
    entryPoints: [path.join(repoRoot, 'apps/server/src/cli.ts')],
    outfile: path.join(bundleDir, 'server.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    sourcemap: false,
    // Node 内置模块（含 node:sqlite）保持外部引用
    external: ['node:*'],
    logLevel: 'info',
  });

  // 2. 拷贝编译好的前端静态产物（含 am-logo.png 与 favicon.png）
  await fs.cp(webSrcDir, webDestDir, { recursive: true });

  console.log(`✅ Desktop bundle staged cleanly at ${bundleDir}`);
}

stageBundle().catch((err) => {
  console.error('❌ Failed to stage desktop bundle:', err);
  process.exit(1);
});
