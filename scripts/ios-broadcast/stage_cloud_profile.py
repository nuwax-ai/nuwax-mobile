#!/usr/bin/env python3
"""Stage the broadcast profile selected for the current HBuilderX cloud build."""
import argparse
import hashlib
import os
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

from prepare_cloud import profile_data, validate_profile

ROOT = Path(__file__).resolve().parents[2]


def stage(signing_home, mode, destination):
    signing_dir = Path(signing_home) / 'ios-app'
    suffix = 'Distribution' if mode == 'release' else 'Development'
    host_name = 'NuwaxAppProfileDistribution.mobileprovision' if mode == 'release' else 'NuwaxAppProfile.mobileprovision'
    host = profile_data(signing_dir / host_name)
    source = signing_dir / ('NuwaxBroadcast' + suffix + '.mobileprovision')
    extension = profile_data(source)
    release = mode == 'release'
    team = validate_profile(host, 'com.nuwax.app', 'group.com.nuwax.app', app_store=release)
    validate_profile(extension, 'com.nuwax.app.broadcast', 'group.com.nuwax.app', team, app_store=release)
    if not release and (not host['Entitlements'].get('get-task-allow') or not extension['Entitlements'].get('get-task-allow')):
        raise ValueError('调试基座需要开发描述文件')
    host_certs = {hashlib.sha256(cert).digest() for cert in host.get('DeveloperCertificates', [])}
    extension_certs = {hashlib.sha256(cert).digest() for cert in extension.get('DeveloperCertificates', [])}
    if not host_certs.intersection(extension_certs):
        raise ValueError('主应用与广播描述文件没有共同的签名证书')
    if not release and not set(host.get('ProvisionedDevices', [])).issubset(extension.get('ProvisionedDevices', [])):
        raise ValueError('广播描述文件未覆盖主应用的全部调试设备')
    for profile in (host, extension):
        expiry = profile.get('ExpirationDate')
        if not isinstance(expiry, datetime) or expiry.replace(tzinfo=timezone.utc) <= datetime.now(timezone.utc):
            raise ValueError('广播或主应用描述文件已过期或缺少有效期')
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, destination)
    os.chmod(destination, 0o600)
    print('[ios-cloud] 已准备会议广播扩展描述文件。')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=['debug', 'release'])
    args = parser.parse_args()
    local = ROOT / '.local-signing'
    signing = Path(os.environ.get('NUWAX_SIGNING_HOME') or (local if local.is_dir() else Path.home() / 'workspace/nuwax-signing'))
    try:
        stage(signing, args.mode, ROOT / 'nativeResources/ios/MeetingBroadcast.mobileprovision')
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        sys.exit('错误：无法准备会议广播描述文件：%s' % error)


if __name__ == '__main__':
    main()
