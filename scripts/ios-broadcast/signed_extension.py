"""Copy a signed ReplayKit extension, repairing the legacy plist layout if needed."""
import hashlib
import plistlib
import shutil
import subprocess
import tempfile
from pathlib import Path

from check_package import SAMPLE_BUFFER_MODE, check_broadcast_extension


def signing_identity(bundle):
    with tempfile.TemporaryDirectory(prefix='nuwax-broadcast-cert-') as temp:
        subprocess.run(['codesign', '-d', '--extract-certificates', str(bundle)],
                       cwd=temp, capture_output=True, check=True)
        return hashlib.sha1((Path(temp) / 'codesign0').read_bytes()).hexdigest().upper()


def signed_entitlements(bundle):
    return plistlib.loads(subprocess.check_output(
        ['codesign', '-d', '--entitlements', ':-', str(bundle)], stderr=subprocess.DEVNULL))


def normalize_broadcast_plist(info):
    config = info.get('NSExtension', {})
    attributes = config.get('NSExtensionAttributes') if isinstance(config, dict) else None
    legacy_mode = (isinstance(attributes, dict)
                   and attributes.get('RPBroadcastProcessMode') == SAMPLE_BUFFER_MODE
                   and 'RPBroadcastProcessMode' not in config)
    if legacy_mode:
        config['RPBroadcastProcessMode'] = attributes.pop('RPBroadcastProcessMode')
        if not attributes:
            del config['NSExtensionAttributes']
    errors = check_broadcast_extension(info)
    if errors:
        raise ValueError('\n'.join(errors))
    return legacy_mode


def copy_signed_extension(source, destination, identity=None, version=None):
    source = source.resolve()
    subprocess.run(['codesign', '--verify', '--deep', '--strict', str(source)], check=True)
    info = plistlib.loads((source / 'Info.plist').read_bytes())
    needs_repair = normalize_broadcast_plist(info)
    if version is not None:
        name, code = version
        if (str(info.get('CFBundleShortVersionString')), str(info.get('CFBundleVersion'))) != (str(name), str(code)):
            info['CFBundleShortVersionString'] = str(name)
            info['CFBundleVersion'] = str(code)
            needs_repair = True
    shutil.copytree(source, destination, symlinks=True)
    if not needs_repair:
        return

    # The plist is covered by the signature. Repair only the packaging copy and
    # re-sign with the original certificate and entitlements before embedding.
    identity = identity or signing_identity(source)
    entitlements = signed_entitlements(source)
    (destination / 'Info.plist').write_bytes(plistlib.dumps(info))
    with tempfile.TemporaryDirectory(prefix='nuwax-broadcast-entitlements-') as temp:
        entitlements_path = Path(temp) / 'entitlements.plist'
        entitlements_path.write_bytes(plistlib.dumps(entitlements))
        subprocess.run(['codesign', '--force', '--sign', identity,
                        '--preserve-metadata=identifier,requirements,flags,runtime',
                        '--timestamp=none', '--generate-entitlement-der',
                        '--entitlements', str(entitlements_path), str(destination)], check=True)
    subprocess.run(['codesign', '--verify', '--deep', '--strict', str(destination)], check=True)
    if signed_entitlements(destination) != entitlements:
        raise ValueError('Broadcast extension entitlements changed during re-signing')
    print('已更新打包副本中的广播扩展配置，并用原身份重签。')
