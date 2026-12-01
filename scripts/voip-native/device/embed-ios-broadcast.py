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

GROUP = 'group.com.nuwax.app'
EXTENSION_ID = 'com.nuwax.app.broadcast'
app = Path(sys.argv[1]).resolve()
workspace = Path(os.environ.get('NUWAX_WORKSPACE_ROOT') or Path.home() / 'workspace').expanduser()
signing_home = Path(os.environ.get('NUWAX_SIGNING_HOME') or workspace / 'nuwax-signing').expanduser()
default_extension = signing_home / 'ios-app/MeetingBroadcast.appex'
extension = Path(os.environ.get('NUWAX_IOS_BROADCAST_APPEX') or default_extension).expanduser().resolve()


def info(path):
    return plistlib.loads((path / 'Info.plist').read_bytes())


def entitlements(path):
    return plistlib.loads(subprocess.check_output(['codesign', '-d', '--entitlements', ':-', str(path)], stderr=subprocess.DEVNULL))


host_info, ext_info = info(app), info(extension)
assert host_info.get('RTCAppGroupIdentifier') == GROUP and host_info.get('RTCScreenSharingExtension') == EXTENSION_ID
assert ext_info.get('CFBundleIdentifier') == EXTENSION_ID and ext_info.get('RTCAppGroupIdentifier') == GROUP
assert ext_info.get('NSExtension', {}).get('NSExtensionPointIdentifier') == 'com.apple.broadcast-services-upload'
for key in ('CFBundleVersion', 'CFBundleShortVersionString'):
    assert str(host_info.get(key)) == str(ext_info.get(key)), f'Broadcast extension {key} differs from the host'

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
subprocess.run(['codesign', '--verify', '--deep', '--strict', str(extension)], check=True)
ext_signed = entitlements(extension)
assert ext_signed.get('application-identifier') == f'{team}.{EXTENSION_ID}'
assert GROUP in ext_signed.get('com.apple.security.application-groups', [])
host_signed = entitlements(app)
assert GROUP in host_signed.get('com.apple.security.application-groups', []), 'Host signature lacks broadcast App Group'
for name in ('LiveKitWebRTC', 'RustLiveKitFFI'):
    assert (app / 'Frameworks' / f'{name}.framework' / name).is_file(), f'Missing {name} for broadcast extension'

with tempfile.TemporaryDirectory(prefix='nuwax-broadcast-sign-') as temp:
    temp_dir = Path(temp)
    subprocess.run(['codesign', '-d', '--extract-certificates', str(extension)], cwd=temp_dir, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    identity = hashlib.sha1((temp_dir / 'codesign0').read_bytes()).hexdigest().upper()
    assert identity in host_certs and identity in ext_certs, 'Broadcast signing certificate does not match host profile'
    identities = subprocess.check_output(['security', 'find-identity', '-v', '-p', 'codesigning'], text=True)
    assert identity in identities, 'Matching signing identity is unavailable'
    destination = app / 'PlugIns' / 'MeetingBroadcast.appex'
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        shutil.rmtree(destination)
    shutil.copytree(extension, destination, symlinks=True)
    ents = temp_dir / 'host-entitlements.plist'
    ents.write_bytes(plistlib.dumps(host_signed))
    subprocess.run(['codesign', '--force', '--sign', identity, '--entitlements', str(ents), str(app)], check=True)

subprocess.run(['codesign', '--verify', '--deep', '--strict', str(app)], check=True)
assert GROUP in entitlements(app).get('com.apple.security.application-groups', [])
print('Embedded and signed ReplayKit broadcast extension with shared App Group')
