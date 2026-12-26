#!/usr/bin/env python3
"""Verify the signed standalone QA host against exported HX resources and current native source."""
import hashlib, json, os, plistlib, subprocess
from pathlib import Path

root = Path(__file__).resolve().parents[3]
perf = os.environ.get('NUWAX_IOS_PERF') == '1'
host = root / ('out/ios-host-perf' if perf else 'out/ios-host-tester')
configuration = 'Release' if perf else 'Debug'
app = host.with_name(host.name + '-derived')/'Build/Products'/f'{configuration}-iphoneos/UniAppX.app'
qa = Path(os.environ['NUWAX_IOS_QA_PROJECT']) if os.environ.get('NUWAX_IOS_QA_PROJECT') else None
export = (qa or root)/'unpackage/resources/app-ios/__UNI__8BF05E4/www'
www = app/'uni-app-x/apps/__UNI__8BF05E4/www'
info = plistlib.loads((app/'Info.plist').read_bytes())
assert info['CFBundleIdentifier'] == 'com.nuwax.app'
assert info['CFBundleDisplayName'] == json.loads((root/'manifest.json').read_text())['name']
if qa:
    assert info['NuwaxBuildFlavor'] == 'voip-business-qa'
    assert info['NuwaxAPIOrigin'] == 'https://testagent.xspaceagi.com'
assert info['uniapp-x']['ipatype'] == 2 and info['uniapp-x']['uniRuntimeVersion'] == json.loads((export/'manifest.json').read_text())['uni-app-x']['compilerVersion']
assert 'NuwaxVoipDeviceTest' not in info
assert not (app/'Frameworks/DCloudDebugServe.framework').exists(), 'Standalone QA must not depend on the HX debug service'

def digest(file): return hashlib.sha256(file.read_bytes()).hexdigest()

# Xcode drops Finder metadata when copying exported full-App resources.
files = [file for file in export.rglob('*') if file.is_file() and file.name != '.DS_Store']
assert export.is_dir() and files, 'Fresh HX exported QA resources are required for verification'
for file in files:
    target = www/file.relative_to(export)
    assert target.is_file() and digest(file) == digest(target), f'Embedded resource mismatch: {file.relative_to(export)}'
assert (www/'app-service.js').stat().st_size > 0
if qa:
    assert b'https://testagent.xspaceagi.com' in (www/'app-service.js').read_bytes()

native = {}
for file in (root/'uni_modules/nuwax-voip/utssdk/app-ios').glob('*.swift'):
    built = host/'Modules/unimoduleNuwaxVoip'/file.name
    assert digest(file) == digest(built), f'Stale native module: {file.name}'
    native[file.name] = digest(file)

subprocess.run(['codesign', '--verify', '--deep', '--strict', str(app)], check=True)
subprocess.run(['python3', str(root/'scripts/packaging/ios/ios_push_config.py'), str(app)], check=True)
result = {'configuration': configuration, 'bundleId': info['CFBundleIdentifier'], 'version': info['CFBundleShortVersionString'], 'build': info['CFBundleVersion'],
          'flavor': info.get('NuwaxBuildFlavor', 'current-project'), 'apiOrigin': info.get('NuwaxAPIOrigin'), 'ipatype': 2,
          'hxRuntime': info['uniapp-x']['uniRuntimeVersion'], 'embeddedResourceFiles': len(files), 'nativeSources': native,
          'independentResources': True, 'realDeviceAcceptance': False}
output = root/'out/ios-packages'/('ios-perf-verification.json' if perf else 'ios-qa-verification.json')
output.parent.mkdir(parents=True, exist_ok=True); output.write_text(json.dumps(result, indent=2))
print(f'Verified standalone real App QA host: {len(files)} embedded resource files; real-device acceptance pending')
