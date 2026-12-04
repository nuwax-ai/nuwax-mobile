#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/../../.." && pwd)"

# 单聊 QA 与正式会议共用同一个经过验证的 Pion/LiveKit N-API 传输实现；正式会议的
# ArkTS 生命周期、构建注入和失败回滚位于本目录，不再依赖 QA 页面或测试域名。
exec "$repo_root/scripts/voip-native/harmony-voice-qa/build-library.sh"
