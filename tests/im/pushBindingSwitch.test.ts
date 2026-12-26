import { setImmediate as flushPromises } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getApiBaseUrl, setApiBaseUrl } from '@/constants/config.uts';
import { apiImDeviceRegister, apiImDeviceUnregister, getImDeviceId, revokeManagedImPushBinding } from '@/servers/im.uts';
import { SUCCESS_CODE } from '@/constants/codes.constants';
import { ACCESS_TOKEN } from '@/constants/home.constants';
import { apiResCode, apiResData } from '@/utils/apiResponse';
import { getImSessionStamp, invalidateImSession } from '@/utils/im/imSessionScope.uts';
import { IM_DEVICE_BASE_ID_STORAGE_KEY, IM_PUSH_BINDING_KEY } from '@/utils/installScopedStorage.uts';
import { runAuthKickSideEffect, setAuthKickSideEffect } from '@/utils/authKickSideEffects';
import { loadUtsClass } from './runtimeHarness';

const request = vi.hoisted(() => vi.fn());
vi.mock('@/servers/useRequest.uts', () => ({ default: request }));
vi.mock('@/utils/common.uts', () => ({ generateUUID: () => 'fallback-device' }));

const origin = 'https://testagent.xspaceagi.com';
const activeId = 'cb67ff9e-54ee-44ef-a6c0-601fd536cdf5';
const releaseId = 'a4fd618f-48a9-407b-b51b-1875b078ab40';
const storage = new Map<string, unknown>();

/** imWsClient 加载即注册踢登录附加动作；注册函数用真实实现，动作里的通知清理是桩。 */
function loadImWsClient(overrides: Record<string, unknown> = {}) {
  return loadUtsClass('utils/im/imWsClient.uts', 'unregisterImDeviceSafe', {
    ACCESS_TOKEN, uni: globalThis.uni, isAppWebViewEmbedded: () => true,
    getImSessionStamp, getApiBaseUrl, getImDeviceId, apiImDeviceUnregister,
    revokeManagedImPushBinding, apiResCode, apiResData, SUCCESS_CODE,
    setAuthKickSideEffect, ...overrides,
  });
}

beforeEach(() => {
  request.mockReset();
  storage.clear();
  vi.stubGlobal('uni', {
    getStorageSync: (name: string) => storage.get(name),
    setStorageSync: (name: string, value: unknown) => storage.set(name, value),
  });
  invalidateImSession();
  setApiBaseUrl(origin);
  storage.set(IM_DEVICE_BASE_ID_STORAGE_KEY, 'fixture-device');
  storage.set(IM_PUSH_BINDING_KEY, [origin, activeId, '1'].join('\n'));
});

afterEach(() => vi.unstubAllGlobals());

describe('App push binding handoff', () => {
  it('persists the confirmed release and prevents renewal in the outgoing session', async () => {
    request.mockResolvedValueOnce({ code: SUCCESS_CODE,
      data: { registrationId: releaseId, environment: 'test', active: false } });
    expect(await revokeManagedImPushBinding(origin, true, true)).toBe(true);
    expect(request.mock.calls[0][0]).toMatchObject({ method: 'DELETE',
      url: expect.stringMatching(/\/fixture-device[^/]*\/push-binding\?registrationId=/) });
    expect(storage.get(IM_PUSH_BINDING_KEY)).toBe([origin, releaseId, '0'].join('\t'));
    await expect(apiImDeviceRegister('outgoing-cid')).rejects.toThrow('IM device session changed');
    expect(await revokeManagedImPushBinding(origin, false, true)).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('preserves the active receipt when revocation is unconfirmed or belongs to another environment', async () => {
    expect(await revokeManagedImPushBinding(origin, false, true)).toBe(false);
    expect(request).not.toHaveBeenCalled();
    request.mockRejectedValueOnce(new Error('offline'));
    expect(await revokeManagedImPushBinding(origin, true, true)).toBe(false);
    request.mockResolvedValueOnce({ code: SUCCESS_CODE,
      data: { registrationId: releaseId, environment: 'production', active: false } });
    expect(await revokeManagedImPushBinding(origin, true, true)).toBe(false);
    expect(storage.get(IM_PUSH_BINDING_KEY)).toBe([origin, activeId, '1'].join('\n'));
    expect(getApiBaseUrl()).toBe(origin);
  });

  it('踢登录附加动作立即清理通知，并用当前登录凭证解绑当前域名的托管推送', async () => {
    storage.set(ACCESS_TOKEN, 'outgoing-token');
    const clearNotificationsOnAppOpen = vi.fn();
    loadImWsClient({ clearNotificationsOnAppOpen });
    request.mockResolvedValueOnce({ code: SUCCESS_CODE,
      data: { registrationId: releaseId, environment: 'test', active: false } });
    runAuthKickSideEffect();
    expect(clearNotificationsOnAppOpen).toHaveBeenCalledOnce();
    await flushPromises();
    expect(storage.get(IM_PUSH_BINDING_KEY)).toBe([origin, releaseId, '0'].join('\t'));
    expect(request.mock.calls.map(([options]) => options.method)).toEqual(['DELETE']);
    expect(request.mock.calls[0][0].url).toContain(`/push-binding?registrationId=${activeId}`);
  });
});
