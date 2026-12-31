import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function nativeStage() {
  const source = ['HarmonyCallSession', 'MeetingStage'].map(name =>
    readFileSync(new URL(`../../uni_modules/nuwax-livekit/utssdk/app-harmony/${name}.ets`, import.meta.url), 'utf8')).join('\n');
  // Execute the host and NodeController state machine. ArkUI's declarative layout
  // and component lifecycle are tested on a device, outside this suite.
  const hostSource = source.split('\n@Builder\n')[0].replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const stages: MockBuilderNode[] = [];
  const task = {
    meetingObserver: undefined as ((event: string, reason: number) => void) | undefined,
    acquire: vi.fn(async (_owner: string, _context: unknown, needed: () => boolean) => needed()),
    release: vi.fn(async (_owner: string) => {}),
    acceptsNotification: vi.fn((_want: unknown) => false),
  };
  const callSession = {
    getController: vi.fn(async () => ({ isActive: async () => true })),
    activate: vi.fn(async () => {}),
    setAVCallState: vi.fn(async (_state: { state: number; muted: boolean }) => {}),
    destroy: vi.fn(async () => {}),
  };
  const createCallSession = vi.fn(async () => callSession);
  const nativeAudio = {
    enabled: false,
    available: vi.fn(() => nativeAudio.enabled),
    screenAvailable: vi.fn(() => false),
    nativeStartScreen: vi.fn(() => true),
    nativeScreenStatus: vi.fn(() => 1),
    nativeStopScreen: vi.fn(),
    start: vi.fn(async (_generation: number, _url: string, _token: string, _mic: boolean,
      _event: (generation: number, event: string) => void) => {}),
    stop: vi.fn(async () => {}),
    mute: vi.fn((_muted: boolean) => {}),
    prepareMicrophone: vi.fn((_generation: number, _needed: () => boolean, _requestPermission?: boolean) => {}),
    releaseMicrophone: vi.fn((_generation: number) => {}),
    setRemoteAudioMuted: vi.fn((_muted: boolean) => {}),
  };
  const permissions = {
    checkAccessTokenSync: vi.fn((_token: number, _permission: string) => -1),
    requestPermissionsFromUser: vi.fn(async (_context: unknown, _names: string[]) => ({ authResults: [0] })),
  };
  const routing = {
    setCommunicationDevice: vi.fn(async (_device: number, _active: boolean) => {}),
    isCommunicationDeviceActiveSync: vi.fn((_device: number) => true),
  };
  // App-level audio session (API 20): the meeting routes ArkWeb WebRTC audio through it.
  const audioSession = {
    active: false,
    device: 1000,
    scene: 0,
    setAudioSessionScene: vi.fn((scene: number) => { audioSession.scene = scene; }),
    activateAudioSession: vi.fn(async () => { audioSession.active = true; }),
    deactivateAudioSession: vi.fn(async () => { audioSession.active = false; }),
    isAudioSessionActivated: vi.fn(() => audioSession.active),
    setDefaultOutputDevice: vi.fn(async (device: number) => { audioSession.device = device; }),
    getDefaultOutputDevice: vi.fn(() => audioSession.device),
  };
  const destroy = vi.fn();
  const request = vi.fn().mockResolvedValue({ responseCode: 200, result: '{"code":"0000"}' });
  const timers = new Map<number, { callback: () => void; delay: number }>();
  let nextTimer = 0;
  class MockBuilderNode {
    build = vi.fn();
    frame = {};
    getFrameNode() { return this.frame; }
    dispose = vi.fn();
  }
  class MockNodeController {
    rebuild = vi.fn();
  }
  class MockController {
    onActive = vi.fn();
    refresh = vi.fn();
    runJavaScript = vi.fn().mockResolvedValue('1');
  }
  const context = vm.createContext({
    BuilderNode: class extends MockBuilderNode {
      constructor() { super(); stages.push(this); }
    },
    NodeController: MockNodeController,
    webview: { WebviewController: MockController },
    wrapBuilder: (builder: unknown) => builder,
    buildMeetingStage: vi.fn(),
    EntryVoipBackgroundTask: task,
    MeetingNativeAudio: nativeAudio,
    avSession: { createAVSession: createCallSession, CallState: { CALL_STATE_ACTIVE: 2 } },
    PiPWindow: { PiPTemplateType: { VIDEO_MEETING: 2 } },
    HarmonyVideoPiP: class {
      setEnabled = vi.fn();
      setForeground = vi.fn();
      detach = vi.fn();
    },
    audio: {
      CommunicationDeviceType: { SPEAKER: 2 },
      DeviceType: { DEFAULT: 1000, EARPIECE: 1, SPEAKER: 2 },
      AudioSessionScene: { AUDIO_SESSION_SCENE_VOICE_COMMUNICATION: 3 },
      AudioConcurrencyMode: { CONCURRENCY_MIX_WITH_OTHERS: 1 },
      getAudioManager: () => ({ getRoutingManager: () => routing, getSessionManager: () => audioSession }),
    },
    abilityAccessCtrl: { createAtManager: () => permissions },
    ProtectedResourceType: { AUDIO_CAPTURE: 'audio', VIDEO_CAPTURE: 'video' },
    WebCaptureMode: { HOME_SCREEN: 0 },
    console: { info: vi.fn(), warn: vi.fn() },
    http: {
      createHttp: () => ({ request, destroy }),
      RequestMethod: { POST: 'POST' },
      HttpDataType: { STRING: 'string' },
    },
    setTimeout(callback: () => void, delay: number) {
      timers.set(++nextTimer, { callback, delay });
      return nextTimer;
    },
    clearTimeout(id: number) { timers.delete(id); },
    setInterval(callback: () => void, delay: number) {
      timers.set(++nextTimer, { callback, delay });
      return nextTimer;
    },
    clearInterval(id: number) { timers.delete(id); },
  });
  const session = vm.runInContext(stripTypeScriptTypes(hostSource) + '\nMeetingStageSession;', context);
  return { session, stages, request, destroy, timers, task, nativeAudio, permissions, routing, audioSession,
    callSession, createCallSession };
}

