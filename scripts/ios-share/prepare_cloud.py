#!/usr/bin/env python3
"""一条命令生成/校验/ stage 已签名的 NuwaxShare.appex 并配置 ios-extension.json。

用法：
  python3 scripts/ios-share/prepare_cloud.py                 # 开发环境（Debug + Development 描述文件）
  python3 scripts/ios-share/prepare_cloud.py --distribution  # 正式环境（Release + Distribution 描述文件）
  python3 scripts/ios-share/prepare_cloud.py --clean         # 清理 stage 到插件目录的 appex

默认会调用 xcodegen + xcodebuild 自动编译扩展（只编译 Share Extension，不需要主 App
描述文件或页面资源）；源码、版本和描述文件未变化时复用上次编译产物。
也可以传 --appex 使用已导出并签名的 NuwaxShare.appex。
"""
import argparse
import hashlib
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PLUGIN = ROOT / 'uni_modules/nuwax-share-target/utssdk/app-ios'
APPEX_NAME = 'NuwaxShare.appex'
BUNDLE_ID = 'com.nuwax.app.share'
GROUP = 'group.com.nuwax.app'
TEAM = '89GQ2RJVW7'
EXTENSION_CONFIG = ROOT / 'nativeResources/ios/ios-extension.json'
PROFILE_DIR = ROOT / 'nativeResources/ios'
DEV_PROFILE = 'NuwaxShareDevelopment.mobileprovision'
DIST_PROFILE = 'NuwaxShareDistribution.mobileprovision'
CLOUD_PROFILE = 'NuwaxShare.mobileprovision'
BUILD_DIR = ROOT / 'out/ios-share-build'
SIGNING_HOME = Path(os.environ.get('NUWAX_SIGNING_HOME') or (ROOT / 'local-signing' if (ROOT / 'local-signing').is_dir() else ROOT / '.local-signing' if (ROOT / '.local-signing').is_dir() else ROOT / 'local-signing'))


def fail(message):
    sys.exit('错误：' + message)


def read_plist(path):
    return plistlib.loads(Path(path).read_bytes())


def decode_profile(path):
    result = subprocess.run(['security', 'cms', '-D', '-i', str(path)], capture_output=True)
    if result.returncode != 0:
        fail(f'无法解码描述文件：{path}')
    return plistlib.loads(result.stdout)


def signed_entitlements(bundle):
    result = subprocess.run(['codesign', '-d', '--entitlements', ':-', str(bundle)], capture_output=True)
    if result.returncode != 0:
        fail(f'无法读取签名 entitlements：{bundle}')
    return plistlib.loads(result.stdout)


def profile_team(profile):
    teams = profile.get('TeamIdentifier') or []
    return teams[0] if teams else ''


def manifest_version():
    manifest = json.loads((ROOT / 'manifest.json').read_text())
    return str(manifest['versionName']), str(manifest['versionCode'])


