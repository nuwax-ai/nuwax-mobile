#!/usr/bin/env python3
"""校验并准备录音 Live Activity 扩展的云打包材料。

HBuilderX 云打包不会编译 Widget 源码，只消费预先编好、签好名的 .appex，外加
扩展自己的描述文件。本脚本做四件事：

1. 校验 .appex：Bundle ID、可执行文件、签名，以及版本是否与 manifest.json 一致；
2. 校验扩展描述文件：App ID / Team / 有效期，并要求与 .appex 内嵌描述文件同 UUID；
3. 把 .appex 放进 UTS 插件目录，把描述文件复制到 ``nativeResources/ios/``
   （``ios-extension.json`` 的 profile 是相对路径，云打包时文件必须在位）；
4. 保证 ``nativeResources/ios/ios-extension.json`` 里有对应节点。

正常本地打包（``make base-ios-device`` / ``make ios-tester``）不需要本脚本：
``prepare-ios.py`` 已经把 Widget 作为真实 target 编进包里。

用法（推荐走 pnpm 脚本，一条命令即完成校验、版本对齐和 stage）::

    pnpm voice-note:cloud:dev      # 开发件（自定义基座/联调）
    pnpm voice-note:cloud:dist     # 上架件（Release + 发行描述文件）
    pnpm voice-note:cloud:clean    # 云打包完成后清理

项目里固定使用 ``nativeResources/ios/NuwaxVoiceNoteWidget.mobileprovision`` 这个文件名，
开发/发行只是替换文件内容，``ios-extension.json`` 不需要跟着改。
默认按源码、构建脚本、版本及描述文件指纹判断是否需要单独重编 Widget Extension
（不生成完整宿主、不跑页面资源/CocoaPods）；重编需要 Xcode + xcodegen。显式
指定的扩展由调用方负责确认源码版本，版本不一致时可用 ``--retag-version`` 重签。
"""
import argparse
import hashlib
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PLUGIN = Path('uni_modules/nuwax-stream-pcm-player/utssdk/app-ios')
APPEX_NAME = 'VoiceNoteLiveActivity.appex'
BUNDLE_ID = 'com.nuwax.app.voicenote'
HOST_BUNDLE_ID = 'com.nuwax.app'
# 项目里固定用这个中性文件名，开发/发行只替换文件内容，避免来回改 ios-extension.json。
STAGED_PROFILE_NAME = 'NuwaxVoiceNoteWidget.mobileprovision'
DEV_PROFILE_NAME = 'NuwaxVoiceNoteWidgetDevelopment.mobileprovision'
DIST_PROFILE_NAME = 'NuwaxVoiceNoteWidgetDistribution.mobileprovision'
EXTENSION_CONFIG = Path('nativeResources/ios/ios-extension.json')
DEBUG_APPEX = ROOT / 'out/ios-host-derived/Build/Products/Debug-iphoneos/UniAppX.app/PlugIns' / APPEX_NAME
RELEASE_APPEX_CANDIDATES = [
    ROOT / 'out/ios-host-production-derived/Build/Products/Release-iphoneos/UniAppX.app/PlugIns' / APPEX_NAME,
    ROOT / 'out/ios-host-derived/Build/Products/Release-iphoneos/UniAppX.app/PlugIns' / APPEX_NAME,
]
SIGNING_HOME = Path(os.environ.get('NUWAX_SIGNING_HOME') or (ROOT / 'local-signing' if (ROOT / 'local-signing').is_dir() else ROOT / '.local-signing' if (ROOT / '.local-signing').is_dir() else Path.home() / 'workspace/nuwax-signing'))


def fail(message):
    sys.exit('错误：' + message)


def read_plist(path):
    return plistlib.loads(Path(path).read_bytes())


def decode_profile(path):
    try:
        raw = subprocess.run(['security', 'cms', '-D', '-i', str(path)],
                             capture_output=True, check=True).stdout
    except subprocess.CalledProcessError:
        fail('无法解码描述文件（不是有效的 .mobileprovision）：' + str(path))
    return plistlib.loads(raw)


def manifest_version():
    manifest = json.loads((ROOT / 'manifest.json').read_text())
    return str(manifest['versionName']), str(manifest['versionCode'])


