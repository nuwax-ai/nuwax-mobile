#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
if [[ $# != 1 || ! "$1" =~ ^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$ || "$1" == *..* ]]; then
  echo '用法：pnpm meeting:harmony:audio:refresh <新版本号>' >&2
  exit 1
fi
node - "$root/harmony-rtc.lock.json" "$1" <<'JS'
const lock = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'));
if (lock.version === process.argv[3]) throw new Error('[meeting] 请使用新的 RTC 版本号。');
JS
bash "$root/scripts/meeting-native/harmony-audio/build-library.sh"
node "$root/scripts/meeting-native/harmony-audio/sync-library.mjs" sync "$1"
node "$root/scripts/meeting-native/harmony-audio/sync-library.mjs" check
