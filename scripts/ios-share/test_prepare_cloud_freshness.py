import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/ios-share/prepare_cloud.py'
spec = importlib.util.spec_from_file_location('ios_share_prepare_cloud', SCRIPT)
cloud = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cloud)


class ShareCloudFreshnessTests(unittest.TestCase):
    def test_source_version_or_profile_change_rebuilds_extension(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            sources = root / 'native/ios-share'
            sources.mkdir(parents=True)
            source = sources / 'ShareViewController.swift'
            source.write_text('first')
            (root / 'manifest.json').write_text(json.dumps({'versionName': '1.0.0', 'versionCode': 1}))
            profile = root / 'profile.mobileprovision'
            profile.write_bytes(b'profile')
            build = root / 'out/ios-share-build'
            built = build / 'build' / 'Debug-iphoneos' / cloud.APPEX_NAME
            builds = []

            def compile_share(mode, selected_profile, profile_data):
                builds.append(source.read_text())
                built.mkdir(parents=True, exist_ok=True)
                return built

            with patch.object(cloud, 'ROOT', root), patch.object(cloud, 'BUILD_DIR', build), \
                 patch.object(cloud, 'build_share_appex', side_effect=compile_share):
                self.assertEqual(cloud.ensure_share_appex('development', profile, {}), built)
                self.assertEqual(cloud.ensure_share_appex('development', profile, {}), built)
                self.assertEqual(builds, ['first'])
                self.assertEqual(json.loads((build / 'source-fingerprint.json').read_text())['fingerprint'],
                                 cloud.share_fingerprint('development', profile))
                source.write_text('updated')
                cloud.ensure_share_appex('development', profile, {})
                self.assertEqual(builds, ['first', 'updated'])
                profile.write_bytes(b'new-profile')
                cloud.ensure_share_appex('development', profile, {})
                self.assertEqual(builds, ['first', 'updated', 'updated'])
                (root / 'manifest.json').write_text(json.dumps({'versionName': '1.0.1', 'versionCode': 2}))
                cloud.ensure_share_appex('development', profile, {})
                self.assertEqual(builds, ['first', 'updated', 'updated', 'updated'])


if __name__ == '__main__':
    unittest.main()