def resolve_appex(appex):
    appex = Path(appex)
    if appex.suffix == '.app':
        appex = appex / 'PlugIns' / APPEX_NAME
    return appex


def certificate_team(name):
    """读钥匙串里证书的 OU（Team），用来避免选到个人 Team 的证书。"""
    pem = subprocess.run(['security', 'find-certificate', '-c', name, '-p'],
                         capture_output=True).stdout
    if not pem:
        return ''
    subject = subprocess.run(['openssl', 'x509', '-noout', '-subject'],
                             input=pem, capture_output=True).stdout.decode(errors='ignore')
    match = re.search(r'OU\s*=\s*([A-Z0-9]+)', subject)
    return match.group(1) if match else ''


def identity_keychain(name):
    """证书在登录钥匙串时返回其路径；只在系统钥匙串时返回 None。

    系统钥匙串里的私钥每次签名都需要管理员授权，所以优先用登录钥匙串的副本。
    """
    login = Path.home() / 'Library/Keychains/login.keychain-db'
    if login.is_file():
        found = subprocess.run(['security', 'find-certificate', '-c', name, str(login)],
                               capture_output=True).returncode == 0
        if found:
            return login
    return None


def available_identity(team):
    """按 Team 选签名证书：优先发行证书，其次开发证书。"""
    output = subprocess.run(['security', 'find-identity', '-v', '-p', 'codesigning'],
                            capture_output=True, text=True).stdout
    identities = re.findall(r'"([^"]+)"', output)
    for prefix in ('Apple Distribution:', 'Apple Development:'):
        for name in identities:
            if name.startswith(prefix) and (not team or certificate_team(name) == team):
                return name
    fail('钥匙串里没有 Team %s 的可用签名证书；请导入对应 .p12。' % (team or '（任意）'))


def signature_ok(path):
    return subprocess.run(['codesign', '--verify', '--strict', str(path)],
                          capture_output=True).returncode == 0


def retag_appex(appex, profile):
    """把扩展的版本号对齐 manifest.json 并重签，避免每次发版都重新编译 widget。"""
    info_path = appex / 'Info.plist'
    info = read_plist(info_path)
    version_name, version_code = manifest_version()
    current = (str(info.get('CFBundleShortVersionString')), str(info.get('CFBundleVersion')))
    if current == (version_name, version_code) and signature_ok(appex):
        print('扩展版本与签名均正常：%s (%s)，跳过重签。' % current)
        return
    teams = decode_profile(profile).get('TeamIdentifier') or []
    identity = available_identity(teams[0] if teams else '')
    keychain = identity_keychain(identity)
    if keychain is None:
        print('提示：签名证书只在「系统」钥匙串，codesign 可能弹出管理员授权。'
              '把 p12 导入登录钥匙串并授权 codesign 可避免（见 docs/engineering/voice-note-recording.md）。')
    info['CFBundleShortVersionString'] = version_name
    info['CFBundleVersion'] = version_code
    info_path.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
    command = ['codesign', '--force', '--sign', identity, '--timestamp=none',
               '--preserve-metadata=identifier,entitlements,flags']
    if keychain is not None:
        command += ['--keychain', str(keychain)]
    command.append(str(appex))
    result = subprocess.run(command, capture_output=True)
    if result.returncode != 0:
        fail('扩展重签失败：' + result.stderr.decode(errors='ignore').strip())
    print('已把扩展版本改为 %s (%s) 并用「%s」重签。' % (version_name, version_code, identity))


def check_appex(appex):
    """返回内嵌描述文件信息；任何不一致直接退出。"""
    if not appex.is_dir():
        fail('找不到扩展：%s\n先出一次本地包（make base-ios-device），或显式传 --appex。' % appex)
    info = read_plist(appex / 'Info.plist')
    if info.get('CFBundleIdentifier') != BUNDLE_ID:
        fail('.appex 的 Bundle ID 是 %s，预期 %s' % (info.get('CFBundleIdentifier'), BUNDLE_ID))
    executable = appex / info.get('CFBundleExecutable', '')
    if not executable.is_file():
        fail('扩展缺少可执行文件：%s' % executable)

    version_name, version_code = manifest_version()
    appex_name = str(info.get('CFBundleShortVersionString'))
    appex_code = str(info.get('CFBundleVersion'))
    if (appex_name, appex_code) != (version_name, version_code):
        fail('扩展版本 %s (%s) 与 manifest.json %s (%s) 不一致；版本变化后需要重新出包再导出。'
             % (appex_name, appex_code, version_name, version_code))

    result = subprocess.run(['codesign', '--verify', '--strict', str(appex)], capture_output=True)
    if result.returncode != 0:
        fail('扩展签名校验失败：' + result.stderr.decode(errors='ignore').strip()
             + '\n签名可能被中断过（例如 codesign 等管理员授权时被取消）。'
               '重新出包（make base-ios-device）可恢复；想免授权重签，见文档里的钥匙串修复。')

    embedded = appex / 'embedded.mobileprovision'
    if not embedded.is_file():
        fail('扩展缺少 embedded.mobileprovision，请从完整签名的产物导出。')
    return decode_profile(embedded)


