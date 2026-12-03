#!/usr/bin/env python3
"""与 scripts/local-base-env.sh 对齐的 Python 默认路径（nuwax-mobile-offline-sdk）。"""
from __future__ import annotations

import json
import os
from pathlib import Path


def vapor_enabled() -> bool:
    override = os.environ.get("NUWAX_VAPOR", "").strip().lower()
    if override in {"1", "true", "yes", "on"}:
        return True
    if override in {"0", "false", "no", "off"}:
        return False
    if override:
        raise ValueError("NUWAX_VAPOR 应设为 1 或 0")
    manifest = Path(__file__).resolve().parents[1] / "manifest.json"
    return json.loads(manifest.read_text(encoding="utf-8")).get("uni-app-x", {}).get("vapor") is True


def offline_home() -> Path:
    return Path(
        os.environ.get(
            "NUWAX_OFFLINE_SDK_HOME",
            os.path.expanduser("~/workspace/nuwax-mobile-offline-sdk"),
        )
    )


def hx_version() -> str:
    return os.environ.get("NUWAX_HX_VERSION", "5.24")


def android_sdk_build() -> str:
    return os.environ.get("NUWAX_ANDROID_SDK_BUILD", "14987")


def default_uniappx_ios_sdk() -> str:
    if v := os.environ.get("UNIAPPX_SDK_ROOT"):
        return v
    ver = hx_version()
    sdk_root = Path(os.environ.get("NUWAX_SDK_ROOT", str(offline_home() / "sdk")))
    name = "UniAppXSDK-iOS-Vapor" if vapor_enabled() else "UniAppX-iOS"
    return str(sdk_root / "ios" / ver / f"{name}@{ver}")


def platform_work() -> Path:
    root = Path(os.environ.get("NUWAX_LOCAL_BASE_ROOT", str(offline_home() / "work")))
    return root / "vapor" if vapor_enabled() else root


def default_ios_esp_build_root() -> str:
    return os.environ.get(
        "IOS_ESP_BUILD_ROOT", str(platform_work() / "ios")
    )


def default_android_esp_work() -> str:
    return os.environ.get(
        "ANDROID_ESP_WORK", str(platform_work() / "android")
    )


def default_demo_pbx() -> str:
    if v := os.environ.get("UNIAPPX_DEMO_PBXPROJ"):
        return v
    return str(
        Path(default_uniappx_ios_sdk())
        / "UniAppXDemo"
        / "UniAppXDemo.xcodeproj"
        / "project.pbxproj"
    )
