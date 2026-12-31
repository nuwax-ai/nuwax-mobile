import { setImmediate as flushPromises } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  commands: [] as any[],
  events: [] as any[],
  sequence: 0,
  nativeFails: false,
  capabilities: vi.fn(),
  permissions: vi.fn(),
  create: vi.fn(),
  snapshot: vi.fn(),
  claimAudio: vi.fn(),
  startRingback: vi.fn(),
  stopRingback: vi.fn(),
  settings: vi.fn(),
  background: false,
  meetingRoom: '',
  busyBanner: vi.fn(),
  token: 'fixture',
}));
const diagnostics = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock('../../utils/diagnostics/index.uts', () => ({ trackDiagnostic: diagnostics.track }));
vi.mock('vue', () => ({ ref: (value: unknown) => ({ value }) }));
vi.mock('../../servers/voip.uts', () => ({
  apiCallCapabilities: fake.capabilities,
  apiCreateCall: fake.create,
  apiCallSnapshot: fake.snapshot,
  cancelCreatedVoipCall: vi.fn(),
  readVoipDevSession: () => ({ enabled: true }),
  setVoipDevSession: vi.fn(),
  voipSessionConfig: () => ({
    apiBaseUrl: 'http://development.example', accessToken: fake.token,
    userId: 'alice', deviceId: 'a1', development: true,
  }),
}));
vi.mock('../../servers/im.uts', () => ({ apiImWhoami: vi.fn() }));
vi.mock('../../utils/apiResponse.uts', () => ({ apiResData: vi.fn() }));
vi.mock('../../utils/common.uts', () => ({ generateUUID: () => `fixture-${++fake.sequence}` }));
vi.mock('../../utils/im/imSessionScope.uts', () => ({ getImSessionStamp: () => 'fixture-session' }));
vi.mock('../../utils/appPrivacyConsent.uts', () => ({ hasAppPrivacyConsent: () => true }));
vi.mock('../../utils/appLifecycle.uts', () => ({ isAppInBackground: () => fake.background }));
vi.mock('../../utils/meeting/meetingInviteNavigation.uts', () => ({
  openMeetingInvite: vi.fn(), clearMeetingInviteNavigation: vi.fn(), flushMeetingInviteNavigation: vi.fn(),
}));
vi.mock('../../utils/meeting/meetingMedia.uts', () => ({ meetingMediaActiveRoom: () => fake.meetingRoom }));
vi.mock('../../utils/im/busyIncomingBanner.uts', () => ({ showBusyIncomingBanner: fake.busyBanner }));
vi.mock('../../uni_modules/nuwax-voip/utssdk/web/index.uts', () => ({
  executeVoip: (raw: string) => {
    if (fake.nativeFails) throw new Error("uts plugin unavailable");
    fake.commands.push(JSON.parse(raw));
  },
  drainVoipEvents: () => JSON.stringify(fake.events.splice(0)),
  ensureVoipPermissions: fake.permissions,
  openVoipAppSettings: fake.settings,
}));
vi.mock('../../features/voip/audioFocus.uts', () => ({ claimVoipAudio: fake.claimAudio, releaseVoipAudio: vi.fn() }));
vi.mock('../../features/voip/outgoingRingback.uts', () => ({ startOutgoingRingback: fake.startRingback, stopOutgoingRingback: fake.stopRingback }));
vi.mock('../../utils/voice/stopAllSpeechPlayback.uts', () => ({ stopAllSpeechPlayback: vi.fn() }));
vi.mock('../../utils/i18n.uts', () => ({ t: (key: string) => key }));

