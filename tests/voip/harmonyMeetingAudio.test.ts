import { setImmediate as flushPromises } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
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
  AudioSamplingRate: { SAMPLE_RATE_48000: 48000 },
  AudioChannel: { CHANNEL_1: 1 },
  AudioSampleFormat: { SAMPLE_FORMAT_S16LE: 1 },
  AudioEncodingType: { ENCODING_TYPE_RAW: 0 },
  SourceType: { SOURCE_TYPE_VOICE_COMMUNICATION: 1 },
  StreamUsage: { STREAM_USAGE_VOICE_COMMUNICATION: 1 },
  AudioDataCallbackResult: { INVALID: 0, VALID: 1 },
} }));
vi.mock('@uni_modules/nuwax-livekit', () => ({ EntryVoipBackgroundTask: {
  acquire: mocks.acquire,
  release: mocks.releaseTask,
} }));
vi.mock('libnuwax_harmony_rtc.so', () => ({ default: {
  start: mocks.rtcStart,
  stop: mocks.rtcStop,
  status: mocks.rtcStatus,
  mute: mocks.rtcMute,
  readPcm: mocks.rtcRead,
  writePcm: mocks.rtcWrite,
} }));

import { HarmonyMeetingAudio } from '../../scripts/meeting-native/harmony-audio/HarmonyMeetingAudio.ets';

function audioResource() {
  return { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), release: vi.fn(async () => {}), on: vi.fn() };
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
  mocks.releaseTask.mockResolvedValue(undefined);
  mocks.createCapturer.mockResolvedValue(audioResource());
  mocks.createRenderer.mockResolvedValue(audioResource());
  mocks.checkAccessToken.mockReturnValue(0);
  mocks.rtcStart.mockReturnValue(7);
  mocks.rtcStatus.mockReturnValue(1);
  mocks.rtcRead.mockReturnValue(0);
});

afterEach(async () => {
  mocks.rtcStatus.mockReturnValue(-1);
  await HarmonyMeetingAudio.stop();
  vi.useRealTimers();
});

describe('Harmony production meeting audio host', () => {
  it('owns the VOIP task before opening native RTC and releases all resources on stop', async () => {
    const capturer = audioResource();
    const renderer = audioResource();
    mocks.createCapturer.mockResolvedValueOnce(capturer);
    mocks.createRenderer.mockResolvedValueOnce(renderer);
    const starting = HarmonyMeetingAudio.start(context, 42, 'wss://rtc.example.test', 'seat-token', true, event);
    await vi.advanceTimersByTimeAsync(1);
    await starting;

    expect(mocks.acquire).toHaveBeenCalledWith('meeting-native:42', context, expect.any(Function));
    expect(mocks.acquire.mock.invocationCallOrder[0]).toBeLessThan(mocks.rtcStart.mock.invocationCallOrder[0]);
    expect(mocks.rtcMute).toHaveBeenCalledWith(7, false);

    mocks.rtcStatus.mockReturnValue(-1);
    await HarmonyMeetingAudio.stop();
    expect(mocks.rtcStop).toHaveBeenCalledWith(7);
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

    HarmonyMeetingAudio.mute(false);
    await flushPromises();
    expect(mocks.checkAccessToken).toHaveBeenCalledWith(42, 'ohos.permission.MICROPHONE');
    expect(mocks.createCapturer).not.toHaveBeenCalled();
    expect(event).toHaveBeenCalledWith(44, 'mic_failed');
    expect(mocks.rtcStop).not.toHaveBeenCalled();
  });

  it('keeps listening if native recording startup fails, and can retry unmute', async () => {
    const failedCapturer = audioResource();
    failedCapturer.start.mockRejectedValueOnce(new Error('cannot start recording'));
    mocks.createCapturer.mockResolvedValueOnce(failedCapturer);
    const starting = HarmonyMeetingAudio.start(context, 45, 'wss://rtc.example.test', 'seat-token', true, event);
    await vi.advanceTimersByTimeAsync(1);
    await starting;

    expect(failedCapturer.release).toHaveBeenCalledOnce();
    expect(mocks.createRenderer).toHaveBeenCalledOnce();
    expect(event).toHaveBeenCalledWith(45, 'mic_failed');
    expect(mocks.rtcStop).not.toHaveBeenCalled();

    HarmonyMeetingAudio.mute(false);
    await flushPromises();
    expect(mocks.createCapturer).toHaveBeenCalledTimes(2);
    expect(mocks.rtcMute).toHaveBeenLastCalledWith(7, false);
  });
});