describe('Harmony meeting native stage', () => {
  it('reuses the same ArkWeb frame and connection after minimizing and returning', () => {
    const { session, stages, timers } = nativeStage();
    const initial = session.attach({});
    const frame = initial.makeNode({});
    const host = session.host;
    host.ready = true;
    session.connect('wss://room.test', 'seat-token');
    session.connection = 'connected';
    const roomGeneration = session.id;
    host.controller.runJavaScript.mockClear();

    expect(session.releaseView(initial.id)).toBe(true);
    expect(initial.makeNode({})).toBeNull();
    expect(host.controller.onActive).toHaveBeenCalledOnce();
    const retry = [...timers.values()].find(timer => timer.delay === 120);
    expect(retry).toBeDefined();
    retry!.callback();
    expect(host.controller.onActive).toHaveBeenCalledTimes(2);
    expect(stages[0].dispose).not.toHaveBeenCalled();
    const restored = session.attach({});
    expect(restored.makeNode({})).toBe(frame);
    expect(stages).toHaveLength(1);
    expect(session.id).toBe(roomGeneration);
    expect(session.isConnected()).toBe(true);
    expect(host.controller.runJavaScript).not.toHaveBeenCalled();
  });

  it('restores the existing meeting page after an in-app picker borrows its ArkWeb frame', () => {
    const { session, stages } = nativeStage();
    const page = session.attach({});
    const frame = page.makeNode({});
    const host = session.host;
    host.ready = true;
    session.connect('wss://room.test', 'seat-token');
    session.connection = 'connected';
    const roomGeneration = session.id;
    host.controller.runJavaScript.mockClear();

    const keeper = session.attach({}, true);
    expect(page.makeNode({})).toBeNull();
    expect(keeper.makeNode({})).toBe(frame);

    expect(session.restoreView(page.id)).toBe(true);
    expect(keeper.makeNode({})).toBeNull();
    expect(page.makeNode({})).toBe(frame);
    expect(page.rebuild).toHaveBeenCalledTimes(2);
    expect(session.releaseView(keeper.id)).toBe(false);
    expect(session.restoreView(page.id)).toBe(false);
    expect(stages).toHaveLength(1);
    expect(session.id).toBe(roomGeneration);
    expect(session.isConnected()).toBe(true);
    expect(host.controller.runJavaScript).not.toHaveBeenCalled();
  });

  it('opens the host microphone once after the first connection through the native permission path', async () => {
    const { session, permissions } = nativeStage();
    session.attach({ applicationInfo: { accessTokenId: 43 } });
    session.host.ready = true;
    session.connect('wss://room.test', 'seat-token', true);
    const id = session.id;

    session.receive({ type: 'state', id, connection: 'connected', micAllowed: true });
    await settle();

    expect(permissions.requestPermissionsFromUser).toHaveBeenCalledWith(expect.anything(), ['ohos.permission.MICROPHONE']);
    const calls = session.host.controller.runJavaScript.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(calls.some((script: string) => script.includes('"type":"mic"') && script.includes('"on":true'))).toBe(true);

    session.receive({ type: 'state', id, connection: 'reconnecting', micAllowed: true });
    session.receive({ type: 'state', id, connection: 'connected', micAllowed: true });
    await settle();
    const retried = session.host.controller.runJavaScript.mock.calls.map((call: unknown[]) => String(call[0]))
      .filter((script: string) => script.includes('"type":"mic"') && script.includes('"on":true'));
    expect(retried).toHaveLength(1);
  });

});

