#!/usr/bin/env bash
# 公开 S3 下载入口，同时作为独立 bootstrap 分发。
#
# 蒸汽模式（vapor）：通道为 vapor、版本含 vapor 或显式 --flavor/NUWAX_BASE_FLAVOR 时，
# 只取 _vapor 后缀产物（android_debug_vapor.apk 等），与标准基座文件名共存、互不覆盖；
# 默认不带 flavor，主线行为不变（清单里同时发布了 _vapor 产物时会一并下载）。
set -euo pipefail

ENDPOINT="${NUWAX_S3_ENDPOINT:-https://s3.nuwax.com:9443}"
BUCKET="${NUWAX_S3_BUCKET:-nuwax-packages}"
PREFIX="${NUWAX_S3_PREFIX:-mobile-custom-bases}"
CHANNEL="${NUWAX_BASE_CHANNEL:-}"
VERSION="${NUWAX_BASE_VERSION:-}"
FLAVOR="${NUWAX_BASE_FLAVOR:-}"
TARGETS="${NUWAX_BASE_TARGETS:-}"
DEST_DIR="${NUWAX_BASE_DEST:-}"
MODE=fetch

usage() {
  cat <<'HELP'
Usage: bash scripts/fetch-custom-base-s3.sh [options]

  --version ID    固定基座版本；优先于通道
  --channel NAME  显式跟随通道，覆盖分支及默认映射
  --flavor NAME   变体（如 vapor：只取 _<flavor> 后缀产物；通道为 vapor 或版本含
                  vapor 时自动识别，与标准基座文件名共存）
  --targets LIST  android,ios-device,ios-simulator,harmony；默认下载清单中所有已发布平台
  --dest DIR      指定输出目录；默认固定版本/独立通道存入 unpackage/debug/versions/<ID>/
                  旧 App 系列映射和默认 debug 通道使用 unpackage/debug/
  --info          只读取并显示本次匹配的基座及发布清单摘要
  --list          列出 S3 上可用的已发布基座版本（需要 AWS CLI，无须凭证）
  -h, --help

Environment:
  NUWAX_BASE_VERSION / NUWAX_BASE_CHANNEL / NUWAX_BASE_FLAVOR / NUWAX_BASE_TARGETS / NUWAX_BASE_DEST
  NUWAX_S3_ENDPOINT / NUWAX_S3_BUCKET / NUWAX_S3_PREFIX / NUWAX_S3_INSECURE
Dependencies: bash, curl, node, shasum 或 sha256sum；目录压缩包另需 unzip。
HELP
}

fail() { echo "错误：$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version|--channel|--flavor|--targets|--dest)
      [[ -n "${2:-}" && "$2" != --* ]] || fail "$1 需要参数"
      case "$1" in
        --version) VERSION="$2" ;;
        --channel) CHANNEL="$2" ;;
        --flavor) FLAVOR="$2" ;;
        --targets) TARGETS="$2" ;;
        --dest) DEST_DIR="$2" ;;
      esac
      shift 2
      ;;
    --info) MODE=info; shift ;;
    --list) MODE=list; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail "未知参数：$1" ;;
  esac
done

if [[ "$MODE" == list ]]; then
  command -v aws >/dev/null 2>&1 || fail "列出基座版本需要 AWS CLI"
  aws_args=(--endpoint-url "$ENDPOINT" --region "${NUWAX_S3_REGION:-us-east-1}" --no-sign-request)
  [[ "${NUWAX_S3_INSECURE:-0}" == 1 ]] && aws_args+=(--no-verify-ssl)
  aws s3 ls "s3://$BUCKET/$PREFIX/versions/" --recursive "${aws_args[@]}" \
    | awk '$4 ~ /\/artifacts\/manifest[.]json$/ { count = split($4, path, "/"); print path[count - 2] }'
  exit 0
fi

for tool in curl node; do
  command -v "$tool" >/dev/null 2>&1 || fail "需要 $tool"
done

