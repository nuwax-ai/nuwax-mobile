#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/../../.." && pwd)"

# 单聊 QA 与正式会议共用同一个经过验证的 Pion/LiveKit N-API 传输实现；正式会议的
# ArkTS 生命周期、构建注入和失败回滚位于本目录，不再依赖 QA 页面或测试域名。
library="${NUWAX_HARMONY_RTC_BUILD_OUTPUT:-$repo_root/out/harmony-native-audio-rtc/development/libnuwax_harmony_rtc.so}"
NUWAX_HARMONY_RTC_BUILD_OUTPUT="$library" "$repo_root/scripts/voip-native/harmony-voice-qa/build-library.sh"
node --input-type=module - "$repo_root" "$library" <<'JS'
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = process.argv[2];
const { rtcSourceHash } = await import(pathToFileURL(resolve(root, 'scripts/meeting-native/harmony-audio/rtc-integrity.mjs')).href);
const library = resolve(root, process.argv[3]);
const bytes = await readFile(library);
await writeFile(library + '.build.json', JSON.stringify({
  sourceSha256: await rtcSourceHash(root),
  sha256: createHash('sha256').update(bytes).digest('hex'),
}, null, 2) + '\n');
JS
