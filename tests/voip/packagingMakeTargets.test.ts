import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

// `make -n` prints each recipe without running it, so an entry script that was
// moved or renamed without updating the Makefile fails here instead of mid-build.
it.each(['base-android', 'android-tester', 'android-release', 'base-ios-device', 'ios-tester', 'base-ios-simulator'])(
  'make -n %s names an entry script that exists',
  (target) => {
    const dryRun = execFileSync('make', ['-n', target], { cwd: resolve(import.meta.dirname, '../..'), encoding: 'utf8' });
    const entry = dryRun.match(/([^"\s]+\/scripts\/[^"\s]+\.(?:sh|py))/);
    expect(entry, `make -n ${target} did not name a script under scripts/`).not.toBeNull();
    expect(existsSync(entry![1]), `${target} → ${entry![1]}`).toBe(true);
  },
);
