#!/usr/bin/env node
/**
 * Select tests through Vitest's module graph plus source files read by test
 * harnesses. Unresolvable filesystem/process inputs are included conservatively.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDocumentation } from './ci-change-scope.cjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ioCalls = new Set(['readFileSync', 'readFile', 'readdirSync', 'readdir', 'loadUtsClass', 'spawnSync', 'spawn', 'execFileSync', 'execFile']);
const processCalls = new Set(['spawnSync', 'spawn', 'execFileSync', 'execFile']);

function walk(node, visit, fn) {
  if (typeof node?.type !== 'string') return;
  if (node.type.includes('Function') || node.type.endsWith('Method')) fn = node;
  visit(node, fn);
  for (const [key, value] of Object.entries(node)) {
    if (['loc', 'extra', 'tokens', 'comments', 'leadingComments', 'trailingComments', 'innerComments'].includes(key)) continue;
    if (Array.isArray(value)) value.forEach(child => walk(child, visit, fn));
    else if (value && typeof value === 'object') walk(value, visit, fn);
  }
}

function literal(node) {
  if (node?.type === 'StringLiteral') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked ?? null;
  return null;
}

function staticReadArgument(node) {
  if (literal(node) !== null) return true;
  const base = node?.arguments?.[1];
  return node?.type === 'NewExpression' && node.callee.type === 'Identifier' && node.callee.name === 'URL' &&
    literal(node.arguments[0]) !== null && base?.type === 'MemberExpression' && !base.computed &&
    base.property.name === 'url' && base.object?.type === 'MetaProperty' &&
    base.object.meta.name === 'import' && base.object.property.name === 'meta';
}

// 只认调用左括号与首参之间的声明。新增的未知读取不会被同文件中已有的声明豁免。
function declaredInputs(rootDir, code, call, name) {
  const first = call.arguments[0];
  if (!first) return null;
  const prefix = code.slice(call.callee.end, first.start);
  const hint = prefix.match(/^\s*\(\s*\/\*\s*([^*]+?)\s*\*\/\s*$/)?.[1];
  if (hint === '@fixture' && (name === 'readFileSync' || name === 'readFile')) return [];
  if (!hint?.startsWith('@test-inputs ')) return null;
  const paths = hint.slice('@test-inputs '.length).trim().split(/\s+/);
  // 声明写错、目录移走或文件被删除时保守回退。
  return paths.every(file => !path.isAbsolute(file) && !file.includes('\\') &&
    file.split('/').every(part => part && part !== '.' && part !== '..') &&
    existsSync(path.join(rootDir, file))) ? paths : null;
}

function normalized(rootDir, value) {
  const absolute = path.resolve(rootDir, value);
  const relative = path.relative(rootDir, absolute);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error(`路径不在仓库内：${value}`);
  return relative.split(path.sep).join('/');
}

function testModules(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:ts|mjs|js)$/.test(entry.name))
    .map(entry => path.join(entry.parentPath, entry.name));
}

function resolveHelper(rootDir, importer, specifier) {
  const candidate = specifier.startsWith('@/') ? path.resolve(rootDir, specifier.slice(2)) :
    specifier.startsWith('.') ? path.resolve(path.dirname(importer), specifier) : null;
  if (!candidate) return null;
  const testsDir = path.join(rootDir, 'tests') + path.sep;
  for (const file of [candidate, `${candidate}.ts`, `${candidate}.mjs`, `${candidate}.js`, path.join(candidate, 'index.ts')]) {
    if (file.startsWith(testsDir) && existsSync(file) && statSync(file).isFile() && /\.(?:ts|mjs|js)$/.test(file)) return file;
  }
  return null;
}

function analyzeFile(rootDir, file, cache) {
  if (cache.has(file)) return cache.get(file);
  const code = readFileSync(file, 'utf8');
  const { parsers } = require('prettier/plugins/babel');
  const ast = parsers['babel-ts'].parse(code, { filepath: file });
  const info = { literals: [], helpers: [], uncertain: false };
  cache.set(file, info);
  const runtimeHarness = file === path.join(rootDir, 'tests/im/runtimeHarness.ts');
  const aliases = new Map();
  for (const item of ast.program.body) {
    if (item.type !== 'ImportDeclaration') continue;
    const helper = resolveHelper(rootDir, file, item.source.value);
    if (helper) info.helpers.push(helper);
    for (const specifier of item.specifiers) {
      if (specifier.type === 'ImportSpecifier' && ioCalls.has(specifier.imported.name)) aliases.set(specifier.local.name, specifier.imported.name);
    }
  }
  walk(ast, (node, fn) => {
    const text = literal(node);
    if (typeof text === 'string' && text.length < 1024 && (text.includes('/') || /\.[a-z0-9]+$/i.test(text))) info.literals.push(text);
    if (node.type === 'ImportExpression' || (node.type === 'CallExpression' && node.callee.name === 'require')) {
      const specifier = literal(node.source ?? node.arguments?.[0]);
      const helper = typeof specifier === 'string' ? resolveHelper(rootDir, file, specifier) : null;
      if (helper) info.helpers.push(helper);
    }
    if (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression') return;
    const callee = node.callee;
    const name = callee?.type === 'Identifier' ? (aliases.get(callee.name) || callee.name) :
      callee?.type === 'MemberExpression' && !callee.computed ? callee.property.name : '';
    if (!ioCalls.has(name)) return;
    const input = node.arguments[0];
    // loadUtsClass 本身是已跟踪的读取入口。仅该函数原样透传首参时由调用点判断。
    if (runtimeHarness && name === 'readFileSync' && fn?.id?.name === 'loadUtsClass' &&
        input?.type === 'Identifier' && input.name === fn.params[0]?.name) return;
    if (!processCalls.has(name) && staticReadArgument(input)) return;
    const inputs = declaredInputs(rootDir, code, node, name);
    if (inputs === null) info.uncertain = true;
    else info.literals.push(...inputs);
  });
  return info;
}

function literalMatches(rootDir, importer, value, changed) {
  if (/^(?:https?:|data:|content:|file:)/i.test(value) || value.includes('${') || value.includes('\n')) return false;
  const candidates = value.startsWith('@/') ? [path.resolve(rootDir, value.slice(2))] :
    [path.resolve(rootDir, value), path.resolve(path.dirname(importer), value)];
  return candidates.some(candidate => {
    const relative = path.relative(rootDir, candidate);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false;
    const key = relative.split(path.sep).join('/');
    return changed.has(key);
  });
}

/** Build a conservative supplement to Vitest's static import graph. */
export function planRelated(rootDir, inputPaths) {
  const changedFiles = [...new Set(inputPaths.map(value => normalized(rootDir, value)))];
  const relevant = changedFiles.filter(value => !isDocumentation(value));
  const plan = { changedFiles, relevantFiles: relevant, dynamicTests: [], conservativeTests: [] };
  if (!relevant.length) return plan;
  const modules = testModules(path.join(rootDir, 'tests'));
  const hasSourceChange = relevant.some(value => !/^tests\/.*\.test\.ts$/.test(value));
  if (!hasSourceChange && relevant.every(file => modules.includes(path.join(rootDir, file)))) {
    // 独立测试文件直接运行。若其他测试或夹具可能引用它，仍交给完整依赖图。
    const names = relevant.map(file => path.basename(file, '.ts'));
    const referenced = modules.some(file => {
      const code = readFileSync(file, 'utf8');
      return code.includes('import.meta.glob') || names.some(name => code.includes(name));
    });
    if (!referenced) return { ...plan, direct: true };
  }
  // 在小得多的变更集合上展开父目录，避免对每个字符串常量访问文件系统。
  const sources = new Set(relevant);
  for (const file of relevant) {
    for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) sources.add(dir);
  }
  const cache = new Map();
  const { dynamicTests, conservativeTests } = plan;
  for (const testFile of modules.filter(file => file.endsWith('.test.ts'))) {
    const queue = [testFile], seen = new Set();
    let matches = false, uncertain = false;
    while (queue.length) {
      const current = queue.pop();
      if (seen.has(current)) continue;
      seen.add(current);
      const info = analyzeFile(rootDir, current, cache);
      if (info.literals.some(value => literalMatches(rootDir, current, value, sources))) matches = true;
      if (info.uncertain) uncertain = true;
      queue.push(...info.helpers);
    }
    const relative = normalized(rootDir, testFile);
    if (matches) dynamicTests.push(relative);
    else if (uncertain && hasSourceChange) conservativeTests.push(relative);
  }
  dynamicTests.sort();
  conservativeTests.sort();
  return plan;
}

