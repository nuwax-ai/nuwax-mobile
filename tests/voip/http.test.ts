import { afterEach, describe, expect, it } from 'vitest';
import { createDevServer } from '../../scripts/voip-dev/server.mjs';
const apps: any[] = [];
afterEach(async () => { for (const app of apps.splice(0)) { app.dispose(); await new Promise<void>(r => app.server.close(() => r())); } });
async function fixture(roomService = { createRoom: async () => {}, deleteRoom: async () => {} }) {
  const app = createDevServer({ apiSecret: 'local-test-secret-at-least-32-characters', roomService }); apps.push(app);
  await new Promise<void>(r => app.server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  async function login(userId: string, device: string) {
    const { data } = await (await fetch(`${origin}/dev/login`, { method: 'POST', body: JSON.stringify({ userId }) })).json();
    return async (path: string, body?: any) => (await fetch(`${origin}/api/instant-message/calls${path}`, {
      method: body == null ? 'GET' : 'POST', headers: { Authorization: `Bearer ${data.accessToken}`, 'X-Call-Device-Id': device },
      ...(body == null ? {} : { body: JSON.stringify(body) }),
    })).json();
  }
  return { app, origin, login };
}
describe('development phone HTTP contract', () => {
  const apns = { provider: 'apns', channel: 'pushKit', platform: 'ios', deviceId: 'b', environment: 'development',
    bundleId: 'com.nuwax.app', token: '0001ff', registrationId: '00000000-0000-4000-8000-000000000001', previousRegistrationId: '', action: 'register' };
  it('acknowledges an APNs namespace without pretending to send, and preserves it across ordinary CID refresh', async () => {
    const { app, login } = await fixture(); const bob = await login('bob', 'b');
    expect((await bob('/devices', apns)).data).toEqual({ provider: 'apns', channel: 'pushKit', deviceId: 'b',
      environment: 'development', bundleId: 'com.nuwax.app', registrationId: apns.registrationId, registered: true, nativePush: false });
    await bob('/devices', { channel: 'uniPush', token: 'cid-updated', bundleId: 'com.nuwax.app', environment: 'development' });
    expect([...app.devices.values()].map((d: any) => d.token).sort()).toEqual(['0001ff', 'cid-updated']);
  });
  it('conditionally revokes old tokens and prevents late registration from reviving a revoked id', async () => {
    const { app, login } = await fixture(); const bob = await login('bob', 'b');
    await bob('/devices', apns);
    const next = { ...apns, token: '0002ff', registrationId: '00000000-0000-4000-8000-000000000002', previousRegistrationId: apns.registrationId };
    expect((await bob('/devices', next)).code).toBe('0000');
    await bob('/devices', { ...apns, action: 'revoke' });
    expect([...app.devices.values()][0].token).toBe(next.token);
    expect((await bob('/devices', apns)).code).toBe('CALL_PUSH_REGISTRATION_REVOKED');
    await bob('/devices', { ...next, action: 'revoke' });
    expect((await bob('/devices', next)).code).toBe('CALL_PUSH_REGISTRATION_REVOKED');
    expect(app.devices.size).toBe(0);
  });
  it('rejects stale compare-and-set updates and idempotency keys reused with another token', async () => {
    const { login } = await fixture(); const bob = await login('bob', 'b');
    await bob('/devices', apns);
    expect((await bob('/devices', { ...apns, token: '0002ff', action: 'revoke' })).code).toBe('CALL_PUSH_REGISTRATION_CONFLICT');
    expect((await bob('/devices', apns)).code).toBe('0000');
    expect((await bob('/devices', { ...apns, token: '0002ff' })).code).toBe('CALL_PUSH_REGISTRATION_CONFLICT');
    expect((await bob('/devices', { ...apns, registrationId: '00000000-0000-4000-8000-000000000003' })).code).toBe('CALL_PUSH_REGISTRATION_CONFLICT');
  });
  it('isolates APNs environments, bundles and accounts even when the physical device matches', async () => {
    const { app, login } = await fixture(); const bob = await login('bob', 'b'), alice = await login('alice', 'b');
    for (const request of [apns, { ...apns, environment: 'production' }, { ...apns, bundleId: 'com.nuwax.other' }]) await bob('/devices', request);
    await alice('/devices', apns);
    await bob('/devices', { ...apns, action: 'revoke' });
    expect(app.devices.size).toBe(3);
    expect([...app.devices.values()].filter((d: any) => d.userId === 'alice')).toHaveLength(1);
  });
  it('checks conversation membership and disallows RTC credentials before acceptance / on losing devices', async () => {
    const { login } = await fixture();
    const alice = await login('alice', 'a'), bob = await login('bob', 'b'), other = await login('bob', 'b2');
    expect((await bob('/capabilities?convId=demo-agent')).data.enabled).toBe(false);
    const call = (await alice('', { convId: 'demo-people', mediaType: 'audio', requestId: 'req' })).data;
    expect((await alice(`/${call.callId}/credentials`, {})).code).toBe('CALL_NOT_ACCEPTED');
    expect((await bob(`/${call.callId}/actions`, { action: 'accept', actionId: '1', answerMediaType: 'audio' })).data.state).toBe('connecting');
    expect((await other(`/${call.callId}/credentials`, {})).code).toBe('CALL_ANSWERED_ELSEWHERE');
    const credentials = (await alice(`/${call.callId}/credentials`, {})).data;
    const payload = JSON.parse(Buffer.from(credentials.participantToken.split('.')[1], 'base64url').toString());
    expect(payload.video).toMatchObject({ room: `voip-${call.callId}`, canPublishData: false, canPublishSources: ['microphone'] });
    expect(payload.exp - payload.nbf).toBeLessThanOrEqual(60);
  });
  it('isolates package, push environment and vendor when updating or revoking a device', async () => {
    const { app, login } = await fixture();
    const bob = await login('bob', 'b');
    const base = { channel: 'pushKit', environment: 'development', bundleId: 'com.nuwax.app' };
    for (const registration of [
      { ...base, token: 'pk-app-dev' },
      { ...base, token: 'pk-other-app', bundleId: 'com.nuwax.other' },
      { ...base, token: 'pk-production', environment: 'production' },
      { ...base, token: 'vendor-xiaomi', channel: 'vendor', vendor: 'xiaomi' },
      { ...base, token: 'vendor-huawei', channel: 'vendor', vendor: 'huawei' },
    ]) {
      expect((await bob('/devices', registration)).code).toBe('0000');
    }
    await bob('/devices', { ...base, token: 'pk-refreshed' });
    expect(app.devices.size).toBe(5);
    for (let retry = 0; retry < 2; retry++) {
      expect((await bob('/devices', { ...base, token: '' })).data.registered).toBe(false);
    }
    expect([...app.devices.values()].map((device: any) => device.token).sort()).toEqual([
      'pk-other-app', 'pk-production', 'vendor-huawei', 'vendor-xiaomi',
    ]);
  });
});
