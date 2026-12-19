#!/usr/bin/env python3
"""Embed the matching signed ReplayKit extension in the standalone iOS host."""
import hashlib
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from ios_push_config import selected_profile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'ios-broadcast'))
from signed_extension import copy_signed_extension, signed_entitlements, signing_identity

GROUP = 'group.com.nuwax.app'
EXTENSION_ID = 'com.nuwax.app.broadcast'
app = Path(sys.argv[1]).resolve()
workspace = Path(os.environ.get('NUWAX_WORKSPACE_ROOT') or Path.home() / 'workspace').expanduser()
project_root = Path(__file__).resolve().parents[3]
project_signing = project_root / ('local-signing' if (project_root / 'local-signing').is_dir() else '.local-signing')
signing_home = Path(os.environ.get('NUWAX_SIGNING_HOME') or (project_signing if project_signing.is_dir() else workspace / 'nuwax-signing')).expanduser()
default_extension = signing_home / 'ios-app/MeetingBroadcast.appex'
extension = Path(os.environ.get('NUWAX_IOS_BROADCAST_APPEX') or default_extension).expanduser().resolve()


def info(path):
    return plistlib.loads((path / 'Info.plist').read_bytes())


host_info, ext_info = info(app), info(extension)
assert host_info.get('RTCAppGroupIdentifier') == GROUP and host_info.get('RTCScreenSharingExtension') == EXTENSION_ID
assert ext_info.get('CFBundleIdentifier') == EXTENSION_ID and ext_info.get('RTCAppGroupIdentifier') == GROUP
host_version = (str(host_info.get('CFBundleShortVersionString')), str(host_info.get('CFBundleVersion')))
extension_version = (str(ext_info.get('CFBundleShortVersionString')), str(ext_info.get('CFBundleVersion')))
if extension_version != host_version:
    print(f'Broadcast extension version {extension_version} differs from host {host_version}; repackaging copy will use host version')

profile = selected_profile()
ext_profile = plistlib.loads(subprocess.check_output(['security', 'cms', '-D', '-i', str(extension / 'embedded.mobileprovision')]))
team = os.environ['IOS_DEVELOPMENT_TEAM']
ext_ent = ext_profile.get('Entitlements', {})
assert ext_profile.get('ExpirationDate').replace(tzinfo=timezone.utc) > datetime.now(timezone.utc), 'Broadcast profile expired'
assert team in ext_profile.get('TeamIdentifier', []) and ext_ent.get('application-identifier') == f'{team}.{EXTENSION_ID}'
assert ext_ent.get('get-task-allow', False) == profile['Entitlements'].get('get-task-allow', False)
assert GROUP in ext_ent.get('com.apple.security.application-groups', [])
assert set(profile.get('ProvisionedDevices', [])).issubset(ext_profile.get('ProvisionedDevices', [])), 'Broadcast profile does not cover all host devices'
host_certs = {hashlib.sha1(c).hexdigest().upper() for c in profile.get('DeveloperCertificates', [])}
ext_certs = {hashlib.sha1(c).hexdigest().upper() for c in ext_profile.get('DeveloperCertificates', [])}
assert host_certs & ext_certs, 'Host and broadcast profiles have no common signing certificate'
ext_signed = signed_entitlements(extension)
assert ext_signed.get('application-identifier') == f'{team}.{EXTENSION_ID}'
assert GROUP in ext_signed.get('com.apple.security.application-groups', [])
host_signed = signed_entitlements(app)
assert GROUP in host_signed.get('com.apple.security.application-groups', []), 'Host signature lacks broadcast App Group'
for name in ('LiveKitWebRTC', 'RustLiveKitFFI'):
    assert (app / 'Frameworks' / f'{name}.framework' / name).is_file(), f'Missing {name} for broadcast extension'

with tempfile.TemporaryDirectory(prefix='nuwax-broadcast-sign-', dir=app.parent) as temp:
    temp_dir = Path(temp)
    identity = signing_identity(extension)
    assert identity in host_certs and identity in ext_certs, 'Broadcast signing certificate does not match host profile'
    identities = subprocess.check_output(['security', 'find-identity', '-v', '-p', 'codesigning'], text=True)
    assert identity in identities, 'Matching signing identity is unavailable'
    destination = app / 'PlugIns' / 'MeetingBroadcast.appex'
    staged = temp_dir / destination.name
    copy_signed_extension(extension, staged, identity=identity, version=host_version)
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        shutil.rmtree(destination)
    staged.replace(destination)
    ents = temp_dir / 'host-entitlements.plist'
    ents.write_bytes(plistlib.dumps(host_signed))
    subprocess.run(['codesign', '--force', '--sign', identity, '--entitlements', str(ents), str(app)], check=True)

subprocess.run(['codesign', '--verify', '--deep', '--strict', str(app)], check=True)
assert GROUP in signed_entitlements(app).get('com.apple.security.application-groups', [])
print('Embedded and signed ReplayKit broadcast extension with shared App Group')
