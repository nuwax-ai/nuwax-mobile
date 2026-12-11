#!/usr/bin/env python3
"""读取 APK / AAB 里实际打进去的网络安全配置，供打包脚本做验收。

用法：
    python3 check_apk_network_security.py <apk|aab> [--forbid-user-ca | --expect-user-ca]

  --forbid-user-ca  正式包：任何位置的信任锚都不得是 user
  --expect-user-ca  内测包：base-config 必须信任用户 CA（Charles / ProxyPin 抓 HTTPS）
  都不传            只要求 application 引用了 network_security_config

APK 的资源路径可能被混淆（res/Qq.xml），所以先用 aapt2 dump resources 找到
xml/network_security_config 的真实路径，再用 aapt2 dump xmltree 解析信任锚，
并核对二进制清单里 application 的 android:networkSecurityConfig 指向同一资源。
aapt2 取 ANDROID_HOME / ANDROID_SDK_ROOT 下 build-tools 里版本最高的一份，也可用 AAPT2 指定。
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

NSC_RESOURCE = "xml/network_security_config"
SCOPES = ("base-config", "debug-overrides", "domain-config")
# aapt2 dump resources：资源名一行，下一行给出真实文件路径。
RESOURCE_RE = re.compile(rf"^\s+resource (0x[0-9a-f]+) {re.escape(NSC_RESOURCE)}\s*$")
FILE_RE = re.compile(r"\(file\) (\S+) type=XML")
# aapt2 dump xmltree：E: 节点（缩进表示层级），A: 属性紧跟所属节点。
ELEMENT_RE = re.compile(r"^(\s*)E: ([\w.-]+)")
ATTRIBUTE_RE = re.compile(r"^\s*A: ([^\s(=]+?)(?:\(0x[0-9a-f]+\))?=(.*)$")


def fail(message: str) -> None:
    print(f"✗ {message}", file=sys.stderr)
    sys.exit(1)


def normalize(value: str) -> str:
    """`"system" (Raw: "system")` → `system`；`@0x7f130012`、`true` 原样。"""
    value = value.split(" (Raw:")[0].strip()
    if len(value) >= 2 and value[0] == value[-1] == '"':
        return value[1:-1]
    return value


def parse_xmltree(output: str) -> list[tuple[tuple[str, ...], str, str]]:
    """把 aapt2 dump xmltree 的文本解析成 ((节点路径…), 属性名, 属性值)。"""
    stack: list[tuple[int, str]] = []
    items: list[tuple[tuple[str, ...], str, str]] = []
    for line in output.splitlines():
        element = ELEMENT_RE.match(line)
        if element:
            indent, tag = len(element.group(1)), element.group(2)
            while stack and stack[-1][0] >= indent:
                stack.pop()
            stack.append((indent, tag))
            continue
        attribute = ATTRIBUTE_RE.match(line)
        if attribute and stack:
            items.append(
                (
                    tuple(tag for _, tag in stack),
                    attribute.group(1).rsplit(":", 1)[-1],
                    normalize(attribute.group(2)),
                )
            )
    return items


def trust_anchors(items: list[tuple[tuple[str, ...], str, str]]) -> dict[str, list[str]]:
    """返回 {作用域: [信任锚…]}，作用域取 base-config / debug-overrides / domain-config。"""
    scopes: dict[str, list[str]] = {}
    for path, name, value in items:
        if name == "src" and path and path[-1] == "certificates":
            scope = next((tag for tag in SCOPES if tag in path), "unknown")
            scopes.setdefault(scope, []).append(value)
    return scopes


def find_resource(output: str) -> tuple[str, str] | None:
    """从 aapt2 dump resources 里找出网络安全配置的资源 id 与 APK 内路径。"""
    lines = output.splitlines()
    for index, line in enumerate(lines):
        match = RESOURCE_RE.match(line)
        if match and index + 1 < len(lines):
            file_match = FILE_RE.search(lines[index + 1])
            if file_match:
                return match.group(1), file_match.group(1)
    return None


def find_aapt2() -> Path:
    if override := os.environ.get("AAPT2"):
        return Path(override)
    candidates: list[tuple[tuple[int, ...], Path]] = []
    for variable in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        sdk = os.environ.get(variable)
        if sdk:
            for path in (Path(sdk) / "build-tools").glob("*/aapt2"):
                candidates.append(
                    (tuple(int(part) for part in re.findall(r"\d+", path.parent.name)), path)
                )
    if not candidates:
        fail("找不到 aapt2：请设置 ANDROID_HOME 或 AAPT2")
    return max(candidates)[1]


def dump(aapt2: Path, *args: str) -> str:
    return subprocess.run(
        [str(aapt2), "dump", *args], check=True, capture_output=True, text=True
    ).stdout


def inspect_apk(apk: Path) -> dict:
    aapt2 = find_aapt2()
    resource = find_resource(dump(aapt2, "resources", str(apk)))
    if resource is None:
        fail(f"APK 里没有 {NSC_RESOURCE} 资源")
    resource_id, path = resource

    referenced = [
        value
        for node, name, value in parse_xmltree(
            dump(aapt2, "xmltree", "--file", "AndroidManifest.xml", str(apk))
        )
        if name == "networkSecurityConfig" and node and node[-1] == "application"
    ]
    if referenced != [f"@{resource_id}"]:
        fail(
            f"application 未引用 {NSC_RESOURCE}：引用={referenced or '无'}，"
            f"资源=@{resource_id}（宿主清单可能没有同步）"
        )
    scopes = trust_anchors(parse_xmltree(dump(aapt2, "xmltree", "--file", path, str(apk))))
    return {"resource": path, "scopes": scopes}


def inspect_aab(bundle: Path) -> dict:
    """AAB 的清单是 protobuf，这里只读 base/res 下未混淆的 XML，不核对引用。"""
    with zipfile.ZipFile(bundle) as archive:
        names = [name for name in archive.namelist() if name.endswith(f"res/{NSC_RESOURCE}.xml")]
        if not names:
            fail(f"AAB 里没有 {NSC_RESOURCE}")
        root = ET.fromstring(archive.read(names[0]))
    scopes: dict[str, list[str]] = {}
    for scope in SCOPES:
        for element in root.iter(scope):
            for certificate in element.iter("certificates"):
                scopes.setdefault(scope, []).append(certificate.get("src", ""))
    return {"resource": names[0], "scopes": scopes}


def main() -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("artifact", type=Path, help="APK 或 AAB 路径")
    choice = parser.add_mutually_exclusive_group()
    choice.add_argument("--forbid-user-ca", action="store_true", help="不得出现 user 信任锚")
    choice.add_argument("--expect-user-ca", action="store_true", help="base-config 必须含 user 信任锚")
    args = parser.parse_args()
    if not args.artifact.is_file():
        fail(f"文件不存在：{args.artifact}")

    result = inspect_aab(args.artifact) if args.artifact.suffix == ".aab" else inspect_apk(args.artifact)
    scopes = result["scopes"]
    detail = "  ".join(
        f"{scope}=[{','.join(scopes[scope])}]" for scope in SCOPES if scope in scopes
    )
    print(f"网络安全配置 {result['resource']}：{detail or '未找到信任锚'}")

    if args.forbid_user_ca:
        if any("user" in anchors for anchors in scopes.values()):
            fail("正式包不得信任用户安装的 CA 证书")
        print("✓ 只信系统 CA")
    if args.expect_user_ca:
        if "user" not in scopes.get("base-config", []):
            fail("内测包的 base-config 未信任用户 CA，无法抓 HTTPS")
        print("✓ 信任用户 CA，可抓包")


if __name__ == "__main__":
    main()
