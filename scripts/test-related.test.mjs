import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { changedFromGit, planRelated } from './test-related.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function fixture() {
  const directory = mkdtempSync(path.join(tmpdir(), 'nuwax-related-'));
  const put = (name, text) => {
    const file = path.join(directory, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  return { directory, put, clean: () => rmSync(directory, { recursive: true, force: true }) };
}

test('识别直接读取、相对 URL 和测试辅助模块中的文件引用', () => {
  const f = fixture();
  try {
    f.put('tests/im/loader.ts', 'export const load = () => "pages/message/chat.uvue";');
    f.put('tests/im/media.test.ts', 'import {load} from "./loader"; const s = readFileSync("utils/media.uts", "utf8");');
    f.put('tests/im/url.test.ts', 'const s = readFileSync(new URL("../../utils/media.uts", import.meta.url), "utf8");');
    f.put('tests/unrelated.test.ts', 'test("other", () => {});');
    let plan = planRelated(f.directory, ['utils/media.uts']);
    assert.deepEqual(plan.dynamicTests, ['tests/im/media.test.ts', 'tests/im/url.test.ts']);
    assert.deepEqual(plan.conservativeTests, []);
    plan = planRelated(f.directory, ['pages/message/chat.uvue']);
    assert.deepEqual(plan.dynamicTests, ['tests/im/media.test.ts']);
  } finally { f.clean(); }
});

test('无法确定的文件读取或子进程，及其测试引用方保守纳入', () => {
  const f = fixture();
  try {
    f.put('tests/helper.ts', 'export function read(path) { return readFileSync(path, "utf8"); }');
    f.put('tests/caller.test.ts', 'import {read} from "./helper"; test("a", () => read("somewhere"));');
    f.put('tests/process.test.ts', 'test("b", () => spawnSync("node", ["script.js"]));');
    f.put('tests/direct.test.ts', 'test("c", () => readFileSync("src/example.uts", "utf8"));');
    f.put('tests/url-dynamic.test.ts', 'test("d", () => readFileSync(new URL("example.uts", base), "utf8"));');
    const plan = planRelated(f.directory, ['src/other.uts']);
    assert.deepEqual(plan.dynamicTests, []);
    assert.deepEqual(plan.conservativeTests, ['tests/caller.test.ts', 'tests/process.test.ts', 'tests/url-dynamic.test.ts']);
    const direct = planRelated(f.directory, ['src/example.uts']);
    assert.deepEqual(direct.dynamicTests, ['tests/direct.test.ts']);
  } finally { f.clean(); }
});

test('共享 UTS 加载器按调用点选测，动态参数与额外未知读取仍保守纳入', () => {
  const f = fixture();
  try {
    const loader = 'export function loadUtsClass(path) { return readFileSync(path, "utf8"); }';
    f.put('tests/im/runtimeHarness.ts', loader);
    f.put('tests/im/a.test.ts', 'import {loadUtsClass as load} from "./runtimeHarness"; load("utils/a.uts");');
    f.put('tests/im/b.test.ts', 'const {loadUtsClass} = await import("./runtimeHarness"); loadUtsClass(input);');
    const plan = planRelated(f.directory, ['utils/b.uts']);
    assert.deepEqual(plan.conservativeTests, ['tests/im/b.test.ts']);
    assert.deepEqual(planRelated(f.directory, ['utils/a.uts']).dynamicTests, ['tests/im/a.test.ts']);
    f.put('tests/im/runtimeHarness.ts', loader + ' readFileSync(otherFile);');
    assert.deepEqual(planRelated(f.directory, ['utils/b.uts']).conservativeTests, ['tests/im/a.test.ts', 'tests/im/b.test.ts']);
  } finally { f.clean(); }
});

test('子进程声明命中文件和目录，临时文件只豁免单次读取，未知或失效输入仍保守纳入', () => {
  const f = fixture();
  try {
    f.put('scripts/build/tool.py', '');
    f.put('manifest.json', '{}');
    const script = 'execFileSync(/* @test-inputs scripts/build manifest.json */ "python3", args);';
    const read = 'readFileSync(/* @fixture */ tmpFile);';
    f.put('tests/build.test.ts', script + read);
    f.put('tests/extra.test.ts', read + 'readFileSync(userFile);');
    f.put('tests/stale.test.ts', 'spawnSync(/* @test-inputs scripts/missing */ cmd);');
    f.put('tests/unknown.test.ts', 'execFileSync(/* @fixture */ cmd);');
    const plan = file => planRelated(f.directory, [file]);
    assert.deepEqual(plan('pages/a.uvue').conservativeTests, ['tests/extra.test.ts', 'tests/stale.test.ts', 'tests/unknown.test.ts']);
    for (const file of ['scripts/build/tool.py', 'manifest.json']) {
      assert.deepEqual(plan(file).dynamicTests, ['tests/build.test.ts']);
    }
  } finally { f.clean(); }
});

test('仅独立测试可直跑，存在引用或混合源码变更时保留依赖图', () => {
  const f = fixture();
  try {
    const file = 'tests/im/a.test.ts';
    f.put(file, 'test("a", () => {});');
    assert.ok(planRelated(f.directory, [file, 'docs/guide.md']).direct);
    assert.ok(!planRelated(f.directory, [file, 'utils/a.uts']).direct);
    f.put('tests/im/b.test.ts', 'import "./a.test";');
    assert.ok(!planRelated(f.directory, [file]).direct);
  } finally { f.clean(); }
});

test('仅一般文档跳过选测，隐私文档属于实际构建输入', () => {
  const f = fixture();
  try {
    assert.deepEqual(planRelated(f.directory, ['AGENTS.md', 'docs/engineering/guide.md']).relevantFiles, []);
    assert.deepEqual(planRelated(f.directory, ['docs/legal/privacy-source-v2.9.md']).relevantFiles, ['docs/legal/privacy-source-v2.9.md']);
    assert.throws(() => planRelated(f.directory, ['../outside.uts']), /路径不在仓库内/);
  } finally { f.clean(); }
});

test('Git 变更包括暂存、未暂存、未跟踪以及重命名前后路径', () => {
  const f = fixture();
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: f.directory, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  try {
    git('init', '-q');
    f.put('old.uts', 'old');
    f.put('changed.uts', 'original');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
    git('mv', 'old.uts', 'new.uts');
    f.put('changed.uts', 'modified');
    f.put('untracked.uts', 'new');
    assert.deepEqual(changedFromGit(f.directory).sort(), ['changed.uts', 'new.uts', 'old.uts', 'untracked.uts']);
  } finally { f.clean(); }
});

test('Vitest related 可解析原生注解并选中真实静态和动态依赖', () => {
  const report = path.join(mkdtempSync(path.join(tmpdir(), 'nuwax-related-report-')), 'results.json');
  try {
    const source = 'pages/message/components/chat-view-runtime/chat-attachments.uts';
    const dynamicTest = 'tests/im/chatStagedMedia.test.ts';
    const plan = planRelated(root, [source]);
    assert.ok(plan.dynamicTests.includes(dynamicTest));
    assert.ok(!plan.conservativeTests.includes('tests/im/chatPreviewLocalCache.test.ts'));
    const result = spawnSync(process.execPath, [path.join(root, 'node_modules/vitest/vitest.mjs'), 'related',
      'components/conversation-input/conversationInputOptions.uts', source, dynamicTest, '--run', '--reporter=json', `--outputFile=${report}`],
    { cwd: root, encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const data = JSON.parse(readFileSync(report, 'utf8'));
    const files = data.testResults.map(item => path.relative(root, item.name).split(path.sep).join('/'));
    assert.ok(files.includes(dynamicTest), files.join('\n'));
    assert.ok(files.includes('tests/conversation/conversationInputOptions.test.ts'), files.join('\n'));
    assert.equal(data.success, true);
  } finally { rmSync(path.dirname(report), { recursive: true, force: true }); }
});

test('没有相关测试时命令返回非零，普通文档则明确跳过', () => {
  const cli = path.join(root, 'scripts/test-related.mjs');
  const missing = spawnSync(process.execPath, [cli, 'tests/不存在的测试.test.ts'], { cwd: root, encoding: 'utf8', timeout: 30000 });
  assert.equal(missing.status, 2, missing.stderr || missing.stdout);
  assert.match(missing.stderr, /未找到相关测试/);
  const docs = spawnSync(process.execPath, [cli, 'docs/engineering/targeted-validation.md'], { cwd: root, encoding: 'utf8', timeout: 30000 });
  assert.equal(docs.status, 0, docs.stderr);
  assert.match(docs.stdout, /没有需要 Vitest 的变更/);
});
