// 依存パッケージ不要の簡易チェック（構文・Service Worker の一致）
//  1. server.js / sw.js / src 配下のJSの構文
//  2. index.html のインライン <script> の構文
//  3. sw.js と public/sw.js が同一であること（ずれると更新後に古い画面が残る原因になる）
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(ent => {
    const p = path.join(dir, ent.name);
    return ent.isDirectory() ? walk(p) : [p];
  });
}

const jsFiles = [
  path.join(root, 'server.js'), path.join(root, 'sw.js'), path.join(root, 'public/sw.js'),
  ...walk(path.join(root, 'src')).filter(f => f.endsWith('.js')),
];
for (const f of jsFiles) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { errors.push(`構文エラー: ${path.relative(root, f)}\n${String(e.stderr || e.message).split('\n').slice(0, 6).join('\n')}`); }
}

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const re = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi;
let m, n = 0;
while ((m = re.exec(html))) {
  n++;
  if (/type\s*=\s*["']module["']/.test(m[1])) continue;
  try { new vm.Script(m[2], { filename: `index.html inline script #${n}` }); }
  catch (e) { errors.push(`構文エラー: index.html インラインscript #${n}: ${e.message}`); }
}

const a = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const b = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
if (a !== b) errors.push('sw.js と public/sw.js の内容が違います（どちらかを書き換えたら両方そろえてください）');

if (errors.length) { console.error(errors.join('\n\n')); process.exit(1); }
console.log(`OK: JS ${jsFiles.length}件 + インラインscript ${n}件の構文、sw.js の一致を確認`);
