import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const token = vi.hoisted(() => ({ get: vi.fn() }));
const transport = vi.hoisted(() => ({ request: vi.fn(), destroy: vi.fn() }));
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
  CallAudioEvent: { AUDIO_EVENT_SPEAKER_ON: 'speaker-on', AUDIO_EVENT_SPEAKER_OFF: 'speaker-off' },
  VoipCallFailureCause: { OTHER: 'other', ROUTE_BUSY: 'busy' },
  VoipCallState: {
    VOIP_CALL_STATE_DIALING: 'dialing', VOIP_CALL_STATE_RINGING: 'ringing', VOIP_CALL_STATE_ANSWERED: 'answered',
    VOIP_CALL_STATE_ACTIVE: 'active', VOIP_CALL_STATE_DISCONNECTED: 'disconnected',
  },
  VoipCallUiEvent: { VOIP_CALL_EVENT_VOICE_ANSWER: 'answer-voice', VOIP_CALL_EVENT_VIDEO_ANSWER: 'answer-video',
    VOIP_CALL_EVENT_REJECT: 'reject', VOIP_CALL_EVENT_HANGUP: 'hangup', VOIP_CALL_EVENT_MUTE_RINGTONE: 'mute-ringtone',
    VOIP_CALL_EVENT_SPEAKER_ON: 'speaker-on', VOIP_CALL_EVENT_SPEAKER_OFF: 'speaker-off' },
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

