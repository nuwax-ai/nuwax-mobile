import { setImmediate as flushPromises } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  taskActive: vi.fn(),
  systemMuted: vi.fn(),
  releaseTask: vi.fn(),
  createCapturer: vi.fn(),
  createRenderer: vi.fn(),
  checkAccessToken: vi.fn(),
  rtcStart: vi.fn(),
  rtcStop: vi.fn(),
  rtcStatus: vi.fn(),
  rtcMute: vi.fn(),
  rtcRead: vi.fn(),
  rtcWrite: vi.fn(),
}));

vi.mock('@kit.AbilityKit', () => ({ abilityAccessCtrl: {
  createAtManager: () => ({ checkAccessTokenSync: mocks.checkAccessToken }),
} }));
vi.mock('@kit.BasicServicesKit', () => ({}));
vi.mock('@kit.AudioKit', () => ({ audio: {
  createAudioCapturer: mocks.createCapturer,
  createAudioRenderer: mocks.createRenderer,
  getAudioManager: () => ({ getVolumeManager: () => ({
    getVolumeGroupManagerSync: () => ({ isMicrophoneMuteSync: mocks.systemMuted }),
  }) }),
  AudioState: { STATE_RUNNING: 2, STATE_STOPPED: 3, STATE_RELEASED: 4, STATE_PAUSED: 5 },
  InterruptHint: { INTERRUPT_HINT_RESUME: 1, INTERRUPT_HINT_PAUSE: 2, INTERRUPT_HINT_STOP: 3,
    INTERRUPT_HINT_MUTE: 6, INTERRUPT_HINT_UNMUTE: 7 },
  AudioSamplingRate: { SAMPLE_RATE_48000: 48000 },
  AudioChannel: { CHANNEL_1: 1, CHANNEL_2: 2 },
  AudioSampleFormat: { SAMPLE_FORMAT_S16LE: 1 },
  AudioEncodingType: { ENCODING_TYPE_RAW: 0 },
  SourceType: { SOURCE_TYPE_VOICE_COMMUNICATION: 1 },
  StreamUsage: { STREAM_USAGE_VOICE_COMMUNICATION: 1 },
  AudioDataCallbackResult: { INVALID: 0, VALID: 1 },
} }));
vi.mock('@uni_modules/nuwax-livekit', async () => ({
  ...await import('../../uni_modules/nuwax-livekit/utssdk/app-harmony/HarmonyMicrophone.ets'),
  EntryVoipBackgroundTask: {
    acquire: mocks.acquire,
    active: mocks.taskActive,
    release: mocks.releaseTask,
  },
}));
vi.mock('libnuwax_harmony_rtc.so', () => ({ default: {
  start: mocks.rtcStart,
  stop: mocks.rtcStop,
  status: mocks.rtcStatus,
  mute: mocks.rtcMute,
  readPcm: mocks.rtcRead,
  writePcm: mocks.rtcWrite,
} }));

vi.mock('@kit.ArkUI', () => ({ display: { getDefaultDisplaySync: () => ({ width: 1080, height: 2400 }) } }));

import { HarmonyMeetingAudio } from '../../scripts/meeting-native/harmony-audio/HarmonyMeetingAudio.ets';

function audioResource() {
  return { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), release: vi.fn(async () => {}),
    setWillMuteWhenInterrupted: vi.fn(async () => {}), on: vi.fn(), off: vi.fn() };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

const context = { applicationInfo: { accessTokenId: 42 } } as Parameters<typeof HarmonyMeetingAudio.start>[0];
const event = vi.fn();

beforeEach(async () => {
  vi.useFakeTimers();
  await HarmonyMeetingAudio.stop();
  vi.clearAllMocks();
  mocks.acquire.mockResolvedValue(true);
  mocks.taskActive.mockReturnValue(true);
  mocks.systemMuted.mockReturnValue(false);
  mocks.releaseTask.mockResolvedValue(undefined);
  mocks.createCapturer.mockResolvedValue(audioResource());
  mocks.createRenderer.mockResolvedValue(audioResource());
  mocks.checkAccessToken.mockReturnValue(0);
  mocks.rtcStart.mockReturnValue(7);
  mocks.rtcStatus.mockReturnValue(1);
  mocks.rtcRead.mockReturnValue(0);
});

async function openUplink() {
  const capturer = audioResource();
  const renderer = audioResource();
  const stats = [1, 0, 0, 0, 0];
  mocks.createCapturer.mockResolvedValueOnce(capturer);
  mocks.createRenderer.mockResolvedValueOnce(renderer);
  mocks.rtcStatus.mockImplementation((_id, field) => stats[field]);
  HarmonyMeetingAudio.prepareMicrophone(context, 45, () => true);
  await flushPromises();
  const starting = HarmonyMeetingAudio.start(context, 45, 'wss://rtc.example.test', 'seat-token', true, event);
  await vi.advanceTimersByTimeAsync(1);
  await starting;
  const emit = (name: string, value: unknown) => capturer.on.mock.calls.find(call => call[0] === name)![1](value);
  function frame(sound = true, transmit = true) {
    emit('readData', new Int16Array([sound ? 800 : 0]).buffer);
    if (transmit) stats[2]++;
    if (sound && transmit) stats[4]++;
    stats[3]++;
  }
  emit('stateChange', 2);
  frame();
  return { capturer, renderer, emit, frame };
}

