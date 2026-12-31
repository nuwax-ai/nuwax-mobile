#!/usr/bin/env bash
# 发布鸿蒙会议原生音频库到 Nuwax S3（维护者）。
# 源: 仓库中的 native-libs/harmony/arm64-v8a/libnuwax_harmony_rtc.so
# 目标: s3://nuwax-packages/mobile-harmony-rtc/versions/<版本>/
#
# 用法:
#   NUWAX_HARMONY_RTC_VERSION=1.0.0 make meeting-rtc-publish
#   pnpm meeting:harmony:audio:publish --version 1.0.0 --no-promote
#   bash scripts/publish-harmony-rtc-s3.sh --version 1.0.0 --dry-run
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="${NUWAX_HARMONY_RTC_VERSION:-}"
LIB_PATH="${NUWAX_HARMONY_RTC_LIBRARY:-$ROOT_DIR/native-libs/harmony/arm64-v8a/libnuwax_harmony_rtc.so}"
NO_PROMOTE=0
DRY_RUN="${NUWAX_S3_DRY_RUN:-0}"
LIB_NAME="libnuwax_harmony_rtc.so"

usage() {
  cat <<'HELP'
Usage: bash scripts/publish-harmony-rtc-s3.sh --version VER [options]

  --version VER   发布版本（必填，如 1.0.0）
  --library PATH  指定与仓库锁一致的 .so 路径
  --no-promote    只上传版本目录，不更新 latest.json
  --dry-run       只打印将要上传的内容
  -h, --help

Environment:
  NUWAX_HARMONY_RTC_VERSION / NUWAX_HARMONY_RTC_LIBRARY
  NUWAX_S3_ENDPOINT / NUWAX_S3_REGION / NUWAX_S3_BUCKET / NUWAX_S3_PREFIX
  NUWAX_S3_ACCESS_KEY_ID / NUWAX_S3_SECRET_ACCESS_KEY（未设则用 AWS CLI 默认凭证）
  NUWAX_S3_NO_VERIFY_SSL=1
HELP
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version|--library)
      [[ -n "${2:-}" && "$2" != --* ]] || { echo "错误：$1 需要参数" >&2; exit 1; }
      case "$1" in
        --version) VERSION="$2" ;;
        --library) LIB_PATH="$2" ;;
      esac
      shift 2
      ;;
    --no-promote) NO_PROMOTE=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "错误：未知参数 $1" >&2; usage >&2; exit 1 ;;
  esac
done

[[ -n "$VERSION" ]] || { echo "错误：必须指定 --version 或 NUWAX_HARMONY_RTC_VERSION" >&2; exit 1; }
[[ "$VERSION" =~ ^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$ && "$VERSION" != *..* ]] || {
  echo "错误：无效版本 ${VERSION}（小写字母数字与 . _ -，如 1.0.0）" >&2; exit 1;
}
[[ -f "$LIB_PATH" ]] || {
  echo "错误：找不到库 $LIB_PATH" >&2
  echo "先运行 pnpm meeting:harmony:audio:build，或用 --library 指定" >&2
  exit 1
}
node --input-type=module - "$ROOT_DIR" "$LIB_PATH" "$VERSION" <<'JS'
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const [root, library, version] = process.argv.slice(2);
const { checkRepositoryRtc } = await import(pathToFileURL(`${root}/scripts/meeting-native/harmony-audio/sync-library.mjs`).href);
const { verifyRtcLibrary } = await import(pathToFileURL(`${root}/scripts/meeting-native/harmony-audio/rtc-integrity.mjs`).href);
const lock = await checkRepositoryRtc(root);
if (version !== lock.version) throw new Error('[meeting] 发布版本与仓库 RTC 锁不一致，请先同步。');
await verifyRtcLibrary(root, library);
if ((await readFile(library)).length !== lock.bytes) throw new Error('[meeting] 发布库字节数与锁不一致。');
JS
command -v aws >/dev/null 2>&1 || { echo "错误：需要 AWS CLI" >&2; exit 1; }

ENDPOINT="${NUWAX_S3_ENDPOINT:-https://s3.nuwax.com:9443}"
REGION="${NUWAX_S3_REGION:-us-east-1}"
BUCKET="${NUWAX_S3_BUCKET:-nuwax-packages}"
PREFIX="${NUWAX_S3_PREFIX:-mobile-harmony-rtc}"

AWS_ARGS=(--endpoint-url "$ENDPOINT" --region "$REGION")
[[ "${NUWAX_S3_NO_VERIFY_SSL:-0}" == 1 ]] && AWS_ARGS+=(--no-verify-ssl)
if [[ -n "${NUWAX_S3_ACCESS_KEY_ID:-}" && -n "${NUWAX_S3_SECRET_ACCESS_KEY:-}" ]]; then
  export AWS_ACCESS_KEY_ID="$NUWAX_S3_ACCESS_KEY_ID"
  export AWS_SECRET_ACCESS_KEY="$NUWAX_S3_SECRET_ACCESS_KEY"
fi

sha256_file() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else sha256sum "$1" | awk '{print $1}'; fi
}

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/nuwax-harmony-rtc-pub.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

echo "Publishing Harmony RTC library version=$VERSION"
echo "  source:   $LIB_PATH"
echo "  endpoint: $ENDPOINT"
echo "  bucket:   $BUCKET"
echo "  prefix:   $PREFIX"
[[ "$DRY_RUN" == 1 ]] && echo "  [DRY RUN]"

GZ_NAME="$LIB_NAME.gz"
GZ_PATH="$STAGE/$GZ_NAME"
echo "→ 压缩 $LIB_NAME ..."
gzip -9 -c "$LIB_PATH" > "$GZ_PATH"

