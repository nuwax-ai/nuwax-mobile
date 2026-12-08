#!/usr/bin/env node
/**
 * check-compiled-css.mjs —— 蒸汽（Vapor）样式独立复核：用 dart-sass 把 <style> 真实编译后再判选择器
 *
 * 与 audit-vapor-rules.mjs 的 V03/V04/V05 互补：审计脚本是在源码上逐块扫选择器（文本级、不做 sass 展开），
 * 本脚本走编译器，能抓到 mixin 生成的后代选择器、@include / @each 产出的规则、@import 进来的 scss 里的嵌套，
 * 以及「拍平时漏拍 / 拍错」的规则。条件编译按三端蒸汽目标求值（H5 / WEB / 小程序专属块不参与）。
 *
 * 用法：
 *   node scripts/vapor/check-compiled-css.mjs                  # 全部业务 .uvue（App.uvue + pages/subpackages/components/features）
 *   node scripts/vapor/check-compiled-css.mjs --paths 'pages/message/**,components/connector-list-view/**'
 *   node scripts/vapor/check-compiled-css.mjs --values        # 额外列出取值约束与同名选择器重复定义（仅供参考）
 *   node scripts/vapor/check-compiled-css.mjs --order-only     # 只跑源序复核（变体 / 状态规则排在基础规则之前）
 *
 * 依赖：HBuilderX 内置的 dart-sass（plugins/compile-dart-sass/node_modules/sass），找不到时退出码 2。
 * 退出码：有编译失败或非单类选择器 → 1；否则 0。
 *
 * 判定口径（docs/vapor/vapor-rules.md V03/V04/V05）：编译产物里每条选择器只能是 `.class`、`.a, .b` 或 `page`；
 * @keyframes 内部的 from/to/百分比不是选择器，跳过。
 *
 * 源序复核（V03 / R3 的收尾，12-08 补）：后代 / 复合选择器拍平成单类后优先级从 (0,2,0) 掉到 (0,1,0)，
 * 原来靠优先级取胜的声明只能靠源序——变体规则（`.a--x` / `.a__b--x`）里与基础规则（`.a` / `.a__b`）同名的属性，
 * 如果基础规则在源码里排在它后面，运行时基础规则胜出，变体里的那条声明等于没写（不报错、静默失效）。
 * 简写属性按常用展开表折成长属性比对（border ↔ border-bottom-width 这类也判得出）。
 */
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');

/* ----------------------------- CLI ----------------------------- */

function parseArgs(argv) {
  const opts = { paths: [], values: false, orderOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--paths') opts.paths.push(...argv[++i].split(',').map(s => s.trim()).filter(Boolean));
    else if (a === '--values') opts.values = true;
    else if (a === '--order-only') opts.orderOnly = true;
    else { console.error(`未知参数：${a}（--paths <glob,...> | --values | --order-only）`); process.exit(2); }
  }
  return opts;
}

function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else re += '.*'; i++; }
      else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/* ------------------------ 条件编译（三端蒸汽目标） ------------------------ */

const VAPOR_PLATFORMS = ['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'];

/** 逐行收集条件编译标记（注释形态；一行里可有多对，如单行内联块） */
export function ccMarkers(text) {
  const out = [];
  const re = /(?:\/\/|\/\*|<!--)\s*#(ifdef|ifndef|endif)\b([^\n]*?)(?=-->|\*\/|$)/g;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const re2 = new RegExp(re.source, 'g');
    let m;
    while ((m = re2.exec(lines[i])) !== null) out.push({ line: i + 1, kind: m[1], cond: (m[2] || '').trim() });
  }
  return out;
}

function evalCond(expr, symbols) {
  const tokens = expr.match(/&&|\|\||[!()]|[\w-]+/g) || [];
  let i = 0;
  const atom = () => { const t = tokens[i++]; if (t === '!') return !atom(); if (t === '(') { const v = or(); if (tokens[i] === ')') i++; return v; } return symbols.has(t); };
  const and = () => { let v = atom(); while (tokens[i] === '&&') { i++; const r = atom(); v = v && r; } return v; };
  const or = () => { let v = and(); while (tokens[i] === '||') { i++; const r = and(); v = v || r; } return v; };
  return or();
}

