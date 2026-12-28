#!/usr/bin/env python3
"""切换 HBuilderX 已导出的 Android appResource API 环境。"""
from __future__ import annotations

import argparse
import re
from pathlib import Path


ENDPOINTS = {
    "test": "https://testagent.xspaceagi.com",
    "production": "https://agent.nuwax.com",
}
DEFAULT_ASSIGNMENT = re.compile(r'^([ \t]*DEFAULT_API_BASE_URL[ \t]*=[ \t]*)"([^"]+)"', re.MULTILINE)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("environment", choices=ENDPOINTS)
    parser.add_argument("resources_dir", type=Path)
    parser.add_argument("--check", action="store_true", help="仅确认默认接口，禁止改写资源")
    args = parser.parse_args()

    source = (
        args.resources_dir
        / "uniappx"
        / "app-android"
        / "src"
        / "index.kt"
    )
    if not source.is_file():
        raise SystemExit(f"✗ 找不到 Android appResource 源码: {source}")

    text = source.read_text()
    assignments = list(DEFAULT_ASSIGNMENT.finditer(text))
    if len(assignments) != 1 or assignments[0].group(2) not in ENDPOINTS.values():
        raise SystemExit("✗ appResource 中应有一处已知的默认 API 地址赋值")
    expected = ENDPOINTS[args.environment]
    # 仅替换登录默认地址，推送环境识别和云函数路由仍需要两个业务域名。
    start, end = assignments[0].span(2)
    if text[start:end] != expected:
        if args.check:
            raise SystemExit(f"✗ 导出资源的默认 API 与 {args.environment} 不一致")
        source.write_text(text[:start] + expected + text[end:])
    print(f"✓ Android appResource API 环境={args.environment}: {expected}")


if __name__ == "__main__":
    main()
