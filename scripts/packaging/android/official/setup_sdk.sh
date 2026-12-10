#!/usr/bin/env bash
# 阶段 A：校验 / 引导指定 HBuilderX 版本的 UniAppX Android 离线 SDK 工作副本
# （蒸汽模式对 SDK/HX 版本的要求见 docs/vapor/vapor-tech-debt.md）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WT_ROOT="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
# shellcheck source=../../../local-base-env.sh
source "$SCRIPT_DIR/../../../local-base-env.sh"

SDK_BUILD="${ANDROID_SDK_BUILD:-}"
if [[ -z "$SDK_BUILD" ]]; then
  case "$NUWAX_HX_VERSION" in
    5.15) SDK_BUILD="14915" ;;
    5.23) SDK_BUILD="14987" ;;
    5.24) SDK_BUILD="15006" ;;
    5.34) SDK_BUILD="15179" ;;
  esac
fi
[[ -n "$SDK_BUILD" || -n "${UNIAPPX_ANDROID_SDK_ROOT:-}" ]] || {
  echo "✗ 未知 HBuilderX ${NUWAX_HX_VERSION} 对应的 Android SDK 构建号。" >&2
  echo "  请设置 ANDROID_SDK_BUILD 或 UNIAPPX_ANDROID_SDK_ROOT。" >&2
  exit 1
}
UNIAPPX_ANDROID_SDK_ROOT="${UNIAPPX_ANDROID_SDK_ROOT:-$NUWAX_SDK_ROOT/android/${NUWAX_HX_VERSION}/Android-uni-app-x-SDK@${SDK_BUILD}-${NUWAX_HX_VERSION}}"
ANDROID_ESP_WORK="${ANDROID_ESP_WORK}"
SDK_ZIP="${ANDROID_SDK_ZIP:-$NUWAX_SDK_ARCHIVES/UniAppX-Android-${NUWAX_HX_VERSION}.zip}"
SDK_URL="${ANDROID_SDK_URL:-https://web-ext-storage.dcloud.net.cn/uni-app-x/sdk/Android/Android-uni-app-x-SDK@${SDK_BUILD}-${NUWAX_HX_VERSION}.zip}"

download_sdk() {
  if [[ -d "$UNIAPPX_ANDROID_SDK_ROOT/uniappxnativepackage" ]]; then
    echo "✓ SDK 已存在: $UNIAPPX_ANDROID_SDK_ROOT"
    return 0
  fi
  mkdir -p "$(dirname "$SDK_ZIP")"
  if [[ ! -f "$SDK_ZIP" ]]; then
    echo "下载 Android SDK ${NUWAX_HX_VERSION} ..."
    curl -L --fail --progress-bar -o "$SDK_ZIP" "$SDK_URL"
  fi
  local dest
  dest="$(dirname "$UNIAPPX_ANDROID_SDK_ROOT")"
  mkdir -p "$dest"
  unzip -q -o "$SDK_ZIP" -d "$dest"
  echo "✓ 解压到 $dest"
}

bootstrap_work() {
  mkdir -p "$ANDROID_ESP_WORK"
  local sdk_dir_name target
  sdk_dir_name="$(basename "$UNIAPPX_ANDROID_SDK_ROOT")"
  [[ "$sdk_dir_name" == Android-uni-app-x-SDK@*-"$NUWAX_HX_VERSION" ]] || {
    echo "✗ Android SDK 目录版本与 NUWAX_HX_VERSION=${NUWAX_HX_VERSION} 不一致: $sdk_dir_name" >&2
    exit 1
  }
  target="$ANDROID_ESP_WORK/$sdk_dir_name"
  if [[ ! -d "$target/uniappxnativepackage" ]] || [[ "${FORCE_BOOTSTRAP:-0}" == "1" ]]; then
    echo "同步工作副本 → $target"
    rm -rf "$target"
    rsync -a --exclude '__MACOSX' --exclude '.DS_Store' --exclude '*/build/' \
      "$UNIAPPX_ANDROID_SDK_ROOT/" "$target/"
  fi
  ln -sfn "$target" "$ANDROID_ESP_WORK/sdk-root"
  rm -rf "$ANDROID_ESP_WORK/project"   # 清掉可能残留的真目录/旧链接，确保 project 是干净符号链接
  ln -sfn "$target/uniappxnativepackage" "$ANDROID_ESP_WORK/project"
  echo "✓ ANDROID_ESP_WORK=$ANDROID_ESP_WORK"
  echo "  project=$ANDROID_ESP_WORK/project"
}

download_sdk
bootstrap_work

# 基本校验
PROJ="$ANDROID_ESP_WORK/project"
test -f "$PROJ/settings.gradle"
test -f "$ANDROID_ESP_WORK/sdk-root/plugins/uts-kotlin-gradle-plugin-0.0.1.jar"
test -d "$ANDROID_ESP_WORK/sdk-root/SDK/libs"

# shellcheck source=../ensure_env.sh
source "$SCRIPT_DIR/../ensure_env.sh"
ensure_gradle_wrapper_jar "$PROJ"
write_local_properties "$PROJ"

echo "✓ 官方示例工程与 uts-kotlin 插件就绪"
echo "下一步: python3 $WT_ROOT/scripts/packaging/android/configure_app.py"
echo "        python3 $WT_ROOT/scripts/packaging/android/inject_all_uts_modules.py"