describe('background meeting microphone recovery', () => {
  it('recovers after 20 minutes of duplex audio without replacing the room or interrupting playback', async () => {
    const { capturer, renderer, emit, frame } = await openUplink();
    const playback = renderer.on.mock.calls.find(call => call[0] === 'writeData')![1];
    const timer = setInterval(frame, 500);
    vi.advanceTimersByTime(20 * 60_000);
    clearInterval(timer);
    expect(capturer.start).toHaveBeenCalledOnce();
    expect(capturer.setWillMuteWhenInterrupted).toHaveBeenCalledWith(true);
    expect(capturer.stop).not.toHaveBeenCalled();
    emit('stateChange', 3);
    await vi.advanceTimersByTimeAsync(4500);
    expect(capturer.start).toHaveBeenCalledTimes(2);
    emit('stateChange', 2);
    frame();
    await vi.advanceTimersByTimeAsync(1100);
    expect(event).toHaveBeenCalledWith(45, 'capture_stalled', expect.stringContaining('rx='));
    expect(event).toHaveBeenLastCalledWith(45, 'flow', expect.stringContaining('missing=0'));
    expect(playback(new ArrayBuffer(1920))).toBe(1);
    expect(mocks.rtcStop).not.toHaveBeenCalled();
    expect(mocks.createCapturer).toHaveBeenCalledOnce();
    expect(mocks.rtcMute).toHaveBeenCalledTimes(2); // initial mute and initial publish only
  });

  it('distinguishes silent audio from stalled transmission without restarting a working microphone', async () => {
    const { capturer, frame } = await openUplink();
    const quiet = setInterval(() => frame(false), 500);
    vi.advanceTimersByTime(35_000);
    clearInterval(quiet);
    expect(event).toHaveBeenCalledWith(45, 'quiet', expect.any(String));
    const stalled = setInterval(() => frame(true, false), 500);
    vi.advanceTimersByTime(15_000);
    clearInterval(stalled);
    expect(event).toHaveBeenCalledWith(45, 'tx_stalled', expect.any(String));
    expect(capturer.stop).not.toHaveBeenCalled();
    expect(capturer.start).toHaveBeenCalledOnce();
    expect(mocks.rtcStop).not.toHaveBeenCalled();
  });

  it('waits for focus, stream, system mute, VOIP task and permission before resuming an existing stream', async () => {
    const { capturer, emit } = await openUplink();
    emit('audioInterrupt', { hintType: 2 });
    emit('stateChange', 5);
    await vi.advanceTimersByTimeAsync(12_000);
    emit('audioInterrupt', { hintType: 1 });
    emit('audioCapturerChange', { muted: true });
    await vi.advanceTimersByTimeAsync(12_000);
    emit('audioCapturerChange', { muted: false });
    mocks.systemMuted.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(12_000);
    mocks.systemMuted.mockReturnValue(false);
    mocks.taskActive.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(12_000);
    mocks.taskActive.mockReturnValue(true);
    mocks.checkAccessToken.mockReturnValue(-1);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(capturer.start).toHaveBeenCalledOnce();
    expect(capturer.stop).not.toHaveBeenCalled();
    expect(event).toHaveBeenCalledWith(45, 'stream_muted', expect.any(String));
    mocks.checkAccessToken.mockReturnValue(0);
    await vi.advanceTimersByTimeAsync(3500);
    expect(capturer.start).toHaveBeenCalledTimes(2);
  });

  it('lets the OS restore a muted capturer without fighting the interrupt or unmuting RTC', async () => {
    const { capturer, emit, frame } = await openUplink();
    mocks.rtcMute.mockClear();
    mocks.rtcWrite.mockClear();
    emit('audioInterrupt', { hintType: 6 });
    const timer = setInterval(frame, 500);
    vi.advanceTimersByTime(30_000);
    expect(mocks.rtcWrite).not.toHaveBeenCalled();
    emit('audioInterrupt', { hintType: 7 });
    vi.advanceTimersByTime(2000);
    clearInterval(timer);
    expect(mocks.rtcWrite).toHaveBeenCalled();
    expect(capturer.start).toHaveBeenCalledOnce();
    expect(mocks.rtcMute).not.toHaveBeenCalled();
  });

  it('bounds retries if no frames return and preserves the remote renderer', async () => {
    const { capturer, renderer } = await openUplink();
    capturer.start.mockRejectedValueOnce(new Error('background denied'));
    await vi.advanceTimersByTimeAsync(32_000);
    expect(capturer.off).toHaveBeenCalledWith('readData', expect.any(Function));
    expect(capturer.start).toHaveBeenCalledTimes(2);
    expect(capturer.release).toHaveBeenCalledOnce();
    expect(event).toHaveBeenCalledWith(45, 'capture_retry_failed');
    expect(event).toHaveBeenLastCalledWith(45, 'mic_failed');
    expect(mocks.rtcMute).toHaveBeenLastCalledWith(7, true);
    expect(renderer.stop).not.toHaveBeenCalled();
    expect(mocks.rtcStop).not.toHaveBeenCalled();
  });

  it.each(['mute', 'leave'])('discards a pending restart on %s', async action => {
    const { capturer, frame } = await openUplink();
    const stop = deferred<void>();
    capturer.stop.mockReturnValueOnce(stop.promise);
    await vi.advanceTimersByTimeAsync(8500);
    expect(capturer.stop).toHaveBeenCalledOnce();
    if (action === 'mute') HarmonyMeetingAudio.mute(true);
    else {
      mocks.rtcStatus.mockReturnValue(-1);
      await HarmonyMeetingAudio.stop();
    }
    HarmonyMeetingAudio.releaseMicrophone(45);
    mocks.rtcWrite.mockClear();
    stop.resolve();
    await flushPromises();
    frame();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(capturer.start).toHaveBeenCalledOnce();
    expect(capturer.release).toHaveBeenCalledOnce();
    expect(mocks.rtcWrite).not.toHaveBeenCalled();
    if (action === 'mute') expect(mocks.rtcMute).toHaveBeenLastCalledWith(7, true);
  });
});

