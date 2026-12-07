#!/usr/bin/env python3
"""Embed a signed Widget in the isolated development QA app for one test device."""
import hashlib
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / 'scripts/ios-broadcast'))
from signed_extension import signed_entitlements, signing_identity

app, extension = (Path(value).resolve() for value in sys.argv[1:3])
device = sys.argv[3]
host = plistlib.loads((app / 'Info.plist').read_bytes())
widget = plistlib.loads((extension / 'Info.plist').read_bytes())
assert host.get('NuwaxActivityTest') is True and host.get('NuwaxAPIOrigin') == 'https://testagent.xspaceagi.com'
assert host.get('NSSupportsLiveActivities') is True and 'voip' not in host.get('UIBackgroundModes', [])
assert widget.get('CFBundleIdentifier') == host.get('CFBundleIdentifier', '') + '.activity'
assert widget.get('NSExtension', {}).get('NSExtensionPointIdentifier') == 'com.apple.widgetkit-extension'
for key in ('CFBundleVersion', 'CFBundleShortVersionString'):
    assert str(host.get(key)) == str(widget.get(key)) and host.get(key), f'Host and Widget differ: {key}'

def profile(bundle):
    return plistlib.loads(subprocess.check_output(['security', 'cms', '-D', '-i', str(bundle / 'embedded.mobileprovision')]))

host_profile, widget_profile = profile(app), profile(extension)
team = os.environ['IOS_DEVELOPMENT_TEAM']
for data, bundle in ((host_profile, host), (widget_profile, widget)):
    assert team in data.get('TeamIdentifier', []) and device in data.get('ProvisionedDevices', [])
    assert data.get('ExpirationDate').replace(tzinfo=timezone.utc) > datetime.now(timezone.utc)
    assert data.get('Entitlements', {}).get('get-task-allow') is True
    assert data['Entitlements'].get('application-identifier') == team + '.' + bundle['CFBundleIdentifier']
identity = signing_identity(app)
for data in (host_profile, widget_profile):
    assert identity in {hashlib.sha1(cert).hexdigest().upper() for cert in data.get('DeveloperCertificates', [])}
assert signing_identity(extension) == identity
subprocess.run(['codesign', '--verify', '--deep', '--strict', str(extension)], check=True)
ents = signed_entitlements(app)
destination = app / 'PlugIns/NuwaxCallActivity.appex'
assert not destination.exists(), 'Refusing to replace an existing Widget extension'
destination.parent.mkdir(parents=True, exist_ok=True)
shutil.copytree(extension, destination, symlinks=True)
with tempfile.TemporaryDirectory(prefix='nuwax-activity-entitlements-') as temp:
    entitlements = Path(temp) / 'entitlements.plist'
    entitlements.write_bytes(plistlib.dumps(ents))
    subprocess.run(['codesign', '--force', '--sign', identity, '--entitlements', str(entitlements), str(app)], check=True)
subprocess.run(['codesign', '--verify', '--deep', '--strict', str(app)], check=True)
assert signed_entitlements(app) == ents
print('Embedded signed Live Activity Widget in development QA host; device acceptance pending')
