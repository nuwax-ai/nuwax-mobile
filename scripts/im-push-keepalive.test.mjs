import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const bridge = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/index.uts');
const client = read('../utils/im/imPushClient.uts');
const appManifest = read('../AndroidManifest.xml');
const moduleManifest = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/AndroidManifest.xml');
const runtime = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/src/com/nuwax/pushbridge/PushRuntime.kt');
const headless = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/src/com/nuwax/pushbridge/ImHeadlessPush.kt');
const keepaliveConfig = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/config.json');
function evaluate(source, globals) {
  const context = vm.createContext({ console: { log() {}, warn() {} }, ...globals });
  vm.runInContext(stripTypeScriptTypes(source.replace(/^import .*;?$/gm, '').replace(/^export /gm, '')), context);
  return context;
}

test('keepalive entry points are no-ops and never start a service or schedule a job', () => {
  let touched = 0;
  const ctx = evaluate(bridge, {
    UTSAndroid: {
      getUniActivity: () => { touched++; return {}; },
      getAppContext: () => { touched++; return {}; },
    },
  });
  assert.equal(ctx.ensurePushKeepAlive(), false);
  ctx.stopPushKeepAlive();
  ctx.setPushWatchdogForeground(true);
  ctx.setPushWatchdogForeground(false);
  assert.equal(touched, 0, 'keepalive entry points must not touch the Android context');
  assert.equal(bridge.includes('startService('), false);
  assert.equal(bridge.includes('stopService('), false);
  assert.equal(bridge.includes('PushReviveScheduler.'), false);
  assert.equal(client.includes('ensurePushKeepAlive'), false);
  assert.equal(client.includes('pushKeepAliveRequestedAt'), false);
});

test('module manifest declares no keepalive provider or service and root manifest drops boot permission', () => {
  const moduleCode = moduleManifest.replace(/<!--[\s\S]*?-->/g, '');
  const appCode = appManifest.replace(/<!--[\s\S]*?-->/g, '');
  assert.doesNotMatch(moduleCode, /<provider\b|<service\b|BIND_JOB_SERVICE/);
  assert.doesNotMatch(moduleCode, /PushKeepAliveService|PushReviveJobService|PushBootstrapProvider/);
  assert.doesNotMatch(appCode, /RECEIVE_BOOT_COMPLETED/);
});

test('DCloud receiver stays enabled and its action bridge is installed before Getui initialization', () => {
  assert.doesNotMatch(appManifest, /DCloudUniPush\.UniPushIntentService/);
  assert.doesNotMatch(appManifest, /NuwaxUniPushIntentService/);
  assert.doesNotMatch(runtime, /setComponentEnabledSetting|registerPushIntentService/);
  assert.match(runtime, /PushActionHolder/);
  assert.match(runtime, /getGTCallBack/);
  assert.match(runtime, /setPushAction\(action\)/);
  assert.match(runtime, /ImHeadlessPush\.receive\(app, raw, null\)/);
  assert.deepEqual(JSON.parse(keepaliveConfig).dependencies, []);
  const bind = client.slice(client.indexOf('export function bindImPushClient'), client.indexOf('/**\n * 取 cid 并上报'));
  assert.ok(bind.indexOf('preparePushReceiver()') < bind.indexOf('if (pushBound)'));
  assert.ok(bind.indexOf('preparePushReceiver()') < bind.indexOf('registerPushListener()'));
  const cid = client.slice(client.indexOf('export function syncImPushClientId'), client.indexOf('/**\n * 确保拿到推送 cid'));
  assert.ok(cid.indexOf('preparePushReceiver()') < cid.indexOf('uni.getPushClientId'));
});

test('headless delivery treats an uninitialized uni-app Activity as no foreground Activity', () => {
  assert.match(headless, /runCatching \{ UTSAndroid\.getUniActivity\(\) != null \}\.getOrDefault\(false\)/);
  assert.doesNotMatch(headless, /if \(UTSAndroid\.getUniActivity\(\) != null\)/);
});

