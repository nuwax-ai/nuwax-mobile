import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const page = readFileSync(
  new URL('../../subpackages/pages/im-meeting/im-meeting-room.uvue', import.meta.url),
  'utf8',
);

/** 从某个顶层函数的声明截到下一个顶层函数声明为止。 */
function functionSource(name: string): string {
  const start = page.indexOf(`function ${name}(`);
  const end = page.slice(start + 1).search(/\n {2}(?:async )?function /);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(0);
  return page.slice(start, start + 1 + end);
}

describe('meeting mute controls', () => {
  it('uses one PC-aligned microphone action in the participant sheet', () => {
    expect(page).toContain('@click="handleParticipantMicAction(tile)"');
    expect(page).toContain(':src="participantMicActionIcon(tile)"');
    expect(page).not.toContain('participantMicActionText');
    expect(page).not.toContain('@click="handleToggleSpeak(tile)"');
  });

  it('switches to publish permissions during mute-all and for agent seats', () => {
    const source = functionSource('handleParticipantMicAction');
    expect(source).toContain('roomMuteAll.value || tile.isAgent');
    expect(source).toContain('void handleToggleSpeak(tile);');
    expect(source).toContain('void handleMuteTile(tile);');
  });

  it('matches PC permission updates and then clears track mute when allowing speech', () => {
    const source = functionSource('handleToggleSpeak');
    expect(source).toContain('const allowed = !tile.canPublish;');
    expect(source).toContain('if (allowed) sources.push("microphone");');
    expect(source).toContain('if (tile.isAgent) body["canPublish"] = allowed;');
    expect(source).toContain('body["canPublishSources"] = sources;');
    expect(source).toContain('apiImMeetingMuteParticipant(roomRaw.value, target, false)');
  });

  it('refreshes participant permissions immediately after toggling mute-all', () => {
    const source = functionSource('handleToggleRoomMuteAll');
    expect(source).toContain('roomMuteAll.value = next;');
    expect(source).toContain('await loadParticipants();');
    expect(source.indexOf('roomMuteAll.value = next;')).toBeLessThan(
      source.indexOf('await loadParticipants();'),
    );
  });
});
