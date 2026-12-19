import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it('derives APNs environment from the selected profile and rejects signed-host mismatches', () => {
  const result = execFileSync('python3', ['-c', `
import os, sys, tempfile, plistlib, zipfile
from pathlib import Path
from types import SimpleNamespace
sys.path.insert(0, sys.argv[1])
import ios_push_config as config
for name in ['NUWAX_IOS_PUSH_PROVIDER', 'NUWAX_IOS_VOIP_PUSH_PROVIDER']: os.environ.pop(name, None)
def rejects(fn):
    try: fn()
    except ValueError: return
    raise AssertionError('Invalid signing configuration was accepted')
for env in ['development', 'production']:
    info, entitlements = config.push_configuration({'aps-environment':env,'application-identifier':'TEAM.com.nuwax.app'}, 'com.nuwax.app','TEAM')
    assert info['NuwaxVoipAPNSEnvironment'] == entitlements['aps-environment'] == env
    config.verify_signed_push(dict(info, CFBundleIdentifier='com.nuwax.app'), dict(entitlements, **{'application-identifier':'TEAM.com.nuwax.app'}))
    rejects(lambda: config.verify_signed_push(dict(info, CFBundleIdentifier='com.nuwax.app'), {'aps-environment':'wrong'}))
    aggregate_info, aggregate_entitlements = config.push_configuration({'aps-environment':env,'application-identifier':'TEAM.com.nuwax.app'}, 'com.nuwax.app','TEAM','unipush')
    assert aggregate_info['NuwaxVoipPushProvider'] == 'unipush' and aggregate_entitlements == entitlements
    rejects(lambda: config.verify_signed_push(dict(aggregate_info, CFBundleIdentifier='com.nuwax.app'), dict(aggregate_entitlements, **{'application-identifier':'TEAM.com.nuwax.app'})))
rejects(lambda: config.push_configuration({'aps-environment':'development','application-identifier':'TEAM.com.other'}, 'com.nuwax.app','TEAM'))
rejects(lambda: config.push_configuration({'application-identifier':'TEAM.com.nuwax.app'}, 'com.nuwax.app','TEAM'))
with tempfile.TemporaryDirectory() as directory:
    profile = Path(directory)/'fixture.mobileprovision'; profile.touch()
    os.environ['IOS_PROVISIONING_PROFILE_PATH'] = str(profile)
    os.environ['IOS_PROVISIONING_PROFILE_UUID'] = 'fixture-id'
    os.environ['IOS_DEVELOPMENT_TEAM'] = 'TEAM'
    config.subprocess.run = lambda *args, **kwargs: SimpleNamespace(returncode=0, stdout=plistlib.dumps({'UUID':'fixture-id', 'Entitlements':{'aps-environment':'production','application-identifier':'TEAM.com.nuwax.app'}}))
    assert config.selected_push_configuration('com.nuwax.app')[0]['NuwaxVoipAPNSEnvironment'] == 'production'
    base = Path(directory)/'fixture.ipa'
    getui = {'appid':'FixtureGetuiAppId','appKey':'FixtureAppKey','appSecret':'FixtureAppSecret'}
    with zipfile.ZipFile(base, 'w') as archive:
        archive.writestr('Payload/UniAppX.app/Info.plist', plistlib.dumps({'CFBundleIdentifier':'com.nuwax.app','getui':dict(getui, masterSecret='never-export')}))
    os.environ['NUWAX_IOS_UNIPUSH_CLIENT_IPA'] = str(base)
    os.environ['NUWAX_IOS_PUSH_PROVIDER'] = 'unipush'
    signed, entitlements = config.selected_push_configuration('com.nuwax.app')
    assert signed['getui'] == getui
    signed['CFBundleIdentifier'] = 'com.nuwax.app'
    config.verify_signed_push(signed, dict(entitlements, **{'application-identifier':'TEAM.com.nuwax.app'}))
    rejects(lambda: config.verify_signed_push(dict(signed, getui=dict(getui, appid='AnotherApp')), dict(entitlements, **{'application-identifier':'TEAM.com.nuwax.app'})))
    os.environ['IOS_PROVISIONING_PROFILE_UUID'] = 'different-id'
    rejects(lambda: config.selected_push_configuration('com.nuwax.app'))
print('APNs signing metadata verified without signing or installing')
`, resolve(import.meta.dirname, '../../scripts/packaging/ios')], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  expect(result).toContain('APNs signing metadata verified');
});

// package-ios.sh resolves the provider once and exports it for the Python steps. The script
// stops at its first python3 call, which the stub turns into a report of what it resolved.
// The VoIP device-test script always generates the device-test host, so the switches that make
// prepare-ios.py generate another host must not reach it, whether a caller's shell or the signing
// file sets them. The script stops at its first python3 call; the stub answers as the host
// generator would (any non-empty switch counts) and lists what it actually received below that.
// The entry script, the host generator and the scripts that read the result name the same
// places; a directory renamed on one side only shows up here instead of mid-build.
// The uni-app x iOS runtime looks each permission reading up by class name (DCloudPermission<Name>Provider)
// and answers "config error" when the library defining it is not linked: without the album one an
// authorized user is still sent to system settings. Cloud packaging links it, so both local host
// generators have to as well.
it('links the SDK album permission library in both iOS host generators', () => {
  const result = execFileSync('python3', ['-c', `
import ast, re, sys, tempfile, types
from pathlib import Path
scripts = Path(sys.argv[1])
with tempfile.TemporaryDirectory() as directory:
    sdk = Path(directory)/'UniAppX-iOS@5.34'
    shipped = ['DCloudUniappRuntime', 'DCloudUTSFoundation', 'DCloudPermissionAlbum', 'DCloudPermissionBluetooth', 'DCloudPermissionCamera', 'DCloudPermissionIdfa', 'DCloudPermissionLocation', 'DCloudPermissionMicrophone', 'DCloudPermissionPush']
    for name in shipped:
        binary = sdk/'SDK/Libs'/f'{name}.xcframework/ios-arm64'/f'{name}.framework'/name
        binary.parent.mkdir(parents=True)
        binary.touch()
    binary = sdk/'TemporarySampleFramework/DCloudUTSExtAPI.xcframework/ios-arm64/DCloudUTSExtAPI.framework/DCloudUTSExtAPI'
    binary.parent.mkdir(parents=True)
    binary.touch()
    otool = types.SimpleNamespace(check_output=lambda args, **options: '')
    def run(body, filename, names):
        namespace = dict({'SDK': sdk, 'subprocess': otool, 're': re}, **names)
        exec(compile(ast.Module(body=body, type_ignores=[]), filename, 'exec'), namespace)
        return namespace
    tree = ast.parse((scripts/'ios-tester/prepare-host.py').read_text())
    function = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == 'sdk_frameworks')
    embedded, linked = run([function], 'prepare-host.py', {})['sdk_frameworks']()
    hosts = [('ios-tester/prepare-host.py', embedded + linked)]
    tree = ast.parse((scripts/'packaging/ios/prepare-ios.py').read_text())
    def assigned(node, name):
        return isinstance(node, ast.Assign) and [getattr(target, 'id', None) for target in node.targets] == [name]
    start = next(i for i, node in enumerate(tree.body) if assigned(node, 'libs'))
    end = next(i for i, node in enumerate(tree.body) if assigned(node, 'frameworks'))
    hosts.append(('packaging/ios/prepare-ios.py', run(tree.body[start:end + 1], 'prepare-ios.py', {'FULL_APP': True, 'STANDALONE': True})['frameworks']))
    for label, frameworks in hosts:
        selected = sorted(Path(entry['framework']).name for entry in frameworks)
        assert 'DCloudPermissionAlbum.xcframework' in selected, (label, selected)
print('Album permission library linked by both iOS host generators')
`, resolve(import.meta.dirname, '../../scripts')], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  expect(result).toContain('Album permission library linked');
});

it('rejects a requested development host before copying release resources when HX compilation is incomplete', () => {
  const result = execFileSync('python3', ['-c', `
import os, sys, tempfile, shutil, subprocess
from pathlib import Path
source = Path(sys.argv[1])
with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    scripts = root/'scripts/packaging/ios'; scripts.mkdir(parents=True)
    for name in ['prepare-ios.py', 'ios_push_config.py']:
        shutil.copy2(source/name, scripts/name)
    (root/'manifest.json').write_text('{}')
    resources = root/'unpackage/resources/app-ios/__UNI__8BF05E4/www'
    resources.mkdir(parents=True)
    (resources/'app-service.js').write_text('// release resource must not be used')
    sdk = root/'out/UniAppX-iOS@5.34'; (sdk/'SDK/Libs').mkdir(parents=True)
    inherited = ['NUWAX_IOS_FULL_APP_HOST', 'NUWAX_VOIP_BUSINESS_HOST']
    base_env = {key: value for key, value in os.environ.items() if key not in inherited}
    run = subprocess.run([sys.executable, str(scripts/'prepare-ios.py')], env=dict(base_env, UNIAPPX_SDK_ROOT=str(sdk), NUWAX_IOS_HX_DEV_NATIVE='1'), text=True, capture_output=True)
    assert 'Export device project app resources' in run.stderr
    # Both names select the full-App host. When both are set the current name decides, even
    # when it is set to 0; set to an empty string it counts as unset. Every case stops on its
    # own message before creating anything.
    cases = [
        ({'NUWAX_IOS_FULL_APP_HOST': '1'}, 'HX development resources missing'),
        ({'NUWAX_VOIP_BUSINESS_HOST': '1'}, 'HX development resources missing'),
        ({'NUWAX_IOS_FULL_APP_HOST': '1', 'NUWAX_VOIP_BUSINESS_HOST': '0'}, 'HX development resources missing'),
        ({'NUWAX_IOS_FULL_APP_HOST': '0', 'NUWAX_VOIP_BUSINESS_HOST': '1'}, 'Export device project app resources'),
        ({'NUWAX_IOS_FULL_APP_HOST': '', 'NUWAX_VOIP_BUSINESS_HOST': '1'}, 'HX development resources missing'),
    ]
    for switches, message in cases:
        env = dict(base_env, UNIAPPX_SDK_ROOT=str(sdk), NUWAX_IOS_HX_DEV_NATIVE='1', **switches)
        run = subprocess.run([sys.executable, str(scripts/'prepare-ios.py')], env=env, text=True, capture_output=True)
        assert message in run.stderr, (switches, run.stderr[-400:])
    assert [p.name for p in (root/'out').iterdir()] == ['UniAppX-iOS@5.34'], 'host directory created before resources were validated'
print('Incomplete development resources rejected without copying release resources')
`, resolve(import.meta.dirname, '../../scripts/packaging/ios')], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  expect(result).toContain('Incomplete development resources rejected');
});

it('requires a real launch-hook call in AppDelegate, including an Xcode debug companion', () => {
  const result = execFileSync('python3', ['-c', `
import sys, tempfile
from pathlib import Path
from types import SimpleNamespace
sys.path.insert(0, sys.argv[1])
import ios_push_config as config
method = '-[AppDelegate application:didFinishLaunchingWithOptions:]:\\n'
body = '  406c: ldr x0, [x8] ; Objc class ref: _OBJC_CLASS_$__TtC18unimoduleNuwaxVoip15NuwaxVoipBridge\\n  4070: bl _objc_msgSend$restoreOnLaunch\\n'
assert config.has_native_launch_restore(method + body)
assert not config.has_native_launch_restore('restoreOnLaunch')
assert not config.has_native_launch_restore('-[OtherClass restore]:\\n' + body)
assert not config.has_native_launch_restore(method + '  406c: ret\\n-[OtherClass restore]:\\n' + body)
assert not config.has_native_launch_restore(method + body.replace('bl _objc_msgSend$', 'adr x0, _objc_msgSend$'))
with tempfile.TemporaryDirectory() as directory:
    app = Path(directory); (app/'UniAppX.debug.dylib').touch()
    seen = []
    def run(args, **kwargs):
        seen.append(args)
        if args[0] == 'otool': return SimpleNamespace(stdout='@rpath/UniAppX.debug.dylib')
        return SimpleNamespace(stdout=method + body if args[-1].endswith('.debug.dylib') else 'stub only')
    config.subprocess.run = run
    config.verify_native_launch_restore(app, {'CFBundleExecutable':'UniAppX'})
    assert seen[-1][-1].endswith('UniAppX.debug.dylib')
print('Native launch-hook code verified without compilation or signing')
`, resolve(import.meta.dirname, '../../scripts/packaging/ios')], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  expect(result).toContain('Native launch-hook code verified');
});

it('checks all IPA binaries and rejects CallKit in the voice-note framework', () => {
  const result = execFileSync('python3', ['-c', `
import plistlib, sys, tempfile
from pathlib import Path
from types import SimpleNamespace
sys.path.insert(0, sys.argv[1])
import ios_push_config as config

with tempfile.TemporaryDirectory() as directory:
    app = Path(directory)/'Fixture.app'
    dcloud = app/config.DCLOUD_PUSHKIT_SHIM
    recorder = app/'Frameworks/unimoduleNuwaxStreamPcmPlayer.framework/unimoduleNuwaxStreamPcmPlayer'
    for binary in [dcloud, recorder]:
        binary.parent.mkdir(parents=True)
        binary.write_bytes(bytes.fromhex('cffaedfe'))
    pushkit = '/System/Library/Frameworks/PushKit.framework/PushKit'
    deps = {dcloud: pushkit + ' (current version 1.0.0, weak)'}
    def run(args, **kwargs):
        assert args[:4] == ['otool', '-arch', 'all', '-L']
        path = Path(args[-1])
        return SimpleNamespace(stdout=f'{path}:\\n\\t{deps.get(path, "/usr/lib/libSystem.B.dylib")}\\n')
    config.subprocess.run = run
    def rejects(message):
        try:
            config.verify_no_system_calling(app)
        except ValueError as error:
            assert message in str(error), str(error)
        else:
            raise AssertionError('Unexpected system call declaration was accepted')

    assert config.verify_no_system_calling(app) == 2
    deps[recorder] = '/System/Library/Frameworks/CallKit.framework/CallKit'
    rejects('unimoduleNuwaxStreamPcmPlayer links')
    deps[recorder] = '@rpath/libswiftCallKit.dylib'
    rejects('libswiftCallKit.dylib')
    deps[recorder] = pushkit + ' (current version 1.0.0, weak)'
    rejects('unimoduleNuwaxStreamPcmPlayer links')
    del deps[recorder]
    deps[dcloud] = pushkit + ' (current version 1.0.0)'
    rejects('DCloudUTSExtAPI links')
    (app/'Info.plist').write_bytes(plistlib.dumps({'UIBackgroundModes':['voip']}))
    rejects('declares the VoIP background mode')
print('System calling dependencies verified across the App bundle')
`, resolve(import.meta.dirname, '../../scripts/packaging/ios')], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  expect(result).toContain('System calling dependencies verified');
});
