import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('修复带备用查询但首次仍跨用户的 HBuilderX 插件', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hx-secure-folder-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const launcher = join(root, 'Contents/HBuilderX/plugins/launcher');
  mkdirSync(join(launcher, 'out'), { recursive: true });
  writeFileSync(join(launcher, 'package.json'), '{"version":"test"}');
  const oldQuery = '["-s",this.m_Mobile.udid,"shell","pm","list","packages",this.m_App.getPackageName()]';
  const userQuery = '["-s",this.m_Mobile.udid,"shell","pm","list","packages","--user","0",this.m_App.getPackageName()]';
  const plugin = join(launcher, 'out/main.js');
  writeFileSync(plugin, `function query(){const first=${oldQuery};const fallback=${userQuery};}\n`);
  const run = (...args) => execFileSync(process.execPath, [new URL('./patch-hx-launcher-secure-folder.mjs', import.meta.url).pathname, ...args], {
    env: { ...process.env, HX_APP: root }, encoding: 'utf8',
  });

  assert.match(run(), /isAppExist\s+--user 0: 未打/);
  run('--apply');
  const result = readFileSync(plugin, 'utf8');
  assert.ok(!result.includes(oldQuery));
  assert.equal(result.split(userQuery).length - 1, 2);
  assert.match(run('--apply'), /补丁已存在/);
});
