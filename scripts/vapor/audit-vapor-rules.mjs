#!/usr/bin/env node
/**
 * audit-vapor-rules.mjs —— 蒸汽（Vapor）模式规约审计脚本（零依赖）
 *
 * 用法：
 *   node scripts/vapor/audit-vapor-rules.mjs [选项]
 *
 * 选项：
 *   --ref <git ref>     审计指定 git ref（默认 HEAD）。文件清单用 `git ls-tree -r --name-only <ref>`，
 *                       内容用 `git show <ref>:<path>`（内部走 `git cat-file --batch` 批量读取）。
 *   --worktree          审计工作区磁盘文件（与 --ref 互斥，--ref 优先）。
 *   --paths <glob,...>  只审计匹配的路径（逗号分隔 glob，支持 ** 与 *），默认全仓。
 *   --only <V01,...>    只跑指定规则。
 *   --ignore <V01,...>  跳过指定规则（不计违规、不影响退出码）。
 *   --strict            warn 级违规也导致非零退出码（默认只有 error 级才非零）。
 *   --json <out.json>   把结构化结果写入指定文件。
 *   --summary           只输出汇总表（不列违规明细）。
 *   --live              排除「静态可达性分析判定为未被引用」的文件的违规（根=pages.json 注册页/App.uvue/main.uts，
 *                       边=组件标签/import/@import；近似结果，默认不启用，汇总里会列出疑似未引用文件中的违规数）。
 *   -h | --help         帮助。
 *
 * 退出码：发现 error 级违规 → 1；仅 warn 级 → 0（--strict 时 → 1）；参数/环境错误 → 2。
 *
 * 规则编号与 docs/vapor/vapor-rules.md 一一对应。标「人工检查」的规则
 * （V08/V13/V14/V15/V16/V19/V22/V23/V25/V29 等）在本脚本中不实现，避免高误报；
 * 允许的近似检测（V06/V26）以 warn 级输出。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');

/* ----------------------------- CLI ----------------------------- */

function parseArgs(argv) {
  const opts = {
    ref: 'HEAD',
    worktree: false,
    paths: [],
    only: null,
    ignore: [],
    strict: false,
    json: null,
    summary: false,
    live: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const list = key => (argv[++i] || '').split(',').map(s => s.trim()).filter(Boolean);
    if (a === '--ref') opts.ref = argv[++i];
    else if (a === '--worktree') opts.worktree = true;
    else if (a === '--paths') opts.paths.push(...list());
    else if (a === '--only') { if (!opts.only) opts.only = []; opts.only.push(...list()); }
    else if (a === '--ignore') opts.ignore.push(...list());
    else if (a === '--strict') opts.strict = true;
    else if (a === '--json') opts.json = argv[++i];
    else if (a === '--summary') opts.summary = true;
    else if (a === '--live') opts.live = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else { console.error(`未知参数：${a}（-h 查看帮助）`); process.exit(2); }
  }
  if (opts.help) {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').match(/^\/\*\*[\s\S]*?\*\//m)[0]);
    process.exit(0);
  }
  return opts;
}

/* --------------------------- 基础工具 --------------------------- */

function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else re += '.*';
        i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** 偏移 → 行号（1-based） */
function lineIndexMap(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return function lineOf(pos) {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
}

/**
 * 去掉 JS/UTS 注释；stripStrings=true 时把字符串字面量内容替换为空格。
 * 两种模式都保持换行数量不变 → 行号在剥前后一致（按行号对应，不按偏移）。
 */
function stripJsComments(code, stripStrings) {
  let out = '';
  let i = 0;
  const n = code.length;
  let state = 'code';
  while (i < n) {
    const c = code[i];
    const c2 = code[i + 1];
    if (state === 'code') {
      if (c === '/' && c2 === '/') { state = 'line'; i += 2; continue; }
      if (c === '/' && c2 === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (c === '"' || c === "'") { state = c === '"' ? 'str1' : 'str2'; out += c; i++; continue; }
      if (c === '`') { state = 'tpl'; out += c; i++; continue; }
      out += c; i++; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += c; }
      i++; continue;
    }
    if (state === 'block') {
      if (c === '*' && c2 === '/') { state = 'code'; out += '  '; i += 2; continue; }
      if (c === '\n') out += c;
      i++; continue;
    }
    // 字符串态
    if (c === '\\') {
      if (stripStrings) { out += ' '; if (c2 === '\n') out += '\n'; } else out += c + (c2 ?? '');
      i += 2; continue;
    }
    const closeCh = state === 'str1' ? '"' : state === 'str2' ? "'" : '`';
    if (c === closeCh) { state = 'code'; out += c; i++; continue; }
    if (stripStrings) out += c === '\n' ? '\n' : ' ';
    else out += c;
    i++; continue;
  }
  return out;
}

/** 去掉 CSS/SCSS 注释（保留换行数量，行号一致；字符串原样保留） */
function stripCssComments(css) {
  let out = '';
  let i = 0;
  const n = css.length;
  let state = 'code';
  while (i < n) {
    const c = css[i];
    const c2 = css[i + 1];
    if (state === 'code') {
      if (c === '/' && c2 === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (c === '/' && c2 === '/') { state = 'line'; i += 2; continue; }
      if (c === '"' || c === "'") { state = c === '"' ? 'str1' : 'str2'; out += c; i++; continue; }
      out += c; i++; continue;
    }
    if (state === 'block') {
      if (c === '*' && c2 === '/') { state = 'code'; out += '  '; i += 2; continue; }
      if (c === '\n') out += c;
      i++; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += c; }
      i++; continue;
    }
    if (c === '\\') { out += c + (c2 ?? ''); i += 2; continue; }
    if ((state === 'str1' && c === '"') || (state === 'str2' && c === "'")) state = 'code';
    out += c; i++; continue;
  }
  return out;
}

/** 宽容 JSONC 解析（pages.json / manifest.json 带注释、尾逗号） */
function parseJsonc(text) {
  try { return JSON.parse(stripJsComments(text, false).replace(/,\s*([}\]])/g, '$1')); }
  catch { return null; }
}

/**
 * 条件编译感知：返回「App 端不参与编译」的行号集合（1-based）。
 * 支持 // #ifdef、[/*] #ifdef、<!-- #ifdef 三种注释形态（含 #ifndef / #endif）。
 * 平台判定（保守近似）：#ifdef 条件含 APP / APP-ANDROID / APP-IOS / APP-HARMONY → App 参与；
 * #ifndef 条件含上述 → App 不参与。其余平台条件（H5 / MP-WEIXIN 等）→ App 不参与。
 */
const VAPOR_PLATFORMS = ['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'];

/**
 * 逐行找出「真」条件编译标记，返回 [{ line(1-based), kind: 'ifdef'|'ifndef'|'endif', cond }]。
 * 只认三种注释形态的标记行：行注释形态（// 开头）、块注释形态（斜星开头，含续行星号开头的单行标记）、
 * HTML 注释形态（尖括号叹号开头）；块注释散文里提到的 #ifdef、字符串里的标记都不算。
 */
function listCcMarkers(text) {
  const out = [];
  const lines = text.split('\n');
  const blockMarker = /^(?:\/\*|\*)\s*#\s*(ifdef|ifndef|endif)\b([^*]*?)\*\/\s*$/;
  const htmlMarker = /^<!--\s*#\s*(ifdef|ifndef|endif)\b(.*?)(?:-->|\*\/)\s*$/;
  const lineMarker = /^\/\/\s*#\s*(ifdef|ifndef|endif)\b(.*?)\s*(?:\/\/|\/\*|$)/;
  const push = (i, kind, cond) => out.push({ line: i + 1, kind, cond: (cond || '').trim() });
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (inBlock) {
      const m = l.match(blockMarker);
      if (m) push(i, m[1], m[2]);
      if (l.includes('*/')) inBlock = false;
      continue;
    }
    if (l.startsWith('/*')) {
      const m = l.match(blockMarker);
      if (m) push(i, m[1], m[2]);
      else if (!l.includes('*/')) inBlock = true;
      continue;
    }
    if (l.startsWith('*')) { const m = l.match(blockMarker); if (m) push(i, m[1], m[2]); continue; }
    if (l.startsWith('<!--')) { const m = l.match(htmlMarker); if (m) push(i, m[1], m[2]); continue; }
    if (l.startsWith('//')) { const m = l.match(lineMarker); if (m) push(i, m[1], m[2]); continue; }
    // 代码行：只认行内/行尾的注释形态标记（`<!-- #ifdef X -->`、`// #ifdef X`），先去掉字符串；
    // 先用廉价的子串判断跳过绝大多数行，避免在超长单行文件（压缩产物）上做回溯
    if (!l.includes('#if') && !l.includes('#endif')) continue;
    const code = l.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
    const m = code.match(/(?:<!--|\/\/)\s*#\s*(ifdef|ifndef|endif)\b(.*?)(?:-->|\*\/|$)/);
    if (m) push(i, m[1], m[2]);
  }
  return out;
}

function evaluateCondition(expression, symbols) {
  const tokens = expression.match(/&&|\|\||[!()]|[\w-]+/g) || [];
  let index = 0;
  function atom() {
    const token = tokens[index++];
    if (token === '!') return !atom();
    if (token === '(') {
      const value = disjunction();
      if (tokens[index] === ')') index++;
      return value;
    }
    return symbols.has(token);
  }
  function conjunction() {
    let value = atom();
    while (tokens[index] === '&&') {
      index++;
      value = atom() && value;
    }
    return value;
  }
  function disjunction() {
    let value = conjunction();
    while (tokens[index] === '||') {
      index++;
      value = conjunction() || value;
    }
    return value;
  }
  return disjunction();
}

function inactiveVaporLines(markers, lineCount, platform) {
  const symbols = new Set(['APP', 'UNI-APP-X', 'VUE3', 'VUE3-VAPOR', platform]);
  const excluded = new Set();
  const stack = [];
  let mi = 0;
  for (let line = 1; line <= lineCount; line++) {
    while (mi < markers.length && markers[mi].line === line) {
      const m = markers[mi++];
      if (m.kind === 'endif') { stack.pop(); continue; }
      const active = evaluateCondition(m.cond, symbols);
      stack.push(m.kind === 'ifdef' ? active : !active);
    }
    if (stack.includes(false)) excluded.add(line);
  }
  return excluded;
}

/** 三端 Vapor 都不会编入的源码行（1-based）。 */
function computeNonAppLines(rawText) {
  const markers = listCcMarkers(rawText);
  if (markers.length === 0) return new Set();
  const lineCount = rawText.split('\n').length;
  const [first, ...rest] = VAPOR_PLATFORMS.map(platform => inactiveVaporLines(markers, lineCount, platform));
  return new Set([...first].filter(line => rest.every(lines => lines.has(line))));
}

