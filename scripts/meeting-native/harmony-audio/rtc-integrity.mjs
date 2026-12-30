import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const sourceFiles = [
  'scripts/voip-native/harmony-voice-qa/build-library.sh',
  'scripts/voip-native/harmony-voice-qa/transport/go.mod',
  'scripts/voip-native/harmony-voice-qa/transport/go.sum',
  'scripts/voip-native/harmony-voice-qa/transport/napi.c',
  'scripts/voip-native/harmony-voice-qa/transport/rtc.go',
  'scripts/voip-native/harmony-voice-qa/transport/screen_capture.c',
  'scripts/voip-native/harmony-voice-qa/transport/screen_share.go',
];

export async function rtcSourceHash(root) {
  const hash = createHash('sha256');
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
