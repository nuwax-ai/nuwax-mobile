#!/usr/bin/env bash
# 使用分支锁定的 HBuilderX 编译器，不注册工程或启动 IDE。
set -euo pipefail
cd "$(dirname "$0")/../.."
work="$PWD/out/perf-packages/work/hx"
platform="${1:?请指定 android、ios 或 harmony}"
case "$platform" in
  android)
    source scripts/packaging/android/ensure_env.sh
    export GRADLE_JAVA_HOME="$JAVA_HOME" JDK_PATH="$ANDROID_HOME"
    if [[ -z "${GRADLE_HOME:-}" ]]; then
      for gradle in "${GRADLE_USER_HOME:-$HOME/.gradle}"/wrapper/dists/gradle-8.14.3-bin/*/gradle-*/bin/gradle; do
        if [[ -x "$gradle" ]]; then export GRADLE_HOME="$gradle"; break; fi
      done
    fi
    res="$work/resources/app-android"
    ;;
  harmony)
    export NUWAX_CI_HARMONY_EXPORT=1
    [[ "$PWD" == "${NUWAX_CI_HOME:?}/source" ]] || exit 1
    res="$work/resources/app-harmony"
    ;;
  ios)
    # iOS 宿主从 unpackage 读取，只能写入 CI 独立 checkout。
    [[ "$PWD" == "${NUWAX_CI_HOME:?}/source" ]] || exit 1
    res="$PWD/unpackage/resources/app-ios"
    ;;
  *) exit 1 ;;
esac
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
export UNI_INPUT_DIR="$PWD" UNI_OUTPUT_DIR="$work/dist/build/app-$platform"
export HX_Version="$version" APP_ROOT="$HX_APP_ROOT" USER_DATA_PATH="$work/user" HX_DEPENDENCIES_DIR="$work/deps"
export NODE_ENV=production RUN_BY_HBUILDERX=1 UNI_APP_X=true UNI_UTS_PLATFORM=app-$platform
export UNI_PLATFORM=app UNI_APP_PLATFORM="$platform" UNI_APP_PRODUCTION_TYPE=LOCAL_PACKAGING
unset UNI_APP_PACK_TYPE UNI_COMPILE_TARGET
mkdir -p "$USER_DATA_PATH" "$HX_DEPENDENCIES_DIR"
rm -rf "$UNI_OUTPUT_DIR"
"$node_bin" --max-old-space-size=6144 "$plugin/bin/uni.js" build -p "app-$platform"

www="$res/__UNI__8BF05E4/www"
"$node_bin" scripts/verify-offline-h5-package.mjs "$UNI_OUTPUT_DIR/static/app/offline-h5"
python3 scripts/verify-im-location-resources.py "$UNI_OUTPUT_DIR"
rm -rf "$res"
mkdir -p "$(dirname "$www")"
if [[ "$platform" == android ]]; then
  test -s "$UNI_OUTPUT_DIR/.uniappx/android/src/index.kt"
  mkdir -p "$res/uniappx"
  mv "$UNI_OUTPUT_DIR/.uniappx/android" "$res/uniappx/app-android"
  rmdir "$UNI_OUTPUT_DIR/.uniappx"
elif [[ "$platform" == ios ]]; then
  test -s "$UNI_OUTPUT_DIR/app-service.js"
  test -s "$UNI_OUTPUT_DIR/uni_modules/nuwax-voip/utssdk/app-ios/src/index.swift"
else
  # 同一个插件可能同时有 ArkTS 和 www 静态资源，保留后者的相对路径。
  modules="$UNI_OUTPUT_DIR/uni_modules"
  test -s "$modules/nuwax-voip/nuwax-build-source.json"
  mkdir -p "$res/uni_modules"
  mv "$modules"/{index.generated.ets,build-profile.json5,oh-package.json5} "$res/uni_modules/"
  mkdir -p "$res/uni_modules/nuwax-voip"
  mv "$modules/nuwax-voip/nuwax-build-source.json" "$res/uni_modules/nuwax-voip/"
  for spec in "$modules"/*/oh-package.json5; do
    module="${spec%/*}"
    dest="$res/uni_modules/${module##*/}"
    mkdir -p "$dest"
    mv "$module"/{build-profile.json5,hvigorfile.ts,oh-package.json5,src,utssdk} "$dest/"
    rmdir "$module" 2>/dev/null || true
  done
  mv "$UNI_OUTPUT_DIR" "$www"
  exit 0
fi
mv "$UNI_OUTPUT_DIR" "$www"
for module in "$www"/uni_modules/*/utssdk/app-"$platform"; do
  [[ -d "$module" ]] || continue
  dest="$res/${module#"$www"/}"
  mkdir -p "$(dirname "$dest")"
  mv "$module" "$dest"
  uts="${module%/*}"
  rmdir "$uts" "${uts%/*}" 2>/dev/null || true
done
