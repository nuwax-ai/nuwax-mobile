import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rtcSourceHash, verifyRtcLibrary } from './rtc-integrity.mjs';

const libraryPath = 'native-libs/harmony/arm64-v8a/libnuwax_harmony_rtc.so';
const lockPath = 'harmony-rtc.lock.json';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export async function checkRepositoryRtc(root) {
  const lock = JSON.parse(await readFile(resolve(root, lockPath), 'utf8'));
  const path = resolve(root, libraryPath);
  await verifyRtcLibrary(root, path);
  const bytes = await readFile(path);
  if (bytes.length !== lock.bytes) throw new Error('[meeting] RTC 库字节数与锁文件不一致。');
  validateBinary(bytes);
  return lock;
}

function validateBinary(bytes) {
  if (bytes.length < 64 || !bytes.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) ||
      bytes[4] !== 2 || bytes[5] !== 1 || bytes.readUInt16LE(16) !== 3 || bytes.readUInt16LE(18) !== 183) {
    throw new Error('[meeting] RTC 库必须是 AArch64 ELF64 动态库。');
  }
  for (const symbol of ['NwRemotePresenceContractV1', 'NwStartScreen', 'NwScreenStatus', 'NwStopScreen']) {
    if (!bytes.includes(Buffer.from(symbol))) throw new Error(`[meeting] RTC 库缺少接口 ${symbol}。`);
  }
}

export async function syncRepositoryRtc(root, version, library) {
  if (!/^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/.test(version) || version.includes('..')) {
    throw new Error('[meeting] 请提供有效的新 RTC 版本号。');
  }
  const source = resolve(root, library);
  const manifest = JSON.parse(await readFile(source + '.build.json', 'utf8'));
  const bytes = await readFile(source);
  const sourceSha256 = await rtcSourceHash(root);
  if (manifest.sourceSha256 !== sourceSha256 || manifest.sha256 !== hash(bytes)) {
    throw new Error('[meeting] 本地构建清单与源码或库不一致，请重新构建。');
  }
  validateBinary(bytes);
  const lockFile = resolve(root, lockPath);
  const previous = JSON.parse(await readFile(lockFile, 'utf8'));
  if (version === previous.version && (previous.sha256 !== manifest.sha256 || previous.sourceSha256 !== sourceSha256)) {
    throw new Error('[meeting] RTC 内容已变化，请使用新版本号，禁止复用已锁定版本。');
  }
  const lock = { ...previous, version, sha256: manifest.sha256, bytes: bytes.length,
    os: 'openharmony', arch: 'arm64', sourceSha256,
    note: 'RTC 库由源码构建并同步；真机验收状态以交付记录为准。' };
  const target = resolve(root, libraryPath);
  await mkdir(dirname(target), { recursive: true });
  const suffix = `.tmp-${randomUUID()}`;
  const stagedLibrary = target + suffix;
  const stagedLock = lockFile + suffix;
  try {
    await writeFile(stagedLibrary, bytes);
    await writeFile(stagedLock, JSON.stringify(lock, null, 2) + '\n');
    await rename(stagedLibrary, target);
    await rename(stagedLock, lockFile);
  } finally {
    await rm(stagedLibrary, { force: true });
    await rm(stagedLock, { force: true });
  }
  return checkRepositoryRtc(root);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'check' && args.length === 0) {
      const lock = await checkRepositoryRtc(root);
      console.log(`[meeting] RTC 仓库库与锁校验通过：${lock.version} ${lock.sha256}`);
    } else if (command === 'sync' && args.length === 1) {
      const library = process.env.NUWAX_HARMONY_RTC_BUILD_OUTPUT || 'out/harmony-native-audio-rtc/development/libnuwax_harmony_rtc.so';
      const lock = await syncRepositoryRtc(root, args[0], library);
      console.log(`[meeting] 已同步 RTC ${lock.version}；请检查 diff、真机验收后发布并提交。`);
    } else {
      throw new Error('用法：sync-library.mjs check | sync <新版本号>');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