def resolve_profile(mode, explicit=None):
    if explicit is not None:
        path = Path(explicit).expanduser()
        if not path.is_file():
            fail(f'找不到描述文件：{path}')
        return path
    name = DIST_PROFILE if mode == 'distribution' else DEV_PROFILE
    candidates = [
        PROFILE_DIR / name,
        SIGNING_HOME / 'ios-app' / name,
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    fail(f'找不到{mode}描述文件（{name}）。已查找：\n  ' + '\n  '.join(str(p) for p in candidates))


def validate_profile(profile_path, mode, team=TEAM):
    profile = decode_profile(profile_path)
    ent = profile.get('Entitlements', {})
    if ent.get('application-identifier') != f'{team}.{BUNDLE_ID}':
        fail(f'描述文件 App ID 不匹配：{ent.get("application-identifier")}，预期 {team}.{BUNDLE_ID}')
    if GROUP not in ent.get('com.apple.security.application-groups', []):
        fail(f'描述文件未授权 App Group {GROUP}：{profile_path}')
    expiry = profile.get('ExpirationDate')
    if expiry is not None and expiry.tzinfo is None:
        expiry = expiry.replace(tzinfo=timezone.utc)
    if expiry is None or expiry <= datetime.now(timezone.utc):
        fail(f'描述文件已过期：{profile_path}')
    if mode == 'development':
        if ent.get('get-task-allow') is not True:
            fail('开发模式必须使用 Development 描述文件（get-task-allow=true）')
        if not profile.get('ProvisionedDevices'):
            fail('开发描述文件缺少可安装设备列表')
    else:
        if ent.get('get-task-allow') is not False:
            fail('正式发布必须使用 Distribution 描述文件（get-task-allow=false）')
        if profile.get('ProvisionedDevices') or profile.get('ProvisionsAllDevices'):
            fail('正式发布不能使用 Ad Hoc / 开发设备描述文件，需要 App Store Distribution 描述文件')
    return profile


def validate_appex(appex, profile):
    info = read_plist(appex / 'Info.plist')
    if info.get('CFBundleIdentifier') != BUNDLE_ID:
        fail(f'.appex Bundle ID 不匹配：{info.get("CFBundleIdentifier")}')
    executable = appex / str(info.get('CFBundleExecutable', ''))
    if not executable.is_file():
        fail('.appex 缺少可执行文件')
    extension = info.get('NSExtension', {})
    if extension.get('NSExtensionPointIdentifier') != 'com.apple.share-services':
        fail('.appex 不是 Share Extension')
    manifest = json.loads((ROOT / 'manifest.json').read_text())
    expected = (str(manifest['versionName']), str(manifest['versionCode']))
    actual = (str(info.get('CFBundleShortVersionString')), str(info.get('CFBundleVersion')))
    if actual != expected:
        fail(f'.appex 版本 {actual} 与 manifest.json {expected} 不一致，请重新导出扩展')
    verify = subprocess.run(['codesign', '--verify', '--deep', '--strict', str(appex)], capture_output=True)
    if verify.returncode != 0:
        fail('.appex 签名校验失败：' + verify.stderr.decode(errors='ignore').strip())
    ent = signed_entitlements(appex)
    if ent.get('application-identifier') != f'{profile_team(profile)}.{BUNDLE_ID}':
        fail('.appex 签名 App ID 与描述文件不一致')
    if GROUP not in ent.get('com.apple.security.application-groups', []):
        fail('.appex 签名 entitlements 缺少 App Group')
    embedded = appex / 'embedded.mobileprovision'
    if not embedded.is_file():
        fail('.appex 缺少 embedded.mobileprovision')
    embedded_profile = decode_profile(embedded)
    if embedded_profile.get('UUID') != profile.get('UUID'):
        fail('.appex 内嵌描述文件 UUID 与 --profile 不一致，请用同一描述文件重新签名扩展')
    return info


def install_build_profile(profile_path, profile_data):
    try:
        profile_uuid = str(uuid.UUID(str(profile_data.get('UUID', ''))))
    except ValueError:
        fail(f'描述文件 UUID 无效：{profile_path}')
    directory = Path.home() / 'Library/Developer/Xcode/UserData/Provisioning Profiles'
    destination = directory / f'{profile_uuid}.mobileprovision'
    try:
        directory.mkdir(parents=True, exist_ok=True)
        contents = Path(profile_path).read_bytes()
        try:
            with destination.open('xb') as output:
                output.write(contents)
        except FileExistsError:
            if destination.read_bytes() != contents:
                fail(f'Xcode 中已有同 UUID 但内容不同的描述文件：{destination}')
    except OSError as error:
        fail(f'无法安装 Xcode 描述文件：{error}')
    return profile_uuid


def share_configuration(mode):
    return 'Release' if mode in ('distribution', 'performance') else 'Debug'


def share_build_dir(mode):
    return BUILD_DIR.with_name('ios-share-perf') if mode == 'performance' else BUILD_DIR


def build_share_appex(mode, profile_path, profile_data):
    """只编译 NuwaxShare Share Extension，不依赖主 App 工程 / 页面资源 / CocoaPods。"""
    if shutil.which('xcodegen') is None:
        fail('缺少 xcodegen，无法自动编译 NuwaxShare.appex；请安装 xcodegen 或传 --appex')
    xcodebuild = shutil.which('xcodebuild')
    if xcodebuild is None:
        fail('缺少 xcodebuild，无法自动编译 NuwaxShare.appex；请安装完整 Xcode 或传 --appex')
    check = subprocess.run([xcodebuild, '-version'], capture_output=True, text=True)
    if check.returncode != 0:
        fail('xcodebuild 不可用：' + (check.stderr or check.stdout).strip())

    source_dir = ROOT / 'native/ios-share'
    for name in ('ShareViewController.swift', 'ShareInboxWriter.swift'):
        if not (source_dir / name).is_file():
            fail(f'找不到分享扩展源码：{source_dir / name}')

    profile_uuid = install_build_profile(profile_path, profile_data)
    team = profile_team(profile_data) or TEAM
    version_name, version_code = manifest_version()
    is_distribution = mode == 'distribution'
    configuration = share_configuration(mode)
    build_dir = share_build_dir(mode)
    identity = os.environ.get('NUWAX_IOS_DISTRIBUTION_IDENTITY', 'Apple Distribution') if is_distribution else 'Apple Development'

    if build_dir.exists():
        shutil.rmtree(build_dir)
    build_dir.mkdir(parents=True, exist_ok=True)

    info_plist = build_dir / 'NuwaxShare-Info.plist'
    info = {
        'CFBundleDevelopmentRegion': 'zh_CN',
        'CFBundleDisplayName': '女娲伙伴',
        'CFBundleExecutable': '$(EXECUTABLE_NAME)',
        'CFBundleIdentifier': '$(PRODUCT_BUNDLE_IDENTIFIER)',
        'CFBundleInfoDictionaryVersion': '6.0',
        'CFBundleName': '$(PRODUCT_NAME)',
        'CFBundlePackageType': 'XPC!',
        'CFBundleShortVersionString': '$(MARKETING_VERSION)',
        'CFBundleVersion': '$(CURRENT_PROJECT_VERSION)',
        'NSExtension': {
            'NSExtensionPointIdentifier': 'com.apple.share-services',
            'NSExtensionPrincipalClass': '$(PRODUCT_MODULE_NAME).ShareViewController',
            'NSExtensionAttributes': {
                'NSExtensionActivationRule': {
                    'NSExtensionActivationSupportsText': True,
                    'NSExtensionActivationSupportsWebURLWithMaxCount': 1,
                    'NSExtensionActivationSupportsImageWithMaxCount': 9,
                    'NSExtensionActivationSupportsMovieWithMaxCount': 1,
                    'NSExtensionActivationSupportsFileWithMaxCount': 10,
                },
            },
        },
    }
    info_plist.write_bytes(plistlib.dumps(info))

    entitlements = build_dir / 'NuwaxShare.entitlements'
    entitlements.write_bytes(plistlib.dumps({'com.apple.security.application-groups': [GROUP]}))

    spec = {
        'name': 'NuwaxShare',
        'options': {
            'bundleIdPrefix': 'com.nuwax.app',
            'deploymentTarget': {'iOS': '15.0'},
        },
        'targets': {
            'NuwaxShare': {
                'type': 'app-extension',
                'platform': 'iOS',
                'sources': [
                    str(source_dir / 'ShareViewController.swift'),
                    str(source_dir / 'ShareInboxWriter.swift'),
                ],
                'settings': {
                    'base': {
                        'PRODUCT_BUNDLE_IDENTIFIER': BUNDLE_ID,
                        'PRODUCT_NAME': 'NuwaxShare',
                        'INFOPLIST_FILE': str(info_plist),
                        'INFOPLIST_OUTPUT_FORMAT': 'binary',
                        'GENERATE_INFOPLIST_FILE': 'NO',
                        'IPHONEOS_DEPLOYMENT_TARGET': '15.0',
                        'SWIFT_VERSION': '5.0',
                        'APPLICATION_EXTENSION_API_ONLY': 'YES',
                        'SKIP_INSTALL': 'YES',
                        'TARGETED_DEVICE_FAMILY': '1,2',
                        'MARKETING_VERSION': version_name,
                        'CURRENT_PROJECT_VERSION': version_code,
                        'DEVELOPMENT_TEAM': team,
                        'CODE_SIGN_STYLE': 'Manual',
                        'CODE_SIGN_IDENTITY': identity,
                        'PROVISIONING_PROFILE_SPECIFIER': profile_uuid,
                        'CODE_SIGN_ENTITLEMENTS': str(entitlements),
                    },
                },
            },
        },
        'schemes': {
            'NuwaxShare': {
                'build': {
                    'targets': {
                        'NuwaxShare': 'all',
                    },
                },
            },
        },
    }
    spec_path = build_dir / 'project.json'
    spec_path.write_text(json.dumps(spec, indent=2) + '\n')
    project_path = build_dir / 'NuwaxShare.xcodeproj'
    symroot = build_dir / 'build'

    print(f'[share] 开始编译 NuwaxShare.appex（{mode}，{configuration}）…')
    run = subprocess.run(['xcodegen', 'generate', '--spec', str(spec_path), '--project', str(build_dir)], cwd=ROOT)
    if run.returncode != 0:
        fail('生成 NuwaxShare 工程失败')
    run = subprocess.run([
        'xcodebuild',
        '-project', str(project_path),
        '-target', 'NuwaxShare',
        '-configuration', configuration,
        '-sdk', 'iphoneos',
        '-allowProvisioningUpdates',
        'CODE_SIGN_IDENTITY=' + identity,
        'SYMROOT=' + str(symroot),
        'build',
    ], cwd=ROOT)
    if run.returncode != 0:
        fail('编译 NuwaxShare.appex 失败')
    appex = symroot / (configuration + '-iphoneos') / APPEX_NAME
    if not appex.is_dir():
        fail(f'xcodebuild 已完成，但未找到产物：{appex}')
    print(f'[share] 已生成：{appex}')
    return appex


def share_fingerprint(mode, profile_path):
    digest = hashlib.sha256()
    digest.update(mode.encode())
    files = [Path(__file__), ROOT / 'manifest.json', Path(profile_path)]
    source_dir = ROOT / 'native/ios-share'
    if source_dir.is_dir():
        files += sorted(path for path in source_dir.rglob('*') if path.is_file())
    for path in files:
        digest.update(str(path).encode() + b'\0')
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def cached_share_appex(mode, fingerprint):
    configuration = share_configuration(mode)
    appex = share_build_dir(mode) / 'build' / (configuration + '-iphoneos') / APPEX_NAME
    stamp = share_build_dir(mode) / 'source-fingerprint.json'
    try:
        data = json.loads(stamp.read_text())
        if data == {'fingerprint': fingerprint} and appex.is_dir():
            return appex
    except (OSError, ValueError):
        pass
    return None


def ensure_share_appex(mode, profile_path, profile_data):
    fingerprint = share_fingerprint(mode, profile_path)
    appex = cached_share_appex(mode, fingerprint)
    if appex is not None:
        print('[share] 扩展源码和构建输入未变化，复用已验证产物。')
        return appex
    appex = build_share_appex(mode, profile_path, profile_data)
    if share_fingerprint(mode, profile_path) != fingerprint:
        fail('编译期间扩展源码或签名输入发生变化，请重新准备。')
    stamp = share_build_dir(mode) / 'source-fingerprint.json'
    stamp.parent.mkdir(parents=True, exist_ok=True)
    stamp.write_text(json.dumps({'fingerprint': fingerprint}) + '\n')
    return appex


def stage(appex, profile_path, mode):
    mode = mode or 'development'
    profile_path = Path(profile_path).expanduser().resolve()
    if not profile_path.is_file():
        fail(f'找不到描述文件：{profile_path}')
    profile = validate_profile(profile_path, mode)
    validate_appex(appex, profile)

    destination_profile = PROFILE_DIR / CLOUD_PROFILE
    destination_profile.parent.mkdir(parents=True, exist_ok=True)
    if profile_path != destination_profile.resolve():
        shutil.copyfile(profile_path, destination_profile)
    os.chmod(destination_profile, 0o600)

    plugin_plugins = PLUGIN / 'Plugins'
    plugin_plugins.mkdir(parents=True, exist_ok=True)
    destination = plugin_plugins / APPEX_NAME
    with tempfile.TemporaryDirectory(prefix='nuwax-share-stage-', dir=plugin_plugins) as temp:
        staged = Path(temp) / APPEX_NAME
        shutil.copytree(appex, staged, symlinks=True)
        if destination.exists():
            shutil.rmtree(destination)
        staged.replace(destination)

    config = json.loads(EXTENSION_CONFIG.read_text()) if EXTENSION_CONFIG.exists() else {}
    config[APPEX_NAME] = {
        'identifier': BUNDLE_ID,
        'profile': CLOUD_PROFILE,
        'entitlements': {'com.apple.security.application-groups': [GROUP]},
    }
    EXTENSION_CONFIG.write_text(json.dumps(config, ensure_ascii=False, indent=2) + '\n')
    print(f'已就绪（{mode}）：')
    print('  ' + str(destination.relative_to(ROOT)))
    print('  ' + str(destination_profile.relative_to(ROOT)))
    print('  ' + str(EXTENSION_CONFIG.relative_to(ROOT)))


def clean():
    appex = PLUGIN / 'Plugins' / APPEX_NAME
    profile = PROFILE_DIR / CLOUD_PROFILE
    removed = []
    for item in (appex, profile):
        if item.exists():
            shutil.rmtree(item) if item.is_dir() else item.unlink()
            removed.append(str(item.relative_to(ROOT)))
    plugins_dir = PLUGIN / 'Plugins'
    if plugins_dir.is_dir() and not any(plugins_dir.iterdir()):
        plugins_dir.rmdir()
    if BUILD_DIR.exists():
        shutil.rmtree(BUILD_DIR)
        removed.append(str(BUILD_DIR.relative_to(ROOT)))
    if removed:
        print('已清理分享扩展材料：' + '、'.join(removed))
    else:
        print('没有需要清理的分享扩展材料')
    print('ios-extension.json 节点保留，下次执行开发 / 正式命令会重新准备固定名称的描述文件。')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--appex', type=Path, default=None, help='已签名 NuwaxShare.appex 或包含它的 .app')
    parser.add_argument('--profile', type=Path, default=None, help='扩展描述文件，默认按开发 / 正式模式选择 nativeResources/ios 下的文件')
    parser.add_argument('--mode', choices=['development', 'distribution'], default='development')
    parser.add_argument('--distribution', action='store_true', help='等价于 --mode distribution')
    parser.add_argument('--clean', action='store_true', help='删除已 stage 的 appex 与构建目录')
    parser.add_argument('--no-auto-build', action='store_true', help='缺少 --appex 时不自动编译，直接报错')
    args = parser.parse_args()

    if args.clean:
        clean()
        return

    mode = 'distribution' if args.distribution else args.mode
    profile_path = resolve_profile(mode, args.profile)
    profile = validate_profile(profile_path, mode)

    if args.appex is not None:
        appex = args.appex.expanduser().resolve()
        if appex.suffix == '.app':
            appex = appex / 'PlugIns' / APPEX_NAME
        if not appex.is_dir():
            fail(f'找不到扩展：{appex}')
    else:
        if args.no_auto_build:
            fail('未传 --appex，且指定了 --no-auto-build')
        appex = ensure_share_appex(mode, profile_path, profile)

    stage(appex, profile_path, mode)


if __name__ == '__main__':
    main()
