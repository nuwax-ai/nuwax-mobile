"""将已选的指定设备 HAP 发布到构建机独立源站。公网域名由可信仓库变量提供。"""
import hashlib
import http.client
import json
import os
import re
import shutil
import subprocess
import tempfile
import urllib.parse
from pathlib import Path
from zipfile import ZipFile

from check_sdk import ROOT, MANIFEST

TOOLS = Path(__file__).with_name('harmony')
ORIGIN = 'http://127.0.0.1:18753/harmony/'


def download_url(value):
    if not value:
        return ''
    # 只允许标准 HTTPS 域名和简单路径，不接受端口、凭据、查询参数或路径穿越。
    match = re.fullmatch(r'https://([a-zA-Z0-9.-]+)((?:/[A-Za-z0-9_-]+)*/?)', value)
    if not match:
        raise ValueError('HARMONY_DOWNLOAD_URL 应为 https://域名/可选路径/')
    host, path = match.groups()
    labels = host.split('.')
    if (len(host) > 253 or len(labels) < 2 or not re.fullmatch('[a-zA-Z]{2,63}', labels[-1])
            or not all(re.fullmatch('[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?', label) for label in labels)):
        raise ValueError('鸿蒙安装清单需要 HTTPS 域名')
    return 'https://' + host.lower() + path.rstrip('/') + '/'


def api_level(code):
    # HarmonyOS 60000020 对应 6.0.0(20)。
    major, rest = divmod(code, 10000000)
    minor, rest = divmod(rest, 100000)
    patch, api = divmod(rest, 1000)
    if not major or minor or patch or not api:
        raise ValueError(f'请核对新的鸿蒙 SDK 版本格式 {code}')
    return f'{major}.0.0({api})'


def package_path(current):
    return f"versions/{current['versionCode']}-{current['sha256'][:12]}/"


def manifest(current, hap, base):
    with ZipFile(hap) as package:
        meta = json.loads(package.read('module.json'))
        name = json.loads(package.read('resources/resfile/uni-app-x/apps/' + MANIFEST))['name']
    app, module = meta['app'], meta['module']
    if module['type'] != 'entry' or module['name'] != 'entry' or 'phone' not in module['deviceTypes']:
        raise ValueError('指定设备发布仅支持手机单 entry HAP')
    url = base + package_path(current)
    return dict(bundleName=current['bundleName'], bundleType='app', versionCode=current['versionCode'],
                versionName=current['versionName'], label=name, deployDomain=urllib.parse.urlsplit(base).hostname,
                icons=dict(normal=url+'icon.png', large=url+'icon.png'),
                minAPIVersion=api_level(app['minAPIVersion']), targetAPIVersion=api_level(app['targetAPIVersion']),
                modules=[dict(name='entry', type='entry', deviceTypes=['phone'],
                              packageUrl=url+'Nuwax.hap', packageHash=current['sha256'])])


def prepare(site, work, base, current, hap):
    files = site/package_path(current)
    files.mkdir(parents=True)
    package = files/'Nuwax.hap'
    shutil.copyfile(hap, package)
    if hashlib.sha256(package.read_bytes()).hexdigest() != current['sha256']:
        raise ValueError('部署副本与归档不一致')
    shutil.copyfile(ROOT/'static/app-ios/app-icon/launcher-1024.png', files/'icon.png')
    shutil.copyfile(files/'icon.png', site/'icon.png')
    shutil.copyfile(TOOLS/'index.html', site/'index.html')
    public = {key: current[key] for key in ('versionName', 'versionCode', 'sha256')}
    (site/'current.json').write_text(json.dumps(public) + '\n')
    app = manifest(current, package, base)
    source = work/'input.json5'
    signed = files/'manifest.json5'
    source.write_text(json.dumps(dict(app=app), ensure_ascii=False))
    subprocess.run(['node', TOOLS/'manifest.mjs', source, signed], cwd=work, check=True)
    result = json.loads(signed.read_text())
    if not result.get('sign') or result['app'] != app:
        raise ValueError('签名后的安装清单内容不符')
    subprocess.run(['clang', '-fobjc-arc', '-framework', 'CoreImage', '-framework', 'CoreGraphics',
                    '-framework', 'Foundation', TOOLS/'qr.m', '-o', work/'qr'], check=True)
    subprocess.run([work/'qr', base+'index.html', site/'qr.png'], check=True)


