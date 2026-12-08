import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const guardScript = join(repoRoot, '.codex/hooks/protected-branch-guard.mjs');
const configSrc = join(repoRoot, '.codex/protected-branches.json');

function createFixtureRepo(branch = 'feat-2026.12.10') {
  const dir = mkdtempSync(join(tmpdir(), 'pbg-mobile-'));
  const git = args =>
    execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    });
  git(['init', '--initial-branch', branch]);
  mkdirSync(join(dir, '.codex'), { recursive: true });
  copyFileSync(configSrc, join(dir, '.codex/protected-branches.json'));
  writeFileSync(join(dir, 'README.md'), 'hi\n');
  git(['add', '.']);
  git(['commit', '-m', 'init']);
  git(['tag', 'v1.0.0']);
  return { dir, git, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function runPreToolUse(cwd, command, extraEnv = {}) {
  const payload = JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } });
  const env = { ...process.env };
  delete env.NUWAX_ALLOW_PROTECTED_GIT;
  delete env.NUWAX_ALLOW_PROTECTED_PUSH;
  Object.assign(env, extraEnv);
  return spawnSync(process.execPath, [guardScript], { input: payload, encoding: 'utf8', env });
}

function runPrePush(cwd, lines, extraEnv = {}) {
  const env = { ...process.env };
  delete env.NUWAX_ALLOW_PROTECTED_GIT;
  delete env.NUWAX_ALLOW_PROTECTED_PUSH;
  Object.assign(env, extraEnv);
  return spawnSync(process.execPath, [guardScript, '--pre-push', 'origin', 'https://example.com/repo.git'], {
    cwd,
    input: lines,
    encoding: 'utf8',
    env,
  });
}

test('阻断在受保护分支直接 commit、merge 与 push', () => {
  const fx = createFixtureRepo('feat-2026.12.10');
  try {
    assert.equal(runPreToolUse(fx.dir, 'git commit -m "direct"').status, 2);
    assert.equal(runPreToolUse(fx.dir, 'git merge codex/other').status, 2);
    assert.equal(runPreToolUse(fx.dir, 'git push origin').status, 2);
    assert.equal(runPreToolUse(fx.dir, 'git merge --abort').status, 0);
    assert.equal(runPreToolUse(fx.dir, 'git push --dry-run origin feat-2026.12.10').status, 0);
  } finally {
    fx.cleanup();
  }
});

test('工作分支允许常规开发提交与推送，但仍拦截向受保护分支显式推送或删除', () => {
  const fx = createFixtureRepo('feat-2026.12.10');
  try {
    fx.git(['checkout', '-b', 'codex/fix-sample']);
    assert.equal(runPreToolUse(fx.dir, 'git commit -m "fix: push origin main"').status, 0);
    assert.equal(runPreToolUse(fx.dir, 'git push origin codex/fix-sample').status, 0);
    assert.equal(runPreToolUse(fx.dir, 'git push origin HEAD:refs/heads/feat-2026.12.10').status, 2);
    assert.equal(runPreToolUse(fx.dir, 'git push gitlab HEAD:main').status, 2);
    assert.equal(runPreToolUse(fx.dir, 'git push origin :release/nuwa-zhuoda').status, 2);
    assert.equal(runPreToolUse(fx.dir, 'git push origin --delete dev').status, 2);
    assert.equal(runPreToolUse(fx.dir, 'git push origin v1.0.0').status, 0);
    assert.equal(runPreToolUse(fx.dir, 'git push origin refs/tags/v1.0.0').status, 0);
  } finally {
    fx.cleanup();
  }
});

test('禁止 agent 内联环境变量自授权，且硬禁止对受保护分支 force push', () => {
  const fx = createFixtureRepo('feat-2026.12.10');
  try {
    const inlineTry = runPreToolUse(fx.dir, 'NUWAX_ALLOW_PROTECTED_PUSH=1 git push origin feat-2026.12.10');
    assert.equal(inlineTry.status, 2);
    assert.match(inlineTry.stderr, /内联/);

    const forcedWithHostEnv = runPreToolUse(fx.dir, 'git push --force origin feat-2026.12.10', {
      NUWAX_ALLOW_PROTECTED_PUSH: '1',
    });
    assert.equal(forcedWithHostEnv.status, 2);

    const normalWithHostEnv = runPreToolUse(fx.dir, 'git push origin feat-2026.12.10', {
      NUWAX_ALLOW_PROTECTED_PUSH: '1',
    });
    assert.equal(normalWithHostEnv.status, 0);
  } finally {
    fx.cleanup();
  }
});

test('git pre-push 模式拦截受保护分支并放行工作分支与标签', () => {
  const fx = createFixtureRepo('feat-2026.12.10');
  try {
    const sha = 'a'.repeat(40);
    const zero = '0'.repeat(40);
    assert.equal(
      runPrePush(fx.dir, `refs/heads/feat-2026.12.10 ${sha} refs/heads/feat-2026.12.10 ${sha}\n`).status,
      1,
    );
    assert.equal(
      runPrePush(fx.dir, `(delete) ${zero} refs/heads/release/nuwa-basic ${sha}\n`).status,
      1,
    );
    assert.equal(
      runPrePush(fx.dir, `refs/heads/feat-2026.12-batch-2 ${sha} refs/heads/feat-2026.12-batch-2 ${sha}\n`).status,
      0,
    );
    assert.equal(
      runPrePush(fx.dir, `refs/tags/v1.0.0 ${sha} refs/tags/v1.0.0 ${zero}\n`).status,
      0,
    );
    assert.equal(
      runPrePush(fx.dir, `refs/heads/feat-2026.12.10 ${sha} refs/heads/feat-2026.12.10 ${sha}\n`, {
        NUWAX_ALLOW_PROTECTED_PUSH: '1',
      }).status,
      0,
    );
  } finally {
    fx.cleanup();
  }
});
