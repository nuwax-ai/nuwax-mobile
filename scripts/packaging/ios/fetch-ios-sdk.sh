#!/usr/bin/env bash
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
sdk_dir="$repo_root/out/ios-sdk"
mkdir -p "$sdk_dir"
if [[ -d "$sdk_dir/UniAppX-iOS@5.34/SDK/Libs" ]]; then
  echo "iOS 5.34 SDK already present in isolated work directory"
  exit 0
fi
# Official VDOM SDK link pinned to the HBuilderX runtime version.
sdk_stage="$(mktemp -d "$sdk_dir/.sdk.XXXXXXXX")"
trap 'rm -rf "$sdk_stage"' EXIT
curl -fL --retry 2 --connect-timeout 15 -o "$sdk_stage/UniAppX-iOS-5.34.zip" 'https://web-ext-storage.dcloud.net.cn/uni-app-x/sdk/iOS/UniAppX-iOS%405.34.zip'
unzip -q "$sdk_stage/UniAppX-iOS-5.34.zip" -d "$sdk_stage"
[[ -d "$sdk_stage/UniAppX-iOS@5.34/SDK/Libs" ]]
mv -n "$sdk_stage/UniAppX-iOS@5.34" "$sdk_dir/"
[[ -d "$sdk_dir/UniAppX-iOS@5.34/SDK/Libs" ]]
