import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadUtsClass } from '../im/runtimeHarness';
import { CallStateStore } from '../../features/voip/callState.uts';

const fixture = vi.hoisted(() => ({ players: [] as any[] }));
vi.stubGlobal('uni', {
  createInnerAudioContext: vi.fn(() => {
    const audio: any = { play: vi.fn(), stop: vi.fn(), destroy: vi.fn(), loop: false, autoplay: true, src: '' };
    audio.onPlay = (handler: () => void) => { audio.playHandler = handler; };
    audio.onError = (handler: () => void) => { audio.errorHandler = handler; };
    fixture.players.push(audio);
    return audio;
  }),
  vibrateShort: vi.fn(),
});

import { startOutgoingRingback, stopOutgoingRingback } from '../../features/voip/outgoingRingback.uts';

beforeEach(() => {
  vi.useFakeTimers();
  stopOutgoingRingback();
  fixture.players.length = 0;
});
afterEach(() => { stopOutgoingRingback(); vi.useRealTimers(); });

describe('outgoing ringback', () => {
  it.each(['APP-IOS', 'APP-ANDROID', 'APP-HARMONY'])(
    '%s keeps the shared audio player out of an outgoing native call', (platform) => {
      const commands: any[] = [];
      const sync = loadUtsClass('features/voip/callManager.uts', `(state, pending, hidden) => {
        userId = 'alice'; nativeScope = 'session';
        store.current = { callId: 'dial', state, callerId: userId, mediaType: 'audio', expiresAt: Date.now() + 60000 };
        store.mediaConnected = true;
        voipAudioRoute.value = 'earpiece';
        voipAudioRoutePending.value = pending;
        syncOutgoingRingback(hidden);
      }`, {
        ref: (value: unknown) => ({ value }), CallStateStore, startOutgoingRingback, stopOutgoingRingback,
        executeVoip: (raw: string) => commands.push(JSON.parse(raw)),
      }, platform);
      sync('ringing', true, false);
      sync('ringing', false, false);
      sync('ringing', false, true);
      sync('active', false, false);
      expect(fixture.players).toHaveLength(0);
      // Harmony owns ringback in its call Ability, independently of App.onHide.
      expect(commands).toEqual(platform === 'APP-HARMONY' ? [] : [false, true, false, false].map(enabled => ({
        op: 'ringback', scope: 'session', callId: 'dial', enabled,
      })));
    },
  );

  it('loops the product ringtone without restarting on repeated updates or vibrating', () => {
    startOutgoingRingback('call-1');
    startOutgoingRingback('call-1');
    const audio = fixture.players[0];
    expect(fixture.players).toHaveLength(1);
    expect(audio.src).toBe('/static/ringtones/ringtone.m4a');
    expect(audio.loop).toBe(true);
    expect(audio.play).toHaveBeenCalledOnce();
    expect(uni.vibrateShort).not.toHaveBeenCalled();
  });

  it('releases a stopped player and stops a delayed play without affecting the next call', () => {
    startOutgoingRingback('call-1');
    const old = fixture.players[0];
    stopOutgoingRingback();
    expect(old.stop).toHaveBeenCalledOnce();
    expect(old.destroy).toHaveBeenCalledOnce();
    startOutgoingRingback('call-2');
    const current = fixture.players[1];
    old.playHandler();
    expect(old.stop).toHaveBeenCalledTimes(2);
    expect(current.stop).not.toHaveBeenCalled();
    current.playHandler();
    expect(current.stop).not.toHaveBeenCalled();
  });

});
