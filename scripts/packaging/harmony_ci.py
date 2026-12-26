"""使用仓外的 HBuilderX 鸿蒙宿主打包，分发只引用已验证的 Release。"""
import hashlib
import json
import os
import re
import shutil
import ssl
import subprocess
import tempfile
import time
import urllib.parse
from pathlib import Path
from zipfile import ZipFile

from check_sdk import APP_ID, MANIFEST, ROOT, check_export

BUNDLE = 'com.nuwax.apphm'
PROFILE = 'nuwax-signing-harmonyInternalTesting.p7b'
APPS = 'resources/resfile/uni-app-x/apps'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def host_inputs():
    manifest = json.loads((ROOT/'manifest.json').read_text())
    inputs = subprocess.check_output(['git', 'ls-tree', 'HEAD', 'harmony-configs', 'static/app-harmony'], cwd=ROOT)
    return digest(inputs + json.dumps(manifest['app-harmony'], sort_keys=True).encode())


def profile_info(profile, now):
    bundle = profile['bundle-info']
    valid = profile['validity']
    devices = profile.get('debug-info', {}).get('device-ids', [])
    if (profile['type'] != 'release' or profile['app-distribution-type'] != 'internaltesting'
            or bundle['bundle-name'] != BUNDLE or not devices or not valid['not-before'] <= now < valid['not-after']):
        raise ValueError('需要有效的女娲伙伴指定设备发布 Profile')
    cert = digest(ssl.PEM_cert_to_DER_cert(bundle['distribution-certificate']))
    if cert != os.environ['CI_RELEASE_CERT_SHA256']:
        raise ValueError('鸿蒙发布证书指纹不符')
    return dict(certificateSha256=cert, distribution='internaltesting',
                deviceCount=len(devices), profileExpires=valid['not-after'])


def verify(hap, req, work, log):
    profile = work/'verified.p7b'
    chain = work/'verified.cer'
    tool = Path(os.environ['OHOS_SDK_HOME'])/'toolchains/lib/hap-sign-tool.jar'
    result = subprocess.check_output(['java', '-jar', tool, 'verify-app', '-inFile', hap,
                                      '-outCertChain', chain, '-outProfile', profile], stderr=subprocess.STDOUT)
    log.write(result.decode(errors='replace'))
    if b'verify-app success' not in result or profile.read_bytes() != (
            Path(os.environ['NUWAX_CI_HOME'])/'signing'/PROFILE).read_bytes():
        raise ValueError('HAP 验签失败或指定设备 Profile 已变化')
    info = profile_info(json.loads(subprocess.check_output(
        ['openssl', 'smime', '-verify', '-inform', 'DER', '-noverify', '-in', profile], stderr=log)), time.time())
    certs = re.findall('-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----', chain.read_text(), re.S)
    if info['certificateSha256'] not in {digest(ssl.PEM_cert_to_DER_cert(c)) for c in certs}:
        raise ValueError('HAP 证书与 Profile 不符')
    with ZipFile(hap) as package:
        app = json.loads(package.read('module.json'))['app']
        resource = package.read(f'{APPS}/{MANIFEST}')
    check_export(resource, req['sdk'])
    version = json.loads(resource)['version']
    if (app['bundleName'] != BUNDLE or app['buildMode'] != 'release' or app['debug'] is not False
            or (app['versionName'], app['versionCode']) != (req['version'], int(req['build']))
            or (version['name'], str(version['code'])) != (req['version'], req['build'])):
        raise ValueError('鸿蒙包名、调试状态或原生与资源版本不符')
    return dict(info, profileSha256=digest(profile.read_bytes()), bundleName=BUNDLE)


