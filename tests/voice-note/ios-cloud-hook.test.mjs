import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCloudCompiler, iosCloudPackMode, iosCloudPrepSteps, needsOfflineH5 } from '../../vite.config.mjs';

const ios = { UNI_PLATFORM: 'app', UNI_APP_PLATFORM: 'ios', UNI_APP_PACK_TYPE: 'release' };
test('云打包在准备签名之前拦截错版编译器，普通运行和子编译不受影响', () => {
  const check = (env) => checkCloudCompiler(process.cwd(), { ...ios, UNI_COMPILER_VERSION: '0.01', ...env });
  assert.throws(() => check({}), /编译器 0.01 与分支锁定的 SDK/);
  assert.throws(() => check({ UNI_APP_PLATFORM: 'android', UNI_APP_PACK_TYPE: 'debug' }), /编译器 0.01/);
  check({ UNI_APP_PACK_TYPE: undefined });
  check({ UNI_COMPILE_TARGET: 'ext-api' });
  check({ UNI_PLATFORM: 'app-harmony' });
});

test('only iOS cloud builds trigger preparation, using the selected signing mode', () => {
  assert.equal(iosCloudPackMode(ios), 'release');
  assert.equal(iosCloudPackMode({ ...ios, UNI_APP_PACK_TYPE: 'debug' }), 'debug');
  assert.equal(iosCloudPackMode({ ...ios, UNI_APP_PLATFORM: 'android' }), null);
  assert.equal(iosCloudPackMode({ ...ios, UNI_PLATFORM: 'h5' }), null);
  assert.equal(iosCloudPackMode({ ...ios, UNI_APP_PACK_TYPE: undefined }), null);
  assert.equal(iosCloudPackMode({ ...ios, UNI_COMPILE_TARGET: 'ext-api' }), null);
});

test('iOS 云打包自动准备分享扩展，并按主 App 签名类型切换扩展模式', () => {
  for (const [mode, shareMode] of [['debug', 'development'], ['release', 'distribution']]) {
    const steps = iosCloudPrepSteps('/repo', mode);
    const share = steps.find(([, args]) => args.some((arg) => arg.endsWith('/scripts/ios-share/prepare_cloud.py')));
    assert.ok(share, mode);
    assert.equal(share[2], '分享扩展签名');
    assert.deepEqual(share[1].slice(-2), ['--mode', shareMode]);
  }
});

test('App 运行和打包自动准备离线资源，H5 子编译不递归', () => {
  for (const platform of ['app', 'app-android', 'app-ios', 'app-harmony']) {
    assert.equal(needsOfflineH5({ UNI_PLATFORM: platform }), true, platform);
  }
  for (const platform of ['h5', 'web', 'mp-weixin', undefined]) {
    assert.equal(needsOfflineH5({ UNI_PLATFORM: platform }), false, String(platform));
  }
  assert.equal(needsOfflineH5({ UNI_PLATFORM: 'app', UNI_COMPILE_TARGET: 'ext-api' }), false);
});
