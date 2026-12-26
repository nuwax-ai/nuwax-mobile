import { execFileSync } from 'node:child_process';
import { it } from 'vitest';

it('checks the embedded runtime and exported compiler in APK, AAB and IPA, including same-version Android rebuilds', () => {
  execFileSync(/* @test-inputs scripts/packaging/check_sdk.py scripts/packaging/compare_runtime.py scripts/resolve-package-profile.mjs custom-base.lock.json */ 'python3', ['-c', `
import json, os, plistlib, sys, tempfile
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from zipfile import ZipFile
from unittest.mock import patch
sys.path.insert(0, 'scripts/packaging')
import check_sdk as sdk

def run(*args, error=None):
    with patch.object(sys, 'argv', ['check_sdk.py', *map(str, args)]):
        try:
            sdk.main()
        except ValueError as exc:
            if error and error in str(exc): return
            raise
        assert not error, error

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    app = root/'app.apk'
    bundle = root/'app.aab'
    ipa = root/'app.ipa'
    cfg = json.loads(Path('custom-base.lock.json').read_text())
    version = cfg['default']['sdkVersion']
    build = cfg['androidSdkBuilds'][version]
    def android(path, commit='same'):
        prefix = 'base/' if path == bundle else ''
        with ZipFile(path, 'w') as z:
            z.writestr(prefix+'assets/apps/'+sdk.MANIFEST, manifest)
            z.writestr(prefix+sdk.ANDROID_RUNTIME, json.dumps(dict(
                hxVersion=version, uniRuntimeVersion=version, devVersion=dict(code=int(build), runtime=commit))))
    def ios(runtime):
        with ZipFile(ipa, 'w') as z:
            z.writestr('Payload/App.app/Info.plist', plistlib.dumps({'uniapp-x':{'uniRuntimeVersion':runtime}}))
            z.writestr('Payload/App.app/uni-app-x/apps/'+sdk.MANIFEST, manifest)
    manifest = json.dumps({'id':sdk.APP_ID, 'uni-app-x':{'compilerVersion':version}})
    android(app)
    android(bundle)
    ios(version)
    run(app, bundle, ipa)
    # Version strings alone cannot identify a repackaged binary.
    other = root/'other.apk'
    for file in (app, other):
        if file == other: android(file)
        with ZipFile(file, 'a') as z:
            z.writestr('lib/arm64-v8a/libuniappx.so', file.name)
            z.writestr('lib/arm64-v8a/libuts-runtime.so', b'uts')
    xml = """E: manifest
  A: package="com.nuwax.app"
  E: uses-sdk
    A: android:targetSdkVersion=32"""
    with patch('android.check_apk_network_security.find_aapt2'), patch('android.check_apk_network_security.dump', return_value=xml):
        with redirect_stdout(StringIO()) as output:
            run('--compare', app, other, error='arm64')
        text = output.getvalue()
        report, _ = json.JSONDecoder().raw_decode(text[text.index('{'):])
        assert report['matchingNativeLibraries'] == 1
        assert report['changedNativeLibraries'] == ['lib/arm64-v8a/libuniappx.so']
    android(bundle, 'other')
    run(app, bundle, error='devVersion')
    ios('0.01')
    run(ipa, error='uniRuntimeVersion')
    manifest = json.dumps({'id':sdk.APP_ID, 'uni-app-x':{'compilerVersion':'0.01'}})
    android(app)
    run(app, error='compilerVersion')
    with patch.dict(os.environ, {'NUWAX_HX_VERSION':'0.01'}):
        run(app, error='NUWAX_HX_VERSION')
`]);
});
