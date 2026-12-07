import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { getMeetingInviteCloudUrl, getImPushEnvironment } from '../../constants/config.uts';

const require = createRequire(import.meta.url);
const { handleMeetingRequest, readMeetingRequest } = require('../../uniCloud-alipay/cloudfunctions/push-send-test/meeting.js');
const activityApns = require('../../uniCloud-alipay/cloudfunctions/push-send-test/apns-live-activity.js');
const { handleMeetingRequest: handleProductionMeetingRequest } = require('../../uniCloud-alipay/cloudfunctions/push-send/meeting.js');
const sharedSpace = 'env-00jy6ydc5dxi';
const callee = '9223372036854775806';
const denied = '9223372036854775807';
const caller = '9223372036854775805';
const tenant = '923456789012345678';
const device = { cid: 'one-iphone', registrationId: 'cb67ff9e-54ee-44ef-a6c0-601fd536cdf5', environment: 'development' };

function fixture() {
  const data = new Map<string, Record<string, unknown>>();
  const productionData = new Map<string, Record<string, unknown>>();
  const collections = new Map([['nuwax-meeting-push-test', data], ['nuwax-meeting-push', productionData]]);
  const key = (raw: string) => createHash('sha256').update(raw).digest('hex').slice(0, 32);
  const users = new Map<string, string>([['sender', caller], ['recipient', callee], ['uninvited', denied]]);
  const sent = vi.fn().mockResolvedValue({ errCode: 0 });
  const request = vi.fn(async (url: string, options: { headers: { Authorization: string }; content?: string }) => {
    const user = users.get(options.headers.Authorization.split(' ')[1]);
    if (!user) return { status: 401 };
    if (url.endsWith('/users/me')) {
      return { status: 200, data: '{"code":"0000","data":{"userId":' + user + ',"tenantId":' + tenant + ',"nickName":"Meeting \\"1234567890123456789\\""}}' };
    }
    if (url.endsWith('/calls/meeting-invite-handled')) return { status: 200, data: '{"code":"0000","data":{}}' };
    const inviteId = JSON.parse(options.content ?? '{}').inviteId;
    return { status: 200, data: '{"code":"0000","data":{"inviteId":"' + inviteId + '","invitedUserIds":[' +
      callee + '],"rejectedUserIds":[' + denied + '],"sentAt":' + Date.now() + ',"targetDevices":0}}' };
  });
  const collection = (name: string) => {
    const rows = collections.get(name);
    if (!rows) throw new Error('Unexpected collection: ' + name);
    return {
      doc: (key: string) => ({
        get: async () => ({ data: rows.has(key) ? [rows.get(key)] : [] }),
        set: async (row: Record<string, unknown>) => { rows.set(key, structuredClone(row)); },
        remove: async () => { rows.delete(key); },
      }),
      where: (query: Record<string, unknown>) => ({
        orderBy: () => ({ limit: () => ({ get: async () => ({
          data: [...rows.values()].filter(row => row.kind === query.kind && row.tenant === query.tenant && row.actor === query.actor),
        }) }) }),
      }),
    };
  };
  const database = {
    command: { gt: (value: number) => value },
    collection,
    startTransaction: async () => ({ collection, commit: async () => {}, rollback: async () => {} }),
  };
  const provider = { request: vi.fn().mockResolvedValue({ errCode: 0 }) };
  const cloud = { httpclient: { request }, database: () => database };
  const doRequest = (token: string, body: Record<string, unknown>, config: Record<string, string> = {}) =>
    handleMeetingRequest(cloud, provider, config, { headers: { authorization: 'Bearer ' + token } }, body, sent);
  const doProductionRequest = (token: string, body: Record<string, unknown>) =>
    handleProductionMeetingRequest(cloud, provider, {}, { headers: { authorization: 'Bearer ' + token } }, body, sharedSpace, sent);
  return { request, doRequest, doProductionRequest, data, productionData, key, sent, provider, users };
}

