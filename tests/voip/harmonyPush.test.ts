import { setImmediate as flushPromises } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const token = vi.hoisted(() => ({ get: vi.fn() }));
const transport = vi.hoisted(() => ({ request: vi.fn(), destroy: vi.fn() }));
const cellular = vi.hoisted(() => ({ on: vi.fn(), off: vi.fn() }));
const kits = vi.hoisted(() => ({
  receive: vi.fn(), loadAsset: vi.fn(), report: vi.fn(), reportError: vi.fn(), reportState: vi.fn(), reportOutgoing: vi.fn(), reportAudio: vi.fn(),
  onCall: vi.fn(), createPicture: vi.fn(), createImageSource: vi.fn(), createCallId: vi.fn(),
  getOutputDevices: vi.fn(), getAvailableDevices: vi.fn(), setCommunicationDevice: vi.fn(),
  isEnhancedRoutingSupported: vi.fn(), selectOutputDevice: vi.fn(),
  setDefaultOutputDevice: vi.fn(), getDefaultOutputDevice: vi.fn(), isAudioSessionActivated: vi.fn(),
  activateAudioSession: vi.fn(), deactivateAudioSession: vi.fn(), setAudioSessionScene: vi.fn(),
  onOutputDeviceChange: vi.fn(), offOutputDeviceChange: vi.fn(),
  checkAccessToken: vi.fn(), requestPermissions: vi.fn(), showToast: vi.fn(),
  createAVPlayer: vi.fn(), getRingerMode: vi.fn(),
  startVibration: vi.fn(), stopVibrationSync: vi.fn(),
  requestSuspendDelay: vi.fn(), cancelSuspendDelay: vi.fn(),
}));
const buildProfile = vi.hoisted(() => ({ DEBUG: true }));
vi.mock('BuildProfile', () => ({ default: buildProfile }));
vi.mock('@kit.TelephonyKit', () => ({
  call: { CallState: { CALL_STATE_ANSWERED: 3 } },
  observer: cellular,
  sim: { getMaxSimCount: () => 2 },
}));
vi.mock('@kit.AbilityKit', () => ({
  bundleManager: {
    BundleFlag: { GET_BUNDLE_INFO_DEFAULT: 0 },
    getBundleInfoForSelfSync: () => ({ name: 'com.nuwax.app' }),
  },
  abilityAccessCtrl: { createAtManager: () => ({
    checkAccessTokenSync: kits.checkAccessToken,
    requestPermissionsFromUser: kits.requestPermissions,
  }) },
}));
vi.mock('@kit.NetworkKit', () => ({ http: {
  createHttp: () => ({ request: transport.request, destroy: transport.destroy }),
  HttpDataType: { STRING: 0, ARRAY_BUFFER: 1 }, RequestMethod: { GET: 'GET', POST: 'POST' },
} }));
vi.mock('@kit.ArkTS', () => ({ util: { generateRandomUUID: kits.createCallId, TextEncoder: class {
  encodeInto(value: string) { return new TextEncoder().encode(value); }
}, TextDecoder: class {
  decodeWithStream(value: Uint8Array) { return new TextDecoder().decode(value); }
} } }));
vi.mock('@kit.AssetStoreKit', () => ({ asset: {
  Tag: {}, Accessibility: {}, ConflictResolution: {}, SyncType: {}, ReturnType: { ALL: 0 },
  addSync: vi.fn(), removeSync: vi.fn(), querySync: kits.loadAsset,
} }));
vi.mock('@kit.PushKit', () => ({ pushService: { getToken: token.get, receiveMessage: kits.receive } }));
vi.mock('@kit.CallServiceKit', () => ({ voipCall: {
  on: kits.onCall, reportIncomingCall: kits.report, reportIncomingCallError: kits.reportError, reportCallStateChange: kits.reportState,
  reportOutgoingCall: kits.reportOutgoing, reportCallAudioEventChange: kits.reportAudio,
  ErrorReason: { ERROR_NONE: 0 },
  VoipCallType: { VOIP_CALL_VOICE: 'voice', VOIP_CALL_VIDEO: 'video' },
  CallAudioEvent: { AUDIO_EVENT_SPEAKER_ON: 'speaker-on', AUDIO_EVENT_SPEAKER_OFF: 'speaker-off',
    AUDIO_EVENT_MUTED: 'muted', AUDIO_EVENT_UNMUTED: 'unmuted' },
  VoipCallFailureCause: { OTHER: 'other', ROUTE_BUSY: 'busy' },
  VoipCallState: {
    VOIP_CALL_STATE_DIALING: 'dialing', VOIP_CALL_STATE_RINGING: 'ringing', VOIP_CALL_STATE_ANSWERED: 'answered',
    VOIP_CALL_STATE_ACTIVE: 'active', VOIP_CALL_STATE_DISCONNECTED: 'disconnected',
  },
  VoipCallUiEvent: { VOIP_CALL_EVENT_VOICE_ANSWER: 'answer-voice', VOIP_CALL_EVENT_VIDEO_ANSWER: 'answer-video',
    VOIP_CALL_EVENT_REJECT: 'reject', VOIP_CALL_EVENT_HANGUP: 'hangup', VOIP_CALL_EVENT_MUTE_RINGTONE: 'mute-ringtone',
    VOIP_CALL_EVENT_SPEAKER_ON: 'speaker-on', VOIP_CALL_EVENT_SPEAKER_OFF: 'speaker-off',
    VOIP_CALL_EVENT_MUTED: 'muted', VOIP_CALL_EVENT_UNMUTED: 'unmuted' },
} }));
vi.mock('@kit.BackgroundTasksKit', () => ({ backgroundTaskManager: {
  requestSuspendDelay: kits.requestSuspendDelay, cancelSuspendDelay: kits.cancelSuspendDelay,
} }));
vi.mock('@kit.ImageKit', () => ({ image: {
  createPixelMap: kits.createPicture, createImageSource: kits.createImageSource, PixelMapFormat: { RGBA_8888: 0 },
} }));
vi.mock('@kit.AudioKit', () => ({ audio: {
  AudioRingMode: { RINGER_MODE_NORMAL: 'normal', RINGER_MODE_VIBRATE: 'vibrate', RINGER_MODE_SILENT: 'silent' },
  DEFAULT_VOLUME_GROUP_ID: 0,
  getAudioManager: () => ({
    getVolumeManager: () => ({
      getVolumeGroupManager: async () => ({ getRingerModeSync: kits.getRingerMode }),
    }),
    getRoutingManager: () => ({
      getPreferredOutputDeviceForRendererInfoSync: kits.getOutputDevices,
      getDevicesSync: kits.getAvailableDevices,
      getAvailableDevices: kits.getAvailableDevices,
      setCommunicationDevice: kits.setCommunicationDevice,
    }),
    getDeviceEnhanceManager: () => ({
      isEnhancedRoutingSupported: kits.isEnhancedRoutingSupported,
      selectOutputDevice: kits.selectOutputDevice,
    }),
    getSessionManager: () => ({
      isAudioSessionActivated: kits.isAudioSessionActivated,
      setAudioSessionScene: kits.setAudioSessionScene,
      activateAudioSession: kits.activateAudioSession,
      deactivateAudioSession: kits.deactivateAudioSession,
      getDefaultOutputDevice: kits.getDefaultOutputDevice,
      setDefaultOutputDevice: kits.setDefaultOutputDevice,
      on: kits.onOutputDeviceChange,
      off: kits.offOutputDeviceChange,
    }),
  }),
  AudioSessionScene: { AUDIO_SESSION_SCENE_VOICE_COMMUNICATION: 'call' },
  AudioConcurrencyMode: { CONCURRENCY_MIX_WITH_OTHERS: 'mix' },
  StreamUsage: { STREAM_USAGE_VIDEO_COMMUNICATION: 'video', STREAM_USAGE_VOICE_COMMUNICATION: 'voice', STREAM_USAGE_MUSIC: 'music', STREAM_USAGE_RINGTONE: 'ringtone' },
  DeviceUsage: { CALL_OUTPUT_DEVICES: 'call-output' },
  CommunicationDeviceType: { SPEAKER: 'speaker' },
  DeviceFlag: { OUTPUT_DEVICES_FLAG: 'output' },
  DeviceType: {
    DEFAULT: 'default', SPEAKER: 'speaker', EARPIECE: 'earpiece', BLUETOOTH_SCO: 'sco', BLUETOOTH_A2DP: 'a2dp',
    WIRED_HEADSET: 'wired', WIRED_HEADPHONES: 'headphones', USB_HEADSET: 'usb',
  },
} }));
vi.mock('@kit.MediaKit', () => ({ media: { createAVPlayer: kits.createAVPlayer } }));
vi.mock('@kit.SensorServiceKit', () => ({ vibrator: {
  startVibration: kits.startVibration, stopVibrationSync: kits.stopVibrationSync,
} }));
vi.mock('@kit.ArkWeb', () => ({ webview: {} }));
vi.mock('@kit.ArkUI', () => ({ promptAction: { showToast: kits.showToast } }));

