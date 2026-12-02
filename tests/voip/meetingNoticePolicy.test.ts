import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('meeting VoIP notice policy', () => {
  const source = readFileSync(new URL('../../utils/imNoticeBar.uts', import.meta.url), 'utf8');

  it('suppresses ordinary 1:1 call banners on all three App platforms', () => {
    expect(source).toMatch(
      /#ifdef APP-ANDROID \|\| APP-IOS \|\| APP-HARMONY[\s\S]*?if \(readStr\(obj, "msgType"\) == "voip"\) return;\s*\/\/ #endif/,
    );
  });

  it('suppresses only the ordinary top banner for VoIP invitations during a meeting', () => {
    expect(source).toMatch(
      /readStr\(obj,\s*["']msgType["']\)\s*==\s*["']voip["']\s*&&\s*meetingMediaActiveRoom\(\)\.length\s*>\s*0/,
    );
  });

  it('keeps the filter in the notice layer instead of changing message or call handling', () => {
    expect(source).toContain('function handleNoticeMessage(payload: any): void');
    expect(source).toContain('eventBus.on(`${EVENT_TYPE.ImMessageReceived}`');
    expect(source).not.toMatch(/hideImNoticeBar\(\);\s*return;\s*\/\/ 通话邀请本身/);
  });
});
