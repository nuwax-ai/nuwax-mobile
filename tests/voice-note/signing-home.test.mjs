import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sourceFingerprint } from '../../scripts/offline-h5/package-files.mjs';

test('本机签名目录默认优先，显式设置仍生效', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'signing-home-test-'));
  try {
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.mkdirSync(path.join(root, '.local-signing'));
    fs.copyFileSync('scripts/local-base-env.sh', path.join(root, 'scripts/local-base-env.sh'));
    const command = 'source scripts/local-base-env.sh >/dev/null 2>&1; printf %s "$NUWAX_SIGNING_HOME"';
    const run = env => spawnSync('bash', ['-c', command], { cwd: root, env: { PATH: process.env.PATH, HOME: root, ...env }, encoding: 'utf8' });
    assert.equal(run({}).stdout, fs.realpathSync(path.join(root, '.local-signing')));
    fs.mkdirSync(path.join(root, 'local-signing'));
    assert.equal(run({}).stdout, fs.realpathSync(path.join(root, 'local-signing')));
    assert.equal(run({ NUWAX_SIGNING_HOME: '/custom/signing' }).stdout, '/custom/signing');
    fs.mkdirSync(path.join(root, 'workspace/nuwax-signing'), { recursive: true });
    fs.rmSync(path.join(root, 'local-signing'), { recursive: true, force: true });
    fs.rmSync(path.join(root, '.local-signing'), { recursive: true, force: true });
    assert.equal(path.basename(run({}).stdout), 'local-signing');
    assert.equal(run({}).stdout.includes(`${path.sep}workspace${path.sep}nuwax-signing`), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('签名目录不影响离线资源指纹', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'signing-h5-test-'));
  try {
    fs.writeFileSync(path.join(root, 'app.js'), 'app');
    const before = sourceFingerprint(root);
    fs.mkdirSync(path.join(root, '.local-signing'));
    fs.writeFileSync(path.join(root, '.local-signing/secret.js'), 'secret');
    fs.mkdirSync(path.join(root, 'local-signing'));
    fs.writeFileSync(path.join(root, 'local-signing/secret.js'), 'secret');
    assert.equal(sourceFingerprint(root), before);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
