import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const transport = 'scripts/voip-native/harmony-voice-qa/transport';

export async function rtcSourceHash(root) {
  const hash = createHash('sha256');
  const entries = await readdir(resolve(root, transport), { withFileTypes: true });
  const sourceFiles = [
    'scripts/voip-native/harmony-voice-qa/build-library.sh',
    ...entries.filter(entry => entry.isFile() &&
      (/^go\.(mod|sum)$/.test(entry.name) || /\.(go|c|h|s|S|cc|cpp|cxx|f|F|f90|syso)$/.test(entry.name)))
      .map(entry => `${transport}/${entry.name}`).sort(),
  ];
  for (const path of sourceFiles) {
    hash.update(path + '\0');
    hash.update(await readFile(resolve(root, path)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export async function verifyRtcLibrary(root, library) {
  const lock = JSON.parse(await readFile(resolve(root, 'harmony-rtc.lock.json'), 'utf8'));
  await verifyRtcBuild(root, library, lock);
}

export async function verifyLocalRtcBuild(root, library) {
  const manifest = JSON.parse(await readFile(library + '.build.json', 'utf8'));
  await verifyRtcBuild(root, library, manifest);
}

async function verifyRtcBuild(root, library, lock) {
  const sourceHash = await rtcSourceHash(root);
  if (!lock.sourceSha256 || sourceHash !== lock.sourceSha256) {
    throw new Error('[meeting] 鸿蒙 RTC 源码与锁文件不一致，请重新构建、验证并更新 RTC 库和锁文件。');
  }
  const binary = await readFile(library);
  if (!binary.includes(Buffer.from('NwRemotePresenceContractV1'))) {
    throw new Error('[meeting] 鸿蒙 RTC 库版本过旧，缺少通话远端参与者状态；请更新 RTC 库后再打包。');
  }
  if (createHash('sha256').update(binary).digest('hex') !== lock.sha256) {
    throw new Error('[meeting] 鸿蒙 RTC 库与锁文件不一致，请按锁文件获取已验证的库后再打包。');
  }
}
