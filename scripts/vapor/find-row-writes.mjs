#!/usr/bin/env node
/**
 * find-row-writes.mjs —— V25 人工复核的候选清点：找出「对象成员赋值」里可能是 reactive 行字段原位写的行
 *
 * 背景（docs/vapor/vapor-rules.md V25）：蒸汽模式下直接改 reactive 数组元素的字段不触发重渲染，
 * 改完要整表换引用 / splice，或走 revision 计数等显式刷新。这条规则没法静态可靠判定，只能人工 review。
 * 本脚本只做清点：把「X.y = …」形态的赋值列出来、滤掉明显不是的，剩下的人工逐条过。
 *
 * 用法：
 *   node scripts/vapor/find-row-writes.mjs --since 0953b9555            # 只看相对某提交新增的行（合并后对账用）
 *   node scripts/vapor/find-row-writes.mjs --paths 'pages/todo/**'      # 限定目录
 *   node scripts/vapor/find-row-writes.mjs --since <ref> --show         # 连同代码行一起打印（默认只按文件计数）
 *
 * 判定口径（人工过每一条候选）：
 *   1. `xxx.value = …` 整体替换 → 本身就是修法，不是问题（脚本已滤掉）。
 *   2. 同函数内刚 new / 字面量构造、还没进响应式的局部对象 → 不是问题（脚本按 60 行内的声明近似滤掉）。
 *   3. 是模板正在渲染的数据（v-for 行、传给子组件的对象）→ 看写入路径是否经过响应式引用、
 *      以及赋值后有没有显式刷新；两样都没有才是风险点。
 *
 * 退出码恒为 0（清点工具，不下结论）。
 */
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const BUSINESS = /^(App\.uvue$|main\.uts$|pages\/|subpackages\/|components\/|features\/|utils\/|hooks\/|servers\/|constants\/|types\/)/;
const THIRD_PARTY_UNI = /(^|\/)uni_modules\/(?!nuwax-)[^/]+\//;

function parseArgs(argv) {
  const opts = { since: null, paths: [], show: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--since') opts.since = argv[++i];
    else if (a === '--paths') opts.paths.push(...argv[++i].split(',').map(s => s.trim()).filter(Boolean));
    else if (a === '--show') opts.show = true;
    else { console.error(`未知参数：${a}（--since <ref> | --paths <glob,...> | --show）`); process.exit(2); }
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

/* --------- 条件编译：三端蒸汽都不编译的行不参与 --------- */
function nonAppLines(text) {
  const markers = [];
  const re = /(?:\/\/|\/\*|<!--)\s*#(ifdef|ifndef|endif)\b([^\n]*?)(?=-->|\*\/|$)/g;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) { const re2 = new RegExp(re.source, 'g'); let m; while ((m = re2.exec(lines[i])) !== null) markers.push({ line: i + 1, kind: m[1], cond: (m[2] || '').trim() }); }
  const evalCond = (expr, symbols) => { const tokens = expr.match(/&&|\|\||[!()]|[\w-]+/g) || []; let i = 0; const atom = () => { const t = tokens[i++]; if (t === '!') return !atom(); if (t === '(') { const v = or(); if (tokens[i] === ')') i++; return v; } return symbols.has(t); }; const and = () => { let v = atom(); while (tokens[i] === '&&') { i++; const r = atom(); v = v && r; } return v; }; const or = () => { let v = and(); while (tokens[i] === '||') { i++; const r = and(); v = v || r; } return v; }; return or(); };
  const n = lines.length;
  const excl = p => { const syms = new Set(['APP', 'UNI-APP-X', 'VUE3', 'VUE3-VAPOR', p]); const set = new Set(); const stack = []; let mi = 0; for (let line = 1; line <= n; line++) { while (mi < markers.length && markers[mi].line === line) { const m = markers[mi++]; if (m.kind === 'endif') { stack.pop(); continue; } const active = evalCond(m.cond, syms); stack.push(m.kind === 'ifdef' ? active : !active); } if (stack.includes(false)) set.add(line); } return set; };
  const [first, ...rest] = ['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'].map(excl);
  return new Set([...first].filter(l => rest.every(s => s.has(l))));
}

function stripJsComments(code) {
  let out = '';
  for (let i = 0; i < code.length;) {
    const c = code[i], d = code[i + 1];
    if (c === '/' && d === '/') { while (i < code.length && code[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) { if (code[i] === '\n') out += '\n'; i++; } i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; out += c; i++;
      while (i < code.length) { if (code[i] === '\\') { out += code[i] + (code[i + 1] ?? ''); i += 2; continue; } out += code[i]; if (code[i] === q) { i++; break; } if (q !== '`' && code[i] === '\n') break; i++; }
      continue;
    }
    out += c; i++;
  }
  return out;
}

/** <script> 块（顶格或缩进的闭合标签） */
function scriptBlocks(text) {
  const lines = text.split('\n');
  const out = [];
  const openRe = /^\s*<script\b([^>]*)>\s*$/;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(openRe);
    if (!m) continue;
    let j = i + 1;
    while (j < lines.length && !/^\s*<\/script\s*>\s*$/.test(lines[j])) j++;
    out.push({ code: lines.slice(i + 1, j).join('\n'), baseLine: i + 1 });
    i = j;
  }
  return out;
}

/** 相对 <ref> 新增的行号（git diff -U0 <ref> HEAD 的 + 侧区间） */
function addedLines(file, ref) {
  const out = new Set();
  let d = '';
  try { d = execFileSync('git', ['diff', '-U0', ref, 'HEAD', '--', file], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return out; }
  for (const m of d.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]); const n = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < n; i++) out.add(start + i);
  }
  return out;
}

