import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const latestEntry = resolve(import.meta.dirname, '../../uniCloud-alipay/cloudfunctions/push-send-test/index.js');
const productionEntry = resolve(import.meta.dirname, '../../uniCloud-alipay/cloudfunctions/push-send/index.js');
const backupEntry = resolve(import.meta.dirname, '../../backups/unicloud/push-send/v1.3.7/index.js');
const entries = [backupEntry, latestEntry] as const;
// Golden send arguments/responses captured from merged feat-2026.11 baseline 32882b4 before the local VoIP patch.
const ordinaryFixtures = JSON.parse(readFileSync(new URL('./fixtures/push-send-ordinary.json', import.meta.url), 'utf8'));
// 夹具里的长标题经小米模板补上固定片段后的样子；备份版本没有这段改写。
const templatedFixtureTitle = '标题标题标题标题标题标… 发来一条消息';
const locator = { type: 'voip', convId: '245475557381246976', msgId: '9223372036854775807' };
const senderAvatar = '/api/user/avatar/10001/profile-hash';
/**
 * 小米通知类别 + 模板与荣耀消息分类都是新增的 Android 厂商参数；历史断言只关心
 * 角标/通话渠道是否被误加，所以比对前剥掉 XM / HO，专门的厂商用例单独覆盖。
 */
function stripXiaomi(options: unknown) {
  if (!options || typeof options !== 'object') return options;
  const copy = JSON.parse(JSON.stringify(options));
  if (copy.android && typeof copy.android === 'object') {
    delete copy.android.XM;
    delete copy.android.HO;
    if (!Object.keys(copy.android).length) delete copy.android;
  }
  if (copy.harmony && typeof copy.harmony === 'object' && !Object.keys(copy.harmony).length) delete copy.harmony;
  return Object.keys(copy).length ? copy : undefined;
}

/** 回显里的 xiaomiChannel / honorImportance / 荣耀角标是本次新增；与历史备份对账时剥掉。 */
function stripXiaomiEcho(result: any) {
  const copy = JSON.parse(JSON.stringify(result));
  if (copy?.data?.applied) {
    delete copy.data.applied.xiaomiChannel;
    delete copy.data.applied.honorImportance;
    const androidBadge = copy.data.applied.vendorBadge?.android;
    if (androidBadge && typeof androidBadge === 'object') {
      delete androidBadge.HO;
      if (!Object.keys(androidBadge).length) delete copy.data.applied.vendorBadge.android;
    }
  }
  return copy;
}

// android-xiaomi has a UniPush strategy like vivo, so it is delivered natively and is not listed here.
const notificationOnlyTransports = [
  ['android-oppo-global', 'opg'],
  ['android-meizu', 'mz'],
  ['android-smartisan', 'st'],
  ['android-fcm', 'fcm'],
] as const;

function load(entry = latestEntry, env: Record<string, string> = {}) {
  const send = vi.fn().mockResolvedValue({ errCode: 0, data: { accepted: true } });
  const request = vi.fn().mockResolvedValue({ errCode: 0, data: { accepted: true } });
  const manager = { sendMessage: send, request };
  const database = vi.fn(() => { throw new Error('push delivery should not query a database'); });
  const log = vi.fn();
  const module = { exports: {} as any };
  const source = readFileSync(
    /* @test-inputs uniCloud-alipay/cloudfunctions/push-send-test uniCloud-alipay/cloudfunctions/push-send backups/unicloud/push-send/v1.3.7 */
    entry, 'utf8');
  runInNewContext(source, { filename: entry, exports: module.exports, require: createRequire(entry), Buffer,
    process: { env: { PUSH_SIGN_KEY: 'fixture-only-sign', ...env } },
    uniCloud: { database, getPushManager: () => manager }, console: { log, error() {} } });
  return { send, request, manager, database, log,
    call: (body: any, sign = 'fixture-only-sign', header = 'x-push-sign') => module.exports.main(
      { headers: { [header]: sign }, body: JSON.stringify(body) },
      { SPACEINFO: { spaceId: 'env-00jy6ydc5dxi' } }) };
}

/**
 * 华为透传只够在线投递；App 被杀后靠紧随其后的一条 60 秒通知展示并响铃。
 * 断言这条通知的固定形态并返回它的发送参数。
 */