import { VoipBridge } from '../../uni_modules/nuwax-voip/utssdk/app-harmony/VoipBridge.ets';
import { hasNativeVoipCall, openVoipAppSettings } from '../../uni_modules/nuwax-voip/utssdk/app-harmony/index.uts';
const actualRequest = VoipBridge.request;
const actualFinish = VoipBridge.finish;

function session(userId: string) {
  return {
    userId, scope: userId, deviceId: 'fixture-device', accessToken: `fixture-${userId}`,
    apiBaseUrl: 'http://development.example', development: true, qaAccepted: false, callLabel: 'fixture',
  };
}

beforeEach(() => {
  buildProfile.DEBUG = true;
  if (VoipBridge.expiry >= 0) clearTimeout(VoipBridge.expiry);
  VoipBridge.expiry = -1; VoipBridge.mediaId = ''; VoipBridge.nativeId = ''; VoipBridge.connected = false; VoipBridge.readySent = false;
  VoipBridge.peerReady = false;
  VoipBridge.mediaForeground = false;
  VoipBridge.mediaContentLoaded = false;
  VoipBridge.mediaReady = false;
  VoipBridge.commands = [];
  VoipBridge.context = null;
  VoipBridge.mediaContext = null;
  VoipBridge.closingMediaContext = null;
  VoipBridge.nativeVoiceStart = null;
  VoipBridge.nativeVoiceStop = null;
  VoipBridge.nativeVoiceMute = null;
  VoipBridge.nativeVoiceCallId = '';
  (VoipBridge as any).nativeVoiceStartup = null;
  (VoipBridge as any).nativeVoiceHandoff = null;
  (VoipBridge as any).nativeVoiceHandoffId = '';
  (VoipBridge as any).nativeHandoffCallId = '';
  VoipBridge.answeredNativeId = ''; VoipBridge.ability = null; VoipBridge.systemRegistered = false;
  VoipBridge.clearPendingIncoming();
  token.get.mockReset();
  transport.request.mockReset(); transport.destroy.mockClear();
  kits.receive.mockReset(); kits.loadAsset.mockReset();
  kits.report.mockReset().mockResolvedValue(0);
  kits.reportError.mockReset().mockResolvedValue(undefined);
  kits.reportState.mockReset().mockResolvedValue(undefined);
  kits.reportOutgoing.mockReset().mockResolvedValue(0);
  kits.reportAudio.mockReset().mockResolvedValue(undefined);
  kits.createPicture.mockReset().mockResolvedValue({ release: vi.fn() });
  kits.createImageSource.mockReset();
  kits.createCallId.mockReset().mockReturnValue('local-system-call');
  kits.getOutputDevices.mockReset().mockReturnValue([{ deviceType: 'earpiece' }]);
  kits.getAvailableDevices.mockReset().mockReturnValue([{ deviceType: 'earpiece' }, { deviceType: 'speaker' }]);
  kits.isEnhancedRoutingSupported.mockReset().mockReturnValue(true);
  kits.selectOutputDevice.mockReset().mockResolvedValue(undefined);
  kits.getDefaultOutputDevice.mockReset().mockReturnValue('default');
  kits.isAudioSessionActivated.mockReset().mockReturnValue(false);
  kits.setAudioSessionScene.mockReset();
  kits.activateAudioSession.mockReset().mockImplementation(async () => { kits.isAudioSessionActivated.mockReturnValue(true); });
  kits.deactivateAudioSession.mockReset().mockImplementation(async () => { kits.isAudioSessionActivated.mockReturnValue(false); });
  kits.onOutputDeviceChange.mockReset(); kits.offOutputDeviceChange.mockReset();
  kits.setDefaultOutputDevice.mockReset().mockImplementation(async deviceType => {
    const preferred = kits.getOutputDevices();
    const hasAccessory = ['sco', 'wired'].includes(preferred[0]?.deviceType);
    if (!hasAccessory) kits.getOutputDevices.mockReturnValue([{ deviceType }]);
    kits.onOutputDeviceChange.mock.lastCall?.[1]({ devices: hasAccessory ? preferred : [{ deviceType }] });
  });
  kits.checkAccessToken.mockReset().mockReturnValue(-1);
  kits.requestPermissions.mockReset().mockResolvedValue({ authResults: [] });
  kits.showToast.mockReset();
  kits.createAVPlayer.mockReset();
  kits.getRingerMode.mockReset().mockReturnValue('normal');
  kits.startVibration.mockReset().mockResolvedValue(undefined);
  kits.stopVibrationSync.mockReset();
  kits.requestSuspendDelay.mockReset().mockImplementation(() => { throw new Error('Unavailable in fixture'); });
  kits.cancelSuspendDelay.mockReset();
  kits.setCommunicationDevice.mockReset().mockImplementation(async (_device, enabled) => {
    kits.getOutputDevices.mockReturnValue([{ deviceType: enabled ? 'speaker' : 'earpiece' }]);
  });
  vi.spyOn(VoipBridge, 'startStream').mockImplementation(() => {});
  vi.spyOn(VoipBridge, 'finish').mockImplementation(() => {});
  vi.spyOn(VoipBridge, 'request').mockResolvedValue({} as any);
  VoipBridge.current = null;
  VoipBridge.reset();
  vi.mocked(VoipBridge.finish).mockClear();
});
afterEach(() => { VoipBridge.clearPendingIncoming(); VoipBridge.reset(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('Harmony cellular call interruption', () => {
  it.each(['audio', 'video'])('ends the owned %s call once when a cellular call is answered', mediaType => {
    vi.mocked(VoipBridge.finish).mockImplementation(actualFinish);
    cellular.on.mockClear();
    cellular.off.mockClear();
    VoipBridge.configuration = { ...session('alice'), protocol: 'im-voip-v1' };
    const callId = 'cellular-interruption-' + mediaType;
    VoipBridge.mediaId = callId;
    VoipBridge.adopt({ callId, callerId: 'alice', callerDeviceId: 'fixture-device',
      calleeId: 'bob', state: 'active', version: 1, mediaType } as any);
    expect(cellular.on.mock.calls.map(([event, options]) => [event, options.slotId])).toEqual([
      ['callStateChange', 0], ['callStateChange', 1],
    ]);
    const firstSlot = cellular.on.mock.calls[0][2];
    const secondSlot = cellular.on.mock.calls[1][2];
    for (const state of [1, 0, 2]) secondSlot({ state });
    expect(VoipBridge.current?.callId).toBe(callId);
    expect(VoipBridge.finish).not.toHaveBeenCalled();

    secondSlot({ state: 3 });
    firstSlot({ state: 3 });
    expect(VoipBridge.finish).toHaveBeenCalledExactlyOnceWith('ended');
    expect(VoipBridge.current).toBeNull();
    expect(cellular.off.mock.calls).toEqual([['callStateChange', firstSlot], ['callStateChange', secondSlot]]);
  });
});

describe('Harmony outgoing waiting sound', () => {
  function fixture(mediaType: 'audio' | 'video') {
    const resourceManager = { getRawFdSync: vi.fn(() => ({ fd: 3, offset: 8, length: 1024 })), closeRawFdSync: vi.fn() };
    const player = { on: vi.fn(), prepare: vi.fn().mockResolvedValue(undefined),
      play: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
    VoipBridge.context = { resourceManager } as any;
    VoipBridge.configuration = session('alice');
    VoipBridge.current = { callId: 'outgoing', callerId: 'alice', state: 'ringing', mediaType,
      expiresAt: Date.now() + 30_000 } as any;
    VoipBridge.connected = true;
    kits.createAVPlayer.mockResolvedValue(player);
    const command = (enabled: boolean) => VoipBridge.execute(JSON.stringify({ op: 'ringback', scope: 'alice', callId: 'outgoing', enabled }));
    return { resourceManager, player, command };
  }

  it.each([['audio', 'voice'], ['video', 'video']] as const)(
    'plays %s waiting sound through its communication stream and stops on hangup', async (mediaType, usage) => {
      const { resourceManager, player, command } = fixture(mediaType);
      command(true);
      await flushPromises();
      expect(resourceManager.getRawFdSync).toHaveBeenCalledOnce();
      command(true);
      expect(kits.createAVPlayer).toHaveBeenCalledOnce();
      const changeState = player.on.mock.calls.find(([type]) => type === 'stateChange')![1];
      changeState('initialized');
      expect(player).toHaveProperty('audioRendererInfo', { usage, rendererFlags: 0 });
      changeState('prepared');
      expect(player.play).toHaveBeenCalledOnce();
      command(false);
      changeState('prepared');
      expect(player.play).toHaveBeenCalledOnce();
      await flushPromises();
      expect(player.release).toHaveBeenCalledOnce();
      expect(resourceManager.closeRawFdSync).toHaveBeenCalledOnce();
    },
  );

  it('keeps the same player when both Harmony abilities go to the background', async () => {
    const { resourceManager, player, command } = fixture('audio');
    VoipBridge.background = false;
    VoipBridge.mediaForeground = true;
    VoipBridge.audioRoute = 'earpiece';
    VoipBridge.syncOutgoingRingtone();
    await flushPromises();
    expect(resourceManager.getRawFdSync).toHaveBeenCalledOnce();
    const changeState = player.on.mock.calls.find(([type]) => type === 'stateChange')![1];
    changeState('initialized');
    changeState('prepared');
    expect(player.play).toHaveBeenCalledOnce();

    const setEntryHidden = (hidden: boolean) => VoipBridge.execute(JSON.stringify({ op: 'background', scope: 'alice', hidden }));
    setEntryHidden(true);
    VoipBridge.mediaForeground = false;
    VoipBridge.syncOutgoingRingtone();
    await Promise.resolve();
    expect(player.release).not.toHaveBeenCalled();

    VoipBridge.mediaForeground = true;
    VoipBridge.syncOutgoingRingtone();
    setEntryHidden(false);
    await Promise.resolve();
    expect(kits.createAVPlayer).toHaveBeenCalledOnce();

    command(false);
    await flushPromises();
    expect(player.release).toHaveBeenCalledOnce();
  });

});

describe('Harmony video permission recovery', () => {
  it('opens the system authorization page from the call permission button', () => {
    const openAppAuthorizeSetting = vi.fn();
    vi.stubGlobal('uni', { openAppAuthorizeSetting });
    openVoipAppSettings();
    expect(openAppAuthorizeSetting).toHaveBeenCalledExactlyOnceWith({});
  });

  it.each([false, true])('requests only the missing camera grant from the visible Ability (media foreground: %s)', async foreground => {
    const entry = { applicationInfo: { accessTokenId: 1 } } as NonNullable<typeof VoipBridge.context>;
    const media = { applicationInfo: { accessTokenId: 2 } } as NonNullable<typeof VoipBridge.mediaContext>;
    VoipBridge.context = entry;
    VoipBridge.mediaContext = media;
    VoipBridge.mediaForeground = foreground;
    kits.checkAccessToken.mockImplementation((_token, permission) => permission === 'ohos.permission.CAMERA' ? -1 : 0);
    kits.requestPermissions.mockResolvedValue({ authResults: [0] });

    await expect(VoipBridge.ensurePermissions('video')).resolves.toBe(true);
    expect(kits.requestPermissions).toHaveBeenCalledExactlyOnceWith(foreground ? media : entry, ['ohos.permission.CAMERA']);

    kits.checkAccessToken.mockReturnValue(0);
    await expect(VoipBridge.ensurePermissions('video')).resolves.toBe(true);
    expect(kits.requestPermissions).toHaveBeenCalledOnce();
  });
});

describe('Harmony system call cold start', () => {
  const convId = '245475557381246976';
  const msgId = '9223372036854775807';
  const callId = 'business-call';
  const systemId = 'huawei-system-call';
  const config = { ...session('alice'), protocol: 'im-voip-v1' };
  const invite = (override: Record<string, unknown> = {}) => ({
    type: 'voip', callId, convId, msgId, mediaType: 'video', calleeId: 'alice',
    displayName: 'Bob', expiresAt: Date.now() + 30000, ...override,
  });
  const push = (override: Record<string, unknown> = {}, nativeId = systemId) => ({
    callId: nativeId, data: JSON.stringify(invite(override)),
  });
  const message = () => ({
    convId, msgId, msgType: 'voip', senderId: 'bob', senderType: 1, msgStatus: 1,
    sendTime: Date.now(), body: { callId, roomName: 'authenticated-room', mediaType: 'video' },
  });
  const detail = { convType: 1, peerUserId: 'bob', peerName: 'Bob' };
  const setup = () => {
    vi.mocked(VoipBridge.finish).mockImplementation(actualFinish);
    VoipBridge.initialize(config);
  };
  const meetingConfig = { ...config, apiBaseUrl: 'https://testagent.xspaceagi.com' };
  const meetingPush = () => push({ scene: 'meeting', inviteId: 'qa-meeting', roomName: 'untrusted-room', passcode: '4321' });
  const meetingMessage = () => ({
    convId, msgId, msgType: 'meeting_invite', senderId: 'bob', sendTime: Date.now(),
    body: { inviteId: 'qa-meeting', roomName: '123456789', mediaType: 'video', title: '测试会议', passcode: '1234' },
  });
  const ringingCall = (mediaType: string) => ({
    callId, mediaType, state: 'ringing', callerId: 'bob', calleeId: 'alice', version: 1, expiresAt: Date.now() + 30_000,
  }) as Parameters<typeof VoipBridge.adopt>[0];

  function ringtoneFixture() {
    setup();
    const descriptor = { fd: 3, offset: 8, length: 1024 };
    const resourceManager = { getRawFdSync: vi.fn(() => descriptor), closeRawFdSync: vi.fn() };
    VoipBridge.context = { resourceManager } as any;
    const player = { on: vi.fn(), prepare: vi.fn().mockResolvedValue(undefined),
      play: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
    kits.createAVPlayer.mockResolvedValue(player);
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any).mockResolvedValueOnce(detail as any);
    return { descriptor, resourceManager, player };
  }

  it.each(['audio', 'video'])('rings for a foreground %s invitation until the caller cancels', async mediaType => {
    const { resourceManager, player } = ringtoneFixture();
    VoipBridge.background = false;
    vi.mocked(VoipBridge.request).mockReset().mockResolvedValue(detail as any);
    const incoming = message();
    incoming.body.mediaType = mediaType;
    await VoipBridge.receiveInvitation(incoming as any);
    await flushPromises();
    expect(resourceManager.getRawFdSync).toHaveBeenCalledExactlyOnceWith('voip/ringtone.m4a');
    expect(kits.report).not.toHaveBeenCalled();
    const changeState = player.on.mock.calls.find(([type]) => type === 'stateChange')![1];
    changeState('initialized');
    changeState('prepared');
    expect(player.play).toHaveBeenCalledOnce();

    VoipBridge.receiveSignal({ eventType: 'voip:cancel', payload: { convId, callId } } as any);
    await flushPromises();
    expect(player.release).toHaveBeenCalledOnce();
  });

  it('keeps control available for a background call and releases it when the caller cancels', async () => {
    ringtoneFixture();
    VoipBridge.background = true;
    vi.mocked(VoipBridge.startStream).mockClear();
    kits.requestSuspendDelay.mockReturnValueOnce({ requestId: 17 });

    await VoipBridge.incoming(push());
    expect(VoipBridge.startStream).toHaveBeenCalledOnce();
    expect(kits.requestSuspendDelay).toHaveBeenCalledOnce();

    VoipBridge.receiveSignal({ eventType: 'voip:cancel', payload: { convId, callId } } as any);
    expect(kits.cancelSuspendDelay).toHaveBeenCalledExactlyOnceWith(17);
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith(systemId, 'disconnected');
    expect(VoipBridge.current).toBeNull();
  });

  it.each([['audio', 'music', 'earpiece'], ['video', 'music', 'speaker']])(
    'applies the %s default using the OS route and retains later manual changes',
    async (mediaType, usage, route) => {
      setup();
      VoipBridge.adopt(ringingCall(mediaType));
      if (mediaType === 'video') kits.getOutputDevices.mockReturnValue([{ deviceType: 'speaker' }]);
      VoipBridge.speaker(mediaType === 'video', false);
      await flushPromises();
      expect(VoipBridge.audioRoutePending).toBe(false);
      expect(kits.getOutputDevices).toHaveBeenCalledWith({ usage, rendererFlags: 0 });
      expect(kits.setDefaultOutputDevice).toHaveBeenCalledExactlyOnceWith(route);
      expect(kits.setCommunicationDevice).not.toHaveBeenCalled();
      expect(VoipBridge.audioRoute).toBe(route);
      VoipBridge.speaker(mediaType === 'audio');
      VoipBridge.speaker(mediaType === 'video', false);
      await flushPromises();
      expect(VoipBridge.audioRoutePending).toBe(false);
      expect(VoipBridge.audioRoute).toBe(mediaType === 'audio' ? 'speaker' : 'earpiece');
      if (mediaType === 'video') {
        VoipBridge.speaker(true);
        await flushPromises();
        expect(VoipBridge.audioRoutePending).toBe(false);
        expect(VoipBridge.audioRoute).toBe('speaker');
        expect(kits.setDefaultOutputDevice.mock.calls).toEqual([['speaker'], ['earpiece'], ['speaker']]);
      } else {
        expect(kits.setDefaultOutputDevice.mock.calls).toEqual([['earpiece'], ['speaker']]);
      }
      expect(kits.activateAudioSession).toHaveBeenCalledOnce();
      expect(kits.selectOutputDevice).toHaveBeenCalledWith(expect.objectContaining({ deviceType: route }));
      VoipBridge.finish('ended', false);
      await flushPromises();
      expect(kits.deactivateAudioSession).toHaveBeenCalledOnce();
      expect(kits.setDefaultOutputDevice).toHaveBeenLastCalledWith('default');
      expect(kits.offOutputDeviceChange).toHaveBeenCalledExactlyOnceWith('currentOutputDeviceChanged', kits.onOutputDeviceChange.mock.lastCall?.[1]);
    },
  );

  it('routes ArkWeb music audio to the earpiece instead of only changing the call session', async () => {
    setup();
    VoipBridge.adopt(ringingCall('audio'));
    let voiceDevice = 'speaker';
    let mediaDevice = 'speaker';
    kits.getOutputDevices.mockImplementation(({ usage }) => [{ deviceType: usage === 'music' ? mediaDevice : voiceDevice }]);
    kits.setDefaultOutputDevice.mockImplementation(async device => { voiceDevice = device; });
    kits.selectOutputDevice.mockImplementation(async device => { mediaDevice = device.deviceType; });

    VoipBridge.speaker(false);
    await flushPromises();
    expect(VoipBridge.audioRoutePending).toBe(false);
    expect(voiceDevice).toBe('earpiece');
    expect(mediaDevice).toBe('earpiece');
    expect(VoipBridge.audioRoute).toBe('earpiece');

    VoipBridge.finish('ended', false);
    await flushPromises();
    expect(mediaDevice).toBe('speaker');
  });

  it.each([['sco', 'bluetooth'], ['wired', 'headset']])(
    'keeps the connected %s device when the video default is applied',
    async (deviceType, route) => {
      setup();
      VoipBridge.adopt(ringingCall('video'));
      kits.getOutputDevices.mockReturnValue([{ deviceType }]);
      VoipBridge.speaker(true, false);
      await flushPromises();
      expect(VoipBridge.audioRoutePending).toBe(false);
      expect(kits.setCommunicationDevice).not.toHaveBeenCalled();
      expect(kits.selectOutputDevice).not.toHaveBeenCalled();
      expect(VoipBridge.queue).toContainEqual(expect.objectContaining({ type: 'audioRoute', selected: route }));
      VoipBridge.finish('ended', false);
      expect(kits.deactivateAudioSession).not.toHaveBeenCalled();
    },
  );

  it('keeps a system mute during an early locked-screen answer while IM validates the call', async () => {
    setup();
    vi.useFakeTimers();
    let resolveMessage!: (value: any) => void;
    vi.mocked(VoipBridge.request).mockReturnValueOnce(new Promise(resolve => { resolveMessage = resolve; }))
      .mockResolvedValueOnce(detail as any);
    vi.spyOn(VoipBridge, 'ensurePermissions').mockResolvedValue(true);
    const media = vi.spyOn(VoipBridge, 'startMedia').mockImplementation(() => {});

    const pending = VoipBridge.incoming(push());
    expect(VoipBridge.request).toHaveBeenCalledExactlyOnceWith(`/api/instant-message/messages/${msgId}?convId=${convId}`, '', true);
    await vi.advanceTimersByTimeAsync(1800);
    await VoipBridge.incoming(push());
    await VoipBridge.incoming(push({}, 'duplicate-system-call'));
    await VoipBridge.receiveInvitation(message() as any);
    const answer = { callId: systemId, voipCallUiEvent: 'answer-voice' } as any;
    VoipBridge.systemEvent(answer);
    VoipBridge.systemEvent(answer);
    VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: 'muted' } as any);
    expect(kits.report).toHaveBeenCalledOnce();
    expect(kits.reportError).toHaveBeenCalledWith('duplicate-system-call', 'busy');
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith(systemId, 'answered');
    expect(media).not.toHaveBeenCalled();
    expect(VoipBridge.current).toBeNull();
    expect(hasNativeVoipCall()).toBe(true);

    resolveMessage(message()); await pending;
    expect(VoipBridge.microphone).toBe(false);
    expect(media).not.toHaveBeenCalled();
    VoipBridge.mediaForeground = true;
    VoipBridge.mediaContentLoaded = true;
    VoipBridge.resumeSystemAnswer();
    VoipBridge.resumeSystemAnswer();
    await flushPromises();
    expect(media).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      callId, state: 'connecting', mediaType: 'audio', roomName: 'authenticated-room',
    }));
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith(systemId, 'answered');
    vi.spyOn(VoipBridge, 'startTask').mockResolvedValue();
    vi.spyOn(VoipBridge, 'mediaJoined').mockResolvedValue();
    VoipBridge.mediaEvent(JSON.stringify({ type: 'connected', callId }));
    expect(kits.reportState).toHaveBeenCalledOnce();
    VoipBridge.mediaEvent(JSON.stringify({ type: 'peerMediaReady', callId }));
    expect(kits.reportState).toHaveBeenLastCalledWith(systemId, 'active', 'voice');
    expect(VoipBridge.current?.state).toBe('active');
    VoipBridge.speaker(true);
    await flushPromises();
    expect(VoipBridge.audioRoutePending).toBe(false);
    expect(VoipBridge.audioRoute).toBe('speaker');
    VoipBridge.speaker(false);
    await flushPromises();
    expect(VoipBridge.audioRoutePending).toBe(false);
    expect(VoipBridge.audioRoute).toBe('earpiece');
  });

  it('applies the system mute and reports the media result for the same call', () => {
    setup();
    VoipBridge.nativeId = systemId;
    VoipBridge.adopt(ringingCall('video'));
    const sendMedia = vi.spyOn(VoipBridge, 'media').mockImplementation(() => {});
    const command = (enabled: boolean) => ({ op: 'microphone', callId, enabled });
    const mediaResult = (id: string, enabled: boolean) =>
      VoipBridge.mediaEvent(JSON.stringify({ type: 'microphone', callId: id, enabled }));

    VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: 'muted' } as any);
    expect(sendMedia).toHaveBeenLastCalledWith(JSON.stringify(command(false)));
    mediaResult('previous-call', false);
    expect(kits.reportAudio).not.toHaveBeenCalled();
    mediaResult(callId, false);
    expect(kits.reportAudio).toHaveBeenLastCalledWith(systemId, 'muted');

    VoipBridge.execute(JSON.stringify({ ...command(true), scope: 'alice' }));
    expect(sendMedia).toHaveBeenLastCalledWith(JSON.stringify(command(true)));
    mediaResult(callId, true);
    expect(kits.reportAudio.mock.calls).toEqual([[systemId, 'muted'], [systemId, 'unmuted']]);
  });

  it.each(['voice', 'video'])('does not request media access when the caller cancels %s answer before the window is ready', async event => {
    setup();
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any).mockResolvedValueOnce(detail as any);
    const permission = vi.spyOn(VoipBridge, 'ensurePermissions');
    await VoipBridge.incoming(push());
    VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: `answer-${event}` } as any);
    VoipBridge.receiveSignal({ eventType: 'voip:cancel', payload: { convId, callId } } as any);

    VoipBridge.mediaForeground = true;
    VoipBridge.mediaContentLoaded = true;
    VoipBridge.resumeSystemAnswer();
    expect(permission).not.toHaveBeenCalled();
    expect(VoipBridge.current).toBeNull();
  });

  it('keeps a background voice answer on native audio after its window opens and backgrounds again', async () => {
      const mediaType = 'audio', event = 'voice';
      setup();
      const authenticated = message();
      authenticated.body.mediaType = 'audio';
      vi.mocked(VoipBridge.request).mockResolvedValueOnce(authenticated as any).mockResolvedValueOnce(detail as any)
        .mockResolvedValue({ wsUrl: 'wss://rtc.example.test', token: 'participant-token' } as any);
      vi.spyOn(VoipBridge, 'ensurePermissions').mockResolvedValue(true);
      const nativeStart = vi.fn().mockResolvedValue(undefined);
      const nativeStop = vi.fn().mockResolvedValue(undefined);
      VoipBridge.nativeVoiceStart = nativeStart;
      VoipBridge.nativeVoiceStop = nativeStop;
      await VoipBridge.incoming(push({ mediaType }));
      VoipBridge.context = { applicationInfo: { accessTokenId: 1 } } as any;
      VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: `answer-${event}` } as any);
      await flushPromises();
      expect(VoipBridge.current?.state).toBe('connecting');
      expect(VoipBridge.nativeVoiceCallId).toBe(callId);
      expect(nativeStart).toHaveBeenCalledOnce();

      VoipBridge.mediaForeground = true;
      VoipBridge.mediaContentLoaded = true;
      await VoipBridge.resumeNativeMedia();
      VoipBridge.mediaForeground = false;
      VoipBridge.mediaForeground = true;
      await VoipBridge.resumeNativeMedia();
      expect(VoipBridge.nativeVoiceCallId).toBe(callId);
      expect(nativeStop).not.toHaveBeenCalled();
      expect(VoipBridge.commands.some(command => command.includes('"op":"connect"'))).toBe(false);
    });

  it('starts native audio for a background video system answer and hands it to the call window once', async () => {
      const mediaType = 'video', event = 'video';
      setup();
      const authenticated = message();
      authenticated.body.mediaType = mediaType;
      vi.mocked(VoipBridge.request).mockResolvedValueOnce(authenticated as any).mockResolvedValueOnce(detail as any)
        .mockResolvedValue({ wsUrl: 'wss://rtc.example.test', token: 'participant-token' } as any);
      const permissions = vi.spyOn(VoipBridge, 'ensurePermissions').mockResolvedValue(true);
      const nativeStart = vi.fn().mockResolvedValue(undefined);
      let releaseNative!: () => void;
      const nativeStop = vi.fn(() => new Promise<void>(resolve => { releaseNative = resolve; }));
      VoipBridge.nativeVoiceStart = nativeStart;
      VoipBridge.nativeVoiceStop = nativeStop;
      await VoipBridge.incoming(push({ mediaType }));
      VoipBridge.context = { applicationInfo: { accessTokenId: 1 } } as any;
      const answer = { callId: systemId, voipCallUiEvent: `answer-${event}` } as any;
      VoipBridge.systemEvent(answer);
      VoipBridge.systemEvent(answer);
      await flushPromises();
      expect(nativeStart).toHaveBeenCalledExactlyOnceWith(
        VoipBridge.context, callId, 'wss://rtc.example.test', 'participant-token');
      expect(VoipBridge.current?.state).toBe('connecting');
      expect(permissions.mock.calls).toEqual([['audio']]);
      expect(VoipBridge.commands.some(command => command.includes('"op":"connect"'))).toBe(false);
      const joined = vi.spyOn(VoipBridge, 'mediaJoined').mockResolvedValue(undefined);
      vi.spyOn(VoipBridge, 'startTask').mockResolvedValue(undefined);
      VoipBridge.mediaEvent(JSON.stringify({ type: 'connected', callId }));
      VoipBridge.mediaEvent(JSON.stringify({ type: 'peerMediaReady', callId }));
      expect(VoipBridge.current?.state).toBe('active');
      expect(joined).toHaveBeenCalledOnce();

      VoipBridge.mediaForeground = true;
      VoipBridge.mediaContentLoaded = true;
      const first = VoipBridge.resumeNativeMedia();
      await flushPromises();
      expect(nativeStop).toHaveBeenCalledOnce();
      await VoipBridge.resumeNativeMedia();
      expect(nativeStop).toHaveBeenCalledOnce();
      expect(VoipBridge.commands.some(command => command.includes('"op":"connect"'))).toBe(false);
      releaseNative();
      await first;
      await flushPromises();
      expect(VoipBridge.commands.some(command => command.includes('"op":"connect"'))).toBe(true);
      VoipBridge.mediaEvent(JSON.stringify({ type: 'connected', callId }));
      expect(joined).toHaveBeenCalledOnce();
      expect(VoipBridge.current?.state).toBe('active');
      expect(permissions.mock.calls).toEqual([['audio'], ['video']]);
    });

  it('rejects expired or wrong-account pushes and never uses a naked business ID for Call Service', async () => {
    setup();
    await VoipBridge.incoming(push({ expiresAt: Date.now() - 1 }));
    await VoipBridge.incoming(push({ calleeId: 'bob' }));
    await VoipBridge.incoming(push({ scene: 'meeting' }));
    await VoipBridge.incoming({ data: JSON.stringify(invite()) } as any);
    expect(kits.reportError.mock.calls).toEqual(Array(3).fill([systemId, 'other']));
    expect(kits.report).not.toHaveBeenCalled();
    expect(VoipBridge.request).not.toHaveBeenCalled();
  });

  it('waits for the IM message before routing a cold-start meeting answer to the app', async () => {
    vi.mocked(VoipBridge.finish).mockImplementation(actualFinish);
    const startAbility = vi.fn().mockResolvedValue(undefined);
    VoipBridge.context = { abilityInfo: { bundleName: 'com.nuwax.apphm', moduleName: 'entry' }, startAbility } as any;
    VoipBridge.initialize(meetingConfig, true);
    vi.useFakeTimers();
    let resolveMessage!: (value: any) => void;
    vi.mocked(VoipBridge.request).mockReturnValueOnce(new Promise(resolve => { resolveMessage = resolve; }));
    const startMedia = vi.spyOn(VoipBridge, 'startMedia');
    const pending = VoipBridge.incoming(meetingPush());
    await vi.advanceTimersByTimeAsync(1800);
    expect(kits.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      callId: systemId, abilityName: 'EntryAbility', isConferenceCall: true,
    }));
    expect(hasNativeVoipCall()).toBe(false);

    VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: 'answer-voice' } as any);
    expect(startAbility).not.toHaveBeenCalled();
    expect(VoipBridge.queue.filter(event => event.type === 'meetingInvite')).toEqual([]);
    resolveMessage(meetingMessage());
    await pending;

    VoipBridge.initialize({ ...meetingConfig, scope: 'ui-scope' });
    expect(VoipBridge.queue.filter(event => event.type === 'meetingInvite')).toEqual([expect.objectContaining({
      scope: 'ui-scope', action: 'accept', convId, msgId, inviteId: 'qa-meeting',
      roomName: '123456789', passcode: '1234', mediaType: 'audio', handoffExpiresAt: Date.now() + 60_000,
    })]);
    expect(startAbility).toHaveBeenCalledOnce();
    expect(kits.reportState).toHaveBeenLastCalledWith(systemId, 'disconnected');
    expect(VoipBridge.current).toBeNull();
    expect(startMedia).not.toHaveBeenCalled();
  });

});

