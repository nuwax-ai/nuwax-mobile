#!/usr/bin/env node
/**
 * merge-ref-check.mjs —— 合并后的「引用对账」：不编译，找两边各自没问题、合到一起才断的引用
 * （规约 ③ 第 14 步的独立复核之一）
 *
 * 场景：主线新代码引用了蒸汽侧改过名 / 挪了位置的导出，蒸汽侧代码引用了主线删掉的函数，
 * 模板新用了 script 里没有的绑定……审计、编译产物检查（只看选择器）都看不出来，编译又要好几分钟。
 *
 * 做法：整工程建一个 TypeScript program（import 解析到工程内文件），只收三类诊断——
 *   2304 找不到名字 / 2305 模块没有这个导出 / 2307 找不到模块；
 *   再把模板表达式里的标识符对 `<script setup>` 顶层绑定（变量 / 函数 / import / defineProps）对账。
 * 三棵树各跑一遍：合并结果（工作区）、合并前蒸汽 tip、主线 tip，然后
 *   新增断引用 =（合并结果 − 合并前蒸汽）− 主线
 * 后面减去主线，是因为「主线自己就这样」的命中（鸿蒙平台文件才有的导出、UTS 专有全局名、
 * 三方包解析不了）不是这次合并造成的。UTS 专有全局名另有一张白名单。
 *
 * 用法：
 *   node scripts/vapor/merge-ref-check.mjs --pre <合并前蒸汽 tip> --main <主线 tip> [--verbose]
 *     --pre / --main 是 git ref；脚本自己 git archive 到临时目录（不含 unpackage / docs / backups）。
 *     --verbose 另外列出「合并结果相对主线」的全部差异（蒸汽适配本身，日常不用看）。
 *   TypeScript 用 HBuilderX 自带的（compile-typescript 插件），可用 NUWAX_TS_LIB 指到别的目录。
 *
 * 退出码：有新增断引用 → 1。
 *
 * 局限（看结果时心里有数）：
 * - 类型错误一概不看，所以「名字在、类型不对」查不出来；
 * - 条件编译按原文解析（两个分支都在），`#ifdef` 里才有的名字不会报；
 * - 模板对账是正则近似：字符串字面量里的空格片段（`'a b'` 的 `b`）、模板字符串（`cv-${x}` 的 `cv`）
 *   会算成未绑定，靠三棵树做差抵消，新增的要看一眼原文；
 * - .uvue 的 import 统一解析到 utssdk/interface.uts，只在某端平台文件里导出的成员会报 2305（同样靠做差抵消）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');

function parseArgs(argv) {
  const out = { verbose: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--verbose') out.verbose = true;
    else if (argv[i] === '--pre' || argv[i] === '--main') out[argv[i].slice(2)] = argv[++i];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.pre || !args.main) {
  console.error('用法：node scripts/vapor/merge-ref-check.mjs --pre <合并前蒸汽 tip> --main <主线 tip> [--verbose]');
  process.exit(2);
}

function loadTs() {
  const candidates = [
    process.env.NUWAX_TS_LIB,
    '/Applications/HBuilderX.app/Contents/HBuilderX/plugins/compile-typescript/node_modules/typescript',
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      return createRequire(import.meta.url)(path.join(dir, 'lib/typescript.js'));
    } catch (_e) { /* 下一个 */ }
  }
  try {
    return createRequire(import.meta.url)('typescript');
  } catch (_e) {
    console.error('找不到 TypeScript：请装到工程依赖，或用 NUWAX_TS_LIB 指向含 lib/typescript.js 的目录');
    process.exit(2);
  }
}

const ts = loadTs();
const EXCLUDED = new Set(['node_modules', 'unpackage', 'backups', '.pnpm-store', 'docs', 'native', 'nativeResources',
  '.git', 'harmony-configs', 'uniCloud-alipay', 'tests', 'scripts']);
const EXTS = new Set(['.uts', '.uvue', '.ts']);
const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/g;
const TEMPLATE_RE = /<template\b[^>]*>([\s\S]*)<\/template>/;
const DIAG_CODES = new Set([2304, 2552, 2305, 2307, 2724]);