base="${ENDPOINT%/}/$BUCKET/$PREFIX"
fetch() {
  local url="$1" dest="$2" status
  local opts=(-fsSL -H "Cache-Control: no-cache")
  [[ "${NUWAX_S3_INSECURE:-0}" == 1 ]] && opts+=(-k)
  if curl "${opts[@]}" -o "$dest" "$url"; then
    return
  else
    status=$?
  fi
  # 保留自签证书环境的兼容行为；HTTP 失败直接返回。
  [[ "$status" == 60 ]] && curl "${opts[@]}" -k -o "$dest" "$url"
}

root="$PWD"
if [[ -f "${BASH_SOURCE[0]:-}" ]]; then
  script_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  if [[ -f "$script_root/Makefile" || -d "$script_root/unpackage" ]]; then
    root="$script_root"
  fi
fi

versioned=1
profile=""
if [[ -z "$VERSION" && -z "$CHANNEL" && -f "$root/custom-base.lock.json" && -f "$root/scripts/resolve-package-profile.mjs" ]]; then
  profile="$(node "$root/scripts/resolve-package-profile.mjs" base)" || fail "无法读取分支基座配置"
fi
if [[ -n "$profile" ]]; then
  IFS=$'\t' read -r VERSION profile_name <<< "$profile"
  printf '打包配置 %s → 基座 %s\n' "$profile_name" "$VERSION"
elif [[ -n "$VERSION" ]]; then
  [[ "$VERSION" =~ ^v[0-9] ]] && VERSION="${VERSION#v}"
elif [[ -z "$CHANNEL" && -f "$root/custom-base.lock.json" ]]; then
  [[ -f "$root/manifest.json" ]] || fail "仓库缺少 manifest.json，无法确定 App 版本系列"
  # 使用标准输入，兼容 Git Bash 调用 Windows 版 Node。
  selection="$({
    printf '{"app":'
    cat "$root/manifest.json"
    printf ',"lock":'
    cat "$root/custom-base.lock.json"
    printf '}'
  } | node -e '
    const {app, lock} = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const appVersion = app?.versionName;
    const match = typeof appVersion === "string" && appVersion.match(/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/);
    if (!match) throw new Error("manifest.json 的 versionName 应为 X.Y.Z");
    const series = match[1] + "." + match[2];
    const version = lock?.appVersionSeries?.[series];
    if (typeof version !== "string" || !version) {
      throw new Error("custom-base.lock.json 缺少 App " + series + ".x 的基座映射，可执行 make base-list 查看已发布版本");
    }
    process.stdout.write([appVersion, series, version].join("\t"));
  ')" || fail "无法匹配当前 App 的基座版本"
  IFS=$'\t' read -r APP_VERSION SERIES VERSION <<< "$selection"
  versioned=0
  printf 'App %s（%s.x）→ 仓库基座 %s\n' "$APP_VERSION" "$SERIES" "$VERSION"
