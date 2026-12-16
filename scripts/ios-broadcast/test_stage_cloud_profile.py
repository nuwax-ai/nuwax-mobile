from datetime import datetime, timedelta, timezone
import hashlib
import json
import plistlib
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import stage_cloud_profile as subject


class StageProfileTests(unittest.TestCase):
    def test_stages_mode_specific_extension_with_manifest_version(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'manifest.json').write_text(json.dumps({'versionName': '2.1.0', 'versionCode': 210}))
            for folder in ('ios-app/AppStore/MeetingBroadcast.appex', 'ios-app/MeetingBroadcast.appex'):
                appex = root / folder
                appex.mkdir(parents=True)
                (appex / 'Info.plist').write_bytes(plistlib.dumps({
                    'CFBundleIdentifier': 'com.nuwax.app.broadcast',
                    'RTCAppGroupIdentifier': 'group.com.nuwax.app',
                }))
            certificate = b'certificate'
            identity = hashlib.sha1(certificate).hexdigest().upper()
            def copy(source, destination, **kwargs):
                self.assertEqual(source, root / 'ios-app/AppStore/MeetingBroadcast.appex')
                self.assertEqual(kwargs['version'], ('2.1.0', 210))
                destination.mkdir()
                (destination / 'Info.plist').write_text('staged')
            with patch.object(subject, 'profile_data', return_value={'DeveloperCertificates': [certificate]}), \
                 patch.object(subject, 'signing_identity', return_value=identity), \
                 patch.object(subject, 'copy_signed_extension', side_effect=copy):
                subject.stage_extension(root, 'release', root)
            output = root / 'uni_modules/nuwax-livekit/utssdk/app-ios/Plugins/MeetingBroadcast.appex/Info.plist'
            self.assertEqual(output.read_text(), 'staged')
            with patch.object(subject, 'profile_data', return_value={'DeveloperCertificates': [b'other']}), \
                 patch.object(subject, 'signing_identity', return_value=identity):
                with self.assertRaisesRegex(ValueError, '签名证书'):
                    subject.stage_extension(root, 'debug', root)
            self.assertEqual(output.read_text(), 'staged')

    def test_stages_requested_release_and_rejects_different_certificate(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            folder = root / 'ios-app'
            folder.mkdir()
            source = folder / 'NuwaxBroadcastDistribution.mobileprovision'
            source.write_bytes(b'extension-profile')
            expiry = datetime.now(timezone.utc) + timedelta(days=2)
            def profile(bundle, cert):
                return {'TeamIdentifier': ['TEAM'], 'ExpirationDate': expiry, 'DeveloperCertificates': [cert],
                        'Entitlements': {'application-identifier': 'TEAM.' + bundle,
                                         'com.apple.security.application-groups': ['group.com.nuwax.app']}}
            host = profile('com.nuwax.app', b'certificate')
            extension = profile('com.nuwax.app.broadcast', b'certificate')
            destination = root / 'staged/MeetingBroadcast.mobileprovision'
            with patch.object(subject, 'profile_data', side_effect=[host, extension]):
                subject.stage(root, 'release', destination)
            self.assertEqual(destination.read_bytes(), b'extension-profile')
            extension['DeveloperCertificates'] = [b'other']
            with patch.object(subject, 'profile_data', side_effect=[host, extension]):
                with self.assertRaisesRegex(ValueError, '没有共同的签名证书'):
                    subject.stage(root, 'release', destination)


if __name__ == '__main__':
    unittest.main()
