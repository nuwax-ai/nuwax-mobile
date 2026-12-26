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
        (Path(tmp)/'AndroidManifest.xml').write_text('''<manifest xmlns:android="http://schemas.android.com/apk/res/android">
            <uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />
            <uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />
            <uses-permission android:name="android.permission.USE_BIOMETRIC" />
        </manifest>''')
        ns = runpy.run_path('scripts/packaging/android/configure_app.py')
        ns['configure_app_gradle'].__globals__['PROJECT_ROOT'] = Path(tmp)
        for _ in range(2):
            ns['configure_app_gradle']()
            ns['configure_app_manifest']()
        aligned = version=='5.34' and perf=='1'
        heap = ET.parse(manifest).find('application').get('{http://schemas.android.com/apk/res/android}largeHeap')
        assert heap == ('true' if aligned else None)
        permissions = ET.parse(manifest).findall('uses-permission')
        enabled = [p.get('{http://schemas.android.com/apk/res/android}name').split('.')[-1] for p in permissions
                   if p.get('{http://schemas.android.com/tools}node') != 'remove']
        assert sorted(enabled) == (['READ_MEDIA_AUDIO','RECEIVE_BOOT_COMPLETED','USE_BIOMETRIC'] if aligned else [])
        assert len(permissions) == (13 if aligned else 0)
        assert 'compileSdk 36' in gradle.read_text()
        assert 'libs.androidx.core.ktx' in gradle.read_text()
        assert ('compose' not in gradle.read_text()) == aligned
        assert gradle.read_text().count('useLegacyPackaging = true') == int(aligned)
        assert ('targetSdk 32' if aligned else 'targetSdk 36') in gradle.read_text()
        assert gradle.read_text().count("warning 'ExpiredTargetSdkVersion'")==int(aligned)
`], { env: { ...process.env, DCLOUD_APPKEY: 'fixture', ANDROID_SIGNING_MODE: 'debug' } });
});

it('shares one fresh export, overlaps native builds and reports failures without reusing artifacts', () => {
  execFileSync(/* @test-inputs scripts/packaging/perf_package.py scripts/packaging/check_sdk.py scripts/packaging/export_local.sh */ 'python3', ['-c', `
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
            assert cmd == ['bash', 'scripts/packaging/export_local.sh', 'android']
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

it('binds each mobile version and build to one commit and a compatible signing profile', () => {
  execFileSync(/* @test-inputs scripts/packaging/mobile_ci.py */ 'python3', ['-c', `
import os, sys
from unittest.mock import patch
sys.path.insert(0, 'scripts/packaging')
import mobile_ci as ci
def request(**overrides):
    fields = dict(platform='android', kind='release', signing='auto', version='1.5.0', build='150')
    fields.update(overrides)
    return ci.request({'MOBILE_'+k.upper(): v for k, v in fields.items()})
def reject(fn):
    try: fn()
    except ValueError: return
    raise AssertionError('expected rejection')
assert request(platform='ios')['signing'] == 'ios-development'
assert request(platform='ios',kind='appstore')['signing'] == 'ios-distribution'
assert request(kind='base', signing='android-debug')['signing'] == 'android-debug'
for fields in [dict(kind='appstore'), dict(platform='ios',kind='appstore',signing='ios-development'),
               dict(platform='ios',kind='base',signing='ios-distribution'),
               dict(version='1.2/3'), dict(build='0150'), dict(build='2100000001'),
               dict(signing='android-debug'), dict(platform='ios', signing='android-release')]:
    reject(lambda: request(**fields))
tag = request()['tag']
assert tag == 'v1.5.0+150' and tag != request(build='151')['tag']
with patch.dict(os.environ, CI_TAG_URL='fixture'), patch.object(ci, 'git') as git:
    git.return_value = ''
    assert not ci.tag_exists(tag, 'first')
    git.return_value = 'tagobject refs/tags/'+tag+chr(10)+'first refs/tags/'+tag+'^{}'
    assert ci.tag_exists(tag, 'first')
    reject(lambda: ci.tag_exists(tag, 'another'))
with patch.object(ci.subprocess, 'check_output', side_effect=['Xcode 16.4','18.5','Xcode 26.3','26.2']):
    reject(ci.check_store_tools)
    ci.check_store_tools()
bundle='com.nuwax.app'
profile=dict(TeamIdentifier=['T'],DeveloperCertificates=[b'leaf'],Entitlements={
    'application-identifier':'T.'+bundle,'get-task-allow':False,'aps-environment':'production'})
ci.verify_profile(profile,bundle,b'leaf',True)
reject(lambda: ci.verify_profile(profile,bundle,b'leaf',False))
reject(lambda: ci.verify_profile(dict(profile,ProvisionedDevices=['device']),bundle,b'leaf',True))
reject(lambda: ci.verify_profile(profile,bundle,b'other',True))
`]);
});