function huaweiRingNotice(send: ReturnType<typeof load>['send'], cid: string) {
  const args = send.mock.calls.map(([args]: [any]) => args).find((args) => args.push_clientid?.[0] === cid);
  expect(args).toMatchObject({ push_clientid: [cid], force_notification: false, settings: { ttl: 60_000 } });
  expect(args).not.toHaveProperty('callRoute');
  expect(args.payload.delivery).toBe('android-native');
  return args;
}

describe('native call delivery', () => {
  const cid = 'fixture-target-cid';
  const registrationId = 'cb67ff9e-54ee-44ef-a6c0-601fd536cdf5';
  const env = { NUWAX_VOIP_IOS_APNS_ENVIRONMENT: 'development', NUWAX_VOIP_ANDROID_TRANSPORTS: 'android-huawei,android-honor' };
  const makeBody = (expiresAt = Date.now() + 45_000) => ({
    push_clientid: cid, title: 'Nuwax', content: 'call',
    callRoute: { cid, platform: 'ios', transport: 'ios-voip', environment: 'development', registrationId },
    payload: { ...locator, callId: 'same-call', calleeId: 'bob', convType: 1, mediaType: 'audio', expiresAt },
  });

  it('checks each function’s own sending key in the shared space', async () => {
    const test = load(latestEntry, { PUSH_SIGN_KEY: 'test-sign' });
    const production = load(productionEntry, { PUSH_SIGN_KEY: 'production-sign' });
    expect((await test.call({}, 'production-sign')).errCode).toBe(401);
    expect((await production.call({}, 'test-sign')).errCode).toBe(401);
    expect((await test.call({}, 'test-sign')).errCode).toBe(400);
    expect((await test.call({}, 'test-sign', 'X-push-sign')).errCode).toBe(400);
    expect((await test.call({}, 'test-sign', 'undefined')).errCode).toBe(401);
    expect((await production.call({}, 'production-sign')).errCode).toBe(400);
    expect(test.send).not.toHaveBeenCalled();
    expect(production.send).not.toHaveBeenCalled();
  });

  it('sends the real iOS VoIP options to one device and returns only its provider task status', async () => {
    const { call, send } = load(latestEntry, env);
    const body = makeBody();
    send.mockResolvedValueOnce({ errCode: 0, data: { 'task-fixture-123': { [cid]: 'successed_offline', 'other-cid': 'successed_online' } } });
    const result = await call({ ...body, payload: { ...body.payload, token: 'secret' }, badge: 12, options: { ios: { type: 'notify' } } });
    const args = send.mock.calls[0][0];
    expect(args).toMatchObject({ push_clientid: [cid], settings: { ttl: 5000, strategy: { ios: 2 } }, options: { ios: { type: 'voip' } } });
    expect(JSON.parse(args.options.ios.payload)).toEqual({ ...body.payload, routeRegistrationId: registrationId });
    expect(args).not.toHaveProperty('badge');
    expect(result.data).toEqual({ requestId: args.request_id, tasks: [{ taskId: 'task-fixture-123', status: 'successed_offline' }] });
    await call(body);
    expect(send.mock.calls[1][0].request_id).toBe(args.request_id);
    await call({ ...body, callRoute: { ...body.callRoute, registrationId: '2872678e-3315-4a30-b20f-12200b5f74ed' } });
    expect(send.mock.calls[2][0].request_id).not.toBe(args.request_id);
  });

  it('sends Huawei Android transmission followed by one ring notice for a verified route', async () => {
    const transport = 'android-huawei';
    const body = makeBody();
    const invitation = { ...body, payload: { ...body.payload, senderAvatar }, callRoute: { cid, platform: 'android', transport }, settings: { ttl: 2000 }, options: { ios: { type: 'voip' } } };

    const { call, send, request, manager } = load();
    expect((await call(invitation)).errCode).toBe(0);
    expect(huaweiRingNotice(send, cid)).toMatchObject({
      title: 'Nuwax 邀请你通话', content: 'call，点击接听',
      payload: { ...body.payload, delivery: 'android-native', senderAvatar },
    });
    expect(send).toHaveBeenCalledOnce();
    const args = request.mock.calls[0][0];
    expect(args).toMatchObject({
      method: 'POST', module: '/push/single/cid',
      requestData: { audience: { cid: [cid] }, settings: { ttl: 2000, strategy: { hw: 2 } } },
    });
    const transmission = args.requestData.push_message.transmission;
    expect(args.requestData.push_channel).toEqual({ android: { ups: { transmission } } });
    expect(JSON.parse(transmission)).toEqual({ unipush_version: '2.0', payload: { ...body.payload, delivery: 'android-native', senderAvatar } });

    Object.assign(manager, { request: undefined });
    expect(await call(invitation)).toMatchObject({ errCode: 503, errMsg: 'UniPush transmission adapter unavailable' });
    expect(send).toHaveBeenCalledOnce();
  });

  it('sends a capability-gated Android Getui transmission without a vendor strategy', async () => {
    const body = makeBody(Date.now() + 45_000);
    const { call, send, request } = load();
    expect((await call({
      ...body, push_clientid: [cid],
      callRoute: { cid, platform: 'android', transport: 'android-getui' },
    })).errCode).toBe(0);

    expect(request).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    const args = send.mock.calls[0][0];
    expect(args).toMatchObject({
      push_clientid: [cid], force_notification: false,
      payload: { callId: 'same-call', delivery: 'android-native' },
    });
    expect(args.settings.ttl).toBeGreaterThan(5_000);
    expect(args.settings.ttl).toBeLessThanOrEqual(45_000);
    expect(args.settings).not.toHaveProperty('strategy');
  });

  it('rejects malformed HarmonyOS routes and skips expired calls without falling back to a notification', async () => {
    const { call, send, request } = load();
    const { payload, ...body } = makeBody();
    const route = { cid, platform: 'harmonyos', transport: 'harmony-huawei' };
    const invitation = { ...body, callRoute: route, payload: { ...payload, scene: 'call', calleeId: '10002' } };
    expect((await call({ ...invitation, push_clientid: [cid, 'other-cid'] })).errCode).toBe(400);
    expect((await call({ ...invitation, callRoute: { ...route, platform: 'android' } })).errCode).toBe(400);
    expect(await call({ ...invitation, payload: { ...invitation.payload, expiresAt: Date.now() - 1 } }))
      .toEqual({ errCode: 0, data: { skipped: true } });
    expect(request).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['test', latestEntry, true], ['test', latestEntry, false],
    ['production', productionEntry, true], ['production', productionEntry, false],
  ] as const)('sends %s Xiaomi calls through Getui (%s, explicit route: %s)', async (_environment, entry, explicit) => {
    const { call, send, request, manager } = load(entry);
    const { callRoute: _ios, ...body } = makeBody();
    const getClientDetailByCid = vi.fn().mockResolvedValue({ data: { validCids: { [cid]: { brand: 'xm', phone_type: 1, device_token: 'fixture-token' } } } });
    Object.assign(manager, { getClientDetailByCid });
    request.mockResolvedValueOnce({ errCode: 0, data: { 'task-fixture-123': { [cid]: 'successed_online' } } });
    const result = await call({ ...body, type: 'voip', payload: { ...body.payload, scene: 'call', calleeId: '10002' },
      push_clientid: [cid], ...(explicit ? { callRoute: { cid, platform: 'android', transport: 'android-xiaomi' } } : {}) });
    expect(result.errCode).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
    const args = request.mock.calls[0][0];
    expect(args).toMatchObject({ method: 'POST', module: '/push/single/cid',
      requestData: { audience: { cid: [cid] }, settings: { strategy: { default: 3 } } } });
    expect(args.requestData).not.toHaveProperty('push_channel');
    expect(args.requestData.settings.ttl).toBeGreaterThan(5_000);
    expect(args.requestData.settings.ttl).toBeLessThanOrEqual(45_000);
    expect(JSON.parse(args.requestData.push_message.transmission)).toMatchObject({
      unipush_version: '2.0', payload: { ...body.payload, calleeId: '10002', delivery: 'android-native' },
    });
    expect(JSON.stringify(result.data)).toContain('successed_online');
  });

  it.each([
    ['android-honor', 'ho'], ['android-oppo', 'op'], ['android-vivo', 'vv'],
  ].flatMap(([transport, brand]) => [latestEntry, productionEntry].flatMap(entry =>
    [true, false].map(explicit => ({ transport, brand, entry, explicit })))),
  'sends $transport single calls through Getui (entry: $entry, explicit route: $explicit)', async ({ transport, brand, entry, explicit }) => {
    const { call, send, request, manager } = load(entry);
    const { callRoute: _ios, ...body } = makeBody();
    Object.assign(manager, { getClientDetailByCid: vi.fn().mockResolvedValue({
      data: { validCids: { [cid]: { brand, phone_type: 1, device_token: 'fixture-token' } } },
    }) });
    const result = await call({ ...body, type: 'voip', payload: { ...body.payload, scene: 'call', calleeId: '10002' },
      ...(explicit ? { callRoute: { cid, platform: 'android', transport } } : {}) });
    expect(result.errCode).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
    const args = request.mock.calls[0][0];
    expect(args).toMatchObject({ method: 'POST', module: '/push/single/cid',
      requestData: { audience: { cid: [cid] }, settings: { strategy: { default: 3 } } } });
    expect(args.requestData).not.toHaveProperty('push_channel');
    expect(JSON.parse(args.requestData.push_message.transmission).payload).toMatchObject({
      callId: 'same-call', delivery: 'android-native',
    });
  });

  it('rejects a notification-only route for a different target and skips expired invitations', async () => {
    const { call, send, request } = load();
    const callRoute = { cid, platform: 'android', transport: 'android-meizu' };
    expect(await call({ ...makeBody(), push_clientid: [cid, 'other-cid'], callRoute }))
      .toEqual({ errCode: 400, errMsg: 'one matching call device is required' });
    expect(await call({ ...makeBody(Date.now() - 1), callRoute }))
      .toEqual({ errCode: 0, data: { skipped: true } });
    expect(send).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
});

describe('VoIP UniPush notice isolation', () => {
  it('uses the same authentication and never sends expired or malformed invitations', async () => {
    const { call, send } = load();
    const body = { push_clientid: 'fixture-cid', title: 'Nuwax', content: 'call', payload: locator };
    expect((await call(body, 'wrong')).errCode).toBe(401);
    expect((await call({ ...body, payload: { ...locator, expiresAt: 1 } })).data.skipped).toBe(true);
    expect((await call({ ...body, payload: { ...locator, msgId: 123 } })).errCode).toBe(400);
    expect(send).not.toHaveBeenCalled();
    expect((await call({ ...body, options: { ios: { type: 'voip' } } })).errCode).toBe(0);
    const args = send.mock.calls[0][0];
    expect(args).toMatchObject({ payload: locator, settings: { ttl: 60000 } });
    expect(stripXiaomi(args.options)).toEqual({
      ios: { aps: { alert: { title: args.title, body: args.content }, sound: 'nuwax_voip_ring.caf' } },
    });
  });
});

describe('IM invitation scenes', () => {
  const envelope = { push_clientid: ['fixture-cid-1', 'fixture-cid-2'], title: '张三', content: '邀请你通话', type: 'voip' };
  const callPayload = () => ({ ...locator, scene: 'call', convType: 1, callId: 'fixture-call', calleeId: '10002',
    mediaType: 'video', expiresAt: Date.now() + 30_000, senderName: '张三' });
  it('rejects unknown scenes and incomplete calls and skips expired calls before sending', async () => {
    const { call, send } = load();
    const backup = load(backupEntry);
    for (const changes of [{ scene: 'unknown' }, { convType: 2 }, { calleeId: undefined }, { expiresAt: undefined }]) {
      const request = { ...envelope, payload: { ...callPayload(), ...changes } };
      expect((await backup.call(request)).errCode).toBe(0);
      expect((await call(request)).errCode).toBe(400);
    }
    const expired = { ...envelope, payload: { ...callPayload(), expiresAt: Date.now() - 1 } };
    expect((await backup.call(expired)).errCode).toBe(0);
    expect(backup.send).toHaveBeenCalledTimes(5);
    expect((await call(expired)).data.skipped).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('meeting ringing delivery', () => {
  const ringPayload = () => ({ ...locator, scene: 'meeting', convType: 1, inviteId: 'mi-ring', roomName: '123456789',
    title: '周会', mediaType: 'video', senderName: '张三', silent: false, groupCall: true,
    callId: 'mi-ring', calleeId: '10002', expiresAt: Date.now() + 30_000 });
  const envelope = { title: '张三', content: '会议邀请：周会', type: 'voip' };
  const registrationId = 'cb67ff9e-54ee-44ef-a6c0-601fd536cdf5';
  const ringEnv = { NUWAX_VOIP_MEETING_RING: '1' };

  it('rings a meeting through the iOS VoIP route and keeps the incoming-call channel options', async () => {
    const cid = 'fixture-target-cid';
    const { call, send } = load(latestEntry, { ...ringEnv, NUWAX_VOIP_IOS_APNS_ENVIRONMENT: 'development' });
    const result = await call({
      ...envelope, push_clientid: cid, channelId: 'VoipCall',
      callRoute: { cid, platform: 'ios', transport: 'ios-voip', environment: 'development', registrationId },
      payload: { ...ringPayload(), senderAvatar },
    });
    expect(result.errCode).toBe(0);
    const args = send.mock.calls[0][0];
    expect(args.settings).toMatchObject({ ttl: 5000, strategy: { ios: 2 } });
    expect(args.category).toEqual({ harmony: 'VOIP', huawei: 'VOIP' });
    expect(args.options.ios.type).toBe('voip');
    expect(args.options.android).toEqual({ HW: { '/message/android/notification/channel_id': 'nuwax-voip-incoming-v2' } });
    const pushed = JSON.parse(args.options.ios.payload);
    expect(pushed).toMatchObject({ type: 'voip', scene: 'meeting', callId: 'mi-ring', calleeId: '10002',
      inviteId: 'mi-ring', roomName: '123456789', title: '周会', mediaType: 'video', displayName: '张三', senderAvatar });
    expect(pushed.expiresAt).toBeLessThanOrEqual(Date.now() + 61_000);
  });
});

describe('VoIP CID validation without a route lookup', () => {
  const makeCall = (cids: string[], mediaType = 'audio') => ({
    push_clientid: cids, title: '张三', content: '邀请你通话', request_id: 'fixture-batch-request',
    payload: { ...locator, scene: 'call', convType: 1, callId: 'fixture-call', calleeId: '10002',
      mediaType, expiresAt: Date.now() + 30_000, senderName: '张三' },
  });

  it('skips invalid targets and expired calls before invoking UniPush', async () => {
    const { call, send, request, database } = load();
    const body = makeCall(['fixture-target-cid']);
    expect((await call({ ...body, push_clientid: ['invalid cid'] })).errCode).toBe(400);
    expect(await call({ ...body, payload: { ...body.payload, expiresAt: Date.now() - 1 } })).toMatchObject({
      errCode: 0, data: { skipped: true },
    });
    expect(send).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(database).not.toHaveBeenCalled();
  });

  it('reports an explicit native route provider error without falling back to a second notification', async () => {
    const cid = 'fixture-target-cid';
    const { call, send, request, database } = load(latestEntry, { NUWAX_VOIP_ANDROID_TRANSPORTS: 'android-huawei' });
    request.mockResolvedValueOnce({ errCode: 20001 });
    expect((await call({
      ...makeCall([cid]), push_clientid: cid,
      callRoute: { cid, platform: 'android', transport: 'android-huawei' },
    })).errCode).toBe(20001);
    expect(request).toHaveBeenCalledOnce();
    huaweiRingNotice(send, cid);
    expect(send).toHaveBeenCalledOnce();
    expect(database).not.toHaveBeenCalled();
  });
});

describe('automatic vendor route resolution', () => {
  const makeCall = (cid: string) => ({
    push_clientid: cid, title: '张三', content: '邀请你通话',
    payload: { ...locator, scene: 'call', convType: 1, callId: 'auto-route-call', calleeId: '10002',
      mediaType: 'audio', expiresAt: Date.now() + 30_000, senderName: '张三' },
  });
  const withRegistry = (loadable: ReturnType<typeof load>, entries: Record<string, unknown>) => {
    loadable.manager.getClientDetailByCid = vi.fn()
      .mockResolvedValue({ errCode: 0, data: { validCids: entries } });
    return loadable;
  };

  it.each(notificationOnlyTransports)('resolves %s from the registry and delivers one notification', async (transport, brand) => {
    const cid = 'vendor-registry-cid';
    const { call, send, request, log } = withRegistry(load(), {
      [cid]: { device_token: 'vendor-token', brand: brand.toUpperCase(), phone_type: 1 },
    });
    const result = await call(makeCall(cid));
    const [, routeLog] = log.mock.calls.find(([event]) => event === '[push-send] call route auto')!;
    expect(JSON.parse(routeLog)).toMatchObject({ brand, transport });
    expect(result.data.results).toEqual([{ delivery: 'notification', errCode: 0, cids: [cid] }]);
    expect(send).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
  });

  it('routes one Huawei-registered cid through the native transmission channel', async () => {
    const cid = 'huawei-registry-cid';
    const { call, send, request, manager } = withRegistry(load(), {
      [cid]: { device_token: 'vendor-token', brand: 'hw', phone_type: 1 },
    });
    expect((await call(makeCall(cid))).errCode).toBe(0);
    expect(manager.getClientDetailByCid).toHaveBeenCalledWith(cid);
    const [{ requestData }] = request.mock.calls[0];
    expect(requestData.audience.cid).toEqual([cid]);
    expect(requestData.settings).toMatchObject({ strategy: { hw: 2 } });
    expect(JSON.parse(requestData.push_message.transmission).payload).toMatchObject({
      delivery: 'android-native', callId: 'auto-route-call',
    });
    huaweiRingNotice(send, cid);
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([[7, 'hoshw'], ['7', 'HW']])('routes direct calls and audible meeting invitations to Harmony (%s, %s)', async (phoneType, brand) => {
    const cid = 'harmony-registry-cid';
    const { call, send, request } = withRegistry(load(), {
      [cid]: { device_token: 'vendor-token', brand, phone_type: phoneType },
    });
    const body = makeCall(cid);
    const result = await call({ ...body, push_clientid: [cid] });
    expect(result.data.results).toMatchObject([{ cid, transport: 'harmony-huawei', delivery: 'native', errCode: 0 }]);
    expect(request.mock.calls[0][0].requestData.push_channel).toMatchObject({
      harmony: { custom: { HW: { type: 'voip_call' } } },
    });
    expect(send).not.toHaveBeenCalled();

    const meeting = await call({ ...body, payload: { ...body.payload, scene: 'meeting', convType: 2,
      inviteId: 'qa-meeting', roomName: 'qa-room', title: '测试会议', silent: false, groupCall: true } });
    expect(meeting.data.results).toMatchObject([{ cid, transport: 'harmony-huawei', delivery: 'native', errCode: 0 }]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
  });

  it('never blocks delivery when the registry lookup fails', async () => {
    const cid = 'registry-outage-cid';
    const { call, send, request, manager } = load();
    manager.getClientDetailByCid = vi.fn().mockRejectedValue(new Error('registry down'));
    expect((await call(makeCall(cid))).errCode).toBe(0);
    expect(manager.getClientDetailByCid).toHaveBeenCalledWith(cid);
    expect(request).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  });
});

/** 实际发给个推的参数（JSON 深拷贝，剥掉本次新增的 XM），用于与备份版本或夹具逐项对账。 */
function sentArgs({ send }: ReturnType<typeof load>) {
  return send.mock.calls.map(([args]: [any]) => {
    const copy = JSON.parse(JSON.stringify(args));
    const options = stripXiaomi(copy.options);
    if (options === undefined) delete copy.options; else copy.options = options;
    return copy;
  });
}

describe('ordinary production notifications remain compatible', () => {
  it.each(ordinaryFixtures)('matches the rollback backup and expected output: $label', async fixture => {
    for (const entry of entries) {
      const { call, send } = load(entry);
      expect(stripXiaomiEcho(await call(fixture.body))).toEqual(fixture.result);
      const title = entry === latestEntry ? templatedFixtureTitle : fixture.calls[0].title;
      expect(sentArgs({ send })).toEqual(fixture.calls.map((call: any) => ({
        ...call,
        title,
        ...(entry === latestEntry
          ? { settings: { ...call.settings, strategy: { default: 1, xm: 2, ho: 2, op: 2, vv: 2 } } }
          : {}),
      })));
    }
  });
});

describe('Xiaomi notification channel and template', () => {
  const xiaomi = (args: any) => args.options.android.XM;

  it('applies the vendor ordinary IM strategies in test and production', async () => {
    const message = { type: 'im', push_clientid: ['cid-xm', 'cid-other'], title: 'Sender', content: 'Message',
      payload: { type: 'im', convId: '1', convType: 1, msgId: '2' }, settings: { ttl: 60_000 } };
    const test = load(latestEntry);
    const production = load(productionEntry);
    expect((await test.call(message)).errCode).toBe(0);
    expect((await production.call(message)).errCode).toBe(0);
    const args = test.send.mock.calls[0][0];
    expect(args).toMatchObject({ push_clientid: message.push_clientid, force_notification: false,
      settings: { ttl: 60_000, strategy: { default: 1, xm: 2, ho: 2, op: 2, vv: 2 } } });
    expect(xiaomi(args)['/extra.channel_id']).toBe('166613');
    expect(production.send.mock.calls[0][0]).toEqual(args);
  });

  it('uses the call channel with a caller-only template for calls and meeting cards', async () => {
    for (const payload of [
      { ...locator, scene: 'call', convType: 1, callId: 'c1', calleeId: '10002', mediaType: 'audio', expiresAt: Date.now() + 30_000 },
      { ...locator, scene: 'meeting', convType: 2, inviteId: 'mi-1', roomName: '123456789', title: '周会',
        mediaType: 'audio', senderName: '张三', silent: true, groupCall: true },
    ]) {
      const { call, send } = load();
      await call({ push_clientid: 'cid-xm', title: '张三', content: '邀请你通话', type: 'voip', payload });
      expect(send.mock.calls[0][0].settings?.strategy).toBeUndefined();
      expect(xiaomi(send.mock.calls[0][0])).toEqual({
        '/extra.channel_id': '167958',
        '/extra.template_id': 'P29266',
        '/extra.template_param': JSON.stringify({ caller: '张三' }),
      });
    }
  });
});

describe('Honor notification importance', () => {
  const honor = (args: any) => args.options.android.HO;

  it('marks IM messages and call/meeting notices as service-and-communication', async () => {
    for (const body of [
      { push_clientid: 'cid-ho', title: '张三', content: '在吗', type: 'im', payload: { convId: '1', convType: 1, msgId: '2' } },
      { push_clientid: 'cid-ho', title: '张三', content: '邀请你通话', type: 'voip',
        payload: { ...locator, scene: 'call', convType: 1, callId: 'c1', calleeId: '10002', mediaType: 'audio', expiresAt: Date.now() + 30_000 } },
      { push_clientid: 'cid-ho', title: '张三', content: '会议邀请：周会', type: 'voip',
        payload: { ...locator, scene: 'meeting', convType: 2, inviteId: 'mi-1', roomName: '123456789', title: '周会',
          mediaType: 'audio', senderName: '张三', silent: true, groupCall: true } },
      { push_clientid: 'cid-ho', title: '张三', content: '在吗', payload: { convId: '1', convType: 1 }, badge: 3 },
    ]) {
      for (const entry of [productionEntry, latestEntry]) {
        const { call, send } = load(entry);
        expect((await call(body)).errCode).toBe(0);
        expect(honor(send.mock.calls[0][0])['/android/notification/importance']).toBe('NORMAL');
        expect(send.mock.calls[0][0].options.android.XM).toBeDefined();
      }
    }
  });

  it('sets the Honor launcher badge to the absolute unread count and merges with importance', async () => {
    for (const entry of [productionEntry, latestEntry]) {
      const { call, send } = load(entry);
      await call({ push_clientid: 'cid-ho', title: '张三', content: '在吗', type: 'im',
        payload: { convId: '1', convType: 1, msgId: '2' }, badge: 5 });
      expect(honor(send.mock.calls[0][0])).toEqual({
        '/android/notification/importance': 'NORMAL',
        '/android/notification/badge/badgeClass': 'io.dcloud.uniapp.UniAppActivity',
        '/android/notification/badge/setNum': 5,
      });
    }
  });
});
