#!/usr/bin/env bash
# macOS 上以替身回放前后台事件，验证复位的范围和次数。实际 UIKit 的复位效果需要真机验证。
set -euo pipefail
cd "$(dirname "$0")/../../.."
src=uni_modules/nuwax-ios-gestures/utssdk/app-ios/NuwaxGestureResume.swift
fixtures=tests/ios/gesture-resume
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
xcrun swiftc -emit-library -emit-module -module-name UIKit "$fixtures/UIKit.swift" \
  -emit-module-path "$work/UIKit.swiftmodule" -o "$work/libUIKit.dylib"
xcrun swiftc -I "$work" -L "$work" -lUIKit -Xlinker -rpath -Xlinker "$work" \
  -module-name DCloudUniappRuntime "$src" "$fixtures/main.swift" -o "$work/check"
"$work/check"
