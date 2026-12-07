import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  stamp: 'account-a', loggedIn: true, background: false, stage: { value: 'main' },
  lookup: vi.fn(), banner: vi.fn(), onClear: null as null | (() => void),
}));
vi.mock('@/servers/meetingInviteCloud', () => ({ apiMeetingInviteCloud: state.lookup }));
vi.mock('@/utils/appEntryState', () => ({ appEntryStage: state.stage, hasAppEntryToken: () => state.loggedIn }));
vi.mock('@/utils/appLifecycle', () => ({ isAppInBackground: () => state.background }));
vi.mock('@/utils/eventBus', () => ({ default: { on: (_key: string, callback: () => void) => { state.onClear = callback; } } }));
vi.mock('@/utils/im/imSessionScope', () => ({ IM_SESSION_CLEARED: 'cleared', getImSessionStamp: () => state.stamp }));
vi.mock('@/utils/im/meetingInviteBanner', () => ({ showMeetingInviteBanner: state.banner }));

import { routeMeetingLiveActivity } from '../../utils/meeting/liveActivityNavigation.uts';

beforeEach(() => {
  state.onClear?.();
  state.stamp = 'account-a'; state.loggedIn = true; state.background = false; state.stage.value = 'main';
  state.lookup.mockReset(); state.banner.mockReset();
  vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/tab-shell/tab-shell' }]);
});

describe('meeting activity navigation', () => {
  const id = 'mc-' + '1'.repeat(32);
  const link = `nuwax://activity?kind=meeting&id=${id}`;
  const invitation = () => ({ code: '0000', data: { inviteId: id, roomName: 'room-1', title: 'Team',
    fromName: 'Alice', mediaType: 'video', sentAt: Date.now() } });

  it('only presents an invitation returned by the authenticated cloud lookup', async () => {
    state.lookup.mockResolvedValue(invitation());
    expect(routeMeetingLiveActivity(link)).toBe(true);
    await vi.waitFor(() => expect(state.banner).toHaveBeenCalledOnce());
    expect(state.lookup).toHaveBeenCalledWith({ meetingAction: 'lookup', inviteId: id });
    expect(state.banner.mock.calls[0][0]).toMatchObject({ inviteId: id, roomName: 'room-1', senderName: 'Alice' });
  });

  it('drops an in-flight lookup after an account switch', async () => {
    let resolve!: (value: unknown) => void;
    state.lookup.mockReturnValue(new Promise(done => { resolve = done; }));
    const otherId = 'mc-' + '2'.repeat(32);
    routeMeetingLiveActivity(`nuwax://activity?kind=meeting&id=${otherId}`);
    state.stamp = 'account-b'; state.onClear?.();
    resolve({ code: '0000', data: { ...invitation().data, inviteId: otherId } });
    await new Promise(done => setTimeout(done, 0));
    expect(state.banner).not.toHaveBeenCalled();
  });

  it('does not fetch when logged out or when the URL contains unexpected fields', () => {
    state.loggedIn = false;
    expect(routeMeetingLiveActivity(`nuwax://activity?kind=meeting&id=mc-${'3'.repeat(32)}`)).toBe(true);
    expect(routeMeetingLiveActivity(link + '&room=forged')).toBe(false);
    expect(state.lookup).not.toHaveBeenCalled();
  });
});
