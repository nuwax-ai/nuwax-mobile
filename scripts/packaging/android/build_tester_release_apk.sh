#!/usr/bin/env bash
# =============================================================================
# Android 发测试 Release APK · 流程化一键脚本
# =============================================================================
#
# 目标：打出接近发行性能、可直接安装的完整 APK，交给测试同学。
# 对齐：ENABLE_HX_DEBUG=0 + ANDROID_BUILD_TYPE=release
#
# 流程步骤：
#   [0/4] 环境预检（HX CLI / 离线 SDK / Android SDK）
#   [1/4] HX 生成本地打包 App 资源 → unpackage/resources/app-android
#   [2/4] 同步资源 + 注入 UTS + 出 Release 包（无 debug-server）
#   [3/4] 复制带日期的交付文件名（便于发给测试）
#   [4/4] 验收摘要（路径 / 体积 / 包名提示）
#
# 前置：
#   - HBuilderX 已启动，项目已导入为 nuwax-mobile
#   - 离线 SDK 已就绪（没有则先 make sdk-fetch）
#
# 用法：
#   make android-tester          # 或：pnpm android:tester
#   bash scripts/packaging/android/build_tester_release_apk.sh
#
# 开关：
#   SKIP_APP_RESOURCE=1   跳过步骤 1（业务未改、资源已是最新时）
#   SKIP_DELIVER_COPY=1   不额外复制 nuwa-zhuoda-release-YYYYMMDD.apk
#   DELIVER_NAME=xxx.apk  覆盖交付文件名（仍写到 unpackage/debug/）
#   NUWAX_ANDROID_TRUST_USER_CA=0  不信任用户安装的 CA（默认信任，便于 Charles / ProxyPin 抓包）
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"

SKIP_APP_RESOURCE="${SKIP_APP_RESOURCE:-0}"
SKIP_DELIVER_COPY="${SKIP_DELIVER_COPY:-0}"
STAMP="$(date +%Y%m%d-%H%M)"
DELIVER_NAME="${DELIVER_NAME:-nuwa-zhuoda-release-${STAMP}.apk}"

# 默认发测试：关 HX 调试通道 + Release 变体；可用环境变量覆盖出 debug 可调试包（带 LeakCanary）
#   ANDROID_BUILD_TYPE=debug ANDROID_SIGNING_MODE=debug make android-tester
export ENABLE_HX_DEBUG="${ENABLE_HX_DEBUG:-0}"
export ANDROID_BUILD_TYPE="${ANDROID_BUILD_TYPE:-release}"
export ANDROID_SIGNING_MODE="${ANDROID_SIGNING_MODE:-release}"
export SKIP_INSTALL=1
# 内测包是 Release 变体（非 debuggable），network_security_config 的 <debug-overrides> 不生效。
# 默认让包信任用户安装的 CA：测试用 Charles / ProxyPin 抓 HTTPS 时，只需在系统设置里装一次证书。
export NUWAX_ANDROID_TRUST_USER_CA="${NUWAX_ANDROID_TRUST_USER_CA:-1}"
# 不强制覆盖 ANDROID_HOME：无效路径会导致误报；由 ensure_env / package_custom_base 自动探测
# （本机常见：~/Library/Android/sdk 或 ~/workspace/Android/sdk）

OUT_DIR="$ROOT_DIR/unpackage/debug"
RELEASE_APK="$OUT_DIR/android_${ANDROID_BUILD_TYPE}.apk"
DELIVER_APK="$OUT_DIR/$DELIVER_NAME"

step() {
  # $1 = 当前步 / $2 = 总步 / $3 = 标题
  echo ""
  echo "######## [$1/$2] $3 ########"
}

fail() {
  echo "✗ $*" >&2
  exit 1
}

# ---------- [0/4] 环境预检 ----------
step 0 4 "环境预检"

HX_CLI="${HX_CLI:-/Applications/HBuilderX.app/Contents/MacOS/cli}"
[[ -x "$HX_CLI" ]] || fail "找不到 HBuilderX CLI: $HX_CLI（请安装 HX 5.15+ 或设 HX_CLI）"

if ! pgrep -xq HBuilderX 2>/dev/null; then
  echo "⚠ HBuilderX 进程未检测到：步骤 1 可能失败，请先打开 HBuilderX 并导入本项目。"
else
  echo "✓ HBuilderX 已在运行"
fi

# shellcheck source=ensure_env.sh
source "$SCRIPT_DIR/ensure_env.sh"
echo "✓ ANDROID_HOME=${ANDROID_HOME:-}"
echo "✓ ENABLE_HX_DEBUG=${ENABLE_HX_DEBUG}  ANDROID_BUILD_TYPE=${ANDROID_BUILD_TYPE}"