import { VoipBridge, VoipBusinessPolicy } from '../../uni_modules/nuwax-voip/utssdk/app-harmony/VoipBridge.ets';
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
  VoipBridge.context = null;
  VoipBridge.mediaContext = null;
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
      await vi.waitFor(() => expect(resourceManager.getRawFdSync).toHaveBeenCalledOnce());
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
      await vi.waitFor(() => expect(player.release).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(resourceManager.closeRawFdSync).toHaveBeenCalledOnce());
    },
  );

  it('keeps the waiting sound while the app hides behind the media Ability', async () => {
    const { player, command } = fixture('audio');
    command(true);
    await vi.waitFor(() => expect(kits.createAVPlayer).toHaveBeenCalledOnce());
    const changeState = player.on.mock.calls.find(([type]) => type === 'stateChange')![1];
    changeState('initialized');
    changeState('prepared');
    expect(player.play).toHaveBeenCalledOnce();
    // 媒体 Ability 抢到前台后 EntryAbility 必然 hidden；这不是用户离开通话。
    VoipBridge.execute(JSON.stringify({ op: 'background', scope: 'alice', hidden: true }));
    expect(VoipBridge.background).toBe(true);
    expect(player.release).not.toHaveBeenCalled();
    command(false);
    await vi.waitFor(() => expect(player.release).toHaveBeenCalledOnce());
  });

  it('releases a player that finishes creating after the call was stopped', async () => {
    const { player, command } = fixture('audio');
    let resolve!: (player: any) => void;
    kits.createAVPlayer.mockReturnValue(new Promise(done => { resolve = done; }));
    command(true);
    await vi.waitFor(() => expect(kits.createAVPlayer).toHaveBeenCalledOnce());
    command(false);
    resolve(player);
    await vi.waitFor(() => expect(player.release).toHaveBeenCalledOnce());
    expect(player.play).not.toHaveBeenCalled();
  });

  it('releases a pending player when the call is no longer ringing', async () => {
    const { resourceManager, player, command } = fixture('video');
    command(true);
    await vi.waitFor(() => expect(resourceManager.getRawFdSync).toHaveBeenCalledOnce());
    const changeState = player.on.mock.calls.find(([type]) => type === 'stateChange')![1];
    VoipBridge.current!.state = 'connecting';
    changeState('prepared');
    expect(player.play).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(player.release).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(resourceManager.closeRawFdSync).toHaveBeenCalledOnce());
  });

  it('plays in the native call screen even when the entry screen is hidden', async () => {
    const { resourceManager, player } = fixture('video');
    VoipBridge.background = true;
    VoipBridge.mediaForeground = true;
    VoipBridge.audioRoute = 'speaker';
    VoipBridge.audioRoutePending = true;
    VoipBridge.syncOutgoingRingtone();
    expect(kits.createAVPlayer).not.toHaveBeenCalled();
    VoipBridge.audioRoutePending = false;
    VoipBridge.syncOutgoingRingtone();
    await vi.waitFor(() => expect(resourceManager.getRawFdSync).toHaveBeenCalledOnce());
    VoipBridge.mediaForeground = false;
    VoipBridge.syncOutgoingRingtone();
    await vi.waitFor(() => expect(player.release).toHaveBeenCalledOnce());
  });

  it('plays through the available speaker when the device has no earpiece', async () => {
    const { resourceManager, player } = fixture('audio');
    VoipBridge.background = false;
    VoipBridge.audioRoute = 'speaker';
    VoipBridge.audioRoutePending = false;
    VoipBridge.syncOutgoingRingtone();
    expect(kits.createAVPlayer).not.toHaveBeenCalled();
    kits.getAvailableDevices.mockReturnValue([{ deviceType: 'speaker' }]);
    VoipBridge.syncOutgoingRingtone();
    await vi.waitFor(() => expect(resourceManager.getRawFdSync).toHaveBeenCalledOnce());
    VoipBridge.current!.state = 'ended';
    VoipBridge.syncOutgoingRingtone();
    await vi.waitFor(() => expect(player.release).toHaveBeenCalledOnce());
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

describe('Harmony in-call hints', () => {
  it('shows a silent native toast only while a call is active', () => {
    VoipBridge.configuration = session('alice');
    VoipBridge.mediaForeground = true;
    VoipBridge.current = { callId: 'active-call', state: 'active' } as any;

    VoipBridge.execute(JSON.stringify({ op: 'mediaHint', scope: 'alice', title: '项目群', detail: '有一条新消息' }));
    expect(kits.showToast).toHaveBeenCalledExactlyOnceWith({ message: '项目群：有一条新消息' });

    VoipBridge.current = { callId: 'ended-call', state: 'ended' } as any;
    VoipBridge.execute(JSON.stringify({ op: 'mediaHint', scope: 'alice', title: '会议邀请', detail: '' }));
    expect(kits.showToast).toHaveBeenCalledOnce();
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
  it('enables business calls in release and checks the push environment', () => {
    buildProfile.DEBUG = false;
    VoipBridge.initialize(config);
    expect(VoipBridge.configuration).toBeNull();
    VoipBridge.initialize({
      ...config, apiBaseUrl: 'https://agent.nuwax.com', development: false,
      businessEnabled: true, pushBusinessEnvironment: 'production',
    });
    expect(VoipBridge.business()).toBe(true);
    expect(VoipBridge.pushInvitation(JSON.stringify(invite({
      scene: 'meeting', inviteId: 'production-meeting', pushEnvironment: 'production',
    })))).not.toBeNull();
    expect(VoipBridge.pushInvitation(JSON.stringify(invite({
      scene: 'meeting', inviteId: 'test-meeting', pushEnvironment: 'test',
    })))).toBeNull();
  });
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
    await vi.waitFor(() => expect(resourceManager.getRawFdSync).toHaveBeenCalledExactlyOnceWith('voip/ringtone.m4a'));
    expect(kits.report).not.toHaveBeenCalled();
    const changeState = player.on.mock.calls.find(([type]) => type === 'stateChange')![1];
    changeState('initialized');
    changeState('prepared');
    expect(player.play).toHaveBeenCalledOnce();

    VoipBridge.receiveSignal({ eventType: 'voip:cancel', payload: { convId, callId } } as any);
    await vi.waitFor(() => expect(player.release).toHaveBeenCalledOnce());
  });

  it('keeps one ringtone when the system push arrives after the foreground invitation', async () => {
    const { resourceManager, player } = ringtoneFixture();
    VoipBridge.background = false;
    const incoming = message();
    vi.mocked(VoipBridge.request).mockReset()
      .mockResolvedValueOnce(detail as any).mockResolvedValueOnce(incoming as any).mockResolvedValueOnce(detail as any);
    await VoipBridge.receiveInvitation(incoming as any);
    await vi.waitFor(() => expect(resourceManager.getRawFdSync).toHaveBeenCalledOnce());
    await VoipBridge.incoming(push());
    expect(kits.report).toHaveBeenCalledOnce();
    expect(kits.createAVPlayer).toHaveBeenCalledOnce();

    VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: 'mute-ringtone' } as any);
    await vi.waitFor(() => expect(player.release).toHaveBeenCalledOnce());
    expect(VoipBridge.current?.state).toBe('ringing');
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

  it('reports a new push even when the previous incoming call expired before its timer ran', async () => {
    setup();
    VoipBridge.background = true;
    VoipBridge.current = { ...ringingCall('audio'), callId: 'expired-call', expiresAt: Date.now() - 1000 };
    VoipBridge.nativeId = 'expired-system-call';
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any).mockResolvedValueOnce(detail as any);

    await VoipBridge.incoming(push());
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith('expired-system-call', 'disconnected');
    expect(kits.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ callId: systemId }));
    expect(kits.reportError).not.toHaveBeenCalled();
  });

  it.each(['answer-video', 'reject', 'mute-ringtone', 'remote-cancel', 'timeout'])(
    'plays the native ringtone and releases it on %s',
    async event => {
      const { descriptor, resourceManager, player } = ringtoneFixture();
      if (event === 'timeout') vi.useFakeTimers();
      await VoipBridge.incoming(push());
      await vi.waitFor(() => expect(resourceManager.getRawFdSync).toHaveBeenCalledExactlyOnceWith('voip/ringtone.m4a'));
      expect(kits.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ isUserMuteRingToneAllowed: true }));
      expect(player).toHaveProperty('fdSrc', descriptor);
      const changeState = player.on.mock.calls.find(([type]) => type === 'stateChange')![1];
      changeState('initialized');
      expect(player).toHaveProperty('audioRendererInfo', { usage: 'ringtone', rendererFlags: 0 });
      expect(player.prepare).toHaveBeenCalledOnce();
      changeState('prepared');
      expect(player).toHaveProperty('loop', true);
      expect(player.play).toHaveBeenCalledOnce();
      if (event === 'remote-cancel') {
        VoipBridge.receiveSignal({ eventType: 'voip:cancel', payload: { convId, callId } } as any);
      } else if (event === 'timeout') {
        await vi.advanceTimersByTimeAsync(60_000);
      } else {
        VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: event } as any);
      }
      changeState('prepared');
      expect(player.play).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(resourceManager.closeRawFdSync).toHaveBeenCalledExactlyOnceWith('voip/ringtone.m4a'));
      expect(player.release).toHaveBeenCalledOnce();
    },
  );

  it('replaces the suppressed ringtone with continuous vibration in vibrate mode', async () => {
    ringtoneFixture();
    kits.getRingerMode.mockReturnValue('vibrate');
    await VoipBridge.incoming(push());
    await vi.waitFor(() => expect(kits.getRingerMode).toHaveBeenCalledOnce());
    expect(kits.createAVPlayer).not.toHaveBeenCalled();
    expect(kits.report).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(kits.startVibration).toHaveBeenCalled());
    expect(kits.startVibration).toHaveBeenCalledWith({ type: 'time', duration: 250 }, { usage: 'ring' });

    VoipBridge.receiveSignal({ eventType: 'voip:cancel', payload: { convId, callId } } as any);
    expect(kits.stopVibrationSync).toHaveBeenCalledOnce();
    const pulses = kits.startVibration.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 1400));
    expect(kits.startVibration).toHaveBeenCalledTimes(pulses);
  });

  it('stays silent without vibration in silent mode', async () => {
    ringtoneFixture();
    kits.getRingerMode.mockReturnValue('silent');
    await VoipBridge.incoming(push());
    await vi.waitFor(() => expect(kits.getRingerMode).toHaveBeenCalledOnce());
    expect(kits.createAVPlayer).not.toHaveBeenCalled();
    expect(kits.startVibration).not.toHaveBeenCalled();
    expect(kits.report).toHaveBeenCalledOnce();
  });

  it('releases a player created after the call ended without opening the ringtone file', async () => {
    const { resourceManager, player } = ringtoneFixture();
    let completeCreate!: (instance: typeof player) => void;
    kits.createAVPlayer.mockReturnValueOnce(new Promise(resolve => { completeCreate = resolve; }));
    await VoipBridge.incoming(push());
    await vi.waitFor(() => expect(kits.createAVPlayer).toHaveBeenCalledOnce());
    VoipBridge.receiveSignal({ eventType: 'voip:cancel', payload: { convId, callId } } as any);
    completeCreate(player);
    await vi.waitFor(() => expect(player.release).toHaveBeenCalledOnce());
    expect(resourceManager.getRawFdSync).not.toHaveBeenCalled();
    expect(player.play).not.toHaveBeenCalled();
  });

  it.each([['audio', 'music', 'earpiece'], ['video', 'music', 'speaker']])(
    'applies the %s default using the OS route and retains later manual changes',
    async (mediaType, usage, route) => {
      setup();
      VoipBridge.adopt(ringingCall(mediaType));
      if (mediaType === 'video') kits.getOutputDevices.mockReturnValue([{ deviceType: 'speaker' }]);
      VoipBridge.speaker(mediaType === 'video', false);
      await vi.waitFor(() => expect(VoipBridge.audioRoutePending).toBe(false));
      expect(kits.getOutputDevices).toHaveBeenCalledWith({ usage, rendererFlags: 0 });
      expect(kits.setDefaultOutputDevice).toHaveBeenCalledExactlyOnceWith(route);
      expect(kits.setCommunicationDevice).not.toHaveBeenCalled();
      expect(VoipBridge.audioRoute).toBe(route);
      VoipBridge.speaker(mediaType === 'audio');
      VoipBridge.speaker(mediaType === 'video', false);
      await vi.waitFor(() => expect(VoipBridge.audioRoutePending).toBe(false));
      expect(VoipBridge.audioRoute).toBe(mediaType === 'audio' ? 'speaker' : 'earpiece');
      if (mediaType === 'video') {
        VoipBridge.speaker(true);
        await vi.waitFor(() => expect(VoipBridge.audioRoutePending).toBe(false));
        expect(VoipBridge.audioRoute).toBe('speaker');
        expect(kits.setDefaultOutputDevice.mock.calls).toEqual([['speaker'], ['earpiece'], ['speaker']]);
      } else {
        expect(kits.setDefaultOutputDevice.mock.calls).toEqual([['earpiece'], ['speaker']]);
      }
      expect(kits.activateAudioSession).toHaveBeenCalledOnce();
      expect(kits.selectOutputDevice).toHaveBeenCalledWith(expect.objectContaining({ deviceType: route }));
      VoipBridge.finish('ended', false);
      await vi.waitFor(() => expect(kits.deactivateAudioSession).toHaveBeenCalledOnce());
      expect(kits.setDefaultOutputDevice).toHaveBeenLastCalledWith('default');
      expect(kits.offOutputDeviceChange).toHaveBeenCalledExactlyOnceWith('currentOutputDeviceChanged', kits.onOutputDeviceChange.mock.lastCall?.[1]);
    },
  );

  it('lets the app turn off a speaker enabled in the system call UI', async () => {
    setup();
    VoipBridge.adopt(ringingCall('audio'));
    VoipBridge.nativeId = systemId;
    let preferred = 'earpiece';
    kits.getOutputDevices.mockImplementation(() => [{ deviceType: preferred }]);
    kits.setDefaultOutputDevice.mockImplementation(async deviceType => { preferred = deviceType; });

    VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: 'speaker-on' } as any);
    await vi.waitFor(() => expect(VoipBridge.audioRoutePending).toBe(false));
    expect(VoipBridge.audioRoute).toBe('speaker');
    expect(kits.reportAudio).not.toHaveBeenCalled();

    VoipBridge.execute(JSON.stringify({ op: 'speaker', enabled: false, scope: config.scope, callId }));
    await vi.waitFor(() => expect(VoipBridge.audioRoutePending).toBe(false));
    expect(kits.setDefaultOutputDevice).toHaveBeenLastCalledWith('earpiece');
    expect(kits.reportAudio).toHaveBeenCalledExactlyOnceWith(systemId, 'speaker-off');
    expect(VoipBridge.audioRoute).toBe('earpiece');
    expect(VoipBridge.speakerEnabled).toBe(false);

    kits.onOutputDeviceChange.mock.lastCall?.[1]({ devices: [{ deviceType: 'speaker' }] });
    expect(VoipBridge.audioRoute).toBe('earpiece');
  });

  it('routes ArkWeb music audio to the earpiece instead of only changing the call session', async () => {
    setup();
    VoipBridge.adopt(ringingCall('audio'));
    let voiceDevice = 'speaker';
    let mediaDevice = 'speaker';
    kits.getOutputDevices.mockImplementation(({ usage }) => [{ deviceType: usage === 'music' ? mediaDevice : voiceDevice }]);
    kits.setDefaultOutputDevice.mockImplementation(async device => { voiceDevice = device; });
    kits.selectOutputDevice.mockImplementation(async device => { mediaDevice = device.deviceType; });

    VoipBridge.speaker(false);
    await vi.waitFor(() => expect(VoipBridge.audioRoutePending).toBe(false));
    expect(voiceDevice).toBe('earpiece');
    expect(mediaDevice).toBe('earpiece');
    expect(VoipBridge.audioRoute).toBe('earpiece');

    VoipBridge.finish('ended', false);
    await vi.waitFor(() => expect(mediaDevice).toBe('speaker'));
  });

  it.each([['sco', 'bluetooth'], ['wired', 'headset']])(
    'keeps the connected %s device when the video default is applied',
    async (deviceType, route) => {
      setup();
      VoipBridge.adopt(ringingCall('video'));
      kits.getOutputDevices.mockReturnValue([{ deviceType }]);
      VoipBridge.speaker(true, false);
      await vi.waitFor(() => expect(VoipBridge.audioRoutePending).toBe(false));
      expect(kits.setCommunicationDevice).not.toHaveBeenCalled();
      expect(kits.selectOutputDevice).not.toHaveBeenCalled();
      expect(VoipBridge.queue).toContainEqual(expect.objectContaining({ type: 'audioRoute', selected: route }));
      VoipBridge.finish('ended', false);
      expect(kits.deactivateAudioSession).not.toHaveBeenCalled();
    },
  );

  it('binds the push listener before session restore and preserves the system envelope identifier', async () => {
    const ability = { context: {} } as any;
    kits.loadAsset.mockReturnValue([new Map([[undefined, new TextEncoder().encode(JSON.stringify(config))]])]);
    kits.receive.mockImplementation(() => expect(VoipBridge.configuration).toBeNull());
    VoipBridge.bindPush(ability);
    VoipBridge.bindPush(ability);
    expect(kits.receive).toHaveBeenCalledExactlyOnceWith('VoIP', ability, expect.any(Function));
    expect(VoipBridge.configuration?.userId).toBe('alice');
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any).mockResolvedValueOnce(detail as any);

    const received = kits.receive.mock.calls[0][2];
    received({ data: JSON.stringify({ header: 'system', callId: systemId, data: JSON.stringify(invite()) }) });
    await vi.waitFor(() => expect(VoipBridge.current?.callId).toBe(callId));
    expect(kits.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ callId: systemId, abilityName: 'NuwaxVoipMediaAbility' }));
    expect(VoipBridge.current?.roomName).toBe('authenticated-room');
    expect(VoipBridge.queue).toContainEqual(expect.objectContaining({ type: 'snapshot', nativeIncomingUI: true }));
  });

  it.each([undefined, { source: 'vendor' }])('uses the envelope call ID regardless of header metadata (%j)', async (header) => {
    setup();
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any).mockResolvedValueOnce(detail as any);
    await VoipBridge.incoming({ type: 'VoIP', callId: '', data: JSON.stringify({ header, callId: systemId, data: JSON.stringify(invite()) }) });
    expect(kits.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ callId: systemId }));
    expect(VoipBridge.current?.callId).toBe(callId);
  });

  it('reports the system call when IM validation is slow and processes an early locked-screen voice answer once', async () => {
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
    expect(kits.report).toHaveBeenCalledOnce();
    expect(kits.reportError).toHaveBeenCalledWith('duplicate-system-call', 'busy');
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith(systemId, 'answered');
    expect(media).not.toHaveBeenCalled();
    expect(VoipBridge.current).toBeNull();
    expect(hasNativeVoipCall()).toBe(true);

    resolveMessage(message()); await pending;
    expect(media).not.toHaveBeenCalled();
    VoipBridge.mediaForeground = true;
    VoipBridge.mediaContentLoaded = true;
    VoipBridge.resumeSystemAnswer();
    VoipBridge.resumeSystemAnswer();
    await vi.waitFor(() => expect(media).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      callId, state: 'connecting', mediaType: 'audio', roomName: 'authenticated-room',
    })));
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith(systemId, 'answered');
    vi.spyOn(VoipBridge, 'startTask').mockResolvedValue();
    vi.spyOn(VoipBridge, 'mediaJoined').mockResolvedValue();
    VoipBridge.mediaEvent(JSON.stringify({ type: 'connected', callId }));
    expect(kits.reportState).toHaveBeenCalledOnce();
    VoipBridge.mediaEvent(JSON.stringify({ type: 'peerMediaReady', callId }));
    expect(kits.reportState).toHaveBeenLastCalledWith(systemId, 'active', 'voice');
    expect(VoipBridge.current?.state).toBe('active');
    VoipBridge.speaker(true);
    await vi.waitFor(() => expect(VoipBridge.audioRoutePending).toBe(false));
    expect(VoipBridge.audioRoute).toBe('speaker');
    VoipBridge.speaker(false);
    await vi.waitFor(() => expect(VoipBridge.audioRoutePending).toBe(false));
    expect(VoipBridge.audioRoute).toBe('earpiece');
  });

  it('reports the verified caller profile without using an avatar from the push payload', async () => {
    setup();
    const avatar = 'https://cdn.example/caller.png';
    const body = new ArrayBuffer(64);
    const picture = { release: vi.fn() };
    const source = { getImageInfo: vi.fn().mockResolvedValue({ size: { width: 192, height: 192 } }),
      createPixelMap: vi.fn().mockResolvedValue(picture), release: vi.fn().mockResolvedValue(undefined) };
    kits.createImageSource.mockReturnValue(source);
    transport.request.mockResolvedValue({ responseCode: 200, result: body });
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any).mockResolvedValueOnce({ ...detail, peerAvatar: avatar } as any);

    await VoipBridge.incoming(push({ senderAvatar: 'https://unverified.example/other.png', displayName: '旧昵称' }));

    expect(transport.request).toHaveBeenCalledExactlyOnceWith(avatar, expect.objectContaining({ method: 'GET' }));
    expect(transport.request.mock.calls[0][1]).not.toHaveProperty('header');
    expect(kits.createImageSource).toHaveBeenCalledWith(body);
    expect(source.createPixelMap).toHaveBeenCalledWith(expect.objectContaining({ desiredSize: { width: 96, height: 96 } }));
    expect(kits.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ callId: systemId, userProfile: picture, userName: 'Bob' }));
    expect(kits.createPicture).not.toHaveBeenCalled();
    expect(source.release).toHaveBeenCalledOnce();
    expect(picture.release).toHaveBeenCalledOnce();
  });

  it.each([false, true])('passes a verified notification avatar into the app after a WS invitation: %s', async arrivedAfterWs => {
    setup();
    const avatar = 'https://cdn.example/caller.png';
    VoipBridge.execute(JSON.stringify({ op: 'background', scope: config.scope, hidden: false }));
    if (arrivedAfterWs) {
      vi.mocked(VoipBridge.request).mockResolvedValueOnce(detail as any);
      await VoipBridge.receiveInvitation(message() as any);
      expect(VoipBridge.current?.callerAvatar).toBe('');
    }
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any).mockResolvedValueOnce(detail as any);
    VoipBridge.execute(JSON.stringify({ op: 'invitation', scope: config.scope, convId, msgId, callId, senderAvatar: avatar }));
    await vi.waitFor(() => expect(VoipBridge.current?.callerAvatar).toBe(avatar));
    expect(VoipBridge.current?.version).toBe(arrivedAfterWs ? 2 : 1);
  });

  it('fills the missing avatar on a native retransmission without re-ringing or overriding the selected media', async () => {
    setup();
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any).mockResolvedValueOnce(detail as any);
    await VoipBridge.incoming(push());
    const current = VoipBridge.current!;
    expect(current.callerAvatar).toBe('');
    current.state = 'active';
    current.mediaType = 'audio';
    const senderAvatar = 'https://cdn.example/caller.png';
    await VoipBridge.incoming(push({ msgId: '42', senderAvatar }));
    expect(current.callerAvatar).toBe('');
    await VoipBridge.incoming(push({ senderAvatar }));
    await VoipBridge.incoming(push({ senderAvatar: 'https://cdn.example/other.png' }));
    expect(VoipBridge.current).toMatchObject({ callerAvatar: senderAvatar, version: 2, state: 'active', mediaType: 'audio' });
    expect(kits.report).toHaveBeenCalledOnce();
    expect(VoipBridge.request).toHaveBeenCalledTimes(2);
  });

  it('loads a relative meeting avatar after validation and rings if its response is too slow', async () => {
    VoipBridge.initialize(meetingConfig);
    vi.useFakeTimers();
    const senderAvatar = '/api/user/avatar/bob/current';
    const fallback = { release: vi.fn() };
    kits.createPicture.mockResolvedValue(fallback);
    transport.request.mockReturnValue(new Promise(() => {}));
    vi.mocked(VoipBridge.request).mockResolvedValueOnce({ ...meetingMessage(), senderName: '会议发起人' } as any);

    const pending = VoipBridge.incoming(push({ scene: 'meeting', inviteId: 'qa-meeting', senderAvatar }));
    await vi.advanceTimersByTimeAsync(750);
    await pending;

    expect(transport.request).toHaveBeenCalledExactlyOnceWith(meetingConfig.apiBaseUrl + senderAvatar,
      expect.not.objectContaining({ header: expect.anything() }));
    expect(transport.destroy).toHaveBeenCalledOnce();
    expect(kits.report).toHaveBeenCalledWith(expect.objectContaining({ userProfile: fallback,
      isConferenceCall: true, userName: '会议发起人' }));
  });

  it.each([
    ['audio', 'voice', false], ['audio', 'voice', true],
    ['video', 'video', false], ['video', 'video', true],
  ])('waits for the call window before system %s answer (content ready first: %s)', async (mediaType, event, contentFirst) => {
    setup();
    const startAbility = vi.fn().mockRejectedValue({ code: 201 });
    VoipBridge.context = { abilityInfo: { bundleName: 'com.nuwax.app', moduleName: 'entry' }, startAbility } as any;
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any).mockResolvedValueOnce(detail as any);
    const permission = vi.spyOn(VoipBridge, 'ensurePermissions').mockResolvedValue(true);
    const media = vi.spyOn(VoipBridge, 'startMedia').mockImplementation(() => {});
    await VoipBridge.incoming(push());
    VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: `answer-${event}` } as any);
    VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: `answer-${event}` } as any);
    expect(startAbility).not.toHaveBeenCalled();

    VoipBridge.mediaForeground = !contentFirst;
    VoipBridge.mediaContentLoaded = contentFirst;
    VoipBridge.resumeSystemAnswer();
    expect(permission).not.toHaveBeenCalled();
    expect(media).not.toHaveBeenCalled();

    VoipBridge.mediaForeground = true;
    VoipBridge.mediaContentLoaded = true;
    VoipBridge.resumeSystemAnswer();
    VoipBridge.resumeSystemAnswer();
    await vi.waitFor(() => expect(media).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      callId, state: 'connecting', mediaType,
    })));
    expect(permission.mock.calls).toEqual(mediaType === 'video' ? [['audio'], ['video']] : [['audio']]);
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
      await vi.waitFor(() => expect(VoipBridge.current?.state).toBe('connecting'));
      expect(VoipBridge.nativeVoiceCallId).toBe(callId);
      await vi.waitFor(() => expect(nativeStart).toHaveBeenCalledOnce());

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

  it('starts native audio for a foreground voice answer and retains it in the background', async () => {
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
    await VoipBridge.incoming(push({ mediaType: 'audio' }));
    VoipBridge.context = { applicationInfo: { accessTokenId: 1 } } as any;
    VoipBridge.mediaForeground = true;
    VoipBridge.mediaContentLoaded = true;
    await VoipBridge.action('accept', 'audio');
    await vi.waitFor(() => expect(nativeStart).toHaveBeenCalledOnce());
    VoipBridge.mediaForeground = false;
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
      await vi.waitFor(() => expect(nativeStart).toHaveBeenCalledExactlyOnceWith(
        VoipBridge.context, callId, 'wss://rtc.example.test', 'participant-token', true));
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
      await vi.waitFor(() => expect(nativeStop).toHaveBeenCalledOnce());
      await VoipBridge.resumeNativeMedia();
      expect(nativeStop).toHaveBeenCalledOnce();
      expect(VoipBridge.commands.some(command => command.includes('"op":"connect"'))).toBe(false);
      releaseNative();
      await first;
      await vi.waitFor(() => expect(VoipBridge.commands.some(command => command.includes('"op":"connect"'))).toBe(true));
      VoipBridge.mediaEvent(JSON.stringify({ type: 'connected', callId }));
      expect(joined).toHaveBeenCalledOnce();
      expect(VoipBridge.current?.state).toBe('active');
      expect(permissions.mock.calls).toEqual([['audio'], ['video']]);
    });

  it('does not reopen media when a background answer is cancelled during native startup', async () => {
    setup();
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any).mockResolvedValueOnce(detail as any)
      .mockResolvedValue({ wsUrl: 'wss://rtc.example.test', token: 'participant-token' } as any);
    vi.spyOn(VoipBridge, 'ensurePermissions').mockResolvedValue(true);
    let completeStartup!: () => void;
    VoipBridge.nativeVoiceStart = vi.fn(() => new Promise<void>(resolve => { completeStartup = resolve; }));
    VoipBridge.nativeVoiceStop = vi.fn().mockResolvedValue(undefined);
    await VoipBridge.incoming(push());
    VoipBridge.context = { applicationInfo: { accessTokenId: 1 } } as any;
    VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: 'answer-voice' } as any);
    await vi.waitFor(() => expect(VoipBridge.nativeVoiceStart).toHaveBeenCalledOnce());
    VoipBridge.receiveSignal({ eventType: 'voip:cancel', payload: { convId, callId } } as any);
    completeStartup();
    await vi.waitFor(() => expect(VoipBridge.nativeVoiceStop).toHaveBeenCalledOnce());
    VoipBridge.mediaForeground = true;
    VoipBridge.mediaContentLoaded = true;
    await VoipBridge.resumeNativeMedia();
    expect(VoipBridge.current).toBeNull();
    expect(VoipBridge.commands.some(command => command.includes('"op":"connect"'))).toBe(false);
  });

  it('rings on time when decoding is slow and releases the late avatar', async () => {
    setup();
    vi.useFakeTimers();
    const picture = { release: vi.fn().mockResolvedValue(undefined) };
    let decoded!: (value: typeof picture) => void;
    const decode = new Promise(resolve => { decoded = resolve; });
    const fallback = { release: vi.fn() };
    kits.createPicture.mockResolvedValue(fallback);
    kits.createImageSource.mockReturnValue({ getImageInfo: vi.fn().mockResolvedValue({ size: { width: 96, height: 96 } }),
      createPixelMap: () => decode, release: vi.fn().mockResolvedValue(undefined) });
    transport.request.mockResolvedValue({ responseCode: 200, result: new ArrayBuffer(64) });
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any)
      .mockResolvedValueOnce({ ...detail, peerAvatar: 'https://cdn.example/caller.png' } as any);

    const pending = VoipBridge.incoming(push());
    await vi.advanceTimersByTimeAsync(1800);
    await pending;
    expect(kits.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userProfile: fallback }));
    expect(VoipBridge.current?.callId).toBe(callId);

    decoded(picture);
    await vi.waitFor(() => expect(picture.release).toHaveBeenCalledOnce());
    expect(kits.report).toHaveBeenCalledOnce();
  });

  it('reports a verified WS invitation in the background and rejects a later push as already presented', async () => {
    setup();
    VoipBridge.execute(JSON.stringify({ op: 'background', scope: config.scope, hidden: true }));
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(detail as any);

    await VoipBridge.receiveInvitation(message() as any);
    await VoipBridge.incoming(push());

    expect(VoipBridge.request).toHaveBeenCalledExactlyOnceWith(`/api/instant-message/conversations/${convId}`, '', true);
    expect(kits.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ callId: 'local-system-call' }));
    expect(kits.reportError).toHaveBeenCalledExactlyOnceWith(systemId, 'busy');
    expect(VoipBridge.current?.callId).toBe(callId);
    expect(VoipBridge.queue).toContainEqual(expect.objectContaining({ type: 'snapshot', nativeIncomingUI: true }));
  });

  it('retains a verified background invitation if Call Service Kit rejects its presentation', async () => {
    setup();
    VoipBridge.execute(JSON.stringify({ op: 'background', scope: config.scope, hidden: true }));
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(detail as any);
    kits.report.mockResolvedValueOnce(1);
    await VoipBridge.receiveInvitation(message() as any);
    expect(VoipBridge.current).toMatchObject({ callId, state: 'ringing' });
    expect(VoipBridge.pendingIncoming).toBeNull();
    expect(VoipBridge.nativeId).toBe('');
  });

  it.each(['cancel', 'answered', 'account switch'])('drops validation after %s while ringing', async reason => {
    setup();
    vi.useFakeTimers();
    let resolveMessage!: (value: any) => void;
    vi.mocked(VoipBridge.request).mockReturnValueOnce(new Promise(resolve => { resolveMessage = resolve; }));
    const pending = VoipBridge.incoming(push());
    await vi.advanceTimersByTimeAsync(1800);
    expect(VoipBridge.nativeId).toBe(systemId);
    if (reason === 'account switch') VoipBridge.initialize({ ...config, userId: 'charlie' });
    else VoipBridge.receiveSignal({ eventType: `voip:${reason}`, payload: { convId, msgId, userId: 'alice' } } as any);
    resolveMessage(message()); await pending;
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith(systemId, 'disconnected');
    expect(VoipBridge.current).toBeNull();
    expect(VoipBridge.request).toHaveBeenCalledOnce();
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

  it('dismisses mismatched IM invitations without letting a retransmission ring again', async () => {
    setup();
    vi.useFakeTimers();
    let resolveMessage!: (value: any) => void;
    vi.mocked(VoipBridge.request).mockReturnValueOnce(new Promise(resolve => { resolveMessage = resolve; }));
    const pending = VoipBridge.incoming(push({ senderAvatar: 'https://cdn.example/caller.png' }));
    await vi.advanceTimersByTimeAsync(1800);
    resolveMessage({ ...message(), msgId: '9001' });
    await pending;
    expect(VoipBridge.current).toBeNull();
    expect(transport.request).not.toHaveBeenCalled();
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith(systemId, 'disconnected');
    await VoipBridge.incoming(push({}, 'replacement-system-call'));
    expect(kits.report).toHaveBeenCalledOnce();
    expect(kits.reportError).toHaveBeenCalledWith('replacement-system-call', 'busy');
  });

  it('cleans up a late system report after the user signs out', async () => {
    setup();
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any).mockResolvedValueOnce(detail as any);
    let finishReport!: (value: number) => void;
    kits.report.mockReturnValueOnce(new Promise(resolve => { finishReport = resolve; }));
    const pending = VoipBridge.incoming(push());
    await vi.waitFor(() => expect(kits.report).toHaveBeenCalledOnce());
    VoipBridge.reset();
    finishReport(0); await pending;
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith(systemId, 'disconnected');
    expect(VoipBridge.request).toHaveBeenCalledTimes(2);
    expect(VoipBridge.current).toBeNull();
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

  it('exposes native meeting ownership only for a matching meeting message in the test environment', async () => {
    VoipBridge.initialize(meetingConfig);
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(meetingMessage() as any);
    await VoipBridge.incoming(meetingPush());
    expect(VoipBridge.meetingInviteState(msgId)).toBe('pending');
    expect(VoipBridge.meetingInviteState('different-message')).toBe('');
    expect(VoipBridge.queue).toContainEqual(expect.objectContaining({
      type: 'meetingInvite', action: 'presented', inviteId: 'qa-meeting', msgId, passcode: '',
    }));
    VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: 'answer-voice' } as any);
    expect(VoipBridge.meetingInviteState(msgId)).toBe('handled');
    VoipBridge.reset();
    expect(VoipBridge.meetingInviteState(msgId)).toBe('');
  });

  it.each(['reject', 'timeout'])('reports a verified meeting %s without carrying the password', async action => {
    vi.mocked(VoipBridge.finish).mockImplementation(actualFinish);
    VoipBridge.initialize(meetingConfig);
    vi.useFakeTimers();
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(meetingMessage() as any);
    await VoipBridge.incoming(meetingPush());

    if (action === 'reject') VoipBridge.systemEvent({ callId: systemId, voipCallUiEvent: 'reject' } as any);
    else await vi.advanceTimersByTimeAsync(30000);
    expect(VoipBridge.queue).toContainEqual(expect.objectContaining({
      type: 'meetingInvite', action, convId, msgId, roomName: '123456789', passcode: '',
    }));
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith(systemId, 'disconnected');
    expect(VoipBridge.pendingIncoming).toBeNull();
  });

  it.each([2, 3, 1])('clears a meeting without a message ID when its room has status %i or the invite expires', async status => {
    VoipBridge.initialize(meetingConfig);
    vi.useFakeTimers();
    const roomName = '123456789';
    vi.mocked(VoipBridge.request).mockResolvedValueOnce({ status } as any);
    await VoipBridge.incoming(push({ scene: 'meeting', inviteSource: 'signal', inviteId: 'event-invite',
      roomName, title: '测试会议', convId: '', msgId: '' }));

    await vi.advanceTimersByTimeAsync(20000);
    expect(VoipBridge.request).toHaveBeenCalledWith(`/api/instant-message/meetings/public/rooms/${roomName}`, '', true, expect.any(Object));
    if (status === 1) {
      expect(kits.reportState).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10000);
    }
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith(systemId, 'disconnected');
    expect(VoipBridge.pendingIncoming).toBeNull();
    expect(VoipBridge.nativeId).toBe('');
    expect(VoipBridge.queue).toContainEqual(expect.objectContaining({ type: 'meetingInvite', action: 'timeout', msgId: '' }));
  });

  it('clears an expired system meeting before showing the next push even if the timer is suspended', async () => {
    VoipBridge.initialize(meetingConfig);
    vi.useFakeTimers();
    await VoipBridge.incoming(push({ callId: 'expired-meeting', scene: 'meeting', inviteSource: 'signal',
      inviteId: 'event-invite', roomName: '123456789', title: '测试会议', convId: '', msgId: '' }, 'expired-system-meeting'));
    vi.setSystemTime(Date.now() + 31000);
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(message() as any).mockResolvedValueOnce(detail as any);

    await VoipBridge.incoming(push());
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith('expired-system-meeting', 'disconnected');
    expect(kits.report).toHaveBeenCalledTimes(2);
    expect(kits.report).toHaveBeenLastCalledWith(expect.objectContaining({ callId: systemId }));
    expect(kits.reportError).not.toHaveBeenCalled();
  });

  it('ignores a duplicate meeting push after the same account handled it on another device', async () => {
    vi.mocked(VoipBridge.finish).mockImplementation(actualFinish);
    VoipBridge.initialize(meetingConfig);
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(meetingMessage() as any);
    await VoipBridge.incoming(meetingPush());
    VoipBridge.receiveSignal({ eventType: 'meeting:invite-handled', payload: { convId, msgId, userId: 'alice' } } as any);
    await VoipBridge.incoming({ ...meetingPush(), callId: 'repeat-system-id' });

    expect(kits.report).toHaveBeenCalledOnce();
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith(systemId, 'disconnected');
    expect(VoipBridge.queue.filter(event => event.type === 'meetingInvite')).toEqual([]);
  });

  it('ignores a late push after the invite was handled in the local foreground banner', async () => {
    VoipBridge.initialize(meetingConfig);
    const handled = { op: 'meetingInviteHandled', msgId };
    VoipBridge.execute(JSON.stringify({ ...handled, scope: 'old-account-scope' }));
    expect(VoipBridge.meetingInviteState(msgId)).toBe('');

    VoipBridge.execute(JSON.stringify({ ...handled, scope: meetingConfig.scope }));
    expect(VoipBridge.meetingInviteState(msgId)).toBe('handled');
    await VoipBridge.incoming(meetingPush());
    expect(kits.report).not.toHaveBeenCalled();
    expect(VoipBridge.request).not.toHaveBeenCalled();
  });

  it('closes the late system card when the foreground banner is handled during its presentation', async () => {
    VoipBridge.initialize(meetingConfig);
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(meetingMessage() as any);
    let finishReport!: (value: number) => void;
    kits.report.mockReturnValueOnce(new Promise(resolve => { finishReport = resolve; }));
    const push = VoipBridge.incoming(meetingPush());
    await vi.waitFor(() => expect(kits.report).toHaveBeenCalledOnce());
    VoipBridge.execute(JSON.stringify({ op: 'meetingInviteHandled', scope: meetingConfig.scope, msgId }));
    finishReport(0);
    await push;
    expect(kits.reportState).toHaveBeenCalledExactlyOnceWith(systemId, 'disconnected');
    expect(VoipBridge.queue.filter(event => event.type === 'meetingInvite')).toEqual([]);
  });

  it('stops a system meeting ringtone when the business page enters the same room', async () => {
    VoipBridge.initialize(meetingConfig);
    vi.mocked(VoipBridge.request).mockResolvedValueOnce(meetingMessage() as any);
    await VoipBridge.incoming(meetingPush());

    VoipBridge.execute(JSON.stringify({ op: 'dismissMeetingInvite', scope: meetingConfig.scope, roomName: 'other-room' }));
    expect(VoipBridge.pendingIncoming).not.toBeNull();
    VoipBridge.execute(JSON.stringify({ op: 'dismissMeetingInvite', scope: meetingConfig.scope, roomName: '123456789' }));

    expect(VoipBridge.pendingIncoming).toBeNull();
    expect(kits.reportState).toHaveBeenLastCalledWith(systemId, 'disconnected');
    expect(VoipBridge.queue.filter(event => event.type === 'meetingInvite')).toEqual([]);
  });

  it.each([{ inviteId: 'other' }, { silent: true }, { mediaType: 'audio' }])('rejects a non-matching IM meeting invitation: %j', async overrides => {
    vi.mocked(VoipBridge.finish).mockImplementation(actualFinish);
    VoipBridge.initialize(meetingConfig);
    const message = meetingMessage();
    vi.mocked(VoipBridge.request).mockResolvedValueOnce({ ...message, body: { ...message.body, ...overrides } } as any);
    await VoipBridge.incoming(meetingPush());

    expect(VoipBridge.pendingIncoming).toBeNull();
    expect(kits.report).not.toHaveBeenCalled();
    expect(kits.reportError).toHaveBeenCalledExactlyOnceWith(systemId, 'other');
    expect(VoipBridge.queue.filter(event => event.type === 'meetingInvite')).toEqual([]);
  });
});

