import hashlib
import importlib.util
import json
import plistlib
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('selected_cloud_mode', Path(__file__).with_name('selected_cloud_mode.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class SelectedCloudModeTests(unittest.TestCase):
    def test_selection_controls_mode_and_missing_fails(self):
        with tempfile.TemporaryDirectory() as temp:
            root = (Path(temp) / 'project').resolve()
            root.mkdir()
            user_data = Path(temp) / 'hx'
            settings = user_data / 'projects' / hashlib.md5(str(root).encode()).hexdigest() / 'setting.json'
            settings.parent.mkdir(parents=True)
            profile = Path(temp) / 'app.mobileprovision'
            profile.touch()
            settings.write_text(json.dumps({'appPack': {'IOS_PROFILE': str(profile), 'IOS_CERTFILE': 'app.p12'}}))
            def run(dev, devices):
                info = {'TeamIdentifier': ['TEAM'], 'ExpirationDate': datetime(2099, 1, 1),
                        'Entitlements': {'application-identifier': 'TEAM.com.nuwax.app', 'get-task-allow': dev},
                        'ProvisionedDevices': devices}
                with patch.object(module.subprocess, 'run', return_value=SimpleNamespace(stdout=plistlib.dumps(info))):
                    return module.selected_mode(root, user_data)
            self.assertEqual(run(True, ['device']), 'debug')
            self.assertEqual(run(False, []), 'release')
            with self.assertRaises(ValueError):
                run(False, ['device'])
            settings.unlink()
            with self.assertRaises(FileNotFoundError):
                module.selected_mode(root, user_data)

    def test_verify_rejects_certificate_or_device_mismatch(self):
        with tempfile.TemporaryDirectory() as temp:
            root = (Path(temp) / 'project').resolve()
            root.mkdir()
            user_data = Path(temp) / 'hx'
            settings = user_data / 'projects' / hashlib.md5(str(root).encode()).hexdigest() / 'setting.json'
            settings.parent.mkdir(parents=True)
            profile = root / 'host.mobileprovision'
            profile.touch()
            settings.write_text(json.dumps({'appPack': {'IOS_PROFILE': str(profile), 'IOS_CERTFILE': 'app.p12'}}))
            def make(bundle, certificates, devices):
                return {'TeamIdentifier': ['TEAM'], 'ExpirationDate': datetime(2099, 1, 1),
                        'Entitlements': {'application-identifier': 'TEAM.com.nuwax.app' + bundle, 'get-task-allow': True},
                        'DeveloperCertificates': certificates, 'ProvisionedDevices': devices}
            entries = {'host.mobileprovision': make('', [b'cert'], ['a', 'b']),
                       'NuwaxVoiceNoteWidget.mobileprovision': make('.voicenote', [b'cert'], ['a', 'b']),
                       'MeetingBroadcast.mobileprovision': make('.broadcast', [b'cert'], ['a', 'b'])}
            def decode(command, **kwargs):
                return SimpleNamespace(stdout=plistlib.dumps(entries[Path(command[-1]).name]))
            with patch.object(module.subprocess, 'run', side_effect=decode):
                self.assertEqual(module.selected_mode(root, user_data, True), 'debug')
                entries['MeetingBroadcast.mobileprovision']['DeveloperCertificates'] = [b'other']
                with self.assertRaisesRegex(ValueError, '没有共同证书'):
                    module.selected_mode(root, user_data, True)
                entries['MeetingBroadcast.mobileprovision']['DeveloperCertificates'] = [b'cert']
                entries['MeetingBroadcast.mobileprovision']['ProvisionedDevices'] = ['a']
                with self.assertRaisesRegex(ValueError, '未覆盖'):
                    module.selected_mode(root, user_data, True)


if __name__ == '__main__':
    unittest.main()
