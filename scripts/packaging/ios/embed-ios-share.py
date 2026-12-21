#!/usr/bin/env python3
"""Embed NuwaxShare.appex into a signed iOS host App before packaging."""
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'scripts/ios-broadcast'))
from signed_extension import signed_entitlements, signing_identity  # noqa: E402

GROUP = 'group.com.nuwax.app'
BUNDLE_ID = 'com.nuwax.app.share'
APPEX_NAME = 'NuwaxShare.appex'
app = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else None
if app is None or not app.is_dir():
    sys.exit('usage: embed-ios-share.py <host .app>')

workspace = Path(os.environ.get('NUWAX_WORKSPACE_ROOT') or Path.home() / 'workspace').expanduser()
project_signing = ROOT / ('local-signing' if (ROOT / 'local-signing').is_dir() else '.local-signing')
signing_home = Path(os.environ.get('NUWAX_SIGNING_HOME') or (project_signing if project_signing.is_dir() else workspace / 'nuwax-signing')).expanduser()
candidates = [
    Path(os.environ['NUWAX_IOS_SHARE_APPEX']).expanduser() if os.environ.get('NUWAX_IOS_SHARE_APPEX') else None,
    ROOT / 'out/ios-share-build/build/Debug-iphoneos' / APPEX_NAME,
    ROOT / 'out/ios-share-build/build/Release-iphoneos' / APPEX_NAME,
    ROOT / 'out/ios-share-derived/Build/Products/Debug-iphoneos/NuwaxShareHost.app/PlugIns' / APPEX_NAME,
    ROOT / 'out/ios-share-derived/Build/Products/Release-iphoneos/NuwaxShareHost.app/PlugIns' / APPEX_NAME,
    ROOT / 'uni_modules/nuwax-share-target/utssdk/app-ios/Plugins' / APPEX_NAME,
    signing_home / 'ios-app/NuwaxShare.appex',
]
extension = next((p.resolve() for p in candidates if p is not None and p.is_dir()), None)
if extension is None:
    sys.exit('找不到 NuwaxShare.appex，请先导出扩展或设置 NUWAX_IOS_SHARE_APPEX')


def info(path):
    return plistlib.loads((path / 'Info.plist').read_bytes())


host_info = info(app)
ext_info = info(extension)
if ext_info.get('CFBundleIdentifier') != BUNDLE_ID:
    sys.exit('NuwaxShare.appex Bundle ID 必须为 ' + BUNDLE_ID)
if ext_info.get('NSExtension', {}).get('NSExtensionPointIdentifier') != 'com.apple.share-services':
    sys.exit('NuwaxShare.appex 不是 Share Extension')
if not (extension / str(ext_info.get('CFBundleExecutable', ''))).is_file():
    sys.exit('NuwaxShare.appex 缺少可执行文件')
for key in ('CFBundleVersion', 'CFBundleShortVersionString'):
    if str(host_info.get(key)) != str(ext_info.get(key)):
        sys.exit(f'NuwaxShare.appex {key} 与主 App 不一致')

host_ent = signed_entitlements(app)
if GROUP not in host_ent.get('com.apple.security.application-groups', []):
    sys.exit('主 App 签名 entitlements 缺少 App Group ' + GROUP)
ext_ent = signed_entitlements(extension)
if GROUP not in ext_ent.get('com.apple.security.application-groups', []):
    sys.exit('NuwaxShare.appex 签名 entitlements 缺少 App Group ' + GROUP)
subprocess.run(['codesign', '--verify', '--deep', '--strict', str(extension)], check=True)

identity = signing_identity(app)
with tempfile.TemporaryDirectory(prefix='nuwax-share-embed-', dir=app.parent) as temp:
    temp_dir = Path(temp)
    staged = temp_dir / APPEX_NAME
    shutil.copytree(extension, staged, symlinks=True)
    destination = app / 'PlugIns' / APPEX_NAME
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        shutil.rmtree(destination)
    staged.replace(destination)
    ents_path = temp_dir / 'host-entitlements.plist'
    ents_path.write_bytes(plistlib.dumps(host_ent))
    subprocess.run(['codesign', '--force', '--sign', identity, '--entitlements', str(ents_path), str(app)], check=True)

subprocess.run(['codesign', '--verify', '--deep', '--strict', str(app)], check=True)
print('Embedded NuwaxShare.appex into ' + str(app))