describe('Harmony push registration lifetime', () => {
  it('registers the actual bundle and explicit environment', async () => {
    token.get.mockResolvedValue('current-push-token');
    VoipBridge.initialize(session('alice'));
    await flushPromises();
    expect(VoipBridge.request).toHaveBeenCalledOnce();
    const [path, body] = vi.mocked(VoipBridge.request).mock.calls[0];
    expect(path).toBe('/devices');
    expect(JSON.parse(body!)).toEqual({
      channel: 'harmonyPush', token: 'current-push-token', bundleId: 'com.nuwax.app', environment: 'development',
    });
  });

  it.each([false, true])('drops a token resolved after logout (replacement account %s)', async replacement => {
    let resolve!: (value: string) => void;
    const previous = new Promise<string>(complete => { resolve = complete; });
    token.get.mockReturnValueOnce(previous).mockResolvedValue('new-account-token');
    VoipBridge.initialize(session('alice'));
    VoipBridge.reset();
    if (replacement) VoipBridge.initialize(session('bob'));
    resolve('old-account-token');
    await previous;
    const registrations = vi.mocked(VoipBridge.request).mock.calls.map(([, body]) => JSON.parse(body!));
    expect(registrations.map(body => body.token)).toEqual(replacement ? ['new-account-token'] : []);
  });
});

