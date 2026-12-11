/**
 * 语法检查：对仓库里的所有 JavaScript 文件执行 `node --check`。
 * 用法：npm run check
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', 'dist', 'artifacts', '.git']);
const TARGETS = ['extension', 'scripts'];

function collect(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full, out);
    else if (/\.m?js$/.test(entry.name)) out.push(full);
  }
}

const files = [];
for (const target of TARGETS) collect(path.join(ROOT, target), files);

let failed = 0;
for (const file of files.sort()) {
  const rel = path.relative(ROOT, file);
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8', timeout: 30000 });
  if (result.error) {
    failed += 1;
    console.error(`✖ ${rel}: 无法执行 node --check（${result.error.message}）`);
    continue;
  }
  if (result.status === 0) continue;
  failed += 1;
  console.error(`✖ ${rel}`);
  if (result.stderr) console.error(result.stderr.trim());
}

console.log(`${files.length} file(s) checked, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
