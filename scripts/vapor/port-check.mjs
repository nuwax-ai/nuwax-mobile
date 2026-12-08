#!/usr/bin/env node
/**
 * port-check.mjs —— 重构 / 拆分类合并后的「旧适配搬移完整性」核对（规约 ③ 第 14 步的独立复核之一）
 *
 * 场景：主线把某个文件拆成多个文件（或整体搬走），合并只报一两个冲突，但被搬走的脚本 / 样式带走的是
 * 主线版本——蒸汽侧在旧文件上的适配全在「没冲突」的新文件里丢了。审计为 0 说明不了有没有搬全。
 *
 * 做法：取蒸汽侧在指定路径上的适配 patch（git diff <上次合并点> <合并前蒸汽 tip> -- <路径>），
 * 逐行核对当前工作区（范围可以是文件，也可以是目录）：
 *   - 适配新增的行（+）：在当前工作区一次都找不到 → 报「缺失」；
 *   - 适配删除的行（−）：同一 patch 里没有以别的形态加回来、且当前工作区的出现次数比合并前还多 → 报「复活」。
 *     （同一行在别处本来就有的正常出现不算——按次数比，不按「出现过」判。）
 * 不核对：注释、import（整段跳过，由审计 V10 与编译把关）、通用短行（return 0; 之类）。
 * 归一化：压空白；去 class 化前缀（this. / this.view.<模块>.）；去 function / private / export / readonly / async / const。
 *
 * 用法：
 *   node scripts/vapor/port-check.mjs <baseRef> <vaporRef> <patchPath> [morePatchPaths...]
 *       核对范围默认 = 这批路径（路径可以是目录，递归取 .uts/.uvue/.scss/.ts）
 *   node scripts/vapor/port-check.mjs <baseRef> <vaporRef> --in <dirOrFile,...> -- <patchPath...>
 *       拆分后适配落在新目录时，用 --in 指定核对范围
 *   例：node scripts/vapor/port-check.mjs 774647421 aae7abab3 \
 *         --in pages/message/components/chat-view.uvue,pages/message/components/chat-view-runtime \
 *         -- pages/message/components/chat-view.uvue
 *
 * 退出码：有「缺失」或「复活」→ 1；否则 0。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');

function parseArgs(argv) {
  const sep = argv.indexOf('--');
  const head = sep >= 0 ? argv.slice(0, sep) : argv;
  const tail = sep >= 0 ? argv.slice(sep + 1) : [];
  const at = head.indexOf('--in');
  const inPaths = at >= 0 ? head[at + 1].split(',').map((s) => s.trim()).filter(Boolean) : null;
  const rest = at >= 0 ? [...head.slice(0, at), ...head.slice(at + 2)] : head;
  return { baseRef: rest[0], vaporRef: rest[1], patchPaths: [...rest.slice(2), ...tail], inPaths };
}

const { baseRef, vaporRef, patchPaths, inPaths } = parseArgs(process.argv.slice(2));
if (!baseRef || !vaporRef || !patchPaths.length) {
  console.error('用法：node scripts/vapor/port-check.mjs <baseRef> <vaporRef> <patchPath...> [--in <dirOrFile,...> -- <patchPath...>]');
  process.exit(2);
}

const norm = (raw) => raw.trim()
  .replace(/\bthis\.view\.[A-Za-z]+\./g, '')
  .replace(/\bthis\.[A-Za-z]+\./g, '')
  .replace(/\bthis\./g, '')
  .replace(/^(?:private|public|protected|export|readonly|async|function)\s+/, '')
  .replace(/^const\s+(\w+)\s*=/, '$1 =')
  .replace(/\s+/g, ' ')
  .trim();

const GENERIC = new Set(['}', '{', '},', ');', ']);', '});', 'return;', 'return 0;', 'return false;', 'return true;', 'return null;', 'try {', 'else {', '} catch (_e) {', '} catch (_error) {']);
const isComment = (n) => /^(\/\/|\/\*|\*|#ifdef|#ifndef|#endif|#else)/.test(n);

const exists = (p) => statSync(path.join(REPO_ROOT, p), { throwIfNoEntry: false }) != null;
function collect(p) {
  if (!exists(p)) return [];
  if (statSync(path.join(REPO_ROOT, p)).isFile()) return [p];
  return readdirSync(path.join(REPO_ROOT, p), { recursive: true })
    .map((n) => path.join(p, String(n)))
    .filter((n) => /\.(uts|uvue|scss|ts)$/.test(n) && statSync(path.join(REPO_ROOT, n)).isFile());
}

const gitShow = (ref, p) => {
  try { return execFileSync('git', ['show', `${ref}:${p}`], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return ''; }
};
const bump = (map, k, d = 1) => map.set(k, (map.get(k) || 0) + d);

// 当前工作区（核对范围）与合并前蒸汽侧（patch 路径）各行的出现次数
const nowCount = new Map();
const targets = (inPaths || patchPaths).flatMap(collect);
for (const f of targets) for (const raw of readFileSync(path.join(REPO_ROOT, f), 'utf8').split('\n')) { const n = norm(raw); if (n) bump(nowCount, n); }
const oldCount = new Map();
for (const p of patchPaths) for (const f of collect(p)) for (const raw of gitShow(vaporRef, f).split('\n')) { const n = norm(raw); if (n) bump(oldCount, n); }

// 解析 patch：import 整段跳过；收集 + 行与 − 行
const patch = execFileSync('git', ['diff', baseRef, vaporRef, '--', ...patchPaths], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
let hunk = 0, inImport = false;
const plus = new Map();   // 行 → 首次出现的 hunk
const minus = [];         // {hunk, line}
let plusChecked = 0, minusChecked = 0;
for (const line of patch.split('\n')) {
  if (line.startsWith('@@')) { hunk++; inImport = false; continue; }
  if (/^(\+\+\+|---|diff |index )/.test(line)) continue;
  let sign = null, body = line;
  if (line.startsWith('+')) { sign = '+'; body = line.slice(1); }
  else if (line.startsWith('-')) { sign = '-'; body = line.slice(1); }
  else { if (inImport && /;\s*$/.test(line)) inImport = false; continue; }
  const t = body.trim();
  if (inImport) { if (/;\s*$/.test(t)) inImport = false; continue; }
  if (/^import\b/.test(t)) { if (!/from\s+["'][^"']+["']\s*;?\s*$/.test(t) && !/^import\s+["'][^"']+["']\s*;?\s*$/.test(t)) inImport = true; continue; }
  const n = norm(body);
  if (!n || isComment(n)) continue;
  if (sign === '+') { plusChecked++; if (!plus.has(n)) plus.set(n, hunk); }
  else { if (GENERIC.has(n) || n.length < 14) continue; minusChecked++; minus.push({ hunk, line: n }); }
}

const missing = [...plus].filter(([n]) => !nowCount.has(n)).map(([n, h]) => `H${h}  ${n}`);
const seenRevived = new Set();
const revived = [];
for (const { hunk: h, line } of minus) {
  if (plus.has(line)) continue;                       // 同一 patch 里以别的形态加回来了（挪位置 / 改缩进）
  if ((nowCount.get(line) || 0) > (oldCount.get(line) || 0)) {
    if (seenRevived.has(line)) continue;
    seenRevived.add(line);
    revived.push(`H${h}  ${line}   （合并前 ${oldCount.get(line)} 处，现在 ${nowCount.get(line)} 处）`);
  }
}

console.log(`适配 patch：git diff ${baseRef} ${vaporRef} -- ${patchPaths.join(' ')}（${hunk} 个 hunk）`);
console.log(`核对范围：${targets.length} 个文件（${(inPaths || patchPaths).join(', ')}）；核对 +${plusChecked} / -${minusChecked} 行（不含注释、import、通用短行）`);
const show = (title, arr) => { console.log(`\n== ${title}（${arr.length}）`); if (arr.length) console.log(arr.map((x) => `  ${x.slice(0, 200)}`).join('\n')); };
show('适配新增的行 · 当前找不到', missing);
show('适配删除的行 · 当前又出现（且没在别处加回）', revived);
console.log(`\n结论：新增行缺失 ${missing.length}，删除行复活 ${revived.length}`);
if (missing.length || revived.length) process.exit(1);
