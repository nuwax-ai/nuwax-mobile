#!/usr/bin/env bash
# 从 Nuwax S3（MinIO）拉取鸿蒙会议原生音频库 libnuwax_harmony_rtc.so。
# 库由 scripts/voip-native/harmony-voice-qa/build-library.sh 用 OpenHarmony SIG Go 工具链
# 构建，普通打包机不具备该工具链，因此统一走 S3 分发（同 base:fetch / sdk:fetch）。
#
# 默认版本来自仓库 harmony-rtc.lock.json（已验证版本 + sha256）；也可显式指定。
#
# 用法:
#   pnpm meeting:harmony:audio:fetch
#   make meeting-rtc-fetch
#   bash scripts/fetch-harmony-rtc-s3.sh --version 1.0.0
#   NUWAX_HARMONY_RTC_VERSION=1.0.0 bash scripts/fetch-harmony-rtc-s3.sh
#
# 拉取后直接按现有流程打包鸿蒙发行包即可，prepare-voip-harmony.mjs 会从
# out/harmony-native-audio-rtc/libnuwax_harmony_rtc.so 取库。
set -euo pipefail

ENDPOINT="${NUWAX_S3_ENDPOINT:-https://s3.nuwax.com:9443}"
BUCKET="${NUWAX_S3_BUCKET:-nuwax-packages}"
PREFIX="${NUWAX_S3_PREFIX:-mobile-harmony-rtc}"
VERSION="${NUWAX_HARMONY_RTC_VERSION:-}"
DEST_DIR="${NUWAX_HARMONY_RTC_DEST:-}"
LIB_NAME="libnuwax_harmony_rtc.so"

usage() {
  cat <<'HELP'
Usage: bash scripts/fetch-harmony-rtc-s3.sh [options]

  --version VER   固定库版本（默认读 harmony-rtc.lock.json；无锁文件则取 S3 latest.json）
  --dest DIR      输出目录（默认 out/harmony-native-audio-rtc）
  -h, --help

Environment:
  NUWAX_HARMONY_RTC_VERSION   版本
  NUWAX_HARMONY_RTC_DEST      输出目录
  NUWAX_S3_INSECURE=1         自签证书跳过校验
  NUWAX_S3_ENDPOINT / NUWAX_S3_BUCKET / NUWAX_S3_PREFIX
Dependencies: bash, curl, node, shasum 或 sha256sum
HELP
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version|--dest)
      [[ -n "${2:-}" && "$2" != --* ]] || { echo "错误：$1 需要参数" >&2; exit 1; }
      case "$1" in
        --version) VERSION="$2" ;;
        --dest) DEST_DIR="$2" ;;
      esac
      shift 2
      ;;
    -h|--help) usage; exit 0 ;;
    *) echo "错误：未知参数 $1" >&2; usage >&2; exit 1 ;;
  esac
done

for tool in curl node; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "错误：需要 $tool" >&2
    exit 1
  fi
done
if command -v shasum >/dev/null 2>&1; then
  checksum() { shasum -a 256; }
elif command -v sha256sum >/dev/null 2>&1; then
  checksum() { sha256sum; }
else
  echo "错误：需要 shasum 或 sha256sum" >&2; exit 1
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST_DIR="${DEST_DIR:-$root/out/harmony-native-audio-rtc}"
lock="$root/harmony-rtc.lock.json"

base="${ENDPOINT%/}/$BUCKET/$PREFIX"
fetch() {
  local url="$1" dest="$2" status
  local opts=(-fsSL -H "Cache-Control: no-cache")
  [[ "${NUWAX_S3_INSECURE:-0}" == 1 ]] && opts+=(-k)
  if curl "${opts[@]}" -o "$dest" "$url"; then
    return 0
  else
    status=$?
  fi
  # 自签证书环境（curl 60）自动 -k 重试，与 base/sdk 分发保持一致。
  [[ "$status" == 60 ]] && { curl "${opts[@]}" -k -o "$dest" "$url"; return; }
  return "$status"
}