// 明显不是「模板可见行对象」的名字：请求体、样式对象、事件、结果容器等
const NOT_ROW_OBJECT = /^(style|styles|payload|params|param|options|opts|config|ctx|context|event|ev|err|error|result|res|ret|query|q|obj|o|json|node|req|request|body|data|info|target|src|source|state|map|set|rec|record|packet|builder|buf|buffer|tmp|temp)$/;

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const all = execFileSync('git', ['ls-files'], { cwd: REPO_ROOT }).toString().split('\n').filter(f => /\.(uvue|uts)$/.test(f) && BUSINESS.test(f) && !THIRD_PARTY_UNI.test(f));
  const res = opts.paths.map(globToRegex);
  const files = res.length ? all.filter(f => res.some(r => r.test(f))) : all;

  const cats = { '直接下标（arr.value[i].x = …）': [], '别名 / 参数成员（row.x = …）': [], 'this 成员': [] };
  const skipped = { ref整体替换: 0, 刚构造的局部对象: 0, 非行对象名: 0 };
  for (const f of files) {
    if (!existsSync(path.join(REPO_ROOT, f))) continue;
    const text = readFileSync(path.join(REPO_ROOT, f), 'utf8');
    const excluded = nonAppLines(text);
    const added = opts.since ? addedLines(f, opts.since) : null;
    const blocks = f.endsWith('.uvue') ? scriptBlocks(text) : [{ code: text, baseLine: 0 }];
    for (const b of blocks) {
      const masked = b.code.split('\n').map((l, i) => excluded.has(b.baseLine + i) ? '' : l).join('\n');
      const lines = stripJsComments(masked).split('\n');
      for (let i = 0; i < lines.length; i++) {
        const ln = b.baseLine + i;
        if (added && !added.has(ln)) continue;
        const l = lines[i];
        if (/^\s*(const|let|var|export|import|type|interface|class|function|return)/.test(l)) continue;
        // 赋值含复合形式（+= / ++ 等）：主线 knowledge-select-sheet 的 `spaces.value[i].refreshVersion += 1` 就是漏网的那种
        const m = l.match(/(?:^|[^=!<>+\-*\/%&|^])\b([A-Za-z_$][\w$]*)((?:\.[A-Za-z_$][\w$]*|\[[^\]]*\])+)\s*(?:\+\+|--|(?:[-+*/%&|^]|<<|>>|\?\?)?\s*=[^=>])/);
        if (!m) continue;
        const obj = m[1], rest = m[2], lhs = rest.split('=')[0].trim(), target = `${obj}${lhs}`;
        if (/\.value$/.test(lhs)) { skipped.ref整体替换++; continue; } // xxx.value = …
        if (obj === 'this') { cats['this 成员'].push(`${f}:${ln}\t${target}\t${l.trim().slice(0, 120)}`); continue; }
        const depth = (rest.match(/\.[A-Za-z_$][\w$]*/g) || []).length;
        const direct = /^(\.value)?\[[^\]]*\]/.test(rest) || depth <= 1 && /\[[^\]]*\]/.test(rest);
        // 同函数内（往上找 60 行、不跨 function 头）刚声明为 new / 字面量 / JSON.parse 的局部对象：还没进响应式
        const esc = obj.replace(/\$/g, '\\$');
        const declRe = new RegExp(`(?:const|let)\\s+${esc}\\b\\s*(?::[^=]*)?=\\s*(new\\b|\\{|\\[|JSON\\.parse|reactive)`);
        let constructed = false;
        for (let k = i - 1; k >= Math.max(0, i - 60); k--) {
          if (/^\s*(export\s+)?(function|async\s+function)\b/.test(lines[k])) break;
          if (declRe.test(lines[k])) { constructed = true; break; }
        }
        if (constructed) { skipped['刚构造的局部对象']++; continue; }
        if (NOT_ROW_OBJECT.test(obj)) { skipped['非行对象名']++; continue; }
        cats[direct ? '直接下标（arr.value[i].x = …）' : '别名 / 参数成员（row.x = …）'].push(`${f}:${ln}\t${target}\t${l.trim().slice(0, 120)}`);
      }
    }
  }
  console.log(`# V25 候选清点（业务 .uvue/.uts ${files.length} 个${opts.since ? `，只看相对 ${opts.since} 新增的行` : ''}）`);
  console.log(`已滤掉：ref 整体替换 ${skipped.ref整体替换}，刚构造的局部对象 ${skipped['刚构造的局部对象']}，非行对象名 ${skipped['非行对象名']}`);
  let total = 0;
  for (const [k, arr] of Object.entries(cats)) {
    total += arr.length;
    const by = new Map();
    for (const a of arr) { const fl = a.split('\t')[0]; by.set(fl, (by.get(fl) || 0) + 1); }
    console.log(`\n## ${k}（${arr.length}）`);
    for (const [fl, n] of [...by.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${n}\t${fl}`);
    if (opts.show) console.log(arr.join('\n'));
  }
  console.log(`\n合计候选 ${total} 条 → 按文件头注释的三步人工判定。`);
}

main();
