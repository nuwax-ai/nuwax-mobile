"""Gitea 手动打包。构建在专用 checkout 运行，上传完成后再创建版本 Tag。"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path
from zipfile import ZipFile

from check_sdk import MANIFEST, ROOT

ENV = os.environ


def request(env):
    platform, kind, signing, version, code = (env['MOBILE_' + k] for k in ('PLATFORM', 'KIND', 'SIGNING', 'VERSION', 'BUILD'))
    allowed = {'android': ('base', 'release'), 'ios': ('base', 'release', 'appstore'), 'harmony': ('release', 'select')}
    if kind not in allowed.get(platform, ()):
        raise ValueError('平台与操作不匹配，鸿蒙仅支持 release 和 select，appstore 仅支持 iOS')
    if not re.fullmatch(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}', version):
        raise ValueError('版本号应为 X.Y.Z')
    if not re.fullmatch(r'[1-9][0-9]{0,9}', code) or int(code) > 2100000000:
        raise ValueError('Build 号应为 1 到 2100000000 的整数')
    default = {'android': 'android-release', 'ios': 'ios-development', 'harmony': 'harmony-internaltesting'}[platform]
    if kind == 'appstore':
        default = 'ios-distribution'
    if signing == 'auto':
        signing = default
    if signing != default and (platform, kind, signing) != ('android', 'base', 'android-debug'):
        raise ValueError('签名与平台或打包类型不匹配')
    return dict(platform=platform, kind=kind, signing=signing, version=version, build=code, tag=f'v{version}+{code}')


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT, text=True).strip()


def tag_exists(tag, sha):
    ref = 'refs/tags/' + tag
    lines = git('ls-remote', ENV['CI_TAG_URL'], ref, ref + '^{}').splitlines()
    refs = {key: value for value, key in (line.split() for line in lines)}
    target = refs.get(ref + '^{}', refs.get(ref))
    if target and target != sha:
        raise ValueError(f'{tag} 已指向其他源码，请换用新 Build 号')
    return bool(target)


def run(cmd, log, **env):
    subprocess.run(cmd, cwd=ROOT, env={**ENV, **env}, stdout=log, stderr=subprocess.STDOUT, check=True)


def android(req, folder, log):
    from compare_runtime import android as inspect

    base = req['kind'] == 'base'
    debug_key = req['signing'] == 'android-debug'
    if base:
        work = ROOT / 'out/perf-packages/work/android-base'
        run(['bash', 'scripts/packaging/android/package_custom_base.sh'], log,
            ANDROID_BUILD_TYPE='debug', ENABLE_HX_DEBUG='1', ANDROID_COPY_CUSTOM_BASE='0',
            ANDROID_SIGNING_MODE='debug' if debug_key else 'release', ANDROID_CUSTOM_BASE_OUT=str(folder),
            ANDROID_ESP_WORK=str(work), ANDROID_ESP_PROJECT=str(work/'project'),
            APP_RESOURCES_DIR=str(ROOT/'out/perf-packages/work/hx/resources/app-android'))
    else:
        work = ROOT / 'out/perf-packages/work/android'
        run(['bash', 'scripts/packaging/android/build_store_release.sh'], log,
            NUWAX_ANDROID_PERF='1', SKIP_APP_RESOURCE='1', ANDROID_RELEASE_FORMATS='apk',
            ANDROID_RELEASE_OUTPUT_DIR=str(folder), ANDROID_ESP_WORK=str(work), ANDROID_ESP_PROJECT=str(work/'project'),
            NUWAX_ANDROID_PERF_RESOURCES=str(ROOT/'out/perf-packages/work/hx/resources/app-android'))
    apk, = [p for p in folder.glob('*.apk') if not p.is_symlink()]
    info, _, _ = inspect(apk)
    if (info['package'], info['versionName'], info['versionCode']) != ('com.nuwax.app', req['version'], req['build']):
        raise ValueError('Android 包名、版本或 Build 号不符')
    if (info.get('debuggable') == 'true') != base or info['hasDcloudDebugKey'] != base:
        raise ValueError('APK 调试状态与打包类型不符')
    signer = sorted((Path(ENV['ANDROID_HOME'])/'build-tools').glob('*/apksigner'))[-1]
    output = subprocess.check_output([signer, 'verify', '--print-certs', apk], text=True)
    digest = re.search(r'certificate SHA-256 digest: ([0-9a-f]{64})', output)
    if not digest or digest[1] != ENV['CI_DEBUG_CERT_SHA256' if debug_key else 'CI_RELEASE_CERT_SHA256']:
        raise ValueError('Android 签名指纹与所选证书不符')
    with ZipFile(apk) as archive:
        version = json.loads(archive.read('assets/apps/' + MANIFEST))['version']
    if (str(version['name']), str(version['code'])) != (req['version'], req['build']):
        raise ValueError('应用资源版本不符')
    req['certificateSha256'] = digest[1]
    return apk


def check_store_tools():
    xcode = subprocess.check_output(['xcodebuild', '-version'], text=True).split()[1]
    sdk = subprocess.check_output(['xcrun', '--sdk', 'iphoneos', '--show-sdk-version'], text=True).strip()
    if min(int(v.split('.')[0]) for v in (xcode, sdk)) < 26:
        raise ValueError(f'App Store 要求 Xcode 和 iOS SDK 都至少为 26，当前为 {xcode} / {sdk}')


def verify_profile(profile, bundle, cert, store):
    ent = profile['Entitlements']
    if (cert not in profile['DeveloperCertificates']
            or ent.get('application-identifier') != profile['TeamIdentifier'][0] + '.' + bundle
            or ent.get('get-task-allow') is not (not store)):
        raise ValueError(f'{bundle} 签名、App ID 或调试权限不符')
    if store and (profile.get('ProvisionedDevices') or profile.get('ProvisionsAllDevices')
                  or (bundle == 'com.nuwax.app' and ent.get('aps-environment') != 'production')):
        raise ValueError(f'{bundle} 未使用 App Store 分发描述文件')


def ios(req, folder, log):
    home = Path(ENV['NUWAX_CI_HOME'])
    base = req['kind'] == 'base'
    store = req['kind'] == 'appstore'
    signing = home/('distribution' if store else 'signing')
    cert = (signing/('distribution.cer' if store else 'development.cer')).read_bytes()
    flags = {'NUWAX_IOS_PERF': '1' if req['kind'] == 'release' else '0',
             'NUWAX_IOS_PERF_OUTPUT_DIR': str(folder), 'NUWAX_IOS_FORMAL': '1' if store else '0'}
    if store:
        flags.update(NUWAX_SIGNING_HOME=str(signing), NUWAX_SIGNING_ENV=str(signing/'local-secrets.env'),
                     NUWAX_IOS_DISTRIBUTION_IDENTITY=hashlib.sha1(cert).hexdigest().upper())
    ipa = ROOT/'unpackage/debug/iOS_debug.ipa'
    if base:
        ipa.unlink(missing_ok=True)
    run([str(home/'with-identity.sh'), 'bash', 'scripts/packaging/ios/package-ios.sh'], log, **flags)
    if not base:
        ipa, = [p for p in folder.glob('*.ipa') if not p.is_symlink()]
    run(['ditto', '-x', '-k', ipa, folder/'verify'], log)
    app, = (folder/'verify/Payload').glob('*.app')
    run(['codesign', '--verify', '--deep', '--strict', app], log)
    info = plistlib.loads((app/'Info.plist').read_bytes())
    if (info['CFBundleIdentifier'], info['CFBundleShortVersionString'], info['CFBundleVersion']) != (
            'com.nuwax.app', req['version'], req['build']):
        raise ValueError('iOS 包名、版本或 Build 号不符')
    if info['uniapp-x']['ipatype'] != (1 if base else 2):
        raise ValueError('IPA 调试状态与打包类型不符')
    extensions = list((app/'PlugIns').glob('*.appex'))
    if store and (int(info['DTXcode']) < 2600 or int(info['DTPlatformVersion'].split('.')[0]) < 26 or
                  {p.name for p in extensions} != {'MeetingBroadcast.appex', 'NuwaxShare.appex', 'VoiceNoteLiveActivity.appex'}):
        raise ValueError('上架包实际编译工具版本或扩展清单不符')
    for i, target in enumerate([app, *extensions]):
        bundle = plistlib.loads((target/'Info.plist').read_bytes())['CFBundleIdentifier']
        profile = plistlib.loads(subprocess.check_output(['security', 'cms', '-D', '-i', target/'embedded.mobileprovision']))
        run(['codesign', '-d', f'--extract-certificates={folder}/cert-{i}-', target], log)
        if (folder/f'cert-{i}-0').read_bytes() != cert:
            raise ValueError(f'{bundle} 证书与所选签名不符')
        verify_profile(profile, bundle, cert, store)
    req['certificateSha256'] = hashlib.sha256(cert).hexdigest()
    return ipa


def upload(dest, name, record):
    """Gitea Actions v3 存储返回绝对地址，上传也须使用 Runner 配置的中继。"""
    server = ENV['CI_GITEA_BASE'].rstrip('/')
    api = f"{server}/api/actions_pipeline/_apis/pipelines/workflows/{ENV['GITHUB_RUN_ID']}/artifacts"
    endpoint = api + '?api-version=6.0-preview'

    def send(method, url, payload, **headers):
        headers['Authorization'] = 'Bearer ' + ENV['ACTIONS_RUNTIME_TOKEN']
        if isinstance(payload, dict):
            headers['Content-Type'] = 'application/json'
            payload = json.dumps(payload).encode()
        req = urllib.request.Request(url, payload, headers, method=method)
        with urllib.request.urlopen(req, timeout=90) as response:
            return response.read()

    create = send('POST', endpoint, {'Type': 'actions_storage', 'Name': name})
    path = urllib.parse.urlsplit(json.loads(create)['fileContainerResourceUrl']).path
    if not path.startswith(urllib.parse.urlsplit(api).path + '/') or not path.endswith('/upload'):
        raise ValueError('Gitea 返回了无效上传路径')
    total = 0
    for filename in (record['artifact'], 'build.json', 'SHA256SUMS'):
        file = dest/filename
        size = file.stat().st_size
        query = urllib.parse.urlencode({'itemPath': name + '/' + filename})
        with file.open('rb') as stream:
            while stream.tell() < size:
                start = stream.tell()
                chunk = stream.read(4 * 1024 * 1024)
                if not chunk:
                    raise ValueError('上传期间文件发生变化')
                send('PUT', server + path + '?' + query, chunk, **{
                    'Content-Type': 'application/octet-stream',
                    'Content-Range': f'bytes {start}-{stream.tell()-1}/{size}',
                    # Gitea v3 接口按块验证 Base64 MD5，成品另用 SHA-256 校验。
                    'X-TFS-FileLength': str(size),
                    'X-Actions-Results-MD5': base64.b64encode(hashlib.md5(chunk).digest()).decode(),
                })
        total += size
    send('PATCH', endpoint + '&' + urllib.parse.urlencode({'artifactName': name}), {'Size': total})


def main(dest, publish):
    req = request(ENV)
    if req['kind'] == 'appstore':
        check_store_tools()
    tag = req['tag']
    sha = git('rev-parse', 'HEAD')
    if sha != ENV['GITHUB_SHA'] or ENV['GITHUB_REPOSITORY'] != 'ci/nuwax-mobile':
        raise ValueError('检出源码或仓库不符')
    if req['kind'] == 'select':
        if publish:
            raise ValueError('选版不能发布新附件')
        from harmony_ci import select_version
        select_version(dict(req, kind='release'))
        return
    exists = tag_exists(tag, sha)
    req.update(commit=sha, tree=git('rev-parse', 'HEAD^{tree}'), ref=ENV['GITHUB_REF'], run=ENV['GITHUB_RUN_NUMBER'])
    name = f"nuwax-{tag}-{req['platform']}-{req['kind']}"
    if req['signing'] == 'android-debug':
        name += '-debug-key'
    archive = Path(ENV['NUWAX_CI_HOME'])/'artifacts'/tag/name
    if archive.exists():
        raise ValueError('此版本、类型及签名的产物已经存在，请增加 Build 号')
    if publish:
        record = json.loads((dest/'build.json').read_text())
        if any(record.get(k) != v for k, v in req.items()):
            raise ValueError('上传记录与构建参数不符')
        upload(dest, name, record)
        if not exists:
            ref = 'refs/tags/' + tag
            git('push', '--no-follow-tags', ENV['CI_TAG_URL'], sha + ':' + ref)
        if not tag_exists(tag, sha):
            raise ValueError('远端 Tag 回读失败')
        archive.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(dest, archive)
        from release import publish as publish_release
        publish_release(archive)
        print(f'{tag} → {sha}，Actions 运行 #{req["run"]}')
        return

    home = Path(ENV['NUWAX_CI_HOME'])
    log_path = home/'logs'/f'build-{ENV["GITHUB_RUN_ID"]}.log'
    manifest = ROOT/'manifest.json'
    original = manifest.read_bytes()
    data = json.loads(original)
    data.update(versionName=req['version'], versionCode=req['build'])
    req['sdk'] = subprocess.check_output(
        ['node', 'scripts/resolve-package-profile.mjs', 'locked-sdk'], cwd=ROOT, text=True).strip()
    start = time.monotonic()
    print(f'{name} · {sha} · SDK {req["sdk"]}', flush=True)
    try:
        with tempfile.TemporaryDirectory(dir=home) as work, log_path.open('w') as log:
            manifest.write_text(json.dumps(data, ensure_ascii=False, indent='\t') + '\n')
            run(['bash', 'scripts/packaging/export_local.sh', req['platform']], log)
            from harmony_ci import build as harmony
            build = {'android': android, 'ios': ios, 'harmony': harmony}[req['platform']]
            artifact = build(req, Path(work), log)
            dest.mkdir()
            file = dest / (name + artifact.suffix)
            shutil.copyfile(artifact, file)
            req.update(artifact=file.name, bytes=file.stat().st_size, seconds=round(time.monotonic()-start, 2),
                       sha256=hashlib.sha256(file.read_bytes()).hexdigest())
            (dest/'build.json').write_text(json.dumps(req, indent=2) + '\n')
            (dest/'SHA256SUMS').write_text(f'{req["sha256"]}  {file.name}\n')
            print(json.dumps(req))
    except subprocess.CalledProcessError:
        raise SystemExit(f'打包失败，详见打包机 {log_path}') from None
    finally:
        manifest.write_bytes(original)


if __name__ == '__main__':
    main(Path(sys.argv[1]), sys.argv[2:] == ['--publish'])