def check_profile(profile, embedded, team_env=None, distribution=False):
    data = decode_profile(profile)
    entitlements = data.get('Entitlements', {})
    teams = data.get('TeamIdentifier') or []
    team = teams[0] if teams else ''
    if team_env and team != team_env:
        fail('描述文件 Team %s 与 IOS_DEVELOPMENT_TEAM %s 不一致' % (team, team_env))
    if not team:
        fail('描述文件缺少 TeamIdentifier')

    expected = team + '.' + BUNDLE_ID
    actual = entitlements.get('application-identifier', '')
    if actual != expected:
        fail('描述文件 App ID 是 %s，预期 %s' % (actual, expected))

    expiration = data.get('ExpirationDate')
    if not isinstance(expiration, datetime):
        fail('描述文件缺少到期时间')
    if expiration.replace(tzinfo=timezone.utc) < datetime.now(timezone.utc):
        fail('描述文件已过期：%s' % expiration)

    if distribution:
        if entitlements.get('get-task-allow') is True:
            fail('上架需要 App Store Distribution 描述文件，这份仍是开发描述文件（get-task-allow=true）。')
        if data.get('ProvisionedDevices'):
            fail('上架描述文件不应带设备列表；Ad Hoc 和 Development 都不行。')
        if data.get('ProvisionsAllDevices'):
            fail('这份是企业签（ProvisionsAllDevices），不能用于 App Store。')
        print('提示：发行描述文件与扩展内嵌的描述文件 UUID 不同属正常，DCloud 会用这份描述文件重签扩展。')
        return data

    if entitlements.get('get-task-allow') is not True:
        fail('这是发行/Ad Hoc 描述文件，本地调试请用 Development 描述文件（或用 --distribution）。')
    if not data.get('ProvisionedDevices'):
        fail('开发描述文件缺少设备列表。')
    embedded_uuid = str(embedded.get('UUID', '')).lower()
    profile_uuid = str(data.get('UUID', '')).lower()
    if embedded_uuid != profile_uuid:
        fail('扩展内嵌描述文件 UUID %s 与 %s 提供的 %s 不一致；请用同一份描述文件重新导出扩展。'
             % (embedded_uuid, DEV_PROFILE_NAME, profile_uuid))
    return data


def ensure_extension_config(profile_name):
    config_path = ROOT / EXTENSION_CONFIG
    config = json.loads(config_path.read_text()) if config_path.is_file() else {}
    node = config.setdefault(APPEX_NAME, {})
    wanted = {'identifier': BUNDLE_ID, 'profile': profile_name}
    changed = False
    for key, value in wanted.items():
        if node.get(key) != value:
            node[key] = value
            changed = True
    if changed:
        config_path.parent.mkdir(parents=True, exist_ok=True)
        config_path.write_text(json.dumps(config, ensure_ascii=False, indent=2) + '\n')
    return changed


def copy_appex(appex):
    destination = ROOT / PLUGIN / 'Plugins' / APPEX_NAME
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='nuwax-live-activity-', dir=destination.parent) as temp:
        staged = Path(temp) / APPEX_NAME
        shutil.copytree(appex, staged, symlinks=True)
        if destination.exists():
            shutil.rmtree(destination)
        staged.replace(destination)
    return destination


PROJECT_PROFILE_DIR = ROOT / 'nativeResources/ios'


