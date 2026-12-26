#!/usr/bin/env bash
# 本地独立安装 IPA：使用当前项目和当前环境配置；不安装、不上传。
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$repo_root"
if [[ -z "${NUWAX_SIGNING_HOME:-}" && -d "$repo_root/local-signing" ]]; then
  export NUWAX_SIGNING_HOME="$repo_root/local-signing"
elif [[ -z "${NUWAX_SIGNING_HOME:-}" && -d "$repo_root/.local-signing" ]]; then
  export NUWAX_SIGNING_HOME="$repo_root/.local-signing"
fi
if [[ -z "${NUWAX_SIGNING_ENV:-}" && -f "$repo_root/scripts/local-secrets.env" ]]; then
  export NUWAX_SIGNING_ENV="$repo_root/scripts/local-secrets.env"
fi
export NUWAX_SIGNING_ENV="${NUWAX_SIGNING_ENV:-${NUWAX_SIGNING_HOME:-$HOME/workspace/nuwax-signing}/local-secrets.env}"
if [[ ! -f "$NUWAX_SIGNING_ENV" && ( "$NUWAX_SIGNING_ENV" == "$repo_root/.local-signing/local-secrets.env" || "$NUWAX_SIGNING_ENV" == "$repo_root/local-signing/local-secrets.env" ) ]]; then
  export NUWAX_SIGNING_ENV="$HOME/workspace/nuwax-signing/local-secrets.env"
fi
export HX_CLI="${HX_CLI:-/Applications/HBuilderX.app/Contents/MacOS/cli}"
[[ -x "$HX_CLI" ]] || { echo 'Install HBuilderX 5.34 or set HX_CLI.' >&2; exit 1; }
if [[ -f "$NUWAX_SIGNING_ENV" ]]; then
  set -a
  source "$NUWAX_SIGNING_ENV"
  set +a
fi
share_mode=development
[[ "${NUWAX_IOS_FORMAL:-0}" != 1 ]] || share_mode=distribution
python3 scripts/ios-share/prepare_local.py --mode "$share_mode" --check
bash scripts/hx-cli.sh publish app-ios --type appResource --project "$repo_root"
test -f "$repo_root/unpackage/resources/app-ios/__UNI__8BF05E4/www/app-service.js"
unset NUWAX_IOS_QA_PROJECT
NUWAX_IOS_STANDALONE=1 bash scripts/packaging/ios/package-ios.sh