/** git ref → 临时目录（只导出参与解析的目录）。 */
function exportTree(ref) {
  const top = execFileSync('git', ['ls-tree', '--name-only', ref], { cwd: REPO_ROOT, encoding: 'utf-8' })
    .split('\n').map((s) => s.trim()).filter((s) => s.length > 0 && !EXCLUDED.has(s));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `merge-ref-${ref.replace(/[^\w.-]/g, '_')}-`));
  execFileSync('sh', ['-c', 'git archive "$1" "${@:2}" | tar -x -C "$0"', dir, ref, ...top], { cwd: REPO_ROOT });
  return dir;
}

function walk(root, dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (!EXCLUDED.has(ent.name)) walk(root, path.join(dir, ent.name), out);
    } else if (EXTS.has(path.extname(ent.name))) {
      out.push(path.join(dir, ent.name));
    }
  }
  return out;
}

const virtualName = (file) => (file.endsWith('.uvue') || file.endsWith('.uts') ? `${file}.ts` : file);

/** 把一棵树读成「虚拟 .ts 路径 → 脚本文本」；.uvue 取 script 块、模板另存。 */
function loadTree(treeRoot) {
  const root = fs.realpathSync(treeRoot);
  const files = walk(root, root, []);
  const vmap = new Set(files.map(virtualName));
  const sources = new Map();
  const templates = new Map();
  for (const file of files) {
    const ext = path.extname(file);
    if (ext !== '.uts' && ext !== '.uvue') continue;
    const raw = fs.readFileSync(file, 'utf-8');
    const dir = path.dirname(file);
    // import 的目标统一改成虚拟 .ts 名：带扩展名的直接加 .ts；不带扩展名的按工程内实际文件补
    const mapSpec = (spec) => {
      if (/\.(uvue|uts)$/.test(spec)) return `${spec}.ts`;
      if (spec.startsWith('@/') || spec.startsWith('.')) {
        const base = spec.startsWith('@/') ? path.join(root, spec.slice(2)) : path.resolve(dir, spec);
        for (const cand of ['.uts.ts', '.ts', '/index.uts.ts', '/index.ts', '/utssdk/interface.uts.ts', '/utssdk/interface.ts']) {
          if (vmap.has(base + cand)) return spec + cand;
        }
      }
      return spec;
    };
    let text = raw;
    if (ext === '.uvue') {
      SCRIPT_RE.lastIndex = 0;
      const blocks = [];
      let m;
      while ((m = SCRIPT_RE.exec(raw))) blocks.push(m[2]);
      text = blocks.join('\n;\n');
      const tpl = TEMPLATE_RE.exec(raw);
      templates.set(virtualName(file), tpl ? tpl[1] : '');
    }
    text = text.replace(/(from\s*|import\s*\(\s*|import\s+)(["'])([^"']+)(["'])/g,
      (m0, kw, q, spec, q2) => `${kw}${q}${mapSpec(spec)}${q2}`);
    // <script setup> 没有默认导出，组件被默认 import 时补一个空壳
    if (ext === '.uvue' && !/\bexport\s+default\b/.test(text)) text += '\n;export default {};\n';
    sources.set(virtualName(file), text);
  }
  return { root, sources, templates };
}

function scriptDiagnostics(tree) {
  const options = {
    noEmit: true, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true, allowNonTsExtensions: true,
    strict: false, noImplicitAny: false, types: [], lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'],
    baseUrl: tree.root, paths: { '@/*': [path.join(tree.root, '*')] }, allowJs: false,
  };
  const host = ts.createCompilerHost(options);
  const fsReadFile = host.readFile.bind(host);
  const fsFileExists = host.fileExists.bind(host);
  const key = (p) => path.resolve(p);
  host.getSourceFile = (fileName, languageVersion) => {
    const text = tree.sources.get(key(fileName));
    return text == null ? undefined : ts.createSourceFile(fileName, text, languageVersion, true);
  };
  host.readFile = (p) => (tree.sources.has(key(p)) ? tree.sources.get(key(p)) : fsReadFile(p));
  host.fileExists = (p) => tree.sources.has(key(p)) || fsFileExists(p);
  const program = ts.createProgram([...tree.sources.keys()], options, host);
  const out = new Set();
  for (const d of ts.getPreEmitDiagnostics(program)) {
    if (!DIAG_CODES.has(d.code)) continue;
    const file = d.file ? d.file.fileName : '(global)';
    const rel = path.relative(tree.root, key(file));
    const msg = ts.flattenDiagnosticMessageText(d.messageText, '\n').split(tree.root).join('<root>');
    out.add(`${rel}|${d.code}|${msg}`);
  }
  return out;
}

// ===== 模板标识符对账 =====
const GLOBAL_NAMES = new Set(('true false null undefined typeof instanceof in of new return void this Math JSON Date Object Array String Number Boolean RegExp Error ' +
  'Promise Map Set console parseInt parseFloat isNaN isFinite setTimeout clearTimeout setInterval clearInterval encodeURIComponent decodeURIComponent ' +
  'uni getCurrentPages getApp UTSJSONObject UTSAndroid UTSiOS Int Float Double Long defineProps defineEmits defineExpose defineOptions withDefaults ' +
  'uniElement $event event $slots $emit $refs requestAnimationFrame cancelAnimationFrame ' +
  // uni-app x 编译器自动引入的 Vue API（script 里不 import 也能用）
  'ref computed reactive watch watchEffect nextTick onMounted onUnmounted onBeforeMount onBeforeUnmount getCurrentInstance shallowRef toRef triggerRef').split(/\s+/));
const JS_WORDS = new Set(('let const var function class if else for while switch case break continue default delete do throw try catch finally yield await async static ' +
  'enum implements interface extends type as keyof readonly infer is asserts declare namespace import export from').split(/\s+/));

function bindingNames(name, out) {
  if (ts.isIdentifier(name)) out.add(name.text);
  else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    for (const el of name.elements) if (ts.isBindingElement(el)) bindingNames(el.name, out);
  }
}