describe('App meeting invitation cloud entry', () => {
  it('uses separate function paths on the shared cloud for test and production', () => {
    const test = 'https://testagent.xspaceagi.com';
    expect(getImPushEnvironment(test)).toBe('test');
    expect(getMeetingInviteCloudUrl(test)).toBe('https://env-00jy6ydc5dxi.dev-hz.cloudbasefunction.cn/push-send-test');
    for (const origin of ['https://agent.nuwax.com', 'https://company.example']) {
      expect(getImPushEnvironment(origin)).toBe('production');
      expect(getMeetingInviteCloudUrl(origin)).toBe('https://env-00jy6ydc5dxi.dev-hz.cloudbasefunction.cn/push-send');
    }
    expect(getMeetingInviteCloudUrl('')).toBe('');
  });

  it('requires a login and routes each function to its own IM origin', async () => {
    const { doRequest, doProductionRequest, request } = fixture();
    const body = { meetingAction: 'send' };
    expect(readMeetingRequest({ httpMethod: 'POST', body: JSON.stringify(body) })).toEqual(body);
    expect(readMeetingRequest({ httpMethod: 'POST', body: '{"type":"voip"}' })).toBeNull();
    expect(readMeetingRequest({ body: JSON.stringify(body) })).toBeNull();
    vi.stubEnv('NUWAX_IM_ORIGIN', 'https://agent.nuwax.com');
    try {
      expect((await doRequest('random', body)).errCode).toBe(401);
      expect((await doProductionRequest('random', body)).errCode).toBe(401);
      expect(request.mock.calls.map(([url]) => url)).toEqual([
        'https://testagent.xspaceagi.com/api/instant-message/users/me',
        'https://agent.nuwax.com/api/instant-message/users/me',
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps meeting device records independent for the same tenant and CID', async () => {
    const { doRequest, doProductionRequest, data, productionData, key } = fixture();
    const route = { cid: 'shared-cid', platform: 'harmonyos', meetingAction: 'bind' };
    const record = key(tenant + ':device:' + route.cid);
    expect((await doProductionRequest('sender', route)).data.registered).toBe(true);
    expect((await doRequest('recipient', route)).data.registered).toBe(true);
    expect(productionData.get(record)?.actor).toBe(caller);
    expect(data.get(record)?.actor).toBe(callee);
    expect((await doRequest('recipient', { ...route, meetingAction: 'unbind' })).data.registered).toBe(false);
    expect(data.has(record)).toBe(false);
    expect(productionData.get(record)?.actor).toBe(caller);
  });

  it('binds the iPhone only after proof arrives through the destination CID', async () => {
    const { doRequest, data, provider } = fixture();
    expect(await doRequest('recipient', { ...device, meetingAction: 'bind' }))
      .toEqual({ code: '0000', data: { registered: false } });
    const transmission = provider.request.mock.calls[0][0].requestData.push_message.transmission;
    const nonce = JSON.parse(transmission).payload.inviteId;
    expect([...data.values()].map(row => row.proof)).toContain(createHash('sha256').update(nonce).digest('hex'));
    expect([...data.values()].map(row => row.proof)).not.toContain(nonce);
    expect((await doRequest('uninvited', { ...device, meetingAction: 'confirm', nonce })).errCode).toBe(403);
    expect((await doRequest('recipient', { ...device, meetingAction: 'confirm', nonce: '0'.repeat(48) })).errCode).toBe(403);
    expect((await doRequest('recipient', { ...device, meetingAction: 'confirm', nonce })).data.registered).toBe(true);
    expect((await doRequest('recipient', { ...device, meetingAction: 'unbind' })).data.registered).toBe(false);
    expect((await doRequest('recipient', { ...device, meetingAction: 'confirm', nonce })).errCode).toBe(403);
  });

  it('requires a new CID challenge when switching an iPhone to Live Activities', async () => {
    const { doRequest, provider } = fixture();
    const bind = { ...device, meetingAction: 'bind' };
    await doRequest('recipient', bind);
    const first = JSON.parse(provider.request.mock.calls[0][0].requestData.push_message.transmission).payload.inviteId;
    expect((await doRequest('recipient', { ...bind, meetingAction: 'confirm', nonce: first })).data.registered).toBe(true);
    const activity = { ...bind, activityVersion: 1 };
    expect((await doRequest('recipient', activity)).data.registered).toBe(false);
    // The first challenge must not be reusable to upgrade the route.
    expect((await doRequest('recipient', { ...activity, meetingAction: 'confirm', nonce: first })).errCode).toBe(403);
    expect((await doRequest('recipient', { ...bind, activityVersion: 3 })).errCode).toBe(400);
  });

  it('binds an encrypted direct APNs token only after CID proof and routes a verified meeting to that device', async () => {
    const { doRequest, data, key, sent, provider } = fixture();
    const token = 'a1'.repeat(32);
    const encryptionKey = 'b2'.repeat(32);
    const config = { NUWAX_IOS_LIVE_ACTIVITY_ENABLED: '1', NUWAX_ACTIVITY_TOKEN_KEY: encryptionKey,
      NUWAX_APNS_TEAM_ID: 'ABCDEFGHIJ', NUWAX_APNS_KEY_ID: '0123456789',
      NUWAX_APNS_PRIVATE_KEY: 'fixture-key', NUWAX_APNS_BUNDLE_ID: 'com.nuwax.app' };
    const bind = { ...device, platform: 'ios', meetingAction: 'bind', activityVersion: 2 };
    expect((await doRequest('recipient', bind, config)).data.registered).toBe(false);
    const nonce = JSON.parse(provider.request.mock.calls[0][0].requestData.push_message.transmission).payload.inviteId;
    expect((await doRequest('uninvited', { ...bind, meetingAction: 'confirm', nonce, activityStartToken: token }, config)).errCode).toBe(403);
    expect((await doRequest('recipient', { ...bind, meetingAction: 'confirm', nonce, activityStartToken: token }, config)).data.registered).toBe(true);
    const stored = data.get(key(tenant + ':device:' + device.cid));
    expect(JSON.stringify(stored)).not.toContain(token);
    const scope = JSON.stringify([tenant, callee, device.cid, device.registrationId, device.environment]);
    expect(activityApns.decryptToken(stored?.activityStartToken, encryptionKey, scope)).toBe(token);
    const apnsSend = vi.spyOn(activityApns, 'sendActivity').mockResolvedValue({ ok: true, status: 200 });
    try {
      const result = await doRequest('sender', { meetingAction: 'send', userIds: [callee, denied],
        inviteId: 'direct-apns', roomName: 'room', mediaType: 'audio' }, config);
      expect(result.data.pushDevices).toBe(1);
      expect(apnsSend).toHaveBeenCalledOnce();
      expect(apnsSend.mock.calls[0][0]).toMatchObject({ token, environment: 'development',
        aps: { event: 'start', attributes: { kind: 'meeting', identifier: result.data.inviteId } } });
      expect(sent).not.toHaveBeenCalled();
      const updateToken = 'c3'.repeat(32);
      const update = { ...device, meetingAction: 'activity-update', inviteId: result.data.inviteId, activityToken: updateToken };
      expect((await doRequest('uninvited', update, config)).errCode).toBe(404);
      expect((await doRequest('recipient', update, config)).data.registered).toBe(true);
      expect(JSON.stringify([...data.values()])).not.toContain(updateToken);
      expect((await doRequest('recipient', { meetingAction: 'handled', inviteId: result.data.inviteId }, config)).code).toBe('0000');
      expect(apnsSend).toHaveBeenCalledTimes(2);
      expect(apnsSend.mock.calls[1][0]).toMatchObject({ token: updateToken, aps: { event: 'end' } });
      expect((await doRequest('recipient', update, config)).errCode).toBe(404);
    } finally { apnsSend.mockRestore(); }
  });

  it('uses the test-only activity route and ends it after an authorized recipient handles the invite', async () => {
    const { doRequest, data, key, sent } = fixture();
    data.set(key(tenant + ':device:' + device.cid), { ...device, activityVersion: 1, kind: 'route',
      platform: 'ios', tenant, actor: callee, expiresAt: Date.now() + 60000 });
    const body = { meetingAction: 'send', userIds: [callee, denied], inviteId: 'activity-test', roomName: 'private-room',
      title: 'private-title', passcode: '1234', mediaType: 'video', groupCall: true };
    const enabled = { NUWAX_IOS_LIVE_ACTIVITY_ENABLED: '1' };
    const result = await doRequest('sender', body, enabled);
    expect(result.data.pushDevices).toBe(1);
    const [request, route, native] = sent.mock.calls[0];
    expect(route.transport).toBe('ios-live-activity');
    expect(native.options.ios).toMatchObject({ type: 'liveactivity', aps: {
      event: 'start', 'attributes-type': 'NuwaxCallActivityAttributes',
      attributes: { kind: 'meeting', identifier: result.data.inviteId },
      'content-state': { state: 'ringing', startedAt: 0 },
    } });
    expect(JSON.stringify(native.options.ios)).not.toContain('private-room');
    expect(JSON.stringify(native.options.ios)).not.toContain('1234');
    expect(request.payload.calleeId).toBe(callee);
    expect((await doRequest('uninvited', { meetingAction: 'handled', inviteId: result.data.inviteId }, enabled)).errCode).toBe(404);
    expect(sent).toHaveBeenCalledTimes(1);
    expect((await doRequest('recipient', { meetingAction: 'handled', inviteId: result.data.inviteId }, enabled)).code).toBe('0000');
    expect(sent).toHaveBeenCalledTimes(2);
    const end = sent.mock.calls[1][2].options.ios;
    expect(end.aps.event).toBe('end');
    expect(end.laId).toBe('la-' + createHash('sha256').update('meeting:' + result.data.inviteId).digest('hex'));
  });

  it('keeps ordinary meeting notifications for an iPhone that cannot start activities', async () => {
    const { doRequest, data, key, sent, provider } = fixture();
    const config = { NUWAX_IOS_LIVE_ACTIVITY_ENABLED: '1', NUWAX_ACTIVITY_TOKEN_KEY: 'b2'.repeat(32) };
    const bind = { ...device, platform: 'ios', meetingAction: 'bind', activityVersion: 2 };
    expect((await doRequest('recipient', bind, config)).data.registered).toBe(false);
    const nonce = JSON.parse(provider.request.mock.calls[0][0].requestData.push_message.transmission).payload.inviteId;
    expect((await doRequest('recipient', {
      ...bind, meetingAction: 'confirm', nonce, activityStartToken: 'a1'.repeat(32),
    }, config)).data.registered).toBe(true);
    expect((await doRequest('recipient', { ...bind, activityDisabled: true }, config)).data.registered).toBe(true);
    const stored = data.get(key(tenant + ':device:' + device.cid));
    expect(stored?.activityDisabled).toBe(true);
    expect(stored?.activityStartToken).toBeUndefined();
    const result = await doRequest('sender', { meetingAction: 'send', userIds: [callee, denied],
      inviteId: 'ordinary-ios', roomName: 'room', mediaType: 'audio' }, config);
    expect(result.data.pushDevices).toBe(1);
    expect(sent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      push_clientid: device.cid,
    }), null, null);
  });

  it('uses ordinary notices when activity delivery is disabled or immediately rejected', async () => {
    for (const enabled of [false, true]) {
      const { doRequest, data, key, sent } = fixture();
      data.set(key(tenant + ':device:' + device.cid), { ...device, activityVersion: 1, kind: 'route',
        platform: 'ios', tenant, actor: callee, expiresAt: Date.now() + 60000 });
      if (enabled) sent.mockResolvedValueOnce({ errCode: 503 });
      const body = { meetingAction: 'send', userIds: [callee, denied], inviteId: 'fallback-test',
        roomName: 'room', mediaType: 'audio' };
      await doRequest('sender', body, enabled ? { NUWAX_IOS_LIVE_ACTIVITY_ENABLED: '1' } : {});
      expect(sent).toHaveBeenCalledTimes(enabled ? 2 : 1);
      const fallback = sent.mock.calls.at(-1);
      expect(fallback[1]).toBeNull();
      expect(fallback[2]).toBeNull();
    }
  });

  it('pushes only approved recipients without exposing the room and stops lookups after handling', async () => {
    const { doRequest, sent, request, data, key, users } = fixture();
    const registeredRoute = { ...device, kind: 'route', tenant, expiresAt: Date.now() + 60000 };
    data.set(key(tenant + ':device:' + device.cid), { ...registeredRoute, actor: callee });
    data.set(key(tenant + ':device:switched-iphone'), { ...registeredRoute, cid: 'switched-iphone', actor: denied });
    const body = { meetingAction: 'send', userIds: [callee, denied], inviteId: 'from-app', roomName: 'call-room',
      title: 'Review', passcode: '1234', mediaType: 'video', groupCall: true };
    const result = await doRequest('sender', body);
    const inviteId = result.data.inviteId;
    expect(result.data).toMatchObject({ inviteId: expect.stringMatching(/^mc-/), invitedUserIds: [callee],
      rejectedUserIds: [denied], targetDevices: 0, pushDevices: 1 });
    expect(request.mock.calls[1][1].content).toContain('"userIds":[' + callee + ',' + denied + ']');
    expect(sent).toHaveBeenCalledTimes(1);
    const [pushBody, route, native] = sent.mock.calls[0];
    expect(route.cid).toBe(device.cid);
    expect(pushBody.payload.calleeId).toBe(callee);
    expect(native.settings).toMatchObject({ ttl: 5000, strategy: { ios: 2 } });
    expect(native.options.ios.type).toBe('voip');
    expect(JSON.parse(native.options.ios.payload)).toMatchObject({
      inviteId, calleeId: callee, routeRegistrationId: device.registrationId, pushEnvironment: 'test',
    });
    expect(native.payload).not.toHaveProperty('roomName');
    expect(native.payload).not.toHaveProperty('passcode');
    expect((await doRequest('sender', body)).data.inviteId).toBe(inviteId);
    expect(sent).toHaveBeenCalledTimes(1);

    const lookup = { meetingAction: 'lookup', inviteId };
    expect((await doRequest('uninvited', lookup)).errCode).toBe(404);
    expect((await doRequest('sender', lookup)).errCode).toBe(404);
    expect((await doRequest('recipient', lookup)).data).toMatchObject({ roomName: 'call-room', passcode: '1234',
      groupCall: true, mediaType: 'video', fromUserId: caller, fromName: 'Meeting "1234567890123456789"' });
    expect((await doRequest('recipient', { meetingAction: 'handled', inviteId })).code).toBe('0000');
    expect(request.mock.calls.at(-1)?.[0]).toMatch(/calls\/meeting-invite-handled$/);
    expect((await doRequest('recipient', lookup)).errCode).toBe(404);
    users.delete('recipient');
    expect((await doRequest('recipient', lookup)).errCode).toBe(401);
  });

  it('binds Android only after the push challenge and registers HarmonyOS directly', async () => {
    const { doRequest, data, provider } = fixture();
    expect((await doRequest('recipient', { meetingAction: 'bind', cid: 'bound-android', platform: 'android' })).data)
      .toEqual({ registered: false });
    const transmission = JSON.parse(provider.request.mock.calls[0][0].requestData.push_message.transmission);
    expect(transmission.payload).toMatchObject({
      type: 'meeting-push-bind', cid: 'bound-android', platform: 'android', pushEnvironment: 'test',
    });
    const nonce = transmission.payload.inviteId;
    expect((await doRequest('recipient', {
      meetingAction: 'confirm', cid: 'bound-android', platform: 'android', nonce,
    })).data).toEqual({ registered: true });
    // HarmonyOS cannot rely on a data-only push, so it registers without the challenge.
    expect((await doRequest('recipient', { meetingAction: 'bind', cid: 'bound-harmony', platform: 'harmonyos' })).data)
      .toEqual({ registered: true });
    expect([...data.values()].filter(row => row.kind === 'route').map(row => row.cid).sort())
      .toEqual(['bound-android', 'bound-harmony']);
    // Another account cannot take over an existing HarmonyOS binding.
    expect((await doRequest('uninvited', { meetingAction: 'bind', cid: 'bound-harmony', platform: 'harmonyos' })).data)
      .toEqual({ registered: false });
  });

  it('rings every bound device on its own transport and notices devices without a call route', async () => {
    const { doRequest, data, key, sent, provider } = fixture();
    const deadline = Date.now() + 60_000;
    const bind = (cid: string, platform: string) => data.set(key(tenant + ':device:' + cid), {
      kind: 'route', tenant, actor: callee, cid, platform, expiresAt: deadline,
    });
    bind('bound-huawei', 'android');
    bind('bound-harmony', 'harmonyos');
    bind('bound-samsung', 'android');
    // iOS rows keep the PushKit registration the native receiver compares against.
    data.set(key(tenant + ':device:bound-iphone'), { kind: 'route', tenant, actor: callee, cid: 'bound-iphone',
      platform: 'ios', registrationId: device.registrationId, environment: 'development', expiresAt: deadline });
    provider.getClientDetailByCid = vi.fn(async (cid: string) => ({
      data: { validCids: { [cid]: cid === 'bound-samsung'
        ? { device_token: '', brand: 'samsung', phone_type: 1 }
        : { device_token: 'vendor-token', brand: 'hw', phone_type: 1 } } },
    }));

    const result = await doRequest('sender', { meetingAction: 'send', userIds: [callee, denied], inviteId: 'from-app',
      roomName: 'call-room', title: 'Review', passcode: '1234', mediaType: 'video', groupCall: true });
    expect(result.code).toBe('0000');
    expect(result.data.pushDevices).toBe(4);

    const byCid = new Map(sent.mock.calls.map(call => [call[0].push_clientid, call]));
    const huawei = byCid.get('bound-huawei');
    expect(huawei[1].transport).toBe('android-huawei');
    expect(huawei[2].settings).toMatchObject({ strategy: { hw: 2 } });
    expect(huawei[2].payload).toMatchObject({
      type: 'voip', scene: 'meeting', inviteSource: 'signal', delivery: 'android-native',
      calleeId: callee, callerId: caller, inviteId: result.data.inviteId,
      roomName: 'call-room', title: 'Review', passcode: '1234', mediaType: 'video', groupCall: true,
    });
    expect(huawei[2].payload).not.toHaveProperty('convId');
    expect(huawei[2].payload).not.toHaveProperty('msgId');

    const harmony = byCid.get('bound-harmony');
    expect(harmony[1].transport).toBe('harmony-huawei');
    expect(harmony[2].payload).toMatchObject({ scene: 'meeting', roomName: 'call-room', passcode: '1234' });
    expect(harmony[2].payload).not.toHaveProperty('delivery');
    expect(harmony[2].payload).not.toHaveProperty('convId');

    const samsung = byCid.get('bound-samsung');
    expect(samsung[1]).toBeNull();
    expect(samsung[2]).toBeNull();
    expect(samsung[0].payload).toMatchObject({ scene: 'meeting', inviteSource: 'signal', roomName: 'call-room' });

    const iphone = byCid.get('bound-iphone');
    expect(iphone[1].transport).toBe('ios-voip');
    expect(iphone[2].payload).toMatchObject({ inviteSource: 'signal', pushEnvironment: 'test' });
    expect(iphone[2].payload).not.toHaveProperty('roomName');
    expect(iphone[2].payload).not.toHaveProperty('passcode');
  });

  it('rings a vendor-less Android that declared nativeRing through the Getui transmission', async () => {
    const { doRequest, data, sent, provider } = fixture();
    const bound = { meetingAction: 'bind', cid: 'bound-samsung', platform: 'android', nativeRing: true };
    expect((await doRequest('recipient', bound)).data).toEqual({ registered: false });
    const nonce = JSON.parse(provider.request.mock.calls[0][0].requestData.push_message.transmission).payload.inviteId;
    // 首次登记的路线行由 confirm 写入，能力位必须跟着一起回执。
    expect((await doRequest('recipient', { ...bound, meetingAction: 'confirm', nonce })).data)
      .toEqual({ registered: true });
    expect([...data.values()].find(row => row.kind === 'route' && row.cid === 'bound-samsung'))
      .toMatchObject({ platform: 'android', nativeRing: true });
    // 无厂商 token（国行三星）：不再回退普通通知，走个推透传原生来电。
    provider.getClientDetailByCid = vi.fn(async () => ({
      data: { validCids: { 'bound-samsung': { device_token: '', brand: 'samsung', phone_type: 1 } } },
    }));

    const result = await doRequest('sender', { meetingAction: 'send', userIds: [callee, denied], inviteId: 'to-samsung',
      roomName: 'call-room', title: 'Review', passcode: '1234', mediaType: 'audio', groupCall: false });
    expect(result.data.pushDevices).toBe(1);
    expect(sent).toHaveBeenCalledTimes(1);
    const [pushBody, route, native] = sent.mock.calls[0];
    expect(route).toEqual({ cid: 'bound-samsung', platform: 'android', transport: 'android-getui' });
    expect(pushBody.push_clientid).toBe('bound-samsung');
    expect(native.payload).toMatchObject({
      type: 'voip', scene: 'meeting', inviteSource: 'signal', delivery: 'android-native',
      calleeId: callee, callerId: caller, inviteId: result.data.inviteId,
      roomName: 'call-room', title: 'Review', passcode: '1234', mediaType: 'audio',
      pushEnvironment: 'test',
    });
    expect(native.payload).not.toHaveProperty('convId');
    expect(native.payload).not.toHaveProperty('msgId');
    // signal 载荷不带给发送端核对用的 sendTime，过期只看 expiresAt。
    expect(native.payload).not.toHaveProperty('sendTime');
    expect(native.settings).toEqual({ ttl: expect.any(Number) });
    expect(native.settings.ttl).toBeLessThanOrEqual(60_000);
  });

  it('keeps the notice fallback when a vendor-less Android never declared nativeRing', async () => {
    const { doRequest, data, key, sent, provider } = fixture();
    const deadline = Date.now() + 60_000;
    data.set(key(tenant + ':device:old-android'), {
      kind: 'route', tenant, actor: callee, cid: 'old-android', platform: 'android', expiresAt: deadline,
    });
    // 老包只带 bind（不带能力位）：路线行保持无标记。
    await doRequest('recipient', { meetingAction: 'bind', cid: 'old-android', platform: 'android' });
    provider.getClientDetailByCid = vi.fn(async () => ({
      data: { validCids: { 'old-android': { device_token: '', brand: 'samsung', phone_type: 1 } } },
    }));
    await doRequest('sender', { meetingAction: 'send', userIds: [callee, denied], inviteId: 'to-old',
      roomName: 'call-room', title: 'Review', mediaType: 'audio', groupCall: false });
    const [pushBody, route, native] = sent.mock.calls[0];
    expect(route).toBeNull();
    expect(native).toBeNull();
    // 送进 send 的仍是响铃信封；sendMeetingRing 内部才会把它换成 meetingNoticeBody 的普通通知。
    expect(pushBody.payload).toMatchObject({ type: 'voip', scene: 'meeting', inviteSource: 'signal', roomName: 'call-room' });
  });
});
