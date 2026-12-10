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

import { startMeetingForegroundCallAlert, stopForegroundCallAlert } from '../../utils/im/foregroundCallAlert.uts';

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

});