const releasePath = '/api/instant-message/meetings/public/rooms/room-1/share-holder/release';
const releaseURL = `https://testagent.xspaceagi.com${releasePath}`;

function connectedStage() {
  const fixture = nativeStage();
  const { session } = fixture;
  const mount = session.attach({ applicationInfo: { accessTokenId: 43 } });
  mount.makeNode({});
  session.host.ready = true;
  session.host.screenSupported = true;
  session.connect('wss://room.test', 'seat-token');
  session.connection = 'connected';
  session.host.controller.runJavaScript.mockClear();
  return { ...fixture, mount };
}

function settle() {
  return new Promise(resolve => setImmediate(resolve));
}

it('routes ArkWeb meeting audio through the app-level audio session', async () => {
  const { session, audioSession, routing } = connectedStage();
  await settle();
  // 入会即激活会话（VOICE_COMMUNICATION 场景）并默认外放，与 Android 入会同口径。
  expect(audioSession.setAudioSessionScene).toHaveBeenCalledWith(3);
  expect(audioSession.activateAudioSession).toHaveBeenCalledOnce();
  expect(audioSession.setDefaultOutputDevice).toHaveBeenNthCalledWith(1, 2);

  session.control('speaker', false);
  await settle();
  // 切听筒走应用级会话；不再碰已废弃的 setCommunicationDevice。
  expect(audioSession.setDefaultOutputDevice).toHaveBeenLastCalledWith(1);
  expect(routing.setCommunicationDevice).not.toHaveBeenCalled();
  expect(session.speaker).toBe(false);
  expect(session.controlError).toBe('');

  session.setAppForeground(false);
  session.setAppForeground(true);
  // 回前台按会话记录的输出设备回读，仍是听筒。
  expect(session.speaker).toBe(false);

  session.control('speaker', true);
  await settle();
  expect(audioSession.setDefaultOutputDevice).toHaveBeenLastCalledWith(2);
  expect(session.speaker).toBe(true);
  expect(session.controlError).toBe('');
});

