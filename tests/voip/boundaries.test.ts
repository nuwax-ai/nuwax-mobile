import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('VoIP feature integration boundary', () => {
  it('keeps host imports on the public lifecycle, audio and UI entries', () => {
    const allowed = new Set([
      '@/features/voip/integration',
      '@/features/voip/audioFocus',
      '@/features/voip/components/chat-actions.uvue',
      '@/features/voip/components/incoming-call-setup-hint.uvue',
      '@/features/voip/components/return-to-call.uvue',
    ]);
    const hosts = ['App.uvue'];
    for (const directory of ['pages', 'components', 'utils', 'hooks']) {
      for (const name of readdirSync(/* @test-inputs pages components utils hooks */ directory, { recursive: true })) {
        if (/\.(uts|uvue)$/.test(name)) hosts.push(`${directory}/${name}`);
      }
    }
    for (const path of hosts) {
      const source = readFileSync(/* @test-inputs App.uvue pages components utils hooks */ path, 'utf8');
      for (const match of source.matchAll(/from\s+["'](@\/features\/voip\/[^"']+)["']/g)) {
        expect(allowed.has(match[1]), `${path} imports private feature code ${match[1]}`).toBe(true);
      }
      expect(source, path).not.toMatch(/@\/utils\/voip\//);
    }
  });

  it('keeps registered routes as screen mounts and the main launch free of test routing', () => {
    for (const [route, screen] of [['voip-call', 'call'], ['voip-dev', 'development'], ['voip-history', 'history']]) {
      const page = readFileSync(
        /* @test-inputs subpackages/pages/voip-call subpackages/pages/voip-dev subpackages/pages/voip-history */
        `subpackages/pages/${route}/${route}.uvue`, 'utf8');
      expect(page).toContain(`@/features/voip/screens/${screen}.uvue`);
      expect(page).not.toMatch(/uni\.|onMounted|setInterval|callManager|servers\/voip/);
    }
    expect(readFileSync('pages/launch/launch.uvue', 'utf8')).not.toMatch(/voip/i);
  });

});
