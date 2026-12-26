#!/usr/bin/env bash
# 本地离线自定义基座 · 统一环境变量
#
# 用法：
#   source scripts/local-base-env.sh
#
# 仓外统一目录（默认基于 $HOME，可覆盖）：
#   NUWAX_OFFLINE_SDK_HOME = $HOME/workspace/nuwax-mobile-offline-sdk
#     ├── sdk/{ios,android,harmony}/<ver>/
#     ├── work/{ios,android,harmony}/
#     └── archives/*.zip
#
# 进 Git 的只有 nuwax-mobile 内脚本/文档；SDK 与工作副本不进业务仓。
# 兼容旧变量：UNIAPPX_SDK_ROOT / ANDROID_ESP_WORK / IOS_ESP_BUILD_ROOT 等仍可手动覆盖。

_NUWAX_LB_ENV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
_NUWAX_REPO_ROOT="$(cd "$_NUWAX_LB_ENV_DIR/.." && pwd)"
# 三端签名材料固定使用项目内 local-signing/；旧 .local-signing/ 仅作兼容链接。
if [[ -z "${NUWAX_SIGNING_HOME:-}" ]]; then
  if [[ -d "$_NUWAX_REPO_ROOT/local-signing" ]]; then
    export NUWAX_SIGNING_HOME="$_NUWAX_REPO_ROOT/local-signing"
  elif [[ -d "$_NUWAX_REPO_ROOT/.local-signing" ]]; then
    export NUWAX_SIGNING_HOME="$_NUWAX_REPO_ROOT/.local-signing"
  else
    export NUWAX_SIGNING_HOME="$_NUWAX_REPO_ROOT/local-signing"
  fi
fi

_nuwax_is_deprecated_signing_path() {
  case "${1:-}" in
    *"/workspace/nuwax-signing"|*"/workspace/nuwax-signing/"*|*"workspace/nuwax-signing-hm"|*"workspace/nuwax-signing-hm/"*) return 0 ;;
    *) return 1 ;;
  esac
}

_nuwax_bind_project_signing_paths() {
  if _nuwax_is_deprecated_signing_path "${NUWAX_SIGNING_HOME:-}"; then
    export NUWAX_SIGNING_HOME="$_NUWAX_REPO_ROOT/local-signing"
  fi
  if [[ -z "${ANDROID_RELEASE_STORE_FILE:-}" ]] || _nuwax_is_deprecated_signing_path "${ANDROID_RELEASE_STORE_FILE:-}"; then
    export ANDROID_RELEASE_STORE_FILE="$NUWAX_SIGNING_HOME/android/nuwax-release.jks"
  fi
  if [[ -z "${IOS_PROVISIONING_PROFILE_PATH:-}" ]] || _nuwax_is_deprecated_signing_path "${IOS_PROVISIONING_PROFILE_PATH:-}"; then
    export IOS_PROVISIONING_PROFILE_PATH="$NUWAX_SIGNING_HOME/ios-app/NuwaxAppProfile.mobileprovision"
  fi
  if [[ -z "${NUWAX_HARMONY_SIGNING_DIR:-}" ]] || _nuwax_is_deprecated_signing_path "${NUWAX_HARMONY_SIGNING_DIR:-}"; then
    NUWAX_HARMONY_SIGNING_DIR="$NUWAX_SIGNING_HOME/harmony-app"
  fi
}

_nuwax_load_local_secrets() {
  local signing_env="${NUWAX_SIGNING_ENV:-$_NUWAX_LB_ENV_DIR/local-secrets.env}"
  if [[ -f "$_NUWAX_LB_ENV_DIR/local-secrets.env" ]]; then
    source "$_NUWAX_LB_ENV_DIR/local-secrets.env"
  elif [[ -n "${NUWAX_SIGNING_ENV:-}" && -f "$signing_env" ]]; then
    source "$signing_env"
  elif [[ -f "$NUWAX_SIGNING_HOME/local-secrets.env" ]]; then
    source "$NUWAX_SIGNING_HOME/local-secrets.env"
  fi
  _nuwax_bind_project_signing_paths
}

