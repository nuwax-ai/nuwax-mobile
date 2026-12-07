#!/usr/bin/env bash
# 完整 Nuwax App iOS 本地包：独立安装包或 HX 基座。不安装、不上传。
set -euo pipefail
VOIP_REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$VOIP_REPO_ROOT"
NUWAX_SIGNING_ENV="${NUWAX_SIGNING_ENV:-${NUWAX_SIGNING_HOME:-$HOME/workspace/nuwax-signing}/local-secrets.env}"
if [[ -f "$NUWAX_SIGNING_ENV" ]]; then
  set -a
  source "$NUWAX_SIGNING_ENV"
  set +a
fi
VOIP_CONFIGURATION=Debug
VOIP_CODE_SIGN_IDENTITY="Apple Development"
if [[ "${NUWAX_IOS_FORMAL:-0}" == 1 ]]; then
  [[ -z "${NUWAX_IOS_QA_PROJECT:-}" ]] || { echo '正式包不能使用 QA 源码副本' >&2; exit 1; }
  VOIP_SIGNING_HOME="${NUWAX_SIGNING_HOME:-$HOME/workspace/nuwax-signing}"
  export IOS_PROVISIONING_PROFILE_PATH="${NUWAX_IOS_DISTRIBUTION_PROFILE:-$VOIP_SIGNING_HOME/ios-app/NuwaxAppProfileDistribution.mobileprovision}"
  export IOS_PROVISIONING_PROFILE_UUID
  IOS_PROVISIONING_PROFILE_UUID="$(security cms -D -i "$IOS_PROVISIONING_PROFILE_PATH" | plutil -extract UUID raw -)"
  export NUWAX_IOS_BROADCAST_APPEX="${NUWAX_IOS_DISTRIBUTION_BROADCAST_APPEX:-$VOIP_SIGNING_HOME/ios-app/AppStore/MeetingBroadcast.appex}"
  export NUWAX_IOS_STANDALONE=1
  VOIP_CONFIGURATION=Release
  VOIP_CODE_SIGN_IDENTITY="Apple Distribution"
fi
: "${DCLOUD_APPKEY:?Configure DCLOUD_APPKEY in the local signing environment}"
: "${IOS_DEVELOPMENT_TEAM:?Configure IOS_DEVELOPMENT_TEAM in the local signing environment}"
: "${IOS_PROVISIONING_PROFILE_UUID:?Configure IOS_PROVISIONING_PROFILE_UUID in the local signing environment}"
export NUWAX_IOS_VOIP_PUSH_PROVIDER="${NUWAX_IOS_VOIP_PUSH_PROVIDER:-unipush}"
if [[ "$NUWAX_IOS_VOIP_PUSH_PROVIDER" == unipush ]]; then
  : "${NUWAX_IOS_UNIPUSH_CLIENT_IPA:?Set NUWAX_IOS_UNIPUSH_CLIENT_IPA to a trusted base for com.nuwax.app}"
fi
if [[ -z "${UNIAPPX_SDK_ROOT:-}" ]]; then
  bash scripts/voip-native/device/fetch-ios-sdk.sh
  export UNIAPPX_SDK_ROOT="$VOIP_REPO_ROOT/out/voip-native-work/ios-sdk/UniAppX-iOS@5.34"
fi
export NUWAX_VOIP_BUSINESS_HOST=1
VOIP_BUILD_DIR="$VOIP_REPO_ROOT/out/voip-business-ios"
if [[ "${NUWAX_IOS_FORMAL:-0}" == 1 ]]; then
  VOIP_BUILD_DIR="$VOIP_REPO_ROOT/out/voip-business-production-ios"
elif [[ -n "${NUWAX_IOS_QA_PROJECT:-}" || "${NUWAX_IOS_STANDALONE:-0}" == 1 ]]; then
  VOIP_BUILD_DIR="$VOIP_REPO_ROOT/out/voip-business-qa-ios"
fi
python3 scripts/voip-native/device/prepare-ios.py
xcodebuild -workspace "$VOIP_BUILD_DIR/VoipBusiness.xcworkspace" -scheme UniAppX -configuration "$VOIP_CONFIGURATION" -destination 'generic/platform=iOS' -derivedDataPath "$VOIP_BUILD_DIR-derived" "CODE_SIGN_IDENTITY=$VOIP_CODE_SIGN_IDENTITY" build
VOIP_APP="$VOIP_BUILD_DIR-derived/Build/Products/$VOIP_CONFIGURATION-iphoneos/UniAppX.app"
if [[ "${NUWAX_IOS_FORMAL:-0}" == 1 ]]; then
  python3 scripts/voip-native/device/embed-ios-broadcast.py "$VOIP_APP"
  python3 scripts/voip-native/device/ios_push_config.py "$VOIP_APP"