/** 三端蒸汽包都不参与编译的行（1-based） */
export function nonAppLines(text) {
  const markers = ccMarkers(text);
  const n = text.split('\n').length;
  const excl = p => {
    const syms = new Set(['APP', 'UNI-APP-X', 'VUE3', 'VUE3-VAPOR', p]);
    const set = new Set();
    const stack = [];
    let mi = 0;
    for (let line = 1; line <= n; line++) {
      while (mi < markers.length && markers[mi].line === line) {
        const m = markers[mi++];
        if (m.kind === 'endif') { stack.pop(); continue; }
        const active = evalCond(m.cond, syms);
        stack.push(m.kind === 'ifdef' ? active : !active);
      }
      if (stack.includes(false)) set.add(line);
    }
    return set;
  };
  const [first, ...rest] = VAPOR_PLATFORMS.map(excl);
  return new Set([...first].filter(l => rest.every(s => s.has(l))));
}

const maskBlock = (code, baseLine, excluded) => code.split('\n').map((l, i) => excluded.has(baseLine + i) ? '' : l).join('\n');

/* ------------------------ .uvue 区块与 CSS 解析 ------------------------ */

function splitBlocks(text) {
  const lines = text.split('\n');
  const out = [];
  const openRe = /^\s*<(template|script|style)\b([^>]*)>\s*$/;
  const inlineRe = /^\s*<(template|script|style)\b([^>]*)>(.*)<\/\1>\s*$/;
  for (let i = 0; i < lines.length; i++) {
    const inl = lines[i].match(inlineRe);
    if (inl) { out.push({ type: inl[1], code: inl[3], baseLine: i + 1 }); continue; }
    const m = lines[i].match(openRe);
    if (!m) continue;
    const closeRe = new RegExp(`^\\s*<\/${m[1]}\\s*>\\s*$`);
    let j = i + 1;
    while (j < lines.length && !closeRe.test(lines[j])) j++;
    out.push({ type: m[1], code: lines.slice(i + 1, j).join('\n'), baseLine: i + 1 });
    i = j;
  }
  return out;
}

/** 极简 CSS 规则切分：返回 [{stack:[外层 at-rule], selector, body}] */
function parseRules(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const stack = [];
  let buf = '';
  for (let i = 0; i < css.length;) {
    const c = css[i];
    if (c === '"' || c === "'") { let j = i + 1; while (j < css.length && css[j] !== c) { if (css[j] === '\\') j++; j++; } buf += css.slice(i, j + 1); i = j + 1; continue; }
    if (c === '{') {
      const sel = buf.trim(); buf = ''; i++;
      if (sel.startsWith('@')) { stack.push(sel); continue; }
      let depth = 1, j = i;
      while (j < css.length && depth > 0) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; j++; }
      rules.push({ stack: stack.slice(), selector: sel, body: css.slice(i, j - 1) });
      i = j;
      continue;
    }
    if (c === '}') { stack.pop(); buf = ''; i++; continue; }
    buf += c; i++;
  }
  return rules;
}

const OK_SEL = /^(page|\.[A-Za-z_][A-Za-z0-9_-]*)$/;

/* ------------------------ 源序复核：变体规则 vs 基础规则 ------------------------ */

