import { execFileSync } from 'node:child_process';
import { it } from 'vitest';

it('applies cloud settings only to the isolated Android 5.34 performance host', () => {
  execFileSync(/* @test-inputs scripts/packaging/android/configure_app.py */ 'python3', ['-c', `
import os, runpy, tempfile, xml.etree.ElementTree as ET
from pathlib import Path
with tempfile.TemporaryDirectory() as tmp:
    for version, perf in [('5.34', '1'), ('5.34', '0'), ('5.35', '1')]:
        host = Path(tmp)/'out/perf-packages/work/android'/('SDK-'+version)/'project'
        gradle = host/'app/build.gradle'
        gradle.parent.mkdir(parents=True, exist_ok=True)
        gradle.write_text("""android { compileSdk 36
            targetSdk 36
            packaging { }
            buildTypes { release { } }
        }
        dependencies {
            implementation platform(libs.androidx.compose.bom)
            implementation libs.androidx.ui
            implementation libs.androidx.activity.compose
            implementation libs.androidx.material3
            implementation libs.androidx.core.ktx
        }
        """)
        os.environ.update(NUWAX_ANDROID_PERF=perf, ANDROID_ESP_PROJECT=str(host), ANDROID_TARGET_SDK='36')
        manifest = host/'app/src/main/AndroidManifest.xml'
        manifest.parent.mkdir(parents=True, exist_ok=True)
        manifest.write_text('<manifest><application /></manifest>')
        (Path(tmp)/'AndroidManifest.xml').write_text('<manifest />')
        ns = runpy.run_path('scripts/packaging/android/configure_app.py')
        ns['configure_app_gradle'].__globals__['PROJECT_ROOT'] = Path(tmp)
        for _ in range(2):
            ns['configure_app_gradle']()
            ns['configure_app_manifest']()
        aligned = version=='5.34' and perf=='1'
        heap = ET.parse(manifest).find('application').get('{http://schemas.android.com/apk/res/android}largeHeap')
        assert heap == ('true' if aligned else None)
        assert 'compileSdk 36' in gradle.read_text()
        assert 'libs.androidx.core.ktx' in gradle.read_text()
        assert ('compose' not in gradle.read_text()) == aligned
        assert gradle.read_text().count('useLegacyPackaging = true') == int(aligned)
        assert ('targetSdk 32' if aligned else 'targetSdk 36') in gradle.read_text()
        assert gradle.read_text().count("warning 'ExpiredTargetSdkVersion'")==int(aligned)
`], { env: { ...process.env, DCLOUD_APPKEY: 'fixture', ANDROID_SIGNING_MODE: 'debug' } });
});

it('shares one fresh export, overlaps native builds and reports failures without reusing artifacts', () => {
  execFileSync(/* @test-inputs scripts/packaging/perf_package.py scripts/packaging/check_sdk.py scripts/packaging/android/export_local.sh */ 'python3', ['-c', `
import json, subprocess, sys, tempfile, threading
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, 'scripts/packaging')
import perf_package as perf
from check_sdk import APP_ID
with tempfile.TemporaryDirectory() as tmp:
    perf.ROOT = Path(tmp)
    perf.OUT = Path(tmp)/'results'
    overlap = threading.Barrier(2, timeout=3)
    calls = []
    def run(cmd, cwd, check, env=None):
        assert cwd == perf.ROOT and check
        calls.append(cmd[1])
        if env is None:
            assert cmd[2:4] == ['publish','app']
            for platform in ('android','ios'):
                file = cwd/'unpackage/resources'/('app-'+platform)/perf.MANIFEST
                file.parent.mkdir(parents=True)
                file.write_text(json.dumps({'id': APP_ID, 'uni-app-x': {'compilerVersion':'5.34'}}))
        elif 'android/' in cmd[1]:
            assert env['SKIP_APP_RESOURCE'] == env['NUWAX_ANDROID_PERF'] == '1'
            assert env['ANDROID_RELEASE_FORMATS'] == 'apk'
            overlap.wait()
            (Path(env['ANDROID_RELEASE_OUTPUT_DIR'])/'perf.apk').write_bytes(b'apk')
        else:
            assert env['NUWAX_IOS_PERF'] == '1'
            overlap.wait()
            raise subprocess.CalledProcessError(2, cmd)
    with patch.object(subprocess, 'check_output', return_value='5.34'), patch.object(subprocess, 'run', run):
        assert perf.package('both', False, True) == 0 and not calls and not perf.OUT.exists()
        assert perf.package('both', False, False) == 1
        assert calls.count('scripts/hx-cli.sh') == 1
        stats = json.loads(next(perf.OUT.glob('*/timings.json')).read_text())['stages']
        assert stats['android']['artifact'] == 'perf.apk' and not stats['ios']['ok']
    with patch.object(subprocess, 'check_output', return_value='5.34'), patch.object(subprocess, 'run') as stub:
        assert perf.package('ios', False, False) == 1
        assert stub.call_count == 1 and stub.call_args.args[0][3] == 'app-ios'
    (perf.ROOT/'.git').touch()
    isolated = perf.OUT/'work/hx/resources/app-android'
    def headless(cmd, cwd, check, env=None):
        if env is None:
            assert cmd == ['bash', 'scripts/packaging/android/export_local.sh']
            file = isolated/perf.MANIFEST
            file.parent.mkdir(parents=True)
            file.write_text(json.dumps({'id':APP_ID, 'uni-app-x':{'compilerVersion':'5.34'}}))
        else:
            assert Path(env['NUWAX_ANDROID_PERF_RESOURCES']) == isolated
            (Path(env['ANDROID_RELEASE_OUTPUT_DIR'])/'perf.apk').write_bytes(b'apk')
    with patch.object(subprocess, 'check_output', return_value='5.34'), patch.object(subprocess, 'run', headless):
        assert perf.package('android', False, False) == 0
`]);
});
