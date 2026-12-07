import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const entry = resolve(import.meta.dirname, '../../uniCloud-alipay/cloudfunctions/push-send-test/index.js');
const localRequire = createRequire(entry);
const { startOptions } = localRequire('./live-activity');

describe('test cloud Live Activity delivery adapter', () => {
  it('passes the ActivityKit start payload through the existing UniPush iOS options', async () => {
    const now = Date.now();
    const ios = startOptions({ kind: 'meeting', identifier: 'mc-test', title: '会议邀请',
      subtitle: '有人邀请你加入会议', expiresAt: now + 60000 }, now);
    const sendMessage = vi.fn().mockResolvedValue({ errCode: 0, data: {} });
    const native = { requestId: 'fixture-request', payload: { callId: 'mc-test', scene: 'meeting' },
      settings: { ttl: 5000 }, options: { ios } };
    const body = { type: 'voip', title: '会议邀请', content: '有人邀请你加入会议', push_clientid: 'fixture-cid',
      payload: { callId: 'mc-test', scene: 'meeting' } };
    const route = { cid: 'fixture-cid', platform: 'ios', transport: 'ios-live-activity' };
    const meetingModule = {
      readMeetingRequest: () => ({ meetingAction: 'send' }),
      handleMeetingRequest: async (_cloud: unknown, _push: unknown, _config: unknown, _event: unknown,
        _request: unknown, send: (...args: unknown[]) => unknown) => send(body, route, native),
      PUSH_ENVIRONMENT: 'test',
      apnsEnvironmentFor: () => 'development',
    };
    const module = { exports: {} as { main?: (event: unknown) => Promise<unknown> } };
    const imports = (name: string) => name === './meeting' ? meetingModule : localRequire(name);
    runInNewContext(readFileSync(entry, 'utf8'), { exports: module.exports, require: imports, Buffer,
      process: { env: { PUSH_SIGN_KEY: 'fixture-only-sign' } },
      uniCloud: { getPushManager: () => ({ sendMessage }) }, console: { log() {}, error() {} } });

    await module.exports.main?.({});
    expect(sendMessage).toHaveBeenCalledOnce();
    const request = sendMessage.mock.calls[0][0];
    expect(request.push_clientid).toEqual(['fixture-cid']);
    expect(request.options.ios).toMatchObject({ type: 'liveactivity', aps: {
      event: 'start', 'attributes-type': 'NuwaxCallActivityAttributes',
      attributes: { identifier: 'mc-test', kind: 'meeting' },
      'stale-date': Math.floor((now + 60000) / 1000),
    } });
    expect(request.settings.ttl).toBe(5000);
  });
});
