"""为已存在的移动端 Tag 添加安装包。签名密钥和 Tag 部署密钥均不参与附件上传。"""
import hashlib
import json
import os
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

REPO = 'ci/nuwax-mobile'


def asset(record):
    """附件名沿用产物文件名（带版本号和 Build 号），说明文字按平台和类型给。"""
    if record['platform'] == 'harmony':
        label = '鸿蒙指定设备发布 HAP（仅下载归档）'
    elif record['kind'] == 'appstore':
        label = 'App Store 分发签名包（非真机验包）'
    elif record['platform'] == 'ios':
        label = 'IPA 直接下载' if record['kind'] == 'release' else 'iOS 调试基座'
    elif record['kind'] == 'release':
        label = 'APK 直接下载'
    elif record['signing'] == 'android-debug':
        label = 'Android 基座（调试证书）'
    else:
        label = 'Android 调试基座'
    return record['artifact'], label


def token():
    home = Path(os.environ['NUWAX_CI_HOME'])
    return (home.parent/'keys/release-token').read_text().strip()


def site_url(release):
    """Release 下载页的公开基地址。Gitea API 的 html_url 取自服务端 ROOT_URL，可能仍是换网前的地址。"""
    value = os.environ.get('NUWAX_GITEA_PUBLIC_URL', '').strip().rstrip('/')
    if not value:
        return release['html_url'].split('/releases/tag/')[0]
    url = urllib.parse.urlsplit(value)
    if (url.scheme not in ('http', 'https') or not url.netloc or url.username or url.password
            or url.query or url.fragment):
        raise ValueError('NUWAX_GITEA_PUBLIC_URL 须为不含凭据、查询参数和片段的 http(s) 基地址')
    return f'{value}/{REPO}'


def download_digest(tag, filename):
    server = os.environ['CI_GITEA_BASE'].rstrip('/')
    url = f'{server}/{REPO}/releases/download/{tag}/{filename}'
    req = urllib.request.Request(url)
    req.add_unredirected_header('Authorization', 'token ' + token())
    sha = hashlib.sha256()
    with urllib.request.urlopen(req, timeout=240) as response:
        for chunk in iter(lambda: response.read(1024 * 1024), b''):
            sha.update(chunk)
    return sha.hexdigest()


def api(method, path, data=None, content_type='application/json'):
    url = os.environ['CI_GITEA_BASE'].rstrip('/') + '/api/v1/repos/' + REPO + path
    if isinstance(data, dict):
        data = json.dumps(data).encode()
    req = urllib.request.Request(url, data=data, method=method, headers={
        'Authorization': 'token ' + token(), 'Content-Type': content_type,
    })
    try:
        with urllib.request.urlopen(req, timeout=240) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        if exc.code == 404 and method == 'GET' and path.startswith('/releases/tags/'):
            return None
        raise


def publish(folder):
    record = json.loads((folder/'build.json').read_text())
    tag = record['tag']
    filename, label = asset(record)
    package = folder / record['artifact']
    if package.parent != folder or package.is_symlink():
        raise ValueError('安装包路径或平台不符')
    data = package.read_bytes()
    if len(data) != record['bytes'] or hashlib.sha256(data).hexdigest() != record['sha256']:
        raise ValueError('归档文件校验失败')
    ref = urllib.parse.quote(tag, safe='')
    if api('GET', '/tags/' + ref)['commit']['sha'] != record['commit']:
        raise ValueError('Tag 与归档提交不匹配')
    release = api('GET', '/releases/tags/' + ref)
    if release is None:
        release = api('POST', '/releases', {
            'tag_name': tag, 'target_commitish': record['commit'], 'name': tag,
            'body': '移动端验包 · ' + tag, 'draft': False, 'prerelease': False,
        })
    endpoint = '/releases/' + str(release['id'])
    if any(a['name'] == filename for a in release['assets']):
        raise ValueError(f'{tag} 已有 {filename}，禁止覆盖')
    boundary = 'mobile-' + secrets.token_hex(16)
    header = (f'--{boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="{filename}"\r\n'
              'Content-Type: application/octet-stream\r\n\r\n').encode()
    # Gitea 以 name 参数为附件名，查询串里的 + 会被解析成空格，必须编码。
    result = api('POST', endpoint + '/assets?name=' + urllib.parse.quote(filename, safe=''),
                 header + data + f'\r\n--{boundary}--\r\n'.encode(), 'multipart/form-data; boundary=' + boundary)
    if result['name'] != filename or result['size'] != len(data):
        raise ValueError('Release 附件回读不符')
    release = api('GET', endpoint)
    if not any(a['id'] == result['id'] and a['size'] == len(data) for a in release['assets']):
        raise ValueError('Release 附件未保存')
    site = site_url(release)
    block = (f"### [{label}]({site}/releases/download/{tag}/{filename})\n\n"
             f"{filename} · {len(data)/1e6:.2f} MB · [构建记录 #{record['run']}]({site}/actions/runs/{record['run']})\n\n"
             f"SHA-256 `{record['sha256']}`")
    text = release['body'] or ''
    body = block + '\n\n' + text if record['kind'] == 'release' else text + '\n\n' + block
    api('PATCH', endpoint, {'body': body})
    print(f"{tag} · {filename} · {release['html_url']}")


if __name__ == '__main__':
    publish(Path(sys.argv[1]).resolve())
