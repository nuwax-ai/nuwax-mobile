import { Room, RoomEvent, Track, ConnectionState } from 'livekit-client';
import { createHarmonyPiP } from '../harmony-media-pip.mjs';

export const MEDIA_READY_TOPIC = 'nuwax.voip.media-ready.v1';
function parsePeerReady(data, topic, callId) {
  if (topic !== MEDIA_READY_TOPIC || !callId || !data || data.byteLength > 256) return null;
  try {
    const value = JSON.parse(new TextDecoder().decode(data));
    return value.v === 1 && value.type === 'ready' && value.callId === callId ? value : null;
  } catch { return null; }
}

export function isPeerMediaReady(data, topic, callId) {
  return parsePeerReady(data, topic, callId) !== null;
}

function captureIssue(error) {
  if (['NotFoundError', 'DevicesNotFoundError'].includes(error?.name)) return 'missing';
  if (['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(error?.name)) return 'denied';
  if (['NotReadableError', 'TrackStartError', 'AbortError'].includes(error?.name)) return 'unreadable';
  return 'failed';
}

/** Harmony ArkWeb can expose its JS proxy after the page script has already run. */
export function createNativeEventBridge(target = document) {
  const pending = [];
  let sequence = 0, sending = false;
  const flush = () => {
    if (sending || pending.length === 0) return;
    sending = true;
    const event = pending.shift();
    target.title = JSON.stringify({ type: event.type, ...event, bridgeSequence: ++sequence });
    setTimeout(() => { sending = false; flush(); }, 20);
  };
  return {
    emit(event) { pending.push(event); if (pending.length > 64) pending.shift(); flush(); },
  };
}

/** Only media commands cross this bridge; platform/auth credentials never enter the HTML URL. */
export function createMediaEngine(emit, root = document.body) {
  let room = null, generation = 0, fixture = null, microphone = true, camera = false, hidden = false, callId = '';
  let remoteLeftTimer = null, cameraRoom = null, localPreview = null;
  let localPrimary = false;
  const remoteVideos = new Map();
  let cameraWork = Promise.resolve();
  let announceReady = () => {};
  const localIssues = new Map();
  const views = new Set();
  const trace = (stage, detail = {}) => {
    try { console.info(`[NuwaxVoipMedia] ${stage} ${JSON.stringify(detail)}`); } catch {}
  };
  const notify = (type, extra = {}) => emit({ type, callId, ...extra });
  const setLocalIssue = (type, code) => {
    if ((localIssues.get(type) ?? '') === code) return;
    localIssues.set(type, code);
    notify(type, { code });
    announceReady();
  };
  const pip = createHarmonyPiP(() => {
    const remote = [...remoteVideos].find(([publication]) => !publication.isMuted);
    if (localPreview && (!localPrimary || !remote)) {
      return { element: localPreview.element, mirror: !!localPreview.element.style.transform };
    }
    if (remote) return { track: remote[0].track, element: remote[1] };
  }, frame => window.NuwaxVoip?.postPiPFrame?.(frame), 216, 320);
  const updateVideoLayout = () => {
    const remote = [...remoteVideos].find(([publication]) => !publication.isMuted)?.[1];
    if (localPrimary && (!localPreview || !remote)) {
      localPrimary = false;
    }
    if (localPreview) localPreview.element.className = localPrimary ? 'local-video video-primary' : 'local-video';
    for (const [publication, element] of remoteVideos) {
      element.className = localPrimary && !publication.isMuted ? 'remote-video video-preview' : 'remote-video';
    }
  };
  const removeLocalPreview = () => {
    if (!localPreview) return;
    localPreview.track.detach(localPreview.element);
    localPreview.element.remove();
    localPreview = null;
    updateVideoLayout();
  };
  const updatePreviewMirror = (track, fallback = 'user') => {
    if (localPreview?.track !== track) return;
    const facingMode = track.mediaStreamTrack.getSettings().facingMode || fallback;
    localPreview.element.style.transform = facingMode === 'environment' ? '' : 'scaleX(-1)';
  };
  const queueCamera = change => {
    const target = cameraRoom;
    if (!target) return Promise.resolve();
    const pending = cameraWork.then(() => {
      if (target === cameraRoom) return change(target);
    });
    cameraWork = pending.catch(() => {});
    return pending;
  };
  const updateCamera = () => queueCamera(async target => {
    const enabled = camera && !hidden;
    let publication;
    try {
      publication = await target.localParticipant.setCameraEnabled(enabled);
      if (target !== cameraRoom) { publication?.track?.stop(); return; }
      if (enabled && !publication?.videoTrack) throw new Error('Local camera track unavailable');
      if (enabled) setLocalIssue('localCameraIssue', '');
    } catch (error) {
      if (!enabled) throw error;
      if (target !== cameraRoom) return;
      camera = false;
      setLocalIssue('localCameraIssue', captureIssue(error));
      notify('camera', { enabled: false });
    }
    if (target !== cameraRoom) return;
    const track = enabled && camera && !hidden ? publication?.videoTrack : null;
    if (track && track === localPreview?.track) return;
    removeLocalPreview();
    if (track) {
      const element = track.attach();
      element.autoplay = true;
      element.muted = true;
      element.playsInline = true;
      element.className = 'local-video';
      localPreview = { track, element };
      updatePreviewMirror(track);
      root.append(element);
      updateVideoLayout();
    }
  });
  const setMicrophone = async (target, enabled) => {
    try {
      const publication = await target.localParticipant.setMicrophoneEnabled(enabled);
      if (target !== room) { if (enabled) publication?.track?.stop(); return; }
      if (enabled && !publication?.audioTrack) throw new Error('Local microphone track unavailable');
      if (enabled) setLocalIssue('localMicIssue', '');
    } catch (error) {
      if (!enabled) throw error;
      if (target !== room) return;
      microphone = false;
      setLocalIssue('localMicIssue', captureIssue(error));
      notify('microphone', { enabled: false });
    }
  };
  const clear = async () => {
    pip.stop();
    cameraRoom = null;
    cameraWork = Promise.resolve();
    announceReady = () => {};
    localIssues.clear();
    removeLocalPreview();
    clearTimeout(remoteLeftTimer); remoteLeftTimer = null;
    const previous = room; room = null;
    const oldFixture = fixture; fixture = null;
    for (const view of views) view.remove();
    views.clear();
    remoteVideos.clear(); localPrimary = false;
    if (oldFixture) { oldFixture.oscillator.stop(); await oldFixture.context.close(); }
    await previous?.disconnect();
  };
  async function execute(command) {
    if (command.op !== 'connect' && command.callId && command.callId !== callId) return;
    if (command.op === 'disconnect') {
      const run = ++generation, previousId = callId;
      await clear();
      if (run === generation) notify('disconnected', { callId: previousId, released: true });
      return;
    }
    if (command.op === 'microphone') {
      const run = generation, target = room;
      microphone = command.enabled;
      if (fixture) {
        const track = room?.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
        if (microphone) await track?.unmute(); else await track?.mute();
      } else if (target) await setMicrophone(target, microphone);
      if (run === generation && target === room) notify('microphone', { enabled: microphone }); return;
    }
    if (command.op === 'camera') {
      camera = command.enabled === true;
      await updateCamera();
      return;
    }
    if (command.op === 'swapVideo') {
      const remote = [...remoteVideos].some(([publication]) => !publication.isMuted);
      if (!localPreview || !remote) return;
      localPrimary = !localPrimary;
      updateVideoLayout();
      return;
    }
    if (command.op === 'switchCamera') {
      const run = generation;
      try {
        await queueCamera(async target => {
          if (!camera || hidden) return;
          const track = target.localParticipant.getTrackPublication(Track.Source.Camera)?.videoTrack;
          if (!track) return;
          const mode = track.mediaStreamTrack.getSettings().facingMode;
          const nextMode = mode === 'environment' ? 'user' : 'environment';
          await track.restartTrack({ facingMode: nextMode });
          if (target === cameraRoom) updatePreviewMirror(track, nextMode);
        });
      } finally {
        if (run === generation) notify('cameraSwitching', { enabled: false });
      }
      return;
    }
    if (command.op === 'background') {
      hidden = command.hidden === true;
      if (hidden) removeLocalPreview();
      await updateCamera();
      return;
    }
    if (command.op !== 'connect') return;
    const run = ++generation;
    camera = command.mediaType === 'video' && command.cameraEnabled !== false;
    callId = command.callId ?? '';
    microphone = command.microphoneEnabled !== false;
    await clear();
    if (run !== generation) return;
    const next = new Room({ adaptiveStream: true, dynacast: true,
      videoCaptureDefaults: { resolution: { width: 640, height: 360, frameRate: 20 } } });
    room = next;
    const current = () => run === generation && room === next;
    let everHadRemote = false, recovering = false, peerReady = false;
    const isCallPeer = participant => {
      const parts = participant?.identity?.split(':');
      return !!command.peerId && parts?.length === 3 && parts[1] === command.peerId;
    };
    const hasPeer = () => command.peerId
      ? [...next.remoteParticipants.values()].some(isCallPeer)
      : next.remoteParticipants.size > 0;
    const markPeerReady = () => {
      if (peerReady) return;
      peerReady = true;
      notify('peerMediaReady');
    };
    const observeRemotePresence = () => {
      if (!current() || command.protocol !== 'im-voip-v1') return;
      if (hasPeer()) {
        everHadRemote = true; clearTimeout(remoteLeftTimer); remoteLeftTimer = null;
        if (command.peerId) markPeerReady();
        return;
      }
      if (!everHadRemote || remoteLeftTimer != null) return;
      remoteLeftTimer = setTimeout(() => {
        if (!current()) return;
        remoteLeftTimer = null;
        if (hasPeer()) return;
        if (recovering || next.state === ConnectionState.Reconnecting) { observeRemotePresence(); return; }
        notify('remoteEnded');
      }, 3000);
    };
    let localReady = false;
    let remoteVideoVisible = false;
    const syncRemoteVideo = () => {
      if (!current()) return;
      let visible = false;
      for (const [publication, element] of remoteVideos) {
        element.style.visibility = publication.isMuted ? 'hidden' : 'visible';
        visible ||= !publication.isMuted;
      }
      if (visible !== remoteVideoVisible) {
        remoteVideoVisible = visible;
        notify('remoteVideo', { enabled: visible });
      }
      updateVideoLayout();
    };
    announceReady = () => {
      if (!current() || !localReady) return;
      trace('readyPublishStarting', { topic: MEDIA_READY_TOPIC });
      Promise.resolve(next.localParticipant.publishData?.(
        new TextEncoder().encode(JSON.stringify({ v: 1, type: 'ready', callId,
          micIssue: localIssues.get('localMicIssue') || undefined,
          cameraIssue: localIssues.get('localCameraIssue') || undefined })),
        { reliable: true, topic: MEDIA_READY_TOPIC },
      )).then(() => trace('readyPublishSucceeded', { topic: MEDIA_READY_TOPIC }))
        .catch(error => trace('readyPublishFailed', { topic: MEDIA_READY_TOPIC,
          error: `${error?.name ?? 'Error'}:${error?.message ?? ''}`.slice(0, 160) }));
    };
    const markLocalReady = () => {
      localReady = true;
      trace('localMediaReady', { remoteParticipants: next.remoteParticipants.size });
      notify('connected'); announceReady();
    };
    next.on(RoomEvent.ParticipantConnected, participant => {
      trace('peerParticipantConnected');
      if (command.protocol !== 'im-voip-v1' || isCallPeer(participant)) notify('peerParticipantConnected');
      observeRemotePresence();
      announceReady();
    });
    next.on(RoomEvent.DataReceived, (data, participant, _kind, topic) => {
      if (!current() || !participant || (command.protocol === 'im-voip-v1' && !isCallPeer(participant))) return;
      const ready = parsePeerReady(data, topic, callId);
      trace('peerDataReceived', { topic: `${topic ?? ''}`, bytes: data?.byteLength ?? 0, ready: !!ready });
      if (!ready) return;
      notify('peerMicIssue', { code: ready.micIssue });
      notify('peerCameraIssue', { code: ready.cameraIssue });
      markPeerReady();
    });
    next.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
      if (!current()) return;
      trace('peerTrackSubscribed', { kind: track.kind, source: publication.source ?? '' });
      notify('peerTrackSubscribed', { kind: track.kind });
      const element = track.attach();
      element.autoplay = true;
      if (element instanceof HTMLVideoElement) element.playsInline = true;
      element.dataset.participant = participant.identity;
      element.className = track.kind === Track.Kind.Video ? 'remote-video' : 'remote-audio';
      views.add(element); root.append(element);
      if (track.kind === Track.Kind.Video) {
        remoteVideos.set(publication, element);
        syncRemoteVideo();
      }
      if (track.kind === Track.Kind.Audio && (command.protocol !== 'im-voip-v1' || isCallPeer(participant))) markPeerReady();
    });
    next.on(RoomEvent.TrackPublished, publication => {
      if (current()) trace('peerTrackPublished', { kind: publication.kind ?? '', source: publication.source ?? '', muted: publication.isMuted === true });
    });
    next.on(RoomEvent.TrackSubscriptionFailed, (_trackSid, _participant, error) => {
      if (current()) trace('peerTrackSubscriptionFailed', {
        error: `${error?.name ?? 'Error'}:${error?.message ?? ''}`.slice(0, 160),
      });
    });
    next.on(RoomEvent.TrackUnsubscribed, (track, publication) => {
      for (const element of track.detach()) { views.delete(element); element.remove(); }
      if (remoteVideos.delete(publication)) syncRemoteVideo();
    });
    next.on(RoomEvent.TrackMuted, syncRemoteVideo);
    next.on(RoomEvent.TrackUnmuted, syncRemoteVideo);
    next.on(RoomEvent.Reconnecting, () => { if (current()) { recovering = true; notify('reconnecting'); observeRemotePresence(); } });
    next.on(RoomEvent.Reconnected, () => { if (current()) { recovering = false; notify('connected'); observeRemotePresence(); announceReady(); } });
    next.on(RoomEvent.AudioPlaybackStatusChanged, () => { if (current() && !next.canPlaybackAudio) notify('playbackBlocked'); });
    next.on(RoomEvent.ParticipantDisconnected, () => {
      if (current()) notify('peerParticipantDisconnected');
      observeRemotePresence();
    });
    next.on(RoomEvent.ConnectionStateChanged, state => {
      if (current()) { trace('connectionState', { state }); notify('connectionState', { state }); }
    });
    next.on(RoomEvent.Disconnected, () => { if (current()) notify('disconnected'); });
    try {
      trace('connectStarting', { mediaType: command.mediaType, microphoneEnabled: microphone });
      await next.connect(command.serverUrl, command.participantToken);
      if (!current()) { await next.disconnect(); return; }
      trace('connectSucceeded', { remoteParticipants: next.remoteParticipants.size });
      observeRemotePresence();
      if (command.protocol === 'im-voip-v1') markLocalReady();
      try { await next.startAudio?.(); }
      catch { if (current()) notify('playbackBlocked'); }
      if (!current()) { await next.disconnect(); return; }
      cameraRoom = next;
      const cameraSetup = camera && !hidden ? updateCamera() : Promise.resolve();
      const microphoneSetup = async () => {
        if (command.synthetic === true) {
          // Explicit test fixture: real WebRTC audio, does NOT validate the microphone/voice AI.
          const context = new AudioContext(); const oscillator = context.createOscillator();
          const gain = context.createGain(); gain.gain.value = 0.015;
          const destination = context.createMediaStreamDestination();
          oscillator.frequency.value = 440; oscillator.connect(gain).connect(destination); oscillator.start();
          fixture = { context, oscillator };
          await context.resume();
          await next.localParticipant.publishTrack(destination.stream.getAudioTracks()[0], { source: Track.Source.Microphone });
        } else await setMicrophone(next, microphone);
      };
      await Promise.all([cameraSetup, microphoneSetup()]);
      if (!current()) { await next.disconnect(); return; }
      if (command.microphoneEnabled === false) notify('microphone', { enabled: microphone });
      if (!localReady) markLocalReady();
    } catch (error) {
      if (current()) {
        trace('connectFailed', { error: `${error?.name ?? 'Error'}:${error?.message ?? ''}`.slice(0, 160) });
        await clear(); if (run === generation) notify('error', { code: 'MEDIA_CONNECT_FAILED', fatal: true });
      }
      else await next.disconnect();
    }
  }
  return { execute, pip, async startAudio() { await room?.startAudio(); }, room: () => room };
}

if (document.documentElement.dataset.native === 'true') {
  const bridge = createNativeEventBridge();
  const engine = createMediaEngine(bridge.emit, document.getElementById('media'));
  window.nuwaxVideoPiP = engine.pip;
  window.nuwaxVoipMedia = { execute: raw => {
    const command = JSON.parse(raw);
    return engine.execute(command).catch(() => bridge.emit({ type: 'error', callId: command.callId, code: 'MEDIA_COMMAND_FAILED', fatal: false }));
  } };
  bridge.emit({ type: 'webReady' });
}
