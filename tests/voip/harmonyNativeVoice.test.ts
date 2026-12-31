import { setImmediate as flushPromises } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const kits = vi.hoisted(() => ({
  bridge: { current: { callId: 'voice-call', mediaType: 'audio' }, nativeVoiceCallId: 'voice-call',
    background: false, mediaForeground: false, nativeId: 'system-call', microphone: true, generation: 0,
    mediaEvent: vi.fn(), microphoneDiagnostic: vi.fn() },
  permission: vi.fn(),
  systemMuted: vi.fn(),
  createAVSession: vi.fn(),
  rtcRead: vi.fn(),
  rtcWrite: vi.fn(),
  rtcStop: vi.fn(),
  createCapturer: vi.fn(),
  createRenderer: vi.fn(),
  startBackground: vi.fn(),
  taskOn: vi.fn(),
  taskOff: vi.fn(),
  stopBackground: vi.fn(),
  makeWantAgent: vi.fn(async (_info: unknown) => ({})),
  makeId: vi.fn(),
  rtcStatus: vi.fn(),
  rtcMute: vi.fn(),
}));
vi.mock('@kit.AVSessionKit', () => ({ avSession: {
  createAVSession: kits.createAVSession, CallState: { CALL_STATE_ACTIVE: 2 },
} }));
vi.mock('@kit.BasicServicesKit', () => ({}));
vi.mock('@kit.AbilityKit', () => ({ abilityAccessCtrl: {
  createAtManager: () => ({ checkAccessTokenSync: kits.permission }),
}, wantAgent: {
  getWantAgent: kits.makeWantAgent,
  OperationType: { START_ABILITY: 0 },
  WantAgentFlags: { UPDATE_PRESENT_FLAG: 0 },
} }));
vi.mock('@kit.ArkTS', () => ({ util: { generateRandomUUID: kits.makeId } }));
vi.mock('@kit.AudioKit', () => ({ audio: {
  getAudioManager: () => ({ getVolumeManager: () => ({
    getVolumeGroupManagerSync: () => ({ isMicrophoneMuteSync: kits.systemMuted }),
  }) }),
  AudioState: { STATE_RUNNING: 2, STATE_STOPPED: 3, STATE_RELEASED: 4, STATE_PAUSED: 5 },
  InterruptHint: { INTERRUPT_HINT_RESUME: 1, INTERRUPT_HINT_PAUSE: 2, INTERRUPT_HINT_STOP: 3,
    INTERRUPT_HINT_MUTE: 6, INTERRUPT_HINT_UNMUTE: 7 },
  AudioDataCallbackResult: { VALID: 1, INVALID: 0 },
  createAudioCapturer: kits.createCapturer,
  createAudioRenderer: kits.createRenderer,
  AudioSamplingRate: { SAMPLE_RATE_48000: 48000 },
  AudioChannel: { CHANNEL_1: 1 },
  AudioSampleFormat: { SAMPLE_FORMAT_S16LE: 1 },
  AudioEncodingType: { ENCODING_TYPE_RAW: 0 },
  SourceType: { SOURCE_TYPE_VOICE_COMMUNICATION: 1 },
  StreamUsage: { STREAM_USAGE_VOICE_COMMUNICATION: 1 },
} }));
vi.mock('@kit.BackgroundTasksKit', () => ({ backgroundTaskManager: {
  BackgroundMode: { VOIP: 1 },
  on: kits.taskOn,
  off: kits.taskOff,
  startBackgroundRunning: kits.startBackground,
  stopBackgroundRunning: kits.stopBackground,
} }));
vi.mock('@uni_modules/nuwax-voip', () => ({ VoipBridge: kits.bridge }));
vi.mock('@uni_modules/nuwax-livekit', async () => ({
  ...await import('../../uni_modules/nuwax-livekit/utssdk/app-harmony/HarmonyMicrophone.ets'),
  ...await import('../../uni_modules/nuwax-livekit/utssdk/app-harmony/HarmonyCallSession.ets'),
  ...await import('../../uni_modules/nuwax-livekit/utssdk/app-harmony/EntryVoipBackgroundTask.ets'),
}));
vi.mock('libnuwax_harmony_rtc.so', () => ({ default: {
  start: () => 1, stop: kits.rtcStop, mute: kits.rtcMute, status: kits.rtcStatus, writePcm: kits.rtcWrite, readPcm: kits.rtcRead,
} }));