describe('Harmony push registration lifetime', () => {
  it('registers the actual bundle and explicit environment', async () => {
    token.get.mockResolvedValue('current-push-token');
    VoipBridge.initialize(session('alice'));
    await vi.waitFor(() => expect(VoipBridge.request).toHaveBeenCalledOnce());
    const [path, body] = vi.mocked(VoipBridge.request).mock.calls[0];
    expect(path).toBe('/devices');
    expect(JSON.parse(body!)).toEqual({
      channel: 'harmonyPush', token: 'current-push-token', bundleId: 'com.nuwax.app', environment: 'development',
    });
  });

  it('uses the configured push environment for a formal account in an internal build', async () => {
    token.get.mockResolvedValue('current-push-token');
    VoipBridge.initialize({ ...session('alice'), apiBaseUrl: 'https://platform.example',
      development: false, qaAccepted: true, pushEnvironment: 'development' });
    await vi.waitFor(() => expect(VoipBridge.request).toHaveBeenCalledOnce());
    const [, body] = vi.mocked(VoipBridge.request).mock.calls[0];
    expect(JSON.parse(body!).environment).toBe('development');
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
      'wss://rtc.example.test', 'participant-token', true);
    expect(VoipBridge.nativeVoiceCallId).toBe(call.callId);
    expect(VoipBridge.commands.some(command => command.includes('"op":"connect"'))).toBe(false);
  });
  it('treats a remote participant joining as media-ready for peers that never send the private ready packet', () => {
    setup(); VoipBridge.current = outgoing(); VoipBridge.mediaId = 'c1'; VoipBridge.connected = true;

    VoipBridge.mediaEvent(JSON.stringify({ type: 'peerParticipantConnected', callId: 'c1' }));

    expect(VoipBridge.current).toMatchObject({ callId: 'c1', state: 'connecting', connectedAt: 0 });
    expect(VoipBridge.peerReady).toBe(false);
    expect(VoipBridge.readySent).toBe(false);
    expect(VoipBridge.queue).toContainEqual(expect.objectContaining({ type: 'snapshot', snapshot: expect.objectContaining({ state: 'connecting' }) }));

    VoipBridge.mediaEvent(JSON.stringify({ type: 'peerMediaReady', callId: 'c1' }));
    expect(VoipBridge.current?.connectedAt).toBeGreaterThan(0);
    expect(VoipBridge.queue).toContainEqual(expect.objectContaining({ type: 'snapshot', snapshot: expect.objectContaining({ state: 'active' }) }));
  });
  it('retains joined media when the answered notification fails, but still fails an unsent invitation', async () => {
    setup();
    VoipBridge.current = { ...outgoing(), callerId: 'bob', calleeId: 'alice', msgId: 'm1', state: 'active' };
    const current = VoipBridge.current;
    vi.mocked(VoipBridge.request).mockRejectedValueOnce(new Error('temporary 5xx'));
    await VoipBridge.mediaJoined();
    expect(VoipBridge.current).toBe(current); expect(VoipBridge.finish).not.toHaveBeenCalled();
    expect(VoipBridge.queue).toContainEqual(expect.objectContaining({ type: 'controlWarning', code: 'CALL_ANSWER_REPORT_FAILED' }));
    VoipBridge.current = outgoing();
    vi.mocked(VoipBridge.request).mockRejectedValueOnce(new Error('invitation failed'));
    await expect(VoipBridge.mediaJoined()).rejects.toThrow('invitation failed');
  });
  it.each([401, 403])('expires the current session on HTTP %s instead of treating it as a retryable report failure', async status => {
    setup();
    transport.request.mockResolvedValue({ responseCode: status, result: 'not JSON' });
    await expect(actualRequest('/answered', '{}')).rejects.toThrow('CALL_SESSION_EXPIRED');
    expect(VoipBridge.configuration).toBeNull();
    expect(VoipBridge.queue).toContainEqual(expect.objectContaining({ type: 'localEnded', reason: 'sessionExpired' }));
    expect(transport.destroy).toHaveBeenCalledOnce();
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
  it('starts the full ringing window after invitation success even after a slow media setup', async () => {
    setup(); vi.useFakeTimers();
    vi.spyOn(VoipBridge, 'startMedia').mockImplementation(call => { VoipBridge.mediaId = call.callId; });
    vi.spyOn(VoipBridge, 'outgoing').mockResolvedValue();
    VoipBridge.adopt(outgoing()); await vi.advanceTimersByTimeAsync(20000);
    const sentAt = Date.now();
    vi.mocked(VoipBridge.request).mockResolvedValueOnce({ msgId: 'm1', sendTime: sentAt } as any);
    await VoipBridge.mediaJoined();
    expect(VoipBridge.current?.expiresAt).toBe(sentAt + 60000);
    await vi.advanceTimersByTimeAsync(41000); expect(VoipBridge.finish).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(19000); expect(VoipBridge.finish).toHaveBeenCalledWith('timeout');
  });
  it('bounds preparation independently and does not extend it on duplicate snapshots', async () => {
    setup(); vi.useFakeTimers();
    vi.spyOn(VoipBridge, 'startMedia').mockImplementation(call => { VoipBridge.mediaId = call.callId; });
    vi.spyOn(VoipBridge, 'outgoing').mockResolvedValue();
    VoipBridge.adopt(outgoing()); await vi.advanceTimersByTimeAsync(25000);
    VoipBridge.adopt({ ...VoipBridge.current!, version: 2 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(VoipBridge.finish).toHaveBeenCalledExactlyOnceWith('connectionTimeout');
  });
  it('does not restart an expired idempotent invitation window', async () => {
    setup();
    VoipBridge.current = outgoing();
    vi.mocked(VoipBridge.request).mockResolvedValueOnce({ msgId: 'm1', sendTime: Date.now() - 61000 } as any);
    await VoipBridge.mediaJoined();
    expect(VoipBridge.finish).toHaveBeenCalledWith('timeout');
    const now = Date.now();
    expect(VoipBusinessPolicy.ringDeadline(now + 999999, now)).toBe(now + 60000);
  });
  it('compensates an invitation acknowledged after local cancellation instead of restarting ringing', async () => {
    setup(); VoipBridge.current = outgoing(); let accept!: (value: any) => void;
    vi.mocked(VoipBridge.request).mockReturnValueOnce(new Promise(resolve => { accept = resolve; }));
    const pending = VoipBridge.mediaJoined(); VoipBridge.current = null;
    accept({ msgId: 'late-m1', sendTime: Date.now() }); await pending;
    expect(VoipBridge.current).toBeNull();
    expect(VoipBridge.request).toHaveBeenLastCalledWith('/ended', expect.stringContaining('"msgId":"late-m1"'), false, expect.any(Object));
  });
  it('does not attach a failed old answer report to a replacement call', async () => {
    setup(); VoipBridge.current = { ...outgoing(), callerId: 'bob', calleeId: 'alice', msgId: 'm1', state: 'active' };
    let reject!: (error: Error) => void;
    vi.mocked(VoipBridge.request).mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    const pending = VoipBridge.mediaJoined(); VoipBridge.current = { ...outgoing(), callId: 'replacement' };
    reject(new Error('old answer report')); await pending;
    expect(VoipBridge.current?.callId).toBe('replacement');
    expect(VoipBridge.finish).not.toHaveBeenCalled();
    expect(VoipBridge.queue.some(event => event.type === 'controlWarning')).toBe(false);
  });
  it('keeps active hangup out of legacy cancel while preserving ringing cancel, timeout, and rejection', () => {
    setup();
    const call = { ...outgoing(), msgId: 'm1' };
    VoipBridge.notifyBusinessEnd({ ...call, state: 'active' }, 'ended');
    expect(VoipBridge.request).not.toHaveBeenCalled();
    VoipBridge.notifyBusinessEnd(call, 'cancelled');
    expect(VoipBridge.request).toHaveBeenLastCalledWith('/ended', expect.stringContaining('"reason":"cancel"'), false, expect.any(Object));
    VoipBridge.notifyBusinessEnd(call, 'timeout');
    expect(VoipBridge.request).toHaveBeenLastCalledWith('/ended', expect.stringContaining('"reason":"timeout"'), false, expect.any(Object));
    VoipBridge.notifyBusinessEnd({ ...call, callerId: 'bob', calleeId: 'alice' }, 'rejected');
    expect(VoipBridge.request).toHaveBeenLastCalledWith('/declined', expect.any(String), false, expect.any(Object));
    VoipBridge.notifyBusinessEnd({ ...call, callerId: 'bob', calleeId: 'alice' }, 'busy');
    expect(VoipBridge.request).toHaveBeenLastCalledWith('/declined', expect.stringContaining('"reason":"busy"'), false, expect.any(Object));
  });
  it('does not finish an online call when a nonfatal control warning arrives from the media page', () => {
    setup(); VoipBridge.current = { ...outgoing(), state: 'active' };
    VoipBridge.mediaEvent(JSON.stringify({ type: 'controlWarning', callId: 'c1', code: 'CALL_ANSWER_REPORT_FAILED' }));
    expect(VoipBridge.finish).not.toHaveBeenCalled();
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
  it('keeps snowflake identifiers exact when decoding native events', () => {
    expect(VoipBridge.parse('{"convId":1987654321098765432,"msgId":1987654321098765433,"sendTime":1794190000000}')).toMatchObject({ convId: '1987654321098765432', msgId: '1987654321098765433', sendTime: 1794190000000 });
  });
  it('does not revive an invitation after its cancel arrived first', async () => {
    const adopt = setup();
    VoipBridge.receiveSignal({ eventType: 'voip:cancel', payload: { callId: 'c1', convId: 'chat' } } as any);
    await VoipBridge.receiveInvitation(invitation() as any);
    expect(adopt).not.toHaveBeenCalled();
  });
  it('ignores expired invitations and group invitations', async () => {
    const adopt = setup();
    await VoipBridge.receiveInvitation({ ...invitation(), sendTime: Date.now() - 61000 } as any);
    vi.mocked(VoipBridge.request).mockResolvedValue({ convType: 2, peerUserId: 'bob' } as any);
    await VoipBridge.receiveInvitation(invitation() as any);
    expect(adopt).not.toHaveBeenCalled();
  });
  it('does not stop an outgoing call with an unrelated signal lacking a msgId', () => {
    setup();
    VoipBridge.current = { callId: 'c1', convId: 'chat', msgId: '' } as any;
    VoipBridge.receiveSignal({ eventType: 'voip:cancel', payload: { callId: 'different', convId: 'chat' } } as any);
    expect(VoipBridge.finish).not.toHaveBeenCalled();
    VoipBridge.current = null;
  });
  it('reconciles only validated direct invitations and never starts capture on receipt', async () => {
    const adopt = setup();
    const connect = vi.spyOn(VoipBridge, 'connect');
    await VoipBridge.receiveInvitation(invitation() as any);
    expect(adopt).toHaveBeenCalledWith(expect.objectContaining({ state: 'ringing', callId: 'c1', callerId: 'bob', calleeId: 'alice', msgId: '1987654321098765432' }));
    expect(connect).not.toHaveBeenCalled();
    expect(token.get).not.toHaveBeenCalled(); // current backend has no Harmony native-token contract
  });
  it('does not fall back to msgId when the signal contains a conflicting callId', () => {
    setup(); VoipBridge.current = { callId: 'current', convId: 'chat', msgId: 'm1', state: 'ringing' } as any;
    VoipBridge.receiveSignal({ eventType: 'voip:cancel', payload: { callId: 'old', msgId: 'm1', convId: 'chat' } } as any);
    expect(VoipBridge.finish).not.toHaveBeenCalled();
  });
  it.each(['voip:decline', 'voip:timeout'])('ignores a late %s after an answer without poisoning the active call', type => {
    setup(); VoipBridge.current = { callId: 'c1', convId: 'chat', msgId: 'm1', state: 'active' } as any;
    VoipBridge.receiveSignal({ eventType: type, payload: { callId: 'c1', convId: 'chat' } } as any);
    expect(VoipBridge.finish).not.toHaveBeenCalled();
    expect(VoipBridge.terminal.has('c1')).toBe(false);
  });
  it('deduplicates another device answer that preceded its incoming invitation', async () => {
    const adopt = setup();
    VoipBridge.receiveSignal({ eventType: 'voip:answered', payload: { callId: 'c1', convId: 'chat', userId: 'alice' } } as any);
    await VoipBridge.receiveInvitation(invitation() as any);
    expect(adopt).not.toHaveBeenCalled();
  });
  it.each(['timeout', 'systemFailed', 'mediaFailed'])('does not claim an explicit rejection for %s', reason => {
    setup(); vi.mocked(VoipBridge.request).mockClear();
    VoipBridge.notifyBusinessEnd({ callId: 'c1', convId: 'chat', msgId: 'm1', callerId: 'bob', state: 'ringing' } as any, reason);
    expect(VoipBridge.request).not.toHaveBeenCalled();
  });
  it('sends a user rejection through the existing declined contract', () => {
    setup(); vi.mocked(VoipBridge.request).mockClear();
    VoipBridge.notifyBusinessEnd({ callId: 'c1', convId: 'chat', msgId: 'm1', callerId: 'bob', state: 'ringing' } as any, 'rejected');
    expect(VoipBridge.request).toHaveBeenCalledWith('/declined', expect.any(String), false, expect.any(Object));
  });
  it('reports an automatic busy result through the declined contract with an explicit reason', () => {
    setup(); vi.mocked(VoipBridge.request).mockClear();
    VoipBridge.notifyBusinessEnd({ callId: 'c1', convId: 'chat', msgId: 'm1', callerId: 'bob', state: 'ringing' } as any, 'busy');
    expect(VoipBridge.request).toHaveBeenCalledWith('/declined', expect.stringContaining('"reason":"busy"'), false, expect.any(Object));
  });
  it('drops a previous media connection failure after a replacement call', async () => {
    setup(); let reject!: (error: Error) => void;
    vi.spyOn(VoipBridge, 'connect').mockReturnValue(new Promise((_, fail) => { reject = fail; }));
    VoipBridge.current = { callId: 'old' } as any; VoipBridge.startMedia(VoipBridge.current!);
    VoipBridge.current = { callId: 'new' } as any;
    reject(new Error('old transport')); await Promise.resolve();
    expect(VoipBridge.finish).not.toHaveBeenCalled();
  });
});

describe('Harmony outgoing system call profile', () => {
  const call = () => ({ callId: 'c1', convId: 'chat', version: 1, state: 'ringing',
    callerId: 'alice', callerDeviceId: 'fixture-device', calleeId: 'bob',
    calleeDisplayName: '女娲', calleeAvatar: '/api/f/agent-avatar.png', acceptedDeviceId: '',
    msgId: '', roomName: 'call-c1', mediaType: 'audio', expiresAt: Date.now() + 60_000, connectedAt: 0 } as any);

  it('reports the callee avatar so the banner does not fall back to the name initial', async () => {
    VoipBridge.initialize({ ...session('alice'), apiBaseUrl: 'https://platform.example', development: false, qaAccepted: true, protocol: 'im-voip-v1' });
    const picture = { release: vi.fn() };
    const source = { getImageInfo: vi.fn().mockResolvedValue({ size: { width: 192, height: 192 } }),
      createPixelMap: vi.fn().mockResolvedValue(picture), release: vi.fn().mockResolvedValue(undefined) };
    kits.createImageSource.mockReturnValue(source);
    transport.request.mockResolvedValue({ responseCode: 200, result: new ArrayBuffer(64) });
    VoipBridge.current = call();

    await VoipBridge.outgoing(call());

    expect(transport.request).toHaveBeenCalledExactlyOnceWith('https://platform.example/api/f/agent-avatar.png',
      expect.objectContaining({ method: 'GET', header: { Authorization: 'Bearer fixture-alice' } }));
    expect(kits.reportOutgoing).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      userName: '女娲', userProfile: picture, voipCallState: 'dialing',
    }));
    expect(kits.createPicture).not.toHaveBeenCalled();
    expect(picture.release).toHaveBeenCalledOnce();
  });

  it('loads a same-origin http avatar for development sessions', async () => {
    VoipBridge.initialize({ ...session('alice'), protocol: 'im-voip-v1' });
    const picture = { release: vi.fn() };
    kits.createImageSource.mockReturnValue({ getImageInfo: vi.fn().mockResolvedValue({ size: { width: 96, height: 96 } }),
      createPixelMap: vi.fn().mockResolvedValue(picture), release: vi.fn().mockResolvedValue(undefined) });
    transport.request.mockResolvedValue({ responseCode: 200, result: new ArrayBuffer(64) });
    VoipBridge.current = call();

    await VoipBridge.outgoing(call());

    expect(transport.request).toHaveBeenCalledExactlyOnceWith('http://development.example/api/f/agent-avatar.png',
      expect.objectContaining({ header: { Authorization: 'Bearer fixture-alice' } }));
    expect(kits.reportOutgoing).toHaveBeenCalledWith(expect.objectContaining({ userProfile: picture }));
  });

  it('falls back to the placeholder when the avatar response is not usable', async () => {
    VoipBridge.initialize({ ...session('alice'), apiBaseUrl: 'https://platform.example', development: false, qaAccepted: true, protocol: 'im-voip-v1' });
    const fallback = { release: vi.fn() };
    kits.createPicture.mockResolvedValue(fallback);
    transport.request.mockResolvedValue({ responseCode: 404, result: 'not found' });
    VoipBridge.current = call();

    await VoipBridge.outgoing(call());

    expect(transport.request).toHaveBeenCalledOnce();
    expect(kits.createPicture).toHaveBeenCalledOnce();
    expect(kits.reportOutgoing).toHaveBeenCalledWith(expect.objectContaining({ userName: '女娲', userProfile: fallback }));
    expect(fallback.release).toHaveBeenCalledOnce();
  });
});
