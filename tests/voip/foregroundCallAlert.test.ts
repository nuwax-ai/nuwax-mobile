import { beforeEach, describe, expect, it, vi } from 'vitest';

const player = vi.hoisted(() => ({
  play: vi.fn(),
  stop: vi.fn(),
  seek: vi.fn(),
  loop: false,
  autoplay: false,
  src: '',
}));

vi.stubGlobal('uni', {
  createInnerAudioContext: () => player,
  vibrateShort: vi.fn(),
});

import {
  startForegroundCallAlert,
  stopForegroundCallAlert,
  stopMeetingForegroundCallAlert,
} from '../../utils/im/foregroundCallAlert.uts';

beforeEach(() => {
  stopForegroundCallAlert();
  player.play.mockClear();
  player.stop.mockClear();
  player.seek.mockClear();
});

describe('meeting foreground ringtone cleanup', () => {
  it('stops a meeting-owned loop synchronously', () => {
    startForegroundCallAlert('meeting-banner-page');
    stopMeetingForegroundCallAlert();
    expect(player.stop).toHaveBeenCalledOnce();
  });

  it('does not stop a newer one-to-one call that took over the alert owner', () => {
    startForegroundCallAlert('meeting-banner-page');
    startForegroundCallAlert('voip-call-page');
    player.stop.mockClear();

    stopMeetingForegroundCallAlert();

    expect(player.stop).not.toHaveBeenCalled();
    stopForegroundCallAlert('voip-call-page');
  });
});
