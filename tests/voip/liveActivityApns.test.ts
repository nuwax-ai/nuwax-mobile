import { createRequire } from 'node:module';
import { generateKeyPairSync, verify } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const apns = require('../../uniCloud-alipay/cloudfunctions/push-send-test/apns-live-activity.js');
const key = 'a1'.repeat(32);
const token = 'b2'.repeat(32);

describe('test-only direct ActivityKit APNs transport', () => {
  it('encrypts tokens with account and device context and rejects mismatches', () => {
    const first = apns.encryptToken(token, key, 'tenant|user|device');
    const second = apns.encryptToken(token, key, 'tenant|user|device');
    expect(first).not.toContain(token);
    expect(first).not.toBe(second);
    expect(apns.decryptToken(first, key, 'tenant|user|device')).toBe(token);
    expect(apns.decryptToken(first, key, 'tenant|other-user|device')).toBeNull();
    expect(apns.decryptToken(first, 'c3'.repeat(32), 'tenant|user|device')).toBeNull();
    expect(apns.encryptToken(token, 'not-a-key', 'tenant|user|device')).toBeNull();
  });

  it('signs an ES256 provider token and sends only the ActivityKit payload to the matching APNs environment', async () => {
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    let captured: Record<string, string> = {};
    let payload = '';
    const stream = Object.assign(new EventEmitter(), {
      close: vi.fn(), end: (body: string) => {
        payload = body;
        queueMicrotask(() => { stream.emit('response', { ':status': 200 }); stream.emit('end'); });
      },
    });
    const client = Object.assign(new EventEmitter(), {
      close: vi.fn(), setTimeout: vi.fn(), request: (headers: Record<string, string>) => { captured = headers; return stream; },
    });
    const connect = vi.fn(() => client);
    const aps = { event: 'start', timestamp: 123, 'content-state': { state: 'ringing' } };
    const result = await apns.sendActivity({ token, environment: 'development', teamId: 'ABCDEFGHIJ',
      keyId: '0123456789', privateKey, bundleId: 'com.example.app', aps,
      requestId: '0123456789abcdef0123456789abcdef' }, connect);
    expect(result).toEqual({ ok: true, status: 200 });
    expect(connect).toHaveBeenCalledWith('https://api.sandbox.push.apple.com');
    expect(captured['apns-topic']).toBe('com.example.app.push-type.liveactivity');
    expect(captured['apns-push-type']).toBe('liveactivity');
    expect(captured[':path']).toBe('/3/device/' + token);
    expect(JSON.parse(payload)).toEqual({ aps });
    const jwt = captured.authorization.slice('bearer '.length).split('.');
    expect(verify('sha256', Buffer.from(jwt[0] + '.' + jwt[1]),
      { key: pair.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(jwt[2], 'base64url'))).toBe(true);
  });

  it('rejects an invalid configuration before opening a network connection', async () => {
    const connect = vi.fn();
    expect(await apns.sendActivity({ token, environment: 'other', teamId: 'ABCDEFGHIJ', keyId: '0123456789',
      privateKey: 'invalid', bundleId: 'com.example.app', aps: { event: 'start' }, requestId: 'a'.repeat(32) }, connect))
      .toEqual({ ok: false, status: 0 });
    expect(connect).not.toHaveBeenCalled();
  });
});