import { HarmonyNativeVoice } from '../../scripts/voip-native/harmony-voice-qa/HarmonyNativeVoice.ets';
import { EntryVoipBackgroundTask } from '../../uni_modules/nuwax-livekit/utssdk/app-harmony/EntryVoipBackgroundTask.ets';

it('does not hold a late proximity lock after leaving the call screen', async () => {
  const raw = readFileSync(new URL('../../scripts/voip-native/harmony/NuwaxVoipMedia.ets', import.meta.url), 'utf8');
  const source = raw.slice(raw.indexOf('class CallProximityLock'), raw.indexOf('class MediaProxy'));
  let grant!: (value: object) => void;
  const create = vi.fn(() => new Promise<object>(resolve => { grant = resolve; }));
  const Lock = vm.runInNewContext(stripTypeScriptTypes(source) + '\nCallProximityLock;', {
    runningLock: { RunningLockType: { PROXIMITY_SCREEN_CONTROL: 2 }, isSupported: () => true, create },
  });
  const proximity = new Lock();
  const hold = vi.fn();
  const unhold = vi.fn();
  const isHolding = vi.fn(() => false);
  proximity.update(true);
  proximity.update(true);
  expect(create).toHaveBeenCalledOnce();
  proximity.update(false);
  grant({ hold, unhold, isHolding });
  await new Promise(resolve => setImmediate(resolve));
  expect(hold).not.toHaveBeenCalled();

  proximity.update(true);
  expect(hold).toHaveBeenCalledExactlyOnceWith(-1);
  isHolding.mockReturnValue(true);
  proximity.update(false);
  expect(unhold).toHaveBeenCalledOnce();
});

function audioResource() {
  return { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), release: vi.fn(async () => {}),
    setWillMuteWhenInterrupted: vi.fn(async () => {}), on: vi.fn(), off: vi.fn() };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

const context = { applicationInfo: { accessTokenId: 4 }, abilityInfo: { bundleName: 'com.nuwax.fixture', moduleName: 'entry' } } as Parameters<typeof HarmonyNativeVoice.start>[0];
const startCall = () => HarmonyNativeVoice.start(context, 'voice-call', 'wss://rtc.example.test', 'fixture');
const capturer = audioResource(), renderer = audioResource();

beforeEach(() => {
  vi.clearAllMocks();
  kits.bridge.current = { callId: 'voice-call', mediaType: 'audio' };
  kits.bridge.background = false;
  kits.bridge.mediaForeground = false;
  kits.permission.mockReturnValue(0);
  kits.systemMuted.mockReturnValue(false);
  kits.createAVSession.mockReset().mockResolvedValue({ setAVCallState: vi.fn(), activate: vi.fn(), destroy: vi.fn() });
  kits.bridge.nativeVoiceCallId = 'voice-call';
  kits.bridge.microphone = true;
  kits.makeId.mockReset().mockReturnValue('491a4fb1-fdde-4d52-bb37-767044110e00');
  kits.createCapturer.mockReset().mockResolvedValue(capturer);
  kits.createRenderer.mockReset().mockResolvedValue(renderer);
  kits.startBackground.mockReset().mockResolvedValue(undefined);
  kits.stopBackground.mockReset().mockResolvedValue(undefined);
  kits.rtcStatus.mockReset().mockReturnValue(0);
});

