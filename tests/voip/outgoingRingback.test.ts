import { beforeEach, describe, expect, it, vi } from 'vitest';

const audio = vi.hoisted(() => ({ play: vi.fn(), stop: vi.fn(), loop: false, autoplay: true, src: '' }));
vi.stubGlobal('uni', { createInnerAudioContext: vi.fn(() => audio), vibrateShort: vi.fn() });

import { startOutgoingRingback, stopOutgoingRingback } from '../../features/voip/outgoingRingback.uts';

beforeEach(() => {
  stopOutgoingRingback();
  audio.play.mockClear();
  audio.stop.mockClear();
});

describe('outgoing ringback', () => {
  it('loops the dedicated tone without restarting it for repeated updates or vibrating', () => {
    startOutgoingRingback('call-1');
    startOutgoingRingback('call-1');
    expect(audio.src).toBe('/static/ringtones/ringback.m4a');
    expect(audio.loop).toBe(true);
    expect(audio.play).toHaveBeenCalledOnce();
    expect(uni.vibrateShort).not.toHaveBeenCalled();
  });

  it('stops the previous call and can resume after being stopped', () => {
    startOutgoingRingback('call-1');
    startOutgoingRingback('call-2');
    expect(audio.stop).toHaveBeenCalledOnce();
    stopOutgoingRingback();
    stopOutgoingRingback();
    expect(audio.stop).toHaveBeenCalledTimes(2);
    startOutgoingRingback('call-2');
    expect(audio.play).toHaveBeenCalledTimes(3);
  });
});