SHA_SO="$(sha256_file "$LIB_PATH")"
BYTES_SO="$(wc -c < "$LIB_PATH" | tr -d ' ')"
SHA_GZ="$(sha256_file "$GZ_PATH")"
BYTES_GZ="$(wc -c < "$GZ_PATH" | tr -d ' ')"
GIT_SHA="$(cd "$ROOT_DIR" && git rev-parse HEAD 2>/dev/null || echo unknown)"
RELEASE_DATE="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

MANIFEST="$STAGE/manifest.json"
{
  echo "{"
  echo "  \"schema\": \"nuwax.mobile.harmonyRtc.v1\","
  echo "  \"version\": \"$VERSION\","
  echo "  \"file\": \"$GZ_NAME\","
  echo "  \"sha256\": \"$SHA_SO\","
  echo "  \"bytes\": $BYTES_SO,"
  echo "  \"sha256Gz\": \"$SHA_GZ\","
  echo "  \"bytesGz\": $BYTES_GZ,"
  echo "  \"os\": \"openharmony\","
  echo "  \"arch\": \"arm64\","
  echo "  \"source\": \"scripts/voip-native/harmony-voice-qa/build-library.sh\","
  echo "  \"gitSha\": \"$GIT_SHA\","
  echo "  \"releasedAt\": \"$RELEASE_DATE\""
  echo "}"
} > "$MANIFEST"
echo "→ manifest:"
cat "$MANIFEST"

S3_BASE="s3://$BUCKET/$PREFIX"
VER_BASE="$S3_BASE/versions/$VERSION"
FETCH_SCRIPT="$ROOT_DIR/scripts/fetch-harmony-rtc-s3.sh"

if [[ "$DRY_RUN" == 1 ]]; then
  printf '将上传:\n  %s → %s/%s\n  %s → %s/manifest.json\n' \
    "$GZ_PATH" "$VER_BASE" "$GZ_NAME" "$MANIFEST" "$VER_BASE"
  [[ "$NO_PROMOTE" == 0 ]] && printf '  latest.json → %s/latest.json\n' "$S3_BASE"
  exit 0
fi

# 版本目录不可覆盖；查询失败也中止，避免将不可访问误判为不存在。
existing="$(aws s3api list-objects-v2 "${AWS_ARGS[@]}" --bucket "$BUCKET" \
  --prefix "$PREFIX/versions/$VERSION/" --max-keys 1 --query KeyCount --output text)" || {
  echo "错误：无法检查 RTC 版本目录，未上传。" >&2; exit 1;
}
[[ "$existing" == 0 ]] || { echo "错误：RTC 版本 $VERSION 已存在，禁止覆盖。" >&2; exit 1; }

echo "→ 上传 ${GZ_NAME}（$((BYTES_GZ/1024/1024)) MiB，原始 $((BYTES_SO/1024/1024)) MiB）"
aws s3 cp "$GZ_PATH" "$VER_BASE/$GZ_NAME" "${AWS_ARGS[@]}" \
  --cache-control "public, max-age=60, must-revalidate" \
  --content-type "application/gzip" >/dev/null

echo "→ 上传 manifest.json"
aws s3 cp "$MANIFEST" "$VER_BASE/manifest.json" "${AWS_ARGS[@]}" \
  --cache-control "public, max-age=60, must-revalidate" \
  --content-type "application/json" >/dev/null

if [[ -f "$FETCH_SCRIPT" ]]; then
  echo "→ 引导 fetch-harmony-rtc-s3.sh"
  aws s3 cp "$FETCH_SCRIPT" "$VER_BASE/scripts/fetch-harmony-rtc-s3.sh" "${AWS_ARGS[@]}" \
    --cache-control "public, max-age=60, must-revalidate" \
    --content-type "text/x-shellscript" >/dev/null
  if [[ "$NO_PROMOTE" == 0 ]]; then
    aws s3 cp "$FETCH_SCRIPT" "$S3_BASE/fetch-harmony-rtc-s3.sh" "${AWS_ARGS[@]}" \
      --cache-control "public, max-age=60, must-revalidate" \
      --content-type "text/x-shellscript" >/dev/null
  fi
fi

if [[ "$NO_PROMOTE" == 1 ]]; then
  echo "库 $VERSION 已上传，保留原 latest 指针"
  exit 0
fi

LATEST_BODY="$(VERSION="$VERSION" SHA="$SHA_SO" GITSHA="$GIT_SHA" DATE="$RELEASE_DATE" node <<'NODE'
process.stdout.write(JSON.stringify({
  schema: "nuwax.mobile.harmonyRtc.latest.v1",
  version: process.env.VERSION,
  sha256: process.env.SHA,
  gitSha: process.env.GITSHA,
  releasedAt: process.env.DATE,
}, null, 2) + "\n");
NODE
)"
echo "→ latest.json"
printf '%s' "$LATEST_BODY" | aws s3 cp - "$S3_BASE/latest.json" "${AWS_ARGS[@]}" \
  --cache-control "public, max-age=60, must-revalidate" \
  --content-type "application/json"

echo
echo "Publish complete: harmony RTC library $VERSION → versions/$VERSION/ + latest"
echo "  latest:    $ENDPOINT/$BUCKET/$PREFIX/latest.json"
echo "  bootstrap: $ENDPOINT/$BUCKET/$PREFIX/fetch-harmony-rtc-s3.sh"
echo "同事拉取:"
echo "  pnpm meeting:harmony:audio:fetch   # 或 make meeting-rtc-fetch"
echo "请提交仓库 RTC 库和锁文件；${SHA_SO}。"