it('uploads verifiable chunks through the configured Gitea relay before confirming the artifact', () => {
  execFileSync(/* @test-inputs scripts/packaging/mobile_ci.py */ 'python3', ['-c', `
import base64, hashlib, io, json, os, sys, tempfile, urllib.parse
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, 'scripts/packaging')
import mobile_ci as ci
with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, CI_GITEA_BASE='http://relay',
                                                      GITHUB_RUN_ID='42', ACTIONS_RUNTIME_TOKEN='fixture'):
    name = 'v1.5.0+150'
    files = {'test.apk': b'a' * (4 * 1024 * 1024 + 1), 'build.json': b'{}', 'SHA256SUMS': b'sum'}
    for path, data in files.items(): (Path(tmp)/path).write_bytes(data)
    received = {}
    methods = []
    def send(req, timeout):
        assert req.host == 'relay'
        methods.append(req.method)
        if req.method == 'POST':
            return io.BytesIO(json.dumps({'fileContainerResourceUrl': 'http://server'+req.selector.split('?')[0]+'/id/upload'}).encode())
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(req.full_url).query)
        if req.method == 'PUT':
            prefix, path = query['itemPath'][0].split('/')
            assert prefix == name
            headers = {k.lower(): v for k, v in req.header_items()}
            assert headers['x-actions-results-md5'] == base64.b64encode(hashlib.md5(req.data).digest()).decode()
            assert int(headers['x-tfs-filelength']) == len(files[path])
            start = len(received.get(path, b''))
            received[path] = received.get(path, b'') + req.data
            assert headers['content-range'] == f'bytes {start}-{len(received[path])-1}/{len(files[path])}'
        else:
            assert query['artifactName'] == [name] and received == files
        return io.BytesIO()
    with patch.object(ci.urllib.request, 'urlopen', send):
        ci.upload(Path(tmp), name, {'artifact':'test.apk'})
    assert methods == ['POST'] + ['PUT']*4 + ['PATCH']
`]);
});

it('keeps release packages and bases distinct and refuses a stale tag or duplicate attachment', () => {
  execFileSync(/* @test-inputs scripts/packaging/release.py */ 'python3', ['-c', `
import hashlib, json, sys, tempfile
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, 'scripts/packaging')
import release
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    (root/'app.ipa').write_bytes(b'ipa')
    r=dict(kind='release', platform='ios', signing='ios-development', artifact='app.ipa', bytes=3,
           sha256=hashlib.sha256(b'ipa').hexdigest(), commit='app', tag='v1.5.0+152', run='9')
    (root/'build.json').write_text(json.dumps(r))
    assert release.asset(r)[0]=='IPA.ipa' and release.asset(dict(r,kind='base'))[0]=='iOS-base.ipa'
    assert release.asset(dict(r,kind='appstore'))[0]=='AppStore.ipa'
    for target, files in [('wrong', []), ('app', [dict(name='IPA.ipa')])]:
        with patch.object(release, 'api', side_effect=[dict(commit=dict(sha=target)),dict(id=1,assets=files)]) as api:
            try: release.publish(root)
            except ValueError: pass
            else: raise AssertionError('expected rejection')
            assert all(call.args[0]=='GET' for call in api.call_args_list)
`]);
});