else
  CHANNEL="${CHANNEL:-debug}"
  [[ "$CHANNEL" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || fail "无效通道：$CHANNEL"
  if [[ "$CHANNEL" == debug ]]; then versioned=0; fi
  VERSION="$(fetch "$base/channels/$CHANNEL.json" - | node -e '
    const pointer = JSON.parse(require("fs").readFileSync(0, "utf8"));
    if (typeof pointer.version === "string") process.stdout.write(pointer.version);
  ')" || fail "无法读取通道 $CHANNEL 的版本"
  echo "通道 $CHANNEL → $VERSION"
fi
[[ "$VERSION" =~ ^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$ && "$VERSION" != *..* ]] || fail "无效基座版本：$VERSION"

# 蒸汽模式（vapor）产物后缀：--flavor / NUWAX_BASE_FLAVOR 显式指定；
# 未指定时，通道为 vapor 或版本含 vapor 自动识别。默认为空，主线行为不变。
SUFFIX=""
if [[ -n "$FLAVOR" ]]; then
  [[ "$FLAVOR" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || fail "无效变体：$FLAVOR"
  SUFFIX="_${FLAVOR}"
elif [[ "$CHANNEL" == "vapor" || "$VERSION" == *vapor* ]]; then
  FLAVOR="vapor"
  SUFFIX="_vapor"
fi
[[ -n "$SUFFIX" ]] && echo "蒸汽基座变体 ${FLAVOR}：只取 ${SUFFIX} 后缀产物（与标准基座文件名共存）"

if [[ -z "$DEST_DIR" ]]; then
  DEST_DIR="$root/unpackage/debug"
  if [[ "$versioned" == 1 ]]; then DEST_DIR="$DEST_DIR/versions/$VERSION"; fi
fi

art_base="$base/versions/$VERSION/artifacts"
if [[ "$MODE" == info ]]; then
  manifest_json="$(fetch "$art_base/manifest.json" -)" || fail "无法读取基座 $VERSION 的发布清单"
  VERSION="$VERSION" node -e '
    const manifest = JSON.parse(require("fs").readFileSync(0, "utf8"));
    if (manifest.version !== process.env.VERSION || !Array.isArray(manifest.artifacts) || !manifest.artifacts.length) {
      throw new Error("没有读取到有效的基座发布清单");
    }
    const { version, hxVersion, appVersionName, appVersionCode, gitSha, gitDirty, artifacts } = manifest;
    console.log(JSON.stringify({ version, hxVersion, appVersionName, appVersionCode, gitSha, gitDirty, artifacts: artifacts.map(({ name }) => name) }, null, 2));
  ' <<< "$manifest_json" || fail "无法读取基座 $VERSION 的发布清单"
  echo "下载目录：$DEST_DIR"
  exit 0
fi

mkdir -p "$DEST_DIR"
lock="$DEST_DIR/.base-fetch.lock"
mkdir "$lock" 2>/dev/null || fail "目标目录有下载正在进行：$DEST_DIR"
stage=""
cleanup() {
  if [[ -n "$stage" ]]; then rm -rf "$stage"; fi
  rmdir "$lock"
}
trap cleanup EXIT
stage="$(mktemp -d "$DEST_DIR/.base-fetch.XXXXXX")"

fetch "$art_base/manifest.json" "$stage/manifest.json" || fail "无法读取版本 $VERSION 的发布清单"
# 用标准输入读取 JSON，兼容 Git Bash 调用 Windows 版 Node。
VERSION="$VERSION" TARGETS="$TARGETS" FLAVOR="$FLAVOR" node -e '
  const manifest = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const platforms = {
    android: ["android_debug.apk", "android_debug_vapor.apk"],
    "ios-device": ["iOS_debug.ipa", "iOS_debug_vapor.ipa"],
    "ios-simulator": ["Pandora_simulator_debug.app.zip"],
    harmony: ["harmony_debug.hap", "harmony_debug.app.zip", "harmony_debug.app"],
  };
  if (manifest.version !== process.env.VERSION || !Array.isArray(manifest.artifacts)) {
    throw new Error("发布清单与请求版本不匹配");
  }
  const requested = process.env.TARGETS;
  // flavor（如 vapor）非空时只取带 _<flavor> 后缀的产物；为空保持全量行为不变。
  const suffix = process.env.FLAVOR ? "_" + process.env.FLAVOR : "";
  const entries = new Map(manifest.artifacts.map(file => [file.name, file]));
  if (entries.size !== manifest.artifacts.length) throw new Error("清单中有重复文件名");
  for (const target of new Set(requested ? requested.split(",") : Object.keys(platforms))) {
    if (!Object.hasOwn(platforms, target)) throw new Error("未知平台：" + target);
    const files = platforms[target].filter(name => entries.has(name) &&
      (!suffix || name.includes(suffix + ".")) &&
      (name !== "harmony_debug.app" || !entries.has("harmony_debug.app.zip")));
    if (requested && !files.length) throw new Error("此版本未发布 " + target);
    for (const name of files) {
      const {sha256, bytes} = entries.get(name);
      if (!/^[0-9a-f]{64}$/i.test(sha256) || !Number.isSafeInteger(bytes) || bytes <= 0) {
        throw new Error("产物校验信息无效：" + name);
      }
      console.log([name, sha256.toLowerCase(), bytes].join("\t"));
    }
  }
' < "$stage/manifest.json" > "$stage/downloads"
if [[ ! -s "$stage/downloads" ]]; then
  if [[ -n "$FLAVOR" ]]; then
    fail "版本 $VERSION 未发布 _${FLAVOR} 后缀的基座产物"
  fi
  fail "版本 $VERSION 无可下载的基座"
fi

if command -v shasum >/dev/null 2>&1; then
  checksum=(shasum -a 256)
else
  command -v sha256sum >/dev/null 2>&1 || fail "需要 shasum 或 sha256sum"
  checksum=(sha256sum)
fi

outputs=()
while IFS=$'\t' read -r name sha256 bytes; do
  echo "下载 $VERSION/$name"
  file="$stage/$name"
  fetch "$art_base/$name" "$file" || fail "下载失败：$name"
  actual_hash="$("${checksum[@]}" < "$file")"
  [[ "${actual_hash%% *}" == "$sha256" && $(wc -c < "$file") -eq "$bytes" ]] || fail "校验失败：$name"
  outputs+=("$name")
done < "$stage/downloads"

for name in "${outputs[@]}"; do
  if [[ "$name" == *.app.zip ]]; then
    unzip -q "$stage/$name" -d "$stage/extracted" || fail "解压失败：$name"
    app="${name%.zip}"
    [[ -d "$stage/extracted/$app" ]] || fail "压缩包缺少 $app"
    mv "$stage/extracted/$app" "$stage/$app"
    outputs+=("$app")
  fi
done

# 只清理这个目录中由下载器管理的旧包，保留其他本地文件。
installed="$DEST_DIR/.base-fetch-files"
printf '%s\n' "${outputs[@]}" > "$stage/.base-fetch-files"
if [[ -f "$installed" ]] && cmp -s "$stage/manifest.json" "$DEST_DIR/manifest.json"; then
  sort -u "$installed" "$stage/.base-fetch-files" > "$stage/merged-files"
  mv "$stage/merged-files" "$stage/.base-fetch-files"
fi

# 先完成所有下载、校验和解压，再替换已有文件。
for name in "${outputs[@]}" manifest.json .base-fetch-files; do
  if [[ "$name" == .base-fetch-files && -f "$installed" ]]; then
    while IFS= read -r previous; do
      case "$previous" in
        android_debug.apk|android_debug_vapor.apk|iOS_debug.ipa|iOS_debug_vapor.ipa|\
        Pandora_simulator_debug.app|Pandora_simulator_debug.app.zip|harmony_debug.hap|harmony_debug.app|harmony_debug.app.zip)
          if ! grep -Fxq -- "$previous" "$stage/.base-fetch-files"; then
            rm -rf "$DEST_DIR/$previous"
          fi
          ;;
      esac
    done < "$installed"
  fi
  if [[ -d "$DEST_DIR/$name" && ! -L "$DEST_DIR/$name" ]]; then
    mv "$DEST_DIR/$name" "$stage/previous-$name"
    if ! mv "$stage/$name" "$DEST_DIR/$name"; then
      mv "$stage/previous-$name" "$DEST_DIR/$name"
      fail "无法替换 $name"
    fi
  else
    # 目标如果是 symlink，先移走链接，避免 mv 跟随目录链接。
    if [[ -L "$DEST_DIR/$name" ]]; then rm "$DEST_DIR/$name"; fi
    mv -f "$stage/$name" "$DEST_DIR/$name"
  fi
done
printf '完成 → %s（基座 %s）\n' "$DEST_DIR" "$VERSION"
[[ -n "$FLAVOR" ]] && echo "蒸汽基座（${FLAVOR}）已与标准基座共存于同一目录，互不覆盖"
echo "HBuilderX：运行 → 使用自定义基座运行 → 选择该目录的基座"