function maskVaporInactive(code) {
  const excluded = computeNonAppLines(code);
  return code.split('\n').map((line, index) => excluded.has(index + 1) ? '' : line).join('\n');
}

/* ------------------------ .uvue 区块拆分 ------------------------ */

/**
 * 拆 .uvue 顶层区块（template/script/style 标签须顶格，嵌套 <template v-for> 缩进不会误匹配）。
 * 返回 [{type, attrs, code, baseLine}]；baseLine = 标签行（1-based）。
 */
function splitUvueBlocks(text) {
  const lines = text.split('\n');
  const blocks = [];
  const blockOpen = /^<(template|script|style)(\s[^>]*)?>\s*$/;
  // 单行块：<template><xxx /></template>（薄壳页常见）
  const blockInline = /^<(template|script|style)(\s[^>]*)?>(.*)<\/\1>\s*$/;
  let i = 0;
  while (i < lines.length) {
    const inl = lines[i].match(blockInline);
    if (inl) { blocks.push({ type: inl[1], attrs: (inl[2] || '').trim(), code: inl[3], baseLine: i + 1 }); i++; continue; }
    const m = lines[i].match(blockOpen);
    if (!m) { i++; continue; }
    const type = m[1];
    const attrs = (m[2] || '').trim();
    const openLine = i; // 0-based
    let j = i + 1;
    const closeRe = new RegExp(`^</${type}\\s*>\\s*$`);
    while (j < lines.length && !closeRe.test(lines[j])) j++;
    const code = lines.slice(i + 1, j).join('\n');
    blocks.push({ type, attrs, code, baseLine: openLine + 1 });
    i = j + 1;
  }
  return blocks;
}

/* --------------------------- 违规收集 --------------------------- */

const VIOLATIONS = [];
function addViolation(rule, file, line, detail) {
  VIOLATIONS.push({ rule, file, line, detail });
}

/* ---------------------- 模板扫描（V06/V07/V09/V11/V17/V20/V21/V26/V27） ---------------------- */

/**
 * V07 增补：官方兼容表里 Android/iOS/鸿蒙 蒸汽列为 x（VDOM 可用）的内置组件属性。
 * 值为蒸汽下的替代写法。来源：HBuilderX 5.34 内置文档 component/{scroll-view,slider,text,sticky-*}.md。
 */
const UNSUPPORTED_VAPOR_ATTRS = {
  'scroll-view': {
    'custom-nested-scroll': '', 'nested-scroll-child': '',
    '@startnestedscroll': '', '@nestedprescroll': '', '@stopnestedscroll': '',
  },
  slider: {
    'block-size': 'thumb-class', foreColor: 'thumb-class', 'block-color': 'thumb-class',
    activeBackgroundColor: 'track-active-class', activeColor: 'track-active-class',
    backgroundColor: 'track-class',
  },
  text: { space: '', decode: '' },
  'sticky-header': { padding: '' },
  'sticky-section': { padding: '' },
  swiper: { 'indicator-color': 'indicator-style', 'indicator-active-color': 'indicator-active-style' },
};

const GLOBAL_UTIL_CLASSES = new Set([
  'h-full', 'w-full', 'flex', 'flex-1', 'flex-row', 'flex-col', 'flex-wrap',
  'items-center', 'items-start', 'items-end', 'justify-center', 'justify-between', 'justify-start', 'justify-end',
  'relative', 'absolute', 'fixed', 'overflow-hidden', 'text-center', 'text-left', 'text-right',
  'iconfont', 'ellipsis', 'ellipsis-2',
]);

