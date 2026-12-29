import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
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

function loadHarmonyAlert() {
  const raw = readFileSync(new URL('../../utils/im/foregroundCallAlert.uts', import.meta.url), 'utf8');
  const source = raw.replace(/^[ \t]*\/\/ #ifdef APP-ANDROID[\s\S]*?^[ \t]*\/\/ #endif/gm, '').replace(/^export /gm, '');
  const player = {
    play: vi.fn(),
    stop: vi.fn(),
    seek: vi.fn(),
    onCanplay: vi.fn<(callback: () => void) => void>(),
    onEnded: vi.fn<(callback: () => void) => void>(),
    paused: true,
    loop: false,
    autoplay: false,
    src: '',
  };
  const alert = runInNewContext(stripTypeScriptTypes(source) + '\n({ startMeetingForegroundCallAlert, stopMeetingForegroundCallAlert })', {
    uni: { createInnerAudioContext: () => player, vibrateShort: vi.fn() },
    setInterval: () => 1,
    clearInterval: vi.fn(),
  });
  alert.startMeetingForegroundCallAlert('invite-1');
  return { player, stop: alert.stopMeetingForegroundCallAlert };
}

describe('Harmony foreground ringtone', () => {
  it('restores looping when the ringtone source becomes playable', () => {
    const { player } = loadHarmonyAlert();
    player.loop = false;
    player.onCanplay.mock.calls[0][0]();

    expect(player.loop).toBe(true);
  });

  it('replays an ended Harmony ringtone only while the invitation is active', () => {
    const { player, stop } = loadHarmonyAlert();
    const onEnded = player.onEnded.mock.calls[0][0];
    onEnded();
    expect(player.play).toHaveBeenCalledTimes(2);

    stop();
    onEnded();
    expect(player.play).toHaveBeenCalledTimes(2);
  });
});
