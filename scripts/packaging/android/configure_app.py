#!/usr/bin/env python3
"""
配置 Android 离线宿主（官方 uniappxnativepackage）：
- applicationId / namespace = com.nuwax.app
- DCLOUD_UNI_APPID = __UNI__8BF05E4
- dcloud_appkey
- 从 settings / app / uniappx 去掉示例 UTS 模块依赖，只保留 uniappx + 我们的插件
- 默认 ENABLE_HX_DEBUG=1：拷贝 debug-server → app/libs + DCLOUD_DEBUG（HX 控制台 log）
"""
from __future__ import annotations

import json
import os
import re
import shutil
import struct
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from local_base_paths import default_android_esp_work

WORK = Path(os.environ.get("ANDROID_ESP_WORK", default_android_esp_work()))
PROJ = Path(os.environ.get("ANDROID_ESP_PROJECT", str(WORK / "project")))
PROJECT_ROOT = Path(__file__).resolve().parents[3]
APP_MANIFEST = json.loads((PROJECT_ROOT / "manifest.json").read_text())
APPID = os.environ.get("APPID", "__UNI__8BF05E4")
BUNDLE = os.environ.get("ANDROID_BUNDLE_ID", "com.nuwax.app")
APP_NAME = os.environ.get("APP_NAME", APP_MANIFEST["name"])
APP_VERSION_NAME = str(APP_MANIFEST.get("versionName", "")).strip()
try:
    APP_VERSION_CODE = int(APP_MANIFEST.get("versionCode", 0))
except (TypeError, ValueError) as exc:
    raise SystemExit("✗ manifest.json versionCode 必须为正整数") from exc
if not APP_VERSION_NAME:
    raise SystemExit("✗ manifest.json versionName 不能为空")
if APP_VERSION_CODE <= 0:
    raise SystemExit("✗ manifest.json versionCode 必须为正整数")
APPKEY = os.environ.get("DCLOUD_APPKEY")
if not APPKEY:
    raise SystemExit("✗ 未设置 DCLOUD_APPKEY（写到 scripts/local-secrets.env，已 gitignore）")
# 是否为 HBuilderX 自定义基座打入调试通道（debug-server + DCLOUD_DEBUG）。
# 默认开启；正式发行包请设 ENABLE_HX_DEBUG=0，否则可能提示「正在加载调试框架」。
ENABLE_HX_DEBUG = os.environ.get("ENABLE_HX_DEBUG", "1") != "0"
# R8 代码裁剪（minifyEnabled+shrinkResources+dontobfuscate，只裁剪不改名）。
# 默认关闭：DCloud 运行时反射重、官方无 keep 支持，属高风险；显式 NUWAX_ENABLE_R8=1 才开启。
# 开启后须真机全量冒烟（EasyCom/支付/OAuth/分享/定位/扫码/cmark/ESP）。
ENABLE_R8 = os.environ.get("NUWAX_ENABLE_R8", "0") == "1"
# 网络安全配置信任哪些 CA（抓包用）。云打包自动合并 nativeResources/android/res，离线打包需手动注入：
#   auto：base-config 只信系统 CA，debug-overrides 让 debuggable 包（调试基座 / debug 变体）信任用户 CA；
#   1   ：base-config 也信任用户 CA，供内测 Release 包用 Charles / ProxyPin 抓 HTTPS；
#   0   ：只信系统 CA 且不写 debug-overrides，正式包固定。
TRUST_USER_CA = (os.environ.get("NUWAX_ANDROID_TRUST_USER_CA") or "auto").strip().lower()
# Android 变体签名模式：release 时 debug/release 两个变体统一使用正式证书。
ANDROID_SIGNING_MODE = os.environ.get("ANDROID_SIGNING_MODE", "debug").strip().lower()
if ANDROID_SIGNING_MODE not in {"debug", "release"}:
    raise SystemExit("✗ ANDROID_SIGNING_MODE 仅支持 debug|release")
# 官方示例默认 compileSdk 36；本机需已装 platforms;android-36
COMPILE_SDK = int(os.environ.get("ANDROID_COMPILE_SDK", "36"))
TARGET_SDK = int(os.environ.get("ANDROID_TARGET_SDK", str(COMPILE_SDK)))
APP_RESOURCES_DIR = Path(
    os.environ.get(
        "APP_RESOURCES_DIR",
        PROJECT_ROOT / "unpackage/resources/app-android",
    )
)

SAMPLE_MODULES = [
    "test-invoke-network-api",
    "uni-getbatteryinfo",
    "uts-openSchema",
    "uts-progressNotification",
    "uts-get-native-view",
    "native-button",
    "native-time-picker",
    "uni-stat",
    "uni-openLocation",
    "uts-button",
    "uni-usercapturescreen",
    "uts-worker",
    "app-comm",
]

# 本地离线基座不需要的远程三方（网络不可达 / 非 ESP 配网必需）
# 个推 Maven 在部分网络下 TLS 握手失败，导致 assembleDebug 无法解析
OPTIONAL_REMOTE_DEPS = [
    r"implementation\s+'com\.getui:gtc-dcloud:[^']+'\s*(//[^\n]*)?\n",
    r"implementation\s*\(\s*'com\.getui:gtsdk:[^']+'\s*\)\s*\{[^}]*\}\s*(//[^\n]*)?\n",
    r'implementation\s+"com\.huawei\.hms:ads-lite:[^"]+"\s*\n',
    r"implementation\s+'com\.tencent\.map:[^']+'\s*\n",
    r"implementation\s+'com\.tencent\.map\.geolocation:[^']+'\s*\n",
    r"implementation\s+'com\.amap\.api:[^']+'\s*\n",
    # 支付插件自带 wechat-sdk aar，去掉远程同名依赖防 Duplicate class
    r'implementation\s+"com\.tencent\.mm\.opensdk:wechat-sdk-android:[^"]+"\s*\n',
]


def die(msg: str) -> None:
    print(f"✗ {msg}", file=sys.stderr)
    sys.exit(1)