function setupBindings(script) {
  const names = new Set();
  const sf = ts.createSourceFile('x.ts', script, ts.ScriptTarget.ESNext, true);
  const collectProps = (node) => {
    let call = node;
    while (call && !ts.isCallExpression(call)) call = call.expression;
    if (!call || !ts.isIdentifier(call.expression) || call.expression.text !== 'defineProps') return;
    if (call.typeArguments && call.typeArguments[0]) {
      const visit = (n) => {
        if (ts.isTypeLiteralNode(n)) for (const mem of n.members) if (mem.name && ts.isIdentifier(mem.name)) names.add(mem.name.text);
        ts.forEachChild(n, visit);
      };
      visit(call.typeArguments[0]);
    }
    if (call.arguments && call.arguments[0] && ts.isObjectLiteralExpression(call.arguments[0])) {
      for (const prop of call.arguments[0].properties) if (prop.name && ts.isIdentifier(prop.name)) names.add(prop.name.text);
    }
  };
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      const c = stmt.importClause;
      if (c.name) names.add(c.name.text);
      if (c.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) names.add(c.namedBindings.name.text);
        else for (const el of c.namedBindings.elements) names.add(el.name.text);
      }
    } else if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        bindingNames(d.name, names);
        // const props = withDefaults(defineProps<…>(), …)：props 在模板里直接可用
        if (d.initializer) {
          const visit = (n) => {
            if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'defineProps') collectProps(n);
            ts.forEachChild(n, visit);
          };
          visit(d.initializer);
        }
      }
    } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) || ts.isEnumDeclaration(stmt) || ts.isModuleDeclaration(stmt)) && stmt.name && ts.isIdentifier(stmt.name)) {
      names.add(stmt.name.text);
    } else if (ts.isExpressionStatement(stmt)) collectProps(stmt.expression);
  }
  return names;
}

