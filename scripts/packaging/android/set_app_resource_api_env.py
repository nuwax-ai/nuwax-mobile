#!/usr/bin/env python3
"""切换 HBuilderX 已导出的 Android appResource API 环境。

默认（主线 VDOM 流程）：改 uniappx/app-android/src/index.kt 的 DEFAULT_API_BASE_URL。
蒸汽模式（NUWAX_VAPOR=1）：业务代码编译为 __UNI__<appid>/www/app-service.js，
API_BASE_URL 内联在该 JS 里，改为定位并替换 app-service.js。
两种模式都只替换登录默认地址一处：推送环境识别和云函数路由仍需要两个业务域名。
"""
from __future__ import annotations

import argparse
import os
import re
from pathlib import Path


# 蒸汽模式总开关：默认关闭，与主线 VDOM 行为完全一致（见 docs/vapor/vapor-tech-debt.md）。
VAPOR_MODE = os.environ.get("NUWAX_VAPOR", "").strip().lower() in {"1", "true", "yes", "on"}

ENDPOINTS = {
    "test": "https://testagent.xspaceagi.com",
    "production": "https://agent.nuwax.com",
}
DEFAULT_ASSIGNMENT = re.compile(r'^([ \t]*DEFAULT_API_BASE_URL[ \t]*=[ \t]*)"([^"]+)"', re.MULTILINE)


def find_vdom_index_kt(resources_dir: Path) -> Path:
    source = resources_dir / "uniappx" / "app-android" / "src" / "index.kt"
    if not source.is_file():
        raise SystemExit(f"✗ 找不到 Android appResource 源码: {source}")
    return source


def find_vapor_service_js(resources_dir: Path) -> Path:
    """定位 app-service.js：__UNI__*/www/app-service.js（蒸汽模式业务产物）。"""
    # 优先精确匹配常见 appid 目录
    for app_dir in sorted(resources_dir.glob("__UNI__*")):
        candidate = app_dir / "www" / "app-service.js"
        if candidate.is_file():
            return candidate
    # 兜底：全资源目录搜
    matches = sorted(resources_dir.rglob("app-service.js"))
    if matches:
        return matches[0]
    raise SystemExit(f"✗ 找不到 app-service.js（vapor 业务产物）: {resources_dir}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("environment", choices=ENDPOINTS)
    parser.add_argument("resources_dir", type=Path)
    args = parser.parse_args()

    source = find_vapor_service_js(args.resources_dir) if VAPOR_MODE else find_vdom_index_kt(args.resources_dir)

    text = source.read_text()
    assignments = list(DEFAULT_ASSIGNMENT.finditer(text))
    if len(assignments) != 1 or assignments[0].group(2) not in ENDPOINTS.values():
        raise SystemExit("✗ appResource 中应有一处已知的默认 API 地址赋值")
    expected = ENDPOINTS[args.environment]
    # 仅替换登录默认地址，推送环境识别和云函数路由仍需要两个业务域名。
    start, end = assignments[0].span(2)
    source.write_text(text[:start] + expected + text[end:])
    print(f"✓ Android appResource API 环境={args.environment}: {expected}")


if __name__ == "__main__":
    main()