def configure_settings() -> None:
    p = PROJ / "settings.gradle"
    text = p.read_text()
    # 动态读取已注入的 UTS 模块
    injected: set[str] = set()
    marker = WORK / "injected-uts-modules.txt"
    if marker.is_file():
        injected = {x.strip() for x in marker.read_text().splitlines() if x.strip()}
    keep = {"app", "uniappx"} | injected | {"uts-nuwax-esp-provisioning"}
    seen: set[str] = set()
    lines = []
    for line in text.splitlines():
        s = line.strip()
        # 本脚本上一轮注释掉的 include：模块名现在在 keep 中则恢复为有效 include，否则保留注释
        m_c = re.match(r"//\s*include\s+':([^']+)'", s)
        if m_c and "stripped by configure_app" in s:
            name = m_c.group(1)
            if name in keep:
                if name not in seen:
                    lines.append(f"include ':{name}'")
                    seen.add(name)
            else:
                if name not in seen:
                    lines.append(line)
                    seen.add(name)
            continue
        m = re.match(r"include\s+':([^']+)'", s)
        if m:
            name = m.group(1)
            if name in keep:
                if name not in seen:
                    lines.append(line)
                    seen.add(name)
            else:
                if name not in seen:
                    lines.append("// " + line + "  // stripped by configure_app")
                    seen.add(name)
            continue
        lines.append(line)
    # 补 keep 中尚未出现的模块（以有效 include 计数 seen 为准，避免旧注释被误判为已存在）
    for name in sorted(keep - {"app", "uniappx"}):
        if name not in seen:
            lines.append(f"include ':{name}'")
    text = "\n".join(lines) + "\n"
    text = re.sub(
        r'rootProject\.name\s*=\s*"[^"]*"',
        'rootProject.name = "nuwax-mobile-android-base"',
        text,
    )
    p.write_text(text)
    print(f"✓ settings.gradle 精简 + UTS 模块 {sorted(keep - {'app', 'uniappx'})}")


def configure_remote_deps(gradle_path: Path) -> None:
    """清理可选依赖，并保证视频播放器依赖可用。"""
    if not gradle_path.is_file():
        return
    text = gradle_path.read_text()
    original = text
    for pat in OPTIONAL_REMOTE_DEPS:
        text = re.sub(pat, "", text)
    # 旧脚本曾从复用的 5.34 宿主删除播放器。按该版官方示例补齐，其他版本沿用 SDK 声明。
    if PROJ.resolve().parent.name.endswith("-5.34"):
        for artifact in ("media3-exoplayer", "media3-exoplayer-hls"):
            coordinate = f"androidx.media3:{artifact}:"
            if coordinate not in text:
                text = text.replace("dependencies {", f'dependencies {{\n    implementation "{coordinate}1.8.0"', 1)
    if text != original:
        gradle_path.write_text(text)
        print(f"✓ 配置远程依赖: {gradle_path.relative_to(PROJ)}")


def is_perf_host_534() -> bool:
    """只对已核对过云包的独立 5.34 性能宿主应用差异配置。"""
    if os.environ.get("NUWAX_ANDROID_PERF") != "1" or not PROJ.resolve().parent.name.endswith("-5.34"):
        return False
    if PROJ.resolve().parent.parent != (PROJECT_ROOT / "out/perf-packages/work/android").resolve():
        die("性能包必须使用独立 Android 宿主")
    return True


def configure_perf_modules() -> None:
    """清理独立性能宿主中与已排除的 AAR 配套的注册和依赖。"""
    if not is_perf_host_534():
        return
    # 新代码依赖被裁掉的模块时，不能继续沿用缓存宿主。
    usage = re.compile(
        rb"live-?player|qplayer2|com\.qiniu\.player|com\.(?:meishu|czhj|dcloudym)\."
        rb"|facialRecognitionVerify|DCloudUniFacialVerify|com\.alipay\.alipaysecuritysdk\."
        rb"|uni-?verify|com\.g\.gysdk\.|DCloudUniAd\.|androidx\.(?:activity\.)?compose\.", re.I,
    )
    for source in APP_RESOURCES_DIR.rglob("*.kt"):
        used = usage.search(source.read_bytes())
        if used:
            die(f"{source.name} 引用了 {used[0].decode()}，请重新核对性能包依赖")

    gradle = PROJ / "app/build.gradle"
    text = gradle.read_text()
    if "'**/uni-live-player-release.aar'" not in text:
        die("未找到 SDK 性能包排除清单")
    # 1.5.0 (150) 云包的 libbarhopper_v3.so 来自 ML Kit 17.3.0。
    barcode = 'implementation "com.google.mlkit:barcode-scanning:17.3.0"'
    text = text.replace('implementation "com.google.mlkit:barcode-scanning:17.2.0"', barcode)
    if text.count(barcode) != 1:
        die("扫码依赖已变更，请重新核对云包版本")
    # 个推间接引入的卓信 ID 需要与云包的 libzxprotect.so 同版。
    zxid = 'implementation "com.zxid.sdk:sdk-prod-channel-getui:3.3.7.58976"'
    if "com.zxid.sdk:sdk-prod-channel-getui:" not in text:
        text = text.replace(barcode, f"{barcode}\n    {zxid}")
    if text.count(zxid) != 1:
        die("卓信 ID 依赖已变更，请重新核对云包版本")
    # 组件注册、组件 AAR 和独立的七牛依赖必须同步移除。保留 video 所用的 Media3。
    for registration in (
        "DCloudUniLivePlayer.UniLivePlayerExtApiComponentsRegister",
        "DCloudUniAd.AdComponent",
        "DCloudUniVerify.UniVerifyExtApiPagesRegister",
    ):
        text = re.sub(rf"(?m)^[ \t]*'.*{re.escape(registration)}.*' *\+ *\n", "", text)
        if registration in text:
            die(f"SDK 注册格式变化，请核对 {registration}")
    text = re.sub(r'(?m)^[ \t]*implementation "com\.qiniu:(?:qplayer2-core|happy-dns):[^"\n]+"[ \t]*\n', "", text)
    if "DCloudUniLivePlayer" in text or "com.qiniu:qplayer2-core:" in text:
        die("SDK 直播播放器依赖格式变化，请核对宿主清单")
    gradle.write_text(text)


def confine_leakcanary_to_debug(gradle_path: Path) -> None:
    """
    官方示例把 LeakCanary 写成 implementation，assembleRelease 会打进非 debuggable 包，
    启动即抛：java.lang.Error: LeakCanary in non-debuggable build（表现为闪退）。
    改为 debugImplementation，Debug 联调仍可用，Release/发测试包不再包含。
    """
    if not gradle_path.is_file():
        return
    text = gradle_path.read_text()
    # 已是 debugImplementation 则跳过；仅改仍挂在 implementation 上的 leakcanary
    text2, n = re.subn(
        r'(?m)^(?P<indent>\s*)implementation(?P<rest>\s+[\'"]com\.squareup\.leakcanary:[^\'"]+[\'"])',
        r"\g<indent>debugImplementation\g<rest>",
        text,
    )
    if n:
        gradle_path.write_text(text2)
        print(
            f"✓ LeakCanary → debugImplementation（{n} 处）: "
            f"{gradle_path.relative_to(PROJ)}"
        )
    elif "leakcanary" in text.lower():
        print(f"✓ LeakCanary 已是 debug 范围: {gradle_path.relative_to(PROJ)}")


