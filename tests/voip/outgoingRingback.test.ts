import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

  it('releases the player on error and on the safety deadline', () => {
    startOutgoingRingback('call-1');
    const first = fixture.players[0];
    first.errorHandler();
    expect(first.destroy).toHaveBeenCalledOnce();
    startOutgoingRingback('call-2');
    const second = fixture.players[1];
    vi.advanceTimersByTime(95000);
    expect(second.stop).toHaveBeenCalledOnce();
    expect(second.destroy).toHaveBeenCalledOnce();
  });
});