describe('Harmony one-to-one voice microphone', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(async () => {
    await HarmonyNativeVoice.stop();
    vi.useRealTimers();
  });

  async function connect(failedActivations = 0) {
    const stats = [1, 0, 0, 0, 0, 0, 0, 3];
    kits.rtcStatus.mockImplementation((_handle, field) => stats[field]);
    kits.rtcWrite.mockImplementation((_handle, data: ArrayBuffer) => {
      stats[2]++;
      if (new Int16Array(data)[0]) stats[4]++;
    });
    const controller = { isActive: vi.fn(async () => true), destroy: vi.fn() };
    const av = { setAVCallState: vi.fn(), activate: vi.fn(), getController: async () => controller, destroy: vi.fn() };
    for (let i = 0; i < failedActivations; i++) av.activate.mockRejectedValueOnce(new Error('unavailable'));
    kits.createAVSession.mockResolvedValue(av);
    kits.startBackground.mockResolvedValueOnce({ continuousTaskId: 61 });
    const emit = (name: string, value: unknown) => capturer.on.mock.calls.find(([key]) => name === key)![1](value);
    const frame = (sound = true) => {
      emit('readData', new Int16Array([sound ? 900 : 0]).buffer);
      renderer.on.mock.calls.find(([key]) => key === 'writeData')![1](new ArrayBuffer(100));
      stats[3]++;
    };
    const system = (name: string, info: object) => kits.taskOn.mock.calls.find(([key]) => name === key)![1](info);
    await startCall();
    if (kits.bridge.current.mediaType === 'audio') emit('stateChange', 2);
    await vi.advanceTimersByTimeAsync(120);
    kits.bridge.background = true;
    return { stats, frame, emit, system, av, controller };
  }

  it('resumes the same microphone after 20 minutes in background without interrupting playback or signalling another answer', async () => {
    const { frame, emit, av, stats } = await connect();
    const timer = setInterval(frame, 400);
    vi.advanceTimersByTime(20 * 60_000);
    clearInterval(timer);
    expect(capturer.start).toHaveBeenCalledOnce();
    expect(av.activate).toHaveBeenCalledOnce();
    expect(kits.createAVSession).toHaveBeenCalledOnce();
    emit('stateChange', 3);
    const incoming = renderer.on.mock.calls.find(([key]) => key === 'writeData')![1];
    const playback = setInterval(() => { incoming(new ArrayBuffer(100)); stats[3]++; }, 400);
    await vi.advanceTimersByTimeAsync(4500);
    clearInterval(playback);
    expect(capturer.start).toHaveBeenCalledTimes(2);
    expect(kits.rtcRead).toHaveBeenCalledTimes(3011);
    emit('stateChange', 2);
    frame();
    await vi.advanceTimersByTimeAsync(1100);
    expect(kits.bridge.microphoneDiagnostic).toHaveBeenLastCalledWith('flow', expect.any(Number), 3001, 3001, 3012);
    expect(kits.bridge.mediaEvent.mock.calls.map(([raw]) => JSON.parse(raw).type)).toEqual(['connected', 'peerMediaReady']);
    expect(kits.rtcMute).not.toHaveBeenCalled();
    expect(kits.rtcStop).not.toHaveBeenCalled();
    expect(kits.createCapturer).toHaveBeenCalledOnce();
    expect(renderer.stop).not.toHaveBeenCalled();
    await HarmonyNativeVoice.stop();
    expect(av.destroy).toHaveBeenCalledOnce();
    expect(EntryVoipBackgroundTask.voiceObserver).toBeUndefined();
  });

  it('reactivates an inactive AVSession during silence without restarting capture or switching the microphone on', async () => {
    const { frame, controller, av } = await connect();
    controller.isActive.mockResolvedValueOnce(false);
    const timer = setInterval(() => frame(false), 200);
    await vi.advanceTimersByTimeAsync(32_000);
    clearInterval(timer);
    expect(kits.bridge.microphoneDiagnostic.mock.calls.map(([result]) => result)).toContain('quiet');
    expect(av.activate).toHaveBeenCalledTimes(2);
    expect(capturer.start).toHaveBeenCalledOnce();
    expect(capturer.stop).not.toHaveBeenCalled();
    expect(kits.rtcMute).not.toHaveBeenCalled();
    await HarmonyNativeVoice.stop();
    expect(controller.destroy).toHaveBeenCalledOnce();
  });

  it('waits for the OS, microphone permission, task and explicit unmute before resuming', async () => {
    const { emit, frame, system, av } = await connect();
    emit('stateChange', 5);
    emit('audioInterrupt', { hintType: 2 });
    await vi.advanceTimersByTimeAsync(15_000);
    emit('audioInterrupt', { hintType: 1 });
    kits.systemMuted.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(15_000);
    kits.systemMuted.mockReturnValue(false);
    kits.permission.mockReturnValue(-1);
    await vi.advanceTimersByTimeAsync(15_000);
    kits.permission.mockReturnValue(0);
    system('continuousTaskSuspend', { continuousTaskId: 61, suspendReason: 1 });
    await vi.advanceTimersByTimeAsync(15_000);
    HarmonyNativeVoice.mute(true);
    system('continuousTaskActive', { id: 61 });
    frame();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(av.setAVCallState).toHaveBeenLastCalledWith({ state: 2, muted: true });
    expect(kits.rtcWrite).not.toHaveBeenCalled();
    expect(capturer.start).toHaveBeenCalledOnce();
    HarmonyNativeVoice.mute(false);
    await vi.advanceTimersByTimeAsync(3500);
    expect(capturer.start).toHaveBeenCalledTimes(2);
    expect(kits.rtcMute.mock.calls).toEqual([[1, true], [1, false]]);
  });

  it.each(['mute', 'hangup', 'replacement', 'account change'])('invalidates an in-flight restart on %s', async action => {
    const { frame } = await connect();
    const pending = deferred<void>();
    capturer.stop.mockReturnValueOnce(pending.promise);
    await vi.advanceTimersByTimeAsync(7000);
    expect(capturer.off).toHaveBeenCalledWith('readData', expect.any(Function));
    expect(capturer.stop).toHaveBeenCalledOnce();
    if (action === 'mute') HarmonyNativeVoice.mute(true);
    if (action === 'hangup') void HarmonyNativeVoice.stop();
    if (action === 'replacement') kits.bridge.current.callId = 'new-call';
    if (action === 'account change') kits.bridge.generation++;
    pending.resolve();
    await flushPromises();
    frame();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(capturer.start).toHaveBeenCalledOnce();
    expect(kits.rtcWrite).not.toHaveBeenCalled();
    expect(kits.rtcMute).not.toHaveBeenCalledWith(1, false);
    expect(kits.bridge.mediaEvent.mock.calls.map(([raw]) => JSON.parse(raw).type)).not.toContain('localMicIssue');
    if (action === 'hangup') expect(capturer.release).toHaveBeenCalledOnce();
  });

  it('restores the read callback if the first registration fails after detaching', async () => {
    await connect();
    let reader: ((data: ArrayBuffer) => void) | undefined;
    capturer.on.mockImplementationOnce(() => { throw new Error('audio device busy'); })
      .mockImplementationOnce((type, callback) => { if (type === 'readData') reader = callback; });
    await vi.advanceTimersByTimeAsync(7200);
    expect(reader).toBeDefined();
    reader!(new ArrayBuffer(1920));
    expect(kits.rtcWrite).toHaveBeenCalledOnce();
    expect(capturer.start).toHaveBeenCalledTimes(2);
    expect(kits.rtcStop).not.toHaveBeenCalled();
  });

  it('limits retries, reports one recoverable error, and clears it after foreground recovery', async () => {
    const { emit, frame } = await connect();
    emit('stateChange', 3);
    capturer.start.mockRejectedValueOnce(new Error('denied')).mockRejectedValueOnce(new Error('denied'));
    await vi.advanceTimersByTimeAsync(61_000);
    const warnings = () => kits.bridge.mediaEvent.mock.calls.map(([raw]) => JSON.parse(raw))
      .filter(event => event.type === 'localMicIssue').map(event => event.code);
    expect(warnings()).toEqual(['failed']);
    expect(capturer.start).toHaveBeenCalledTimes(3);
    expect(kits.rtcMute).not.toHaveBeenCalled();
    expect(kits.rtcStop).not.toHaveBeenCalled();
    expect(renderer.stop).not.toHaveBeenCalled();
    kits.bridge.mediaForeground = true;
    await vi.advanceTimersByTimeAsync(3600);
    expect(capturer.start).toHaveBeenCalledTimes(4);
    emit('stateChange', 2);
    frame();
    await vi.advanceTimersByTimeAsync(1100);
    expect(warnings()).toEqual(['failed', '']);
  });

  it.each([1, 2])('only reacquires a system-cancelled task on foreground (reason %i)', async reason => {
    const { system, emit } = await connect();
    emit('stateChange', 3);
    system('continuousTaskCancel', { id: 61, reason });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(kits.startBackground).toHaveBeenCalledOnce();
    expect(capturer.start).toHaveBeenCalledOnce();
    kits.bridge.background = false;
    await vi.advanceTimersByTimeAsync(4000);
    expect(kits.startBackground).toHaveBeenCalledTimes(reason === 2 ? 2 : 1);
    expect(capturer.start).toHaveBeenCalledTimes(reason === 2 ? 2 : 1);
  });

  it('keeps user mute when an older AVSession activation retry fires', async () => {
    const { av } = await connect(2);
    HarmonyNativeVoice.mute(true);
    await vi.advanceTimersByTimeAsync(2400);
    expect(av.activate).toHaveBeenCalledTimes(3);
    expect(av.setAVCallState).toHaveBeenLastCalledWith({ state: 2, muted: true });
    expect(kits.rtcMute.mock.calls).toEqual([[1, true]]);
  });

  it('disposes a late AVSession without activating it after hangup', async () => {
    const pending = deferred<object>();
    kits.createAVSession.mockReturnValueOnce(pending.promise);
    const { av } = await connect();
    const closing = HarmonyNativeVoice.stop();
    pending.resolve(av);
    await closing;
    expect(av.activate).not.toHaveBeenCalled();
    expect(av.destroy).toHaveBeenCalledOnce();
    expect(capturer.release).toHaveBeenCalledOnce();
  });

  it('does not restart while the peer is absent and preserves the original hangup deadline', async () => {
    const { stats } = await connect();
    await vi.advanceTimersByTimeAsync(2700);
    stats[6] = 1;
    await vi.advanceTimersByTimeAsync(3100);
    expect(kits.bridge.mediaEvent).toHaveBeenLastCalledWith(JSON.stringify({ type: 'remoteEnded', callId: 'voice-call' }));
    expect(capturer.off).not.toHaveBeenCalled();
    expect(capturer.start).toHaveBeenCalledOnce();
  });

  it('leaves the temporary native video handoff alone', async () => {
    kits.bridge.current.mediaType = 'video';
    await connect();
    await vi.advanceTimersByTimeAsync(16_000);
    expect(kits.createAVSession).not.toHaveBeenCalled();
    expect(kits.bridge.microphoneDiagnostic).not.toHaveBeenCalled();
    expect(capturer.start).toHaveBeenCalledOnce();
  });
});

