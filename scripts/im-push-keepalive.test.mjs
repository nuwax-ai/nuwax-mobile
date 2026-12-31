import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const bridge = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/index.uts');
const client = read('../utils/im/imPushClient.uts');
const appManifest = read('../AndroidManifest.xml');
const runtime = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/src/com/nuwax/pushkeepalive/PushRuntime.kt');
const service = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/src/com/nuwax/pushkeepalive/PushKeepAliveService.kt');
const headless = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/src/com/nuwax/pushkeepalive/ImHeadlessPush.kt');
const bootstrap = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/src/com/nuwax/pushkeepalive/PushBootstrap.kt');
const keepaliveConfig = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/config.json');
function evaluate(source, globals) {
  const context = vm.createContext({ console: { log() {}, warn() {} }, ...globals });
  vm.runInContext(stripTypeScriptTypes(source.replace(/^import .*;?$/gm, '').replace(/^export /gm, '')), context);
  return context;
}

test('missing Activity and rejected start remain retryable; only accepted requests return true', () => {
  let activity = null;
  let reject = true;
  let resolved = true;
  const ctx = evaluate(bridge, {
    UTSAndroid: { getUniActivity: () => activity, getAppContext: () => ({}) },
    Intent: class { setClassName() {} },
    PushReviveScheduler: { setForeground() {}, cancel() {} },
  });
  assert.equal(ctx.ensurePushKeepAlive(), false);
  activity = { startService() { if (reject) throw new Error('background restricted'); return resolved ? {} : null; } };
  assert.equal(ctx.ensurePushKeepAlive(), false);
  reject = false; resolved = false;
  assert.equal(ctx.ensurePushKeepAlive(), false);
  resolved = true;
  assert.equal(ctx.ensurePushKeepAlive(), true);
});

test('DCloud receiver stays enabled and its action bridge is installed before Getui initialization', () => {
  assert.doesNotMatch(appManifest, /DCloudUniPush\.UniPushIntentService/);
  assert.doesNotMatch(appManifest, /NuwaxUniPushIntentService/);
  assert.doesNotMatch(runtime, /setComponentEnabledSetting|registerPushIntentService/);
  assert.match(runtime, /PushActionHolder/);
  assert.match(runtime, /getGTCallBack/);
  assert.match(runtime, /setPushAction\(action\)/);
  assert.match(runtime, /ImHeadlessPush\.receive\(app, raw, null\)/);
  assert.ok(bootstrap.indexOf('PushRuntime.installDCloudBridge') < bootstrap.indexOf('initializeGetui'));
  // 个推 SDK 由基座提供，编译期不能直接 import：HBuilderX 的依赖解析只认
  // implementation 坐标，带闭包的 compileOnly 会被包成非法 Gradle 行。
  assert.doesNotMatch(bootstrap, /^import com\.igexin/m);
  assert.match(bootstrap, /private const val GETUI_PUSH_MANAGER = "com\.igexin\.sdk\.PushManager"/);
  assert.match(bootstrap, /getMethod\("initialize", Context::class\.java\)/);
  assert.deepEqual(JSON.parse(keepaliveConfig).dependencies, []);
  assert.match(service, /PushBootstrap\.request\(applicationContext\)/);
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

function clientGate(vendor = 'none') {
  let now = 20_000, attempts = 0, accepted = false;
  const section = client.slice(client.indexOf('let pushKeepAliveRequestedAt'), client.indexOf('/**\n * 绑定推送消息监听'));
  const ctx = evaluate(section, {
    Date: { now: () => now }, Build: { MANUFACTURER: 'fixture', BRAND: 'fixture' },
    classifyOemPushVendor: () => vendor, usesPushKeepAlive,
    ensurePushKeepAlive: () => { attempts++; return accepted; },
  });
  return { run: () => ctx.ensurePushKeepAliveForDevice(), count: () => attempts,
    accept: () => { accepted = true; }, advance: () => { now += 10_001; } };
}

test('a failed start does not latch success and a later foreground can request recovery', () => {
  const gate = clientGate();
  gate.run(); gate.accept(); gate.run();
  assert.equal(gate.count(), 2);
  gate.run(); assert.equal(gate.count(), 2);
  gate.advance(); gate.run(); assert.equal(gate.count(), 3);
});

test('Xiaomi and Honor can start keepalive while the other vendor devices do not', () => {
  for (const vendor of ['xiaomi', 'honor']) {
    const gate = clientGate(vendor);
    gate.run();
    assert.equal(gate.count(), 1, vendor);
  }
  for (const vendor of ['huawei', 'oppo', 'vivo', 'fcm', 'unknown']) {
    const gate = clientGate(vendor);
    gate.run();
    assert.equal(gate.count(), 0, vendor);
  }
});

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
  assert.deepEqual(calls.at(-1), ['7', 'production', true, true, true]);
  ctx.writeImPushEnabled(false);
  assert.deepEqual(calls.at(-1), ['7', 'production', false, true, true]);
  storage.set('token', 'rotated-token');
  assert.equal(ctx.writeImPushEnabled(true), false);
  ctx.bindImPushPreferenceUser('7');
  assert.deepEqual(calls.at(-1), ['7', 'production', false, true, true]);
  vendor = 'xiaomi';
  ctx.bindImPushPreferenceUser('8');
  assert.deepEqual(calls.at(-1), ['8', 'production', true, true, true]);
  ctx.writeImPushEnabled(false);
  assert.deepEqual(calls.at(-1), ['8', 'production', false, true, true]);
  vendor = 'huawei';
  ctx.bindImPushPreferenceUser('9');
  assert.deepEqual(calls.at(-1), ['9', 'production', true, false, false]);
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

test('turning off native delivery persists the gate before stopping the service', () => {
  const order = [];
  const app = { stopService: () => order.push('stop') };
  const ctx = evaluate(bridge, {
    UTSAndroid: { getAppContext: () => app, getUniActivity: () => null },
    Intent: class { setClassName() {} },
    PushDeliverySession: { sync: () => order.push('sync'), clear: () => order.push('clear') },
    PushReviveScheduler: { cancel: () => order.push('cancel') },
  });
  ctx.syncNativePushSession('7', 'production', false, true, true);
  ctx.clearNativePushSession();
  assert.deepEqual(order, ['sync', 'cancel', 'stop', 'clear', 'cancel', 'stop']);
});

test('revive job is declared and gated by the native push session', () => {
  const manifest = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/AndroidManifest.xml');
  const scheduler = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/src/com/nuwax/pushkeepalive/PushReviveScheduler.kt');
  const job = read('../uni_modules/nuwax-push-keepalive/utssdk/app-android/src/com/nuwax/pushkeepalive/PushReviveJobService.kt');
  assert.match(manifest, /com\.nuwax\.pushkeepalive\.PushReviveJobService"\s+android:permission="android\.permission\.BIND_JOB_SERVICE"/);
  assert.match(scheduler, /PushDeliverySession\.isEnabled\(app\)/);
  assert.match(job, /PushDeliverySession\.isEnabled\(app\)/);
  assert.match(job, /PushBootstrap\.request\(app\)/);
  assert.match(job, /PushReviveScheduler\.afterJob\(app\)/);
});
