#!/usr/bin/env bash
# 完整 Nuwax App iOS 本地包：独立安装包或 HX 基座。不安装、不上传。
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$repo_root"
if [[ -z "${NUWAX_SIGNING_HOME:-}" && -d "$repo_root/local-signing" ]]; then
  export NUWAX_SIGNING_HOME="$repo_root/local-signing"
elif [[ -z "${NUWAX_SIGNING_HOME:-}" && -d "$repo_root/.local-signing" ]]; then
  export NUWAX_SIGNING_HOME="$repo_root/.local-signing"
else
  export NUWAX_SIGNING_HOME="${NUWAX_SIGNING_HOME:-$repo_root/local-signing}"
fi
if [[ -z "${NUWAX_SIGNING_ENV:-}" && -f "$repo_root/scripts/local-secrets.env" ]]; then
  NUWAX_SIGNING_ENV="$repo_root/scripts/local-secrets.env"
fi
NUWAX_SIGNING_ENV="${NUWAX_SIGNING_ENV:-$repo_root/scripts/local-secrets.env}"
if [[ -f "$NUWAX_SIGNING_ENV" ]]; then
  set -a
  source "$NUWAX_SIGNING_ENV"
  set +a
fi
# 性能包只更改编译配置，开发签名、APNs 和扩展描述文件仍按开发环境校验。
performance="${NUWAX_IOS_PERF:-0}"
configuration=Debug
code_sign_identity="Apple Development"
if [[ "$performance" == 1 ]]; then
  if [[ "${NUWAX_IOS_FORMAL:-0}" == 1 || "${NUWAX_IOS_HX_DEV_NATIVE:-0}" == 1 || -n "${NUWAX_IOS_QA_PROJECT:-}" ]]; then
    echo "性能包不能混用正式分发、调试基座或 QA 工程。" >&2
    exit 1
  fi
  configuration=Release
  export NUWAX_IOS_STANDALONE=1
fi
if [[ "${NUWAX_IOS_FORMAL:-0}" == 1 ]]; then
  [[ -z "${NUWAX_IOS_QA_PROJECT:-}" ]] || { echo '正式包不能使用 QA 源码副本' >&2; exit 1; }
  signing_home="${NUWAX_SIGNING_HOME:-$repo_root/local-signing}"
  export IOS_PROVISIONING_PROFILE_PATH="${NUWAX_IOS_DISTRIBUTION_PROFILE:-$signing_home/ios-app/NuwaxAppProfileDistribution.mobileprovision}"
  export IOS_PROVISIONING_PROFILE_UUID
  IOS_PROVISIONING_PROFILE_UUID="$(security cms -D -i "$IOS_PROVISIONING_PROFILE_PATH" | plutil -extract UUID raw -)"
  export NUWAX_IOS_BROADCAST_APPEX="${NUWAX_IOS_DISTRIBUTION_BROADCAST_APPEX:-$signing_home/ios-app/AppStore/MeetingBroadcast.appex}"
  export NUWAX_IOS_STANDALONE=1
  configuration=Release
  code_sign_identity="${NUWAX_IOS_DISTRIBUTION_IDENTITY:-Apple Distribution}"
  if [[ -n "${NUWAX_IOS_DISTRIBUTION_IDENTITY:-}" ]]; then
    unset IOS_WIDGET_PROVISIONING_PROFILE_UUID
    export IOS_WIDGET_PROVISIONING_PROFILE_PATH="$signing_home/ios-app/NuwaxVoiceNoteWidgetDistribution.mobileprovision"
  fi
fi
# 录音 Live Activity 的 Widget Extension 是独立 App ID，需要自己的描述文件。
# 只给路径时自动解析 UUID，和上面 App 描述文件的处理方式一致。
if [[ -z "${IOS_WIDGET_PROVISIONING_PROFILE_UUID:-}" && -n "${IOS_WIDGET_PROVISIONING_PROFILE_PATH:-}" ]]; then
  [[ -f "$IOS_WIDGET_PROVISIONING_PROFILE_PATH" ]] || { echo "找不到 Live Activity 扩展描述文件：$IOS_WIDGET_PROVISIONING_PROFILE_PATH" >&2; exit 1; }
  IOS_WIDGET_PROVISIONING_PROFILE_UUID="$(security cms -D -i "$IOS_WIDGET_PROVISIONING_PROFILE_PATH" | plutil -extract UUID raw -)"
  export IOS_WIDGET_PROVISIONING_PROFILE_UUID
