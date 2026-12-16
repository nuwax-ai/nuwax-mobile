#!/usr/bin/env python3
"""检查 NuwaxShare 分享扩展的云打包输入或最终 IPA。"""
import argparse
import json
import plistlib
import subprocess
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[2]
PLUGIN = ROOT / 'uni_modules/nuwax-share-target/utssdk/app-ios'
APPEX_NAME = 'NuwaxShare.appex'
BUNDLE_ID = 'com.nuwax.app.share'
GROUP = 'group.com.nuwax.app'
EXTENSION_CONFIG = ROOT / 'nativeResources/ios/ios-extension.json'
DEV_PROFILE = 'NuwaxShareDevelopment.mobileprovision'
DIST_PROFILE = 'NuwaxShareDistribution.mobileprovision'


def decode_profile(raw):
    result = subprocess.run(['openssl', 'smime', '-verify', '-inform', 'DER', '-noverify'],
                            input=raw, capture_output=True)
    if result.returncode:
        raise ValueError('描述文件无法解码')
    return plistlib.loads(result.stdout)


def check_profile(profile, mode, errors):
    ent = profile.get('Entitlements', {})
    if not str(ent.get('application-identifier', '')).endswith('.' + BUNDLE_ID):
        errors.append('分享扩展描述文件 App ID 不匹配')
    if GROUP not in ent.get('com.apple.security.application-groups', []):
        errors.append('分享扩展描述文件未授权 App Group')
    expiry = profile.get('ExpirationDate')
    if expiry is not None and expiry.tzinfo is None:
        expiry = expiry.replace(tzinfo=timezone.utc)
    if expiry is None or expiry <= datetime.now(timezone.utc):
        errors.append('分享扩展描述文件已过期')
    if mode == 'development':
        if ent.get('get-task-allow') is not True:
            errors.append('开发模式需要 Development 描述文件')
    else:
        if ent.get('get-task-allow') is not False:
            errors.append('正式模式需要 Distribution 描述文件')
        if profile.get('ProvisionedDevices') or profile.get('ProvisionsAllDevices'):
            errors.append('正式模式不能使用带开发设备的描述文件')


def check_extension_info(info, errors, label='分享扩展'):
    if info.get('CFBundleIdentifier') != BUNDLE_ID:
        errors.append(label + ' Bundle ID 不匹配')
    ext = info.get('NSExtension', {})
    if not isinstance(ext, dict) or ext.get('NSExtensionPointIdentifier') != 'com.apple.share-services':
        errors.append(label + ' 不是 Share Extension')
    if not ext.get('NSExtensionPrincipalClass'):
        errors.append(label + ' 缺少 NSExtensionPrincipalClass')


def audit_staged(mode):
    errors = []
    appex = PLUGIN / 'Plugins' / APPEX_NAME
    if not (appex / 'Info.plist').is_file():
        return ['缺少云打包输入：' + str(appex.relative_to(ROOT))]
    info = plistlib.loads((appex / 'Info.plist').read_bytes())
    check_extension_info(info, errors)
    if not (appex / str(info.get('CFBundleExecutable', ''))).is_file():
        errors.append('分享扩展缺少可执行文件')
    manifest = json.loads((ROOT / 'manifest.json').read_text())
    if (str(info.get('CFBundleShortVersionString')), str(info.get('CFBundleVersion'))) != (
        str(manifest['versionName']), str(manifest['versionCode'])
    ):
        errors.append('分享扩展版本与 manifest.json 不一致')
    config = json.loads(EXTENSION_CONFIG.read_text()) if EXTENSION_CONFIG.exists() else {}
    node = config.get(APPEX_NAME)
    if not isinstance(node, dict) or node.get('identifier') != BUNDLE_ID:
        errors.append('nativeResources/ios/ios-extension.json 缺少分享扩展节点')
    else:
        profile_name = node.get('profile', '')
        expected = DEV_PROFILE if mode == 'development' else DIST_PROFILE
        if profile_name != expected:
            errors.append(f'ios-extension.json profile={profile_name}，当前模式 {mode} 预期 {expected}')
        profile_path = ROOT / 'nativeResources/ios' / profile_name
        if not profile_path.is_file():
            errors.append('缺少描述文件：' + str(profile_path))
        else:
            check_profile(decode_profile(profile_path.read_bytes()), mode, errors)
    return errors


def audit_ipa(path, mode):
    errors = []
    with zipfile.ZipFile(path) as archive:
        names = set(archive.namelist())
        hosts = [n for n in names if len(PurePosixPath(n).parts) == 3
                 and n.startswith('Payload/') and n.endswith('.app/Info.plist')]
        if len(hosts) != 1:
            return ['IPA 中未找到唯一主 App']
        host_root = hosts[0].rsplit('/', 1)[0]
        host = plistlib.loads(archive.read(hosts[0]))
        candidates = [n for n in names if n.startswith(host_root + '/PlugIns/')
                      and len(PurePosixPath(n).parts) == 5 and n.endswith('.appex/Info.plist')]
        selected = None
        for name in sorted(candidates):
            info = plistlib.loads(archive.read(name))
            if info.get('CFBundleIdentifier') == BUNDLE_ID:
                selected = (name, info)
                break
        if selected is None:
            return ['IPA 未嵌入 NuwaxShare.appex']
        name, info = selected
        check_extension_info(info, errors)
        for key in ('CFBundleVersion', 'CFBundleShortVersionString'):
            if str(info.get(key, '')) != str(host.get(key, '')):
                errors.append('主 App 与分享扩展版本不一致：' + key)
        ext_root = name.rsplit('/', 1)[0]
        if ext_root + '/' + str(info.get('CFBundleExecutable', '')) not in names:
            errors.append('分享扩展缺少可执行文件')
        for entry, label in ((host_root, '主 App '), (ext_root, '分享扩展 ')):
            profile_entry = entry + '/embedded.mobileprovision'
            if profile_entry not in names:
                errors.append(label + '缺少 embedded.mobileprovision')
                continue
            try:
                profile = decode_profile(archive.read(profile_entry))
                ent = profile.get('Entitlements', {})
                if GROUP not in ent.get('com.apple.security.application-groups', []):
                    errors.append(label + '描述文件未授权 App Group')
                if label.strip() == '分享扩展':
                    check_profile(profile, mode, errors)
            except ValueError as error:
                errors.append(f'{label}描述文件无法读取：{error}')
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mode', choices=['development', 'distribution'], default='development')
    parser.add_argument('--ipa', type=Path, default=None)
    args = parser.parse_args()
    errors = audit_ipa(args.ipa, args.mode) if args.ipa else audit_staged(args.mode)
    for error in errors:
        print('[FAIL] ' + error)
    if errors:
        return 1
    print('NuwaxShare 分享扩展配置检查通过')
    return 0


if __name__ == '__main__':
    sys.exit(main())
