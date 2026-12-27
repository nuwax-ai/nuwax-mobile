import { setImmediate as flushPromises } from 'node:timers/promises';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  listeners: new Map<string, (payload: unknown) => void>(),
  emitted: [] as unknown[],
  navigations: [] as string[],
  cachedUserId: '',
  sessionStamp: 'session-a',
  whoami: vi.fn(),
}));

vi.mock('../../utils/diagnostics/index.uts', () => ({ trackDiagnostic: vi.fn() }));
vi.mock('../../utils/eventBus.uts', () => ({ default: {
  on: (name: string, listener: (payload: unknown) => void) => f.listeners.set(name, listener),
  emit: (_name: string, payload: unknown) => f.emitted.push(payload),
} }));
vi.mock('../../constants/event.constants.uts', () => ({ EVENT_TYPE: {
  ImMessageReceived: 'message', ImCustomEvent: 'custom',
} }));
vi.mock('../../features/voip/integration.uts', () => ({
  isNativeImVoipEnabled: () => false,
  isVoipBusy: () => false,
  showNativeMediaHint: vi.fn(),
}));
vi.mock('../../utils/appLifecycle.uts', () => ({ isAppInBackground: () => false }));
vi.mock('../../utils/im/meetingInviteBanner.uts', () => ({
  hideHandledMeetingInviteBanner: vi.fn(), showMeetingInviteBanner: vi.fn(),
}));
vi.mock('../../utils/imNoticeBar.uts', () => ({ getMyUserIdSync: () => f.cachedUserId }));
vi.mock('../../servers/im.uts', () => ({ apiImWhoami: f.whoami }));
vi.mock('../../servers/imMeeting.uts', () => ({ apiImMeetingInviteHandled: vi.fn() }));
vi.mock('../../utils/apiResponse.uts', () => ({ apiResData: (response: any) => response?.data ?? null }));
vi.mock('../../utils/im/imSessionScope.uts', () => ({ getImSessionStamp: () => f.sessionStamp }));
vi.mock('../../utils/i18n.uts', () => ({ t: (key: string) => key }));
vi.mock('../../utils/i18nParams.uts', () => ({ objectI18nParams: (value: unknown) => value }));

import { bindImCallEvents, clearImCallSession, getImCallSession } from '../../utils/im/imCallSession.uts';

function invitation(senderId: string, callId: string) {
  f.listeners.get('message')?.({
    msgType: 'voip', senderId, senderName: senderId, msgId: `msg-${callId}`, convId: 'conv-1',
    body: { callId, roomName: `room-${callId}`, mediaType: 'audio' },
  });
}

beforeAll(() => {
  vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/message/message' }]);
  vi.stubGlobal('uni', {
    navigateTo: vi.fn(({ url }: { url: string }) => f.navigations.push(url)),
    hideKeyboard: vi.fn(),
    showToast: vi.fn(),
  });
  bindImCallEvents();
});

beforeEach(() => {
  clearImCallSession();
  f.navigations = [];
  f.emitted = [];
  f.cachedUserId = '';
  f.sessionStamp = 'session-a';
  f.whoami.mockReset();
});

describe('H5 multi-device call routing', () => {
  it('requests keyboard dismissal before opening the IM incoming call page', async () => {
    f.cachedUserId = 'alice';
    invitation('bob', 'incoming');
    await flushPromises();
    expect(f.navigations).toEqual(['/subpackages/pages/im-call/im-call']);
    expect(uni.hideKeyboard).toHaveBeenCalledBefore(vi.mocked(uni.navigateTo));
  });

  it('does not present a call echoed from another device of the same account while identity is still loading', async () => {
    f.whoami.mockResolvedValue({ code: '0000', data: { userId: 'alice' } });
    invitation('alice', 'same-account');
    await flushPromises();
    expect(f.whoami).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(f.navigations).toEqual([]);
    expect(getImCallSession().phase).toBe('idle');
  });

  it('does not open a call after the login session changes during identity lookup', async () => {
    let finish: (value: unknown) => void = () => {};
    f.whoami.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    invitation('bob', 'stale-session');
    await flushPromises();
    expect(f.whoami).toHaveBeenCalledOnce();
    f.sessionStamp = 'session-b';
    finish({ code: '0000', data: { userId: 'alice' } });
    await Promise.resolve();
    await Promise.resolve();
    expect(f.navigations).toEqual([]);
    expect(getImCallSession().phase).toBe('idle');
  });
});