function gitPaths(rootDir, args) {
  const result = spawnSync('git', args, { cwd: rootDir, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr.trim() || '无法读取 Git 变更');
  return result.stdout.split('\0').filter(Boolean);
}

export function changedFromGit(rootDir) {
  return [...new Set([
    ...gitPaths(rootDir, ['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--']),
    ...gitPaths(rootDir, ['ls-files', '--others', '--exclude-standard', '-z']),
  ])];
}

async function main() {
  const args = process.argv.slice(2).filter(value => value !== '--');
  const planOnly = args.includes('--plan');
  const input = args.filter(value => value !== '--plan');
  if (input.some(value => value.startsWith('-'))) throw new Error('只接受仓库内文件路径；使用 --plan 查看选测计划。');
  const plan = planRelated(root, input.length ? input : changedFromGit(root));
  if (planOnly) { console.log(JSON.stringify(plan, null, 2)); return; }
  if (!plan.relevantFiles.length) { console.log('没有需要 Vitest 的变更；提交前其他质量门仍需执行。'); return; }
  const selected = [...new Set([...plan.relevantFiles, ...plan.dynamicTests, ...plan.conservativeTests])];
  console.log(plan.direct ? `直接运行 ${selected.length} 个独立测试文件。` :
    `变更 ${plan.relevantFiles.length} 项，动态引用命中 ${plan.dynamicTests.length} 个测试，保守加入 ${plan.conservativeTests.length} 个测试，另由 Vitest 检查静态依赖。`);
  const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
  if (!existsSync(vitest)) throw new Error('找不到 Vitest，请先安装项目依赖。');
  let noTests = false, outputTail = '';
  const command = plan.direct ? ['run', ...selected] : ['related', ...selected, '--run'];
  const child = spawn(process.execPath, [vitest, ...command], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
    const text = chunk.toString();
    outputTail = (outputTail + text).slice(-2048);
    if (/No (?:affected )?test files found/i.test(outputTail)) noTests = true;
    (stream === child.stdout ? process.stdout : process.stderr).write(chunk);
  });
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.on('close', (code, signal) => {
    if (signal) { console.error(`测试进程被 ${signal} 终止`); process.exitCode = 1; }
    else if (code !== 0) process.exitCode = code ?? 1;
    else if (noTests) { console.error('未找到相关测试；请人工选择验证范围，不能将其视为测试通过。'); process.exitCode = 2; }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
