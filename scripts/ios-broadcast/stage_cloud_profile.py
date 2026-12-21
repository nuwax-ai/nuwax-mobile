#!/usr/bin/env python3
"""Stage the broadcast profile selected for the current HBuilderX cloud build."""
import argparse
import hashlib
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from prepare_cloud import profile_data, validate_profile
from signed_extension import copy_signed_extension, signing_identity

ROOT = Path(__file__).resolve().parents[2]


def stage_extension(signing_home, mode, root):
    signing_dir = Path(signing_home) / 'ios-app'
    source = signing_dir / ('AppStore/MeetingBroadcast.appex' if mode == 'release' else 'MeetingBroadcast.appex')
    profile_name = 'NuwaxBroadcastDistribution.mobileprovision' if mode == 'release' else 'NuwaxBroadcastDevelopment.mobileprovision'
    profile = profile_data(signing_dir / profile_name)
    info = plistlib.loads((source / 'Info.plist').read_bytes())
    if info.get('CFBundleIdentifier') != 'com.nuwax.app.broadcast' or info.get('RTCAppGroupIdentifier') != 'group.com.nuwax.app':
        raise ValueError('广播扩展 Bundle ID 或 App Group 不匹配')
    certificates = {hashlib.sha1(cert).hexdigest().upper() for cert in profile.get('DeveloperCertificates', [])}
    if signing_identity(source.resolve()) not in certificates:
        raise ValueError('广播扩展签名证书与所选描述文件不匹配')
    manifest = json.loads((root / 'manifest.json').read_text())
    destination = root / 'uni_modules/nuwax-livekit/utssdk/app-ios/Plugins/MeetingBroadcast.appex'
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='nuwax-broadcast-stage-', dir=destination.parent) as temp:
        staged = Path(temp) / destination.name
        copy_signed_extension(source, staged, version=(manifest['versionName'], manifest['versionCode']))
        if destination.exists():
            shutil.rmtree(destination)
        staged.replace(destination)
    print('[ios-cloud] 已准备与应用版本一致的会议广播扩展。')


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
    local = ROOT / ('local-signing' if (ROOT / 'local-signing').is_dir() else '.local-signing')
    signing = Path(os.environ.get('NUWAX_SIGNING_HOME') or (local if local.is_dir() else Path.home() / 'workspace/nuwax-signing'))
    try:
        stage(signing, args.mode, ROOT / 'nativeResources/ios/MeetingBroadcast.mobileprovision')
        stage_extension(signing, args.mode, ROOT)
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        sys.exit('错误：无法准备会议广播描述文件：%s' % error)


if __name__ == '__main__':
    main()
