#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/../../.." && pwd)"

# 单聊 QA 与正式会议共用同一个经过验证的 Pion/LiveKit N-API 传输实现；正式会议的
# ArkTS 生命周期、构建注入和失败回滚位于本目录，不再依赖 QA 页面或测试域名。
library="${NUWAX_HARMONY_RTC_BUILD_OUTPUT:-$repo_root/out/harmony-native-audio-rtc/development/libnuwax_harmony_rtc.so}"
library="$(node -e 'console.log(require("node:path").resolve(process.argv[1], process.argv[2]))' "$repo_root" "$library")"
node - "$repo_root" "$library" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const root = process.argv[2];
const canonical = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
if (canonical(process.argv[3]) === canonical(path.join(root, 'native-libs/harmony/arm64-v8a/libnuwax_harmony_rtc.so'))) {
  throw new Error('[meeting] 不允许直接覆盖仓库 RTC 库，请先生成候选库再运行同步命令。');
}
JS
node -e 'require("node:fs").rmSync(process.argv[1] + ".build.json", { force: true })' "$library"
source_before="$(node --input-type=module - "$repo_root" <<'JS'
import { pathToFileURL } from 'node:url';
const root = process.argv[2];
const { rtcSourceHash } = await import(pathToFileURL(`${root}/scripts/meeting-native/harmony-audio/rtc-integrity.mjs`).href);
console.log(await rtcSourceHash(root));
JS
)"
NUWAX_HARMONY_RTC_BUILD_OUTPUT="$library" "$repo_root/scripts/voip-native/harmony-voice-qa/build-library.sh"
node --input-type=module - "$repo_root" "$library" "$source_before" <<'JS'
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = process.argv[2];
const { rtcSourceHash } = await import(pathToFileURL(resolve(root, 'scripts/meeting-native/harmony-audio/rtc-integrity.mjs')).href);
const library = resolve(root, process.argv[3]);
const sourceSha256 = await rtcSourceHash(root);
if (sourceSha256 !== process.argv[4]) {
  throw new Error('[meeting] RTC 编译期间源码发生变化，已拒绝生成构建清单，请重新编译。');
}
const bytes = await readFile(library);
await writeFile(library + '.build.json', JSON.stringify({
  sourceSha256,
  sha256: createHash('sha256').update(bytes).digest('hex'),
}, null, 2) + '\n');
JS
