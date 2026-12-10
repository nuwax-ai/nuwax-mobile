const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyFiles, selectCiScope } = require('./ci-change-scope.cjs');

const file = (filename, status = 'modified', previous_filename) => ({ filename, status, previous_filename });

test('普通文档跳过重检查，法律文档、代码和工作流改动必须检查', () => {
  assert.equal(classifyFiles([file('AGENTS.md'), file('docs/engineering/guide.md')]).run, false);
  for (const name of ['docs/legal/privacy-source-v2.9.md', 'docs/ble/contract.json', 'pages/message/chat.uvue', '.github/workflows/vitest.yml', 'static/help.md']) {
    assert.equal(classifyFiles([file(name)]).run, true, name);
  }
});

test('代码移入文档、缺失旧名、未知或截断列表不允许误跳过', () => {
  assert.equal(classifyFiles([file('docs/a.md', 'renamed', 'src/a.ts')]).run, true);
  assert.equal(classifyFiles([file('docs/a.md', 'renamed')]).run, true);
  assert.equal(classifyFiles([file('docs/a.md', 'renamed', 'docs/b.md')]).run, false);
  assert.equal(classifyFiles([], false).run, true);
  assert.equal(classifyFiles([file('docs/a.md')], true).run, true);
  assert.equal(classifyFiles([{}]).run, true);
});

test('PR 分页文件和 push 比较都按实际变更判断', async () => {
  let listed = 0, compared = 0;
  const github = {
    paginate: async (_fn, args) => { listed++; assert.equal(args.pull_number, 17); return [file('docs/a.md')]; },
    rest: { pulls: { listFiles() {} }, repos: { compareCommitsWithBasehead: async args => {
      compared++; assert.equal(args.basehead, 'abc...def');
      return { data: { total_commits: 1, files: [file('pages/a.uvue')] } };
    } } },
  };
  const context = { repo: { owner: 'o', repo: 'r' }, eventName: 'pull_request', payload: { pull_request: { number: 17 } } };
  assert.equal((await selectCiScope({ github, context })).run, false);
  context.eventName = 'push'; context.payload = { before: 'abc', after: 'def' };
  assert.equal((await selectCiScope({ github, context })).run, true);
  assert.equal(listed, 1); assert.equal(compared, 1);
});

test('API 失败、文件上限、新分支及未知事件均执行完整检查', async () => {
  const context = { repo: { owner: 'o', repo: 'r' }, eventName: 'push', payload: { before: 'abc', after: 'def' } };
  const github = { rest: { repos: { compareCommitsWithBasehead: async () => { throw new Error('network'); } } } };
  assert.equal((await selectCiScope({ github, context })).run, true);
  github.rest.repos.compareCommitsWithBasehead = async () => ({ data: { total_commits: 1, files: Array.from({length: 300}, () => file('docs/a.md')) } });
  assert.equal((await selectCiScope({ github, context })).run, true);
  context.payload.before = '000000';
  assert.equal((await selectCiScope({ github, context })).run, true);
  context.eventName = 'workflow_dispatch';
  assert.equal((await selectCiScope({ github, context })).run, true);
});
