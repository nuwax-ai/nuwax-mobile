#!/usr/bin/env python3
"""Read HBuilderX's saved selection after form validation; fail closed if unavailable."""
import hashlib
import json
import os
import plistlib
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


def selected_mode(root, user_data, verify=False):
    root = Path(root).resolve()
    project_id = hashlib.md5(str(root).encode()).hexdigest()
    settings = Path(user_data) / 'projects' / project_id / 'setting.json'
    data = json.loads(settings.read_text())['appPack']
    profile = Path(data['IOS_PROFILE']).expanduser()
    if not profile.is_file() or not data.get('IOS_CERTFILE'):
        raise ValueError('HBuilderX 主 App 证书或描述文件未选择')
    decoded = subprocess.run(['security', 'cms', '-D', '-i', str(profile)], capture_output=True, check=True)
    info = plistlib.loads(decoded.stdout)
    team = (info.get('TeamIdentifier') or [''])[0]
    ent = info.get('Entitlements', {})
    if not team or ent.get('application-identifier') != team + '.com.nuwax.app':
        raise ValueError('主 App 描述文件的 App ID 不匹配')
    expiry = info.get('ExpirationDate')
    if not isinstance(expiry, datetime) or expiry.replace(tzinfo=timezone.utc) <= datetime.now(timezone.utc):
        raise ValueError('主 App 描述文件已过期或缺少有效期')
    if ent.get('get-task-allow') is True and info.get('ProvisionedDevices'):
        mode = 'debug'
    elif ent.get('get-task-allow') is False and not info.get('ProvisionedDevices') and not info.get('ProvisionsAllDevices'):
        mode = 'release'
    else:
        raise ValueError('不支持此主 App 描述文件类型；请选择开发或 App Store 发行描述文件')
    if verify:
        share_profile = 'NuwaxShareDistribution.mobileprovision' if mode == 'release' else 'NuwaxShareDevelopment.mobileprovision'
        for name, bundle in [('NuwaxVoiceNoteWidget.mobileprovision', 'voicenote'),
                             ('MeetingBroadcast.mobileprovision', 'broadcast'),
                             (share_profile, 'share')]:
            path = root / 'nativeResources/ios' / name
            extension = plistlib.loads(subprocess.run(['security', 'cms', '-D', '-i', str(path)], capture_output=True, check=True).stdout)
            ext_ent = extension.get('Entitlements', {})
            if ext_ent.get('application-identifier') != team + '.com.nuwax.app.' + bundle:
                raise ValueError(name + ' 的 App ID 或 Team 不匹配')
            if ext_ent.get('get-task-allow') != ent.get('get-task-allow'):
                raise ValueError(name + ' 的开发/发行类型与主 App 不匹配')
            if not set(info.get('DeveloperCertificates', [])) & set(extension.get('DeveloperCertificates', [])):
                raise ValueError(name + ' 与主 App 描述文件没有共同证书')
            if mode == 'debug' and not set(info.get('ProvisionedDevices', [])) <= set(extension.get('ProvisionedDevices', [])):
                raise ValueError(name + ' 未覆盖主 App 的全部开发设备')
        try:
            config = json.loads((root / 'nativeResources/ios/ios-extension.json').read_text())
        except (OSError, ValueError) as error:
            raise ValueError('无法读取 ios-extension.json：%s' % error)
        node = config.get('NuwaxShare.appex') if isinstance(config, dict) else None
        if not isinstance(node, dict) or node.get('identifier') != 'com.nuwax.app.share' or node.get('profile') != share_profile:
            raise ValueError('NuwaxShare.appex 配置与当前主 App 签名模式不匹配')
        if not (root / 'uni_modules/nuwax-share-target/utssdk/app-ios/Plugins/NuwaxShare.appex/Info.plist').is_file():
            raise ValueError('缺少分享扩展云打包产物 NuwaxShare.appex')
    return mode


if __name__ == '__main__':
    try:
        print(selected_mode(sys.argv[1], sys.argv[2], '--verify' in sys.argv[3:]))
    except (OSError, ValueError, KeyError, IndexError, subprocess.CalledProcessError, plistlib.InvalidFileException) as error:
        sys.exit('[ios-cloud] 无法读取 HBuilderX 当前主 App 签名选择：%s' % error)
