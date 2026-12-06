#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SMALL_SOURCE="$ROOT/scripts/assets/android-push-small.svg"
LARGE_SOURCE="$ROOT/static/app-icon/launcher-xxxhdpi.png"
RES_ROOT="$ROOT/nativeResources/android/res"

if ! command -v sips >/dev/null 2>&1; then
  echo "sips is required to generate Android notification icons" >&2
  exit 1
fi

render_small() {
  local density="$1"
  local size="$2"
  local output_dir="$RES_ROOT/drawable-$density"
  mkdir -p "$output_dir"
  sips -s format png -z "$size" "$size" "$SMALL_SOURCE" \
    --out "$output_dir/push_small.png" >/dev/null
  echo "generated drawable-$density/push_small.png (${size}x${size})"
}

render_large() {
  local density="$1"
  local size="$2"
  local output_dir="$RES_ROOT/drawable-$density"
  mkdir -p "$output_dir"
  sips -s format png -z "$size" "$size" "$LARGE_SOURCE" \
    --out "$output_dir/push.png" >/dev/null
  echo "generated drawable-$density/push.png (${size}x${size})"
}

render_small ldpi 18
render_small mdpi 24
render_small hdpi 36
render_small xhdpi 48
render_small xxhdpi 72
render_small xxxhdpi 96

render_large ldpi 48
render_large mdpi 64
render_large hdpi 96
render_large xhdpi 128
render_large xxhdpi 192
