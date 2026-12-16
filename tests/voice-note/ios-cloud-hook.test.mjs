import { test } from 'node:test';
import assert from 'node:assert/strict';
import { iosCloudPackMode } from '../../vite.config.mjs';

const ios = { UNI_PLATFORM: 'app', UNI_APP_PLATFORM: 'ios', UNI_APP_PACK_TYPE: 'release' };
test('only iOS cloud builds trigger preparation, using the selected signing mode', () => {
  assert.equal(iosCloudPackMode(ios), 'release');
  assert.equal(iosCloudPackMode({ ...ios, UNI_APP_PACK_TYPE: 'debug' }), 'debug');
  assert.equal(iosCloudPackMode({ ...ios, UNI_APP_PLATFORM: 'android' }), null);
  assert.equal(iosCloudPackMode({ ...ios, UNI_PLATFORM: 'h5' }), null);
  assert.equal(iosCloudPackMode({ ...ios, UNI_APP_PACK_TYPE: undefined }), null);
  assert.equal(iosCloudPackMode({ ...ios, UNI_COMPILE_TARGET: 'ext-api' }), null);
});