const SIDES = ['top', 'right', 'bottom', 'left'];
const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
/** 常用简写 → 长属性名列表（只取会影响比对的子属性；值为按空格切分后的片段或 undefined=透传） */
const SHORTHAND = {
  border: [...SIDES.flatMap(s => [`border-${s}-width`, `border-${s}-style`, `border-${s}-color`]), 'border-width', 'border-style', 'border-color'],
  'border-top': ['border-top-width', 'border-top-style', 'border-top-color'],
  'border-right': ['border-right-width', 'border-right-style', 'border-right-color'],
  'border-bottom': ['border-bottom-width', 'border-bottom-style', 'border-bottom-color'],
  'border-left': ['border-left-width', 'border-left-style', 'border-left-color'],
  'border-width': SIDES.map(s => `border-${s}-width`),
  'border-style': SIDES.map(s => `border-${s}-style`),
  'border-color': SIDES.map(s => `border-${s}-color`),
  'border-radius': CORNERS.map(c => `border-${c}-radius`),
  padding: SIDES.map(s => `padding-${s}`),
  margin: SIDES.map(s => `margin-${s}`),
  inset: SIDES,
  background: ['background-color', 'background-image', 'background-repeat', 'background-position', 'background-size'],
  font: ['font-style', 'font-weight', 'font-size', 'line-height', 'font-family'],
  flex: ['flex-grow', 'flex-shrink', 'flex-basis'],
  gap: ['row-gap', 'column-gap'],
  overflow: ['overflow-x', 'overflow-y'],
  transition: ['transition-property', 'transition-duration', 'transition-timing-function', 'transition-delay'],
  animation: ['animation-name', 'animation-duration', 'animation-timing-function', 'animation-delay', 'animation-fill-mode', 'animation-direction'],
  'flex-flow': ['flex-direction', 'flex-wrap'],
  'place-items': ['align-items', 'justify-items'],
  'place-content': ['align-content', 'justify-content'],
  outline: ['outline-width', 'outline-style', 'outline-color'],
};

/** 把一条声明折成 [{prop}]（简写展开；值按位置粗配，配不上就整值透传——比对只看属性名） */
function declProps(prop, value) {
  const parts = value.split(/\s+(?![^()]*\))/).filter(Boolean);
  const long = SHORTHAND[prop];
  if (!long) return [prop];
  // 带斜杠语法的简写（font: style weight size/line-height family；gap: row col）不做精确配位，整值透传
  return long.map(p => p);
}

/** 状态后缀（BEM 的 `--x` 之外，老代码里 `xxx-active` / `xxx-on` 这类单横线状态类也按变体对待） */
const STATE_SUFFIXES = ['active', 'on', 'off', 'selected', 'disabled', 'show', 'hidden', 'open', 'opened', 'close', 'closed', 'checked', 'focus', 'focused', 'hover', 'pressed', 'expanded', 'current', 'enabled', 'visible', 'muted', 'compact', 'last', 'first', 'local', 'failed', 'success', 'done', 'running', 'playing', 'read', 'unread', 'mine', 'self', 'reverse'];

/** 选择器 `.name` 的基础选择器候选：每个 `--` 之前的前缀 + 去掉状态后缀（`-x` / `--x`）后的前缀 */
function baseCandidates(sel) {
  const name = sel.slice(1);
  const bases = [];
  let from = 0;
  for (;;) { const at = name.indexOf('--', from); if (at < 0) break; if (at > 0) bases.push(`.${name.slice(0, at)}`); from = at + 2; }
  for (const suf of STATE_SUFFIXES) for (const sep of ['--', '-']) {
    if (name.endsWith(sep + suf) && name.length > suf.length + sep.length) bases.push(`.${name.slice(0, -(suf.length + sep.length))}`);
  }
  return bases;
}

/** 编译产物里每个 (选择器, 属性) 的最后一条声明位置：Map<sel, Map<prop, {idx, val}>>
 *  同一选择器可能重复定义（分段兜底）：级联看的是「最后一次」，所以每个 (选择器, 属性) 只留最后一条 */
function lastDecls(css) {
  const last = new Map();
  parseRules(css).forEach((r, idx) => {
    if (r.stack.some(s => /keyframes/.test(s))) return;
    for (const sel of r.selector.split(',').map(s => s.trim()).filter(Boolean)) {
      if (!OK_SEL.test(sel) || sel === 'page') continue;
      for (const d of r.body.split(';')) {
        const k = d.indexOf(':'); if (k < 0) continue;
        const prop = d.slice(0, k).trim().toLowerCase(), val = d.slice(k + 1).trim();
        if (!prop || /!important/.test(val)) continue;
        for (const p of declProps(prop, val)) {
          if (!last.has(sel)) last.set(sel, new Map());
          last.get(sel).set(p, { idx, val });
        }
      }
    }
  });
  return last;
}

