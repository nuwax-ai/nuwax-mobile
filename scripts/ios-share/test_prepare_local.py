import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
spec = importlib.util.spec_from_file_location('prepare_local', Path(__file__).with_name('prepare_local.py'))
local = importlib.util.module_from_spec(spec)
spec.loader.exec_module(local)


class PrepareLocalTests(unittest.TestCase):
    def test_profile_precedence_and_missing_message(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            signing, staged = root / 'signing', root / 'staged'
            (signing / 'ios-app').mkdir(parents=True)
            staged.mkdir()
            name = local.share.DEV_PROFILE
            (signing / 'ios-app' / name).touch()
            (staged / name).touch()
            with patch.object(local.share, 'SIGNING_HOME', signing), patch.object(local.share, 'PROFILE_DIR', staged), patch.object(Path, 'home', return_value=root):
                self.assertEqual(local.find_profile('development'), signing / 'ios-app' / name)
                (signing / 'ios-app' / name).unlink()
                (staged / name).unlink()
                with self.assertRaisesRegex(SystemExit, 'NUWAX_IOS_SHARE_PROFILE'):
                    local.find_profile('development')

    def test_check_and_build_use_validated_profile(self):
        profile_path = Path('/profile')
        with patch.dict(os.environ, {}, clear=True), patch.object(local, 'find_profile', return_value=profile_path), \
             patch.object(local.share, 'validate_profile', return_value={'UUID': 'test'}) as validate, \
             patch.object(local.share, 'ensure_share_appex', return_value=Path('/share.appex')) as build, \
             patch.object(local.share, 'validate_appex') as verify:
            local.prepare('development', check_only=True)
            build.assert_not_called()
            local.prepare('development')
            validate.assert_called_with(profile_path, 'development')
            build.assert_called_once_with('development', profile_path, {'UUID': 'test'})
            verify.assert_called_once_with(Path('/share.appex'), {'UUID': 'test'})

    def test_perf_share_uses_development_profile_and_separate_release_cache(self):
        with patch.dict(os.environ, {'NUWAX_IOS_PERF': '1'}, clear=True), \
             patch.object(local, 'find_profile', return_value=Path('/profile')), \
             patch.object(local.share, 'validate_profile', return_value={}) as validate, \
             patch.object(local.share, 'ensure_share_appex', return_value=Path('/share.appex')) as build, \
             patch.object(local.share, 'validate_appex'):
            local.prepare('development')
            validate.assert_called_once_with(Path('/profile'), 'development')
            build.assert_called_once_with('performance', Path('/profile'), {})
            self.assertEqual(local.share.share_configuration('performance'), 'Release')
            self.assertNotEqual(local.share.share_build_dir('performance'), local.share.BUILD_DIR)

    def test_finds_valid_xcode_profile_by_app_id(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            directory = root / 'Library/Developer/Xcode/UserData/Provisioning Profiles'
            directory.mkdir(parents=True)
            candidate = directory / 'uuid.mobileprovision'
            candidate.touch()
            with patch.object(local.share, 'SIGNING_HOME', root / 'signing'), \
                 patch.object(local.share, 'PROFILE_DIR', root / 'staged'), \
                 patch.object(Path, 'home', return_value=root), \
                 patch.object(local.share, 'decode_profile', return_value={'Entitlements': {'application-identifier': f'{local.share.TEAM}.{local.share.BUNDLE_ID}'}}), \
                 patch.object(local.share, 'validate_profile') as validate:
                self.assertEqual(local.find_profile('development'), candidate)
                validate.assert_called_once_with(candidate, 'development')

    def test_explicit_extension_is_validated_without_rebuilding(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {'NUWAX_IOS_SHARE_APPEX': temp}, clear=True), \
             patch.object(local, 'find_profile', return_value=Path('/profile')), \
             patch.object(local.share, 'validate_profile', return_value={'UUID': 'test'}), \
             patch.object(local.share, 'ensure_share_appex') as build, \
             patch.object(local.share, 'validate_appex') as verify:
            local.prepare('distribution')
            build.assert_not_called()
            verify.assert_called_once_with(Path(temp).resolve(), {'UUID': 'test'})


if __name__ == '__main__':
    unittest.main()
