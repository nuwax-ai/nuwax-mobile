import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const latestEntry = resolve(import.meta.dirname, '../../uniCloud-alipay/cloudfunctions/push-send-test/index.js');
const productionEntry = resolve(import.meta.dirname, '../../uniCloud-alipay/cloudfunctions/push-send/index.js');
const backupEntry = resolve(import.meta.dirname, '../../backups/unicloud/push-send/v1.3.7/index.js');
const entries = [backupEntry, latestEntry] as const;
const { prepareVoip } = createRequire(latestEntry)('./voip');
// Golden send arguments/responses captured from merged feat-2026.11 baseline 32882b4 before the local VoIP patch.
const ordinaryFixtures = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/push-send-ordinary.json'), 'utf8'));
// 夹具里的长标题经小米模板补上固定片段后的样子；备份版本没有这段改写。
const templatedFixtureTitle = '标题标题标题标题标题标… 发来一条消息';
const now = 1_793_000_000_000;
const locator = { type: 'voip', convId: '245475557381246976', msgId: '9223372036854775807' };
const senderAvatar = '/api/user/avatar/10001/profile-hash';
/**
 * 小米通知类别 + 模板是新增的厂商参数，只走 Android 通知；历史断言只关心
 * 角标/通话渠道是否被误加，所以比对前剥掉 XM，专门的小米用例单独覆盖。
 */
function stripXiaomi(options: unknown) {
  if (!options || typeof options !== 'object') return options;
  const copy = JSON.parse(JSON.stringify(options));
  if (copy.android && typeof copy.android === 'object') {
    delete copy.android.XM;
    if (!Object.keys(copy.android).length) delete copy.android;
  }
  if (copy.harmony && typeof copy.harmony === 'object' && !Object.keys(copy.harmony).length) delete copy.harmony;
  return Object.keys(copy).length ? copy : undefined;
}

/** 回显里的 xiaomiChannel 是本次新增；与历史备份对账时剥掉。 */
function stripXiaomiEcho(result: any) {
  const copy = JSON.parse(JSON.stringify(result));
  if (copy?.data?.applied) delete copy.data.applied.xiaomiChannel;
  return copy;
}

/** 读取本次下发的小米渠道参数。 */
function xiaomiOptions(args: any) { return args?.options?.android?.XM; }