def detect_profile_mode(path):
    """识别描述文件是开发还是发行；无法识别时返回空串。"""
    try:
        raw = subprocess.run(['security', 'cms', '-D', '-i', str(path)],
                             capture_output=True, check=True).stdout
        data = plistlib.loads(raw)
        entitlements = data.get('Entitlements', {})
        if entitlements.get('get-task-allow') is True:
            return 'dev'
        if not data.get('ProvisionedDevices'):
            return 'dist'
    except (subprocess.CalledProcessError, plistlib.InvalidFileException, ValueError):
        return ''
    return ''


def resolve_profile(distribution):
    """优先签名目录中按类型命名的材料，兼容旧的项目内位置。"""
    mode = 'dist' if distribution else 'dev'
    mode_name = DIST_PROFILE_NAME if distribution else DEV_PROFILE_NAME
    candidates = [
        SIGNING_HOME / 'ios-app' / mode_name,
        PROJECT_PROFILE_DIR / mode_name,
        PROJECT_PROFILE_DIR / STAGED_PROFILE_NAME,
    ]
    for candidate in candidates:
        if candidate == PROJECT_PROFILE_DIR / STAGED_PROFILE_NAME:
            # 固定 staging 文件名本身不区分开发/发行，内容与当前模式不一致时不要误用。
            if candidate.is_file() and detect_profile_mode(candidate) not in ('', mode):
                continue
        if candidate.is_file():
            return candidate, candidates
    return None, candidates


def copy_profile(profile):
    destination = PROJECT_PROFILE_DIR / STAGED_PROFILE_NAME
    destination.parent.mkdir(parents=True, exist_ok=True)
    if Path(profile).resolve() != destination.resolve():
        shutil.copyfile(profile, destination)
    os.chmod(destination, 0o600)
    return destination


def clean():
    removed = []
    appex = ROOT / PLUGIN / 'Plugins' / APPEX_NAME
    profile = ROOT / 'nativeResources/ios' / STAGED_PROFILE_NAME
    for item in (appex, profile):
        if item.exists():
            shutil.rmtree(item) if item.is_dir() else item.unlink()
            removed.append(str(item.relative_to(ROOT)))
    plugins_dir = ROOT / PLUGIN / 'Plugins'
    if plugins_dir.is_dir() and not any(plugins_dir.iterdir()):
        plugins_dir.rmdir()
    if removed:
        print('已清理云打包材料：' + '、'.join(removed))
    else:
        print('项目里没有需要清理的云打包材料。')
    print('ios-extension.json 的节点保留，下次准备时脚本会自动校验。')


LIVE_ACTIVITY_DIR = ROOT / 'nativeResources/ios/voice-note-live-activity'
LIVE_ACTIVITY_ATTRIBUTES = (
    ROOT / 'uni_modules/nuwax-stream-pcm-player/utssdk/app-ios/VoiceNoteActivityAttributes.swift'
)
WIDGET_BUILD_DIR = ROOT / 'out/voice-note-live-activity-build'


def widget_fingerprint(distribution, profile):
    """Only reuse a widget built by this script for identical inputs."""
    digest = hashlib.sha256()
    files = [Path(__file__), ROOT / 'manifest.json', LIVE_ACTIVITY_ATTRIBUTES, Path(profile)]
    files += sorted(path for path in LIVE_ACTIVITY_DIR.rglob('*') if path.is_file())
    digest.update(b'distribution' if distribution else b'development')
    for path in files:
        digest.update(str(path).encode() + b'\0')
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def cached_widget(distribution, fingerprint):
    configuration = 'Release' if distribution else 'Debug'
    appex = WIDGET_BUILD_DIR / 'build' / (configuration + '-iphoneos') / APPEX_NAME
    stamp = WIDGET_BUILD_DIR / 'source-fingerprint.json'
    try:
        data = json.loads(stamp.read_text())
        if data == {'fingerprint': fingerprint} and appex.is_dir():
            return appex
    except (OSError, ValueError):
        pass
    return None


def run_build_command(command, what):
    print('[voice-note] %s：%s' % (what, ' '.join(command)))
    result = subprocess.run(command, cwd=ROOT)
    if result.returncode != 0:
        fail('%s失败（exit=%s）。' % (what, result.returncode))


