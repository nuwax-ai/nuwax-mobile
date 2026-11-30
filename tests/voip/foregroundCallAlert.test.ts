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
  startMeetingForegroundCallAlert,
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
  it('does not replay the same invitation when the banner remounts on another page', () => {
    startMeetingForegroundCallAlert('invite-1');
    startMeetingForegroundCallAlert('invite-1');

    expect(player.play).toHaveBeenCalledOnce();
  });

  it('plays a newer invitation after it replaces the previous one', () => {
    startMeetingForegroundCallAlert('invite-1');
    startMeetingForegroundCallAlert('invite-2');

    expect(player.play).toHaveBeenCalledTimes(2);
  });

  it('stops a meeting-owned loop synchronously', () => {
    startForegroundCallAlert('meeting-banner-page');
    player.stop.mockClear();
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