if [[ -z "$VERSION" ]]; then
  if [[ -f "$lock" ]]; then
    VERSION="$(node -e '
      const lock = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      if (typeof lock?.version !== "string" || !lock.version) throw new Error("harmony-rtc.lock.json 缺少 version");
      process.stdout.write(lock.version);
    ' "$lock")" || { echo "错误：无法读取 harmony-rtc.lock.json" >&2; exit 1; }
    echo "按 harmony-rtc.lock.json 拉取库版本 $VERSION"
  else
    VERSION="$(fetch "$base/latest.json" - | node -e '
      const pointer = JSON.parse(require("fs").readFileSync(0, "utf8"));
      if (typeof pointer.version === "string") process.stdout.write(pointer.version);
    ')" || { echo "错误：无法读取 S3 latest.json，请显式指定 --version" >&2; exit 1; }
    echo "按 S3 latest 拉取库版本 $VERSION"
  fi
fi
[[ "$VERSION" =~ ^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$ && "$VERSION" != *..* ]] || {
  echo "错误：无效库版本 $VERSION" >&2; exit 1;
}

art_base="$base/versions/$VERSION"
stage="$(mktemp -d "${TMPDIR:-/tmp}/nuwax-harmony-rtc.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

echo "下载 $VERSION/manifest.json"
fetch "$art_base/manifest.json" "$stage/manifest.json" || {
  echo "错误：S3 上没有库版本 ${VERSION}（检查 harmony-rtc.lock.json 与发布记录）" >&2; exit 1;
}

# 从清单取文件名、期望哈希与字节数；清单与请求版本不一致直接失败。
IFS=$'\t' read -r gz_name sha_gz bytes_gz sha_so bytes_so < <(VERSION="$VERSION" node -e '
  const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const need = ["sha256", "sha256Gz", "bytes", "bytesGz", "file"];
  if (m.version !== process.env.VERSION) throw new Error("清单版本与请求不匹配");
  for (const key of need) if (!m[key]) throw new Error("清单缺少 " + key);
  if (!/^[0-9a-f]{64}$/i.test(m.sha256) || !/^[0-9a-f]{64}$/i.test(m.sha256Gz)) throw new Error("清单哈希无效");
  process.stdout.write([m.file, m.sha256Gz.toLowerCase(), m.bytesGz, m.sha256.toLowerCase(), m.bytes].join("\t") + "\n");
' "$stage/manifest.json") || { echo "错误：库 $VERSION 的发布清单无效" >&2; exit 1; }

# 锁文件里记录的已验证哈希必须与 S3 清单一致，避免锁和分发内容漂移。
if [[ -f "$lock" ]]; then
  lock_sha="$(node -e '
    const lock = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    if (lock.version === process.argv[2] && typeof lock.sha256 === "string") process.stdout.write(lock.sha256.toLowerCase());
  ' "$lock" "$VERSION")"
  if [[ -n "$lock_sha" && "$lock_sha" != "$sha_so" ]]; then
    echo "错误：harmony-rtc.lock.json 与 S3 清单的 sha256 不一致（$lock_sha ≠ ${sha_so}）" >&2
    exit 1
  fi
fi

echo "下载 $VERSION/${gz_name}（$((bytes_gz/1024/1024)) MiB）"
fetch "$art_base/$gz_name" "$stage/$gz_name" || { echo "错误：下载失败 $gz_name" >&2; exit 1; }
[[ "$("checksum" < "$stage/$gz_name")" == "$sha_gz "* ]] || { echo "错误：压缩包校验失败" >&2; exit 1; }
[[ "$(wc -c < "$stage/$gz_name" | tr -d ' ')" == "$bytes_gz" ]] || { echo "错误：压缩包大小不符" >&2; exit 1; }

gzip -dc "$stage/$gz_name" > "$stage/$LIB_NAME" || { echo "错误：解压失败" >&2; exit 1; }
[[ "$("checksum" < "$stage/$LIB_NAME")" == "$sha_so "* ]] || { echo "错误：库文件校验失败" >&2; exit 1; }
[[ "$(wc -c < "$stage/$LIB_NAME" | tr -d ' ')" == "$bytes_so" ]] || { echo "错误：库文件大小不符" >&2; exit 1; }
chmod 644 "$stage/$LIB_NAME"

# 全部校验通过后再替换，失败时保留原有可用库。
mkdir -p "$DEST_DIR"
mv -f "$stage/$LIB_NAME" "$DEST_DIR/$LIB_NAME"
printf '完成 → %s\n' "$DEST_DIR/$LIB_NAME"
echo "库版本 ${VERSION}，sha256 $sha_so"
echo "现在可在 HBuilderX 正常发行（发行 → App-Harmony → 本地打包 → 生成安装包）"