elif [[ -n "${NUWAX_IOS_QA_PROJECT:-}" || "${NUWAX_IOS_STANDALONE:-0}" == 1 ]]; then
  python3 scripts/voip-native/device/embed-ios-broadcast.py "$VOIP_APP"
  if [[ -n "${NUWAX_IOS_ACTIVITY_TEST_APPEX:-}" ]]; then
    python3 scripts/ios-live-activity/embed_test.py "$VOIP_APP" "$NUWAX_IOS_ACTIVITY_TEST_APPEX" "${NUWAX_IOS_ACTIVITY_TEST_DEVICE:?Set the test iPhone UDID}"
  fi
  python3 scripts/voip-native/verify-business-qa-ios.py
else
  codesign --verify --deep --strict "$VOIP_APP"
  python3 scripts/voip-native/device/ios_push_config.py "$VOIP_APP"
fi
VOIP_OUT="$VOIP_REPO_ROOT/out/voip-business-packages"
mkdir -p "$VOIP_OUT"
VOIP_STAGE="$(mktemp -d "$VOIP_OUT/.ios-package.XXXXXXXX")"
trap 'rm -rf "$VOIP_STAGE"' EXIT
mkdir "$VOIP_STAGE/Payload"
cp -R "$VOIP_APP" "$VOIP_STAGE/Payload/UniAppX.app"
VOIP_PACKAGE_PREFIX="iOS_debug"
if [[ "${NUWAX_IOS_FORMAL:-0}" == 1 ]]; then
  VOIP_PACKAGE_PREFIX="Nuwax-iOS-AppStore"
elif [[ -n "${NUWAX_IOS_QA_PROJECT:-}" || "${NUWAX_IOS_STANDALONE:-0}" == 1 ]]; then
  VOIP_PACKAGE_PREFIX="Nuwax-iOS-Test"
fi
VOIP_IPA="$VOIP_PACKAGE_PREFIX-$(date +%Y%m%d-%H%M%S).ipa"
(cd "$VOIP_STAGE" && zip -qry "$VOIP_IPA" Payload)
if [[ -n "${NUWAX_IOS_QA_PROJECT:-}" || "${NUWAX_IOS_STANDALONE:-0}" == 1 ]]; then
  python3 scripts/ios-broadcast/check_package.py --ipa "$VOIP_STAGE/$VOIP_IPA"
  if [[ -n "${NUWAX_IOS_ACTIVITY_TEST_APPEX:-}" ]]; then python3 scripts/ios-live-activity/check_package.py "$VOIP_STAGE/$VOIP_IPA"; fi
fi
mv "$VOIP_STAGE/$VOIP_IPA" "$VOIP_OUT/$VOIP_IPA"
if [[ "${NUWAX_IOS_FORMAL:-0}" == 1 ]]; then
  ln -sfn "$VOIP_IPA" "$VOIP_OUT/Nuwax-iOS-AppStore-latest.ipa"
elif [[ -n "${NUWAX_IOS_QA_PROJECT:-}" || "${NUWAX_IOS_STANDALONE:-0}" == 1 ]]; then
  if [[ -n "${NUWAX_IOS_QA_PROJECT:-}" ]]; then
    cp "$NUWAX_IOS_QA_PROJECT/nuwax-local-qa.json" "$VOIP_OUT/$VOIP_IPA.json"
  fi
  ln -sfn "$VOIP_IPA" "$VOIP_OUT/Nuwax-iOS-Test-latest.ipa"
else
  mkdir -p "$VOIP_REPO_ROOT/unpackage/debug"
  ln -sfn "$VOIP_IPA" "$VOIP_OUT/iOS_debug-latest.ipa"
  cp "$VOIP_OUT/$VOIP_IPA" "$VOIP_REPO_ROOT/unpackage/debug/iOS_debug.ipa"
fi
shasum -a 256 "$VOIP_OUT/$VOIP_IPA" > "$VOIP_OUT/$VOIP_IPA.sha256"
echo "Signed full Nuwax App: $VOIP_OUT/$VOIP_IPA (not installed or uploaded)"
