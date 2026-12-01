import { beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ request: vi.fn(), detail: vi.fn(), contacts: vi.fn(), me: vi.fn(), stamp: 'a' }));
vi.mock('../../servers/useRequest.uts', () => ({ default: f.request }));
vi.mock('../../servers/im.uts', () => ({ apiImConvDetail: f.detail, apiImContacts: f.contacts, apiImWhoami: f.me,
  getImDeviceId: () => 'physical-device', imDevicePlatform: () => 'android' }));
vi.mock('../../utils/apiResponse.uts', () => ({ apiResCode: (r: any) => r?.code, apiResData: (r: any) => r?.data }));
vi.mock('../../utils/im/imSessionScope.uts', () => ({ getImSessionStamp: () => f.stamp }));
import { createImVoipCall, imVoipCapabilities } from '../../servers/voipIm.uts';
const uid = '1987654321098765432', peer = '1987654321098765433', conv = '1987654321098765434';
beforeEach(() => {
  vi.resetAllMocks(); f.stamp = 'a';
  f.detail.mockResolvedValue({ code: '0000', data: { convType: 1, peerUserId: peer, peerName: 'Peer', peerSubjectType: 1 } });
  f.contacts.mockResolvedValue({ code: '0000', data: { items: [{ userId: peer, subjectType: 1 }] } });
  f.me.mockResolvedValue({ code: '0000', data: { userId: uid } });
  f.request.mockResolvedValue({ code: '0000', data: { name: 'call-c1' } });
});
describe('actual IM backend adapter', () => {
  it('creates only a two-person RTC room, preserving all int64 IDs; native join sends the invitation', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    vi.spyOn(Math, 'random').mockReturnValue(0.12345678);
    const call = await createImVoipCall(conv, 'video', 'c1');
    const roomName = `im-${conv}-${(1_700_000_000_000).toString(36)}-${Math.floor(0.12345678 * 100000000).toString(36)}`;
    expect(call).toMatchObject({ protocol: 'im-voip-v1', callId: 'c1', roomName, msgId: '', convId: conv, callerId: uid, calleeId: peer, mediaType: 'video', state: 'ringing' });
    expect(call.expiresAt).toBeGreaterThan(Date.now() + 59000);
    expect(f.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: '/api/instant-message/meetings/rtc/rooms', data: { name: roomName, maxParticipants: 2, emptyTimeoutSeconds: 120, platform: 'android', deviceId: 'physical-device' } }));
  });
  it('uses the configured peer avatar for outbound voice and video calls', async () => {
    f.contacts.mockResolvedValue({ code: '0000', data: { items: [{ userId: peer, subjectType: 1, avatar: '/api/f/contact.png' }] } });
    f.detail.mockResolvedValueOnce({ code: '0000', data: { convType: 1, peerUserId: peer, peerAvatar: '/api/f/profile.png' } });
    expect((await createImVoipCall(conv, 'video', 'c1')).calleeAvatar).toBe('/api/f/profile.png');
    expect((await createImVoipCall(conv, 'audio', 'c2')).calleeAvatar).toBe('/api/f/contact.png');
  });
  it.each([2, 4])('does not enable group/space conversations (%s)', async convType => {
    f.detail.mockResolvedValue({ code: '0000', data: { convType, peerUserId: peer } });
    expect((await imVoipCapabilities(conv)).enabled).toBe(false);
  });
  it('advertises audio only for an explicitly identified agent peer', async () => {
    f.detail.mockResolvedValue({ code: '0000', data: { convType: 1, peerUserId: peer, peerName: 'Agent', peerSubjectType: 2 } });
    f.contacts.mockResolvedValue({ code: '0000', data: { items: [] } });
    const caps = await imVoipCapabilities(conv);
    expect(caps).toMatchObject({ enabled: true, audio: true, video: false, peerId: peer });
    await expect(createImVoipCall(conv, 'video', 'c1')).rejects.toThrow('CALL_MEDIA_UNSUPPORTED');
    expect(f.request).not.toHaveBeenCalled();
  });
  it('sends an agent voice invitation immediately after room creation with the native retry idempotency key', async () => {
    const sentAt = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(sentAt + 250);
    f.detail.mockResolvedValue({ code: '0000', data: { convType: 1, peerUserId: peer, peerName: 'Agent', peerSubjectType: 2 } });
    f.contacts.mockResolvedValue({ code: '0000', data: { items: [] } });
    f.request
      .mockResolvedValueOnce({ code: '0000', data: { name: 'created-room' } })
      .mockResolvedValueOnce({ code: '0000', data: { msgId: '1987654321098765999', sendTime: sentAt } });
    const call = await createImVoipCall(conv, 'audio', 'call-agent-1');
    expect(call).toMatchObject({ msgId: '1987654321098765999', mediaType: 'audio', state: 'ringing' });
    expect(call.expiresAt).toBe(sentAt + 60000);
    expect(f.request).toHaveBeenCalledTimes(2);
    const invitation = f.request.mock.calls[1][0];
    expect(invitation).toMatchObject({ url: '/api/instant-message/messages', method: 'POST', suppressErrorToast: true, timeout: 3000 });
    expect(invitation.data).toContain(`"convId":${conv}`);
    expect(JSON.parse(invitation.data)).toMatchObject({
      msgType: 'voip', clientMsgId: 'call-agent-1', deviceId: 'physical-device',
      body: { callId: 'call-agent-1', mediaType: 'audio', roomName: call.roomName },
    });
  });
  it('falls back to the native post-join invitation when the early agent invitation fails', async () => {
    f.detail.mockResolvedValue({ code: '0000', data: { convType: 1, peerUserId: peer, peerName: 'Agent', peerSubjectType: 2 } });
    f.contacts.mockResolvedValue({ code: '0000', data: { items: [] } });
    f.request.mockResolvedValueOnce({ code: '0000', data: { name: 'created-room' } }).mockRejectedValueOnce(new Error('timeout'));
    await expect(createImVoipCall(conv, 'audio', 'call-agent-2')).resolves.toMatchObject({ msgId: '', state: 'ringing' });
  });
  it('uses an explicit non-human contact type when conversation detail lacks the subject type', async () => {
    f.detail.mockResolvedValue({ code: '0000', data: { convType: 1, peerUserId: peer, peerName: 'Agent' } });
    f.contacts.mockResolvedValue({ code: '0000', data: { items: [{ userId: peer, subjectType: 2 }] } });
    expect(await imVoipCapabilities(conv)).toMatchObject({ enabled: true, audio: true, video: false });
  });
  it('does not advertise capabilities when neither source identifies the peer subject', async () => {
    f.detail.mockResolvedValue({ code: '0000', data: { convType: 1, peerUserId: peer, peerName: 'Unknown' } });
    f.contacts.mockResolvedValue({ code: '0000', data: { items: [{ userId: peer }] } });
    expect((await imVoipCapabilities(conv)).audio).toBe(false);
    await expect(createImVoipCall(conv, 'audio', 'c1')).rejects.toThrow('CALL_MEDIA_UNSUPPORTED');
    expect(f.request).not.toHaveBeenCalled();
  });
  it('does not offer or create a call between two devices of the same account', async () => {
    f.detail.mockResolvedValue({ code: '0000', data: { convType: 1, peerUserId: uid } });
    f.contacts.mockResolvedValue({ code: '0000', data: { items: [{ userId: uid, subjectType: 1 }] } });
    expect((await imVoipCapabilities(conv)).enabled).toBe(false);
    await expect(createImVoipCall(conv, 'audio', 'c1')).rejects.toThrow('CALL_MEDIA_UNSUPPORTED');
    expect(f.request).not.toHaveBeenCalled();
  });
  it('does not create a room after an account switch during eligibility lookup', async () => {
    f.contacts.mockImplementation(async () => { f.stamp = 'b'; return { code: '0000', data: { items: [{ userId: peer, subjectType: 1 }] } }; });
    await expect(createImVoipCall(conv, 'audio', 'c1')).rejects.toThrow('CALL_SESSION_CHANGED');
    expect(f.request).not.toHaveBeenCalled();
  });
  it('does not turn a failed room creation into a ringing call', async () => {
    f.request.mockResolvedValue({ code: 'IM_10503', data: null });
    await expect(createImVoipCall(conv, 'audio', 'c1')).rejects.toThrow('CALL_SERVICE_UNAVAILABLE');
  });
});