def install_build_profile(profile, profile_uuid, directory=None):
    """Make the selected profile visible to Xcode without replacing existing files."""
    try:
        canonical_uuid = str(uuid.UUID(profile_uuid))
    except (ValueError, AttributeError):
        fail('描述文件 UUID 无效：%s' % profile_uuid)
    directory = directory or Path.home() / 'Library/Developer/Xcode/UserData/Provisioning Profiles'
    destination = directory / (canonical_uuid + '.mobileprovision')
    try:
        directory.mkdir(parents=True, exist_ok=True)
        contents = Path(profile).read_bytes()
        try:
            with destination.open('xb') as output:
                output.write(contents)
        except FileExistsError:
            if destination.read_bytes() != contents:
                fail('Xcode 中的描述文件与所选文件内容不同，未覆盖：%s' % destination)
        print('[voice-note] Xcode 描述文件已就绪：%s' % canonical_uuid)
    except OSError as error:
        fail('无法安装 Xcode 描述文件：%s（%s）' % (destination, error))


def build_widget_appex(distribution, profile):
    """只编译 Live Activity Widget Extension，生成独立的 .appex。

    不走完整 iOS 宿主工程：不需要 HBuilderX 导出页面资源，也不需要 CocoaPods
    （Widget 只依赖系统 WidgetKit / ActivityKit / SwiftUI）。原来的本地打包链路
    仍由 package-ios.sh / prepare-ios.py 负责，不受影响。
    """
    if shutil.which('xcodegen') is None:
        fail('缺少 xcodegen，无法单独编译 Live Activity 扩展。')
    xcodebuild = shutil.which('xcodebuild')
    if xcodebuild is None:
        fail('缺少 xcodebuild，无法编译 Live Activity 扩展；请安装完整 Xcode。')
    version = subprocess.run([xcodebuild, '-version'], capture_output=True, text=True)
    if version.returncode != 0:
        developer_dir = subprocess.run(['xcode-select', '-p'], capture_output=True, text=True).stdout.strip()
        fail(
            'xcodebuild 不可用：需要完整安装 Xcode（当前 Developer 目录：%s）。\n'
            '安装 Xcode 后执行：sudo xcode-select -s /Applications/Xcode.app/Contents/Developer\n'
            '或从其他已装 Xcode 的机器导出签名后的 VoiceNoteLiveActivity.appex，'
            '再用 --appex 传入。' % (developer_dir or '未知')
        )
    if not (LIVE_ACTIVITY_DIR / 'VoiceNoteActivityWidget.swift').is_file():
        fail('找不到 Live Activity Widget 源码：%s' % LIVE_ACTIVITY_DIR)
    if not LIVE_ACTIVITY_ATTRIBUTES.is_file():
        fail('找不到 Live Activity 共享属性源码：%s' % LIVE_ACTIVITY_ATTRIBUTES)
    info_plist = LIVE_ACTIVITY_DIR / 'Info.plist'
    if not info_plist.is_file():
        fail('找不到 Live Activity Info.plist：%s' % info_plist)
    if not profile.is_file():
        fail('找不到 Live Activity 描述文件：%s' % profile)

    profile_data = decode_profile(profile)
    teams = profile_data.get('TeamIdentifier') or []
    team = teams[0] if teams else ''
    profile_uuid = str(profile_data.get('UUID', '')).strip()
    if not team or not profile_uuid:
        fail('Live Activity 描述文件缺少 TeamIdentifier / UUID：%s' % profile)

    install_build_profile(profile, profile_uuid)

    version_name, version_code = manifest_version()
    configuration = 'Release' if distribution else 'Debug'
    identity = 'Apple Distribution' if distribution else 'Apple Development'

    print('[voice-note] 未找到可用的 iOS 扩展产物，开始单独编译 Live Activity%s。'
          % ('（Release）' if distribution else '（Debug）'))
    if WIDGET_BUILD_DIR.is_dir():
        shutil.rmtree(WIDGET_BUILD_DIR)
    WIDGET_BUILD_DIR.mkdir(parents=True, exist_ok=True)

    spec = {
        'name': 'VoiceNoteLiveActivity',
        'options': {
            'bundleIdPrefix': 'com.nuwax.app',
            'deploymentTarget': {'iOS': '16.2'},
        },
        'targets': {
            'VoiceNoteLiveActivity': {
                'type': 'app-extension',
                'platform': 'iOS',
                'sources': [
                    {'path': str(LIVE_ACTIVITY_DIR), 'excludes': ['Info.plist']},
                    str(LIVE_ACTIVITY_ATTRIBUTES),
                ],
                'settings': {
                    'base': {
                        'PRODUCT_BUNDLE_IDENTIFIER': BUNDLE_ID,
                        'PRODUCT_NAME': 'VoiceNoteLiveActivity',
                        'INFOPLIST_FILE': str(info_plist),
                        'INFOPLIST_OUTPUT_FORMAT': 'binary',
                        'GENERATE_INFOPLIST_FILE': 'NO',
                        'IPHONEOS_DEPLOYMENT_TARGET': '16.2',
                        'SWIFT_VERSION': '5.0',
                        'APPLICATION_EXTENSION_API_ONLY': 'YES',
                        'SKIP_INSTALL': 'YES',
                        'TARGETED_DEVICE_FAMILY': '1',
                        'MARKETING_VERSION': version_name,
                        'CURRENT_PROJECT_VERSION': version_code,
                        'DEVELOPMENT_TEAM': team,
                        'CODE_SIGN_STYLE': 'Manual',
                        'CODE_SIGN_IDENTITY': identity,
                        'PROVISIONING_PROFILE_SPECIFIER': profile_uuid,
                    },
                },
            },
        },
        # 生成 shared scheme，方便用 Xcode 直接打开 out/ 里的工程手动排查。
        'schemes': {
            'VoiceNoteLiveActivity': {
                'build': {
                    'targets': {
                        'VoiceNoteLiveActivity': 'all',
                    },
                },
            },
        },
    }
    spec_path = WIDGET_BUILD_DIR / 'project.json'
    spec_path.write_text(json.dumps(spec, indent=2) + '\n')
    project_path = WIDGET_BUILD_DIR / 'VoiceNoteLiveActivity.xcodeproj'
    symroot = WIDGET_BUILD_DIR / 'build'
    run_build_command(
        ['xcodegen', 'generate', '--spec', str(spec_path), '--project', str(WIDGET_BUILD_DIR)],
        '生成 Live Activity 工程',
    )
    # 用 -target 而不是 -scheme：-derivedDataPath 只能配 -scheme，而 -scheme 会强制解析
    # destination（本机没装对应 iOS 平台组件时直接失败）；-target 能用 SYMROOT 指定产物目录，
    # 不依赖 destination。
    run_build_command(
        [
            'xcodebuild',
            '-project', str(project_path),
            '-target', 'VoiceNoteLiveActivity',
            '-configuration', configuration,
            '-sdk', 'iphoneos',
            '-allowProvisioningUpdates',
            'CODE_SIGN_IDENTITY=' + identity,
            'SYMROOT=' + str(symroot),
            'build',
        ],
        '编译 Live Activity 扩展',
    )
    appex = symroot / (configuration + '-iphoneos') / APPEX_NAME
    if not appex.is_dir():
        fail('xcodebuild 已完成，但没有找到扩展产物：%s' % appex)
    print('[voice-note] 已生成 Live Activity 扩展：%s' % appex)
    return appex