test('headless delivery applies the payload unread count through DCloud badge helper', () => {
  assert.match(headless, /private const val BADGE_HELPER = "uts\.sdk\.modules\.DCloudUniPush\.BadgeHelper"/);
  assert.match(headless, /invokeMember\(manager, "createNotification", context, message\)\s+applyBadge\(context, envelope, title\)/);
  assert.match(headless, /field\(envelope, "badge"\)\.toIntOrNull\(\)\?\.takeIf \{ it >= 0 \}/);
  assert.match(headless, /invokeMember\(helper, "sendBadgeNumber", context, count, options\)/);
  assert.match(read('../App.uvue'), /setAppIconBadgeSuppressed\(true\)/);
  assert.match(read('../App.uvue'), /setAppIconBadgeSuppressed\(false\);\s+clearAppIconBadge\(\)/);
});

const { usesPushKeepAlive } = evaluate(read('../utils/push/pushBackgroundPolicy.uts'), {});

test('native session starts only after identity binding and follows the account preference', () => {
  const storage = new Map([['token', 'fixture-token'], ['origin', 'https://service.example']]);
  const calls = [];
  let origin = 'https://service.example';
  let vendor = 'none';
  const ctx = evaluate(read('../utils/im/imPushPreference.uts'), {
    ACCESS_TOKEN: 'token', ACCESS_TOKEN_ORIGIN: 'origin', IM_PUSH_PREFERENCES_KEY: 'preferences',
    getApiBaseUrl: () => origin, getImPushEnvironment: () => 'production',
    getImSessionStamp: () => storage.get('token'), UTSJSONObject: class {},
    Build: { MANUFACTURER: 'samsung', BRAND: 'samsung' }, classifyOemPushVendor: () => vendor, usesPushKeepAlive,
    syncNativePushSession: (...args) => calls.push(args), eventBus: { emit() {} },
    // iOS 分支的 import 会被行首 import 清理剥掉，但 #ifdef 注释不参与条件编译，
    // 测试里需要显式提供；与本次 Job 兜底无关（该用例 2026-11-30 起就缺这个 stub）。
    executeVoip: () => {},
    uni: { getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value) },
  });
  assert.equal(ctx.readImPushEnabled(), false);
  assert.equal(calls.length, 0);
  assert.equal(ctx.bindImPushPreferenceUser('7'), true);
  assert.deepEqual(calls.at(-1), ['7', 'production', true, true]);
  ctx.writeImPushEnabled(false);
  assert.deepEqual(calls.at(-1), ['7', 'production', false, true]);
  storage.set('token', 'rotated-token');
  assert.equal(ctx.writeImPushEnabled(true), false);
  ctx.bindImPushPreferenceUser('7');
  assert.deepEqual(calls.at(-1), ['7', 'production', false, true]);
  vendor = 'xiaomi';
  ctx.bindImPushPreferenceUser('8');
  assert.deepEqual(calls.at(-1), ['8', 'production', true, true]);
  ctx.writeImPushEnabled(false);
  assert.deepEqual(calls.at(-1), ['8', 'production', false, true]);
  vendor = 'huawei';
  ctx.bindImPushPreferenceUser('9');
  assert.deepEqual(calls.at(-1), ['9', 'production', true, false]);
  const count = calls.length;
  origin = 'https://another-service.example';
  assert.equal(ctx.bindImPushPreferenceUser('9'), false);
  assert.equal(calls.length, count);
  assert.equal(JSON.stringify(calls).includes('token'), false);
});

test('session invalidation closes native delivery before asynchronous logout listeners run', () => {
  const order = [];
  const ctx = evaluate(read('../utils/im/imSessionScope.uts'), {
    getAuthSessionIdentity: () => 'fixture',
    clearNativePushSession: () => order.push('native cleared'),
    eventBus: { emit: name => order.push(name) },
  });
  const before = ctx.getImSessionStamp();
  ctx.invalidateImSession();
  assert.notEqual(ctx.getImSessionStamp(), before);
  assert.deepEqual(order, ['native cleared', 'im_session_cleared']);
});

test('turning off native delivery persists the gate without touching any service', () => {
  const order = [];
  const ctx = evaluate(bridge, {
    UTSAndroid: { getAppContext: () => ({}) },
    PushDeliverySession: { sync: () => order.push('sync'), clear: () => order.push('clear') },
  });
  ctx.syncNativePushSession('7', 'production', false, true);
  ctx.clearNativePushSession();
  assert.deepEqual(order, ['sync', 'clear']);
});
