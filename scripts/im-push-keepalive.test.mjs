import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';

/**
 * 华为应用市场上架分支（基于 v1.4.2）的静态自检：
 * 保证打包产物里不再出现保活 / 自启动 / 后台拉活组件。
 *
 * 主线（feat-2026.12.10 / main）的同名测试断言这些实现存在；
 * 本分支刻意相反，用于防止后续误把保活代码合回来。
 */

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const exists = path => existsSync(new URL(path, import.meta.url));

const PLUGIN = '../uni_modules/nuwax-push-keepalive/utssdk/app-android/';

test('根清单不声明开机自启权限', () => {
  const manifest = read('../AndroidManifest.xml');
  assert.doesNotMatch(manifest, /<uses-permission[^>]*RECEIVE_BOOT_COMPLETED/);
});

test('插件清单不声明任何保活组件', () => {
  const manifest = read(`${PLUGIN}AndroidManifest.xml`);
  assert.doesNotMatch(manifest, /android:name="com\.nuwax\.pushkeepalive\./);
  assert.doesNotMatch(manifest, /<service|<provider/);
  assert.doesNotMatch(manifest, /BIND_JOB_SERVICE/);
});

test('保活原生实现已删除', () => {
  assert.equal(exists(`${PLUGIN}src/com/nuwax/pushkeepalive`), false, '不应残留 pushkeepalive 包目录');
  assert.equal(exists(`${PLUGIN}src/com/nuwax/pushbridge`), true, '保留的桥接类应位于 pushbridge 包');
  const base = `${PLUGIN}src/com/nuwax/pushbridge/`;
  for (const name of [
    'PushKeepAliveService.kt',
    'PushReviveJobService.kt',
    'PushReviveScheduler.kt',
    'PushBootstrap.kt',
    'PushBootstrapProvider.kt',
  ]) {
    assert.equal(exists(base + name), false, `${name} 不应存在`);
  }
});

test('UTS 入口不启动服务、不排 Job', () => {
  const bridge = read(`${PLUGIN}index.uts`);
  assert.doesNotMatch(bridge, /\.startService|\.startForegroundService/);
  assert.doesNotMatch(bridge, /PushReviveScheduler|JobScheduler/);
  assert.match(bridge, /export function preparePushReceiver/);
  assert.match(bridge, /export function syncNativePushSession/);
  assert.match(bridge, /export function ensurePushKeepAlive\(\): boolean \{\s*return false/);
});

test('业务层不调用保活启动入口', () => {
  assert.doesNotMatch(read('../utils/im/imPushClient.uts'), /ensurePushKeepAliveIfNoVendorChannel/);
  assert.doesNotMatch(read('../App.uvue'), /setPushWatchdogForeground/);
});
