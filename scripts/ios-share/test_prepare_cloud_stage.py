import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/ios-share/prepare_cloud.py'
spec = importlib.util.spec_from_file_location('ios_share_prepare_cloud_stage', SCRIPT)
cloud = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cloud)


class ShareCloudStageTests(unittest.TestCase):
    def test_stage_uses_fixed_cloud_profile_for_both_modes(self):
        for mode, source_name in [
            ('development', 'NuwaxShareDevelopment.mobileprovision'),
            ('distribution', 'NuwaxShareDistribution.mobileprovision'),
        ]:
            with tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                resources = root / 'nativeResources/ios'
                resources.mkdir(parents=True)
                plugin = root / 'uni_modules/nuwax-share-target/utssdk/app-ios'
                appex = root / 'out/build/NuwaxShare.appex'
                appex.mkdir(parents=True)
                source_profile = resources / source_name
                source_profile.write_bytes(mode.encode())
                config = resources / 'ios-extension.json'
                config.write_text(json.dumps({'Other.appex': {'identifier': 'example.other'}}))
                with patch.object(cloud, 'ROOT', root), patch.object(cloud, 'PLUGIN', plugin), \
                     patch.object(cloud, 'PROFILE_DIR', resources), patch.object(cloud, 'EXTENSION_CONFIG', config), \
                     patch.object(cloud, 'validate_profile', return_value={}), patch.object(cloud, 'validate_appex'):
                    cloud.stage(appex, source_profile, mode)
                staged_profile = resources / cloud.CLOUD_PROFILE
                self.assertEqual(staged_profile.read_bytes(), mode.encode())
                data = json.loads(config.read_text())
                self.assertEqual(data['NuwaxShare.appex']['profile'], cloud.CLOUD_PROFILE)
                self.assertEqual(data['Other.appex']['identifier'], 'example.other')


if __name__ == '__main__':
    unittest.main()