describe('Harmony native voice hangup', () => {
  it('applies a mute requested while native audio is starting and reports media changes', async () => {
    const backgroundTask = deferred<void>();
    kits.startBackground.mockReturnValueOnce(backgroundTask.promise);
    const opening = startCall();
    try {
      await flushPromises();
      expect(kits.startBackground).toHaveBeenCalledOnce();
      kits.bridge.microphone = false;
      backgroundTask.resolve();
      await opening;
      expect(kits.rtcMute).toHaveBeenCalledExactlyOnceWith(1, true);

      HarmonyNativeVoice.mute(false);
      expect(kits.rtcMute).toHaveBeenLastCalledWith(1, false);
      expect(kits.bridge.mediaEvent.mock.calls.map(([raw]) => JSON.parse(raw))).toEqual([
        { type: 'microphone', callId: 'voice-call', enabled: false },
        { type: 'microphone', callId: 'voice-call', enabled: true },
      ]);
    } finally {
      await HarmonyNativeVoice.stop();
    }
  });

  it('fails startup when the background VoIP task is denied', async () => {
    const acquire = vi.spyOn(EntryVoipBackgroundTask, 'acquire').mockResolvedValueOnce(false);
    try {
      await expect(startCall()).rejects.toThrow('CALL_NATIVE_AUDIO_BACKGROUND_DENIED');
      expect(HarmonyNativeVoice.current).toBeNull();
      expect(kits.createCapturer).not.toHaveBeenCalled();
    } finally { acquire.mockRestore(); }
  });

  it('waits for a remote participant even after local audio is sent, then accepts a silent peer', async () => {
    let remotePresent = false;
    kits.rtcStatus.mockImplementation((_handle, field) => {
      if (field === 0) return 1;
      if (field === 2) return 50; // Local audio frames are not evidence of an answer.
      if (field === 7) return remotePresent ? 3 : 2;
      return 0;
    });
    await startCall();
    try {
      const active = HarmonyNativeVoice.current!;
      HarmonyNativeVoice.poll(active);
      expect(kits.bridge.mediaEvent).toHaveBeenCalledWith(JSON.stringify({ type: 'connected', callId: 'voice-call' }));
      expect(kits.bridge.mediaEvent).not.toHaveBeenCalledWith(JSON.stringify({ type: 'peerMediaReady', callId: 'voice-call' }));
      remotePresent = true;
      HarmonyNativeVoice.poll(active);
      expect(kits.bridge.mediaEvent).toHaveBeenCalledWith(JSON.stringify({ type: 'peerMediaReady', callId: 'voice-call' }));
      HarmonyNativeVoice.poll(active);
      expect(kits.bridge.mediaEvent).toHaveBeenCalledTimes(2);
    } finally {
      await HarmonyNativeVoice.stop();
    }
  });

  it('ends the attempt when the native RTC library lacks remote-presence support', async () => {
    // Older libraries return the local connection phase for unknown fields.
    kits.rtcStatus.mockImplementation((_handle, field) => field === 0 || field === 7 ? 1 : 0);
    await startCall();
    try {
      HarmonyNativeVoice.poll(HarmonyNativeVoice.current!);
      expect(kits.bridge.mediaEvent).toHaveBeenCalledWith(JSON.stringify({ type: 'error', callId: 'voice-call' }));
      expect(kits.bridge.mediaEvent).not.toHaveBeenCalledWith(JSON.stringify({ type: 'peerMediaReady', callId: 'voice-call' }));
    } finally {
      await HarmonyNativeVoice.stop();
    }
  });

  it('keeps the background task when duplicate starts race for one call', async () => {
    await Promise.all([startCall(), startCall()]);
    try {
      expect(kits.startBackground).toHaveBeenCalledOnce();
      expect(kits.createCapturer).toHaveBeenCalledOnce();
      expect(kits.stopBackground).not.toHaveBeenCalled();
    } finally {
      await HarmonyNativeVoice.stop();
    }
    expect(kits.stopBackground).toHaveBeenCalledExactlyOnceWith(context);
  });

  it('releases the microphone while renderer creation is pending and releases its late result', async () => {
    const creatingRenderer = deferred<typeof renderer>();
    kits.createRenderer.mockReturnValueOnce(creatingRenderer.promise);
    const opening = startCall();
    try {
      await flushPromises();
      expect(kits.createRenderer).toHaveBeenCalledOnce();
      HarmonyNativeVoice.stop();
      await flushPromises();
      expect(capturer.release).toHaveBeenCalledOnce();
    } finally {
      const cleanup = HarmonyNativeVoice.cleanup;
      creatingRenderer.resolve(renderer);
      await Promise.all([opening, cleanup]);
      HarmonyNativeVoice.stop();
      await HarmonyNativeVoice.cleanup;
    }
    expect(renderer.start).not.toHaveBeenCalled();
    expect(renderer.release).toHaveBeenCalledOnce();
    expect(kits.startBackground).toHaveBeenCalledOnce();
  });

  it('cancels a call while the background task is starting without opening audio', async () => {
    const startingTask = deferred<void>();
    kits.startBackground.mockReturnValueOnce(startingTask.promise);
    const opening = startCall();
    try {
      await flushPromises();
      expect(kits.startBackground).toHaveBeenCalledOnce();
      expect(kits.createCapturer).not.toHaveBeenCalled();
      kits.bridge.nativeVoiceCallId = '';
      await HarmonyNativeVoice.stop();
      expect(kits.stopBackground).not.toHaveBeenCalled();
    } finally {
      startingTask.resolve();
      await opening;
    }
    expect(kits.stopBackground).toHaveBeenCalledExactlyOnceWith(context);
    expect(kits.createCapturer).not.toHaveBeenCalled();
  });

});

