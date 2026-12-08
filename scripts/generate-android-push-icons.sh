#!/usr/bin/env bash
set -euo pipefail

# 生成自定义基座使用的 UniPush 通知图标（DCloud 通道路径）。
#
# push_small：状态栏 / 通知卡左侧的小图标。这里刻意用「圆形透明底的彩色
#   女娲 Logo」而不是纯白 alpha 剪影：三星 One UI 等设备会原样显示彩色
#   小图标，纯白剪影会让状态栏只剩一个白点；原生 Android 会把彩色小图标
#   重新着色，圆形 alpha 着色后仍是一个白色圆球，不会变成实心方块。
#   球体先按 launcher 素材里的实际边界裁出再铺满画布，避免三星在通知卡
#   左侧的白圆底里出现一圈黑边、图标偏小。
# push：通知内容区右侧的大图。DCloud 会固定读取这个资源并设置 largeIcon，
#   缺少资源时会回落到 SDK 自带图标，因此保留同名透明资源来隐藏右侧 Logo。
#
# 源图（如需重做）：
#   scripts/assets/android-push-small.png —— 从 static/app-icon/launcher-xxxhdpi.png
#   的中心球体（约 22..174）裁出、放大铺满画布后做圆形 alpha 蒙版。
#   scripts/assets/android-push-empty.svg —— 透明大图占位

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SMALL_SOURCE="$ROOT/scripts/assets/android-push-small.png"
LARGE_SOURCE="$ROOT/scripts/assets/android-push-empty.svg"
RES_ROOT="$ROOT/nativeResources/android/res"

if ! command -v sips >/dev/null 2>&1; then
  echo "sips is required to generate Android notification icons" >&2
  exit 1
fi

render() {
  local resource_name="$1"
  local density="$2"
  local size="$3"
  local source="$4"
  local output_dir="$RES_ROOT/drawable-$density"
  mkdir -p "$output_dir"
  sips -s format png -z "$size" "$size" "$source" \
    --out "$output_dir/$resource_name.png" >/dev/null
  echo "generated drawable-$density/$resource_name.png (${size}x${size})"
}

# push_small：18 / 24 / 36 / 48 / 72 / 96
render push_small ldpi 18 "$SMALL_SOURCE"
render push_small mdpi 24 "$SMALL_SOURCE"
render push_small hdpi 36 "$SMALL_SOURCE"
render push_small xhdpi 48 "$SMALL_SOURCE"
render push_small xxhdpi 72 "$SMALL_SOURCE"
render push_small xxxhdpi 96 "$SMALL_SOURCE"

# push：透明占位，避免 DCloud 回落到 SDK 自带大图
render push ldpi 48 "$LARGE_SOURCE"
render push mdpi 64 "$LARGE_SOURCE"
render push hdpi 96 "$LARGE_SOURCE"
render push xhdpi 128 "$LARGE_SOURCE"
render push xxhdpi 192 "$LARGE_SOURCE"