import { bootstrapVoip, clearVoipSession, dismissNativeMeetingInviteForRoom, getVoipSnapshot, handleVoipInvitation, startVoipCall, answerVoipCall, endVoipCall, voipError, voipAudioRoute, voipAudioRoutes, voipAudioInterrupted, voipPermissionPending, voipPushRegistration, voipSpeaker, setVoipBackground } from '../../features/voip/callManager.uts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('UTSJSONObject', class {});
  vi.stubGlobal('getCurrentPages', () => [{ route: 'subpackages/pages/voip-dev/voip-dev' }]);
  vi.stubGlobal('uni', {
    showToast: vi.fn(),
    showModal: vi.fn(),
    hideKeyboard: vi.fn(),
    navigateTo: vi.fn((options: any) => options.complete()),
  });
  clearVoipSession();
  fake.nativeFails = false;
  fake.commands = []; fake.events = []; fake.token = 'fixture'; fake.background = false; fake.meetingRoom = '';
  fake.capabilities.mockReset().mockResolvedValue({ enabled: true, audio: true, video: true });
  fake.permissions.mockReset().mockResolvedValue(true);
  fake.create.mockReset().mockRejectedValue(new Error('UNEXPECTED_CREATE'));
  fake.snapshot.mockReset().mockRejectedValue(new Error('UNEXPECTED_SNAPSHOT'));
  fake.claimAudio.mockClear();
  fake.startRingback.mockClear(); fake.stopRingback.mockClear();
  fake.busyBanner.mockClear();
  fake.settings.mockClear();
  diagnostics.track.mockClear();
});

