#!/usr/bin/env bash
# Android 性能包专用。直接运行 HBuilderX 随附的编译器，不注册项目、不启动 IDE。
set -euo pipefail
cd "$(dirname "$0")/../../.."
source scripts/packaging/android/ensure_env.sh

cli="${HX_CLI:-/Applications/HBuilderX.app/Contents/MacOS/cli}"
export HX_APP_ROOT="${HX_APP_ROOT:-${cli%/MacOS/cli}/HBuilderX}"
node_bin="${HX_NODE:-$HX_APP_ROOT/plugins/node/node}"
plugin="$HX_APP_ROOT/plugins/uniapp-cli-vite/node_modules/@dcloudio/vite-plugin-uni"
version="$("$node_bin" scripts/resolve-package-profile.mjs locked-sdk)"
compiler="$("$node_bin" -p 'require(process.argv[1])["uni-app"].compilerVersion' "$plugin/package.json")"
[[ "$compiler" == "$version" ]] || { echo "HBuilderX 编译器 $compiler 与分支 SDK $version 不一致" >&2; exit 1; }

"$node_bin" scripts/generate-app-privacy-policy.mjs
"$node_bin" scripts/prepare-voip-media.mjs
# vite.config.mjs 在编译前准备离线 H5，只执行一次。
work="$PWD/out/perf-packages/work/hx"
export UNI_INPUT_DIR="$PWD" UNI_OUTPUT_DIR="$work/dist/build/app-android"
export HX_Version="$version" APP_ROOT="$HX_APP_ROOT" USER_DATA_PATH="$work/user" HX_DEPENDENCIES_DIR="$work/deps"
export NODE_ENV=production RUN_BY_HBUILDERX=1 UNI_APP_X=true UNI_UTS_PLATFORM=app-android
export UNI_PLATFORM=app UNI_APP_PLATFORM=android UNI_APP_PRODUCTION_TYPE=LOCAL_PACKAGING
unset UNI_APP_PACK_TYPE UNI_COMPILE_TARGET
export GRADLE_JAVA_HOME="$JAVA_HOME" JDK_PATH="$ANDROID_HOME"
if [[ -z "${GRADLE_HOME:-}" ]]; then
  for gradle in "${GRADLE_USER_HOME:-$HOME/.gradle}"/wrapper/dists/gradle-8.14.3-bin/*/gradle-*/bin/gradle; do
    if [[ -x "$gradle" ]]; then export GRADLE_HOME="$gradle"; break; fi
  done
fi
mkdir -p "$USER_DATA_PATH" "$HX_DEPENDENCIES_DIR"
rm -rf "$UNI_OUTPUT_DIR"
"$node_bin" --max-old-space-size=6144 "$plugin/bin/uni.js" build -p app-android

# 按 HX 本地打包目录布局分开 Kotlin、原生插件与应用资源，保留插件的静态文件。
res="$work/resources/app-android"
www="$res/__UNI__8BF05E4/www"
test -s "$UNI_OUTPUT_DIR/.uniappx/android/src/index.kt"
"$node_bin" scripts/verify-offline-h5-package.mjs "$UNI_OUTPUT_DIR/static/app/offline-h5"
python3 scripts/verify-im-location-resources.py "$UNI_OUTPUT_DIR"
rm -rf "$res"
mkdir -p "$res/uniappx" "$(dirname "$www")"
mv "$UNI_OUTPUT_DIR/.uniappx/android" "$res/uniappx/app-android"
rmdir "$UNI_OUTPUT_DIR/.uniappx"
mv "$UNI_OUTPUT_DIR" "$www"
for module in "$www"/uni_modules/*/utssdk/app-android; do
  [[ -d "$module" ]] || continue
  dest="$res/${module#"$www"/}"
  mkdir -p "$(dirname "$dest")"
  mv "$module" "$dest"
  uts="${module%/*}"
  rmdir "$uts" "${uts%/*}" 2>/dev/null || true
done
