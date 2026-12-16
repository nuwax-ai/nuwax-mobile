import { test } from 'node:test';
import assert from 'node:assert/strict';
import { iosCloudPackMode, needsOfflineH5 } from '../../vite.config.mjs';

const ios = { UNI_PLATFORM: 'app', UNI_APP_PLATFORM: 'ios', UNI_APP_PACK_TYPE: 'release' };
test('only iOS cloud builds trigger preparation, using the selected signing mode', () => {
  assert.equal(iosCloudPackMode(ios), 'release');
  assert.equal(iosCloudPackMode({ ...ios, UNI_APP_PACK_TYPE: 'debug' }), 'debug');
  assert.equal(iosCloudPackMode({ ...ios, UNI_APP_PLATFORM: 'android' }), null);
  assert.equal(iosCloudPackMode({ ...ios, UNI_PLATFORM: 'h5' }), null);
  assert.equal(iosCloudPackMode({ ...ios, UNI_APP_PACK_TYPE: undefined }), null);
  assert.equal(iosCloudPackMode({ ...ios, UNI_COMPILE_TARGET: 'ext-api' }), null);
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
