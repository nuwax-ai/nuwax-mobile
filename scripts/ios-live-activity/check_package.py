#!/usr/bin/env python3
"""Read-only audit of a packaged Live Activity widget. Does not build an IPA."""
import argparse
import json
import plistlib
import sys
import zipfile
from pathlib import Path, PurePosixPath


def audit(path):
    errors = []
    with zipfile.ZipFile(path) as archive:
        names = set(archive.namelist())
        hosts = [name for name in names if name.startswith('Payload/')
                 and len(PurePosixPath(name).parts) == 3 and name.endswith('.app/Info.plist')]
        if len(hosts) != 1:
            return ['IPA must contain exactly one host app'], {}
        host_path = hosts[0].rsplit('/', 1)[0]
        host = plistlib.loads(archive.read(hosts[0]))
        bundle = host.get('CFBundleIdentifier', '')
        if not bundle:
            errors.append('Host bundle identifier is missing')
        if host.get('NSSupportsLiveActivities') is not True:
            errors.append('Host NSSupportsLiveActivities is not true')
        expected = bundle + '.activity'
        candidates = [name for name in names if name.startswith(host_path + '/PlugIns/')
                      and len(PurePosixPath(name).parts) == 5 and name.endswith('.appex/Info.plist')]
        extensions = [(name, plistlib.loads(archive.read(name))) for name in candidates]
        matches = [(name, info) for name, info in extensions if info.get('CFBundleIdentifier') == expected]
        if len(matches) != 1:
            errors.append('Expected exactly one Widget extension with bundle ID ' + expected)
        else:
            name, widget = matches[0]
            extension = widget.get('NSExtension', {})
            if not isinstance(extension, dict) or extension.get('NSExtensionPointIdentifier') != 'com.apple.widgetkit-extension':
                errors.append('Expected a WidgetKit extension')
            for key in ('CFBundleVersion', 'CFBundleShortVersionString'):
                if not host.get(key) or str(host.get(key)) != str(widget.get(key)):
                    errors.append('Host and widget versions differ: ' + key)
            widget_root = name.rsplit('/', 1)[0]
            executable = widget.get('CFBundleExecutable', '')
            if not executable or widget_root + '/' + executable not in names:
                errors.append('Widget executable is missing')
        return errors, {'bundleId': bundle, 'widgetBundleId': expected, 'extensions': len(extensions)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ipa', type=Path)
    args = parser.parse_args()
    try:
        errors, metadata = audit(args.ipa)
    except (OSError, ValueError, plistlib.InvalidFileException, zipfile.BadZipFile) as error:
        errors, metadata = [str(error)], {}
    print(json.dumps(metadata, ensure_ascii=False, indent=2))
    for error in errors:
        print('[FAIL] ' + error)
    if errors:
        return 1
    print('Widget structure is present; signature verification and device acceptance are still required.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