function parseTemplateTags(templateCode) {
  const text = templateCode.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
  const tags = [];
  const re = /<\/?([A-Za-z][A-Za-z0-9_-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    tags.push({
      closing: m[0].startsWith('</'),
      selfClose: m[3] === '/',
      name: m[1].toLowerCase(),
      attrs: m[2] || '',
      pos: m.index,
    });
  }
  return { tags, text };
}

function hasAttr(attrs, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|\\s)${esc}(\\s|=|/|>|$)`).test(attrs);
}

function auditListReuse(file, template, baseLine) {
  if (!template.includes('<list-item')) return;
  const markers = listCcMarkers(template);
  const lines = template.split('\n');
  const seen = new Set();
  for (const platform of VAPOR_PLATFORMS) {
    const excluded = inactiveVaporLines(markers, lines.length, platform);
    const active = lines.map((value, index) => excluded.has(index + 1) ? '' : value).join('\n');
    const { tags, text } = parseTemplateTags(active);
    const lineOf = lineIndexMap(text);
    const listLoops = [];
    for (const tag of tags) {
      if (tag.name === 'list-view') {
        if (tag.closing) listLoops.pop();
        else if (!tag.selfClose) listLoops.push(0);
      } else if (tag.name === 'list-item' && !tag.closing && hasAttr(tag.attrs, 'v-for')) {
        const line = baseLine + lineOf(tag.pos);
        const scope = listLoops.length - 1;
        const issue = scope < 0 ? 'list-item v-for 和 list-view 不在同一个文件，无法复用'
          : listLoops[scope] > 0 ? '同一个 list-view 的第二组起 list-item v-for 无法复用' : '';
        if (scope >= 0) listLoops[scope]++;
        const key = `${line}:${issue}`;
        if (issue && !seen.has(key)) {
          seen.add(key);
          addViolation('V09', file, line, issue);
        }
      }
    }
  }
}
function getStaticClassTokens(attrs) {
  const m = attrs.match(/\bclass\s*=\s*"([^"]*)"/) || attrs.match(/\bclass\s*=\s*'([^']*)'/);
  if (!m) return [];
  return m[1].split(/\s+/).filter(Boolean);
}

function auditTemplate(filePath, templateCode, baseLine, ctx) {
  const { tags, text } = parseTemplateTags(templateCode);
  const lineOf = lineIndexMap(text);
  const fl = pos => baseLine + lineOf(pos); // 文件行号
  const stack = [];
  const isPage = ctx.pageSet.has(filePath.replace(/\.uvue$/, ''));

  for (const t of tags) {
    if (t.closing) {
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].name === t.name) { stack.length = k; break; }
      }
      continue;
    }
    if (!isPage && !filePath.startsWith('uni_modules/') && /^l-/.test(t.name)) {
      addViolation('V17', filePath, fl(t.pos), `<${t.name}> lime 组件（vapor 未实现 getDrawableContext）→ 换原生组件`);
    }
    // 属性本身也可能有条件编译，记录属性行而不是标签的首行。
    const attrLine = match => fl(t.pos + t.name.length + 1 + match.index + match[0].search(/\S/));
    const scrollAttr = t.attrs.match(/\s(?::|v-bind:)?scroll-([xy])\s*(=|\s|\/|>|$)/);
    if (scrollAttr) {
      addViolation('V07', filePath, attrLine(scrollAttr), `<${t.name} scroll-${scrollAttr[1]}> → vapor 改 direction（横滚 direction="horizontal"）/ bounces`);
    }
    const reboundAttr = t.attrs.match(/\s(?::|v-bind:)?rebound(\s|=|\/|>|$)/);
    if (reboundAttr) {
      const replacement = t.name === 'swiper' ? 'disable-bounce' : 'bounces';
      addViolation('V07', filePath, attrLine(reboundAttr), `<${t.name} rebound> 蒸汽模式已废弃 → ${replacement}`);
    }
    // 官方兼容表里「VDOM 支持、蒸汽不支持」的属性（HBuilderX 5.34 内置文档 component/*.md，2026-12-08 增补）
    const unsupported = UNSUPPORTED_VAPOR_ATTRS[t.name];
    if (unsupported) {
      for (const [attr, instead] of Object.entries(unsupported)) {
        const esc = attr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const m = t.attrs.match(new RegExp(`\\s(?::|v-bind:)?${esc}(\\s|=|/|>|$)`));
        if (m) addViolation('V07', filePath, attrLine(m), `<${t.name} ${attr}> 蒸汽模式不支持${instead ? ` → ${instead}` : ''}`);
      }
    }
    if (t.name === 'scroll-view') {
      const typeAttr = t.attrs.match(/\s(?::|v-bind:)?type\s*=/);
      if (typeAttr) addViolation('V07', filePath, attrLine(typeAttr), '<scroll-view type> 蒸汽模式已废弃，嵌套滚动由内层 associative-container 启用');
      // V18：页面级「条件编译包一层 scroll-view」（App 端页面默认可滚动，官方会出编译告警）
      if (isPage && ctx.nonAppLines && ctx.nonAppLines.has(fl(t.pos))) {
        addViolation('V18', filePath, fl(t.pos), '页面在 #ifndef APP 条件块里包了一层 scroll-view → vapor App 页面默认可滚动，去掉条件包裹（内容直接作页面根）');
      }
    }
    if (t.name === 'list-item' && hasAttr(t.attrs, 'v-for') && !hasAttr(t.attrs, ':key') && !hasAttr(t.attrs, 'v-bind:key')) {
      addViolation('V09', filePath, fl(t.pos), '<list-item v-for> 缺 :key → 无法复用（编译为 view）');
    }
    if (t.name === 'uni-loading' || t.name === 'uni-popup') {
      addViolation('V11', filePath, fl(t.pos), `<${t.name}> 废弃组件 → ${t.name === 'uni-loading' ? '内置 <loading>' : '<page-container>'}`);
    }
    if (t.name === 'swiper-item' && stack.some(s => s.name === 'template' && hasAttr(s.attrs, 'v-for'))) {
      addViolation('V27', filePath, fl(t.pos), '<swiper-item> 被 <template v-for> 包裹（断 provide/inject → 启动 NPE）→ v-for 直接上 swiper-item');
    }
    if (t.name === 'text' && stack.some(s => s.name === 'text')) {
      if (hasAttr(t.attrs, 'v-if') || hasAttr(t.attrs, 'v-else-if') || hasAttr(t.attrs, 'v-else') || hasAttr(t.attrs, 'v-show')) {
        addViolation('V21', filePath, fl(t.pos), '<text v-if> 嵌套在 <text> 内 → 外层文本丢失；改内联表达式或拆兄弟节点');
      } else if (hasAttr(t.attrs, 'v-for')) {
        // 官方 5.34 release note #32539 记的是「text 嵌套 text 上使用 v-if/v-for」，v-for 形态（分段富文本的行内排版）
        // 没有等价改写，只登记待实机复验
        addViolation('V21F', filePath, fl(t.pos), '<text v-for> 嵌套在 <text> 内（分段行内排版，无等价改写）→ 5.34 记有修复，实机待复验');
      }
    }
    if (!t.selfClose) stack.push({ name: t.name, attrs: t.attrs });
  }

  // V20：多行属性 v-if / v-else-if / v-show（属性值未在本行闭合）
  const tplLines = text.split('\n');
  for (let i = 0; i < tplLines.length; i++) {
    if (/v-(?:if|else-if|show)\s*=\s*"[^"]*$/.test(tplLines[i]) || /v-(?:if|else-if|show)\s*=\s*'[^']*$/.test(tplLines[i])) {
      addViolation('V20', filePath, baseLine + i + 1, '多行属性 v-if/v-show：vapor 不求值（整段不渲染）→ 压单行或抽 script 函数');
    }
  }

  // V26（近似，warn）：组件内 class="iconfont" 依赖全局字体，需内联 font-family 或 defineOptions('app')
  if (!isPage && !ctx.hasDefineOptions && !ctx.hasFontFamily
    && /class\s*=\s*"[^"]*\biconfont\b/.test(text)) {
    addViolation('V26', filePath, baseLine + 1, '组件用 class="iconfont" 但既无 font-family 内联也无 defineOptions → vapor 下全局 .iconfont 字体透传不进（空白/豆腐块）');
  }

  // V06（样式隔离 2.0）需要全局类集合与页面→组件关系图，在 auditStyleIsolation() 里统一评估

  auditFlattenElements(filePath, templateCode, baseLine, ctx);
}

/* ---------------------- 拍平元素限制（V34） ---------------------- */

/**
 * V34：带 flatten 属性的元素「不创建独立元素、画在父级上」（官方 component/common.md#flatten、
 * css/README.md「不支持拍平的 CSS 属性」）。拍平元素上这些样式不生效；view 有非拍平子元素时，
 * transform / overflow / display / opacity 对子元素也不生效。官方文档总表只列属性，不强调「仅拍平元素」，
 * 很容易被读成 z-index / pointer-events 在蒸汽里全面失效——不是，非拍平元素照常支持。
 * transition（渲染类属性不过渡）与 box-shadow 的 spread 半径没法静态判，留给人工。
 */
const FLAT_UNSUPPORTED_CSS = [
  ['z-index', /\bz-index\s*:/],
  ['background-image', /\bbackground(?:-image)?\s*:[^;]*(?:url\(|gradient\()/],
  ['background-clip', /\bbackground-clip\s*:/],
  ['pointer-events', /\bpointer-events\s*:/],
  ['visibility', /\bvisibility\s*:/],
  ['text-decoration', /\btext-decoration(?:-line|-style|-thickness|-color)?\s*:/],
  ['lines', /\blines\s*:/],
  ['position: fixed', /\bposition\s*:\s*fixed\b/],
  ['box-shadow: inset', /\bbox-shadow\s*:[^;]*\binset\b/],
];
const FLAT_VIEW_CHILD_CSS = ['transform', 'overflow', 'display', 'opacity'];

/** 单类选择器 → 声明文本（本文件 style 块 + 一层 @import；条件编译按蒸汽包求值） */
function collectClassDecls(styleText) {
  const css = stripCssComments(maskVaporInactive(styleText));
  const map = new Map();
  for (const m of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(';').pop();
    for (const sel of splitTopLevel(selectors, ',')) {
      const hit = sel.trim().match(/^\.([A-Za-z_][\w-]*)$/);
      if (hit) map.set(hit[1], `${map.get(hit[1]) || ''}\n${m[2]}`);
    }
  }
  return map;
}

function auditFlattenElements(filePath, templateCode, baseLine, ctx) {
  if (!hasAttr(templateCode, 'flatten')) return;
  const { tags, text } = parseTemplateTags(templateCode);
  const lineOf = lineIndexMap(text);
  const fl = pos => baseLine + lineOf(pos);
  const classDecls = collectClassDecls(ctx.flatStyleText || '');
  const open = [];
  const flats = [];
  for (const t of tags) {
    if (t.closing) {
      for (let k = open.length - 1; k >= 0; k--) {
        if (open[k].name === t.name) { open.length = k; break; }
      }
      continue;
    }
    const flat = hasAttr(t.attrs, 'flatten');
    if (!flat && !t.selfClose) {
      for (const o of open) if (o.flat && o.name === 'view') o.childNotFlat = true;
    }
    if (flat) flats.push({ ...t, childNotFlat: false });
    if (!t.selfClose) open.push({ name: t.name, flat });
  }
  for (const t of flats) {
    const flatAttr = t.attrs.match(/(\s|^)flatten(\s|=|\/|>|$)/);
    const line = fl(t.pos + t.name.length + 1 + flatAttr.index + flatAttr[0].search(/\S/)); // flatten 属性所在行
    if (ctx.nonAppLines && ctx.nonAppLines.has(line)) continue; // flatten 自己在非蒸汽分支里
    const ev = t.attrs.match(/\s(@|v-on:)[A-Za-z][\w:.-]*/);
    if (ev) addViolation('V34', filePath, line, `<${t.name} flatten> 上绑了 ${ev[0].trim()}：拍平元素不创建独立元素，收不到事件`);
    const badAttrs = ['hover-class', 'hover-stop-propagation', 'hover-start-time', 'hover-stay-time'].filter(a => hasAttr(t.attrs, a));
    if (t.name === 'text') badAttrs.push(...['selectable', 'user-select'].filter(a => hasAttr(t.attrs, a)));
    if (badAttrs.length) addViolation('V34', filePath, line, `<${t.name} flatten> 上 ${badAttrs.join(' / ')} 无效`);
    let decls = '';
    for (const cls of getStaticClassTokens(t.attrs)) decls += classDecls.get(cls) || '';
    if (!decls) continue;
    for (const [prop, re] of FLAT_UNSUPPORTED_CSS) {
      if (re.test(decls)) addViolation('V34', filePath, line, `<${t.name} flatten> 的样式用了 ${prop}：拍平元素不支持 → 去掉 flatten`);
    }
    if (t.name === 'view' && t.childNotFlat) {
      for (const prop of FLAT_VIEW_CHILD_CSS) {
        if (new RegExp(`\\b${prop}(?:-x|-y|-top|-right|-bottom|-left)?\\s*:`).test(decls)) {
          addViolation('V34', filePath, line, `<view flatten> 的样式用了 ${prop}，且含有非拍平子元素：对子元素不生效 → 去掉 flatten`);
        }
      }
    }
  }
}

/* ---------------------- 样式扫描（V03/V04/V05） ---------------------- */

/**
 * 判定单个选择器片段（逗号拆分后）是否合规。返回 null 或 {kind, detail}。
 * kind: descendant | combinator | compound | pseudo | simple
 */
function classifySelectorPart(part) {
  const s = part.trim();
  if (!s || s.startsWith('@')) return null;
  const stripped = s.replace(/\[[^\]]*\]/g, '[]').replace(/#\{[^}]*\}/g, '#{}');
  // 1) 组合器：顶层（引号/括号外）空格（后代）与 > + ~（子代/兄弟）
  let depth = 0, quote = null, found = null;
  for (let i = 0; i < stripped.length; i++) {
    const c = stripped[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '(') { depth++; continue; }
    if (c === ')') { depth = Math.max(0, depth - 1); continue; }
    if (depth > 0) continue;
    if (c === ' ' || c === '\t' || c === '\n') {
      const before = stripped.slice(0, i).trimEnd();
      const after = stripped.slice(i).trimStart();
      if (before && after && !/[>+~]$/.test(before) && !after.startsWith('>')) { found = found || 'descendant'; break; }
    }
    if ((c === '>' || c === '+' || c === '~') && depth === 0) { found = 'combinator'; break; }
  }
  if (found) return { kind: found, detail: s };
  // 2) 伪类 / 伪元素；只含 :hover/:active 的记为触摸态（vapor 接受丢弃，单列 V05T 不计入违规）
  if (/::?[A-Za-z][A-Za-z-]*/.test(stripped)) {
    const pseudos = stripped.match(/::?[A-Za-z][A-Za-z-]*/g) || [];
    const touchOnly = pseudos.length > 0 && pseudos.every(p => p === ':hover' || p === ':active');
    return { kind: touchOnly ? 'pseudo-touch' : 'pseudo', detail: s };
  }
  // 3) 复合：.a.b / view.foo / #id / &.x（& 后紧跟 . 或类名视为复合）
  if (/[A-Za-z0-9_&\)\]{}-]\./.test(stripped) || /(^|[^.])#\w/.test(stripped)) return { kind: 'compound', detail: s };
  // 4) 非 class 简单选择器（标签 / id / 通配 / 属性）；page 选择器官方支持
  if (/^&/.test(stripped)) return null; // 剩余裸 & 形态（如 `& { }`）等价父单类
  if (!/^\./.test(stripped)) {
    if (/^page$/i.test(stripped)) return null;
    return { kind: 'simple', detail: s };
  }
  return null;
}

const SELECTOR_MSG = {
  descendant: '后代选择器运行时整条丢弃 → hoist 顶层单类（R1）/ BEM',
  combinator: '子代/兄弟组合器运行时整条丢弃 → BEM 单类',
  simple: '标签/id/属性选择器运行时丢弃（仅 .class 与 page 可用）',
  compound: '复合选择器运行时整条丢弃 → BEM 变体单类（R3 撞色改名）',
  pseudo: '伪类/伪元素运行时整条丢弃 → 条件状态类（:last-child/:focus）/ hover-class（:active）',
  'pseudo-touch': '触摸态伪类 :hover/:active → vapor 整条丢弃（可接受）；点击态用 hover-class',
};
const SELECTOR_RULE = { descendant: 'V03', combinator: 'V03', simple: 'V03', compound: 'V04', pseudo: 'V05', 'pseudo-touch': 'V05T' };

/** 顶层（括号/引号外）按分隔符拆分 */
function splitTopLevel(s, sep) {
  const out = [];
  let depth = 0, quote = null, cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { cur += c; if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === '(') depth++;
    if (c === ')') depth = Math.max(0, depth - 1);
    if (c === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * 扫描一个 style 区块（SCSS 嵌套感知）。
 * baseLine = 该区块在文件中的起始行（1-based，`<style>` 标签行；.scss 文件传 0）。
 * - &__x / &-x / &--x 融合 → 单类合规
 * - &.x / & .y / &>.y / &:hover → 违规（V04/V03/V05）
 * - 纯嵌套 .b（无 &）→ 后代违规（V03）
 * - @keyframes 内部 from/to/0% 跳过；@media/@supports 内部按顶层继续判定
 */
function auditStyleBlock(filePath, styleCode, baseLine) {
  const css = stripCssComments(styleCode);
  const lineOf = lineIndexMap(css);
  const fl = pos => baseLine + lineOf(pos);
  const stack = []; // {type:'rule',selector,base} | {type:'media'|'keyframes'|'at'|'frame'}
  let buf = '';
  let bufStart = 0;
  let i = 0;
  const n = css.length;
  const nearestRuleBase = () => {
    for (let k = stack.length - 1; k >= 0; k--) if (stack[k].type === 'rule') return stack[k].base;
    return null;
  };
  const inKeyframes = () => stack.length > 0 && (stack[stack.length - 1].type === 'keyframes' || stack[stack.length - 1].type === 'frame');

  while (i < n) {
    const c = css[i];
    if (c === '"' || c === "'") {
      const q = c; let j = i + 1;
      while (j < n) { if (css[j] === '\\') { j += 2; continue; } if (css[j] === q) { j++; break; } j++; }
      buf += css.slice(i, j); i = j; continue;
    }
    if (c === '#' && css[i + 1] === '{') {
      let j = i + 2, d = 1;
      while (j < n && d > 0) { if (css[j] === '{') d++; else if (css[j] === '}') d--; j++; }
      buf += css.slice(i, j); i = j; continue;
    }
    if (c === '{') {
      const sel = buf.replace(/\s+/g, ' ').trim();
      const selPos = bufStart;
      buf = '';
      i++;
      if (inKeyframes()) { stack.push({ type: 'frame' }); continue; }
      if (sel.startsWith('@')) {
        const at = sel.slice(1).split(/[\s(]/)[0].toLowerCase();
        if (at === 'keyframes' || at === '-webkit-keyframes') stack.push({ type: 'keyframes' });
        else if (at === 'media' || at === 'supports' || at === 'layer' || at === 'container') stack.push({ type: 'media' });
        else stack.push({ type: 'at' });
        continue;
      }
      const base = nearestRuleBase();
      const nested = base != null;
      const ampFused = nested && sel.startsWith('&'); // &__x / &-x / &--x 融合后即单类（R2），不算「嵌套」
      let fusedSel = sel;
      let newBase = null;
      if (ampFused) {
        const m = sel.match(/^&([A-Za-z0-9_-]+)$/);
        if (m) { fusedSel = `.${base}${m[1]}`; newBase = `${base}${m[1]}`; }
        else fusedSel = sel.replace(/&/g, `.${base}`);
      } else if (/^\.[A-Za-z0-9_-]+$/.test(sel)) {
        newBase = sel.slice(1);
      }
      stack.push({ type: 'rule', selector: fusedSel, base: newBase });
      if (sel) {
        for (const partRaw of splitTopLevel(fusedSel, ',')) {
          const raw = partRaw.trim();
          if (!raw) continue;
          if (nested && !ampFused && !raw.startsWith('&')) {
            addViolation('V03', filePath, fl(selPos), `嵌套「${raw.replace(/\s+/g, ' ')}」编出后代选择器 → hoist 顶层单类（R1）`);
            // 嵌套部分若还带伪类/复合，问题不止一个：伪类也要按 V05 单独报
            const inner = classifySelectorPart(raw);
            if (inner && (inner.kind === 'pseudo' || inner.kind === 'pseudo-touch' || inner.kind === 'compound')) {
              addViolation(SELECTOR_RULE[inner.kind], filePath, fl(selPos), `「${raw.replace(/\s+/g, ' ')}」${SELECTOR_MSG[inner.kind]}`);
            }
            continue;
          }
          const v = classifySelectorPart(raw);
          if (!v) continue;
          addViolation(SELECTOR_RULE[v.kind], filePath, fl(selPos), `「${v.detail.replace(/\s+/g, ' ')}」${SELECTOR_MSG[v.kind]}`);
        }
      }
      continue;
    }
    if (c === '}') { if (stack.length === 0) addViolation('V19', filePath, fl(i), '多余的 }（反嵌套后遗留的闭合括号，编译致命错 C3）'); else stack.pop(); buf = ''; i++; continue; }
    if (c === ';') { buf = ''; i++; continue; } // 声明结束：避免声明文本混入后续嵌套选择器
    if (!/\s/.test(c) && !buf.trim()) bufStart = i;
    buf += c;
    i++;
  }
  if (stack.length > 0) addViolation('V19', filePath, baseLine, `样式块有 ${stack.length} 个 { 未闭合（反嵌套后遗留，编译致命错 C3）`);
}

/** 条件编译配平（只认真标记行，见 listCcMarkers）；返回第一处问题的描述或 null */
function checkCcBalance(text) {
  const stack = [];
  for (const m of listCcMarkers(text)) {
    if (m.kind === 'endif') { if (stack.length === 0) return `第 ${m.line} 行多余的 #endif`; stack.pop(); }
    else stack.push(m.line);
  }
  return stack.length ? `第 ${stack[stack.length - 1]} 行的 #ifdef/#ifndef 没有 #endif` : null;
}