def hide_leakcanary_launcher_entry() -> None:
    """保留 Debug 泄漏检测，但不让 LeakCanary 在桌面创建“Leaks”入口。"""
    values_dir = PROJ / "app" / "src" / "debug" / "res" / "values"
    values_dir.mkdir(parents=True, exist_ok=True)
    target = values_dir / "nuwax_leakcanary.xml"
    target.write_text(
        """<?xml version="1.0" encoding="utf-8"?>
<resources>
    <bool name="leak_canary_add_launcher_icon">false</bool>
    <bool name="leak_canary_add_dynamic_shortcut">false</bool>
</resources>
"""
    )
    print("✓ LeakCanary 保留检测能力，已隐藏桌面图标与动态快捷方式")


def strip_project_deps(gradle_path: Path) -> None:
    if not gradle_path.is_file():
        return
    text = gradle_path.read_text()
    # 读取已注入的 UTS 模块
    injected: list[str] = []
    marker = WORK / "injected-uts-modules.txt"
    if marker.is_file():
        injected = [x.strip() for x in marker.read_text().splitlines() if x.strip()]
    if not injected:
        injected = ["uts-nuwax-esp-provisioning"]
    # app/build.gradle 的本地 project 依赖只应保留：运行时模块 uniappx + 已注入的 UTS 模块。
    # 其余 implementation project(':...')（DCloud 示例 test-*/native-*/uni-*/app-comm，或
    # vdom/vapor 两线共享 work 树时另一线残留的 uts-* 插件）对应的模块在 settings.gradle 已被
    # configure_settings 裁掉 → Gradle "Project with path ':...' could not be found"。
    # 按 keep 集全量裁剪，使依赖与 settings.gradle 自校正（不再逐个列清单，免漏）。
    keep = {"uniappx"} | set(injected)
    for dep in re.findall(r"implementation\s+project\(':[^']+'\)", text):
        m = re.search(r"':([^']+)'", dep)
        if m and m.group(1) not in keep:
            text = re.sub(rf"[ \t]*{re.escape(dep)}[ \t]*\n", "\n", text)
    # 确保注入的 UTS 模块依赖存在
    for name in injected:
        needle = f"implementation project(':{name}')"
        if needle not in text and "dependencies {" in text:
            text = text.replace(
                "dependencies {",
                f"dependencies {{\n    {needle}",
                1,
            )
    gradle_path.write_text(text)
    print(f"✓ 精简依赖: {gradle_path.relative_to(PROJ)}")


def configure_release_signing(text: str) -> str:
    """为 debug/release 变体确定性配置签名，不把密码写入工程。"""
    marker_pattern = re.compile(
        r"\n\s*// BEGIN NUWAX RELEASE SIGNING.*?"
        r"// END NUWAX RELEASE SIGNING\s*\n",
        flags=re.DOTALL,
    )
    text = marker_pattern.sub("\n", text)

    signing_name = "debug"
    if ANDROID_SIGNING_MODE == "release":
        required = [
            "ANDROID_RELEASE_STORE_FILE",
            "ANDROID_RELEASE_STORE_PASSWORD",
            "ANDROID_RELEASE_KEY_ALIAS",
            "ANDROID_RELEASE_KEY_PASSWORD",
        ]
        missing = [name for name in required if not os.environ.get(name)]
        if missing:
            die(f"正式签名配置缺失: {', '.join(missing)}")
        store_file = Path(os.environ["ANDROID_RELEASE_STORE_FILE"]).expanduser()
        if not store_file.is_file():
            die(f"正式签名证书不存在: {store_file}")
        signing_block = """
    // BEGIN NUWAX RELEASE SIGNING — values are read from process environment
    signingConfigs {
        release {
            storeFile file(System.getenv("ANDROID_RELEASE_STORE_FILE"))
            storePassword System.getenv("ANDROID_RELEASE_STORE_PASSWORD")
            keyAlias System.getenv("ANDROID_RELEASE_KEY_ALIAS")
            keyPassword System.getenv("ANDROID_RELEASE_KEY_PASSWORD")
            storeType System.getenv("ANDROID_RELEASE_STORE_TYPE") ?: "JKS"
        }
    }
    // END NUWAX RELEASE SIGNING
"""
        signing_name = "release"

    def _set_signing(m: re.Match[str]) -> str:
        block = re.sub(
            r"^[ \t]*signingConfig[ \t]+signingConfigs\.(?:debug|release)[ \t]*\n?",
            "",
            m.group(0),
            flags=re.MULTILINE,
        )
        return re.sub(
            r"((?:debug|release)\s*\{\s*\n)",
            rf"\1            signingConfig signingConfigs.{signing_name}\n",
            block,
            count=1,
        )

    text, release_count = re.subn(
        r"release\s*\{[^{}]*\}",
        _set_signing,
        text,
        count=1,
    )
    if release_count != 1:
        die("app/build.gradle 缺少可识别的 release buildType")
    text, debug_count = re.subn(
        r"debug\s*\{[^{}]*\}",
        _set_signing,
        text,
        count=1,
    )
    if debug_count == 0:
        text = text.replace(
            "    buildTypes {",
            "    buildTypes {\n"
            "        debug {\n"
            f"            signingConfig signingConfigs.{signing_name}\n"
            "        }",
            1,
        )
    if ANDROID_SIGNING_MODE == "release":
        if "buildTypes {" not in text:
            die("app/build.gradle 缺少 buildTypes，无法配置正式签名")
        text = text.replace("    buildTypes {", signing_block + "\n    buildTypes {", 1)
    print(f"✓ debug/release signingConfig=signingConfigs.{signing_name}")
    return text


