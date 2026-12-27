import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it('离线 Android 宿主保留精确和粗略定位权限且不限制系统版本', () => {
  const script = `
import os, runpy, tempfile, xml.etree.ElementTree as ET
from pathlib import Path
with tempfile.TemporaryDirectory() as temp:
 os.environ['ANDROID_ESP_PROJECT'] = temp
 ns = runpy.run_path('scripts/packaging/android/configure_app.py')
 path = Path(temp) / 'app/src/main/AndroidManifest.xml'
 path.parent.mkdir(parents=True)
 path.write_text('<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools"><application /></manifest>')
 ns['configure_location_permissions']()
 ns['configure_location_permissions']()
 root = ET.parse(path).getroot()
 android = '{http://schemas.android.com/apk/res/android}'
 tools = '{http://schemas.android.com/tools}'
 permissions = root.findall('uses-permission')
 assert len(permissions) == 2
 assert {p.get(android+'name') for p in permissions} == {'android.permission.ACCESS_FINE_LOCATION', 'android.permission.ACCESS_COARSE_LOCATION'}
 assert all(p.get(tools+'remove') == 'android:maxSdkVersion' and p.get(android+'maxSdkVersion') is None for p in permissions)
`;
  expect(() => execFileSync(/* @test-inputs scripts/packaging/android/configure_app.py scripts/local_base_paths.py manifest.json */ 'python3', ['-c', script], {
    cwd: resolve(import.meta.dirname, '../..'), env: { ...process.env, DCLOUD_APPKEY: 'fixture' },
  })).not.toThrow();
});

it('云打包插件不会将应用的精确定位权限限制到 Android 11', () => {
  const script = `
import xml.etree.ElementTree as ET
android = '{http://schemas.android.com/apk/res/android}'
path = 'uni_modules/nuwax-esp-provisioning/utssdk/app-android/AndroidManifest.xml'
permissions = ET.parse(path).getroot().findall('uses-permission')
fine = [p for p in permissions if p.get(android+'name') == 'android.permission.ACCESS_FINE_LOCATION']
assert len(fine) == 1 and fine[0].get(android+'maxSdkVersion') is None
`;
  expect(() => execFileSync(/* @test-inputs uni_modules/nuwax-esp-provisioning/utssdk/app-android/AndroidManifest.xml */ 'python3', ['-c', script], {
    cwd: resolve(import.meta.dirname, '../..'),
  })).not.toThrow();
});