describe('Harmony EntryAbility VOIP task ownership', () => {
  it('matches system events by task ID and discards a cancelled task before reacquiring', async () => {
    const observer = vi.fn();
    EntryVoipBackgroundTask.meetingObserver = observer;
    kits.startBackground.mockResolvedValueOnce({ continuousTaskId: 42 }).mockResolvedValueOnce({ continuousTaskId: 43 });
    const owner = 'meeting-native:7';
    try {
      await EntryVoipBackgroundTask.acquire(owner, context, () => true);
      const emit = (name: string, info: object) => kits.taskOn.mock.calls.find(([type]) => type === name)![1](info);
      emit('continuousTaskSuspend', { continuousTaskId: 77, suspendReason: 9 });
      expect(observer).not.toHaveBeenCalled();
      emit('continuousTaskSuspend', { continuousTaskId: 42, suspendReason: 9 });
      expect(EntryVoipBackgroundTask.active(owner)).toBe(false);
      emit('continuousTaskActive', { id: 42 });
      expect(EntryVoipBackgroundTask.active(owner)).toBe(true);
      emit('continuousTaskCancel', { id: 42, reason: 2 });
      expect(observer.mock.calls).toEqual([['task_suspend', 9], ['task_active', 0], ['task_cancel', 2]]);
      expect(EntryVoipBackgroundTask.active(owner)).toBe(false);
      expect(kits.taskOff).toHaveBeenCalledTimes(3);
      await EntryVoipBackgroundTask.acquire(owner, context, () => true);
      emit('continuousTaskCancel', { id: 42, reason: 1 });
      expect(EntryVoipBackgroundTask.active(owner)).toBe(true);
      expect(kits.startBackground).toHaveBeenCalledTimes(2);
    } finally {
      EntryVoipBackgroundTask.meetingObserver = undefined;
      await EntryVoipBackgroundTask.release(owner);
    }
    expect(kits.stopBackground).toHaveBeenCalledOnce();
  });

  it('keeps the task while a meeting remains after native voice hangs up', async () => {
    await EntryVoipBackgroundTask.acquire('meeting:42', context, () => true);
    try {
      await startCall();
      await HarmonyNativeVoice.current?.taskStartup;
      expect(kits.startBackground).toHaveBeenCalledOnce();
      HarmonyNativeVoice.stop();
      await HarmonyNativeVoice.cleanup;
      expect(kits.stopBackground).not.toHaveBeenCalled();
    } finally {
      HarmonyNativeVoice.stop();
      await HarmonyNativeVoice.cleanup;
      await EntryVoipBackgroundTask.release('meeting:42');
    }
    expect(kits.stopBackground).toHaveBeenCalledExactlyOnceWith(context);
  });

  it('keeps native voice alive when the meeting leaves first', async () => {
    await startCall();
    try {
      await HarmonyNativeVoice.current?.taskStartup;
      await EntryVoipBackgroundTask.acquire('meeting:42', context, () => true);
      await EntryVoipBackgroundTask.release('meeting:42');
      expect(kits.startBackground).toHaveBeenCalledOnce();
      expect(kits.stopBackground).not.toHaveBeenCalled();
    } finally {
      HarmonyNativeVoice.stop();
      await HarmonyNativeVoice.cleanup;
    }
    expect(kits.stopBackground).toHaveBeenCalledExactlyOnceWith(context);
  });

  it('does not stop a task it could not acquire or one outside the registry', async () => {
    kits.startBackground.mockRejectedValueOnce({ code: 9800005 });
    await expect(EntryVoipBackgroundTask.acquire('meeting:42', context, () => true)).rejects.toEqual({ code: 9800005 });
    await EntryVoipBackgroundTask.release('meeting:42');
    expect(kits.stopBackground).not.toHaveBeenCalled();
    expect(await EntryVoipBackgroundTask.acquire('meeting:43', context, () => false)).toBe(false);
    expect(kits.startBackground).toHaveBeenCalledOnce();
  });
});