afterEach(() => { clearVoipSession(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('ordinary notification invitation', () => {
  function ringingSnapshot() {
    return { callId: 'incoming', convId: 'chat', version: 1, state: 'ringing',
      callerId: 'bob', calleeId: 'alice', callerDeviceId: 'b1', mediaType: 'audio',
      expiresAt: Date.now() + 60_000 };
  }

  it('restores a valid notification and ignores one already past its own deadline', async () => {
    fake.snapshot.mockResolvedValue(ringingSnapshot());
    await handleVoipInvitation('expired', true, '', '', Date.now());
    expect(fake.snapshot).not.toHaveBeenCalled();
    await handleVoipInvitation('incoming', true, '', '', Date.now() + 5000);
    expect(fake.snapshot).toHaveBeenCalledExactlyOnceWith('incoming');
    expect(fake.commands).toContainEqual(expect.objectContaining({ op: 'watch', snapshot: ringingSnapshot() }));
  });

  it('ignores an invitation explicitly addressed to a different account', async () => {
    await handleVoipInvitation('incoming', true, '', '', Date.now() + 5000, 'former-account');
    expect(fake.snapshot).not.toHaveBeenCalled();
    expect(fake.commands.some(command => command.op === 'watch')).toBe(false);
  });
});

async function deliverIncoming(presentation: { nativeIncomingUI: boolean; foregroundIncomingPage: boolean; systemRingingOnly?: boolean } | null = null) {
  const initialized = fake.commands.find(command => command.op === 'initialize');
  fake.events.push({ type: 'snapshot', scope: initialized.scope, ...presentation, snapshot: {
    callId: 'incoming', convId: 'chat', version: 1, state: 'ringing',
    callerId: 'bob', calleeId: 'alice', callerDeviceId: 'b1', mediaType: 'audio',
    expiresAt: Date.now() + 45_000,
  } });
  await vi.advanceTimersByTimeAsync(100);
  expect(getVoipSnapshot()?.callId).toBe('incoming');
}

describe('session-level VoIP push readiness', () => {
  function registration(state: string, nativePush = false, scope?: string) {
    fake.events.push({ type: 'pushRegistration', scope: scope ?? fake.commands.filter(c => c.op === 'initialize').at(-1).scope,
      provider: 'apns', state, nativePush, token: 'must-not-be-exposed' });
  }
  it('clears readiness on identity refresh/logout and ignores an old registration callback', async () => {
    await bootstrapVoip();
    const previous = fake.commands.filter(c => c.op === 'initialize').at(-1).scope;
    registration('registered', true); await vi.advanceTimersByTimeAsync(100);
    fake.token = 'refreshed-fixture'; await bootstrapVoip();
    expect(voipPushRegistration.value).toEqual({ provider: '', state: 'unknown', serverReady: false });
    registration('registered', true, previous); await vi.advanceTimersByTimeAsync(100);
    expect(voipPushRegistration.value.state).toBe('unknown');
    registration('registered', true); await vi.advanceTimersByTimeAsync(100);
    clearVoipSession();
    expect(voipPushRegistration.value).toEqual({ provider: '', state: 'unknown', serverReady: false });
  });
});

describe('outgoing call races', () => {
  it('does not start a 1v1 call while a meeting is connected', async () => {
    fake.meetingRoom = 'meeting-1';
    await startVoipCall('chat', 'audio');
    expect(fake.capabilities).not.toHaveBeenCalled();
    expect(fake.permissions).not.toHaveBeenCalled();
    expect(fake.create).not.toHaveBeenCalled();
    expect(uni.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Mobile.Voip.busy' }));
  });

  it('offers system settings after a denied outgoing permission without creating a call', async () => {
    fake.permissions.mockResolvedValue(false);
    await startVoipCall('chat', 'audio');
    expect(fake.create).not.toHaveBeenCalled();
    const modal = vi.mocked(uni.showModal).mock.calls[0][0];
    expect(modal.confirmText).toBe('Mobile.Voip.openSettings');
    expect(fake.settings).not.toHaveBeenCalled();
    modal.success({ confirm: false }); expect(fake.settings).not.toHaveBeenCalled();
    modal.success({ confirm: true }); expect(fake.settings).toHaveBeenCalledOnce();
  });
  it('creates and watches a call after capability and permission checks', async () => {
    fake.create.mockResolvedValue({
      callId: 'outgoing', convId: 'chat', version: 1, state: 'ringing',
      callerId: 'alice', calleeId: 'bob', callerDeviceId: 'a1', mediaType: 'audio',
      expiresAt: Date.now() + 45_000,
    });
    await startVoipCall('chat', 'audio');
    expect(fake.permissions).toHaveBeenCalledWith('audio');
    expect(fake.create).toHaveBeenCalledOnce();
    expect(fake.commands).toContainEqual(expect.objectContaining({ op: 'watch', snapshot: expect.objectContaining({ callId: 'outgoing' }) }));
    expect(getVoipSnapshot()?.callId).toBe('outgoing');
    expect(fake.startRingback).not.toHaveBeenCalled();
  });

  it('stops outgoing ringback on acceptance, cancellation and background, and resumes only while dialing', async () => {
    const call = { callId: 'outgoing', convId: 'chat', version: 1, state: 'ringing',
      callerId: 'alice', calleeId: 'bob', callerDeviceId: 'a1', mediaType: 'audio', expiresAt: Date.now() + 45_000 };
    fake.create.mockResolvedValue(call);
    await startVoipCall('chat', 'audio');
    const scope = fake.commands.find(command => command.op === 'initialize').scope;
    fake.events.push(
      { type: 'audioRoutePending', scope, callId: 'outgoing', enabled: true },
      { type: 'audioRoute', scope, callId: 'outgoing', selected: 'earpiece' },
      { type: 'connected', scope, callId: 'outgoing' },
      { type: 'audioRoutePending', scope, callId: 'outgoing', enabled: false },
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(fake.startRingback).toHaveBeenCalledWith('outgoing');
    fake.stopRingback.mockClear();
    setVoipBackground(true);
    expect(fake.stopRingback).toHaveBeenCalled();
    setVoipBackground(false);
    expect(fake.startRingback).toHaveBeenCalledTimes(2);
    endVoipCall();
    fake.startRingback.mockClear();
    setVoipBackground(false);
    expect(fake.startRingback).not.toHaveBeenCalled();
    fake.events.push({ type: 'snapshot', scope, snapshot: { ...call, version: 2, state: 'connecting' } });
    fake.stopRingback.mockClear();
    await vi.advanceTimersByTimeAsync(100);
    expect(fake.stopRingback).toHaveBeenCalled();
    expect(fake.startRingback).not.toHaveBeenCalled();
  });

  it.each([['audio', 'speaker', 'earpiece'], ['video', 'earpiece', 'speaker']])(
    'waits for the default %s output before playing the waiting sound', async (media, wrong, correct) => {
      fake.create.mockResolvedValue({ callId: 'outgoing', convId: 'chat', version: 1, state: 'ringing',
        callerId: 'alice', calleeId: 'bob', callerDeviceId: 'a1', mediaType: media, expiresAt: Date.now() + 45_000 });
      await startVoipCall('chat', media);
      const scope = fake.commands.find(command => command.op === 'initialize').scope;
      fake.events.push(
        { type: 'audioRoutePending', scope, callId: 'outgoing', enabled: true },
        { type: 'audioRoute', scope, callId: 'outgoing', selected: wrong },
        { type: 'connected', scope, callId: 'outgoing' },
        { type: 'audioRoutePending', scope, callId: 'outgoing', enabled: false },
      );
      await vi.advanceTimersByTimeAsync(100);
      expect(fake.startRingback).not.toHaveBeenCalled();
      fake.events.push({ type: 'audioRoute', scope, callId: 'outgoing', selected: correct });
      await vi.advanceTimersByTimeAsync(100);
      expect(fake.startRingback).toHaveBeenCalledWith('outgoing');
    },
  );

  it('drops a capability response after logout before requesting permissions or audio', async () => {
    const capability = deferred<any>();
    fake.capabilities.mockReturnValue(capability.promise);
    const pending = startVoipCall('chat', 'audio');
    await flushPromises();
    expect(fake.capabilities).toHaveBeenCalled();
    clearVoipSession();
    capability.resolve({ enabled: true, audio: true });
    await pending;
    expect(fake.permissions).not.toHaveBeenCalled();
    expect(fake.claimAudio).not.toHaveBeenCalled();
    expect(fake.create).not.toHaveBeenCalled();
  });

});

describe('incoming actions and event isolation', () => {
  async function incoming() { await bootstrapVoip(); await deliverIncoming(); }
  function event(value: any) { fake.events.push({ scope: fake.commands.find(c => c.op === 'initialize').scope, ...value }); }

  it('requests keyboard dismissal before opening the foreground incoming call page', async () => {
    await bootstrapVoip();
    await deliverIncoming({ nativeIncomingUI: false, foregroundIncomingPage: true });
    expect(uni.hideKeyboard).toHaveBeenCalledOnce();
    expect(uni.navigateTo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      url: '/subpackages/pages/voip-call/voip-call',
    }));
    expect(uni.hideKeyboard).toHaveBeenCalledBefore(vi.mocked(uni.navigateTo));
  });

  it.each([['mediaFailed', 'mediaFailed'], ['ended', 'ended'], ['sensitive-data', 'other']])(
    'records only approved native end reasons (%s)', async (reason, expected) => {
      await incoming();
      event({ type: 'localEnded', callId: 'incoming', reason });
      await vi.advanceTimersByTimeAsync(100);
      expect(diagnostics.track).toHaveBeenCalledWith('media.session.end',
        expect.objectContaining({ fields: expect.stringContaining(` reason=${expected} `) }));
    });

  it('does not accept a call that ended during the permission request', async () => {
    await incoming(); const permission = deferred<boolean>(); fake.permissions.mockReturnValue(permission.promise);
    const answering = answerVoipCall('audio');
    event({ type: 'localEnded', callId: 'incoming', reason: 'remoteCancelled' }); await vi.advanceTimersByTimeAsync(100);
    permission.resolve(true); await answering;
    expect(fake.commands.filter(c => c.action === 'accept')).toHaveLength(0);
    expect(getVoipSnapshot()?.state).toBe('ended');
  });
  it('does not request video capture for an audio-only incoming call', async () => {
    await incoming(); await answerVoipCall('video');
    expect(fake.permissions).not.toHaveBeenCalled();
  });
  it('accepts a video call with microphone permission even when camera permission is denied', async () => {
    await incoming();
    event({ type: 'snapshot', snapshot: { ...getVoipSnapshot(), version: 2, mediaType: 'video' } });
    await vi.advanceTimersByTimeAsync(100);
    fake.permissions.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await answerVoipCall('video');
    expect(fake.permissions.mock.calls).toEqual([['audio'], ['video']]);
    expect(fake.commands).toContainEqual(expect.objectContaining({ op: 'action', action: 'accept', answerMediaType: 'video', callId: 'incoming' }));
    expect(voipError.value).toBe('');
  });
  it('resets permissions, interruption and routes at terminal cleanup', async () => {
    await incoming();
    event({ type: 'permissionPending', callId: 'incoming' });
    event({ type: 'speaker', callId: 'incoming', enabled: true });
    event({ type: 'audioRoutes', callId: 'incoming', routes: [{ id: 'speaker', kind: 'speaker' }], selected: 'speaker' });
    event({ type: 'audioInterrupted', callId: 'incoming', enabled: true });
    await vi.advanceTimersByTimeAsync(100);
    expect(voipAudioRoutes.value).toHaveLength(1); expect(voipPermissionPending.value).toBe(true); expect(voipAudioInterrupted.value).toBe(true);
    expect(voipSpeaker.value).toBe(true);
    expect(voipAudioRoute.value).toBe('speaker');
    event({ type: 'localEnded', callId: 'incoming', reason: 'permissionRequired' });
    await vi.advanceTimersByTimeAsync(100);
    expect(voipAudioRoutes.value).toEqual([]); expect(voipPermissionPending.value).toBe(false); expect(voipAudioInterrupted.value).toBe(false);
    expect(voipSpeaker.value).toBe(false);
    expect(voipAudioRoute.value).toBe('');
  });
});

describe('native diagnostics forwarding', () => {
  it('forwards control, incoming and expiry stages with their numeric value', async () => {
    await bootstrapVoip();
    const scope = fake.commands.find(c => c.op === 'initialize').scope;
    fake.events.push(
      { type: 'nativeDiagnostic', scope, stage: 'control', result: 'authenticated', action: 'none', category: 'other', background: true, observedAt: Date.now(), value: 0 },
      { type: 'nativeDiagnostic', scope, stage: 'incoming', result: 'push', action: 'none', category: 'snapshot', background: true, observedAt: Date.now(), value: 0 },
      { type: 'nativeDiagnostic', scope, stage: 'expiry', result: 'paused', action: 'none', category: 'snapshot', background: false, observedAt: Date.now(), value: 65000 },
      { type: 'nativeDiagnostic', scope, stage: 'signal', result: 'unknown_stage_value', action: 'answered', category: 'other', background: false, observedAt: Date.now(), value: 0 },
    );
    await vi.advanceTimersByTimeAsync(100);
    const fields = diagnostics.track.mock.calls
      .filter(call => call[0] == 'media.native')
      .map(call => call[1]?.fields ?? '');
    expect(fields.some(value => value.includes('stage=control result=authenticated'))).toBe(true);
    expect(fields.some(value => value.includes('stage=incoming result=push'))).toBe(true);
    expect(fields.some(value => value.includes('stage=expiry result=paused') && value.includes('value=65000'))).toBe(true);
    expect(fields.some(value => value.includes('unknown_stage_value'))).toBe(false);
  });

  it('exports microphone recovery stages and retry numbers only from the current scope', async () => {
    await bootstrapVoip();
    const scope = fake.commands.find(c => c.op === 'initialize').scope;
    const mic = { type: 'nativeDiagnostic', scope, stage: 'microphone', background: true, mediaAttempt: 4 };
    fake.events.push(
      { ...mic, result: 'room_connected' },
      { ...mic, result: 'foreground_timeout', value: 1, callId: 'raw-call-id' },
      { ...mic, result: 'track_published', value: 2 },
      { ...mic, result: 'capture_stalled', tx: 50, signal: 0, rx: 72, callId: 'sensitive' },
      { ...mic, result: 'flow', tx: 'secret', signal: 0, rx: 72 },
      { ...mic, scope: 'old-scope', result: 'capture_resume' },
      { ...mic, scope: 'old-scope', result: 'sdk_failed', value: 3 },
      { ...mic, result: 'raw-sdk-error' },
    );
    await vi.advanceTimersByTimeAsync(100);
    const fields = diagnostics.track.mock.calls.filter(call => call[0] === 'media.native').map(call => call[1]?.fields);
    expect(fields).toEqual([
      'stage=microphone result=room_connected background=1 native_attempt=4',
      'stage=microphone result=foreground_timeout background=1 native_attempt=4 try=1',
      'stage=microphone result=track_published background=1 native_attempt=4 try=2',
      'stage=microphone result=capture_stalled background=1 native_attempt=4 tx=50 signal=0 rx=72',
      'stage=microphone result=flow background=1 native_attempt=4',
    ]);
  });

  it('exports only recognized call signal comparison values', async () => {
    await bootstrapVoip();
    const scope = fake.commands.find(c => c.op === 'initialize').scope;
    const signal = { type: 'nativeDiagnostic', scope, stage: 'signal', result: 'unmatched', action: 'decline' };
    fake.events.push(
      { ...signal, comparison: { state: 'ringing', convId: 'same', callId: 'different', msgId: 'missing_signal' } },
      { ...signal, comparison: { state: 'none', convId: 'missing_local', callId: 'raw-call-id', msgId: 'missing_both' } },
    );
    await vi.advanceTimersByTimeAsync(100);
    const fields = diagnostics.track.mock.calls.filter(call => call[0] === 'media.native.signal_match').map(call => call[1]?.fields);
    expect(fields[0]).toContain('local_state=ringing conv_id_match=same call_id_match=different msg_id_match=missing_signal');
    expect(fields[1]).toContain('local_state=none conv_id_match=missing_local msg_id_match=missing_both');
    expect(fields[1]).not.toContain('raw-call-id');
  });

  it('exports searchable signal and local IDs only for the current scope', async () => {
    await bootstrapVoip();
    const scope = fake.commands.find(c => c.op === 'initialize').scope;
    const longCallId = 'x'.repeat(128);
    const comparison = {
      state: 'ringing', convId: 'same', callId: 'different', msgId: 'missing_signal',
      signal: { convId: '10000000000000000001', callId: longCallId, msgId: 'invalid id', userId: 'account' },
      local: { convId: '10000000000000000001', callId: 'local-call', msgId: '10000000000000000002' },
    };
    const signal = { type: 'nativeDiagnostic', scope, stage: 'signal', result: 'unmatched', action: 'decline', comparison };
    fake.events.push(signal, { ...signal, scope: 'old-scope' });
    await vi.advanceTimersByTimeAsync(100);
    const fields = diagnostics.track.mock.calls.filter(call => call[0] === 'media.native.signal_ids').map(call => call[1]?.fields);
    expect(fields).toEqual([
      'result=unmatched action=decline side=signal conv_id=10000000000000000001 call_id=' + longCallId,
      'result=unmatched action=decline side=local conv_id=10000000000000000001 call_id=local-call msg_id=10000000000000000002',
    ]);
  });

  it('marks a ringing snapshot that arrives already past its deadline', async () => {
    await bootstrapVoip();
    const scope = fake.commands.find(c => c.op === 'initialize').scope;
    fake.events.push({ type: 'snapshot', scope, nativeIncomingUI: true, snapshot: {
      callId: 'stale', convId: 'chat', version: 1, state: 'ringing',
      callerId: 'bob', calleeId: 'alice', callerDeviceId: 'b1', mediaType: 'audio',
      expiresAt: Date.now() - 1,
    } });
    await vi.advanceTimersByTimeAsync(100);
    const snapshotLog = diagnostics.track.mock.calls.find(call => call[0] == 'voip.native.snapshot');
    expect(snapshotLog?.[1]?.fields).toContain('expired=1');
  });
});

describe('native plugin unavailable', () => {
  it('retries initialization after a failed native call for the same session', async () => {
    fake.nativeFails = true;
    await expect(bootstrapVoip()).rejects.toThrow('uts plugin unavailable');
    fake.nativeFails = false;
    await bootstrapVoip();
    expect(fake.commands.filter(command => command.op === 'initialize')).toHaveLength(1);
  });
});

describe('meeting invitation cleanup', () => {
  it('asks the native layer to stop the matching room ringtone after bootstrap', async () => {
    await bootstrapVoip();
    dismissNativeMeetingInviteForRoom('  room-123  ');
    expect(fake.commands.at(-1)).toMatchObject({ op: 'dismissMeetingInvite', roomName: 'room-123' });
  });

});
