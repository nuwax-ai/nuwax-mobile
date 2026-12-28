#!/usr/bin/env python3
"""Prepare the signed Share extension for a local iOS package without cloud staging."""
import argparse
import os
from pathlib import Path

import prepare_cloud as share


def find_profile(mode, explicit=None):
    if explicit:
        return share.resolve_profile(mode, explicit)
    name = share.DIST_PROFILE if mode == 'distribution' else share.DEV_PROFILE
    # Prefer the private signing directory to possibly stale cloud-staged material.
    candidates = [share.SIGNING_HOME / 'ios-app' / name, share.PROFILE_DIR / name]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    # Xcode stores profiles by UUID rather than their descriptive name.
    directories = [Path.home() / 'Library/Developer/Xcode/UserData/Provisioning Profiles',
                   Path.home() / 'Library/MobileDevice/Provisioning Profiles']
    for directory in directories:
        for candidate in sorted(directory.glob('*.mobileprovision')):
            try:
                profile = share.decode_profile(candidate)
            except (SystemExit, ValueError):
                continue
            if profile.get('Entitlements', {}).get('application-identifier') == f'{share.TEAM}.{share.BUNDLE_ID}':
                try:
                    share.validate_profile(candidate, mode)
                except SystemExit:
                    continue
                return candidate
    share.fail(f'找不到分享扩展 {mode} 描述文件（{name}）。请从 Apple 开发者账号安全获取后放入 '
               f'{share.SIGNING_HOME / "ios-app"}，或设置 NUWAX_IOS_SHARE_PROFILE。'
               ' 开发描述文件需要包含目标设备和 App Group group.com.nuwax.app。')


def prepare(mode, check_only=False):
    profile_path = find_profile(mode, os.environ.get('NUWAX_IOS_SHARE_PROFILE'))
    profile = share.validate_profile(profile_path, mode)
    configured = os.environ.get('NUWAX_IOS_SHARE_APPEX')
    if configured:
        appex = Path(configured).expanduser().resolve()
        if not appex.is_dir():
            share.fail(f'找不到指定的分享扩展：{appex}')
        share.validate_appex(appex, profile)
    elif not check_only:
        build_mode = 'performance' if mode == 'development' and os.environ.get('NUWAX_IOS_PERF') == '1' else mode
        appex = share.ensure_share_appex(build_mode, profile_path, profile)
        share.validate_appex(appex, profile)
    print(f'[ios-share] {mode} 描述文件已验证：{profile_path}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mode', choices=['development', 'distribution'], required=True)
    parser.add_argument('--check', action='store_true', help='只检查已有签名材料')
    args = parser.parse_args()
    prepare(args.mode, args.check)
