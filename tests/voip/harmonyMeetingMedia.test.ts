import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomEvent, Track } from 'livekit-client';
import { createMeetingMedia, meetingStageLayout, meetingVideoUsesContain } from '../../scripts/meeting-harmony/room.mjs';

const rooms = vi.hoisted(() => [] as MockRoom[]);
vi.mock('livekit-client', async (importOriginal) => {
  const sdk = await importOriginal<typeof import('livekit-client')>();
  return {
    ...sdk,
    Room: function Room() {
      const room = new MockRoom();
      rooms.push(room);
      return room;
    },
  };
});

class MockRoom extends EventEmitter {
  state = 'disconnected';
  metadata = '';
  activeSpeakers: { identity: string }[] = [];
  remoteParticipants = new Map();
  localParticipant = {
    name: '本机', identity: 'test:member:harmony', attributes: {}, audioLevel: 0,
    permissions: { canPublish: true, canPublishSources: [] as number[] },
    isMicrophoneEnabled: false, isCameraEnabled: false,
    getTrackPublication: vi.fn(),
    setMicrophoneEnabled: vi.fn(async (on: boolean) => { this.localParticipant.isMicrophoneEnabled = on; }),
    setCameraEnabled: vi.fn(async (on: boolean) => { this.localParticipant.isCameraEnabled = on; }),
    setAttributes: vi.fn(async (attributes) => { this.localParticipant.attributes = attributes; }),
    publishData: vi.fn(async (_bytes: Uint8Array, _options: unknown) => {}),
    publishTrack: vi.fn(async () => {}),
    unpublishTrack: vi.fn(async () => {}),
  };
  connect = vi.fn(async () => { this.state = 'connected'; });
  disconnect = vi.fn(async () => { this.state = 'disconnected'; });
  startAudio = vi.fn(async () => {});
}

function connection() {
  const post = vi.fn();
  const render = vi.fn();
  const media = createMeetingMedia(post, render);
  media.dispatch({ id: 1, type: 'connect', url: 'wss://room.test', token: 'room-token' });
  return { media, post, render, room: rooms.at(-1)! };
}

function waitForOperations() {
  return new Promise(resolve => setImmediate(resolve));
}

function fakeScreen() {
  const track = Object.assign(new EventTarget(), { stop: vi.fn() });
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  return { track, stream };
}

afterEach(() => {
  rooms.length = 0;
  vi.unstubAllGlobals();
});

