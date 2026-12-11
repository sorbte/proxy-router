/**
 * 构建扩展产物到 dist/（不做 zip 压缩，直接输出可“加载已解压的扩展程序”的目录）。
 *
 * 用法：node scripts/pack.mjs
 * 产物：dist/proxy-router-extension-v<version>/
 *       （manifest.json 位于目录根部，Chrome/Edge 直接选择该目录即可加载）
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(ROOT, 'extension');
const DIST_DIR = path.join(ROOT, 'dist');

const manifest = JSON.parse(await fsp.readFile(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(await fsp.readFile(path.join(ROOT, 'package.json'), 'utf8'));
if (manifest.version !== pkg.version) {
  throw new Error(`版本不一致：manifest.json=${manifest.version}，package.json=${pkg.version}`);
}
const outDir = path.join(DIST_DIR, `proxy-router-extension-v${manifest.version}`);

if (!fs.existsSync(path.join(EXT_DIR, 'icons', 'icon128.png'))) {
  throw new Error('缺少图标，请先运行 python scripts/make_icons.py');
}

await fsp.mkdir(DIST_DIR, { recursive: true });
await fsp.rm(outDir, { recursive: true, force: true });
await fsp.cp(EXT_DIR, outDir, { recursive: true });

// 清理 dist 下历史 zip，以及旧版本构建目录（只保留当前版本）
for (const entry of await fsp.readdir(DIST_DIR)) {
  const full = path.join(DIST_DIR, entry);
  if (entry.endsWith('.zip')) {
    await fsp.rm(full, { force: true });
    console.log(`清理历史压缩包: ${entry}`);
    continue;
  }
  if (entry.startsWith('proxy-router-extension-v') && full !== outDir) {
    const stat = await fsp.stat(full);
    if (stat.isDirectory()) {
      await fsp.rm(full, { recursive: true, force: true });
      console.log(`清理旧版本目录: ${entry}`);
    }
  }
}

const files = [];
async function walk(dir, prefix = '') {
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    const rel = path.join(prefix, entry.name);
    if (entry.isDirectory()) await walk(path.join(dir, entry.name), rel);
    else files.push(rel);
  }
}
await walk(outDir);

console.log(`构建完成: ${outDir}`);
console.log(`文件数: ${files.length}（manifest.json 位于目录根部，可直接加载已解压扩展）`);
for (const file of files.sort()) console.log(`  ${file}`);