if [[ "${BASH_SOURCE[0]}" == "$0" && "${1:-}" == "--harmony-signing" ]]; then
  _nuwax_load_local_secrets || exit 1
  # 项目内 local-signing/harmony-app 可在没有单独环境文件时直接使用。
  NUWAX_HARMONY_SIGNING_DIR="${NUWAX_HARMONY_SIGNING_DIR:-$NUWAX_SIGNING_HOME/harmony-app}"
  NUWAX_HARMONY_KEYSTORE="${NUWAX_HARMONY_KEYSTORE:-nuwax-signing-harmony.p12}"
  NUWAX_HARMONY_KEY_ALIAS="${NUWAX_HARMONY_KEY_ALIAS:-nuwax-harmony}"
  NUWAX_HARMONY_SIGN_ALG="${NUWAX_HARMONY_SIGN_ALG:-SHA256withECDSA}"
  NUWAX_HARMONY_DEBUG_CERT="${NUWAX_HARMONY_DEBUG_CERT:-nuwax-signing-harmony-debug.cer}"
  NUWAX_HARMONY_DEBUG_PROFILE="${NUWAX_HARMONY_DEBUG_PROFILE:-nuwax-signing-harmony-debug.p7b}"
  NUWAX_HARMONY_RELEASE_CERT="${NUWAX_HARMONY_RELEASE_CERT:-nuwax-signing-harmony.cer}"
  NUWAX_HARMONY_RELEASE_PROFILE="${NUWAX_HARMONY_RELEASE_PROFILE:-nuwax-signing-harmonyRelease.p7b}"
  HBUILDERX_HOME="${HBUILDERX_HOME:-/Applications/HBuilderX.app/Contents/HBuilderX}"
  DEVECO_HOME="${DEVECO_HOME:-/Applications/DevEco-Studio.app/Contents}"
  export HBUILDERX_HOME DEVECO_HOME
  export NUWAX_HARMONY_SIGNING_DIR NUWAX_HARMONY_KEYSTORE NUWAX_HARMONY_KEY_ALIAS NUWAX_HARMONY_SIGN_ALG
  export NUWAX_HARMONY_DEBUG_CERT NUWAX_HARMONY_DEBUG_PROFILE NUWAX_HARMONY_RELEASE_CERT NUWAX_HARMONY_RELEASE_PROFILE
  export NUWAX_HARMONY_STORE_PASSWORD NUWAX_HARMONY_KEY_PASSWORD
  export NUWAX_HARMONY_DIST_PATH_DEV NUWAX_HARMONY_DIST_PATH_BUILD
  shift
  exec "${NUWAX_HARMONY_SIGNING_NODE:-node}" "$_NUWAX_LB_ENV_DIR/configure-harmony-signing.mjs" "$@"
fi

_nuwax_profile=""
if [[ -f "$_NUWAX_REPO_ROOT/custom-base.lock.json" && -f "$_NUWAX_LB_ENV_DIR/resolve-package-profile.mjs" ]]; then
  _nuwax_profile="$(node "$_NUWAX_LB_ENV_DIR/resolve-package-profile.mjs" sdk "${NUWAX_HX_VERSION:-}")" || return 1
fi
IFS=$'\t' read -r _nuwax_sdk_version _nuwax_sdk_home <<< "$_nuwax_profile"
export NUWAX_HX_VERSION="${NUWAX_HX_VERSION:-${_nuwax_sdk_version:-5.34}}"
export NUWAX_WORKSPACE_ROOT="${NUWAX_WORKSPACE_ROOT:-$HOME/workspace}"
export NUWAX_OFFLINE_SDK_HOME="${NUWAX_OFFLINE_SDK_HOME:-${_nuwax_sdk_home:-$NUWAX_WORKSPACE_ROOT/nuwax-mobile-offline-sdk}}"
unset _nuwax_profile _nuwax_sdk_version _nuwax_sdk_home
export NUWAX_SDK_ROOT="${NUWAX_SDK_ROOT:-$NUWAX_OFFLINE_SDK_HOME/sdk}"
export NUWAX_LOCAL_BASE_ROOT="${NUWAX_LOCAL_BASE_ROOT:-$NUWAX_OFFLINE_SDK_HOME/work}"
export NUWAX_SDK_ARCHIVES="${NUWAX_SDK_ARCHIVES:-$NUWAX_OFFLINE_SDK_HOME/archives}"
export NUWAX_MAIN_ROOT="${NUWAX_MAIN_ROOT:-$_NUWAX_REPO_ROOT}"
export NUWAX_BUNDLE_ID="${NUWAX_BUNDLE_ID:-com.nuwax.app}"
export NUWAX_APPID="${NUWAX_APPID:-__UNI__8BF05E4}"

# 本机敏感配置（gitignore）：AppKey 与各平台签名。
_nuwax_load_local_secrets
unset -f _nuwax_load_local_secrets
unset -f _nuwax_bind_project_signing_paths
unset -f _nuwax_is_deprecated_signing_path

# ---------- iOS ----------
export UNIAPPX_SDK_ROOT="${UNIAPPX_SDK_ROOT:-$NUWAX_SDK_ROOT/ios/${NUWAX_HX_VERSION}/UniAppX-iOS@${NUWAX_HX_VERSION}}"
export IOS_ESP_BUILD_ROOT="${IOS_ESP_BUILD_ROOT:-$NUWAX_LOCAL_BASE_ROOT/ios}"
export IOS_ESP_OUT="${IOS_ESP_OUT:-$IOS_ESP_BUILD_ROOT/out}"
export IOS_ESP_FRAMEWORKS_DIR="${IOS_ESP_FRAMEWORKS_DIR:-$IOS_ESP_BUILD_ROOT/official/build/frameworks-iphoneos}"