// android-xiaomi has a UniPush strategy like vivo, so it is delivered natively and is not listed here.
const notificationOnlyTransports = [
  ['android-honor', 'ho'],
  ['android-oppo', 'op'],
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
  runInNewContext(readFileSync(entry, 'utf8'), { filename: entry, exports: module.exports, require: createRequire(entry), Buffer,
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

  it('uses each iOS registration from the IM batch and keeps other recipients on their existing routes', async () => {
    const { call, send } = load();
    const nextRegistrationId = '2872678e-3315-4a30-b20f-12200b5f74ed';
    const { callRoute, ...body } = makeBody();
    const iosVoip = {
      [cid]: { registrationId },
      'second-ios': { registrationId: nextRegistrationId },
      'invalid-ios': { registrationId: 'not-a-version' },
      'outside-batch': { registrationId },
    };
    const result = await call({
      ...body, push_clientid: [cid, 'second-ios', 'android-cid', 'invalid-ios', cid],
      payload: { ...body.payload, scene: 'call', calleeId: '1234', iosVoip, senderAvatar },
    });
    expect(result.errCode).toBe(0);
    expect(send).toHaveBeenCalledTimes(3);
    expect(result.data.results.slice(0, 2)).toMatchObject([
      { cid, transport: 'ios-voip' }, { cid: 'second-ios', transport: 'ios-voip' },
    ]);
    for (const [index, expected] of [registrationId, nextRegistrationId].entries()) {
      const args = send.mock.calls[index][0];
      expect(JSON.parse(args.options.ios.payload)).toMatchObject({ routeRegistrationId: expected, calleeId: '1234', senderAvatar });
      expect(args.payload).not.toHaveProperty('iosVoip');
    }
    expect(send.mock.calls[2][0].push_clientid).toEqual(['android-cid', 'invalid-ios']);
    expect(send.mock.calls[2][0].payload.senderAvatar).toBe(senderAvatar);
    expect(send.mock.calls[2][0].payload).not.toHaveProperty('iosVoip');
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

  it('uses the HarmonyOS test marker for push-send-test in the shared space', async () => {
    const { call, send, request } = load();
    const { payload, ...body } = makeBody();
    const invitation = { ...body, push_clientid: [cid],
      callRoute: { cid, platform: 'harmonyos', transport: 'harmony-huawei' },
      payload: { ...payload, scene: 'call', calleeId: '10002', roomName: 'call-same-call', token: 'omitted', senderAvatar },
      options: { ios: { type: 'voip' } }, settings: { ttl: 30000 },
    };
    expect((await call(invitation)).errCode).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
    const args = request.mock.calls[0][0];
    expect(args).toMatchObject({
      method: 'POST', module: '/push/single/cid',
      requestData: { audience: { cid: [cid] }, settings: { ttl: 30000, strategy: { hoshw: 2 } } },
    });
    const channel = args.requestData.push_channel.harmony.custom.HW;
    expect(channel.type).toBe('voip_call');
    expect(args.requestData.push_channel.harmony.options.HW).toEqual({ '/pushOptions/testMessage': true });
    expect(JSON.parse(JSON.parse(channel.payload).extraData)).toEqual({ ...payload, calleeId: '10002', senderAvatar });
    expect(Object.keys(args.requestData.push_channel)).toEqual(['harmony']);
    await call({ ...invitation, push_clientid: cid });
    expect(request.mock.calls[1][0].requestData.request_id).toBe(args.requestData.request_id);
  });

  it('omits the HarmonyOS test marker for push-send in the shared space', async () => {
    const { call, request } = load(productionEntry);
    const { payload, ...body } = makeBody();
    await call({ ...body, push_clientid: [cid],
      callRoute: { cid, platform: 'harmonyos', transport: 'harmony-huawei' },
      payload: { ...payload, scene: 'call', calleeId: '10002', pushEnvironment: 'production' } });
    const channel = request.mock.calls[0][0].requestData.push_channel.harmony;
    expect(channel.options).toBeUndefined();
    expect(Object.keys(channel)).toEqual(['custom']);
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

  it.each(notificationOnlyTransports)('delivers an explicit %s route by notification', async (transport) => {
    const { call, send, request } = load();
    const body = makeBody();
    const callRoute = { cid, platform: 'android', transport };
    expect((await call({ ...body, push_clientid: [cid], callRoute })).errCode).toBe(0);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({ push_clientid: [cid], payload: body.payload });
    expect(send.mock.calls[0][0].payload).not.toHaveProperty('delivery');
    expect(send.mock.calls[0][0].settings).not.toHaveProperty('strategy');
    expect(request).not.toHaveBeenCalled();
  });

  it('delivers an explicit android-xiaomi route natively with the Xiaomi call template', async () => {
    const { call, send, request } = load();
    const body = makeBody();
    const result = await call({ ...body, push_clientid: [cid], callRoute: { cid, platform: 'android', transport: 'android-xiaomi' } });
    expect(result.errCode).toBe(0);
    expect(request).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    const args = send.mock.calls[0][0];
    expect(args).toMatchObject({
      push_clientid: [cid], force_notification: false,
      settings: { ttl: 5000, strategy: { xm: 2 } },
      title: 'Nuwax 邀请你通话', content: 'call，点击接听',
      payload: { ...body.payload, delivery: 'android-native' },
      options: { android: { XM: {
        '/extra.channel_id': '167958', '/extra.template_id': 'P29266',
        '/extra.template_param': JSON.stringify({ caller: 'Nuwax' }),
      } } },
    });
    expect(args).not.toHaveProperty('category');
    expect(result.data).toEqual({ requestId: args.request_id, tasks: [] });
  });

  it('rejects a notification-only route for a different target and skips expired invitations', async () => {
    const { call, send, request } = load();
    const callRoute = { cid, platform: 'android', transport: 'android-honor' };
    expect(await call({ ...makeBody(), push_clientid: [cid, 'other-cid'], callRoute }))
      .toEqual({ errCode: 400, errMsg: 'one matching call device is required' });
    expect(await call({ ...makeBody(Date.now() - 1), callRoute }))
      .toEqual({ errCode: 0, data: { skipped: true } });
    expect(send).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('accepts a scene=call envelope on a verified native route', async () => {
    const { call, send } = load(latestEntry, env);
    const body = makeBody();
    const result = await call({ ...body, type: 'voip', channelId: 'VoipCall',
      payload: { ...body.payload, calleeId: '10002', scene: 'call' } });
    expect(result.errCode).toBe(0);
    const args = send.mock.calls[0][0];
    expect(args.settings.strategy).toEqual({ ios: 2 });
    expect(args.category).toEqual({ harmony: 'VOIP', huawei: 'VOIP' });
    expect(args.options.ios.type).toBe('voip');
    expect(args.options.android.HW['/message/android/notification/channel_id']).toBe('nuwax-voip-incoming-v2');
  });

  it('delivers a caller name in the PushKit payload even if senderName is blank', async () => {
    const { call, send } = load(latestEntry, env);
    const body = makeBody();
    const payload = { ...body.payload, calleeId: '10002', scene: 'call',
      senderName: ' ', callerDisplayName: ' Alice ', displayName: body.payload.callId };
    expect((await call({ ...body, type: 'voip', payload })).errCode).toBe(0);
    const delivered = JSON.parse(send.mock.calls[0][0].options.ios.payload);
    expect(delivered).toMatchObject({ callId: body.payload.callId, displayName: 'Alice' });
  });

  it('fails closed for mixed devices, wrong platform and invalid invites', async () => {
    const { call, send } = load(latestEntry, env);
    const body = makeBody();
    expect((await call(body, 'bad-sign')).errCode).toBe(401);
    expect((await call({ ...body, push_clientid: [cid, 'other'] })).errCode).toBe(400);
    expect((await call({ ...body, callRoute: { ...body.callRoute, platform: 'android' } })).errCode).toBe(400);
    expect((await call({ ...body, payload: { ...body.payload, callId: undefined } })).errCode).toBe(400);
    expect((await call(makeBody(Date.now() + 70_000))).errCode).toBe(400);
    expect((await call(makeBody(Date.now() - 100))).data.skipped).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('VoIP UniPush notice isolation', () => {
  it('keeps locators even when untrusted display/extra data exceeds the payload budget', () => {
    const prepared = prepareVoip({ payload: { ...locator, displayName: '名字'.repeat(2000), accessToken: 'must-not-forward', url: 'must-not-forward' } }, now);
    expect(prepared.payload).toMatchObject(locator);
    expect(prepared.payload.displayName.length).toBe(80);
    expect(prepared.payload).not.toHaveProperty('accessToken');
    expect(prepared.payload).not.toHaveProperty('url');
    expect(JSON.stringify(prepared.payload).length).toBeLessThan(800);
  });
  it('bounds TTL by both the ringing deadline and explicit shorter retention', () => {
    expect(prepareVoip({ payload: locator }, now).settings.ttl).toBe(60_000);
    expect(prepareVoip({ payload: { ...locator, expiresAt: now + 5000 }, settings: { ttl: 2000, strategy: { default: 99 } } }, now).settings).toEqual({ ttl: 2000 });
    expect(prepareVoip({ payload: { ...locator, expiresAt: now - 1 } }, now)).toEqual({ expired: true });
    expect(prepareVoip({ payload: locator, settings: { ttl: 3_600_000 } }, now).settings.ttl).toBe(60_000);
  });
  it('rejects numeric/invalid int64 locators and invalid deadlines', () => {
    for (const convId of [245475557381246976, '9223372036854775808', '../1', '0', '1\n']) {
      expect(prepareVoip({ payload: { ...locator, convId } }, now).error).toBeTruthy();
    }
    expect(prepareVoip({ payload: locator, settings: { ttl: -1 } }, now).error).toBeTruthy();
    expect(prepareVoip({ payload: { ...locator, expiresAt: 'later' } }, now).error).toBeTruthy();
    expect(prepareVoip({ payload: { ...locator, callId: 'call\n' } }, now).error).toBeTruthy();
  });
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
  const meetingFields = { ...locator, scene: 'meeting', convType: 2, inviteId: 'fixture-invite', roomName: '123456789',
    title: '周会', mediaType: 'audio', senderName: '张三', silent: true, groupCall: true, passcode: '1234' };

  it('drops only the avatar when the meeting would otherwise exceed the push budget', async () => {
    const { call, send } = load();
    const payload = { ...meetingFields, title: '会'.repeat(120), senderName: '人'.repeat(120),
      roomName: 'r'.repeat(128), inviteId: 'm'.repeat(128), senderAvatar: 'https://images.example.test/' + 'a'.repeat(210) };
    expect((await call({ ...envelope, payload })).errCode).toBe(0);
    expect(send.mock.calls[0][0].payload).toMatchObject({ type: 'meeting_invite', inviteId: payload.inviteId });
    expect(send.mock.calls[0][0].payload).not.toHaveProperty('senderAvatar');
  });

  it.each(['//images.example.test/avatar', 'https://images.example.test/avatar?token=secret', '/api/f/../private',
    'file:///tmp/avatar', 'https://images.example.test/' + 'a'.repeat(240), 42])('ignores an invalid optional avatar %s', value => {
    const result = prepareVoip({ payload: { ...locator, senderAvatar: value } }, now);
    expect(result.payload).toEqual(locator);
  });

  it('keeps a meeting with an IM envelope on the IM category', async () => {
    const { call, send, database } = load();
    const { scene, ...expected } = meetingFields;
    const request = {
      ...envelope, type: 'im',
      payload: { ...meetingFields, expiresAt: 1, accessToken: 'fixture-extra', senderAvatar },
    };
    const result = await call(request);
    expect(result.errCode).toBe(0);
    const args = send.mock.calls[0][0];
    expect(args.payload).toEqual({ ...expected, type: 'meeting_invite', senderAvatar });
    expect(args.category).toEqual({ harmony: 'IM', huawei: 'IM', vivo: 'IM' });
    expect(args).not.toHaveProperty('settings');
    expect(stripXiaomi(args.options)).toBeUndefined();
    expect(database).not.toHaveBeenCalled();
  });

  it('passes the call deadline and recipient through the ordinary fallback pending a verified route', async () => {
    const { call, send } = load(latestEntry, { NUWAX_VOIP_ANDROID_TRANSPORTS: 'android-huawei' });
    const payload = callPayload();
    expect((await call({ ...envelope, payload })).errCode).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
    const args = send.mock.calls[0][0];
    const { scene, senderName, ...fields } = payload;
    expect(args).toMatchObject({ push_clientid: envelope.push_clientid, payload: { ...fields, displayName: senderName } });
    expect(args.payload).not.toHaveProperty('delivery');
    expect(args.settings).not.toHaveProperty('strategy');
    expect(args.settings.ttl).toBeLessThanOrEqual(30_000);
  });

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

describe('envelope type and scene-driven notification config', () => {
  const envelope = { push_clientid: ['fixture-cid-1', 'fixture-cid-2'], title: '张三', content: '邀请你通话', type: 'voip' };
  const callFields = () => ({ convId: '245475557381246976', msgId: '245475557381246977', scene: 'call', convType: 1,
    callId: 'fixture-call', calleeId: '10002', mediaType: 'audio', roomName: 'im-90001-live', senderName: '张三' });
  const meetingFields = () => ({ convId: '245475557381246976', msgId: '245475557381246977', type: 'voip', scene: 'meeting', convType: 2,
    inviteId: 'mi-fixture', roomName: '123456789', title: '周会', mediaType: 'video', senderName: '张三',
    silent: false, groupCall: false });

  it('backfills payload.type from the envelope type and resolves the sendTime window', async () => {
    const { call, send } = load();
    const sendTime = Date.now() - 5_000;
    const { scene, senderName, ...expected } = callFields();
    const result = await call({ ...envelope, type: 'voip', channelId: 'VoipCall', payload: { ...callFields(), sendTime } });
    expect(result.errCode).toBe(0);
    const args = send.mock.calls[0][0];
    expect(args.payload).toEqual({ ...expected, type: 'voip', displayName: '张三', sendTime, expiresAt: sendTime + 60_000 });
    expect(args.category).toEqual({ harmony: 'VOIP', huawei: 'VOIP', vivo: 'IM' });
    expect(args.options.android.HW['/message/android/notification/channel_id']).toBe('nuwax-voip-incoming-v2');
    expect(args.settings.ttl).toBeLessThanOrEqual(60_000);
  });

  it('merges the incoming-call channel with vendor badge options instead of overwriting them', async () => {
    const { call, send } = load();
    await call({ ...envelope, type: 'voip', channelId: 'VoipCall', badge: 120,
      payload: { ...callFields(), expiresAt: Date.now() + 30_000 } });
    const hardware = send.mock.calls[0][0].options.android.HW;
    expect(hardware).toMatchObject({
      '/message/android/notification/badge/class': 'io.dcloud.uniapp.UniAppActivity',
      '/message/android/notification/badge/set_num': 99,
      '/message/android/notification/channel_id': 'nuwax-voip-incoming-v2',
    });
    expect(send.mock.calls[0][0].options.harmony.HW['/payload/notification/badge']).toEqual({ setNum: 99 });
  });

  it('keeps a meeting with an IM envelope on the IM category', async () => {
    const { call, send } = load();
    await call({ ...envelope, type: 'im', category: { harmony: 'IM', huawei: 'IM' }, payload: meetingFields() });
    const args = send.mock.calls[0][0];
    expect(args.payload.type).toBe('meeting_invite');
    expect(args.category).toEqual({ harmony: 'IM', huawei: 'IM', vivo: 'IM' });
    expect(stripXiaomi(args.options)).toEqual({
      ios: { aps: { alert: { title: args.title, body: args.content }, sound: 'nuwax_voip_ring.caf' } },
    });
  });

  it('adds the vivo IM category for a chat sent without an envelope type', async () => {
    const { call, send } = load();
    const payload = { convId: '123', msgId: '456', convType: 1, type: 'text' };
    await call({ push_clientid: 'fixture-cid', payload, title: '张三', content: '你好', category: { harmony: 'IM', huawei: 'IM' } });
    expect(send.mock.calls[0][0].category).toEqual({ harmony: 'IM', huawei: 'IM', vivo: 'IM' });
  });

  it('leaves ordinary IM message envelopes untouched by the VoIP channel and type fields', async () => {
    const { call, send } = load();
    const payload = { convId: '123', convType: 2, type: 'text' };
    await call({ ...envelope, type: 'message', channelId: 'VoipCall', category: { harmony: 'IM' }, payload });
    const args = send.mock.calls[0][0];
    expect(args.payload).toEqual(payload);
    expect(args.category).toEqual({ harmony: 'IM' });
    expect(stripXiaomi(args.options)).toBeUndefined();
    expect(args).not.toHaveProperty('settings');
  });

  it('forces the VOIP category without adding a call channel when the scene is absent', async () => {
    const { call, send } = load();
    const payload = { convId: '123', convType: 1 };
    await call({ ...envelope, type: 'voip', category: { harmony: 'IM', huawei: 'IM' }, payload });
    const args = send.mock.calls[0][0];
    expect(args.payload).toEqual(payload);
    expect(args.category).toEqual({ harmony: 'VOIP', huawei: 'VOIP' });
    expect(args).not.toHaveProperty('settings');
    expect(stripXiaomi(args.options)).toBeUndefined();
  });

  it('forces the IM category from the envelope type even when the input category is VOIP', async () => {
    const { call, send } = load();
    const payload = { convId: '123', convType: 1 };
    await call({ ...envelope, type: 'im', category: { harmony: 'VOIP', huawei: 'VOIP' }, payload });
    const args = send.mock.calls[0][0];
    expect(args.payload).toEqual(payload);
    expect(args.category).toEqual({ harmony: 'IM', huawei: 'IM', vivo: 'IM' });
    expect(stripXiaomi(args.options)).toBeUndefined();
    expect(args).not.toHaveProperty('settings');
  });

  it('skips a scene=call invitation whose sendTime window has elapsed', async () => {
    const { call, send } = load();
    const result = await call({ ...envelope, type: 'voip', payload: { ...callFields(), sendTime: Date.now() - 61_000 } });
    expect(result.data.skipped).toBe(true);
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

  it.each([latestEntry, productionEntry])('applies the iOS invitation ringtone only to ringing notices (%s)', async (entry) => {
    const { call, send } = load(entry);
    const body = { ...envelope, push_clientid: 'fixture-cid' };
    const payload = ringPayload();
    for (const message of [
      { ...body, payload: { ...locator, callId: 'audio-ring', mediaType: 'audio', expiresAt: payload.expiresAt } },
      { ...body, payload: { ...locator, callId: 'video-ring', mediaType: 'video', expiresAt: payload.expiresAt } },
      { ...body, payload: { ...payload, mediaType: 'audio' } },
      { ...body, payload },
      { ...body, payload: { ...payload, silent: true } },
      { ...body, type: 'im', payload: { type: 'message', convId: '123' } },
    ]) expect((await call(message)).errCode).toBe(0);

    const [audioCall, videoCall, audioMeeting, videoMeeting, silentNotice, chatNotice] = send.mock.calls.map(([args]) => args);
    for (const [notice, mediaType] of [
      [audioCall, 'audio'], [videoCall, 'video'], [audioMeeting, 'audio'], [videoMeeting, 'video'],
    ]) {
      expect(notice.payload.mediaType).toBe(mediaType);
      expect(notice.options.ios).toEqual({
        aps: { alert: { title: notice.title, body: notice.content }, sound: 'nuwax_voip_ring.caf' },
      });
      expect(notice.force_notification).toBe(false);
    }
    expect(silentNotice.options?.ios).toBeUndefined();
    expect(chatNotice.options?.ios).toBeUndefined();
  });

  it('keeps meetings on the ordinary channel while the ringing switch is off', async () => {
    const { call, send } = load();
    await call({ ...envelope, push_clientid: 'fixture-cid', payload: ringPayload() });
    const args = send.mock.calls[0][0];
    expect(args.payload.type).toBe('meeting_invite');
    expect(args.category).toEqual({ harmony: 'VOIP', huawei: 'VOIP' });
    expect(args).not.toHaveProperty('settings');
    expect(stripXiaomi(args.options)).toEqual({
      android: { HW: {
        '/message/android/notification/channel_id': 'nuwax-voip-incoming-v2',
        '/message/android/notification/category': 'VOIP',
      } },
      ios: { aps: { alert: { title: args.title, body: args.content }, sound: 'nuwax_voip_ring.caf' } },
    });
  });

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

  it('rings a meeting from IM registration metadata and preserves silent meetings', async () => {
    const cid = 'fixture-ios';
    const { call, send } = load();
    const payload = { ...ringPayload(), iosVoip: { [cid]: { registrationId } } };
    await call({ ...envelope, push_clientid: [cid], payload });
    expect(send.mock.calls[0][0]).toMatchObject({
      options: { ios: { type: 'voip' } }, payload: { scene: 'meeting', routeRegistrationId: registrationId },
    });
    await call({ ...envelope, push_clientid: [cid], payload: { ...payload, silent: true } });
    expect(send.mock.calls[1][0].payload).toMatchObject({ type: 'meeting_invite', silent: true });
    expect(send.mock.calls[1][0].payload).not.toHaveProperty('iosVoip');
    expect(send.mock.calls[1][0].options?.ios?.type).not.toBe('voip');
  });

  it('rings a meeting through the capability-gated Android Getui route', async () => {
    const cid = 'fixture-samsung';
    const loaded = load(latestEntry, ringEnv);
    loaded.manager.getClientDetailByCid = vi.fn().mockResolvedValue({
      errCode: 0,
      data: { validCids: { [cid]: { device_token: '', brand: 'samsung', phone_type: 1 } } },
    });
    const { call, send, request, manager } = loaded;
    const result = await call({
      ...envelope, push_clientid: [cid],
      payload: { ...ringPayload(), androidGetui: [cid] },
    });

    expect(result.data.results).toMatchObject([
      { cid, delivery: 'native', transport: 'android-getui', errCode: 0 },
    ]);
    expect(manager.getClientDetailByCid).toHaveBeenCalledWith(cid);
    expect(request).not.toHaveBeenCalled();
    const args = send.mock.calls[0][0];
    expect(args.force_notification).toBe(false);
    expect(args.settings.ttl).toBeGreaterThan(5_000);
    expect(args.settings).not.toHaveProperty('strategy');
    expect(args.payload).toMatchObject({
      type: 'voip', scene: 'meeting', callId: 'mi-ring', delivery: 'android-native',
    });
    expect(args.payload).not.toHaveProperty('androidGetui');
  });

  // ★2026-11-30 真机日志：IM 后端离线推送的事件版会议没有 msgId，旧实现按「消息版」
  //   校验直接 400 invalid meeting invitation locator，整条邀请被丢弃（三星只收到过一次
  //   回退通知、之后什么都收不到）。事件版必须按 signal 口径投递。
  const eventPayload = () => {
    const sentAt = Date.now();
    return {
      type: 'voip', scene: 'meeting', convId: '249419461445025792', convType: 1,
      callId: 'mc-event', inviteId: 'mc-event', calleeId: '10002', mediaType: 'audio',
      roomName: 'room-event', title: '周会', senderName: '张三', silent: false, groupCall: false,
      sendTime: sentAt, expiresAt: sentAt + 60_000,
    };
  };

  it('rings a backend event-meeting push that carries no msgId', async () => {
    const cid = 'fixture-samsung';
    const loaded = load(latestEntry, ringEnv);
    loaded.manager.getClientDetailByCid = vi.fn().mockResolvedValue({
      errCode: 0,
      data: { validCids: { [cid]: { device_token: '', brand: 'samsung', phone_type: 1 } } },
    });
    const { call, send } = loaded;
    const result = await call({
      ...envelope, push_clientid: [cid],
      payload: { ...eventPayload(), androidGetui: [cid] },
    });
    expect(result.errCode).toBe(0);
    expect(result.data.results).toMatchObject([
      { cid, delivery: 'native', transport: 'android-getui', errCode: 0 },
    ]);
    const args = send.mock.calls[0][0];
    expect(args.payload).toMatchObject({
      type: 'voip', scene: 'meeting', inviteSource: 'signal', delivery: 'android-native',
      callId: 'mc-event', inviteId: 'mc-event', calleeId: '10002',
      roomName: 'room-event', title: '周会', mediaType: 'audio', pushEnvironment: 'test',
    });
    expect(args.payload).not.toHaveProperty('msgId');
    expect(args.payload).not.toHaveProperty('sendTime');
  });

  it('falls back to a meeting notice when an event invite has no native route', async () => {
    const { call, send } = load(latestEntry, ringEnv);
    const result = await call({ ...envelope, push_clientid: ['fixture-plain'], payload: eventPayload() });
    expect(result.errCode).toBe(0);
    const args = send.mock.calls[0][0];
    expect(args.payload).toMatchObject({
      type: 'meeting_invite', inviteId: 'mc-event', roomName: 'room-event', title: '周会',
      mediaType: 'audio', silent: false, groupCall: false,
    });
    expect(args.payload).not.toHaveProperty('msgId');
  });

  it('clamps a long meeting deadline to the 60 second ringing window', async () => {
    const { call, send } = load(latestEntry, { ...ringEnv, NUWAX_VOIP_IOS_APNS_ENVIRONMENT: 'development' });
    const cid = 'fixture-target-cid';
    await call({
      ...envelope, push_clientid: cid,
      callRoute: { cid, platform: 'ios', transport: 'ios-voip', environment: 'development', registrationId },
      payload: { ...ringPayload(), expiresAt: Date.now() + 300_000 },
    });
    const pushed = JSON.parse(send.mock.calls[0][0].options.ios.payload);
    expect(pushed.expiresAt).toBeLessThanOrEqual(Date.now() + 60_000);
  });

  it('sends an ordinary meeting card without a route', async () => {
    const { call, send, request, database } = load(latestEntry, ringEnv);
    const cids = ['fixture-first-cid', 'fixture-second-cid'];
    expect((await call({ ...envelope, push_clientid: cids, payload: ringPayload() })).errCode).toBe(0);
    expect(request).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({ push_clientid: cids, payload: { type: 'meeting_invite' } });
    expect(send.mock.calls[0][0]).not.toHaveProperty('settings');
    expect(database).not.toHaveBeenCalled();
  });

  it('rings a meeting through an explicit Huawei route without a database', async () => {
    const cid = 'fixture-meeting-cid';
    const { call, send, request, database } = load(latestEntry, {
      ...ringEnv, NUWAX_VOIP_ANDROID_TRANSPORTS: 'android-huawei',
    });
    const result = await call({
      ...envelope, push_clientid: cid,
      callRoute: { cid, platform: 'android', transport: 'android-huawei' },
      payload: { ...ringPayload(), senderAvatar },
    });
    expect(result.errCode).toBe(0);
    const [{ requestData }] = request.mock.calls[0];
    expect(requestData.audience.cid).toEqual([cid]);
    expect(JSON.parse(requestData.push_message.transmission).payload).toMatchObject({
      type: 'voip', scene: 'meeting', calleeId: '10002', delivery: 'android-native', senderAvatar,
    });
    huaweiRingNotice(send, cid);
    expect(send).toHaveBeenCalledOnce();
    expect(database).not.toHaveBeenCalled();
  });

  it('keeps the avatar on the Harmony meeting route and retrieves the room and passcode through IM', async () => {
    const cid = 'fixture-harmony-meeting-cid';
    const { call, send, request } = load(latestEntry);
    const body = {
      ...envelope, push_clientid: [cid],
      callRoute: { cid, platform: 'harmonyos', transport: 'harmony-huawei' },
      payload: { ...ringPayload(), passcode: '1234', senderAvatar },
    };
    expect((await call(body)).errCode).toBe(0);
    const [{ requestData }] = request.mock.calls[0];
    const { custom, options } = requestData.push_channel.harmony;
    expect(options.HW).toEqual({ '/pushOptions/testMessage': true });
    const pushed = JSON.parse(JSON.parse(custom.HW.payload).extraData);
    expect(pushed).toMatchObject({ scene: 'meeting', inviteId: 'mi-ring', calleeId: '10002',
      convId: body.payload.convId, msgId: body.payload.msgId, senderAvatar });
    expect(pushed).not.toHaveProperty('roomName');
    expect(pushed).not.toHaveProperty('passcode');
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    { enabled: false, silent: false, explicit: false },
    { enabled: false, silent: false, explicit: true },
    { enabled: true, silent: true, explicit: false },
  ])('keeps ordinary Harmony meeting delivery with %j', async ({ enabled, silent, explicit }) => {
    const cid = 'fixture-harmony-meeting-cid';
    const { call, send, request, manager } = load(latestEntry, { NUWAX_VOIP_HARMONY_MEETING_RING: enabled ? '1' : '0' });
    manager.getClientDetailByCid = vi.fn().mockResolvedValue({
      errCode: 0, data: { validCids: { [cid]: { device_token: 'vendor-token', brand: 'hoshw', phone_type: 7 } } },
    });
    const callRoute = explicit ? { cid, platform: 'harmonyos', transport: 'harmony-huawei' } : undefined;
    expect((await call({ ...envelope, push_clientid: [cid], callRoute, payload: { ...ringPayload(), silent, senderAvatar } })).errCode).toBe(0);
    expect(request).not.toHaveBeenCalled();
    expect(send.mock.calls[0][0]).toMatchObject({ push_clientid: [cid], payload: { type: 'meeting_invite', senderAvatar } });
  });

  it.each([{ silent: true }, { calleeId: undefined }])('falls back for meetings that cannot ring: %j', async overrides => {
    const { call, send, request } = load(latestEntry, { ...ringEnv, NUWAX_VOIP_ANDROID_TRANSPORTS: 'android-huawei' });
    const cid = 'meeting-recipient';
    const result = await call({
      ...envelope, push_clientid: cid,
      callRoute: { cid, platform: 'android', transport: 'android-huawei' },
      payload: { ...ringPayload(), ...overrides },
    });
    expect(result.errCode).toBe(0);
    expect(request).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({ push_clientid: [cid], payload: { type: 'meeting_invite' } });
    expect(send.mock.calls[0][0]).not.toHaveProperty('settings');
  });
});

describe('VoIP CID validation without a route lookup', () => {
  const makeCall = (cids: string[], mediaType = 'audio') => ({
    push_clientid: cids, title: '张三', content: '邀请你通话', request_id: 'fixture-batch-request',
    payload: { ...locator, scene: 'call', convType: 1, callId: 'fixture-call', calleeId: '10002',
      mediaType, expiresAt: Date.now() + 30_000, senderName: '张三' },
  });

  it.each(['audio', 'video'])('validates and deduplicates %s targets and sends one ordinary batch', async mediaType => {
    const { call, send, request, database } = load();
    const cids = ['first-test-cid', 'second-test-cid'];
    const body = makeCall([...cids, cids[0]], mediaType);
    expect((await call(body)).errCode).toBe(0);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({
      push_clientid: cids, request_id: body.request_id,
      payload: { callId: body.payload.callId, calleeId: body.payload.calleeId, mediaType },
    });
    expect(request).not.toHaveBeenCalled();
    expect(database).not.toHaveBeenCalled();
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

  it('resolves android-xiaomi from the registry and delivers it natively with the call template', async () => {
    const cid = 'xiaomi-registry-cid';
    const { call, send, request, log } = withRegistry(load(), {
      [cid]: { device_token: 'vendor-token', brand: 'XM', phone_type: 1 },
    });
    const result = await call(makeCall(cid));
    const [, routeLog] = log.mock.calls.find(([event]) => event === '[push-send] call route auto')!;
    expect(JSON.parse(routeLog)).toMatchObject({ brand: 'xm', transport: 'android-xiaomi' });
    expect(result.data.results).toMatchObject([{ cid, transport: 'android-xiaomi', delivery: 'native', errCode: 0 }]);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({
      push_clientid: [cid], force_notification: false,
      settings: { ttl: 5000, strategy: { xm: 2 } },
      title: '张三 邀请你通话', content: '邀请你通话，点击接听',
      payload: { callId: 'auto-route-call', delivery: 'android-native' },
      options: { android: { XM: {
        '/extra.channel_id': '167958', '/extra.template_id': 'P29266',
        '/extra.template_param': JSON.stringify({ caller: '张三' }),
      } } },
    });
    expect(request).not.toHaveBeenCalled();
  });

  it.each(['call', 'meeting'])('uses the UniPush vivo call options for a ringing %s', async scene => {
    const cid = 'vivo-cid';
    const { call, send, request } = withRegistry(load(), { [cid]: { brand: 'VV', device_token: 'vendor-registration' } });
    const base = makeCall(cid);
    const payload = scene === 'call' ? base.payload : { ...base.payload, scene, convType: 2,
      inviteId: 'qa-meeting', roomName: 'qa-room', title: '测试会议', silent: false, groupCall: true };
    const body = { ...base, type: 'voip', push_clientid: [cid], payload };
    const auto = await call(body);
    expect(auto.data.results).toMatchObject([{ cid, transport: 'android-vivo', delivery: 'native', errCode: 0 }]);
    const args = send.mock.calls[0][0];
    expect(args.push_clientid).toEqual([cid]);
    expect(args.settings).toEqual({ ttl: 5000, strategy: { vv: 2 } });
    expect(args.options.android.VV).toEqual({ '/header/message-type': 3, '/message/extraData': JSON.stringify(args.payload),
      '/options/ttl': 5, '/options/appMessageId': args.request_id });
    expect(args.payload).toMatchObject({ scene, type: 'voip', delivery: 'android-native', pushEnvironment: 'test' });
    expect(args).not.toHaveProperty('category');
    expect(JSON.stringify(args)).not.toContain('vendor-registration');
    await call({ ...body, callRoute: { cid, transport: 'android-vivo', platform: 'android' } });
    expect(send.mock.calls[1][0].request_id).toBe(args.request_id);
    expect(request).not.toHaveBeenCalled();
  });

  it('propagates a vivo submission failure without sending an IM duplicate', async () => {
    const cid = 'vivo-cid';
    const { call, send } = withRegistry(load(), { [cid]: { brand: 'vv', device_token: 'token' } });
    send.mockResolvedValueOnce({ errCode: 10097 });
    expect((await call(makeCall(cid))).errCode).toBe(10097);
    expect(send).toHaveBeenCalledOnce();
  });

  it('skips a vivo call with less than one second left on either routing path', async () => {
    const cid = 'vivo-cid';
    const { call, send } = withRegistry(load(), { [cid]: { brand: 'vv', device_token: 'token' } });
    const body = { ...makeCall(cid), settings: { ttl: 500 } };
    expect((await call(body)).data.results).toMatchObject([{ cid, skipped: true }]);
    expect((await call({ ...body, callRoute: { cid, transport: 'android-vivo', platform: 'android' } })).data.skipped).toBe(true);
    expect(send).not.toHaveBeenCalled();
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

  it('normalizes the IM single-cid array before the native route consistency check', async () => {
    // 测试 IM 的 UniPushChannel.buildBody 用 putArray("push_clientid")，单目标也是 [cid]。
    // 自动路由命中后必须归一为字符串，否则 prepareNativeVoip 的
    // body.push_clientid !== route.cid 会拒掉并静默回退普通通知。
    const cid = 'huawei-array-target-cid';
    const { call, send, request, manager } = withRegistry(load(), {
      [cid]: { device_token: 'vendor-token', brand: 'hw', phone_type: 1 },
    });
    expect((await call({ ...makeCall(cid), push_clientid: [cid] })).errCode).toBe(0);
    expect(manager.getClientDetailByCid).toHaveBeenCalledWith(cid);
    expect(request).toHaveBeenCalledOnce();
    const [{ requestData }] = request.mock.calls[0];
    expect(requestData.audience.cid).toEqual([cid]);
    expect(JSON.parse(requestData.push_message.transmission).payload).toMatchObject({
      delivery: 'android-native', callId: 'auto-route-call',
    });
    huaweiRingNotice(send, cid);
    expect(send).toHaveBeenCalledOnce();
  });

  it('routes by brand even when the registry phone model is empty', async () => {
    // 2026-11-20 华为真机实测：hasVendorToken=true、phoneModel=""。机型字段不可作判据。
    const cid = 'empty-model-huawei-cid';
    const { call, send, request } = withRegistry(load(), {
      [cid]: { device_token: 'vendor-token', brand: 'hw', phoneModel: '' },
    });
    expect((await call(makeCall(cid))).errCode).toBe(0);
    expect(request).toHaveBeenCalledOnce();
    huaweiRingNotice(send, cid);
    expect(send).toHaveBeenCalledOnce();
    const [{ requestData }] = request.mock.calls[0];
    expect(JSON.parse(requestData.push_message.transmission).payload).toMatchObject({ delivery: 'android-native' });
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

  it.each([
    ['no vendor token', { device_token: '', brand: 'hw', phone_type: 1 }],
    ['no vivo vendor token', { device_token: ' ', brand: 'vv', phone_type: 1 }],
    ['unknown brand', { device_token: 'vendor-token', brand: 'unknown', phone_type: 1 }],
    ['HarmonyOS without a vendor token', { device_token: '', brand: 'hw', phone_type: 7 }],
    ['missing registry entry', undefined],
  ])('keeps the ordinary notification when the registry says %s', async (_name, entry) => {
    const cid = 'registry-cid';
    const { call, send, request, manager } = withRegistry(load(), entry ? { [cid]: entry } : {});
    expect((await call(makeCall(cid))).errCode).toBe(0);
    expect(manager.getClientDetailByCid).toHaveBeenCalledWith(cid);
    expect(request).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({ push_clientid: [cid], payload: { callId: 'auto-route-call' } });
  });

  it('uses Android Getui only for CIDs explicitly marked by the IM service', async () => {
    const cid = 'samsung-getui-cid';
    const { call, send, request } = withRegistry(load(), {
      [cid]: { device_token: '', brand: 'samsung', phone_type: 1 },
    });
    const body = makeCall(cid);
    const result = await call({
      ...body, push_clientid: [cid],
      payload: { ...body.payload, androidGetui: [cid] },
    });

    expect(result.data.results).toMatchObject([
      { cid, delivery: 'native', transport: 'android-getui', errCode: 0 },
    ]);
    expect(request).not.toHaveBeenCalled();
    const args = send.mock.calls[0][0];
    expect(args).toMatchObject({
      push_clientid: [cid], force_notification: false,
      payload: { callId: 'auto-route-call', delivery: 'android-native' },
    });
    expect(args.payload).not.toHaveProperty('androidGetui');
    expect(args.settings).not.toHaveProperty('strategy');
  });

  it('keeps a vendor route ahead of the Android Getui fallback', async () => {
    const cid = 'vendor-first-cid';
    const { call, send, request } = withRegistry(load(), {
      [cid]: { device_token: 'vendor-token', brand: 'hw', phone_type: 1 },
    });
    const body = makeCall(cid);
    await call({
      ...body, push_clientid: [cid],
      payload: { ...body.payload, androidGetui: [cid] },
    });

    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0].requestData.settings.strategy).toEqual({ hw: 2 });
    huaweiRingNotice(send, cid);
    expect(send).toHaveBeenCalledOnce();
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

  it('resolves a multi-cid fan-out per device', async () => {
    const { call, send, request, manager } = withRegistry(load(), {
      'fanout-a': { device_token: 'vendor-token', brand: 'hw', phone_type: 1 },
    });
    const result = await call({ ...makeCall('fanout-a'), push_clientid: ['fanout-a', 'fanout-b'] });
    expect(result.errCode).toBe(0);
    expect(manager.getClientDetailByCid).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledOnce();
    // fanout-a takes the Huawei transmission plus its ring notice; fanout-b has no vendor route.
    huaweiRingNotice(send, 'fanout-a');
    expect(send).toHaveBeenCalledTimes(2);
    const fallback = send.mock.calls[1][0];
    expect(fallback.push_clientid).toEqual(['fanout-b']);
    expect(fallback.payload).not.toHaveProperty('delivery');
    expect(result.data.results).toMatchObject([
      { cid: 'fanout-a', delivery: 'native' },
      { delivery: 'notification', cids: ['fanout-b'] },
    ]);
  });

  it('prefers an explicit callRoute over auto resolution', async () => {
    const cid = 'explicit-route-cid';
    const { call, send, request, manager } = withRegistry(load(), {
      [cid]: { device_token: 'vendor-token', brand: 'hw', phone_type: 1 },
    });
    expect((await call({
      ...makeCall(cid), callRoute: { cid, platform: 'ios', transport: 'ios-voip', environment: 'development', registrationId: 'cb67ff9e-54ee-44ef-a6c0-601fd536cdf5' },
    })).errCode).toBe(0);
    expect(manager.getClientDetailByCid).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].settings).toMatchObject({ strategy: { ios: 2 } });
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
      expect(sentArgs({ send })).toEqual(fixture.calls.map((call: any) => ({ ...call, title })));
    }
  });
  it('preserves ordinary and legacy meeting behavior, including signature and provider errors', async () => {
    for (const [payload, templated] of [
      [{ type: 'message', convId: '123' }, { title: 'Nuwax 发来一条消息', content: 'fixture', titleLength: 12, contentLength: 7 }],
      [{ type: 'meeting_invite', convId: '123', msgId: '456', inviteId: 'existing-meeting', roomName: '123456789', silent: true },
        { title: 'Nuwax 邀请你通话', content: 'fixture，点击接听', titleLength: 11, contentLength: 12 }],
    ] as const) {
      const fixtures = entries.map(entry => load(entry));
      const body = { push_clientid: 'cid-fixture', title: 'Nuwax', content: 'fixture', payload };
      for (const fixture of fixtures) {
        expect(await fixture.call(body, 'wrong-sign')).toEqual({ errCode: 401, errMsg: 'invalid sign' });
        expect(fixture.send).not.toHaveBeenCalled();
        fixture.send.mockResolvedValueOnce({ errCode: 20001, errMsg: 'test device unavailable' });
      }
      const [backup, latest] = await Promise.all(fixtures.map(fixture => fixture.call(body)));
      expect(backup.errCode).toBe(20001);
      // 小米模板给所有通道的标题/内容补了固定片段，回显里的长度是改写后的长度。
      const backupResult = stripXiaomiEcho(backup);
      expect(stripXiaomiEcho(latest)).toEqual({ ...backupResult, data: { ...backupResult.data,
        applied: { ...backupResult.data.applied, titleLength: templated.titleLength, contentLength: templated.contentLength } } });
      expect(sentArgs(fixtures[1])).toEqual(sentArgs(fixtures[0]).map((args: any) => ({ ...args, title: templated.title, content: templated.content })));
      expect(fixtures[1].database).not.toHaveBeenCalled();
    }
  });
  it('keeps legacy call locators in the ordinary path with a 60-second TTL in the latest version', async () => {
    const body = { push_clientid: 'fixture-cid', title: 'Nuwax', content: 'call', payload: { ...locator, convType: 1 } };
    const [backup, latest] = entries.map(entry => load(entry));
    expect((await backup.call(body)).errCode).toBe(0);
    expect((await latest.call(body)).errCode).toBe(0);
    const backupArgs = backup.send.mock.calls[0][0];
    expect(backupArgs).not.toHaveProperty('settings');
    expect(sentArgs(latest)).toEqual([{
      ...backupArgs,
      title: 'Nuwax 邀请你通话', content: 'call，点击接听',
      settings: { ttl: 60_000 },
      options: { ios: { aps: { alert: { title: 'Nuwax 邀请你通话', body: 'call，点击接听' }, sound: 'nuwax_voip_ring.caf' } } },
    }]);
    expect(latest.database).not.toHaveBeenCalled();
  });
  it('retains the updated foreground notification policy and Harmony badge for messages and calls', async () => {
    for (const payload of [{ type: 'message', convId: '123' }, locator]) {
      const { call, send } = load();
      await call({ push_clientid: 'cid-fixture', title: 'Nuwax', content: 'fixture', payload, badge: 120, force_notification: true });
      expect(send.mock.calls[0][0]).toMatchObject({ force_notification: false,
        options: { harmony: { HW: { '/payload/notification/badge': { setNum: 99 } } } } });
    }
  });
  it('still batches ordinary notices in groups of 500', async () => {
    const body = { push_clientid: Array.from({ length: 501 }, (_, i) => `cid-${i}`), title: 'Nuwax', content: 'message' };
    const [backup, latest] = entries.map(entry => load(entry));
    const [backupResult, latestResult] = await Promise.all([backup.call(body), latest.call(body)]);
    const expectedBackup = stripXiaomiEcho(backupResult);
    expect(stripXiaomiEcho(latestResult)).toEqual({ ...expectedBackup, data: { ...expectedBackup.data,
      applied: { ...expectedBackup.data.applied, titleLength: 12 } } });
    expect(sentArgs(latest)).toEqual(sentArgs(backup).map((args: any) => ({ ...args, title: 'Nuwax 发来一条消息' })));
    expect(latest.send.mock.calls.map(([args]) => args.push_clientid.length)).toEqual([500, 1]);
    expect(latest.send.mock.calls[0][0]).not.toHaveProperty('settings');
  });
});

describe('Xiaomi notification channel and template', () => {
  const xiaomi = (args: any) => args.options.android.XM;

  it('uses the single-chat channel and sender/content template for a direct message', async () => {
    const { call, send } = load();
    await call({ push_clientid: 'cid-xm', title: '张三', content: '你好', payload: { convId: '123', convType: 1, type: 'text' } });
    expect(xiaomi(send.mock.calls[0][0])).toEqual({
      '/extra.channel_id': '166613',
      '/extra.template_id': 'P29264',
      '/extra.template_param': JSON.stringify({ sender: '张三', content: '你好' }),
    });
  });

  it('uses the group channel for group chat messages', async () => {
    const { call, send } = load();
    await call({ push_clientid: 'cid-xm', title: '张三', content: '群消息', payload: { convId: '123', convType: 2, type: 'text' } });
    expect(xiaomi(send.mock.calls[0][0])).toMatchObject({
      '/extra.channel_id': '166614',
      '/extra.template_id': 'P29265',
    });
  });

  it('uses the call channel with a caller-only template for calls and meeting cards', async () => {
    for (const payload of [
      { ...locator, scene: 'call', convType: 1, callId: 'c1', calleeId: '10002', mediaType: 'audio', expiresAt: Date.now() + 30_000 },
      { ...locator, scene: 'meeting', convType: 2, inviteId: 'mi-1', roomName: '123456789', title: '周会',
        mediaType: 'audio', senderName: '张三', silent: true, groupCall: true },
    ]) {
      const { call, send } = load();
      await call({ push_clientid: 'cid-xm', title: '张三', content: '邀请你通话', type: 'voip', payload });
      expect(xiaomi(send.mock.calls[0][0])).toEqual({
        '/extra.channel_id': '167958',
        '/extra.template_id': 'P29266',
        '/extra.template_param': JSON.stringify({ caller: '张三' }),
      });
    }
  });

  it('merges the Xiaomi channel with Huawei badge options instead of overwriting them', async () => {
    const { call, send } = load();
    await call({ push_clientid: 'cid-xm', title: '张三', content: '你好', badge: 7,
      payload: { convId: '123', convType: 1, type: 'text' } });
    const hardware = send.mock.calls[0][0].options.android;
    expect(hardware.HW['/message/android/notification/badge/set_num']).toBe(7);
    expect(hardware.XM['/extra.channel_id']).toBe('166613');
  });

  it('reports the applied Xiaomi channel in the response', async () => {
    const { call } = load();
    const result = await call({ push_clientid: 'cid-xm', title: '张三', content: '你好', payload: { convId: '123', convType: 2, type: 'text' } });
    expect(result.data.applied.xiaomiChannel).toEqual({ channelId: '166614', templateId: 'P29265' });
  });
});
