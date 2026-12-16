import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/voice-note/prepare-live-activity-cloud.py'
spec = importlib.util.spec_from_file_location('voice_note_cloud', SCRIPT)
cloud = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cloud)


class InstallProfileTests(unittest.TestCase):
    def test_signing_profile_precedes_legacy_project_profile(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            project = root / 'project'
            signing = root / 'signing'
            project.mkdir()
            (signing / 'ios-app').mkdir(parents=True)
            local_profile = project / cloud.DIST_PROFILE_NAME
            external_profile = signing / 'ios-app' / cloud.DIST_PROFILE_NAME
            local_profile.write_bytes(b'project')
            external_profile.write_bytes(b'external')
            with patch.object(cloud, 'PROJECT_PROFILE_DIR', project), patch.object(cloud, 'SIGNING_HOME', signing):
                self.assertEqual(cloud.resolve_profile(True)[0], external_profile)
                external_profile.unlink()
                self.assertEqual(cloud.resolve_profile(True)[0], local_profile)

    def test_install_and_repeat_without_overwriting_conflict(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / 'source.mobileprovision'
            source.write_bytes(b'profile')
            directory = root / 'profiles'
            profile_uuid = '5f06d7b5-4bfe-4213-a5f2-6d6c2a05fb6a'
            cloud.install_build_profile(source, profile_uuid, directory)
            target = directory / (profile_uuid + '.mobileprovision')
            self.assertEqual(target.read_bytes(), b'profile')
            cloud.install_build_profile(source, profile_uuid, directory)
            source.write_bytes(b'different')
            with self.assertRaises(SystemExit):
                cloud.install_build_profile(source, profile_uuid, directory)
            self.assertEqual(target.read_bytes(), b'profile')

    def test_invalid_uuid_does_not_write(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp) / 'profiles'
            with self.assertRaises(SystemExit):
                cloud.install_build_profile(Path(temp) / 'source', '../invalid', directory)
            self.assertFalse(directory.exists())


if __name__ == '__main__':
    unittest.main()