function templateIdentifiers(tpl) {
  const text = tpl.replace(/<!--[\s\S]*?-->/g, '');
  const exprs = [];
  for (const m of text.matchAll(/\{\{([\s\S]*?)\}\}/g)) exprs.push(m[1]);
  for (const m of text.matchAll(/\s(?:[:@#]|v-)[\w:.\-[\]]*\s*=\s*"([^"]*)"/g)) exprs.push(m[1]);
  const aliases = new Set();
  for (const m of text.matchAll(/\sv-for\s*=\s*"([^"]*)"/g)) {
    const left = m[1].replace(/\(?\s*([\s\S]*?)\s*\)?\s+(?:in|of)\s+[\s\S]*$/, '$1');
    for (const a of left.split(',')) if (a.trim()) aliases.add(a.trim());
  }
  for (const m of text.matchAll(/\s(?:#|v-slot:|v-slot=|slot-scope=)[\w-]*\s*=?\s*"([^"]*)"/g)) {
    for (const t of m[1].match(/[A-Za-z_$][\w$]*/g) || []) aliases.add(t);
  }
  const out = new Set();
  for (const expr of exprs) {
    const noArrow = expr.replace(/\(([^()]*)\)\s*=>/g, '(()=>').replace(/(?:^|[^.\w$])([A-Za-z_$][\w$]*)\s*=>/g, '$1 ()=>');
    const arrowParams = new Set();
    for (const m of expr.matchAll(/\(([^()]*)\)\s*=>/g)) for (const t of m[1].match(/[A-Za-z_$][\w$]*/g) || []) arrowParams.add(t);
    for (const m of expr.matchAll(/(?:^|[^.\w$])([A-Za-z_$][\w$]*)\s*=>/g)) arrowParams.add(m[1]);
    let depth = 0;
    for (let i = 0; i < noArrow.length; i++) {
      const ch = noArrow[i];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      const tok = /^[A-Za-z_$][\w$]*/.exec(noArrow.slice(i));
      if (!tok) continue;
      const word = tok[0];
      const prev = noArrow[i - 1] || ' ';
      const rest = noArrow.slice(i + word.length);
      i += word.length - 1;
      if (prev === '.' || prev === "'" || prev === '"') continue;
      if (depth > 0 && /^\s*:/.test(rest) && !/^\s*\?/.test(rest)) continue; // 对象字面量键
      if (GLOBAL_NAMES.has(word) || JS_WORDS.has(word) || aliases.has(word) || arrowParams.has(word)) continue;
      out.add(word);
    }
  }
  return out;
}

function templateDiagnostics(tree) {
  const out = new Set();
  for (const [vf, tpl] of tree.templates) {
    const used = templateIdentifiers(tpl);
    if (!used.size) continue;
    const bindings = setupBindings(tree.sources.get(vf) || '');
    const rel = path.relative(tree.root, vf).replace(/\.ts$/, '');
    for (const id of used) if (!bindings.has(id)) out.add(`${rel}|T|${id}`);
  }
  return out;
}

const isNoise = (k) => {
  const [_file, code, msg] = k.split('|');
  const name = (/'([^']+)'/).exec(msg);
  if (code === '2304') return !name || GLOBAL_NAMES.has(name[1]);
  if (code === '2307') return !name || !name[1].startsWith('@/') || name[1].includes('/utssdk/');
  return false;
};
const minus = (a, b) => [...a].filter((k) => !b.has(k) && !isNoise(k));

function report(title, list, limit = 12) {
  console.log(`\n## ${title}：${list.length} 条`);
  const byFile = new Map();
  for (const k of list) {
    const [f, ...rest] = k.split('|');
    if (!byFile.has(f)) byFile.set(f, []);
    byFile.get(f).push(rest.join(' ').slice(0, 150));
  }
  for (const [f, items] of [...byFile].sort()) {
    console.log(`- ${f}`);
    for (const it of items.slice(0, limit)) console.log(`    ${it}`);
    if (items.length > limit) console.log(`    …另 ${items.length - limit} 条`);
  }
}

const started = Date.now();
const preDir = exportTree(args.pre);
const mainDir = exportTree(args.main);
let exitCode = 0;
try {
  const trees = { cur: loadTree(REPO_ROOT), pre: loadTree(preDir), main: loadTree(mainDir) };
  const sd = {};
  const td = {};
  for (const k of Object.keys(trees)) {
    sd[k] = scriptDiagnostics(trees[k]);
    td[k] = templateDiagnostics(trees[k]);
  }
  console.log(`TypeScript ${ts.version}；源文件：合并结果 ${trees.cur.sources.size} / 合并前蒸汽 ${trees.pre.sources.size} / 主线 ${trees.main.sources.size}（${((Date.now() - started) / 1000).toFixed(0)}s）`);
  const brokenScript = minus(minus(sd.cur, sd.pre), sd.main);
  const brokenTemplate = minus(minus(td.cur, td.pre), td.main);
  report('script：合并新增的断引用', brokenScript);
  report('template：合并新增的未绑定标识符', brokenTemplate);
  if (args.verbose) {
    report('（参考）script：合并结果相对主线的差异', minus(sd.cur, sd.main), 6);
    report('（参考）template：合并结果相对主线的差异', minus(td.cur, td.main), 6);
  }
  console.log(`\n结论：合并新增断引用 script ${brokenScript.length} 条、template ${brokenTemplate.length} 条`);
  exitCode = brokenScript.length || brokenTemplate.length ? 1 : 0;
} finally {
  fs.rmSync(preDir, { recursive: true, force: true });
  fs.rmSync(mainDir, { recursive: true, force: true });
}
process.exit(exitCode);