# ---------- Android ----------
# build 号（14915/14987…）随 HX 版本变；glob 匹配 sdk/ 下实际目录，避免硬编码 14915。
if [[ -z "${UNIAPPX_ANDROID_SDK_ROOT:-}" ]]; then
  _NUWAX_ANDROID_SDK=""
  for _d in "$NUWAX_SDK_ROOT"/android/"${NUWAX_HX_VERSION}"/Android-uni-app-x-SDK@*-"${NUWAX_HX_VERSION}"; do
    if [[ -d "$_d/uniappxnativepackage" ]]; then
      _NUWAX_ANDROID_SDK="$_d"; break
    fi
  done
  [[ -n "$_NUWAX_ANDROID_SDK" ]] && export UNIAPPX_ANDROID_SDK_ROOT="$_NUWAX_ANDROID_SDK"
  unset _d _NUWAX_ANDROID_SDK
fi
export ANDROID_ESP_WORK="${ANDROID_ESP_WORK:-$NUWAX_LOCAL_BASE_ROOT/android}"
# 按版本选 work 工程，避免多 checkout 共享符号链接互相污染。
# NUWAX_HX_VERSION 默认取 custom-base.lock.json 的 sdkVersion（当前 5.34）；换其他版本时显式 export 覆盖。
# glob 匹配 build 号（14915/14987…），匹配不到则回退旧的 project 符号链接。
if [[ -z "${ANDROID_ESP_PROJECT:-}" ]]; then
  _NUWAX_PROJ_MATCH=""
  for _d in "$NUWAX_LOCAL_BASE_ROOT"/android/Android-uni-app-x-SDK@*-"${NUWAX_HX_VERSION}"; do
    if [[ -d "$_d/uniappxnativepackage" ]]; then
      _NUWAX_PROJ_MATCH="$_d/uniappxnativepackage"
      break
    fi
  done
  if [[ -n "$_NUWAX_PROJ_MATCH" ]]; then
    export ANDROID_ESP_PROJECT="$_NUWAX_PROJ_MATCH"
  else
    export ANDROID_ESP_PROJECT="$ANDROID_ESP_WORK/project"
  fi
  unset _d _NUWAX_PROJ_MATCH
fi
export ANDROID_BUNDLE_ID="${ANDROID_BUNDLE_ID:-$NUWAX_BUNDLE_ID}"
export APPID="${APPID:-$NUWAX_APPID}"
export ANDROID_COMPILE_SDK="${ANDROID_COMPILE_SDK:-36}"
export ANDROID_TARGET_SDK="${ANDROID_TARGET_SDK:-36}"

# ---------- Harmony（预留）----------
export UNIAPPX_HARMONY_SDK_ROOT="${UNIAPPX_HARMONY_SDK_ROOT:-$NUWAX_SDK_ROOT/harmony/${NUWAX_HX_VERSION}}"
export HARMONY_ESP_WORK="${HARMONY_ESP_WORK:-$NUWAX_LOCAL_BASE_ROOT/harmony}"

export DCLOUD_APPKEY="${DCLOUD_APPKEY:-}"

# 未拉取离线 SDK 时给一行提示（不中断 source）。拉取：make sdk-fetch
if [[ ! -d "$NUWAX_OFFLINE_SDK_HOME/sdk" && ! -d "$NUWAX_OFFLINE_SDK_HOME/archives" ]]; then
  echo "[local-base-env] 未找到离线 SDK：$NUWAX_OFFLINE_SDK_HOME 下缺 sdk/ 与 archives/。运行 make sdk-fetch 拉取。" >&2
fi

if [[ "${NUWAX_LOCAL_BASE_ENV_VERBOSE:-0}" == "1" ]]; then
  echo "NUWAX_HX_VERSION=$NUWAX_HX_VERSION"
  echo "NUWAX_OFFLINE_SDK_HOME=$NUWAX_OFFLINE_SDK_HOME"
  echo "NUWAX_MAIN_ROOT=$NUWAX_MAIN_ROOT"
  echo "UNIAPPX_SDK_ROOT=$UNIAPPX_SDK_ROOT"
  echo "IOS_ESP_BUILD_ROOT=$IOS_ESP_BUILD_ROOT"
  echo "UNIAPPX_ANDROID_SDK_ROOT=$UNIAPPX_ANDROID_SDK_ROOT"
  echo "ANDROID_ESP_WORK=$ANDROID_ESP_WORK"
  echo "HARMONY_ESP_WORK=$HARMONY_ESP_WORK"
fi