it('recognizes only the current background task notification and invalidates it after release', async () => {
  await EntryVoipBackgroundTask.acquire('meeting:42', context, () => true);
  const first = kits.makeWantAgent.mock.lastCall?.[0] as { requestCode: number; wants: { parameters: object }[] };
  const want = first.wants[0];
  expect(EntryVoipBackgroundTask.acceptsNotification(want)).toBe(true);
  expect(EntryVoipBackgroundTask.acceptsNotification({ parameters: {} })).toBe(false);
  await EntryVoipBackgroundTask.release('meeting:42');
  expect(EntryVoipBackgroundTask.acceptsNotification(want)).toBe(false);

  kits.makeId.mockReturnValueOnce('36e2c832-9601-43a9-9105-a2ac966dfd43');
  await EntryVoipBackgroundTask.acquire('meeting:43', context, () => true);
  try {
    const second = kits.makeWantAgent.mock.lastCall?.[0] as typeof first;
    expect(second.requestCode).not.toBe(first.requestCode);
    expect(EntryVoipBackgroundTask.acceptsNotification(want)).toBe(false);
    expect(EntryVoipBackgroundTask.acceptsNotification(second.wants[0])).toBe(true);
  } finally {
    await EntryVoipBackgroundTask.release('meeting:43');
  }
});