def build(req, folder, log):
    home = Path(os.environ['NUWAX_CI_HOME'])
    signing = home/'signing'
    req['hostInputs'] = host_inputs()
    if (home/'host-inputs').read_text().strip() != req['hostInputs']:
        raise ValueError('原生配置或图标变化，请重新导出鸿蒙宿主')
    rtc = json.loads((ROOT/'harmony-rtc.lock.json').read_text())
    if digest(Path(os.environ['NUWAX_HARMONY_RTC_LIBRARY']).read_bytes()) != rtc['sha256']:
        raise ValueError('鸿蒙 RTC 与锁文件不符')
    work = ROOT/'out/perf-packages/work'
    resources = work/'hx/resources/app-harmony'
    with tempfile.TemporaryDirectory(dir=work) as tmp:
        project = Path(tmp)/'harmony'
        shutil.copytree(home/'host', project, symlinks=True)
        modules = project/'uni_modules'
        for spec in modules.glob('*/oh-package.json5'):
            exported = resources/'uni_modules'/spec.parent.name/spec.name
            if not exported.exists() or spec.read_bytes() != exported.read_bytes():
                raise ValueError(f'{spec.parent.name} 依赖变化，请重新安装宿主依赖')
        shutil.copytree(resources/'uni_modules', modules, dirs_exist_ok=True)
        native = json.loads((project/'oh-package.json5').read_text())['dependencies']
        generated = json.loads((modules/'oh-package.json5').read_text())['dependencies']
        if {k: v for k, v in native.items() if k.startswith('@uni_modules/')} != generated:
            raise ValueError('UTS 插件清单变化，请重新导出鸿蒙宿主')
        entry = project/'entry/src/main'
        shutil.copyfile(modules/'index.generated.ets', entry/'ets/uni_modules/index.generated.ets')
        shutil.copytree(resources/APP_ID/'www', entry/APPS/APP_ID/'www')
        app = project/'AppScope/app.json5'
        data = json.loads(app.read_text())
        data['app'].update(versionName=req['version'], versionCode=int(req['build']))
        app.write_text(json.dumps(data))
        config = project/'build-profile.json5'
        data = json.loads(config.read_text())
        passwords = json.loads((signing/'material/nuwax-hbuilderx-passwords.json').read_text())
        material = dict(storeFile=str(signing/'nuwax-signing-harmony.p12'), keyAlias='nuwax-harmony',
                        certpath=str(signing/'nuwax-signing-harmony.cer'), profile=str(signing/PROFILE),
                        signAlg='SHA256withECDSA', storePassword=passwords['storePassword'],
                        keyPassword=passwords['keyPassword'])
        data['app']['signingConfigs'] = [dict(name='release', type='HarmonyOS', material=material)]
        for product in data['app']['products']:
            product['signingConfig'] = 'release'
        config.write_text(json.dumps(data))
        hvigor = Path(os.environ['DEVECO_HOME'])/'tools/hvigor/bin/hvigorw'
        subprocess.run([hvigor, '--mode', 'module', '-p', 'module=entry@default', '-p', 'product=default',
                        '-p', 'buildMode=release', 'assembleHap', '--no-daemon'],
                       cwd=project, stdout=log, stderr=subprocess.STDOUT, check=True,
                       env={**os.environ, 'PATH': os.environ['DEVECO_HOME'] + '/tools/node/bin:' + os.environ['PATH']})
        hap = folder/'Harmony.hap'
        shutil.copyfile(project/'entry/build/default/outputs/default/entry-default-signed.hap', hap)
    req.update(verify(hap, req, folder, log))
    return hap


def select_version(req):
    import release

    home = Path(os.environ['NUWAX_CI_HOME'])
    tag = req['tag']
    name = f'nuwax-{tag}-harmony-release'
    archive = home/'artifacts'/tag/name
    if not (archive/'build.json').is_file():
        raise ValueError(f'{tag} 没有鸿蒙指定设备归档，请先打包')
    record = json.loads((archive/'build.json').read_text())
    if any(record.get(k) != v for k, v in req.items()) or record['artifact'] != name + '.hap':
        raise ValueError('归档版本或签名类型不匹配')
    hap = archive/record['artifact']
    if hap.is_symlink() or hap.stat().st_size != record['bytes'] or digest(hap.read_bytes()) != record['sha256']:
        raise ValueError('本地 HAP 校验失败')
    ref = urllib.parse.quote(tag, safe='')
    if release.api('GET', '/tags/' + ref)['commit']['sha'] != record['commit']:
        raise ValueError('Tag 与归档提交不匹配')
    published = release.api('GET', '/releases/tags/' + ref)
    filename, _ = release.asset(record)
    if not published or published['draft'] or not any(
            a['name'] == filename and a['size'] == record['bytes'] for a in published['assets']):
        raise ValueError('Gitea 未发布对应 HAP')
    if release.download_digest(tag, filename) != record['sha256']:
        raise ValueError('Gitea HAP 与本地归档不一致')
    dest = home/'distribution'
    dest.mkdir(mode=0o700, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        work = Path(tmp)
        with (work/'verify.log').open('w') as log:
            verified = verify(hap, record, work, log)
        if any(record.get(k) != v for k, v in verified.items()):
            raise ValueError('归档签名记录不一致')
        current = dict(tag=tag, versionName=req['version'], versionCode=int(req['build']),
                       commit=record['commit'], sha256=record['sha256'], bytes=record['bytes'],
                       archive=str(hap.relative_to(home)), asset=filename, bundleName=BUNDLE,
                       selectedByRun=os.environ['GITHUB_RUN_NUMBER'], selectedAt=int(time.time()))
        pointer = work/'current.json'
        pointer.write_text(json.dumps(current, indent=2) + '\n')
        pointer.replace(dest/'current.json')
    print(f'已指定鸿蒙分发版本 {tag}，仅保存选版记录，未发布到 HTTPS。')
    print(json.dumps(current))
