#!/usr/bin/env node
/**
 * find-image-row-writes.mjs —— V25 的链路检测：图片事件 / 异步换链里给行字段原位写，后面有没有整表刷新
 *
 * 背景（docs/vapor/vapor-rules.md V25「2026-12-10 增补」）：蒸汽模式下原位改 reactive 数组元素的字段不重渲。
 * 主线有一类页面靠「行取自 ref 数组（响应式代理实例），写回就触发渲染」工作，VDOM 上成立，蒸汽下不成立：
 * 头像 <image> 挂了以后 @error 里 row.avatarFailed = true 不生效，字母兜底不出来；异步换链回填的地址也不上屏。
 * 12-08 那轮按 find-row-writes.mjs 的候选逐条判，漏了 6 个文件——它们和修过的 6 处是同一种写法。
 * 所以这里反过来按链路找，不依赖候选判定：
 *   链路 A：模板里 <image … @error="fn(row)"> → fn 的函数体里给第一个参数写字段 → 函数体里要有刷新
 *   链路 B：resolveImAvatarDisplay( / resolveDisplayImageUrl( … 的 .then 回调里给行字段写 resolved → 回调里要有刷新
 * 「刷新」按名字认：scheduleXxxRefresh( / XxxRowsRefresh( / rebuildXxx( / copyXxx( / .slice() / .splice( /
 * xxxVersion 自增 / xxx.value = <局部变量>。回调里刚 new 出来 / copy 出来的局部对象不算行（不是问题）。
 *
 * 用法：
 *   node scripts/vapor/find-image-row-writes.mjs                     # 全仓
 *   node scripts/vapor/find-image-row-writes.mjs --since <ref>       # 只看写入行相对 <ref> 新增的（合并后对账用）
 *   node scripts/vapor/find-image-row-writes.mjs --paths 'pages/todo/**,subpackages/pages/im-search/**'
 *
 * 退出码：有「写了行字段、没看到刷新」→ 1；没有 → 0。
 * 判不了的：刷新函数名不在上面的名单里（往 REFRESH_RE 里加）、经别的函数间接刷新的——看明细再定。
 */
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const BUSINESS = /^(App\.uvue$|main\.uts$|pages\/|subpackages\/|components\/|features\/|utils\/|hooks\/|servers\/|constants\/|types\/)/;
const THIRD_PARTY_UNI = /(^|\/)uni_modules\/(?!nuwax-)[^/]+\//;
const RESOLVE_CALL = /resolve(?:ImAvatarDisplay|DisplayImageUrl)\(/g;
/** 函数体 / 回调里出现任一，算「写了之后刷新了」 */
const REFRESH_RE = /schedule\w*Refresh\(|[A-Za-z]\w*RowsRefresh\(|rebuild\w+\(|copy\w+\(|\.slice\(\)|\.splice\(|\b\w+Version(?:\.value)?\s*(?:\+\+|\+=|=(?!=))|\.value\s*=\s*[A-Za-z_$][\w$]*\s*;/;

function parseArgs(argv) {
  const opts = { since: null, paths: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--since') opts.since = argv[++i];
    else if (a === '--paths') opts.paths.push(...argv[++i].split(',').map(s => s.trim()).filter(Boolean));
    else { console.error(`未知参数：${a}（--since <ref> | --paths <glob,...>）`); process.exit(2); }
  }
  return opts;
}
function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') { if (glob[i + 1] === '*') { if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else re += '.*'; i++; } else re += '[^/]*'; }
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function stripJsComments(code) {
  let out = '';
  for (let i = 0; i < code.length;) {
    const c = code[i], d = code[i + 1];
    if (c === '/' && d === '/') { while (i < code.length && code[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) { if (code[i] === '\n') out += '\n'; i++; } i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; out += c; i++;
      while (i < code.length) {
        if (code[i] === '\\') { out += code[i] + (code[i + 1] ?? ''); i += 2; continue; }
        out += code[i];
        if (code[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    out += c; i++;
  }
  return out;
}

/** <script> 块（uvue）；.uts 整个文件是一块 */
function scriptBlocks(text, isUvue, file) {
  if (!isUvue) return [{ code: text, baseLine: 0 }];
  const lines = text.split('\n');
  const out = [];
  const openRe = /^\s*<script\b([^>]*)>\s*$/;
  for (let i = 0; i < lines.length; i++) {
    if (!openRe.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && !/^\s*<\/script\s*>\s*$/.test(lines[j])) j++;
    out.push({ code: lines.slice(i + 1, j).join('\n'), baseLine: i + 1 });
    i = j;
  }
  return out.length ? out : [{ code: '', baseLine: 0 }];
}

function templateOf(text) {
  const s = text.search(/<template\b[^>]*>/);
  const e = text.lastIndexOf('</template>');
  return s >= 0 && e > s ? text.slice(s, e) : '';
}

/** 从 openIdx（指向 `{`）起做括号配对，返回闭合 `}` 的下标 */
function matchBrace(code, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < code.length; i++) {
    const c = code[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < code.length && code[i] !== q) { if (code[i] === '\\') i++; i++; }
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/** 相对 <ref> 新增的行号（git diff -U0 <ref> HEAD 的 + 侧区间） */
function addedLines(file, ref) {
  const out = new Set();
  let d = '';
  try { d = execFileSync('git', ['diff', '-U0', ref, 'HEAD', '--', file], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (_e) { return out; }
  for (const m of d.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]); const n = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < n; i++) out.add(start + i);
  }
  return out;
}

const lineOf = (code, idx) => code.slice(0, idx).split('\n').length;

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const all = execFileSync('git', ['ls-files'], { cwd: REPO_ROOT }).toString().split('\n')
    .filter(f => /\.(uvue|uts)$/.test(f) && BUSINESS.test(f) && !THIRD_PARTY_UNI.test(f));
  const res = opts.paths.map(globToRegex);
  const files = res.length ? all.filter(f => res.some(r => r.test(f))) : all;
  const findings = [];
  let scannedA = 0, scannedB = 0;

  for (const f of files) {
    const abs = path.join(REPO_ROOT, f);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, 'utf8');
    const isUvue = f.endsWith('.uvue');
    const added = opts.since ? addedLines(f, opts.since) : null;
    const tpl = isUvue ? templateOf(text) : '';
    // 链路 A：@error 处理函数
    const handlers = new Set();
    for (const m of tpl.matchAll(/@error="([A-Za-z_$][\w$]*)\(/g)) handlers.add(m[1]);
    for (const b of scriptBlocks(text, isUvue, f)) {
      const code = stripJsComments(b.code);
      for (const name of handlers) {
        const re = new RegExp(`\\bfunction\\s+${name}\\s*\\(\\s*([A-Za-z_$][\\w$]*)\\s*:[^)]*\\)\\s*(?::\\s*[\\w<>| ]+\\s*)?\\{`, 'g');
        let m;
        while ((m = re.exec(code))) {
          const param = m[1];
          const open = m.index + m[0].length - 1;
          const close = matchBrace(code, open);
          if (close < 0) continue;
          const body = code.slice(open + 1, close);
          scannedA++;
          const wm = new RegExp(`\\n[^\\n]*\\b${param}\\.([A-Za-z_$][\\w$]*)\\s*=[^=]`).exec(`\n${body}`);
          if (!wm) continue;
          const writeLine = b.baseLine + lineOf(code, open + 1) + wm[0].split('\n').length - 2;
          if (added && !added.has(writeLine)) continue;
          if (REFRESH_RE.test(body)) continue;
          findings.push({ file: f, line: writeLine, chain: 'A', what: `${name}(${param}) 里写 ${param}.${wm[1]}，函数体里没有刷新` });
        }
      }
      // 链路 B：异步换链的 .then 回调
      RESOLVE_CALL.lastIndex = 0;
      let r;
      while ((r = RESOLVE_CALL.exec(code))) {
        const thenIdx = code.indexOf('.then(', r.index);
        if (thenIdx < 0 || thenIdx - r.index > 1200) continue;
        const arrow = /=>\s*\{/.exec(code.slice(thenIdx, thenIdx + 200));
        if (!arrow) continue;
        const open = thenIdx + arrow.index + arrow[0].length - 1;
        const close = matchBrace(code, open);
        if (close < 0) continue;
        const body = code.slice(open + 1, close);
        scannedB++;
        let hit = null;
        for (const wm of body.matchAll(/\n[^\n]*\b([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*=\s*resolved\b/g)) {
          const obj = wm[1];
          // xxx.value = resolved 是给顶层 ref 赋值，本身就会触发渲染
          if (wm[2] === 'value') continue;
          // 回调里刚 new 出来 / 拷出来的局部对象不是行
          if (new RegExp(`\\b(?:const|let)\\s+${obj}\\s*=\\s*(?:new\\s|copy\\w*\\(|clone\\w*\\()`).test(body)) continue;
          hit = wm; break;
        }
        if (!hit) continue;
        const writeLine = b.baseLine + lineOf(code, open + 1) + hit[0].split('\n').length - 2;
        if (added && !added.has(writeLine)) continue;
        if (REFRESH_RE.test(body)) continue;
        findings.push({ file: f, line: writeLine, chain: 'B', what: `换链回调配 ${hit[1]}.${hit[2]} = resolved，回调里没有刷新` });
      }
    }
  }

  console.log(`# V25 链路检测（业务 .uvue/.uts ${files.length} 个${opts.since ? `，只看相对 ${opts.since} 新增的写入行` : ''}）`);
  console.log(`看过：@error 处理函数 ${scannedA} 个、换链回填回调 ${scannedB} 个`);
  if (!findings.length) {
    console.log('没有「写了行字段、没看到刷新」的地方。');
    return;
  }
  console.log(`\n写了行字段、没看到刷新：${findings.length} 处`);
  for (const x of findings) console.log(`  [链路 ${x.chain}] ${x.file}:${x.line}  ${x.what}`);
  console.log('\n判定：确实是模板正在渲染的行 → 补整表换引用（V25）；刷新函数名不在脚本名单里 → 往 REFRESH_RE 加；不是行（局部对象）→ 忽略并在代码里注明。');
  process.exit(1);
}

main();
