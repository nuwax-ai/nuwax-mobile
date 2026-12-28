import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('迁移签名目录并保留旧路径，重复运行和目标冲突均安全', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'visible-signing-'));
  const root = path.join(temp, 'mobile');
  const old = path.join(root, '.local-signing');
  const target = path.join(root, 'local-signing');
  try {
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.copyFileSync('scripts/setup-visible-signing.mjs', path.join(root, 'scripts/setup-visible-signing.mjs'));
    fs.mkdirSync(old);
    fs.writeFileSync(path.join(old, 'cert'), 'certificate');
    const run = () => spawnSync(process.execPath, [path.join(root, 'scripts/setup-visible-signing.mjs')], { encoding: 'utf8' });
    assert.equal(run().status, 0);
    assert.equal(fs.readFileSync(path.join(target, 'cert'), 'utf8'), 'certificate');
    assert.equal(fs.readFileSync(path.join(old, 'cert'), 'utf8'), 'certificate');
    assert.equal(run().status, 0);
    fs.unlinkSync(old);
    fs.mkdirSync(old);
    fs.writeFileSync(path.join(old, 'cert'), 'other');
    assert.equal(run().status, 1);
    assert.equal(fs.readFileSync(path.join(old, 'cert'), 'utf8'), 'other');
    assert.equal(fs.readFileSync(path.join(target, 'cert'), 'utf8'), 'certificate');
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('可迁回先前版本放在项目外的签名目录', () => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'visible-signing-')));
  const root = path.join(temp, 'mobile');
  const old = path.join(root, '.local-signing');
  const previous = path.join(temp, 'mobile-signing');
  try {
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.copyFileSync('scripts/setup-visible-signing.mjs', path.join(root, 'scripts/setup-visible-signing.mjs'));
    fs.mkdirSync(previous);
    fs.writeFileSync(path.join(previous, 'cert'), 'certificate');
    fs.symlinkSync(previous, old, 'dir');
    assert.equal(spawnSync(process.execPath, [path.join(root, 'scripts/setup-visible-signing.mjs')]).status, 0);
    assert.equal(fs.readFileSync(path.join(root, 'local-signing/cert'), 'utf8'), 'certificate');
    assert.equal(fs.readFileSync(path.join(old, 'cert'), 'utf8'), 'certificate');
    assert.equal(fs.existsSync(previous), false);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