fi
if [[ -n "${IOS_WIDGET_PROVISIONING_PROFILE_UUID:-}" ]]; then
  export IOS_WIDGET_PROVISIONING_PROFILE_UUID
fi
: "${DCLOUD_APPKEY:?Configure DCLOUD_APPKEY in the local signing environment}"
: "${IOS_DEVELOPMENT_TEAM:?Configure IOS_DEVELOPMENT_TEAM in the local signing environment}"
: "${IOS_PROVISIONING_PROFILE_UUID:?Configure IOS_PROVISIONING_PROFILE_UUID in the local signing environment}"
# NUWAX_IOS_VOIP_PUSH_PROVIDER 是改名前的旧名，保留为兼容别名；两个都设时以新名为准。
export NUWAX_IOS_PUSH_PROVIDER="${NUWAX_IOS_PUSH_PROVIDER:-${NUWAX_IOS_VOIP_PUSH_PROVIDER:-unipush}}"
if [[ "$NUWAX_IOS_PUSH_PROVIDER" == unipush ]]; then
  : "${NUWAX_IOS_UNIPUSH_CLIENT_IPA:?Set NUWAX_IOS_UNIPUSH_CLIENT_IPA to a trusted base for com.nuwax.app}"
fi
resources="${NUWAX_IOS_QA_PROJECT:-$repo_root}/unpackage/resources/app-ios"
sdk_version="$(python3 scripts/packaging/check_sdk.py --resources "$resources" --print-version)"
if [[ -z "${UNIAPPX_SDK_ROOT:-}" ]]; then
  bash scripts/packaging/ios/fetch-ios-sdk.sh
  export UNIAPPX_SDK_ROOT="$repo_root/out/ios-sdk/UniAppX-iOS@$sdk_version"
fi
python3 scripts/packaging/check_sdk.py --ios-sdk "$UNIAPPX_SDK_ROOT"
if [[ "${NUWAX_IOS_FORMAL:-0}" == 1 ]]; then
  python3 scripts/ios-share/prepare_local.py --mode distribution
elif [[ -n "${NUWAX_IOS_QA_PROJECT:-}" || "${NUWAX_IOS_STANDALONE:-0}" == 1 ]]; then
  python3 scripts/ios-share/prepare_local.py --mode development
fi
export NUWAX_IOS_FULL_APP_HOST=1
host_dir="$repo_root/out/ios-host"
if [[ "${NUWAX_IOS_FORMAL:-0}" == 1 ]]; then
  host_dir="$repo_root/out/ios-host-production"
elif [[ "$performance" == 1 ]]; then
  host_dir="$repo_root/out/ios-host-perf"
elif [[ -n "${NUWAX_IOS_QA_PROJECT:-}" || "${NUWAX_IOS_STANDALONE:-0}" == 1 ]]; then
  host_dir="$repo_root/out/ios-host-tester"
fi
python3 scripts/packaging/ios/prepare-ios.py
# -allowProvisioningUpdates：Live Activity 的 Widget Extension 是新 App ID，没配
# IOS_WIDGET_PROVISIONING_PROFILE_UUID 时走自动签名，交给 Xcode 创建/更新描述文件。
xcodebuild -workspace "$host_dir/NuwaxApp.xcworkspace" -scheme UniAppX -configuration "$configuration" -destination 'generic/platform=iOS' -derivedDataPath "$host_dir-derived" -allowProvisioningUpdates "CODE_SIGN_IDENTITY=$code_sign_identity" build
host_app="$host_dir-derived/Build/Products/$configuration-iphoneos/UniAppX.app"
if [[ "${NUWAX_IOS_FORMAL:-0}" == 1 ]]; then
  export NUWAX_IOS_SHARE_APPEX="${NUWAX_IOS_SHARE_APPEX:-$repo_root/out/ios-share-build/build/Release-iphoneos/NuwaxShare.appex}"
  python3 scripts/packaging/ios/embed-ios-broadcast.py "$host_app"
  python3 scripts/packaging/ios/embed-ios-share.py "$host_app"
  python3 scripts/packaging/ios/ios_push_config.py "$host_app"
