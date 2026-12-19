from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import stage_cloud_profile as subject


class StageProfileTests(unittest.TestCase):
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
