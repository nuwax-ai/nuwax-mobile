#!/usr/bin/env python3
"""Compare exported resources and the embedded Android/iOS runtime to the branch lock."""
import argparse
import json
import os
import plistlib
import re
import subprocess
from pathlib import Path
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parents[2]
APP_ID = os.environ.get("APPID") or os.environ.get("NUWAX_APPID") or "__UNI__8BF05E4"
MANIFEST = f"{APP_ID}/www/manifest.json"
ANDROID_RUNTIME = "assets/uni-app-x/version.json"


def require_version(label, actual, expected):
    if actual != expected:
        raise ValueError(f"{label} 版本不一致：实际 {actual!r}，锁定 {expected!r}")


def check_export(data, version):
    manifest = json.loads(data)
    if manifest.get("id") != APP_ID:
        raise ValueError(f"应用资源不属于 {APP_ID}")
    require_version("appResource compilerVersion", manifest["uni-app-x"]["compilerVersion"], version)


def check_android(data, version, build):
    metadata = json.loads(data)
    for field in ("hxVersion", "uniRuntimeVersion"):
        require_version(field, metadata[field], version)
    require_version("Android SDK build", str(metadata["devVersion"]["code"]), build)
    return metadata["devVersion"]


def check_ios(data, version):
    runtime = plistlib.loads(data)["uniapp-x"]
    require_version("iOS uniRuntimeVersion", runtime["uniRuntimeVersion"], version)
    if "hxVersion" in runtime:
        require_version("iOS hxVersion", runtime["hxVersion"], version)


def check_package(path, version, build):
    if path.is_dir() and path.suffix.lower() == ".app":
        check_ios((path / "Info.plist").read_bytes(), version)
        check_export((path / "uni-app-x/apps" / MANIFEST).read_bytes(), version)
        return
    with ZipFile(path) as package:
        if path.suffix.lower() == ".ipa":
            infos = [p for p in package.namelist() if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", p)]
            if len(infos) != 1:
                raise ValueError("IPA 需要唯一主应用")
            check_ios(package.read(infos[0]), version)
            base = infos[0].rsplit("/", 1)[0] + "/"
            check_export(package.read(base + "uni-app-x/apps/" + MANIFEST), version)
        else:
            base = "base/" if path.suffix.lower() == ".aab" else ""
            check_export(package.read(base + "assets/apps/" + MANIFEST), version)
            return check_android(package.read(base + ANDROID_RUNTIME), version, build)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--compare", action="store_true", help="依次提供云包、本地包，比较 arm64 运行库和宿主配置")
    parser.add_argument("--print-version", action="store_true", help="成功时只输出 SDK 版本")
    parser.add_argument("--resources", type=Path, help="app-android 或 app-ios 导出目录")
    parser.add_argument("--android-project", type=Path, help="解包后的 Android 原生工程")
    parser.add_argument("--ios-sdk", type=Path, help="解包后的 iOS SDK")
    parser.add_argument("artifacts", nargs="*", type=Path, help="本地或云端 APK / AAB / IPA")
    args = parser.parse_args()
    if args.compare and (len(args.artifacts) != 2 or
                         {p.suffix.lower() for p in args.artifacts} not in ({".apk"}, {".ipa"})):
        parser.error("--compare 需要两个 APK 或两个 IPA，云包在前")
    if not any(vars(args).values()):
        parser.error("请提供资源、原生工程或安装包")
    version = subprocess.check_output(
        ["node", ROOT / "scripts/resolve-package-profile.mjs", "locked-sdk"], text=True
    ).strip()
    build = json.loads((ROOT / "custom-base.lock.json").read_text())["androidSdkBuilds"].get(version)
    if os.getenv("NUWAX_HX_VERSION"):
        require_version("NUWAX_HX_VERSION", os.environ["NUWAX_HX_VERSION"], version)
    if args.resources:
        check_export((args.resources / MANIFEST).read_bytes(), version)
    if args.ios_sdk:
        check_ios((args.ios_sdk / "UniAppXDemo/UniAppXDemo/Info.plist").read_bytes(), version)
    runtime = None
    if args.android_project:
        libs = args.android_project.resolve().parent / "SDK/libs"
        with ZipFile(libs / "app-runtime-release.aar") as aar:
            runtime = check_android(aar.read(ANDROID_RUNTIME), version, build)
    for path in args.artifacts:
        metadata = check_package(path, version, build)
        if metadata:
            if runtime is not None and runtime != metadata:
                raise ValueError(f"{path.name} 与对照的 Android 运行时 devVersion 不一致")
            runtime = metadata
        print(f"✓ {path.name} 编译器和运行时一致")
    if args.compare:
        from compare_runtime import compare
        compare(*args.artifacts)
    print(version if args.print_version else f"✓ SDK {version}" + (f" / Android build {build}" if runtime else ""))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, BadZipFile, plistlib.InvalidFileException, subprocess.CalledProcessError) as error:
        raise SystemExit(f"SDK 校验失败：{error}") from None