/** 极简标签属性扫描（条件编译已掩码的模板）：返回 [{name, stat:[静态类], cond:[(:class 里的字面量类)], line}] */
function templateClasses(tpl) {
  const noComment = tpl.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
  const lineOf = pos => noComment.slice(0, pos).split('\n').length;
  const tags = [];
  const re = /<(\/?)([A-Za-z][A-Za-z0-9_.:-]*)((?:"[^"]*"|'[^']*'|`[^`]*`|[^>"'`])*?)(\/?)>/g;
  let m;
  while ((m = re.exec(noComment)) !== null) {
    if (m[1] === '/') continue;
    const stat = [], cond = [];
    for (const a of (m[3] || '').matchAll(/(?:^|\s)(:class|class)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
      const value = a[3] ?? a[4] ?? '';
      if (a[1] === 'class') for (const tok of value.split(/\s+/)) if (/^[\w-]+$/.test(tok)) stat.push(tok);
      else for (const lit of value.matchAll(/(['"])([\w-]+)\1/g)) cond.push(lit[2]);
    }
    if (stat.length || cond.length) tags.push({ name: m[2], stat, cond, line: lineOf(m.index) });
  }
  return tags;
}

/** 「变体 / 状态规则在前、基础规则在后」命中，返回去重后的描述行
 *  @param css            组件编译产物（三端蒸汽目标）
 *  @param tplWithBase    [模板源码（已掩码）, 模板首行在文件里的行号]；缺省只做命名关联 */
export function orderHits(css, tplWithBase) {
  const last = lastDecls(css);
  const hits = [];
  const seen = new Set();
  const push = (key, text) => { if (seen.has(key)) return; seen.add(key); hits.push(text); };
  // ① 命名关联：`.a--x` / `.a__b--x` / `.a-active` 这类变体，基础规则是去掉后缀的那个
  for (const [sel, props] of last) {
    for (const base of baseCandidates(sel)) {
      const baseProps = last.get(base);
      if (!baseProps) continue;
      for (const [prop, v] of props) {
        const b = baseProps.get(prop);
        if (!b || b.idx <= v.idx) continue;
        push(`${sel}|${base}|${prop}`, `${sel}\t${prop}: ${v.val.slice(0, 50)}\t基础规则 ${base} 的 ${prop} 排在它后面`);
      }
    }
  }
  // ② 模板关联：同一元素上「条件类」（:class 里的字面量）与「静态类」（class 属性）各自有规则且属性同名，
  //    条件类的规则排在静态类之前 —— 状态类不按 BEM 命名时靠这一步兜住
  if (tplWithBase) {
    const [tpl, baseLine] = tplWithBase;
    for (const t of templateClasses(tpl)) {
      for (const c of t.cond) {
        if (t.stat.includes(c)) continue;
        const rc = last.get(`.${c}`); if (!rc) continue;
        for (const sName of t.stat) {
          const rs = last.get(`.${sName}`); if (!rs) continue;
          for (const [prop, v] of rc) {
            const b = rs.get(prop);
            if (!b || b.idx <= v.idx) continue;
            push(`${c}|${sName}|${prop}`, `.${c}\t${prop}: ${v.val.slice(0, 50)}\t排在同元素静态类 .${sName} 的 ${prop} 之前（模板行 ${baseLine + t.line - 1}）`);
          }
        }
      }
    }
  }
  return hits;
}

/* ------------------------ sass 与 @import 解析 ------------------------ */

function loadSass() {
  const require = createRequire(import.meta.url);
  const candidates = [
    '/Applications/HBuilderX.app/Contents/HBuilderX/plugins/compile-dart-sass/node_modules/sass',
    path.join(REPO_ROOT, 'node_modules', 'sass'),
  ];
  for (const c of candidates) { try { return require(c); } catch { /* 下一个 */ } }
  return null;
}

const MIRROR = path.join(tmpdir(), 'nuwax-vapor-css-mirror');
const tryFile = p => { const dir = path.dirname(p), base = path.basename(p); for (const c of [p, `${p}.scss`, path.join(dir, `_${base}.scss`)]) if (existsSync(c) && statSync(c).isFile()) return c; return null; };

export function main() {
  const opts = parseArgs(process.argv.slice(2));
  const sass = loadSass();
  if (!sass) { console.error('找不到 dart-sass（需要 HBuilderX：plugins/compile-dart-sass/node_modules/sass，或项目 node_modules/sass）'); process.exit(2); }
  rmSync(MIRROR, { recursive: true, force: true });

  const all = execFileSync('git', ['ls-files', 'App.uvue', 'pages', 'subpackages', 'components', 'features'], { cwd: REPO_ROOT }).toString().split('\n').filter(f => f.endsWith('.uvue') && !/(^|\/)uni_modules\//.test(f));
  const res = opts.paths.map(globToRegex);
  const files = res.length ? all.filter(f => res.some(r => r.test(f))) : all;

  // 被 @import 的 scss 里也有条件编译块：生成一份「剔除非 App 行」的镜像目录交给 sass（保留相对路径，嵌套 import 才能继续解析）
  const realOf = p => p.startsWith(MIRROR) ? path.join(REPO_ROOT, path.relative(MIRROR, p)) : p;
  const mirrored = new Set();
  const mirror = file => {
    if (mirrored.has(file)) return path.join(MIRROR, path.relative(REPO_ROOT, file));
    const dst = path.join(MIRROR, path.relative(REPO_ROOT, file));
    mkdirSync(path.dirname(dst), { recursive: true });
    const text = readFileSync(file, 'utf8');
    writeFileSync(dst, maskBlock(text, 1, nonAppLines(text)));
    mirrored.add(file);
    return dst;
  };

  const errors = [], unsupported = [], values = [], dup = [], order = [];
  for (const f of files) {
    const abs = path.join(REPO_ROOT, f);
    const text = readFileSync(abs, 'utf8');
    const excluded = nonAppLines(text);
    const blocks = splitBlocks(text).filter(b => b.type === 'style');
    if (!blocks.length) continue;
    // uni.scss 的变量 / mixin 在 HBuilderX 里会自动注入每个 style 块，这里显式 import 一次
    const scss = `@import "${path.join(REPO_ROOT, 'uni.scss')}";\n` + blocks.map(b => maskBlock(b.code, b.baseLine + 1, excluded)).join('\n');
    let css;
    try {
      css = sass.renderSync({ data: scss, includePaths: [REPO_ROOT, path.dirname(abs)], importer: (url, prev) => {
        const prevReal = realOf(prev === 'stdin' ? abs : prev);
        let p = url.split('?')[0].replace(/^["']|["']$/g, '');
        if (p.startsWith('@/')) p = path.join(REPO_ROOT, p.slice(2));
        else if (p.startsWith('.')) p = path.resolve(path.dirname(prevReal), p);
        else if (p.startsWith('/')) p = path.join(REPO_ROOT, p.slice(1));
        else p = path.join(REPO_ROOT, p);
        const real = tryFile(p);
        return real ? { file: mirror(real) } : null;
      } }).css.toString();
    } catch (e) { errors.push(`${f}  ${String(e.message).split('\n')[0]}`); continue; }

    // 模板区（首个 <template> 到其后的首个顶层 <script>/<style>；嵌套 <template v-if> 的闭合标签会让按块切分提前截断）
    const tplStart = text.search(/<template\b/);
    let tplEnd = text.length;
    for (const b of text.matchAll(/<(script|style)\b/g)) if (b.index > tplStart) { tplEnd = b.index; break; }
    const tplBase = tplStart <= 0 ? 1 : text.slice(0, tplStart).split('\n').length;
    const tpl = maskBlock(text.slice(tplStart, tplEnd), tplBase, excluded);
    for (const h of orderHits(css, [tpl, tplBase])) order.push(`${f}\t${h}`);
    if (opts.orderOnly) continue;
    const seen = new Map();
    for (const r of parseRules(css)) {
      if (r.stack.some(s => /keyframes/.test(s))) continue; // 关键帧里的 from/to/百分比不是选择器
      const parts = r.selector.split(',').map(s => s.trim()).filter(Boolean);
      const bad = parts.filter(s => !OK_SEL.test(s));
      const context = r.stack.join(' ');
      if (bad.length) unsupported.push(`${f}\t${context ? `[${context}] ` : ''}${bad.join(' , ')}\t{${r.body.replace(/\s+/g, ' ').trim().slice(0, 100)}}`);
      if (!context && parts.length === 1) { if (!seen.has(parts[0])) seen.set(parts[0], []); seen.get(parts[0]).push(r.body); }
      if (opts.values) {
        for (const d of r.body.split(';')) {
          const k = d.indexOf(':'); if (k < 0) continue;
          const prop = d.slice(0, k).trim().toLowerCase(), val = d.slice(k + 1).trim();
          const hit = [
            [/(?<![\w.])(\d*\.?\d+)(em|rem|vh|vw|vmin|vmax)\b/i, '相对单位 em/rem/vh/vw（App 两代渲染器都不支持）'],
            [/^\s*inline\b/i, 'display:inline（蒸汽不支持）'],
            [/^\s*\d+(\.\d+)?%/, prop === 'font-size' ? 'font-size 百分比（蒸汽不支持）' : null],
            [/\binherit\b/i, 'inherit（蒸汽不支持）'],
            [/^\s*(none|\d+(\.\d+)?%)/, prop === 'max-height' ? 'max-height none/%（App 值限制仅 length）' : null],
            [/\b(forwards|backwards|both|reverse|alternate-reverse)\b/, ['animation', 'animation-fill-mode', 'animation-direction'].includes(prop) ? 'animation fill-mode/direction 取值（Android/iOS 蒸汽不支持）' : null],
          ].find(([re]) => re.test(val));
          if (hit && hit[1]) values.push(`${f}\t${prop}: ${val.slice(0, 80)}\t${hit[1]}`);
        }
      }
    }
    if (opts.values) for (const [sel, list] of seen) {
      if (list.length < 2) continue;
      const names = list.map(b => new Set(b.split(';').map(d => d.split(':')[0].trim().toLowerCase()).filter(Boolean)));
      const overlap = [...names[0]].filter(p => names.slice(1).some(s => s.has(p)));
      if (overlap.length) dup.push(`${f}\t${sel}\t重叠属性：${overlap.join(', ')}`);
    }
  }
  rmSync(MIRROR, { recursive: true, force: true });

  const show = (title, arr) => { console.log(`\n## ${title}（${arr.length}）`); if (arr.length) console.log(arr.join('\n')); };
  console.log(`# 蒸汽样式编译产物复核（业务 .uvue ${files.length} 个，三端蒸汽目标${opts.orderOnly ? '，仅源序' : ''}）`);
  if (!opts.orderOnly) {
    show('编译失败', errors);
    show('非单类选择器（运行时整条丢弃）', unsupported);
  }
  if (opts.values) { show('取值约束（参考）', values); show('同名选择器重复定义（R3 撞色候选，参考）', dup); }
  show('变体 / 状态规则排在基础规则之前（同优先级后者胜，变体里的声明静默失效）', order);
  if (!opts.orderOnly) console.log(`\n结论：编译失败 ${errors.length}，非单类选择器 ${unsupported.length}，源序倒置 ${order.length}`);
  else console.log(`\n结论：源序倒置 ${order.length}`);
  if (errors.length || unsupported.length || order.length) process.exit(1);
}

main();