def release_appex():
    found = next((p for p in RELEASE_APPEX_CANDIDATES if p.is_dir()), None)
    return found if found is not None else resolve_appex(RELEASE_APPEX_CANDIDATES[0])


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--appex', type=Path, default=None,
                        help='已签名的 VoiceNoteLiveActivity.appex，或包含它的 UniAppX.app（默认按模式取本地基座产物）')
    parser.add_argument('--profile', type=Path, default=None,
                        help='扩展描述文件（默认按模式取签名目录里的 Development 或 Distribution 那份）')
    parser.add_argument('--distribution', action='store_true',
                        help='上架模式：用 Release 产物 + App Store Distribution 描述文件')
    parser.add_argument('--allow-debug-appex', action='store_true',
                        help='上架模式下仍允许 Debug 产物（仅排查用，不建议真正发行）')
    parser.add_argument('--retag-version', action='store_true',
                        help='把扩展版本改成 manifest.json 的版本并重签（发版改版本号后无需重新编译 widget）')
    parser.add_argument('--no-auto-build', action='store_true',
                        help='缺少 iOS 扩展产物时不自动构建宿主，直接报错')
    parser.add_argument('--check', action='store_true', help='只校验，不复制、不修改 ios-extension.json')
    parser.add_argument('--clean', action='store_true', help='删除已 stage 到项目里的 appex 与描述文件')
    args = parser.parse_args()

    if args.clean:
        clean()
        return

    if args.distribution:
        if args.appex:
            appex = resolve_appex(args.appex)
        else:
            appex = release_appex()
        if not appex.is_dir() and args.allow_debug_appex and args.appex is None:
            appex = resolve_appex(DEBUG_APPEX)
        if not args.allow_debug_appex and 'Release-iphoneos' not in str(appex):
            fail('上架应使用 Release 产物：%s\n先出一次 Release 包，或显式传 --appex / --allow-debug-appex。' % appex)
    else:
        appex = resolve_appex(args.appex or DEBUG_APPEX)

    if args.profile:
        profile = Path(args.profile).expanduser()
    else:
        profile, searched = resolve_profile(args.distribution)
        if profile is None:
            fail(
                '找不到扩展描述文件（%s）。已查找：\n  %s\n'
                '请把描述文件放到 nativeResources/ios/，或放到签名目录 %s 下。'
                % ('发行' if args.distribution else '开发',
                   '\n  '.join(str(path) for path in searched),
                   SIGNING_HOME / 'ios-app')
            )

    if not profile.is_file():
        fail('找不到扩展描述文件：%s\n签名材料可放在 nativeResources/ios/ 或 %s 下。'
             % (profile, SIGNING_HOME / 'ios-app'))

    # 旧宿主产物没有源码来源记录，不能确认包含当前 Widget 代码。
    # 默认只复用本脚本构建且输入指纹匹配的产物；显式指定及只检查路径保持原有行为。
    fingerprint = None
    rebuilt = False
    if args.appex is None and not args.check and not args.no_auto_build \
            and not (args.distribution and args.allow_debug_appex):
        fingerprint = widget_fingerprint(args.distribution, profile)
        appex = cached_widget(args.distribution, fingerprint)
        if appex is None:
            print('[voice-note] 扩展源码或构建输入已变化，重新编译。')
            appex = build_widget_appex(args.distribution, profile)
            rebuilt = True
        else:
            print('[voice-note] 扩展源码和构建输入未变化，复用已验证产物。')

    # 先确认 appex 存在，再进入 retag（retag 会读 Info.plist，缺失时只会抛原始 traceback）。
    if not appex.is_dir():
        hint = '去掉 --no-auto-build / --check 后重试，会自动单独编译 Widget；或显式传 --appex。'
        if args.distribution:
            fail('找不到 Release 扩展：%s\n%s' % (appex, hint))
        fail('找不到 Debug 扩展：%s\n%s' % (appex, hint))

    if args.retag_version:
        retag_appex(appex, profile)

    embedded = check_appex(appex)
    check_profile(profile, embedded, os.environ.get('IOS_DEVELOPMENT_TEAM'), distribution=args.distribution)
    if rebuilt:
        if widget_fingerprint(args.distribution, profile) != fingerprint:
            fail('编译期间扩展源码或签名输入发生变化，请重新打包。')
        (WIDGET_BUILD_DIR / 'source-fingerprint.json').write_text(json.dumps({'fingerprint': fingerprint}) + '\n')
    version_name, version_code = manifest_version()

    if args.check:
        print('校验通过（%s）：%s %s (%s)'
              % ('上架/发行' if args.distribution else '开发', BUNDLE_ID, version_name, version_code))
        print('未修改项目；去掉 --check 再跑一次即可落盘。')
        return

    staged_appex = copy_appex(appex)
    staged_profile = copy_profile(profile)
    config_changed = ensure_extension_config(STAGED_PROFILE_NAME)
    print('已就绪（%s）：' % ('上架/发行' if args.distribution else '开发'))
    print('  ' + str(staged_appex.relative_to(ROOT)))
    print('  ' + str(staged_profile.relative_to(ROOT)))
    print('  ' + str(EXTENSION_CONFIG) + ('（已更新）' if config_changed else '（无需修改）'))
    print('下一步：HBuilderX 云打包 iOS，证书与描述文件选主 App 那套（%s）。' % HOST_BUNDLE_ID)
    print('打包完成后执行 --clean，项目里就不会留下描述文件和 appex。')


if __name__ == '__main__':
    main()