describe('Harmony meeting share lease', () => {
  it.each([
    releaseURL,
    `https://agent.nuwax.com${releasePath}`,
  ])('releases the seat on OS capture stop with all business views detached (%s)', async (endpoint) => {
    const { session, mount, request, destroy } = connectedStage();
    expect(session.prepareShare('Share', 'Cancel', endpoint, 'release-seat-token')).toBe(true);
    const browser = session.host.controller.runJavaScript;
    expect(browser.mock.lastCall?.[0]).not.toContain('release-seat-token');
    session.releaseView(mount.id);

    session.receive({ type: 'shareError', id: session.id, shareId: 1, error: 'stopped' });
    session.stopShare();
    expect(request).toHaveBeenCalledOnce();
    const [url, options] = request.mock.lastCall!;
    expect(url).toBe(endpoint);
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.extraData)).toEqual({ token: 'release-seat-token' });
    expect(session.isShareReleaseRunning()).toBe(true);
    expect(session.prepareShare('Share', 'Cancel', endpoint, 'release-seat-token')).toBe(false);
    await settle();
    expect(destroy).toHaveBeenCalledOnce();
    expect(session.isShareReleaseRunning()).toBe(false);
  });

});

describe('Harmony meeting background lifecycle', () => {
  it.each(['open', 'revoked', 'user_muted', 'restore_failed', 'permission_denied', 'awaiting_mic', 'before_dispatch', 'cancel_restore'])(
    'uses the latest mic intent when hidden during web reconnection (%s)', async (scenario) => {
      const { session, nativeAudio, callSession, task, permissions } = connectedStage();
      const { host, id } = session;
      const allowed = scenario !== 'revoked';
      const publish = scenario === 'open' || scenario === 'awaiting_mic' || scenario === 'before_dispatch';
      nativeAudio.enabled = true;
      session.receive({ type: 'state', id, connection: 'connected', mic: true, micAllowed: true });
      await settle();
      session.setAppForeground(false);
      await settle();
      host.postMessage(JSON.stringify({ type: 'handoffComplete', id, left: true }));
      await settle();
      session.setAppForeground(true);
      await settle();
      expect(task.acquire).toHaveBeenCalledTimes(2);
      nativeAudio.releaseMicrophone.mockClear();
      session.receive({ type: 'state', id, connection: 'connecting', mic: false, micAllowed: false });
      if (scenario === 'user_muted') session.control('mic', false);
      if (scenario === 'permission_denied') {
        permissions.requestPermissionsFromUser.mockResolvedValueOnce({ authResults: [-1] });
      }
      const failed = scenario === 'restore_failed' || scenario === 'permission_denied';
      const returning = !['open', 'revoked', 'user_muted'].includes(scenario);
      if (!returning) session.setAppForeground(false);
      session.receive({ type: 'state', id, connection: 'connected', mic: false, micAllowed: allowed });
      if (returning) {
        if (scenario === 'cancel_restore') session.control('mic', false);
        if (scenario !== 'before_dispatch') await settle();
        if (scenario === 'restore_failed') session.receive({ type: 'error', id, error: 'mic' });
        session.receive({ type: 'state', id, connection: 'connected', mic: false, micAllowed: allowed });
        session.setAppForeground(false);
      }
      await settle();
      host.postMessage(JSON.stringify({ type: 'handoffComplete', id, left: true }));
      await settle();
      expect(nativeAudio.start).toHaveBeenCalledTimes(2);
      expect(nativeAudio.start).toHaveBeenLastCalledWith(id, 'wss://room.test', 'seat-token', publish, expect.any(Function));
      expect(session.controlError).toBe(failed ? 'mic' : '');
      expect(callSession.setAVCallState).toHaveBeenLastCalledWith({ state: 2, muted: !publish });
      if (scenario === 'cancel_restore') expect(permissions.requestPermissionsFromUser).not.toHaveBeenCalled();
      if (publish) expect(nativeAudio.releaseMicrophone).not.toHaveBeenCalled();
      else expect(nativeAudio.releaseMicrophone).toHaveBeenCalledWith(id);
    });

  it('restores the web room only once if the app returns before ArkWeb has left', async () => {
    const { session, nativeAudio } = connectedStage();
    const { host, id } = session;
    nativeAudio.enabled = true;
    session.receive({ type: 'state', id, connection: 'connected', mic: true, micAllowed: true });
    session.setAppForeground(false);
    await settle();
    session.setAppForeground(true);
    host.postMessage(JSON.stringify({ type: 'handoffComplete', id, left: true }));
    await settle();
    expect(nativeAudio.start).not.toHaveBeenCalled();
    const commands = host.controller.runJavaScript.mock.calls.map(([js]: string[]) => js);
    expect(commands.filter((js: string) => js.includes('"type":"connect"'))).toHaveLength(1);
  });

  it('restarts an already stopped native room if the app immediately hides again', async () => {
    const { session, nativeAudio } = connectedStage();
    const { host, id } = session;
    nativeAudio.enabled = true;
    session.receive({ type: 'state', id, connection: 'connected', mic: true, micAllowed: true });
    session.setAppForeground(false);
    await settle();
    host.postMessage(JSON.stringify({ type: 'handoffComplete', id, left: true }));
    await settle();
    host.controller.runJavaScript.mockClear();
    session.setAppForeground(true);
    session.setAppForeground(false);
    await settle();
    expect(nativeAudio.start).toHaveBeenCalledTimes(2);
    expect(nativeAudio.start).toHaveBeenLastCalledWith(id, 'wss://room.test', 'seat-token', true, expect.any(Function));
    expect(host.controller.runJavaScript).not.toHaveBeenCalled();
  });

  it('honors loss of publication permission during handoff even when the next web seat can publish', async () => {
    const { session, nativeAudio } = connectedStage();
    const { host, id } = session;
    nativeAudio.enabled = true;
    session.receive({ type: 'state', id, connection: 'connected', mic: true, micAllowed: true });
    session.setAppForeground(false);
    await settle();
    session.receive({ type: 'state', id, connection: 'connected', mic: true, micAllowed: false });
    host.postMessage(JSON.stringify({ type: 'handoffComplete', id, left: true }));
    await settle();
    expect(nativeAudio.releaseMicrophone).toHaveBeenLastCalledWith(id);
    expect(nativeAudio.start).toHaveBeenCalledWith(id, 'wss://room.test', 'seat-token', false, expect.any(Function));
    session.setAppForeground(true);
    await settle();
    session.receive({ type: 'state', id, connection: 'connected', mic: false, micAllowed: true });
    await settle();
    expect(session.mic).toBe(false);
    expect(nativeAudio.mute).not.toHaveBeenCalledWith(false);
    expect(host.controller.runJavaScript.mock.calls.some(([js]: string[]) => js.includes('"type":"mic"'))).toBe(false);
  });

  it('retries a failed foreground call session and validates an inactive session without republishing', async () => {
    const { session, callSession, timers, nativeAudio, createCallSession } = connectedStage();
    const { host, id } = session;
    const diagnostic = vi.fn();
    session.audioDiagnostic = diagnostic;
    nativeAudio.enabled = true;
    callSession.activate.mockRejectedValueOnce(new Error('activation failed'));
    session.receive({ type: 'state', id, connection: 'connected', mic: true, micAllowed: true });
    await settle();
    expect(diagnostic).toHaveBeenCalledWith('event=av_failed background=0 code=0');
    expect(callSession.destroy).toHaveBeenCalledOnce();
    [...timers.values()].find(timer => timer.delay === 1000)!.callback();
    await settle();
    expect(createCallSession).toHaveBeenCalledTimes(2);
    expect(callSession.activate).toHaveBeenCalledTimes(2);
    session.setAppForeground(false);
    await settle();
    host.postMessage(JSON.stringify({ type: 'handoffComplete', id, left: true }));
    await settle();
    const notify = nativeAudio.start.mock.lastCall![4];
    callSession.getController.mockResolvedValueOnce({ isActive: async () => false });
    notify(id, 'stream_muted');
    await settle();
    expect(callSession.activate).toHaveBeenCalledTimes(3);
    expect(diagnostic).toHaveBeenCalledWith('event=av_reactivated background=1');
    expect(nativeAudio.start).toHaveBeenCalledOnce();
    expect(nativeAudio.mute).not.toHaveBeenCalled();
    session.control('mic', false);
    notify(id, 'capture_stalled');
    await settle();
    expect(callSession.getController).toHaveBeenCalledOnce();
    expect(nativeAudio.mute).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('reacquires a system-cancelled foreground task but respects user cancellation', async () => {
    const { session, task, nativeAudio } = connectedStage();
    nativeAudio.enabled = true;
    session.receive({ type: 'state', id: session.id, connection: 'connected', mic: true, micAllowed: true });
    await settle();
    session.receive({ type: 'state', id: session.id, connection: 'connecting' });
    task.meetingObserver!('task_cancel', 2);
    await settle();
    expect(task.acquire).toHaveBeenCalledOnce();
    session.receive({ type: 'state', id: session.id, connection: 'connected', mic: true, micAllowed: true });
    await settle();
    expect(task.acquire).toHaveBeenCalledTimes(2);
    task.meetingObserver!('task_cancel', 1);
    session.setAppForeground(false);
    await settle();
    expect(task.acquire).toHaveBeenCalledTimes(2);
    expect(nativeAudio.start).not.toHaveBeenCalled();
    expect(session.host.controller.runJavaScript.mock.calls.some(([js]: string[]) => js.includes('"handoff"'))).toBe(false);
    void session.disconnect();
    expect(task.meetingObserver).toBeUndefined();
  });

  it('activates one call AVSession before lock and keeps it through both audio handoffs', async () => {
    const { session, nativeAudio, callSession, createCallSession } = connectedStage();
    const { host, id } = session;
    nativeAudio.enabled = true;
    session.receive({ type: 'state', id, connection: 'connected', mic: true, micAllowed: true });
    await settle();
    expect(createCallSession).toHaveBeenCalledWith(expect.anything(), 'nuwax-meeting', 'voice_call');
    expect(callSession.activate).toHaveBeenCalledOnce();
    expect(callSession.setAVCallState).toHaveBeenLastCalledWith({ state: 2, muted: false });
    expect(nativeAudio.prepareMicrophone).toHaveBeenCalledWith(id, expect.any(Function));
    expect(nativeAudio.prepareMicrophone.mock.lastCall?.[1]()).toBe(true);

    session.setAppForeground(false);
    await settle();
    host.postMessage(JSON.stringify({ type: 'handoffComplete', id, left: true }));
    await settle();
    expect(nativeAudio.start).toHaveBeenCalledWith(id, 'wss://room.test', 'seat-token', true, expect.any(Function));
    expect(callSession.destroy).not.toHaveBeenCalled();

    session.setAppForeground(true);
    await settle();
    session.receive({ type: 'state', id, connection: 'connected', mic: false, micAllowed: true });
    await settle();
    expect(createCallSession).toHaveBeenCalledOnce();
    expect(callSession.destroy).not.toHaveBeenCalled();
    void session.disconnect();
    await settle();
    expect(callSession.destroy).toHaveBeenCalledOnce();
    expect(nativeAudio.releaseMicrophone).toHaveBeenCalledWith(id);
  });

  it('keeps the same native room and active screen across both lifecycle transitions', async () => {
    const { session, nativeAudio, request, timers } = connectedStage();
    const { host, id } = session;
    nativeAudio.enabled = true;
    nativeAudio.screenAvailable.mockReturnValue(true);
    session.receive({ type: 'state', id, connection: 'connected', mic: true, micAllowed: true });

    const takeover = session.prepareNativeShareAudio();
    await settle();
    expect(host.controller.runJavaScript.mock.lastCall?.[0]).toContain('"type":"handoff"');
    host.postMessage(JSON.stringify({ type: 'handoffComplete', id, left: true }));
    expect(await takeover).toBe(true);
    expect(nativeAudio.start).toHaveBeenCalledWith(id, 'wss://room.test', 'seat-token', true, expect.any(Function));
    expect(session.prepareShare('Share', 'Cancel', releaseURL, 'release-seat-token')).toBe(true);
    timers.forEach(({ callback, delay }) => { if (delay === 150) callback(); });
    expect(session.sharing).toBe(true);
    host.controller.runJavaScript.mockClear();
    nativeAudio.stop.mockClear();

    session.setAppForeground(false);
    session.setAppForeground(true);
    await settle();
    expect(session.sharing).toBe(true);
    expect(nativeAudio.start).toHaveBeenCalledOnce();
    expect(nativeAudio.stop).not.toHaveBeenCalled();
    expect(host.controller.runJavaScript).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();

    nativeAudio.prepareMicrophone.mockClear();
    session.control('mic', false);
    expect(nativeAudio.releaseMicrophone).toHaveBeenLastCalledWith(id);
    session.control('mic', true);
    expect(nativeAudio.prepareMicrophone).toHaveBeenCalledOnce();
    expect(nativeAudio.prepareMicrophone).toHaveBeenCalledWith(id, expect.any(Function), true);
    expect(nativeAudio.prepareMicrophone.mock.lastCall?.[1]()).toBe(true);
    expect(nativeAudio.mute).toHaveBeenLastCalledWith(false);
    expect(session.sharing).toBe(true);
    expect(nativeAudio.stop).not.toHaveBeenCalled();

    session.stopShare();
    await settle();
    expect(nativeAudio.nativeStopScreen).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
    expect(nativeAudio.stop).toHaveBeenCalledOnce();
    expect(host.controller.runJavaScript.mock.lastCall?.[0]).toContain('"type":"connect"');
  });

  it('releases an active ArkWeb screen share on an audio-only build before native handoff', async () => {
    const { session, nativeAudio, request } = connectedStage();
    const { host, id } = session;
    nativeAudio.enabled = true;
    expect(session.prepareShare('Share', 'Cancel', releaseURL, 'release-seat-token')).toBe(true);
    session.receive({ type: 'state', id, connection: 'connected', mic: true, micAllowed: true,
      shareId: 1, sharing: true });
    expect(session.sharing).toBe(true);

    session.setAppForeground(false);
    await settle();
    expect(session.sharing).toBe(false);
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.lastCall?.[0]).toBe(releaseURL);
    expect(host.controller.runJavaScript.mock.lastCall?.[0]).toContain('"type":"handoff"');
    expect(request.mock.invocationCallOrder[0]).toBeLessThan(host.controller.runJavaScript.mock.invocationCallOrder.at(-1));
    expect(nativeAudio.start).not.toHaveBeenCalled();

    host.postMessage(JSON.stringify({ type: 'handoffComplete', id, left: true }));
    await settle();
    expect(nativeAudio.start).toHaveBeenCalledWith(id, 'wss://room.test', 'seat-token', true, expect.any(Function));
    expect(session.isConnected()).toBe(true);
  });

  it('hands the same meeting seat to native audio in background and restores ArkWeb in foreground', async () => {
    const { session, nativeAudio } = connectedStage();
    const host = session.host;
    const id = session.id;
    nativeAudio.enabled = true;
    session.receive({ type: 'state', id, connection: 'connected', mic: true, camera: true,
      micAllowed: true, cameraAllowed: true });
    host.controller.runJavaScript.mockClear();

    session.setAppForeground(false);
    await settle();
    expect(host.controller.runJavaScript.mock.lastCall?.[0]).toContain('"type":"handoff"');
    expect(nativeAudio.start).not.toHaveBeenCalled();
    host.postMessage(JSON.stringify({ type: 'handoffComplete', id, left: true }));
    await settle();
    expect(nativeAudio.start).toHaveBeenCalledWith(
      id, 'wss://room.test', 'seat-token', true, expect.any(Function));
    expect(session.isConnected()).toBe(true);
    expect(host.pip.setEnabled).toHaveBeenCalledWith(false);

    session.setAppForeground(true);
    await settle();
    expect(nativeAudio.stop).toHaveBeenCalled();
    expect(host.controller.runJavaScript.mock.lastCall?.[0]).toContain('"type":"connect"');
    session.receive({ type: 'state', id, connection: 'connected', mic: false, camera: false,
      micAllowed: true, cameraAllowed: true });
    await settle();
    const commands = host.controller.runJavaScript.mock.calls.map((call: string[]) => call[0]);
    expect(commands.some((command: string) => command.includes('"type":"mic"') && command.includes('"on":true'))).toBe(true);
    expect(commands.some((command: string) => command.includes('"type":"camera"') && command.includes('"on":true'))).toBe(true);
  });

  it.each([true, false])('respects foreground microphone publish permission (%s) after native capture fails',
    async (micAllowed) => {
      const { session, nativeAudio } = connectedStage();
      const { host, id } = session;
      nativeAudio.enabled = true;
      nativeAudio.start.mockImplementation(async (generation, _url, _token, _mic, event) => {
        event(generation, 'mic_failed');
      });
      session.receive({ type: 'state', id, connection: 'connected', mic: true, micAllowed: true });
      session.setAppForeground(false);
      await settle();
      host.postMessage(JSON.stringify({ type: 'handoffComplete', id, left: true }));
      await settle();
      expect(session.mic).toBe(false);
      expect(session.isConnected()).toBe(true);

      session.setAppForeground(true);
      await settle();
      host.controller.runJavaScript.mockClear();
      session.receive({ type: 'state', id, connection: 'connected', mic: false, micAllowed });
      await settle();
      const commands = host.controller.runJavaScript.mock.calls.map((call: string[]) => call[0]);
      expect(commands.some((command: string) => command.includes('"type":"mic"') &&
        command.includes('"on":true'))).toBe(micAllowed);
    });

});

it('requests OS permissions only for media the participant can publish in the foreground', async () => {
  const { session, permissions } = connectedStage();
  const id = session.id;
  session.receive({ type: 'state', id, connection: 'connected', micAllowed: false, cameraAllowed: true });
  session.control('mic', true);
  await settle();
  expect(permissions.requestPermissionsFromUser).not.toHaveBeenCalled();
  // 发布权限被主持人撤掉（禁止发言）：单独的错误码，页面据此提示「已禁言」。
  expect(session.controlError).toBe('mic_denied');

  session.setAppForeground(false);
  session.control('camera', true);
  await settle();
  expect(permissions.requestPermissionsFromUser).not.toHaveBeenCalled();

  session.setAppForeground(true);
  session.control('camera', true);
  await settle();
  expect(permissions.requestPermissionsFromUser).toHaveBeenCalledWith(expect.anything(), ['ohos.permission.CAMERA']);
  permissions.checkAccessTokenSync.mockReturnValue(0);
  expect(session.host.captureResourceAllowed('audio')).toBe(false);
  expect(session.host.captureResourceAllowed('video')).toBe(true);
});

it('only grants the current authorized ArkWeb screen capture request once', async () => {
  const { session } = connectedStage();
  const origin = 'https://nuwax-meeting.invalid';
  const handler = { getOrigin: vi.fn(() => origin), grant: vi.fn(), deny: vi.fn() };
  expect(session.prepareShare('Share', 'Cancel', releaseURL, 'token')).toBe(true);
  session.host.requestScreenCapture(handler);
  expect(handler.grant).not.toHaveBeenCalled();

  session.receive({ type: 'state', id: session.id, connection: 'connected', captureAllowed: true, shareId: 99 });
  session.host.requestScreenCapture(handler);
  expect(handler.grant).not.toHaveBeenCalled();
  session.receive({ type: 'state', id: session.id, connection: 'connected', awaitingCapture: true, shareId: 1 });
  session.host.requestScreenCapture(handler);
  expect(handler.grant).not.toHaveBeenCalled();
  session.receive({ type: 'state', id: session.id, connection: 'connected', captureAllowed: true, shareId: 1 });
  handler.getOrigin.mockReturnValueOnce('https://elsewhere.test');
  session.host.requestScreenCapture(handler);
  expect(handler.grant).not.toHaveBeenCalled();

  session.host.requestScreenCapture(handler);
  session.host.requestScreenCapture(handler);
  expect(handler.grant).toHaveBeenCalledExactlyOnceWith({ captureMode: 0 });
  expect(handler.deny).toHaveBeenCalledTimes(5);
  session.stopShare();
  await settle();
  expect(session.captureAllowed).toBe(false);
});