elif [[ -n "${NUWAX_IOS_QA_PROJECT:-}" || "${NUWAX_IOS_STANDALONE:-0}" == 1 ]]; then
  share_dir="$repo_root/out/ios-share-build"
  [[ "$performance" != 1 ]] || share_dir="$repo_root/out/ios-share-perf"
  export NUWAX_IOS_SHARE_APPEX="${NUWAX_IOS_SHARE_APPEX:-$share_dir/build/$configuration-iphoneos/NuwaxShare.appex}"
  python3 scripts/packaging/ios/embed-ios-broadcast.py "$host_app"
  python3 scripts/packaging/ios/embed-ios-share.py "$host_app"
  python3 scripts/packaging/ios/verify-ios-tester.py
else
  if [[ -n "${NUWAX_IOS_SHARE_APPEX:-}" || -d "$repo_root/out/ios-share-build/build/Debug-iphoneos/NuwaxShare.appex" || -d "$repo_root/uni_modules/nuwax-share-target/utssdk/app-ios/Plugins/NuwaxShare.appex" || -d "${NUWAX_SIGNING_HOME:-$repo_root/local-signing}/ios-app/NuwaxShare.appex" ]]; then
    python3 scripts/packaging/ios/embed-ios-share.py "$host_app"
  fi
  codesign --verify --deep --strict "$host_app"
  python3 scripts/packaging/ios/ios_push_config.py "$host_app"
fi
package_dir="$repo_root/out/ios-packages"
if [[ "$performance" == 1 || "${NUWAX_IOS_FORMAL:-0}" == 1 ]]; then
  package_dir="${NUWAX_IOS_PERF_OUTPUT_DIR:-$package_dir}"
fi
mkdir -p "$package_dir"
stage_dir="$(mktemp -d "$package_dir/.ios-package.XXXXXXXX")"
trap 'rm -rf "$stage_dir"' EXIT
mkdir "$stage_dir/Payload"
cp -R "$host_app" "$stage_dir/Payload/UniAppX.app"
package_prefix="iOS_debug"
if [[ "${NUWAX_IOS_FORMAL:-0}" == 1 ]]; then
  package_prefix="Nuwax-iOS-AppStore"
elif [[ "$performance" == 1 ]]; then
  package_prefix="Nuwax-iOS-Perf"
elif [[ -n "${NUWAX_IOS_QA_PROJECT:-}" || "${NUWAX_IOS_STANDALONE:-0}" == 1 ]]; then
  package_prefix="Nuwax-iOS-Test"
fi
ipa_name="$package_prefix-$(date +%Y%m%d-%H%M%S).ipa"
(cd "$stage_dir" && zip -qry "$ipa_name" Payload)
python3 scripts/packaging/check_sdk.py "$stage_dir/$ipa_name"
python3 "$repo_root/scripts/verify-im-location-resources.py" "$stage_dir/$ipa_name"
if [[ -n "${NUWAX_IOS_QA_PROJECT:-}" || "${NUWAX_IOS_STANDALONE:-0}" == 1 ]]; then
  python3 scripts/ios-broadcast/check_package.py --ipa "$stage_dir/$ipa_name"
fi
mv "$stage_dir/$ipa_name" "$package_dir/$ipa_name"
if [[ "${NUWAX_IOS_FORMAL:-0}" == 1 ]]; then
  ln -sfn "$ipa_name" "$package_dir/Nuwax-iOS-AppStore-latest.ipa"
elif [[ -n "${NUWAX_IOS_QA_PROJECT:-}" || "${NUWAX_IOS_STANDALONE:-0}" == 1 ]]; then
  if [[ -n "${NUWAX_IOS_QA_PROJECT:-}" ]]; then
    cp "$NUWAX_IOS_QA_PROJECT/nuwax-local-qa.json" "$package_dir/$ipa_name.json"
  fi
  ln -sfn "$ipa_name" "$package_dir/$package_prefix-latest.ipa"
else
  mkdir -p "$repo_root/unpackage/debug"
  ln -sfn "$ipa_name" "$package_dir/iOS_debug-latest.ipa"
  cp "$package_dir/$ipa_name" "$repo_root/unpackage/debug/iOS_debug.ipa"
fi
shasum -a 256 "$package_dir/$ipa_name" > "$package_dir/$ipa_name.sha256"
echo "Signed full Nuwax App: $package_dir/$ipa_name (not installed or uploaded)"
if [[ "${NUWAX_OUT_SKIP_AUTO_CLEAN:-0}" != 1 && -f "$repo_root/scripts/clean-out.mjs" ]] && command -v node >/dev/null 2>&1; then
  node "$repo_root/scripts/clean-out.mjs" --auto --quiet || true
fi
