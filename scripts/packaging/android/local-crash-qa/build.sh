#!/usr/bin/env bash
# Build from HBuilderX's local Android business appResource export into a fresh SDK work area.
set -euo pipefail
qa_dir="$(cd "$(dirname "$0")" && pwd)"
host_scripts="$(dirname "$qa_dir")"
export APP_RESOURCES_DIR="${1:?Supply the HBuilderX Android appResource directory}"
out="${2:?Supply the artifact directory}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
export ANDROID_ESP_WORK="$(mktemp -d "$out/native-XXXXXXXX")"
export ANDROID_ESP_PROJECT="$ANDROID_ESP_WORK/project"
export NUWAX_HX_VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["uni-app-x"]["compilerVersion"])' "$APP_RESOURCES_DIR/__UNI__8BF05E4/www/manifest.json")"
source "$host_scripts/../../local-base-env.sh"
source "$host_scripts/ensure_env.sh"
# The workstation signing environment can override defaults on load.
export ANDROID_BUNDLE_ID=com.nuwax.qa.localcrash APP_NAME='Nuwax 业务验证'
export ENABLE_HX_DEBUG=0 ANDROID_SIGNING_MODE=debug ANDROID_BUILD_TYPE=release
bash "$host_scripts/official/setup_sdk.sh"
bash "$host_scripts/sync_local_pack_resources.sh"
python3 "$host_scripts/configure_app.py"
python3 "$host_scripts/../../voip-native/device/configure-android.py"
python3 "$qa_dir/configure.py" "$ANDROID_ESP_PROJECT"
(cd "$ANDROID_ESP_PROJECT" && ./gradlew :app:assembleRelease --offline)
apk="$ANDROID_ESP_PROJECT/app/build/outputs/apk/release/app-release.apk"
verifier="$(find "$ANDROID_HOME/build-tools" -name apksigner | sort | tail -1)"
expected="$(keytool -exportcert -keystore "$HOME/.android/debug.keystore" -storepass android -alias androiddebugkey | shasum -a 256 | awk '{print $1}')"
[[ "$("$verifier" verify --print-certs "$apk" | awk '/Signer #1 certificate SHA-256 digest:/ {print $NF}')" == "$expected" ]]
cp "$apk" "$out/Nuwax-Android-LocalCrash-QA.apk"