def configure_app_gradle() -> None:
    p = PROJ / "app" / "build.gradle"
    text = p.read_text()
    # 同时覆盖官方模板与已有工作副本中的旧包名，确保包名迁移后再次构建即可生效。
    text = re.sub(r"namespace\s+['\"][^'\"]+['\"]", f"namespace '{BUNDLE}'", text, count=1)
    text = re.sub(
        r"applicationId\s+['\"][^'\"]+['\"]",
        f'applicationId "{BUNDLE}"',
        text,
        count=1,
    )
    # minSdk 至少 26（ESP 插件要求）
    text = re.sub(r"minSdk\s+\d+", "minSdk 26", text, count=1)
    # 1.5.0 云包的目标版本为 32，编译仍使用本机的 SDK。普通发行包和基座保持原设置。
    perf = is_perf_host_534()
    target_sdk = 32 if perf else TARGET_SDK
    text = re.sub(r"compileSdk\s+\d+", f"compileSdk {COMPILE_SDK}", text, count=1)
    text, count = re.subn(r"targetSdk\s+\d+", f"targetSdk {target_sdk}", text, count=1)
    if perf and not count:
        die("app/build.gradle 缺少可识别的 targetSdk")
    # 仅供同机对照的 APK 不上架。保留其它 lintVital 检查。
    target_lint = "    lint { warning 'ExpiredTargetSdkVersion' }"
    if perf and target_lint not in text:
        text, count = re.subn(r"(?m)^android\s*\{", r"\g<0>" + "\n" + target_lint, text, count=1)
        if not count:
            die("app/build.gradle 缺少 android 配置块")
    # 由 AGP 同时设置 ZIP 压缩和 Manifest 的 extractNativeLibs，避免仅改清单。
    if perf and "useLegacyPackaging" not in text:
        text, count = re.subn(
            r"(?m)^[ \t]*packaging\s*\{",
            r"\g<0>" + "\n        jniLibs { useLegacyPackaging = true }",
            text, count=1,
        )
        if not count:
            die("app/build.gradle 缺少 packaging 配置块")
    if perf and not re.search(r"\buseLegacyPackaging\s*=\s*true\b", text):
        die("请核对性能宿主的 jniLibs.useLegacyPackaging 配置")
    if perf:
        # 示例 Activity 已换成 AppCompat 跳板，删除示例的 Compose 依赖。保留普通 Material 和 activity-ktx。
        text = re.sub(
            r"(?m)^[ \t]*implementation[ \t]+(?:platform\(libs\.androidx\.compose\.bom\)|"
            r"libs\.androidx\.(?:activity\.compose|material3|ui(?:\.graphics|\.tooling\.preview)?))[ \t]*\n",
            "", text,
        )
    # 仅打 arm64-v8a：真机唯一需要的目标 ABI；去掉 armeabi-v7a/x86/x86_64 等约 127MB 死重量原生库。
    if "abiFilters 'arm64-v8a'" not in text and 'abiFilters "arm64-v8a"' not in text:
        text = re.sub(
            r"(targetSdk\s+\d+\s*\n)",
            r"\1        ndk {\n            abiFilters 'arm64-v8a'\n        }\n",
            text,
            count=1,
        )
    # manifest.json 是应用版本的唯一来源，避免离线宿主保留 SDK 示例版本。
    text = re.sub(
        r"versionCode\s+\d+", f"versionCode {APP_VERSION_CODE}", text, count=1
    )
    text = re.sub(
        r"versionName\s+['\"][^'\"]*['\"]",
        f'versionName "{APP_VERSION_NAME}"',
        text,
        count=1,
    )
    text = configure_release_signing(text)
    p.write_text(text)
    print(
        f"✓ app applicationId/namespace={BUNDLE} "
        f"versionName={APP_VERSION_NAME} versionCode={APP_VERSION_CODE} "
        f"minSdk=26 compileSdk={COMPILE_SDK} targetSdk={target_sdk}"
    )


def configure_manifest() -> None:
    # uniappx module manifest
    p = PROJ / "uniappx" / "src" / "main" / "AndroidManifest.xml"
    text = p.read_text()
    text = re.sub(
        r'android:name="DCLOUD_UNI_APPID"\s+android:value="[^"]*"',
        f'android:name="DCLOUD_UNI_APPID" android:value="{APPID}"',
        text,
    )
    # dcloud_appkey
    if "dcloud_appkey" not in text and "DCLOUD_APPKEY" not in text:
        text = text.replace(
            "</application>",
            f'        <meta-data android:name="dcloud_appkey" android:value="{APPKEY}" />\n    </application>',
        )
    else:
        text = re.sub(
            r'android:name="dcloud_appkey"\s+android:value="[^"]*"',
            f'android:name="dcloud_appkey" android:value="{APPKEY}"',
            text,
        )
        text = re.sub(
            r'android:name="DCLOUD_APPKEY"\s+android:value="[^"]*"',
            f'android:name="DCLOUD_APPKEY" android:value="{APPKEY}"',
            text,
        )
    # scheme
    text = text.replace("hellouniappx", "nuwax")
    text = text.replace("uniappxhello", "nuwaxapp")
    text = text.replace(
        '@style/UniAppX.Activity.DefaultTheme',
        '@style/Theme.Nuwax.UniAppContent',
    )
    p.write_text(text)
    print(f"✓ uniappx AndroidManifest appid={APPID} dcloud_appkey=***")


def configure_app_manifest() -> None:
    """沿用普通基座的定位配置，性能包还要合并项目清单并移除离线 SDK 附加权限。"""
    project_manifest = ET.parse(PROJECT_ROOT / "AndroidManifest.xml").getroot()
    host = PROJ / "app" / "src" / "main" / "AndroidManifest.xml"
    android = "{http://schemas.android.com/apk/res/android}"
    tools = "{http://schemas.android.com/tools}"
    ET.register_namespace("android", android[1:-1])
    ET.register_namespace("tools", tools[1:-1])
    tree = ET.parse(host)
    root = tree.getroot()
    aligned = is_perf_host_534()
    permissions = {p.get(android + "name"): p for p in project_manifest.findall("uses-permission")}
    if aligned:
        application = root.find("application")
        if application is None:
            die("性能宿主 AndroidManifest.xml 缺少 application")
        application.set(android + "largeHeap", "true")
        # 5.34 对照云包。显式项目声明优先，其他 SDK AAR 通过 Manifest Merger 排除。
        for suffix in ("ACCESS_LOCATION_EXTRA_COMMANDS", "BODY_SENSORS", "CHANGE_NETWORK_STATE",
                       "CHANGE_WIFI_STATE", "READ_CALENDAR", "READ_CONTACTS", "SCHEDULE_EXACT_ALARM",
                       "USE_BIOMETRIC", "USE_FINGERPRINT", "WRITE_CALENDAR", "WRITE_CONTACTS"):
            name = "android.permission." + suffix
            permissions.setdefault(name, ET.Element("uses-permission", {android + "name": name, tools + "node": "remove"}))
    for name, source in permissions.items():
        if not aligned and name not in ("android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION"):
            continue
        for current in root.findall("uses-permission"):
            if current.get(android + "name") == name:
                root.remove(current)
        root.insert(0, source)
    tree.write(host, encoding="utf-8", xml_declaration=True)


def upsert_style(
    resources: ET.Element,
    name: str,
    parent: str,
    items: dict[str, str],
) -> None:
    """新增或更新 Android style，并保持脚本重复执行时结果稳定。"""
    style = next(
        (node for node in resources.findall("style") if node.get("name") == name),
        None,
    )
    if style is None:
        style = ET.SubElement(resources, "style", {"name": name, "parent": parent})
    else:
        style.set("parent", parent)

    existing = {node.get("name"): node for node in style.findall("item")}
    for item_name, value in items.items():
        node = existing.get(item_name)
        if node is None:
            node = ET.SubElement(style, "item", {"name": item_name})
        node.text = value


def write_resources_xml(path: Path, root: ET.Element) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    ET.indent(root, space="    ")
    ET.ElementTree(root).write(path, encoding="utf-8", xml_declaration=True)