/* ---------------------- 脚本扫描（V01/V02/V10/V24） ---------------------- */

function auditScriptBlocks(filePath, scriptBlocks, ctx, isUvue) {
  for (const b of scriptBlocks) {
    const isSetup = /\bsetup\b/.test(b.attrs);
    // 先按蒸汽包求值条件编译（标记本身是注释，必须在去注释前做），再去注释
    const codeMasked = maskVaporInactive(b.code);
    const codeSafe = stripJsComments(codeMasked, true);
    const codeRaw = stripJsComments(codeMasked, false);
    const lineOf = lineIndexMap(codeSafe);
    const rawLineOf = lineIndexMap(codeRaw);

    if (isUvue && !isSetup && /export\s+default/.test(codeSafe)) {
      addViolation('V01', filePath, b.baseLine, '非 <script setup> 的选项式组件（export default）→ 转组合式 API');
    }
    const mm = codeSafe.match(/\bmixins\s*:/);
    if (mm) addViolation('V02', filePath, b.baseLine + lineOf(mm.index), 'mixins 不再支持 → 抽 composable 合并进 setup');
    // 全局混入同属 mixin：defineMixin / app.mixin 在蒸汽里不生效（5.34 iOS 运行时里 app.mixin 是空操作），
    // app.use / globalProperties / $forceUpdate 官方兼容表也标 x。12-08 主线合入的 main.uts 就带了一处，当时漏过。
    for (const gm of codeSafe.matchAll(/\bdefineMixin\s*\(|\.\s*!?\s*mixin\s*\(|\bapp\s*\.\s*use\s*\(|\bglobalProperties\b|\$forceUpdate\s*\(/g)) {
      addViolation('V02', filePath, b.baseLine + lineOf(gm.index), `「${gm[0].replace(/\s+/g, '')}」蒸汽模式不支持 → 抽 composable；页面级钩子改 uni.onAppRoute 等受支持的 API，或用 #ifndef VUE3-VAPOR 隔离`);
    }
    // V24：蒸汽模式下 createWebviewContext() 返回的对象没有 evalJS（5.34 实测 typeof 为 undefined），
    // 链式直调与「先存变量再 ctx.evalJS」都失效；返回值必须经 ensureWebviewContextEvalJS(ById) 补齐，
    // 或整处走元素级 UniWebViewElement.evalJS。
    const em = codeSafe.match(/createWeb[Vv]iewContext\s*\([^)]*\)\s*\.\s*evalJS\s*\(/);
    if (em) addViolation('V24', filePath, b.baseLine + lineOf(em.index), 'createWebviewContext().evalJS 在 vapor 缺失 → 优先元素级 UniWebViewElement.evalJS，context 仅作 VDOM 回退');
    for (const cw of codeRaw.matchAll(/(?<![\w$.])uni\s*\.\s*createWeb[Vv]iewContext\s*\(/g)) {
      if (em && rawLineOf(cw.index) === lineOf(em.index)) continue;
      const before = codeRaw.slice(Math.max(0, cw.index - 80), cw.index);
      if (/ensureWebviewContextEvalJS(?:ById)?\s*\(\s*$/.test(before)) continue;
      addViolation('V24', filePath, b.baseLine + rawLineOf(cw.index), '蒸汽模式 context 缺 evalJS → createWebviewContext 的返回值须用 ensureWebviewContextEvalJS(ById) 包一层（utils/webviewContextShim.uts）');
    }
    // uts 插件源码目录内不受限：uni_modules/<插件>/utssdk/，以及打包脚本里暂存、打包时再拷进 uni_modules 的
    // 插件源码（如 scripts/packaging/android/local-crash-qa/cloud-plugin/utssdk/）——凡是 utssdk/ 目录都按插件源码看待
    if (!/(^|\/)utssdk\//.test(filePath)) {
      // import 路径在字符串里，codeSafe 已把字符串抹空，必须用保留字符串的副本匹配
      const NATIVE_IMPORT = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'](java|javax|android|androidx|kotlin|kotlinx|com|io|org|platform|darwin|@kit|@ohos)\.[\w.]*["']/g;
      const seenImport = new Set();
      for (const ni of codeRaw.matchAll(NATIVE_IMPORT)) {
        const line = b.baseLine + rawLineOf(ni.index);
        const key = `${line}:${ni[1]}`;
        if (seenImport.has(key)) continue;
        seenImport.add(key);
        addViolation('V10', filePath, line, `原生 import "${ni[1]}." → 下沉 uts 插件（uni_modules/*/utssdk）`);
      }
      for (const ua of codeSafe.matchAll(/\b(UTSAndroid|UTSiOS|UTSHarmony)\s*\./g)) {
        addViolation('V10', filePath, b.baseLine + lineOf(ua.index), `${ua[1]} 在页面/纯 uts 直接调用 → 下沉 uts 插件`);
      }
      for (const gv of codeSafe.matchAll(/\.\s*(getAndroidView|getIOSView|getHarmonyController)\s*(?:<[^>]*>)?\s*\(/g)) {
        addViolation('V10', filePath, b.baseLine + lineOf(gv.index), `页面/纯 uts 直接调 ${gv[1]}() → 下沉 uts 插件`);
      }
    }
  }
}

/* ---------------------- 专用扫描（V12/V28） ---------------------- */

function auditManifest(filePath, text) {
  const m = parseJsonc(text);
  if (!m) { addViolation('V12', filePath, 1, 'manifest.json 解析失败（人工检查）'); return; }
  const x = m['uni-app-x'] || {};
  if (x.vapor !== true) addViolation('V12', filePath, 1, 'manifest.json uni-app-x.vapor 未开启（应为 true）');
  if (String(x.styleIsolationVersion) !== '2') addViolation('V12', filePath, 1, 'manifest.json uni-app-x.styleIsolationVersion 应为字符串 "2"');
  const rt = x['vapor-render-target'];
  if (rt !== undefined && rt !== 'bytecode') addViolation('V12', filePath, 1, `manifest.json vapor-render-target=${JSON.stringify(rt)}（建议 "bytecode"，HX 5.11+；nativecode 编译极慢）`);
}

function auditVaporActivity(filePath, text) {
  // 拼接常量，避免本脚本自身被 V28 命中
  const VDOM_ENTRY = ['io.dcloud', 'uniapp', 'UniAppActivity'].join('.');
  const VAPOR_ENTRY = ['io.dcloud', 'uniappxv', 'UniAppActivity'].join('.');
  const idx = text.indexOf(VDOM_ENTRY);
  // Kotlin 中把 Vapor 包名拆开写，供类名比较并避免引入运行时依赖。
  const comparesVaporClass = filePath.endsWith('.kt') && /["']uniappxv["']/.test(text) &&
    /\$\w+\.(?:UniAppActivity|activity\.UniPageActivity)["']/.test(text);
  if (idx >= 0 && !text.includes(VAPOR_ENTRY) && !comparesVaporClass) {
    // 同一文件里两种入口类名都出现 = 已做双支持（如 push-send 按请求选择），不算违规
    addViolation('V28', filePath, lineIndexMap(text)(idx), '只引用了 VDOM 入口 ' + VDOM_ENTRY + ' → vapor 为 ' + VAPOR_ENTRY + '（华为角标 class 写错整条不生效且不报错）');
  }
}

/* ---------------------- 样式隔离 2.0（V06）：全局类 / 页面类透传检测 ---------------------- */

const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const kebabCase = s => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

/** 样式代码里的「类名集合」与 @import 路径（文本级，不做 sass 展开） */
function scanStyleClasses(code) {
  const css = stripCssComments(code);
  const classes = new Set();
  const imports = [];
  let buf = '';
  const takeImport = text => {
    if (/^@import\b/.test(text.trim())) { const m = text.match(/["']([^"']+)["']/); if (m) imports.push(m[1]); }
  };
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== c) { if (css[j] === '\\') j++; j++; }
      buf += css.slice(i, j + 1); i = j; continue;
    }
    if (c === '{') {
      const sel = buf.trim();
      if (!sel.startsWith('@')) {
        for (const p of splitTopLevel(sel, ',')) { const m = p.trim().match(/^\.([A-Za-z_][\w-]*)/); if (m) classes.add(m[1]); }
      }
      buf = ''; continue;
    }
    if (c === '}') { buf = ''; continue; }
    if (c === ';') { takeImport(buf); buf = ''; continue; }
    buf += c;
  }
  return { classes, imports };
}

/** 模板里出现的 class 词元：静态 class + :class 绑定里的字符串字面量 */
function collectClassTokens(templateCode) {
  const text = templateCode.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
  const tokens = new Set();
  const tagRe = /<([A-Za-z][A-Za-z0-9_-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)>/g;
  let m;
  while ((m = tagRe.exec(text)) !== null) {
    const attrs = m[2] || '';
    for (const sm of attrs.matchAll(/(?:^|\s)(?::|v-bind:)class\s*=\s*("([^"]*)"|'([^']*)')/g)) {
      for (const lit of (sm[2] ?? sm[3] ?? '').matchAll(/(["'])([\w-]+)\1/g)) tokens.add(lit[2]);
    }
    for (const sm of attrs.matchAll(/(?:^|\s)class\s*=\s*("([^"]*)"|'([^']*)')/g)) {
      for (const tok of (sm[2] ?? sm[3] ?? '').split(/\s+/)) if (/^[\w-]+$/.test(tok)) tokens.add(tok);
    }
  }
  return tokens;
}

function resolveCodePath(spec, fromFile) {
  let p = spec;
  if (p.startsWith('@/')) p = p.slice(2);
  else if (p.startsWith('.')) p = path.posix.join(path.posix.dirname(fromFile), p);
  else if (p.startsWith('/')) p = p.slice(1);
  else return null;
  return path.posix.normalize(p);
}

function resolveStyleImport(spec, fromFile, fileSet) {
  let p = spec.trim().replace(/^url\(/, '').replace(/\)$/, '').replace(/["']/g, '').replace(/^[~]\//, '');
  if (p.startsWith('@/')) p = p.slice(2);
  else if (p.startsWith('./') || p.startsWith('../')) p = path.posix.join(path.posix.dirname(fromFile), p);
  else if (p.startsWith('/')) p = p.slice(1);
  p = path.posix.normalize(p);
  const hasExt = /\.(scss|css)$/.test(p);
  const dir = path.posix.dirname(p), base = path.posix.basename(p).replace(/\.(scss|css)$/, '');
  const cands = hasExt
    ? [p, path.posix.join(dir, `_${base}${path.posix.extname(p)}`)]
    : [`${p}.scss`, `${p}.css`, path.posix.join(dir, `_${base}.scss`), path.posix.join(p, 'index.scss'), path.posix.join(p, '_index.scss')];
  return cands.find(c => fileSet.has(c)) || null;
}

/**
 * V06：样式隔离 2.0 下组件默认 isolated，全局类与页面类都不透传进组件。
 * 对每个「作为组件使用的 .uvue」检查模板用到的 class 词元：
 *   - 只在全局（App.uvue 及其 @import）定义 → 需 defineOptions({ styleIsolation: 'app' })
 *   - 只在引用它的页面里定义（且不是父级通过标签传入的根样式）→ 需 'app-and-page' 或把样式收进组件
 * 已配置 defineOptions 的按其值判断是否够用（app 不覆盖页面类）。
 */
function auditStyleIsolation({ allFiles, getContent, pageSet, easycomRules, scope }) {
  const fileSet = new Set(allFiles);
  for (const f of allFiles) if (/\.(uvue|scss)$/.test(f)) getContent(f);

  const uniScss = getContent('uni.scss');
  const uniScssClasses = uniScss ? scanStyleClasses(uniScss).classes : new Set();

  const styleClassesCache = new Map();
  const styleClassesOf = (f, seen = new Set()) => {
    if (styleClassesCache.has(f)) return styleClassesCache.get(f);
    if (seen.has(f)) return new Set();
    seen.add(f);
    const out = new Set();
    const content = getContent(f);
    const codes = content == null ? [] : f.endsWith('.uvue')
      ? splitUvueBlocks(content).filter(b => b.type === 'style').map(b => b.code)
      : [content];
    for (const code of codes) {
      const { classes, imports } = scanStyleClasses(code);
      for (const c of classes) out.add(c);
      for (const spec of imports) {
        const p = resolveStyleImport(spec, f, fileSet);
        if (p) for (const c of styleClassesOf(p, seen)) out.add(c);
      }
    }
    styleClassesCache.set(f, out);
    return out;
  };

  const globalClasses = new Set(GLOBAL_UTIL_CLASSES);
  for (const c of styleClassesOf('App.uvue')) globalClasses.add(c);

  // 解析所有 .uvue：模板标签、显式导入的组件、class 词元
  const info = new Map();
  for (const f of allFiles) {
    if (!f.endsWith('.uvue')) continue;
    const content = getContent(f);
    if (content == null) continue;
    const blocks = splitUvueBlocks(content);
    const tpl = blocks.filter(b => b.type === 'template').map(b => b.code).join('\n');
    const script = blocks.filter(b => b.type === 'script').map(b => stripJsComments(b.code, false)).join('\n');
    const imported = new Map();
    for (const m of script.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+\.uvue)['"]/g)) {
      const p = resolveCodePath(m[2], f);
      if (p && fileSet.has(p)) imported.set(m[1].toLowerCase(), p);
    }
    info.set(f, { tags: parseTemplateTags(tpl).tags, imported, tokens: collectClassTokens(tpl), script });
  }

  const uniModComps = allFiles.filter(f => /^uni_modules\/[^/]+\/components\/[^/]+\/[^/]+\.uvue$/.test(f));
  const resolveTag = (tag, from) => {
    const inf = info.get(from);
    if (inf) for (const [n, p] of inf.imported) if (n === tag || kebabCase(n) === tag) return p;
    for (const [re, repl] of easycomRules) {
      if (!re.test(tag)) continue;
      const p = resolveCodePath(tag.replace(re, repl), from);
      if (p && fileSet.has(p)) return p;
    }
    const d = `components/${tag}/${tag}.uvue`;
    if (fileSet.has(d)) return d;
    for (const p of uniModComps) if (p.endsWith(`/components/${tag}/${tag}.uvue`)) return p;
    return null;
  };

  // deps：文件 → 直接使用的组件；pagesOf：组件 → 渲染它的页面；passedBy：父级经标签传入的 class
  const deps = new Map();
  const pagesOf = new Map();
  const passedBy = new Map();
  for (const [f, inf] of info) {
    const s = new Set();
    for (const t of inf.tags) {
      if (t.closing) continue;
      const p = resolveTag(t.name, f);
      if (!p || p === f) continue;
      s.add(p);
      for (const tok of getStaticClassTokens(t.attrs)) {
        if (!passedBy.has(p)) passedBy.set(p, new Set());
        passedBy.get(p).add(tok);
      }
    }
    deps.set(f, s);
  }
  for (const P of pageSet) {
    const f = `${P}.uvue`;
    if (!info.has(f)) continue;
    const seen = new Set([f]);
    const queue = [f];
    while (queue.length) {
      for (const d of deps.get(queue.pop()) || []) {
        if (seen.has(d)) continue;
        seen.add(d); queue.push(d);
        if (!pagesOf.has(d)) pagesOf.set(d, new Set());
        pagesOf.get(d).add(f);
      }
    }
  }

  for (const [f, inf] of info) {
    if (scope && !scope.has(f)) continue; // --paths 限定范围时只评估范围内的组件（关系图仍按全仓建）
    const usedAsComponent = [...deps.values()].some(s => s.has(f));
    if (!usedAsComponent && pageSet.has(f.replace(/\.uvue$/, ''))) continue; // 纯页面默认 app，可用全局类
    const iso = inf.script.match(/styleIsolation\s*:\s*['"]([\w-]+)['"]/);
    const current = iso ? iso[1] : 'isolated';
    if (current === 'app-and-page') continue;
    const line = 1;
    const local = new Set(styleClassesOf(f));
    for (const c of uniScssClasses) local.add(c);
    const used = [...inf.tokens].filter(t => !local.has(t));
    const fromGlobal = current === 'app' ? [] : used.filter(t => globalClasses.has(t));
    const rest = used.filter(t => !globalClasses.has(t));
    const passed = passedBy.get(f) || new Set();
    const pageHits = new Map();
    for (const t of rest) {
      if (passed.has(t)) continue;
      for (const P of pagesOf.get(f) || []) {
        if (styleClassesOf(`${P}.uvue`).has(t)) {
          if (!pageHits.has(P)) pageHits.set(P, []);
          pageHits.get(P).push(t);
        }
      }
    }
    if (fromGlobal.length) {
      addViolation('V06', f, line, `组件模板用到只在全局定义的 class（${fromGlobal.join(' / ')}），isolated 下不生效 → <script setup> 加 defineOptions({ styleIsolation: 'app' })`);
    }
    for (const [P, toks] of pageHits) {
      addViolation('V06', f, line, `组件模板用到页面 ${P}.uvue 定义的 class（${toks.join(' / ')}），isolated 下不生效 → defineOptions({ styleIsolation: 'app-and-page' })，或把样式收进组件 / 改为 externalClasses`);
    }
  }
}

/* ---------------------- 可达性：从注册页面 / App.uvue / main.uts 出发能引用到的文件 ---------------------- */

/**
 * 返回 { live: Set<file>, dead: Set<file> }。边：模板标签（easycom / 显式 import 的组件）、
 * script 的 import（静态与 import()）、style 的 @import。根：pages.json 注册页面、App.uvue、main.uts。
 * 只是静态近似（动态拼接的路径看不到），结果仅供分诊，默认不影响违规统计。
 */
function computeReachability({ allFiles, getContent, pageSet, easycomRules }) {
  const fileSet = new Set(allFiles);
  const core = allFiles.filter(f => /\.(uvue|uts|scss|ts|js)$/.test(f) && !/^docs\//.test(f) && !/^unpackage\//.test(f) && !/^node_modules\//.test(f));
  for (const f of core) getContent(f);
  const info = new Map();
  for (const f of core) {
    const content = getContent(f);
    if (content == null) continue;
    const isUvue = f.endsWith('.uvue');
    const blocks = isUvue ? splitUvueBlocks(content) : [];
    const tpl = blocks.filter(b => b.type === 'template').map(b => b.code).join('\n');
    const script = isUvue ? blocks.filter(b => b.type === 'script').map(b => b.code).join('\n') : content;
    const style = isUvue ? blocks.filter(b => b.type === 'style').map(b => b.code).join('\n') : (f.endsWith('.scss') ? content : '');
    info.set(f, { tags: isUvue ? parseTemplateTags(tpl).tags : [], script: stripJsComments(script, false), style });
  }
  const uniModComps = allFiles.filter(f => /^uni_modules\/[^/]+\/components\/[^/]+\/[^/]+\.uvue$/.test(f));
  const resolveSpec = (spec, from, exts) => {
    let p = spec;
    if (p.startsWith('@/')) p = p.slice(2);
    else if (p.startsWith('.')) p = path.posix.join(path.posix.dirname(from), p);
    else if (p.startsWith('/')) p = p.slice(1);
    else return null;
    p = path.posix.normalize(p);
    const cands = [];
    if (/\.(uvue|uts|scss|ts|js)$/.test(p)) cands.push(p);
    for (const e of exts) cands.push(p + e);
    for (const e of exts) cands.push(path.posix.join(p, `index${e}`));
    return cands.find(c => fileSet.has(c)) || null;
  };
  const edges = new Map();
  for (const [f, inf] of info) {
    const out = new Set();
    const imported = new Map();
    for (const m of inf.script.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]/g)) {
      const p = resolveSpec(m[2], f, ['.uvue', '.uts', '.ts', '.js']);
      if (p) { out.add(p); if (p.endsWith('.uvue')) imported.set(m[1].toLowerCase(), p); }
    }
    for (const m of inf.script.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const p = resolveSpec(m[1], f, ['.uvue', '.uts', '.ts', '.js']);
      if (p) out.add(p);
    }
    for (const t of inf.tags) {
      if (t.closing) continue;
      let p = null;
      for (const [n, ip] of imported) if (n === t.name || kebabCase(n) === t.name) p = ip;
      if (!p) for (const [re, repl] of easycomRules) { if (re.test(t.name)) { const spec = t.name.replace(re, repl); p = spec.startsWith('@/') && resolveSpec(spec, f, ['.uvue']); if (p) break; } }
      if (!p) { const d = `components/${t.name}/${t.name}.uvue`; if (fileSet.has(d)) p = d; }
      if (!p) for (const c of uniModComps) if (c.endsWith(`/components/${t.name}/${t.name}.uvue`)) p = c;
      if (p) out.add(p);
    }
    if (inf.style) for (const spec of scanStyleClasses(inf.style).imports) { const p = resolveStyleImport(spec, f, fileSet); if (p) out.add(p); }
    edges.set(f, out);
  }
  const live = new Set();
  const queue = [];
  for (const P of pageSet) queue.push(`${P}.uvue`);
  queue.push('App.uvue', 'main.uts');
  while (queue.length) {
    const f = queue.pop();
    if (live.has(f) || !fileSet.has(f)) continue;
    live.add(f);
    for (const d of edges.get(f) || []) if (!live.has(d)) queue.push(d);
  }
  const dead = new Set(core.filter(f => !live.has(f) && !/^uni_modules\//.test(f)));
  const compUsed = new Set();
  for (const s of edges.values()) for (const d of s) compUsed.add(d);
  return { live, dead, compUsed, edges };
}

/* ------------------------------ 主流程 ------------------------------ */

function git(args, extra = {}) {
  return execFileSync('git', args, { cwd: REPO_ROOT, maxBuffer: 512 * 1024 * 1024, ...extra });
}

function listRefFiles(ref) {
  return git(['ls-tree', '-r', '--name-only', '-z', ref]).toString('utf8').split('\0').filter(Boolean);
}

/** 批量读取 ref 下文件内容（git cat-file --batch），返回 Map<path, string> */
function readRefFiles(ref, paths) {
  const map = new Map();
  if (paths.length === 0) return map;
  const input = paths.map(p => `${ref}:${p}`).join('\n') + '\n';
  const out = git(['cat-file', '--batch'], { input }); // 默认返回 Buffer
  let buf = Buffer.from(out);
  let pos = 0;
  for (const p of paths) {
    if (pos >= buf.length) break;
    const nl = buf.indexOf(0x0a, pos);
    if (nl < 0) break;
    const header = buf.slice(pos, nl).toString('utf8');
    if (header.endsWith('missing') || header.includes(' bad ') || header.includes(' undefined ')) {
      pos = nl + 1;
      continue;
    }
    const size = parseInt(header.split(' ').pop(), 10);
    const content = buf.slice(nl + 1, nl + 1 + size).toString('utf8');
    map.set(p, content);
    pos = nl + 1 + size + 1; // 内容后有一个 \n
  }
  return map;
}

function listWorktreeFiles() {
  return git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).toString('utf8').split('\0').filter(Boolean);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  const allFiles = opts.worktree ? listWorktreeFiles() : listRefFiles(opts.ref);
  let files = allFiles;
  if (opts.paths.length) {
    const res = opts.paths.map(globToRegex);
    files = files.filter(f => res.some(r => r.test(f)));
  }

  const isCore = f => /\.(uvue|uts|scss)$/.test(f) && !/^docs\//.test(f); // docs/ 下的归档样例不参与编译
  const isActivityTarget = f =>
    /\.(js|mjs|cjs|ts|uts|py|sh|gradle|kt|xml|json)$/.test(f)
      && !/^docs\//.test(f) && !/^unpackage\//.test(f) && !/\.lock\./.test(f)
      && !/^backups\//.test(f)   // 已部署云函数的历史归档，不参与审计
      && !/^tests\//.test(f)     // 测试断言里出现 VDOM 入口属于「缺省行为」的预期值，不算违规
      && f !== 'scripts/vapor/audit-vapor-rules.mjs';
  const candidates = files.filter(f =>
    isCore(f) || isActivityTarget(f) || f === 'manifest.json' || f === 'pages.json');
  if (candidates.length === 0) {
    console.error('没有匹配到可审计文件（检查 --paths / --ref）');
    process.exit(2);
  }

  // 读取内容（getContent 可按需补读：样式隔离分析需要全仓 .uvue/.scss 与 pages.json）
  const contents = new Map();
  const getContent = p => {
    if (contents.has(p)) return contents.get(p);
    let t = null;
    if (opts.worktree) { try { t = readFileSync(path.join(REPO_ROOT, p), 'utf8'); } catch { t = null; } }
    else { t = readRefFiles(opts.ref, [p]).get(p) ?? null; }
    contents.set(p, t);
    return t;
  };
  for (const f of candidates) getContent(f);

  // pages.json → 页面路径集合（区分页面 / 组件）+ easycom 自定义规则
  const pageSet = new Set();
  const easycomRules = [];
  const nonAppLinesByFile = new Map(); // file → Set<line>（App 不参与编译的行）
  const pagesJson = getContent('pages.json');
  const pagesJsonParsed = pagesJson ? parseJsonc(pagesJson) : null; // 供页面规则读取各页 style（背景色等）
  if (pagesJsonParsed) {
    const pj = pagesJsonParsed;
    for (const p of pj.pages || []) pageSet.add(p.path);
    for (const sp of pj.subPackages || pj.subpackages || []) {
      const root = String(sp.root || '').replace(/\/$/, '');
      for (const p of sp.pages || []) pageSet.add(`${root}/${p.path}`);
    }
    const custom = (pj.easycom && pj.easycom.custom) || {};
    for (const [k, v] of Object.entries(custom)) { try { easycomRules.push([new RegExp(k), String(v)]); } catch { /* 非法正则忽略 */ } }
  }

  // 静态可达性（从注册页面出发）：--live 时排除疑似未被引用文件的违规；compUsed = 被当作组件使用的 .uvue
  const fileSet = new Set(allFiles);
  const reach = computeReachability({ allFiles, getContent, pageSet, easycomRules });

  for (const f of candidates) {
    const content = contents.get(f);
    if (content == null) continue;
    if (isCore(f)) nonAppLinesByFile.set(f, computeNonAppLines(content));

    if (f === 'manifest.json') { auditManifest(f, content); continue; }
    if (f === 'pages.json') continue;

    if (isActivityTarget(f)) auditVaporActivity(f, content);
    if (!isCore(f)) continue;
    { const cc = checkCcBalance(content); if (cc) addViolation('V13', f, 1, `条件编译标记未配平：${cc}`); }

    if (f.endsWith('.scss')) { auditStyleBlock(f, content, 0); continue; }

    if (f.endsWith('.uts')) {
      auditScriptBlocks(f, [{ attrs: '', code: content, baseLine: 0 }], {}, false);
      if (!f.startsWith('uni_modules/')) {
        const codeSafe = stripJsComments(content, true);
        if (/from\s+['"][^'"]*lime-/.test(codeSafe)) addViolation('V17', f, 1, '业务 uts 引 lime 模块 → de-lime（vapor 未实现 getDrawableContext）');
        if (codeSafe.includes('getDrawableContext')) addViolation('V17', f, 1, 'getDrawableContext 调用（vapor 未实现，官方 TODO）');
      }
      continue;
    }

    // .uvue
    const blocks = splitUvueBlocks(content);
    const scriptBlocks = blocks.filter(b => b.type === 'script');
    const styleBlocks = blocks.filter(b => b.type === 'style');
    const templateBlocks = blocks.filter(b => b.type === 'template');
    // V34（拍平元素限制）要查元素类名的声明：本文件 style 块 + 一层 @import；只有模板里出现 flatten 才去解析 import
    const styleCodeJoined = styleBlocks.map(b => b.code).join('\n');
    let flatImportedStyle = '';
    if (templateBlocks.some(b => hasAttr(b.code, 'flatten'))) {
      for (const spec of scanStyleClasses(styleCodeJoined).imports) {
        const p = resolveStyleImport(spec, f, fileSet);
        if (p) flatImportedStyle += `\n${getContent(p) || ''}`;
      }
    }
    const ctx = {
      pageSet,
      nonAppLines: nonAppLinesByFile.get(f),
      hasDefineOptions: scriptBlocks.some(b => /\bdefineOptions\s*\(/.test(b.code)),
      hasFontFamily: styleBlocks.some(b => /font-family/.test(b.code)) || scriptBlocks.some(b => /font-family/.test(b.code)),
      styleCodeAll: styleCodeJoined,
      flatStyleText: styleCodeJoined + flatImportedStyle,
    };
    for (const tb of templateBlocks) {
      auditTemplate(f, tb.code, tb.baseLine, ctx);
      auditListReuse(f, tb.code, tb.baseLine);
    }
    auditScriptBlocks(f, scriptBlocks, ctx, true);
    for (const sb of styleBlocks) auditStyleBlock(f, sb.code, sb.baseLine);
    if (!f.startsWith('uni_modules/')) {
      const codeSafe = stripJsComments(scriptBlocks.map(b => b.code).join('\n'), true);
      if (/from\s+['"][^'"]*lime-/.test(codeSafe)) addViolation('V17', f, 1, '业务组件引 lime 模块 → de-lime（vapor 未实现 getDrawableContext）');
      if (codeSafe.includes('getDrawableContext')) addViolation('V17', f, 1, 'getDrawableContext 调用（vapor 未实现，官方 TODO）');
    }

    // V22 / V23 / V25：启发式（warn 级，需人工确认）
    if (!f.startsWith('uni_modules/')) {
      const isPurePage = pageSet.has(f.replace(/\.uvue$/, '')) && !reach.compUsed.has(f);
      if (isPurePage) {
        // V22 薄壳页：页面根节点是单个组件
        const roots = [];
        let depth = 0;
        for (const tb of templateBlocks) {
          for (const t of parseTemplateTags(tb.code).tags) {
            if (t.closing) { depth = Math.max(0, depth - 1); continue; }
            if (depth === 0) roots.push({ name: t.name, pos: t.pos, line: tb.baseLine + lineIndexMap(tb.code)(t.pos) });
            if (!t.selfClose) depth++;
          }
        }
        const BUILTIN_ROOTS = new Set(['view', 'scroll-view', 'swiper', 'list-view', 'page-container', 'template', 'web-view', 'match-media', 'sticky-section', 'sticky-header', 'nested-scroll-header', 'nested-scroll-body', 'root-portal', 'share-element', 'list-view', 'grid-view', 'canvas', 'map', 'video', 'picker-view', 'cover-view', 'picker', 'ad', 'official-account', 'open-data', 'navigation-bar', 'page-meta']);
        // 薄壳页的根组件文件：先按显式 import 的局部名（含 kebab 形式）找，再退回「文件名与根标签同名」
        const shellRootFile = roots.length === 1 && !BUILTIN_ROOTS.has(roots[0].name) ? (() => {
          const code = stripJsComments(scriptBlocks.map(b => b.code).join('\n'), false);
          for (const m of code.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+\.uvue)['"]/g)) {
            if (m[1].toLowerCase() !== roots[0].name && kebabCase(m[1]) !== roots[0].name) continue;
            const spec = m[2].startsWith('@/') ? m[2].slice(2) : (m[2].startsWith('.') ? path.posix.join(path.posix.dirname(f), m[2]) : null);
            const p = spec && path.posix.normalize(spec);
            if (p && fileSet.has(p)) return p;
          }
          return [...(reach.edges.get(f) || [])].find(p => p.endsWith(`/${roots[0].name}/${roots[0].name}.uvue`) || p.endsWith(`/${roots[0].name}.uvue`)) || null;
        })() : null;
        const shellRootStyle = shellRootFile ? (getContent(shellRootFile) || '').match(/^<style[^>]*>[\s\S]*?<\/style>/gm)?.join('\n') || '' : '';
        const pageStyle = (pj => pj && (pj.pages || []).find(p => p.path === f.replace(/\.uvue$/, ''))?.style || null)(pagesJsonParsed)
          || (pj => { if (!pj) return null; for (const sp of pj.subPackages || pj.subpackages || []) { const root = String(sp.root || '').replace(/\/$/, ''); const hit = (sp.pages || []).find(p => `${root}/${p.path}` === f.replace(/\.uvue$/, '')); if (hit) return hit.style || null; } return null; })(pagesJsonParsed);
        const isTransparentPage = pageStyle && /transparent/i.test(String(pageStyle.backgroundColorContent ?? pageStyle.backgroundColor ?? ''));
        if (roots.length === 1 && !BUILTIN_ROOTS.has(roots[0].name) && !/flex\s*:\s*1\b/.test(shellRootStyle) && !/position\s*:\s*fixed/.test(shellRootStyle)) {
          addViolation('V22', f, roots[0].line, `薄壳页：页面根是单个组件 <${roots[0].name}>${shellRootFile ? `（${shellRootFile}）` : ''} → 组件根类在 APP（或 MP-WEIXIN || APP）分支补 flex: 1，否则塌成内容高`);
        }
        // V23 页面背景显式白（页面自身样式、@import 进来的 scss、薄壳根组件样式任一处声明过 background 即可；
        //     dialogPage / pages.json 声明透明内容区的页面不算）
        const styleAll = styleBlocks.map(b => b.code).join('\n');
        let importedStyle = '';
        for (const spec of scanStyleClasses(styleAll).imports) {
          const p = resolveStyleImport(spec, f, fileSet);
          if (p) importedStyle += `\n${getContent(p) || ''}`;
        }
        if (!isTransparentPage && !/background(?:-color)?\s*:/.test(styleAll + importedStyle + shellRootStyle)) {
          addViolation('V23', f, 1, '页面样式没有任何 background 声明 → vapor 默认页背景非白，页面根显式 background-color: #ffffff');
        }
      }
      // V25 直接改 reactive/ref 数组元素属性不触发重渲染
      const codeRaw = stripJsComments(scriptBlocks.map(b => b.code).join('\n'), false);
      const lineOfCode = lineIndexMap(codeRaw);
      const arrNames = new Set();
      for (const m of codeRaw.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:ref|shallowRef)\s*(?:<[^>]*>)?\s*\(\s*\[/g)) arrNames.add(m[1]);
      for (const m of codeRaw.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*reactive\s*(?:<[^>]*>)?\s*\(\s*\[/g)) arrNames.add(`reactive:${m[1]}`);
      const scriptBase = scriptBlocks.length ? scriptBlocks[0].baseLine : 1;
      for (const n of arrNames) {
        const isReactive = n.startsWith('reactive:');
        const name = isReactive ? n.slice(9) : n;
        const re = isReactive
          ? new RegExp(`\\b${escRe(name)}\\s*\\[\\s*[^\\]]+\\s*\\]\\s*\\.\\s*[A-Za-z_$][\\w$]*\\s*=[^=]`, 'g')
          : new RegExp(`\\b${escRe(name)}\\.value\\s*\\[\\s*[^\\]]+\\s*\\]\\s*\\.\\s*[A-Za-z_$][\\w$]*\\s*=[^=]`, 'g');
        for (const m of codeRaw.matchAll(re)) {
          addViolation('V25', f, scriptBase + lineOfCode(m.index), `直接修改数组元素属性「${m[0].slice(0, 60)}」→ vapor bytecode 下可能不触发重渲染：解析期备好值或 splice(0, len, next) 整体替换（人工确认）`);
        }
      }
    }
  }

  // V06：样式隔离 2.0（需要全仓组件关系图，单独一轮）
  if (!(opts.only && !opts.only.includes('V06')) && !opts.ignore.includes('V06')) {
    auditStyleIsolation({ allFiles, getContent, pageSet, easycomRules, scope: opts.paths.length ? new Set(files) : null });
  }

  /* ------------------------------ 汇总输出 ------------------------------ */

  const rulesMeta = {
    // —— A 组：官方蒸汽模式规则 ——
    V01: { severity: 'error', source: 'A', title: '仅组合式 API：禁选项式 export default' },
    V02: { severity: 'error', source: 'A', title: '禁 mixin（组件 mixins、defineMixin + app.mixin、app.use、globalProperties、$forceUpdate）', detect: '自动' },
    V03: { severity: 'error', source: 'A', title: '仅单 class/分组选择器（后代/子代/兄弟/标签/id/属性整条丢弃 → BEM）' },
    V04: { severity: 'error', source: 'A', title: '复合选择器 .a.b / &.x 整条丢弃（→ BEM 变体单类）' },
    V05: { severity: 'error', source: 'A', title: '伪类/伪元素整条丢弃（→ 条件状态类 / hover-class / unicode 直显）' },
    V05T: { severity: 'info', source: 'A', title: '触摸态伪类 :hover/:active（vapor 整条丢弃、可接受；保留给 H5，点击态用 hover-class）', detect: '接受' },
    V06: { severity: 'warn', source: 'A', title: '样式隔离 2.0：组件用到全局类/页面类需 defineOptions({styleIsolation})', detect: '近似' },
    V07: { severity: 'error', source: 'A', title: 'scroll-x/scroll-y 已废弃 → direction / bounces' },
    V08: { severity: 'error', source: 'A', title: '布尔属性默认值翻转 → 显式绑定 :attr="true"', detect: '人工' },
    V09: { severity: 'error', source: 'A', title: 'list-item 复用要求同文件、单组 v-for 和 :key' },
    V10: { severity: 'error', source: 'A', title: 'uvue/纯 uts 中的三端原生 import、UTS 原生 API 和控件访问 → 下沉 uts 插件' },
    V11: { severity: 'error', source: 'A', title: '禁 uts 兼容模式组件；uni-loading→loading、uni-popup→page-container', detect: '部分' },
    V12: { severity: 'error', source: 'A', title: 'manifest：vapor:true + styleIsolationVersion:"2" + vapor-render-target:"bytecode"' },
    V13: { severity: 'error', source: 'A', title: '条件编译：双模分支用 VUE3-VAPOR；#ifdef/#ifndef/#endif 必须配平', detect: '配平自动/其余人工' },
    V14: { severity: 'error', source: 'A', title: '最低系统版本：Android 6.0+/iOS 15+/鸿蒙 API 20+（target 36）', detect: '人工' },
    V15: { severity: 'error', source: 'A', title: 'Web/小程序仍按 VDOM 运行（跨端差异评审）', detect: '人工' },
    V16: { severity: 'error', source: 'A', title: '视图层编译为字节码/机器码（bytecode 默认）', detect: '人工' },
    V17: { severity: 'error', source: 'A', title: 'Element API 无 Drawable（getDrawableContext 未实现）→ 业务禁 lime 组件' },
    V18: { severity: 'error', source: 'A', title: 'vapor 页面默认可滚动（去「条件编译包 scroll-view」老写法）', detect: '近似' },
    // —— B 组：旧 vapor 线已定规约 ——
    V19: { severity: 'error', source: 'B', title: 'SCSS 反嵌套执行细则（R1 hoist/R2 融合 amp/R3 撞色 BEM/R4 keyframes/R5 media/R6 伪类登记）', detect: '括号配平自动/其余人工' },
    V20: { severity: 'error', source: 'B', title: '多行属性 v-if 不求值 → 压单行 / 抽 script 函数' },
    V21: { severity: 'error', source: 'B', title: '<text> 内嵌 <text v-if> 丢外层文本 → 内联表达式 / 拆兄弟' },
    V21F: { severity: 'info', source: 'B', title: '<text> 内嵌 <text v-for>（分段行内排版，无等价改写；5.34 记有修复，实机待复验）', detect: '待复验' },
    V22: { severity: 'warn', source: 'B', title: '薄壳页（组件作页面根）组件根 APP 分支需 flex:1', detect: '近似' },
    V23: { severity: 'warn', source: 'B', title: '页面根显式背景白色（vapor 默认页背景非白）', detect: '近似' },
    V24: { severity: 'error', source: 'B', title: 'web-view evalJS：context.evalJS 缺失 → 元素级 UniWebViewElement.evalJS 兜底' },
    V25: { severity: 'warn', source: 'B', title: 'reactive 数组元素属性修改不重渲染 → splice 整体替换', detect: '近似' },
    V26: { severity: 'warn', source: 'B', title: 'iconfont 内联（组件内 font-family 内联或 defineOptions 放开）', detect: '近似' },
    // —— C 组：本次固化/补充 ——
    V27: { severity: 'error', source: 'C', title: 'swiper-item 禁止 <template v-for> 包裹（provide/inject 断链 NPE）' },
    V28: { severity: 'error', source: 'C', title: 'Android Vapor 的入口 Activity 和业务宿主识别' },
    V29: { severity: 'error', source: 'C', title: '工具链：Java 17 / minSdk 23 / targetSdk 36', detect: '人工' },
    // —— D 组：官方兼容表 / 类型注解里「VDOM 可用、蒸汽为 x」（2026-12-08 逐条复核补出）——
    V34: { severity: 'error', source: 'D', title: 'flatten 拍平元素限制：不绑事件；z-index / background-image / pointer-events / visibility / text-decoration / lines / fixed 不生效；view 带非拍平子元素时 transform / overflow / display / opacity 不生效', detect: '近似（transition / box-shadow spread 人工）' },
    V35: { severity: 'info', source: 'D', title: '官方兼容表蒸汽为 x 的 API / 钩子 / 字段（人工对账，无替代的登记为平台限制）', detect: '人工（doc-vapor-x.mjs --usage 清点）' },
    // —— C 组补：2026-12-08 chat-view 拆分搬移时补出 ——
    V36: { severity: 'info', source: 'C', title: '变体 / 状态规则必须排在基础规则之后（拍平后同优先级靠源序，否则声明静默失效）', detect: '独立脚本（check-compiled-css.mjs 源序复核，命中即失败）' },
    // —— C 组补：2026-12-09 标准基座回归补出（人工规则，脚本不检测，只登记） ——
    V37: { severity: 'info', source: 'C', title: '浮层（fixed / z-index 覆盖层）里的 scroll-view 不开原生下拉刷新，改用 touch 事件自己做', detect: '人工' },
    V38: { severity: 'info', source: 'C', title: 'Android 蒸汽上不直接用 page-container 做弹层（运行时上弹出层时序不稳），弹层一律走 uni-modal-popup', detect: '人工' },
    V39: { severity: 'info', source: 'C', title: '自绘浮层的面板（要能点的子树根）不挂 CSS transition / animation，也不在它上面改 transform / opacity（再打开点不到、开合几次后不绘制），淡入淡出放蒙层', detect: '人工' },
    // —— C 组补：2026-12-10 合入主线「侧边栏快捷入口」时补出 ——
    V40: { severity: 'info', source: 'C', title: '蒸汽 Android 上弹层不再自带「盖住一切」：要盖在抽屉 / 其它 fixed 浮层上面的弹层，显式给更高的 z-index（主线靠 page-container 是原生层，不写 z-index）', detect: '人工' },
  };

  // docs/ 下的归档样例不参与编译；第三方 uni_modules（非 nuwax-* 前缀）不在改造范围，单列不计入业务
  const isThirdParty = f => /(^|\/)uni_modules\/(?!nuwax-)[^/]+\//.test(f);
  let violations = VIOLATIONS.filter(v => {
    // 条件编译过滤：App 端不参与编译的行（#ifdef H5 / #ifndef APP 等包裹）不计违规
    const ex = nonAppLinesByFile.get(v.file);
    return !/^docs\//.test(v.file) && !(ex && ex.has(v.line));
  });
  if (opts.only) violations = violations.filter(v => opts.only.includes(v.rule));
  if (opts.ignore.length) violations = violations.filter(v => !opts.ignore.includes(v.rule));
  const deadHit = violations.filter(v => reach.dead.has(v.file));
  if (opts.live) violations = violations.filter(v => !reach.dead.has(v.file));
  const thirdParty = violations.filter(v => isThirdParty(v.file));
  const bizViolations = violations.filter(v => !isThirdParty(v.file));

  const byRule = new Map();
  for (const v of violations) {
    if (!byRule.has(v.rule)) byRule.set(v.rule, new Map());
    const byFile = byRule.get(v.rule);
    byFile.set(v.file, (byFile.get(v.file) || 0) + 1);
  }
  const sevOf = id => (rulesMeta[id] ? rulesMeta[id].severity : 'error');
  const bizErrors = bizViolations.filter(v => sevOf(v.rule) === 'error');
  const bizWarns = bizViolations.filter(v => sevOf(v.rule) === 'warn');
  const errorCount = violations.filter(v => sevOf(v.rule) === 'error').length;
  const infoCount = violations.filter(v => sevOf(v.rule) === 'info').length;
  const warnCount = violations.length - errorCount - infoCount;

  const pad = (s, w) => (s.length >= w ? s : s + ' '.repeat(w - s.length));
  const lines = [];
  lines.push(`# Vapor 规约审计 ${opts.worktree ? '（工作区）' : `（ref=${opts.ref}）`}`);
  lines.push(`审计文件：${candidates.length}（.uvue/.uts/.scss + manifest.json/pages.json + 工程文件）`);
  lines.push('');
  lines.push(`${pad('规则', 6)}${pad('级别', 7)}${pad('来源', 5)}${pad('违规数', 8)}${pad('文件数', 8)}说明`);
  for (const [id, meta] of Object.entries(rulesMeta)) {
    if (opts.only && !opts.only.includes(id)) continue;
    if (opts.ignore.includes(id)) continue;
    const g = byRule.get(id);
    const cnt = g ? [...g.values()].reduce((a, b) => a + b, 0) : 0;
    const tag = meta.detect === '人工' ? '【人工】' : meta.detect === '近似' ? '【近似】' : meta.detect ? `【${meta.detect}】` : '';
    lines.push(`${pad(id, 6)}${pad(meta.severity, 7)}${pad(meta.source, 5)}${pad(String(cnt), 8)}${pad(String(g ? g.size : 0), 8)}${meta.title}${tag}`);
  }
  lines.push('');
  lines.push(`总计：${violations.length} 处（error=${errorCount}，warn=${warnCount}，接受丢弃=${infoCount}）`);
  lines.push(`其中业务代码：${bizViolations.length} 处（error=${bizErrors.length}，warn=${bizWarns.length}，接受丢弃=${bizViolations.length - bizErrors.length - bizWarns.length}）；` +
    `第三方 uni_modules（不在改造范围）：${thirdParty.length} 处 / ${new Set(thirdParty.map(v => v.file)).size} 文件`);
  lines.push(`静态可达性：业务核心文件 ${allFiles.filter(f => /\.(uvue|uts|scss)$/.test(f) && !/(^|\/)uni_modules\//.test(f) && !/^docs\//.test(f)).length}，疑似未被引用 ${reach.dead.size}；` +
    `疑似未引用文件中的违规 ${deadHit.length} 处 / ${new Set(deadHit.map(v => v.file)).size} 文件${opts.live ? '（已按 --live 排除）' : '（默认仍计入；--live 可排除）'}`);

  if (!opts.summary) {
    lines.push('');
    lines.push('## 违规明细');
    for (const [id, byFile] of byRule) {
      lines.push('');
      lines.push(`### ${id} ${rulesMeta[id] ? rulesMeta[id].title : ''}`);
      for (const [file, count] of [...byFile.entries()].sort((a, b) => b[1] - a[1])) lines.push(`  ${file} (${count})`);
    }
    lines.push('');
    lines.push('## 逐条明细');
    for (const v of [...violations].sort((a, b) => (a.file + a.rule).localeCompare(b.file + b.rule))) {
      lines.push(`  ${v.file}:${v.line} [${v.rule}] ${v.detail}`);
    }
  }

  console.log(lines.join('\n'));

  if (opts.json) {
    const out = {
      ref: opts.worktree ? '(worktree)' : opts.ref,
      files: candidates.length,
      total: violations.length,
      error: errorCount,
      warn: warnCount,
      // 业务代码（docs/ 归档与第三方 uni_modules 之外的文件）；退出码只看 bizError
      bizTotal: bizViolations.length,
      bizError: bizErrors.length,
      bizWarn: bizWarns.length,
      thirdParty: thirdParty.length,
      rules: Object.fromEntries(Object.entries(rulesMeta).map(([id, meta]) => {
        const g = byRule.get(id);
        return [id, {
          severity: meta.severity, source: meta.source, title: meta.title, detect: meta.detect || '自动',
          count: g ? [...g.values()].reduce((a, b) => a + b, 0) : 0,
          files: g ? [...g.keys()].sort() : [],
        }];
      })),
      items: [...violations].sort((a, b) => (a.file + a.rule).localeCompare(b.file + b.rule) || a.line - b.line),
      dead: [...reach.dead].sort(),
    };
    writeFileSync(opts.json, JSON.stringify(out, null, 2) + '\n');
    console.error(`JSON 已写入 ${opts.json}`);
  }

  // 退出码：业务代码有 error 即失败；第三方 uni_modules 与 docs/ 归档不计入
  if (bizErrors.length > 0 || (opts.strict && bizWarns.length > 0)) process.exit(1);
}

main().catch(e => { console.error(e); process.exit(2); });
