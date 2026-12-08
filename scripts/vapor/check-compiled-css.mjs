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
 *
 * 依赖：HBuilderX 内置的 dart-sass（plugins/compile-dart-sass/node_modules/sass），找不到时退出码 2。
 * 退出码：有编译失败或非单类选择器 → 1；否则 0。
 *
 * 判定口径（docs/vapor/vapor-rules.md V03/V04/V05）：编译产物里每条选择器只能是 `.class`、`.a, .b` 或 `page`；
 * @keyframes 内部的 from/to/百分比不是选择器，跳过。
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
  const opts = { paths: [], values: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--paths') opts.paths.push(...argv[++i].split(',').map(s => s.trim()).filter(Boolean));
    else if (a === '--values') opts.values = true;
    else { console.error(`未知参数：${a}（--paths <glob,...> | --values）`); process.exit(2); }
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

  const errors = [], unsupported = [], values = [], dup = [];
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
  console.log(`# 蒸汽样式编译产物复核（业务 .uvue ${files.length} 个，三端蒸汽目标）`);
  show('编译失败', errors);
  show('非单类选择器（运行时整条丢弃）', unsupported);
  if (opts.values) { show('取值约束（参考）', values); show('同名选择器重复定义（R3 撞色候选，参考）', dup); }
  console.log(`\n结论：编译失败 ${errors.length}，非单类选择器 ${unsupported.length}`);
  if (errors.length || unsupported.length) process.exit(1);
}

main();