def configure_app_name() -> None:
    """让离线 Android 宿主使用 manifest.json 中的应用显示名称。"""
    strings_path = PROJ / "app/src/main/res/values/strings.xml"
    if strings_path.is_file():
        tree = ET.parse(strings_path)
        resources = tree.getroot()
    else:
        resources = ET.Element("resources")

    app_name = next(
        (
            node
            for node in resources.findall("string")
            if node.get("name") == "app_name"
        ),
        None,
    )
    if app_name is None:
        app_name = ET.SubElement(resources, "string", {"name": "app_name"})
    app_name.text = APP_NAME
    write_resources_xml(strings_path, resources)
    print(f"✓ Android 应用名称={APP_NAME}")


def configure_splash_screen() -> None:
    """
    把 appResource 中的 Splash 图片注入离线 Android 宿主。

    manifest.json 的 splashScreens 属于云打包配置；离线 SDK 不会自动把这些
    Web 资源转换为 Android drawable/theme，因此 android:tester 必须显式同步。
    """
    src_root = APP_RESOURCES_DIR / APPID / "www/static/splash"
    res_root = PROJ / "app/src/main/res"
    densities = ("xhdpi", "xxhdpi", "xxxhdpi")

    required = [src_root / f"launch-{density}.png" for density in densities]
    required += [src_root / f"icon-{density}.png" for density in densities]
    missing = [str(path) for path in required if not path.is_file()]
    if missing:
        die("缺少 Android 启动页资源：\n  " + "\n  ".join(missing))

    for density in densities:
        drawable = res_root / f"drawable-{density}"
        drawable.mkdir(parents=True, exist_ok=True)
        shutil.copy2(
            src_root / f"launch-{density}.png",
            drawable / "nuwax_splash_screen.png",
        )
        shutil.copy2(
            src_root / f"icon-{density}.png",
            drawable / "nuwax_splash_icon.png",
        )

    drawable_root = res_root / "drawable"
    drawable_root.mkdir(parents=True, exist_ok=True)
    (drawable_root / "nuwax_splash_background.xml").write_text(
        """<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item>
        <shape android:shape="rectangle">
            <solid android:color="#FFFFFF" />
        </shape>
    </item>
    <item>
        <bitmap
            android:gravity="center"
            android:src="@drawable/nuwax_splash_screen" />
    </item>
</layer-list>
"""
    )

    themes_path = res_root / "values/themes.xml"
    tree = ET.parse(themes_path)
    resources = tree.getroot()
    upsert_style(
        resources,
        "Theme.Uniappxnativepackage",
        "Theme.AppCompat.Light",
        {
            "android:windowBackground": "@drawable/nuwax_splash_background",
            "android:windowNoTitle": "true",
        },
    )
    # 业务 Activity 不再使用带 Logo 的背景；避免系统启动屏退出后再出现一遍 Logo。
    upsert_style(
        resources,
        "Theme.Nuwax.UniAppContent",
        "@style/UniAppX.Activity.DefaultTheme",
        {"android:windowBackground": "@android:color/white"},
    )
    write_resources_xml(themes_path, resources)

    values_v31 = ET.Element("resources")
    upsert_style(
        values_v31,
        "Theme.Uniappxnativepackage",
        "Theme.AppCompat.Light",
        {
            "android:windowSplashScreenBackground": "#FFFFFF",
            "android:windowSplashScreenAnimatedIcon": "@drawable/nuwax_splash_icon",
            "android:windowSplashScreenIconBackgroundColor": "#FFFFFF",
            "android:windowBackground": "@android:color/white",
            "android:windowNoTitle": "true",
        },
    )
    write_resources_xml(res_root / "values-v31/themes.xml", values_v31)
    print("✓ Android Splash 已注入 drawable/theme（Android 12+ 与低版本）")


def configure_launcher_icon() -> None:
    """把项目应用图标注入离线 Android 宿主，替换 SDK 示例机器人图标。"""
    src_root = APP_RESOURCES_DIR / APPID / "www/static/app-icon"
    res_root = PROJ / "app/src/main/res"
    densities = ("mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi")

    required = [src_root / f"launcher-{density}.png" for density in densities]
    required.append(src_root / "launcher-adaptive-foreground.png")
    missing = [str(path) for path in required if not path.is_file()]
    if missing:
        die("缺少 Android 应用图标资源：\n  " + "\n  ".join(missing))

    for density in densities:
        mipmap = res_root / f"mipmap-{density}"
        mipmap.mkdir(parents=True, exist_ok=True)
        for old_icon in (
            mipmap / "ic_launcher.webp",
            mipmap / "ic_launcher.png",
            mipmap / "ic_launcher_round.webp",
            mipmap / "ic_launcher_round.png",
        ):
            if old_icon.is_file():
                old_icon.unlink()
        shutil.copy2(src_root / f"launcher-{density}.png", mipmap / "ic_launcher.png")
        shutil.copy2(
            src_root / f"launcher-{density}.png",
            mipmap / "ic_launcher_round.png",
        )

    adaptive_dir = res_root / "drawable-xxxhdpi"
    adaptive_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(
        src_root / "launcher-adaptive-foreground.png",
        adaptive_dir / "nuwax_launcher_foreground.png",
    )

    colors_path = res_root / "values/colors.xml"
    colors_tree = ET.parse(colors_path)
    colors = colors_tree.getroot()
    background = next(
        (
            node
            for node in colors.findall("color")
            if node.get("name") == "nuwax_launcher_background"
        ),
        None,
    )
    if background is None:
        background = ET.SubElement(
            colors,
            "color",
            {"name": "nuwax_launcher_background"},
        )
    background.text = "#EFEDFB"
    write_resources_xml(colors_path, colors)

    adaptive_xml = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/nuwax_launcher_background" />
    <foreground android:drawable="@drawable/nuwax_launcher_foreground" />
