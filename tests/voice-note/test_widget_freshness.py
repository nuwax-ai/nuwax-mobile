import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/voice-note/prepare-live-activity-cloud.py'
spec = importlib.util.spec_from_file_location('voice_note_freshness', SCRIPT)
cloud = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cloud)


class WidgetFreshnessTests(unittest.TestCase):
    def test_source_change_rebuilds_instead_of_using_old_host_appex(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            live = root / 'live'
            live.mkdir()
            source = live / 'Widget.swift'
            source.write_text('first')
            attributes = root / 'Attributes.swift'
            attributes.write_text('attributes')
            profile = root / 'profile'
            profile.write_bytes(b'profile')
            (root / 'manifest.json').write_text('{}')
            old = root / 'Debug-iphoneos' / cloud.APPEX_NAME
            old.mkdir(parents=True)
            build = root / 'out' / 'widget'
            built = build / 'build' / 'Debug-iphoneos' / cloud.APPEX_NAME
            builds = []

            def compile_widget(distribution, selected_profile):
                builds.append(source.read_text())
                built.mkdir(parents=True, exist_ok=True)
                return built

            with patch.object(cloud, 'ROOT', root), patch.object(cloud, 'LIVE_ACTIVITY_DIR', live), \
                 patch.object(cloud, 'LIVE_ACTIVITY_ATTRIBUTES', attributes), patch.object(cloud, 'WIDGET_BUILD_DIR', build), \
                 patch.object(cloud, 'DEBUG_APPEX', old), patch.object(cloud, 'resolve_profile', return_value=(profile, [])), \
                 patch.object(cloud, 'build_widget_appex', side_effect=compile_widget), \
                 patch.object(cloud, 'check_appex', return_value={}), patch.object(cloud, 'check_profile'), \
                 patch.object(cloud, 'manifest_version', return_value=('1', '1')), \
                 patch.object(cloud, 'copy_appex', return_value=root / 'staged.appex') as copy, \
                 patch.object(cloud, 'copy_profile', return_value=root / 'staged.profile'), \
                 patch.object(cloud, 'ensure_extension_config', return_value=False), patch.object(sys, 'argv', ['prepare']):
                cloud.main()
                cloud.main()
                self.assertEqual(builds, ['first'])
                self.assertEqual(copy.call_args.args[0], built)
                source.write_text('updated')
                cloud.main()
                self.assertEqual(builds, ['first', 'updated'])
                self.assertEqual(json.loads((build / 'source-fingerprint.json').read_text())['fingerprint'],
                                 cloud.widget_fingerprint(False, profile))


if __name__ == '__main__':
    unittest.main()