afterEach(async () => {
  mocks.rtcStatus.mockReturnValue(-1);
  await HarmonyMeetingAudio.stop();
  for (const generation of [42, 43, 44, 45, 46]) HarmonyMeetingAudio.releaseMicrophone(generation);
  await flushPromises();
  vi.useRealTimers();
});

describe('Harmony production meeting audio host', () => {
  it('owns the VOIP task before opening native RTC and releases all resources on stop', async () => {
    const capturer = audioResource();
    const renderer = audioResource();
    mocks.createCapturer.mockResolvedValueOnce(capturer);
    mocks.createRenderer.mockResolvedValueOnce(renderer);
    HarmonyMeetingAudio.prepareMicrophone(context, 42, () => true);
    await flushPromises();
    const starting = HarmonyMeetingAudio.start(context, 42, 'wss://rtc.example.test', 'seat-token', true, event);
    await vi.advanceTimersByTimeAsync(1);
    await starting;

    expect(mocks.acquire).toHaveBeenCalledWith('meeting-native:42', context, expect.any(Function));
    expect(mocks.acquire.mock.invocationCallOrder[0]).toBeLessThan(mocks.rtcStart.mock.invocationCallOrder[0]);
    expect(mocks.rtcMute).toHaveBeenCalledWith(7, false);

    mocks.rtcStatus.mockReturnValue(-1);
    await HarmonyMeetingAudio.stop();
    expect(mocks.rtcStop).toHaveBeenCalledWith(7);
    expect(capturer.stop).not.toHaveBeenCalled();
    HarmonyMeetingAudio.releaseMicrophone(42);
    await flushPromises();
    expect(capturer.stop).toHaveBeenCalledOnce();
    expect(capturer.release).toHaveBeenCalledOnce();
    expect(renderer.stop).toHaveBeenCalledOnce();
    expect(renderer.release).toHaveBeenCalledOnce();
    expect(mocks.releaseTask).toHaveBeenCalledWith('meeting-native:42');
  });

  it('cancels a pending background handoff before creating native RTC', async () => {
    const task = deferred<boolean>();
    mocks.acquire.mockReturnValueOnce(task.promise);
    const starting = HarmonyMeetingAudio.start(context, 43, 'wss://rtc.example.test', 'seat-token', true, event);
    await flushPromises();
    expect(mocks.acquire).toHaveBeenCalledOnce();
    const stopping = HarmonyMeetingAudio.stop();
    task.resolve(true);

    await expect(starting).rejects.toThrow('MEETING_NATIVE_AUDIO_CANCELLED');
    await stopping;
    expect(mocks.rtcStart).not.toHaveBeenCalled();
    expect(mocks.releaseTask).toHaveBeenCalledExactlyOnceWith('meeting-native:43');
  });

  it('settles an interrupted RTC join so the next background handoff can run', async () => {
    mocks.rtcStatus.mockReturnValue(0);
    const outcome = vi.fn();
    const joining = HarmonyMeetingAudio.start(context, 42, 'wss://rtc.example.test', 'seat-token', false, event)
      .then(() => outcome('connected'), () => outcome('cancelled'));
    await vi.advanceTimersByTimeAsync(771);
    expect(mocks.rtcStatus).toHaveBeenCalledWith(7, 0);
    expect(outcome).not.toHaveBeenCalled();
    mocks.rtcStatus.mockReturnValue(-1);
    await HarmonyMeetingAudio.stop();
    await flushPromises();
    expect(outcome).toHaveBeenCalledWith('cancelled');
    expect(mocks.rtcStop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    mocks.rtcStatus.mockReturnValue(1);
    HarmonyMeetingAudio.prepareMicrophone(context, 43, () => true);
    const next = joining.then(() => HarmonyMeetingAudio.start(context, 43, 'wss://rtc.example.test', 'next', true, event));
    await vi.advanceTimersByTimeAsync(1);
    await next;
    expect(mocks.rtcStart).toHaveBeenCalledTimes(2);
    expect(mocks.rtcMute).toHaveBeenLastCalledWith(7, false);
  });

  it('still times out a stalled RTC join and clears all timers', async () => {
    mocks.rtcStatus.mockReturnValue(0);
    mocks.rtcStop.mockImplementationOnce(() => mocks.rtcStatus.mockReturnValue(-1));
    const starting = HarmonyMeetingAudio.start(context, 42, 'wss://rtc.example.test', 'seat-token', false, event);
    const failure = expect(starting).rejects.toThrow('MEETING_NATIVE_AUDIO_FAILED');
    await vi.advanceTimersByTimeAsync(9999);
    expect(mocks.rtcStop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await failure;
    expect(vi.getTimerCount()).toBe(0);
    expect(mocks.releaseTask).toHaveBeenCalledExactlyOnceWith('meeting-native:42');
  });

  it('keeps a muted, ungranted participant connected and playing audio', async () => {
    mocks.checkAccessToken.mockReturnValue(-1);
    const renderer = audioResource();
    mocks.createRenderer.mockResolvedValueOnce(renderer);
    const starting = HarmonyMeetingAudio.start(context, 44, 'wss://rtc.example.test', 'seat-token', false, event);
    await vi.advanceTimersByTimeAsync(1);
    await starting;

    expect(renderer.start).toHaveBeenCalledOnce();
    expect(mocks.createCapturer).not.toHaveBeenCalled();
    expect(mocks.rtcMute).toHaveBeenLastCalledWith(7, true);

    expect(mocks.rtcStop).not.toHaveBeenCalled();
  });

  it('uses the same foreground microphone for locked-screen uplink', async () => {
    const capturer = audioResource();
    mocks.createCapturer.mockResolvedValueOnce(capturer);
    let foreground = true;
    HarmonyMeetingAudio.prepareMicrophone(context, 45, () => foreground);
    await flushPromises();
    expect(capturer.start).toHaveBeenCalledOnce();
    const onRead = capturer.on.mock.lastCall?.[1];
    const frames = new Int16Array([1000, -500]).buffer;
    onRead(frames);
    expect(mocks.rtcWrite).not.toHaveBeenCalled();

    foreground = false;
    const starting = HarmonyMeetingAudio.start(context, 45, 'wss://rtc.example.test', 'seat-token', true, event);
    await vi.advanceTimersByTimeAsync(1);
    await starting;
    expect(mocks.createCapturer).toHaveBeenCalledOnce();
    expect(mocks.rtcMute).toHaveBeenLastCalledWith(7, false);
    onRead(frames);
    expect(mocks.rtcWrite).toHaveBeenCalledWith(7, frames);
    HarmonyMeetingAudio.mute(true);
    onRead(frames);
    expect(mocks.rtcWrite).toHaveBeenCalledOnce();
  });

  it('keeps listening without opening a microphone after the app locks during preparation', async () => {
    const pending = deferred<ReturnType<typeof audioResource>>();
    const capturer = audioResource();
    mocks.createCapturer.mockReturnValueOnce(pending.promise);
    let foreground = true;
    HarmonyMeetingAudio.prepareMicrophone(context, 46, () => foreground);
    await flushPromises();
    foreground = false;
    pending.resolve(capturer);
    const starting = HarmonyMeetingAudio.start(context, 46, 'wss://rtc.example.test', 'seat-token', true, event);
    await vi.advanceTimersByTimeAsync(1);
    await starting;
    expect(capturer.start).not.toHaveBeenCalled();
    expect(capturer.release).toHaveBeenCalledOnce();
    expect(mocks.createCapturer).toHaveBeenCalledOnce();
    expect(mocks.rtcMute).toHaveBeenLastCalledWith(7, true);
    expect(event).toHaveBeenCalledWith(46, 'mic_failed');
    expect(mocks.rtcStop).not.toHaveBeenCalled();
  });
});
