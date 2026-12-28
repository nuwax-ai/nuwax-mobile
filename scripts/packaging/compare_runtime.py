"""Compare two release artifacts after checking their SDK version metadata."""
import hashlib
import json
import os
import plistlib
import re
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZipFile


def android(apk):
    from android.check_apk_network_security import dump, find_aapt2, parse_xmltree

    if not (os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")):
        for directory in ("workspace/Android/sdk", "Library/Android/sdk", "/opt/homebrew/share/android-commandlinetools"):
            sdk = Path.home() / directory
            if (sdk / "build-tools").is_dir():
                os.environ["ANDROID_HOME"] = str(sdk)
                break
    manifest = parse_xmltree(dump(find_aapt2(), "xmltree", "--file", "AndroidManifest.xml", str(apk)))
    fields = {
        ("manifest",): ("package", "versionName", "versionCode"),
        ("manifest", "uses-sdk"): ("minSdkVersion", "targetSdkVersion"),
        ("manifest", "application"): ("debuggable", "largeHeap", "extractNativeLibs", "hardwareAccelerated"),
    }
    info = {name: value for node, name, value in manifest if name in fields.get(node, ())}
    if not info.get("package") or not info.get("targetSdkVersion"):
        raise ValueError(f"无法解析 {apk.name} 的 AndroidManifest.xml")
    info["hasDcloudDebugKey"] = any(node == ("manifest", "application", "meta-data")
                                    and name == "name" and value == "DCLOUD_DEBUG"
                                    for node, name, value in manifest)
    with ZipFile(apk) as package:
        libs = {n: hashlib.sha256(package.read(n)).hexdigest()
                for n in package.namelist() if n.startswith("lib/") and n.endswith(".so")}
        core = {name: libs[f"lib/arm64-v8a/{name}"] for name in ("libuniappx.so", "libuts-runtime.so")}
        info["nativeLibraries"] = len(libs)
        info["dexBytes"] = sum(f.file_size for f in package.infolist() if re.fullmatch(r"classes\d*\.dex", f.filename))
    return info, core, libs


def ios(ipa):
    with ZipFile(ipa) as package:
        plist = next(p for p in package.namelist() if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", p))
        data = plistlib.loads(package.read(plist))
        info = {k: data[k] for k in ("CFBundleIdentifier", "CFBundleShortVersionString", "CFBundleVersion")}
        info.update({k: data["uniapp-x"].get(k) for k in ("ipatype", "singleThread")})
        core = {}
        for name in ("DCloudUniappRuntime", "DCloudUTSFoundation"):
            binary = f"{plist.rsplit('/', 1)[0]}/Frameworks/{name}.framework/{name}"
            # 签名不同会改变文件哈希，比较 arm64 的 Mach-O 构建 UUID。
            with tempfile.NamedTemporaryFile() as file:
                file.write(package.read(binary))
                file.flush()
                uuids = subprocess.check_output(["dwarfdump", "--uuid", file.name], text=True)
            match = re.search(r"UUID: ([\da-fA-F-]+) \(arm64\)", uuids)
            if not match:
                raise ValueError(f"{name} 缺少 arm64 UUID")
            core[name] = match.group(1)
    return info, core, {}


def compare(cloud, local):
    inspect = android if cloud.suffix.lower() == ".apk" else ios
    left, left_core, left_libs = inspect(cloud)
    right, right_core, right_libs = inspect(local)
    report = dict(cloud=left, local=right, cloudRuntime=left_core, localRuntime=right_core)
    if inspect is android:
        common = left_libs.keys() & right_libs.keys()
        changed = sorted(n for n in common if left_libs[n] != right_libs[n])
        report.update(cloudOnly=sorted(left_libs.keys() - right_libs.keys()),
                      localOnly=sorted(right_libs.keys() - left_libs.keys()),
                      changedNativeLibraries=changed, matchingNativeLibraries=len(common) - len(changed))
    print(json.dumps(report, indent=2, ensure_ascii=False))
    if left_core != right_core:
        raise ValueError("arm64 核心运行库构建标识不同，请先核对 SDK 和产物处理流程")
    print("✓ arm64 核心运行库标识一致，性能对照还需同源码、同设备、同操作")
