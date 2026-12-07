import { describe, expect, it } from 'vitest';
import { parseMeetingLiveActivityLink } from '../../utils/meeting/liveActivityLink.uts';

describe('meeting Live Activity link', () => {
  const id = 'mc-' + 'a1'.repeat(16);
  it('accepts only an opaque meeting invitation produced by the widget', () => {
    expect(parseMeetingLiveActivityLink(`nuwax://activity?kind=meeting&id=${id}`)).toBe(id);
  });

  it('rejects other routes, extra fields, encoded IDs and malformed invitation IDs', () => {
    for (const raw of [
      `https://activity?kind=meeting&id=${id}`,
      `nuwax://activity?kind=call&id=${id}`,
      `nuwax://activity?kind=meeting&id=${id}&room=secret`,
      `nuwax://activity?kind=meeting&id=${id}#fragment`,
      `nuwax://activity?kind=meeting&id=mc-%61${'a'.repeat(31)}`,
      'nuwax://activity?kind=meeting&id=mc-invalid',
    ]) expect(parseMeetingLiveActivityLink(raw)).toBe('');
  });
});