describe('PC-aligned business lifecycle', () => {
  function setup() {
    VoipBridge.initialize({ ...session('alice'), protocol: 'im-voip-v1' });
    vi.mocked(VoipBridge.request).mockClear();
  }
  const outgoing = () => ({ callId: 'c1', convId: 'chat', version: 1, state: 'ringing',
    callerId: 'alice', callerDeviceId: 'fixture-device', calleeId: 'bob', acceptedDeviceId: '',
    msgId: '', roomName: 'call-c1', mediaType: 'audio', expiresAt: Date.now() + 60000, connectedAt: 0 } as any);
  function activeWindow(foreground: boolean) {
    setup();
    vi.useFakeTimers();
    vi.mocked(VoipBridge.finish).mockImplementation(actualFinish);
    VoipBridge.current = { ...outgoing(), state: 'active' };
    VoipBridge.mediaForeground = foreground;
    VoipBridge.connected = true;
    VoipBridge.readySent = true;
    const window = { terminateSelf: vi.fn().mockResolvedValue(undefined), startAbility: vi.fn() };
    VoipBridge.mediaContext = window as any;
    return window;
  }
  it.each(['local', 'remote'])('closes the foreground call window once after %s hangup', async side => {
    const window = activeWindow(true);
    if (side === 'local') await VoipBridge.action('end');
    else VoipBridge.mediaEvent(JSON.stringify({ type: 'remoteEnded', callId: 'c1' }));
    expect(VoipBridge.current).toBeNull();
    expect(window.terminateSelf).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(350);
    VoipBridge.closeEndedMedia();
    expect(window.terminateSelf).toHaveBeenCalledOnce();
    expect(window.startAbility).not.toHaveBeenCalled();
  });
  it('keeps the minimized call during reconnection, then closes it on peer hangup without foregrounding the app', () => {
    const window = activeWindow(false);
    VoipBridge.mediaEvent(JSON.stringify({ type: 'reconnecting', callId: 'c1' }));
    VoipBridge.closeEndedMedia();
    VoipBridge.mediaEvent(JSON.stringify({ type: 'remoteEnded', callId: 'other' }));
    expect(VoipBridge.reconnecting).toBe(true);
    expect(window.terminateSelf).not.toHaveBeenCalled();
    VoipBridge.mediaEvent(JSON.stringify({ type: 'remoteEnded', callId: 'c1' }));
    expect(window.terminateSelf).toHaveBeenCalledOnce();
    expect(window.startAbility).not.toHaveBeenCalled();
  });
  it.each(['new call', 'new window', 'pending answer'])('ignores a stale automatic close after a %s', async change => {
    const window = activeWindow(true);
    await VoipBridge.action('end');
    const next = { terminateSelf: vi.fn() };
    if (change === 'new call') VoipBridge.current = { ...outgoing(), callId: 'c2' };
    if (change === 'new window') VoipBridge.mediaContext = next as any;
    if (change === 'pending answer') VoipBridge.pendingIncoming = { invite: { callId: 'c2' }, timer: -1 } as any;
    await vi.advanceTimersByTimeAsync(500);
    expect(window.terminateSelf).not.toHaveBeenCalled();
    expect(next.terminateSelf).not.toHaveBeenCalled();
  });
  it('cancels the remote invitation when hanging up before the peer joins', () => {
    setup();
    VoipBridge.current = { ...outgoing(), msgId: 'm1' };
    VoipBridge.mediaId = 'c1';
    VoipBridge.connected = true;
    VoipBridge.mediaEvent(JSON.stringify({ type: 'microphone', callId: 'c1', enabled: true }));
    expect(VoipBridge.current?.state).toBe('ringing');
    expect(VoipBridge.readySent).toBe(false);
    vi.mocked(VoipBridge.finish).mockImplementation(actualFinish);
    VoipBridge.businessAction('cancel', 'audio');
    expect(VoipBridge.request).toHaveBeenCalledWith('/ended', expect.stringContaining('"reason":"cancel"'), false, expect.any(Object));
    expect(VoipBridge.current).toBeNull();
  });
  it('uses the native owner for an outgoing voice call when available', async () => {
    setup();
    const call = outgoing();
    VoipBridge.current = call;
    VoipBridge.context = { applicationInfo: { accessTokenId: 1 } } as any;
    const nativeStart = vi.fn().mockResolvedValue(undefined);
    VoipBridge.nativeVoiceStart = nativeStart;
    vi.mocked(VoipBridge.request).mockResolvedValue({ wsUrl: 'wss://rtc.example.test', token: 'participant-token' } as any);

    await VoipBridge.connect(call);

    expect(nativeStart).toHaveBeenCalledExactlyOnceWith(VoipBridge.context, call.callId,
      'wss://rtc.example.test', 'participant-token');
    expect(VoipBridge.nativeVoiceCallId).toBe(call.callId);
    expect(VoipBridge.commands.some(command => command.includes('"op":"connect"'))).toBe(false);
  });
  it.each([false, true])('keeps microphone enabled=%s when the window loads after native voice', async enabled => {
    setup();
    const call = outgoing();
    VoipBridge.current = call;
    VoipBridge.context = { applicationInfo: { accessTokenId: 1 } } as any;
    VoipBridge.nativeId = 'voice-panel';
    VoipBridge.nativeVoiceStart = vi.fn().mockResolvedValue(undefined);
    const mute = vi.fn((muted: boolean) => {
      VoipBridge.mediaEvent(JSON.stringify({ type: 'microphone', callId: call.callId, enabled: !muted }));
    });
    VoipBridge.nativeVoiceMute = mute;
    vi.mocked(VoipBridge.request).mockResolvedValue({ wsUrl: 'wss://rtc.example.test', token: 'participant-token' } as any);
    const connecting = VoipBridge.connect(call);
    // 凭证返回前先操作一次系统面板，原生语音建立后用户又切换了开麦状态。
    VoipBridge.systemEvent({ callId: 'voice-panel', voipCallUiEvent: enabled ? 'muted' : 'unmuted' } as any);
    expect(VoipBridge.microphone).toBe(!enabled);
    await connecting;
    VoipBridge.execute(JSON.stringify({ scope: 'alice', op: 'microphone', callId: call.callId, enabled }));
    expect(mute).toHaveBeenCalledExactlyOnceWith(!enabled);
    VoipBridge.mediaEvent(JSON.stringify({ type: 'webReady' }));
    expect(VoipBridge.microphone).toBe(enabled);
    expect(mute).toHaveBeenCalledOnce();
  });
  it('still delivers the queued connection once when the web window owns the call', async () => {
    setup();
    const call = outgoing();
    VoipBridge.current = call;
    VoipBridge.mediaForeground = true;
    vi.mocked(VoipBridge.request).mockResolvedValue({ wsUrl: 'wss://rtc.example.test', token: 'participant-token' } as any);
    await VoipBridge.connect(call);
    const deliver = vi.spyOn(VoipBridge, 'media').mockImplementation(() => {});
    VoipBridge.mediaEvent(JSON.stringify({ type: 'webReady' }));
    VoipBridge.mediaEvent(JSON.stringify({ type: 'webReady' }));
    expect(deliver).toHaveBeenCalledOnce();
    expect(JSON.parse(deliver.mock.calls[0][0])).toMatchObject({ op: 'connect', callId: call.callId });
  });
  it('does not let a previous token authentication failure clear the refreshed session', async () => {
    setup(); let finish!: (response: any) => void;
    transport.request.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const pending = actualRequest('/answered', '{}');
    VoipBridge.initialize({ ...session('alice'), protocol: 'im-voip-v1', accessToken: 'new-fixture' });
    finish({ responseCode: 401, result: '{"code":"EXPIRED","data":null}' });
    await expect(pending).rejects.toThrow('CALL_ACTION_FAILED');
    expect(VoipBridge.configuration?.accessToken).toBe('new-fixture');
    expect(VoipBridge.queue.some(event => event.type === 'localEnded' && event.reason === 'sessionExpired')).toBe(false);
  });
});

describe('IM call event ordering and isolation', () => {
  const invitation = () => ({ msgType: 'voip', senderType: 1, senderId: 'bob', convId: 'chat', msgId: '1987654321098765432', sendTime: Date.now(), body: { callId: 'c1', roomName: 'call-c1', mediaType: 'audio' } });
  const setup = () => {
    token.get.mockResolvedValue('unused');
    VoipBridge.initialize({ ...session('alice'), protocol: 'im-voip-v1' });
    vi.mocked(VoipBridge.request).mockResolvedValue({ convType: 1, peerUserId: 'bob', peerName: 'Bob' } as any);
    return vi.spyOn(VoipBridge, 'adopt').mockImplementation(() => {});
  };
  it('does not revive an invitation after its cancel arrived first', async () => {
    const adopt = setup();
    VoipBridge.receiveSignal({ eventType: 'voip:cancel', payload: { callId: 'c1', convId: 'chat' } } as any);
    await VoipBridge.receiveInvitation(invitation() as any);
    expect(adopt).not.toHaveBeenCalled();
  });
});
