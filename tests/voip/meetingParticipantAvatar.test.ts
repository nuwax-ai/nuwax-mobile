import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const page = readFileSync(
  new URL('../../subpackages/pages/im-meeting/im-meeting-room.uvue', import.meta.url),
  'utf8',
);

describe('meeting participant avatars', () => {
  it('declares the unmount guard before asynchronous avatar helpers for Android UTS', () => {
    expect(page.indexOf('let pageUnmounted = false;')).toBeLessThan(
      page.indexOf('function applyResolvedParticipantAvatar'),
    );
  });

  it('prefers the participant snapshot before local contact fallbacks', () => {
    const start = page.indexOf('async function loadParticipants(): Promise<void>');
    const end = page.indexOf('function startPeoplePoll(): void', start);
    const source = page.slice(start, end);

    expect(source).toContain('let participantAvatar = readStr(obj, "avatar").trim();');
    expect(source).toContain('const attributeAvatar = readStr(attributes, "avatar").trim();');
    expect(source).toContain('if (attributeAvatar.length > 0) participantAvatar = attributeAvatar;');
    expect(source).toContain('let avatarRaw = participantAvatar;');
    expect(source.indexOf('let avatarRaw = participantAvatar;')).toBeLessThan(
      source.indexOf('const fromMap = avatarByUser.get(uid);'),
    );
  });

  it('resolves protected avatars on mobile platforms and ignores stale image errors', () => {
    expect(page).toContain('resolveImAvatarDisplay(raw, 96)');
    expect(page).toContain('resolveHarmonyMeetingAvatarData(raw)');
    expect(page).toContain('applyResolvedParticipantAvatar(key, raw, resolved);');
    expect(page).toContain('@error="handleTileAvatarError(tile, tile.avatar)"');
    expect(page).toContain('current.avatar == failedAvatar');
  });
});