def check_site(base, site, current):
    # 不跟随重定向，不传 Gitea 凭据。从实际入口检查 HTTPS、清单、页面、二维码及分片下载。
    url = urllib.parse.urlsplit(base)
    connection = http.client.HTTPSConnection if url.scheme == 'https' else http.client.HTTPConnection
    prefix = package_path(current)

    def request(method, path, headers=None):
        conn = connection(url.netloc, timeout=60)
        try:
            conn.request(method, url.path + path, headers=headers or {})
            response = conn.getresponse()
            if response.status != (206 if headers else 200):
                raise ValueError(f'{method} {path} 返回 HTTP {response.status}')
            if method == 'HEAD':
                if response.getheader('Content-Length') != str(current['bytes']):
                    raise ValueError('HAP 长度不符')
            elif headers:
                if (response.getheader('Content-Range') != f"bytes 0-1/{current['bytes']}"
                        or response.read(3) != b'PK'):
                    raise ValueError('HAP 分片下载校验失败')
            else:
                if path == 'current.json' and 'no-store' not in response.getheader('Cache-Control', '').lower():
                    raise ValueError('反向代理需要保留 current.json 的 Cache-Control: no-store')
                expected = (site/path).stat().st_size
                data = response.read(expected + 1)
                digest = current['sha256'] if path.endswith('.hap') else hashlib.sha256((site/path).read_bytes()).hexdigest()
                if len(data) != expected or hashlib.sha256(data).hexdigest() != digest:
                    raise ValueError(f'下载文件与发布内容不符 {path}')
        finally:
            conn.close()

    for path in ['index.html', 'current.json', 'icon.png', 'qr.png', prefix+'manifest.json5', prefix+'icon.png']:
        request('GET', path)
    request('HEAD', prefix+'Nuwax.hap')
    request('GET', prefix+'Nuwax.hap', {'Range': 'bytes=0-1'})
    request('GET', prefix+'Nuwax.hap')


def publish(dest, work, current, hap):
    base = download_url(os.environ.get('HARMONY_DOWNLOAD_URL', ''))
    live = dest/'www/harmony'
    pointer = work/'current.json'
    if not base:
        if live.is_symlink():
            raise ValueError('已有在线版本，请恢复 HARMONY_DOWNLOAD_URL 后再选版')
        pointer.write_text(json.dumps(current, indent=2) + '\n')
        pointer.replace(dest/'current.json')
        print('未配置 HARMONY_DOWNLOAD_URL，仅保存选版记录。')
        return

    sites = (dest/'sites').resolve()
    previous = live.resolve(strict=True) if live.is_symlink() else None
    if previous and previous.parent != sites:
        raise ValueError('源站链接不在专用站点目录内')
    site = Path(tempfile.mkdtemp(prefix='release-', dir=sites))
    try:
        prepare(site, work, base, current, hap)
        current.update(downloadPage=base+'index.html', qrCode=base+'qr.png')
        pointer.write_text(json.dumps(current, indent=2) + '\n')
        link = work/'link'
        link.symlink_to(site)
        link.replace(live)
        try:
            check_site(ORIGIN, site, current)
            check_site(base, site, current)
            pointer.replace(dest/'current.json')
        except BaseException:
            if previous:
                link.symlink_to(previous)
                link.replace(live)
            else:
                live.unlink()
            raise
    finally:
        if live.resolve() != site:
            shutil.rmtree(site, ignore_errors=True)
    if previous and previous.name.startswith('release-'):
        shutil.rmtree(previous, ignore_errors=True)
    print('源站和 HTTPS 入口验证通过，安装页面 ' + current['downloadPage'])
    print('固定二维码 ' + current['qrCode'])