</adaptive-icon>
"""
    anydpi = res_root / "mipmap-anydpi-v26"
    anydpi.mkdir(parents=True, exist_ok=True)
    (anydpi / "ic_launcher.xml").write_text(adaptive_xml)
    (anydpi / "ic_launcher_round.xml").write_text(adaptive_xml)
    print("✓ Android 应用图标已注入 legacy/adaptive launcher 资源")


def configure_push_notification_icons() -> None:
    """把通用 UniPush 通道的推送图标注入离线 Android 宿主。

    厂商通道由各厂商 SDK 渲染；没有对应厂商通道的设备（三星、Pixel 等）
    会回落到 DCloudChannelID，并按资源名读取 ``drawable/push_small`` 与
    ``drawable/push``。离线 SDK 自带同名资源，因此两者都必须由 App 主模块
    覆盖：

    - ``push_small``：状态栏 / 通知卡左侧小图标，使用圆形透明底的彩色
      女娲 Logo。三星 One UI 会原样显示彩色；原生 Android 会对其重新着
      色，圆形 alpha 着色后仍是一个白色圆球。
    - ``push``：透明占位，阻止 DCloud 在通知内容区右侧展示大图。

    资源由 ``scripts/generate-android-push-icons.sh`` 生成。
    """
    src_root = PROJECT_ROOT / "nativeResources/android/res"
    res_root = PROJ / "app/src/main/res"
    small_sizes = {
        "ldpi": 18,
        "mdpi": 24,
        "hdpi": 36,
        "xhdpi": 48,
        "xxhdpi": 72,
        "xxxhdpi": 96,
    }
    large_sizes = {
        "ldpi": 48,
        "mdpi": 64,
        "hdpi": 96,
        "xhdpi": 128,
        "xxhdpi": 192,
    }

    for resource_name, sizes in (("push_small", small_sizes), ("push", large_sizes)):
        for density, expected_size in sizes.items():
            source = src_root / f"drawable-{density}/{resource_name}.png"
            if not source.is_file():
                die(f"缺少 Android 推送图标：{source}")

            header = source.read_bytes()[:26]
            if (
                len(header) < 26
                or header[:8] != b"\x89PNG\r\n\x1a\n"
                or header[12:16] != b"IHDR"
            ):
                die(f"Android 推送图标不是有效 PNG：{source}")
            width, height = struct.unpack(">II", header[16:24])
            color_type = header[25]
            if (width, height) != (expected_size, expected_size):
                die(
                    f"Android 推送图标尺寸错误：{source} "
                    f"应为 {expected_size}x{expected_size}，实际 {width}x{height}"
                )
            if color_type not in (4, 6):
                die(f"Android 推送图标必须包含 Alpha 通道：{source}")

            destination_dir = res_root / f"drawable-{density}"
            destination_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, destination_dir / f"{resource_name}.png")

    print("✓ Android 通用推送图标已注入 drawable/push_small + drawable/push")


NSC_SOURCE = PROJECT_ROOT / "nativeResources/android/res/xml/network_security_config.xml"
NSC_XML_PATH = Path("app/src/main/res/xml/network_security_config.xml")
NSC_MANIFEST_ATTR = 'android:networkSecurityConfig="@xml/network_security_config"'
TRUST_USER_CA_SUMMARY = {
    "auto": "只信系统 CA，debuggable 包信任用户 CA",
    "1": "base-config 信任用户 CA（内测包抓包）",
    "0": "只信系统 CA（正式包）",
}


def render_network_security_config(mode: str = TRUST_USER_CA) -> str:
    """按信任用户 CA 的模式改写共用源，返回要写进离线宿主的 XML 文本。

    云打包自动合并 ``nativeResources/android/res``；离线打包没有这一步，由本函数替代。
    ``auto`` 原样输出（``<debug-overrides>`` 只对 debuggable 包生效）；``1`` 让 ``<base-config>``
    也信任用户安装的 CA，供内测 Release 包抓 HTTPS；``0`` 删除全部 user 锚点与
    ``<debug-overrides>``，供正式包使用。
    """
    if mode not in TRUST_USER_CA_SUMMARY:
        die(f"NUWAX_ANDROID_TRUST_USER_CA 只支持 auto、0、1，当前={mode}")
    if not NSC_SOURCE.is_file():
        die(f"缺少 Android 网络安全配置：{NSC_SOURCE}")

    tree = ET.parse(NSC_SOURCE)
    root = tree.getroot()
    if root.tag != "network-security-config":
        die(f"{NSC_SOURCE} 根节点必须是 <network-security-config>")
    base = root.find("base-config")
    anchors = base.find("trust-anchors") if base is not None else None
    if anchors is None:
        die(f"{NSC_SOURCE} 缺少 <base-config><trust-anchors>")

    if mode == "1":
        if not any(item.get("src") == "user" for item in anchors.findall("certificates")):
            ET.SubElement(anchors, "certificates", {"src": "user"})
    elif mode == "0":
        # 先取出全部节点再删，避免边遍历边改子节点列表。
        for parent in list(root.iter()):
            for child in list(parent):
                if child.tag == "debug-overrides" or (
                    child.tag == "certificates" and child.get("src") == "user"
                ):
                    parent.remove(child)

    ET.indent(tree, space="    ")
    return '<?xml version="1.0" encoding="utf-8"?>\n' + ET.tostring(root, encoding="unicode") + "\n"


def configure_network_security_config(project: Path, mode: str = TRUST_USER_CA) -> None:
    """把共用源按模式写进离线宿主，并在宿主 application 上引用它。

    XML 每次都重新生成：离线 SDK 工作副本会在内测包与正式包之间复用，上一轮写入的
    user 锚点必须能被这一轮覆盖。清单上的引用只插一次（幂等）。
    """
    xml_path = project / NSC_XML_PATH
    xml_path.parent.mkdir(parents=True, exist_ok=True)
    xml_path.write_text(render_network_security_config(mode), encoding="utf-8")

    manifest = project / "app/src/main/AndroidManifest.xml"
    text = manifest.read_text(encoding="utf-8")
    if NSC_MANIFEST_ATTR not in text:
        if "android:networkSecurityConfig" in text:
            die(f"{manifest} 已声明其它 networkSecurityConfig，请先清理")
        if text.count("<application") != 1:
            die(f"{manifest} 找不到唯一的 <application> 节点")
        manifest.write_text(
            text.replace("<application", f"<application {NSC_MANIFEST_ATTR}", 1),
            encoding="utf-8",
        )
    print(f"✓ Android 网络安全配置已注入：{TRUST_USER_CA_SUMMARY[mode]}")


def find_debug_server_aar() -> Path | None:
    """在离线 SDK 中定位 debug-server-release.aar（HX 日志/资源同步依赖）。"""
    candidates = [
        WORK / "sdk-root" / "SDK" / "libs" / "debug-server-release.aar",
        # project/app → ../../SDK/libs（官方示例相对路径）
        PROJ / ".." / "SDK" / "libs" / "debug-server-release.aar",
    ]
    for c in candidates:
        if c.is_file():
            return c.resolve()
    return None


def enable_hx_debug_channel() -> None:
    """
    按官方「原生联调」为自定义调试基座打入 HX 控制台通道：
    1) 复制 debug-server-release.aar → app/libs（主模块 fileTree 会打进包）
    2) app Manifest 写入 DCLOUD_DEBUG=true
    SDK/libs 的 fileTree 仍 exclude debug-server，避免与广告排除策略纠缠；正式包用 ENABLE_HX_DEBUG=0。
    """
    app_libs = PROJ / "app" / "libs"
    app_manifest = PROJ / "app" / "src" / "main" / "AndroidManifest.xml"
    dest_aar = app_libs / "debug-server-release.aar"

    if not ENABLE_HX_DEBUG:
        # 关闭时移除残留，避免误带进「正式向」本地包
        if dest_aar.is_file():
            dest_aar.unlink()
            print("✓ 已移除 app/libs/debug-server-release.aar（ENABLE_HX_DEBUG=0）")
        if app_manifest.is_file():
            text = app_manifest.read_text()
            text2 = re.sub(
                r'\s*<meta-data\s+android:name="DCLOUD_DEBUG"\s+android:value="[^"]*"\s*/>\s*',
                "\n",
                text,
            )
            if text2 != text:
                app_manifest.write_text(text2)
                print("✓ 已移除 app Manifest DCLOUD_DEBUG（ENABLE_HX_DEBUG=0）")
        return

    src = find_debug_server_aar()
    if src is None:
        die(
            "找不到 debug-server-release.aar（ENABLE_HX_DEBUG=1）。"
            "请确认离线 SDK 含 SDK/libs/debug-server-release.aar，或设 ENABLE_HX_DEBUG=0"
        )
    app_libs.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dest_aar)
    print(f"✓ 已复制 debug-server → app/libs/ ({src})")

    if not app_manifest.is_file():
        die(f"找不到 {app_manifest}")
    text = app_manifest.read_text()
    if 'android:name="DCLOUD_DEBUG"' in text:
        text = re.sub(
            r'android:name="DCLOUD_DEBUG"\s+android:value="[^"]*"',
            'android:name="DCLOUD_DEBUG" android:value="true"',
            text,
        )
    else:
        if "</application>" not in text:
            die("app AndroidManifest 缺少 </application>，无法写入 DCLOUD_DEBUG")
        text = text.replace(
            "</application>",
            '        <!-- HX 自定义基座：控制台 log / 资源同步（正式发行请 ENABLE_HX_DEBUG=0） -->\n'
            '        <meta-data android:name="DCLOUD_DEBUG" android:value="true"/>\n'
            "    </application>",
        )
    app_manifest.write_text(text)
    print("✓ app AndroidManifest DCLOUD_DEBUG=true")


def patch_sdk_libs_excludes(gradle_path: Path) -> None:
    """官方示例 SDK/libs 含广告等可选 AAR；本地配网基座排除以免缺 HMS 资源导致 aapt 失败。
    仍 exclude debug-server：调试通道改由 app/libs 显式拷贝（见 enable_hx_debug_channel）。
    """
    if not gradle_path.is_file():
        return
    text = gradle_path.read_text()
    # 规范化 exclude 列表：广告 SDK（App 无广告）+ 未用的直播/画布/阿里人脸安全。
    excludes = [
        "'**/debug-server-release.aar'",
        "'**/beizi_fusion_sdk_*.aar'", "'**/uniad_bz_adapter_*.aar'", "'**/uniad_bz-adapter*.aar'",
        "'**/uniad-*.aar'", "'**/uni-ad-*.aar'", "'**/Baidu_MobAds_SDK.aar'", "'**/GDTSDK*.aar'",
        "'**/ks_adsdk*.aar'", "'**/Funlink_adapter_uniad*.aar'", "'**/advista-uniad*.aar'",
        "'**/mm_adapter_uniad*.aar'", "'**/open_ad_sdk*.aar'", "'**/wm_ad_sdk*.aar'", "'**/windAd.aar'",
        "'**/octopus_ad_sdk*.aar'", "'**/adalliance_adn_sdk*.aar'", "'**/Funlink_*release.aar'",
        "'**/funlink_*release.aar'", "'**/advista-*release.aar'",
        "'**/uni-live-pusher-release.aar'", "'**/uni-canvas-component-release.aar'",
        "'**/APSecuritySDK-deepSec-*.aar'", "'**/Android-AliyunFaceGuard-*.aar'", "'**/aliyun-*.aar'",
        "'**/facialRecognitionVerify-*.aar'", "'**/uni-facialVerify-*.aar'",
    ]
    perf = is_perf_host_534() and gradle_path == PROJ / "app/build.gradle"
    if perf:
        # 云包保留 Canvas，SDK 示例也已注册 CanvasComponent。
        excludes.remove("'**/uni-canvas-component-release.aar'")
        # 5.34 的广告适配器和广告 SDK 分开分发。缓存宿主也须刷新完整清单。
        excludes += [
            "'**/uni-live-player-release.aar'",
            "'**/ms-sdk_*.aar'", "'**/wind-common.aar'", "'**/YmDCloudymSdk*.aar'",
            # 官方 5.34 文件名是 DeepSec，原有 deepSec 通配符未命中。保留支付 SDK。
            "'**/APSecuritySDK-DeepSec-*.aar'",
            "'**/uni-verify-release.aar'", "'**/GY-*.aar'",
        ]
    # vapor 模式（5.21+）：运行时由 app/vapor-libs 提供，排除 SDK/libs 副本以免重复类。
    # VDOM 模式（如 5.15）：运行时必须从 SDK/libs 取，绝不能排除，否则断运行时。
    is_vapor = (PROJ / "app" / "vapor-libs").is_dir()
    if is_vapor:
        excludes = ["'**/app-runtime-release.aar'", "'**/uts-runtime-release.aar'"] + excludes
    new_exclude = "exclude: [" + ", ".join(excludes) + "]"
    if not perf and "**/uni-facialVerify-*.aar" in text:
        print(f"✓ SDK libs exclude 已是规范化清单(vapor={is_vapor}): {gradle_path.relative_to(PROJ)}")
        return
    text2, n = re.subn(
        r"exclude:\s*\[[^\]]*\]",
        new_exclude,
        text,
        count=1,
    )
    if n:
        gradle_path.write_text(text2)
        print(f"✓ 扩展 SDK/libs exclude（广告）: {gradle_path.relative_to(PROJ)}")
    else:
        # 无 exclude 时尝试在 fileTree( dir SDK/libs ) 后插入
        text2, n = re.subn(
            r"(fileTree\(\s*\n?\s*dir:\s*'../../SDK/libs',\s*\n?\s*include:\s*\[[^\]]+\])",
            r"\1,\n            " + new_exclude,
            text,
            count=1,
        )
        if n:
            gradle_path.write_text(text2)
            print(f"✓ 写入 SDK/libs exclude: {gradle_path.relative_to(PROJ)}")
        else:
            print(f"⚠ 未改 SDK libs exclude: {gradle_path.relative_to(PROJ)}")


def relocate_main_activity() -> None:
    """迁移 SDK 示例入口，并将其改为无界面的业务 App 跳板。"""
    java_root = PROJ / "app/src/main/java"
    template_root = java_root / "com/example/uniappx_native_package"
    new_root = java_root / Path(*BUNDLE.split("."))
    old_file = template_root / "MainActivity.kt"
    activity_file = new_root / "MainActivity.kt"

    # 包名迁移后的工作副本不再位于官方模板目录。目标文件不存在时，在 app
    # 模块中定位已有入口类，避免 Manifest 的相对类名解析到一个不存在的类。
    if not old_file.is_file() and not activity_file.is_file():
        candidates = [
            path
            for path in java_root.rglob("MainActivity.kt")
            if path != activity_file
        ]
        if len(candidates) == 1:
            old_file = candidates[0]
        elif len(candidates) > 1:
            die(f"发现多个 MainActivity，无法确定迁移来源: {candidates}")

    if old_file.is_file() and old_file != activity_file:
        new_root.mkdir(parents=True, exist_ok=True)
        text, package_count = re.subn(
            r"^package\s+[A-Za-z_][\w.]*",
            f"package {BUNDLE}",
            old_file.read_text(),
            count=1,
            flags=re.MULTILINE,
        )
        if package_count != 1:
            die(f"未能更新 {old_file} 的 package 声明")
        activity_file.write_text(text)
        old_file.unlink()
        old_root = old_file.parent
        while old_root != java_root and not any(old_root.iterdir()):
            old_root.rmdir()
            old_root = old_root.parent
        print(f"✓ MainActivity → package {BUNDLE}")
    elif not activity_file.is_file():
        die(f"未找到 SDK MainActivity，目标入口应为 {activity_file}")

    # SDK 默认 MainActivity 会显示两个「uni-app x-Native」示例按钮。它只应作为
    # 启动业务 UniAppActivity 的跳板，启动后立即结束，避免启动失败或返回时露出示例页。
    text = activity_file.read_text()
    already_redirects = (
        "UniAppXSDK.start(null, this@MainActivity)" in text and "finish()" in text
    )
    text, layout_count = re.subn(
        r"setContentView\(R\.layout\.main_activity\)",
        "UniAppXSDK.start(null, this@MainActivity)\n        finish()",
        text,
        count=1,
    )
    # 兼容已由旧脚本注入过 autoStart 的工作副本，去掉 finish() 后重复的启动调用。
    text = re.sub(
        r"(finish\(\)\s*)(?://[^\n]*\n\s*)?"
        r"UniAppXSDK\.start\(null, this@MainActivity\)\s*",
        r"\1",
        text,
        count=1,
    )
    text = re.sub(
        r"\s*findViewById<View>\(R\.id\.btn_goto\)\.setOnClickListener\s*\{.*?\n\s*}\n",
        "\n",
        text,
        count=1,
        flags=re.DOTALL,
    )
    text = re.sub(
        r"\s*findViewById<View>\(R\.id\.btn_go_view\)\.setOnClickListener\s*\{.*?\n\s*}\n",
        "\n",
        text,
        count=1,
        flags=re.DOTALL,
    )
    if layout_count != 1 and not already_redirects:
        die(f"未能改写 {activity_file} 的 SDK 示例入口")
    if "findViewById<View>(R.id.btn_" in text:
        die(f"未能移除 {activity_file} 的 SDK 示例按钮绑定")
    activity_file.write_text(text)
    print("✓ MainActivity 已改为直接启动业务 App，不显示 SDK 示例页")


def patch_gradle_properties() -> None:
    """调优 gradle.properties：抬高 JVM 堆（R8/全量构建所需）、开启并行与构建缓存。"""
    p = PROJ / "gradle.properties"
    if not p.is_file():
        return
    text = p.read_text()
    text = re.sub(
        r"org\.gradle\.jvmargs\s*=.*",
        "org.gradle.jvmargs=-Xmx8g -XX:+HeapDumpOnOutOfMemoryError -Dfile.encoding=UTF-8",
        text,
    )
    for key in ("org.gradle.parallel", "org.gradle.caching"):
        if key in text:
            # 已存在（可能被注释）：取消注释并置 true
            text = re.sub(r"#\s*" + re.escape(key) + r"\s*=.*", f"{key}=true", text)
            text = re.sub(re.escape(key) + r"\s*=.*", f"{key}=true", text)
        else:
            text = text.rstrip() + f"\n{key}=true\n"
    p.write_text(text)
    print("✓ gradle.properties: jvmargs=-Xmx8g, parallel=true, caching=true")


def apply_r8_minify() -> None:
    """启用 R8（minifyEnabled+shrinkResources，dontobfuscate 只裁剪不改名）。
    高风险（DCloud 反射），默认 NUWAX_ENABLE_R8=0 关闭；=1 才开启，须真机全量冒烟。
    必须在 configure_app_gradle（含 configure_release_signing）之后运行。"""
    if not ENABLE_R8:
        print("• R8 未启用（默认；如需开启设 NUWAX_ENABLE_R8=1）")
        return
    # 1) keep 规则拷入 work 树 app/proguard-rules.pro（默认是空模板）
    src = Path(__file__).parent / "proguard-rules.nuwax.pro"
    dst = PROJ / "app" / "proguard-rules.pro"
    if src.is_file():
        dst.write_text(src.read_text())
        print(f"✓ 拷入 keep 规则 → {dst.relative_to(PROJ)}")
    else:
        print(f"⚠ 找不到 {src}，R8 将用空 keep（高风险）")
    # 2) app/build.gradle release 块翻 minify + shrink（仅 app 模块；库模块 minify 保持 false）
    p = PROJ / "app" / "build.gradle"
    text = p.read_text()
    text = re.sub(r"minifyEnabled\s+false", "minifyEnabled true", text)
    if "shrinkResources" not in text:
        # 在 minifyEnabled true 行后插入 shrinkResources true（沿用其缩进）
        text = re.sub(
            r"(?m)^(\s*)minifyEnabled true\s*$",
            r"\1minifyEnabled true" + "\n" + r"\1shrinkResources true",
            text,
            count=1,
        )
    p.write_text(text)
    print("✓ R8 已启用：minifyEnabled true + shrinkResources true（dontobfuscate）")


def main() -> None:
    if not (PROJ / "settings.gradle").is_file():
        die(f"找不到工程 {PROJ}，请先跑 official/setup_sdk.sh")
    configure_settings()
    configure_app_gradle()
    apply_r8_minify()
    relocate_main_activity()
    strip_project_deps(PROJ / "app" / "build.gradle")
    strip_project_deps(PROJ / "uniappx" / "build.gradle")
    configure_remote_deps(PROJ / "app" / "build.gradle")
    # Release 闪退修复：LeakCanary 不得进非 debuggable 包
    confine_leakcanary_to_debug(PROJ / "app" / "build.gradle")
    confine_leakcanary_to_debug(PROJ / "uniappx" / "build.gradle")
    hide_leakcanary_launcher_entry()
    patch_sdk_libs_excludes(PROJ / "app" / "build.gradle")
    patch_sdk_libs_excludes(PROJ / "uniappx" / "build.gradle")
    configure_perf_modules()
    patch_gradle_properties()
    configure_manifest()
    configure_app_manifest()
    configure_app_name()
    configure_splash_screen()
    configure_launcher_icon()
    configure_push_notification_icons()
    configure_network_security_config(PROJ)
    enable_hx_debug_channel()
    print("完成 configure_app")


if __name__ == "__main__":
    main()