describe('Harmony LiveKit room', () => {
  it('keeps the shared participant in the visible grid when entering and closing fullscreen', () => {
    const shared = { participant: { identity: 'sharer', name: 'Sharer' } };
    const presentation = { grid: ['viewer', 'sharer'], members: [{ identity: 'viewer' }], main: 'viewer' };

    expect(meetingStageLayout(presentation, [], shared, false).visible).toEqual(['viewer', 'sharer']);
    expect(meetingStageLayout(presentation, [], shared, true)).toMatchObject({
      visible: ['sharer'], sharedVisible: true,
    });
    expect(meetingStageLayout(presentation, [], shared, false).visible).toEqual(['viewer', 'sharer']);
  });

  it('fills camera cards while keeping shared screens fully visible', () => {
    const page = readFileSync(new URL('../../scripts/meeting-harmony/media.html', import.meta.url), 'utf8');
    expect(page).toContain('video { position: absolute; inset: 0;');
    expect(page).toContain('object-fit: cover !important;');
    expect(page).toContain('video.screen-share { object-fit: contain !important; }');
    expect(page).not.toContain('video.desktop-camera, video.screen-share');
    expect(page).toContain('#cameras > figure.speaking::after');
    expect(page).toContain('#cameras > figure { height: 100%; }');
    expect(meetingVideoUsesContain('tenant:user:android', Track.Source.Camera)).toBe(false);
    expect(meetingVideoUsesContain('tenant:user:ios', Track.Source.Camera)).toBe(false);
    expect(meetingVideoUsesContain('tenant:user:harmony', Track.Source.Camera)).toBe(false);
    expect(meetingVideoUsesContain('tenant:user:web', Track.Source.Camera)).toBe(false);
    expect(meetingVideoUsesContain('tenant:user:android', Track.Source.ScreenShare)).toBe(true);
  });

  it('joins with the supplied token and shares the existing device, hand and chat protocol', async () => {
    const { media, room, post } = connection();
    await waitForOperations();
    expect(room.connect).toHaveBeenCalledWith('wss://room.test', 'room-token');
    expect(room.startAudio).toHaveBeenCalledOnce();
    media.dispatch({ id: 1, type: 'mic', on: true });
    media.dispatch({ id: 1, type: 'hand', on: true });
    media.dispatch({ id: 1, type: 'message', text: ' 你好 ', name: '本机', danmaku: false });
    await waitForOperations();
    expect(room.localParticipant.isMicrophoneEnabled).toBe(true);
    expect(room.localParticipant.attributes).toEqual({ handRaised: '1' });
    const [payload, options] = room.localParticipant.publishData.mock.calls[0];
    expect(JSON.parse(new TextDecoder().decode(payload))).toEqual({ text: '你好', name: '本机' });
    expect(options).toEqual({ topic: 'meeting-chat', reliable: true });
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'message', message: expect.objectContaining({ self: true }) }));
  });

  it('reports a shared screen tap separately from camera and thumbnail taps', async () => {
    const { media, post } = connection();
    await waitForOperations();
    media.stageTap('test:presenter:web', false, true);
    expect(post).toHaveBeenLastCalledWith({
      type: 'stageTap', id: 1, identity: 'test:presenter:web', thumbnail: false, screenShare: true,
    });
    media.stageTap('test:presenter:web', true);
    expect(post).toHaveBeenLastCalledWith({
      type: 'stageTap', id: 1, identity: 'test:presenter:web', thumbnail: true, screenShare: false,
    });
  });

  it('checks microphone and camera publication rights before opening local tracks', async () => {
    const { media, room, post } = connection();
    await waitForOperations();
    const local = room.localParticipant;
    local.permissions = { canPublish: true, canPublishSources: [Track.sourceToProto(Track.Source.Camera)] };
    room.emit(RoomEvent.ParticipantPermissionsChanged);
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ micAllowed: false, cameraAllowed: true }));
    media.dispatch({ id: 1, type: 'mic', on: true });
    media.dispatch({ id: 1, type: 'camera', on: true });
    await waitForOperations();
    expect(local.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(local.setCameraEnabled).toHaveBeenCalledWith(true, { facingMode: 'user' });

    local.permissions.canPublishSources.push(Track.sourceToProto(Track.Source.Microphone));
    room.emit(RoomEvent.ParticipantPermissionsChanged);
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ micAllowed: true, cameraAllowed: true }));
    media.dispatch({ id: 1, type: 'mic', on: true });
    await waitForOperations();
    expect(local.setMicrophoneEnabled).toHaveBeenCalledWith(true);
  });

  it('receives the current holder screen independently of the remote camera and plays remote audio', async () => {
    const { media, room, render, post } = connection();
    await waitForOperations();
    const camera = { source: Track.Source.Camera };
    const screen = { source: Track.Source.ScreenShare };
    const voice = { source: Track.Source.Microphone };
    const participant = {
      identity: 'test:other:web', name: '同事',
      getTrackPublication: (source: string) => ({ track: source === Track.Source.Camera ? camera : screen }),
      audioTrackPublications: new Map([['voice', { track: voice }]]),
    };
    room.remoteParticipants.set(participant.identity, participant);
    room.metadata = JSON.stringify({ shareHolder: participant.identity });
    room.emit(RoomEvent.TrackSubscribed);
    expect(render).toHaveBeenLastCalledWith([{ participant, track: camera }], { participant, track: screen }, [voice], undefined, false);
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'state', shared: false }));
    render.mockReturnValueOnce(true);
    media.refresh();
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'state', shared: true }));
    room.emit(RoomEvent.DataReceived,
      new TextEncoder().encode(JSON.stringify({ text: '弹幕', name: '假名', identity: 'fake' })),
      participant, undefined, 'danmaku');
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'message', message: expect.objectContaining({
      identity: participant.identity, name: participant.name, topic: 'danmaku', text: '弹幕',
    }) }));
    room.metadata = '{}';
    room.emit(RoomEvent.RoomMetadataChanged);
    expect(render).toHaveBeenLastCalledWith([{ participant, track: camera }], undefined, [voice], undefined, false);
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'state', shared: false }));
  });

  it('waits for both ownership and publication permission before capture, then stops on takeover', async () => {
    const { media, room, render, post } = connection();
    await waitForOperations();
    const { track, stream } = fakeScreen();
    const getDisplayMedia = vi.fn(async () => stream);
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
    room.localParticipant.permissions.canPublishSources = [Track.sourceToProto(Track.Source.Camera)];
    media.dispatch({ id: 1, type: 'prepareShare', shareId: 2, text: 'Share the entire screen', name: 'Cancel' });
    expect(render.mock.lastCall?.[3]).toBeUndefined();
    room.metadata = JSON.stringify({ shareHolder: room.localParticipant.identity });
    room.emit(RoomEvent.RoomMetadataChanged);
    expect(render.mock.lastCall?.[3]).toBeUndefined();
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ captureAllowed: false, awaitingCapture: false }));
    room.localParticipant.permissions.canPublishSources.push(Track.sourceToProto(Track.Source.ScreenShare));
    room.emit(RoomEvent.ParticipantPermissionsChanged);
    const request = render.mock.lastCall?.[3];
    expect(request.label).toBe('Share the entire screen');
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ captureAllowed: false, awaitingCapture: true }));
    const capture = media.startCapture(request);
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ captureAllowed: true, awaitingCapture: false }));
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false });
    await capture;
    expect(room.localParticipant.publishTrack).toHaveBeenCalledWith(track, expect.objectContaining({ source: Track.Source.ScreenShare }));
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ sharing: true, shareId: 2 }));
    media.dispatch({ id: 1, type: 'stopShare', shareId: 1 });
    expect(track.stop).not.toHaveBeenCalled();
    room.metadata = JSON.stringify({ shareHolder: 'test:other:ios' });
    room.emit(RoomEvent.RoomMetadataChanged);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'shareError', shareId: 2, error: 'stopped' }));
    expect(room.localParticipant.unpublishTrack).toHaveBeenCalledWith(track);
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ sharing: false }));
  });

  it('does not publish a capture returned after permission is revoked during OS consent', async () => {
    const { media, room, render, post } = connection();
    await waitForOperations();
    const { track, stream } = fakeScreen();
    let resolveCapture!: (result: typeof stream) => void;
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: () => new Promise(resolve => { resolveCapture = resolve; }) } });
    const local = room.localParticipant;
    room.metadata = JSON.stringify({ shareHolder: local.identity });
    media.dispatch({ id: 1, type: 'prepareShare', shareId: 4, text: 'Share', name: 'Cancel' });
    const consent = media.startCapture(render.mock.lastCall?.[3]);
    local.permissions.canPublish = false;
    room.emit(RoomEvent.ParticipantPermissionsChanged);
    resolveCapture(stream);
    await consent;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(local.publishTrack).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith(expect.objectContaining({
      type: 'shareError', shareId: 4, error: 'screen_capture_permission',
    }));
  });

});

describe('Harmony meeting card controls', () => {
  it('keeps camera and raised-hand controls on the local video card and omits recording text', () => {
    const source = readFileSync(new URL('../../scripts/meeting-harmony/room.mjs', import.meta.url), 'utf8');
    const page = readFileSync(new URL('../../scripts/meeting-harmony/media.html', import.meta.url), 'utf8');
    expect(source.toLowerCase()).not.toContain('pictureinpicture');
    expect(page).not.toContain('meeting-pip');
    expect(source).toContain('microphone-ink.png');
    expect(source).toContain('microphone-off-ink.png');
    expect(source).toContain('switch-camera-white.png');
    expect(source).toContain('icon-hand.svg');
    expect(source).toContain('track.source === Track.Source.Camera && track.isLocal');
    expect(source).toContain('mediaRoom.switchCamera()');
    expect(source).not.toContain("'member-rec'");
    expect(source).not.toContain("recording ? 'REC'");
    expect(page).toContain('.member-camera-switch');
    expect(page).toContain('.member-hand { position: absolute;');
    expect(page).toContain('top: 8px; left: 8px;');
    expect(page).toContain('border-radius: 50%');
    expect(page).toContain('.member-hand.after-camera-switch { left: 42px; }');
  });
});
