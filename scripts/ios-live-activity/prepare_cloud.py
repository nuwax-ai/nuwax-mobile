#!/usr/bin/env python3
"""Validate and stage a signed Widget extension for DCloud cloud packaging.

This script does not build, sign, or replace a custom base. It refuses to
modify an existing extension, so repeated runs cannot silently replace one.
"""
import argparse
import json
import plistlib
import shutil
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PLUGIN = Path('uni_modules/nuwax-voip/utssdk/app-ios')


def profile_data(path):
    return plistlib.loads(subprocess.check_output(['security', 'cms', '-D', '-i', str(path)]))


def validate_profile(profile, identifier, team=None, app_store=False):
    entitlements = profile.get('Entitlements', {})
    teams = profile.get('TeamIdentifier', [])
    if not teams or (team and teams[0] != team):
        raise ValueError('Host and widget profiles must use the same signing team')
    app_id = entitlements.get('application-identifier', '')
    if app_id.split('.', 1)[-1] != identifier:
        raise ValueError('Provisioning profile App ID does not match ' + identifier)
    expiry = profile.get('ExpirationDate')
    if expiry is None or expiry.replace(tzinfo=timezone.utc) <= datetime.now(timezone.utc):
        raise ValueError('Provisioning profile is expired or has no expiry')
    if app_store and (entitlements.get('get-task-allow') or 'ProvisionedDevices' in profile or profile.get('ProvisionsAllDevices')):
        raise ValueError('Expected an App Store distribution profile for ' + identifier)
    return teams[0]


def stage(root, appex, host_profile, extension_profile, bundle, app_store=False, activity_test=False):
    if app_store and activity_test:
        raise ValueError('The APNs sandbox test route must not be enabled in App Store packages')
    extension_id = bundle + '.activity'
    info = plistlib.loads((appex / 'Info.plist').read_bytes())
    if info.get('CFBundleIdentifier') != extension_id:
        raise ValueError('Widget Bundle ID must be ' + extension_id)
    extension = info.get('NSExtension', {})
    if not isinstance(extension, dict) or extension.get('NSExtensionPointIdentifier') != 'com.apple.widgetkit-extension':
        raise ValueError('The extension is not a WidgetKit extension')
    executable = info.get('CFBundleExecutable', '')
    if not executable or not (appex / executable).is_file():
        raise ValueError('Widget executable is missing')
    manifest = json.loads((root / 'manifest.json').read_text())
    if str(info.get('CFBundleVersion')) != str(manifest['versionCode']) or info.get('CFBundleShortVersionString') != manifest['versionName']:
        raise ValueError('Widget version must match manifest.json')
    team = validate_profile(profile_data(host_profile), bundle, app_store=app_store)
    widget_profile = profile_data(extension_profile)
    validate_profile(widget_profile, extension_id, team, app_store=app_store)
    embedded_path = appex / 'embedded.mobileprovision'
    if not embedded_path.is_file() or profile_data(embedded_path).get('UUID') != widget_profile.get('UUID') or not widget_profile.get('UUID'):
        raise ValueError('Widget must embed the supplied extension provisioning profile')
    subprocess.run(['codesign', '--verify', '--deep', '--strict', str(appex)], check=True)
    signed = plistlib.loads(subprocess.check_output(
        ['codesign', '-d', '--entitlements', ':-', str(appex)], stderr=subprocess.DEVNULL))
    if signed.get('com.apple.developer.team-identifier') != team or signed.get('application-identifier') != team + '.' + extension_id:
        raise ValueError('Widget signature does not match the requested team and bundle ID')

    destination = root / PLUGIN / 'Plugins/NuwaxCallActivity.appex'
    if destination.exists():
        raise ValueError('Widget staging destination already exists: ' + str(destination))
    resource_dir = root / 'nativeResources/ios'
    if (resource_dir / 'NuwaxCallActivity.mobileprovision').exists():
        raise ValueError('Widget provisioning profile staging destination already exists')
    config_file = resource_dir / 'ios-extension.json'
    config = json.loads(config_file.read_text()) if config_file.exists() else {}
    if 'NuwaxCallActivity.appex' in config:
        raise ValueError('Widget cloud configuration already exists')
    plist_path = root / PLUGIN / 'Info.plist'
    host_plist = plistlib.loads(plist_path.read_bytes()) if plist_path.exists() else {}
    host_plist['NSSupportsLiveActivities'] = True
    if activity_test:
        host_plist['NuwaxActivityTest'] = True
    config['NuwaxCallActivity.appex'] = {
        'identifier': extension_id,
        'profile': 'NuwaxCallActivity.mobileprovision',
        'plists': {},
        'entitlements': {},
    }

    destination.parent.mkdir(parents=True, exist_ok=True)
    resource_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='nuwax-activity-stage-', dir=destination.parent) as temporary:
        staged = Path(temporary) / destination.name
        shutil.copytree(appex, staged, symlinks=True)
        subprocess.run(['codesign', '--verify', '--deep', '--strict', str(staged)], check=True)
        staged.replace(destination)
    shutil.copyfile(extension_profile, resource_dir / 'NuwaxCallActivity.mobileprovision')
    config_file.write_text(json.dumps(config, ensure_ascii=False, indent=2) + '\n')
    plist_path.write_bytes(plistlib.dumps(host_plist))
    print('Staged signed Widget extension; no build or signing was performed.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--appex', type=Path, required=True)
    parser.add_argument('--host-profile', type=Path, required=True)
    parser.add_argument('--extension-profile', type=Path, required=True)
    parser.add_argument('--bundle-id', required=True)
    parser.add_argument('--app-store', action='store_true')
    parser.add_argument('--activity-test', action='store_true', help='Enable the test-only APNs sandbox route')
    args = parser.parse_args()
    stage(ROOT, args.appex, args.host_profile, args.extension_profile, args.bundle_id, args.app_store, args.activity_test)


if __name__ == '__main__':
    main()