if [[ -z "${ANDROID_HOME:-}" || ! -d "${ANDROID_HOME}/platforms" ]]; then
  fail "ANDROID_HOME 无效（无 platforms/）: ${ANDROID_HOME:-unset}"
fi

echo ""
echo "======== Android 发测试 Release APK 流水线 ========"
echo "ROOT=$ROOT_DIR"
echo "SKIP_APP_RESOURCE=$SKIP_APP_RESOURCE"
echo "交付文件名=$DELIVER_NAME"
echo ""

# ---------- [1/4] 生成本地打包 App 资源 ----------
if [[ "$SKIP_APP_RESOURCE" == "1" ]]; then
  step 1 4 "跳过 appResource（SKIP_APP_RESOURCE=1）"
  [[ -d "$ROOT_DIR/unpackage/resources/app-android" ]] \
    || fail "unpackage/resources/app-android 不存在，请去掉 SKIP_APP_RESOURCE 重新跑"
  echo "✓ 使用已有资源: $ROOT_DIR/unpackage/resources/app-android"
else
  step 1 4 "HX：生成本地打包 App 资源（含当前业务代码）"
  echo "提示：等价菜单「发行 → 原生App-本地打包 → 生成本地打包App资源」"
  bash "$SCRIPT_DIR/../../hx-cli.sh" publish app-android \
    --type appResource \
    --project "$ROOT_DIR" \
    ${CLEAN_CACHE:+--cleanCache true}
  [[ -d "$ROOT_DIR/unpackage/resources/app-android" ]] \
    || fail "appResource 完成后仍无 unpackage/resources/app-android"
  echo "✓ 资源已导出"
fi

# 测试包使用独立资源副本，后续基座和正式包仍可以使用 HBuilderX 原始导出目录。
TESTER_RESOURCES="$(mktemp -d "${TMPDIR:-/tmp}/nuwax-android-tester.XXXXXX")"
trap 'rm -rf "$TESTER_RESOURCES"' EXIT
cp -R "$ROOT_DIR/unpackage/resources/app-android" "$TESTER_RESOURCES/"
export APP_RESOURCES_DIR="$TESTER_RESOURCES/app-android"
python3 "$SCRIPT_DIR/set_app_resource_api_env.py" test "$APP_RESOURCES_DIR"
# 测试域名只作为登录默认值，切换站点后继续使用原生 VoIP 和 vivo 来电接收器。
export NUWAX_ANDROID_VOIP_RELEASE_ORIGIN=""
export NUWAX_ANDROID_VIVO_VOIP=1

# ---------- [2/4] Release 出包 ----------
step 2 4 "出 Release 包（无 HX debug-server，assembleRelease）"
bash "$SCRIPT_DIR/package_custom_base.sh"
[[ -f "$RELEASE_APK" ]] || fail "未生成 $RELEASE_APK"

# ---------- [3/4] 交付副本 ----------
if [[ "$SKIP_DELIVER_COPY" == "1" ]]; then
  step 3 4 "跳过交付副本（SKIP_DELIVER_COPY=1）"
  DELIVER_APK="$RELEASE_APK"
else
  step 3 4 "复制交付文件 → ${DELIVER_NAME}"
  mkdir -p "$OUT_DIR"
  cp -f "$RELEASE_APK" "$DELIVER_APK"
  echo "✓ $DELIVER_APK"
fi

# ---------- [4/4] 验收摘要 ----------
step 4 4 "验收摘要（发给测试）"
SIZE="$(du -h "$DELIVER_APK" | awk '{print $1}')"
echo "包名（applicationId）: com.nuwax.app"
echo "体积: $SIZE"
echo "用户 CA（Charles / ProxyPin 抓包）: $([[ "$NUWAX_ANDROID_TRUST_USER_CA" == "1" ]] && echo 信任 || echo 不信任)"
NSC_CHECK_ARGS=("$DELIVER_APK")
[[ "$NUWAX_ANDROID_TRUST_USER_CA" == "1" ]] && NSC_CHECK_ARGS+=(--expect-user-ca)
python3 "$SCRIPT_DIR/check_apk_network_security.py" "${NSC_CHECK_ARGS[@]}" \
  || fail "APK 网络安全配置验收失败"
echo "主文件: $RELEASE_APK"
echo "交付: $DELIVER_APK"
echo ""
echo "测试安装说明:"
echo "  1. 允许「未知来源」安装"
echo "  2. 若已装旧包且签名冲突：先卸载再装"
echo "  3. 本包为内测 Release，与正式包使用同一签名证书"
echo ""
echo "======== 流水线完成 ========"
echo "$DELIVER_APK"
