import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { rtcSourceHash } from '../../scripts/meeting-native/harmony-audio/rtc-integrity.mjs';
import { checkRepositoryRtc, syncRepositoryRtc } from '../../scripts/meeting-native/harmony-audio/sync-library.mjs';

const dirs: string[] = [];
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
function library() {
  const data = Buffer.alloc(256);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]).copy(data);
  data.writeUInt16LE(3, 16);
  data.writeUInt16LE(183, 18);
  data.write('NwRemotePresenceContractV1 NwStartScreen NwScreenStatus NwStopScreen', 64);
  return data;
}
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'nuwax-rtc-sync-'));
  dirs.push(root);
  mkdirSync(join(root, 'scripts/voip-native'), { recursive: true });
  cpSync('scripts/voip-native/harmony-voice-qa', join(root, 'scripts/voip-native/harmony-voice-qa'), { recursive: true });
  const bytes = library();
  const sourceSha256 = await rtcSourceHash(root);
  writeFileSync(join(root, 'harmony-rtc.lock.json'), JSON.stringify({ version: '1.0.1', sha256: 'old', sourceSha256: 'old' }));
  writeFileSync(join(root, 'candidate.so'), bytes);
  writeFileSync(join(root, 'candidate.so.build.json'), JSON.stringify({ sourceSha256, sha256: digest(bytes) }));
  return { root, bytes };
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('Harmony RTC repository synchronization', () => {
  it('synchronizes the candidate and detects a modified library or lock size', async () => {
    const { root, bytes } = await fixture();
    const lock = await syncRepositoryRtc(root, '1.0.2', 'candidate.so');
    expect(lock.version).toBe('1.0.2');
    expect(lock.bytes).toBe(bytes.length);
    expect(await checkRepositoryRtc(root)).toMatchObject({ sha256: digest(bytes) });
    const file = join(root, 'native-libs/harmony/arm64-v8a/libnuwax_harmony_rtc.so');
    writeFileSync(file, Buffer.concat([bytes, Buffer.from('changed')]));
    await expect(checkRepositoryRtc(root)).rejects.toThrow('鸿蒙 RTC 库与锁文件不一致');
    writeFileSync(file, bytes);
    writeFileSync(join(root, 'harmony-rtc.lock.json'), JSON.stringify({ ...lock, bytes: bytes.length + 1 }));
    await expect(checkRepositoryRtc(root)).rejects.toThrow('字节数');
  });

  it('rejects stale builds, invalid architectures and reused versions without changing the lock', async () => {
    const { root, bytes } = await fixture();
    const original = readFileSync(join(root, 'harmony-rtc.lock.json'), 'utf8');
    writeFileSync(join(root, 'scripts/voip-native/harmony-voice-qa/transport/rtc.go'), 'changed');
    await expect(syncRepositoryRtc(root, '1.0.2', 'candidate.so')).rejects.toThrow('构建清单');
    expect(readFileSync(join(root, 'harmony-rtc.lock.json'), 'utf8')).toBe(original);
    const sourceSha256 = await rtcSourceHash(root);
    bytes.writeUInt16LE(62, 18);
    writeFileSync(join(root, 'candidate.so'), bytes);
    writeFileSync(join(root, 'candidate.so.build.json'), JSON.stringify({ sourceSha256, sha256: digest(bytes) }));
    await expect(syncRepositoryRtc(root, '1.0.2', 'candidate.so')).rejects.toThrow('AArch64');
    bytes.writeUInt16LE(183, 18);
    writeFileSync(join(root, 'candidate.so'), bytes);
    writeFileSync(join(root, 'candidate.so.build.json'), JSON.stringify({ sourceSha256, sha256: digest(bytes) }));
    await expect(syncRepositoryRtc(root, '1.0.1', 'candidate.so')).rejects.toThrow('禁止复用');
    expect(readFileSync(join(root, 'harmony-rtc.lock.json'), 'utf8')).toBe(original);
  });

  it('includes newly added native source files in the source fingerprint', async () => {
    const { root } = await fixture();
    writeFileSync(join(root, 'scripts/voip-native/harmony-voice-qa/transport/extra.c'), 'int added;');
    await expect(syncRepositoryRtc(root, '1.0.2', 'candidate.so')).rejects.toThrow('构建清单');
  });

  it('refuses to keep a build manifest if sources change during compilation', async () => {
    const { root } = await fixture();
    mkdirSync(join(root, 'scripts/meeting-native'), { recursive: true });
    cpSync('scripts/meeting-native/harmony-audio', join(root, 'scripts/meeting-native/harmony-audio'), { recursive: true });
    writeFileSync(join(root, 'scripts/voip-native/harmony-voice-qa/build-library.sh'),
      '#!/bin/sh\nprintf candidate > "$NUWAX_HARMONY_RTC_BUILD_OUTPUT"\nif [ "$MUTATE_RTC_TEST" = 1 ]; then printf changed >> "$(dirname "$0")/transport/rtc.go"; fi\n', { mode: 0o755 });
    const run = (mutate: string) => spawnSync('bash', ['scripts/meeting-native/harmony-audio/build-library.sh'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, NUWAX_HARMONY_RTC_BUILD_OUTPUT: join(root, 'candidate.so'), MUTATE_RTC_TEST: mutate },
    });
    expect(run('0').status).toBe(0);
    expect(JSON.parse(readFileSync(join(root, 'candidate.so.build.json'), 'utf8')).sha256)
      .toBe(digest(Buffer.from('candidate')));
    expect(run('1').stderr).toContain('编译期间源码发生变化');
    expect(() => readFileSync(join(root, 'candidate.so.build.json'))).toThrow();
  });

  it('refuses to overwrite a published version', async () => {
    const { root } = await fixture();
    await syncRepositoryRtc(root, '1.0.2', 'candidate.so');
    mkdirSync(join(root, 'scripts/meeting-native'), { recursive: true });
    cpSync('scripts/meeting-native/harmony-audio', join(root, 'scripts/meeting-native/harmony-audio'), { recursive: true });
    cpSync('scripts/publish-harmony-rtc-s3.sh', join(root, 'scripts/publish-harmony-rtc-s3.sh'));
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin/aws'), '#!/bin/sh\nif [ "$1" = s3api ]; then echo 1; exit 0; fi\necho unexpected-upload >&2; exit 1\n', { mode: 0o755 });
    const result = spawnSync('bash', ['scripts/publish-harmony-rtc-s3.sh', '--version', '1.0.2', '--no-promote'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}` },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('禁止覆盖');
    expect(result.stderr).not.toContain('unexpected-upload');
  });
});
