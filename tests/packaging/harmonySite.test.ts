import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

it('uses the fixed HTTPS page to request the selected signed manifest on user click', async () => {
  const html = readFileSync('scripts/packaging/harmony/index.html', 'utf8');
  const source = html.split('<script>')[1].split('</script>')[0];
  const version = { versionName: '1.5.0', versionCode: 153, sha256: 'a'.repeat(64) };
  const base = 'https://download.example.org/test/harmony/';
  async function load(protocol: string, record: typeof version) {
    const button = { disabled: true, onclick: undefined as undefined | (() => void) };
    const calls: string[] = [];
    await runInNewContext(source, {
      URL,
      location: { href: base.replace('https:', protocol) + 'index.html' },
      document: {
        getElementById: (id: string) => id === 'install' ? button : {},
        querySelector: () => ({}),
      },
      fetch: async (url: URL) => ({ ok: url.href === base + 'current.json', json: async () => record }),
      window: { open: (url: string) => calls.push(url) },
    });
    return { button, calls };
  }
  const { button, calls } = await load('https:', version);
  expect(calls).toEqual([]);
  expect(button.disabled).toBe(false);
  button.onclick!();
  expect(calls).toEqual(['store://enterprise/manifest?url=' +
    encodeURIComponent(base + 'versions/153-aaaaaaaaaaaa/manifest.json5')]);
  expect((await load('http:', version)).button.disabled).toBe(true);
  expect((await load('https:', { ...version, sha256: '../bad' })).button.disabled).toBe(true);
});

it('deploys only validated domain paths, and rolls back a failed HTTPS probe without changing the selection', () => {
  execFileSync(/* @test-inputs scripts/packaging/harmony_site.py */ 'python3', ['-c', `
import json, os, tempfile, sys
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile
sys.path.insert(0, 'scripts/packaging')
import harmony_site as site

def reject(fn):
    try: fn()
    except ValueError: return
    raise AssertionError('should have failed')

for url in ['http://example.com', 'https://127.0.0.1', 'https://u:p@example.org', 'https://bad_name.com',
            'https://example.org:123', 'https://example.com/../', 'https://example.com/%2e', 'https://x.test?a']:
    reject(lambda: site.download_url(url))
base = site.download_url('https://DL.example.org/a/b')
assert base == 'https://dl.example.org/a/b/'
with tempfile.TemporaryDirectory() as tmp:
    dest = Path(tmp)
    (dest/'www').mkdir()
    (dest/'sites').mkdir()
    live = dest/'www/harmony'
    pointer = dest/'current.json'
    hap = dest/'package.hap'
    record = dict(bundleName='com.nuwax.apphm',versionName='1.5.0',versionCode=153,sha256='a'*64)
    with ZipFile(hap, 'w') as z:
        z.writestr('module.json',json.dumps(dict(app=dict(minAPIVersion=60000020,targetAPIVersion=60000020),
                       module=dict(name='entry',type='entry',deviceTypes=['phone']))))
        z.writestr('resources/resfile/uni-app-x/apps/__UNI__8BF05E4/www/manifest.json', '{"name":"女娲伙伴"}')
    app = site.manifest(record, hap, base)
    assert app['deployDomain']=='dl.example.org' and app['minAPIVersion']=='6.0.0(20)'
    assert app['modules'][0]['packageUrl']==base+'versions/153-aaaaaaaaaaaa/Nuwax.hap'
    assert app['modules'][0]['packageHash']==record['sha256']
    def publish(url, version):
        with patch.dict(os.environ, HARMONY_DOWNLOAD_URL=url), tempfile.TemporaryDirectory(dir=dest) as t:
            site.publish(dest, Path(t), dict(record,versionCode=version),hap)
    def stage(folder, work, base, current, hap):
        (folder/'index.html').write_text(str(current['versionCode']))
    publish('', 152)
    assert not live.exists() and json.loads(pointer.read_text())['versionCode']==152
    with patch.object(site,'prepare',stage), patch.object(site,'check_site') as check:
        check.side_effect=[None,ValueError('bad proxy')]
        reject(lambda: publish(base,153))
        assert not live.exists() and json.loads(pointer.read_text())['versionCode']==152
        check.side_effect=None
        publish(base,153)
        assert (live/'index.html').read_text()=='153'
        old=pointer.read_bytes()
        reject(lambda: publish('',154))
        check.side_effect=[None,ValueError('bad proxy')]
        reject(lambda: publish(base,154))
        assert pointer.read_bytes()==old and (live/'index.html').read_text()=='153'
        check.side_effect=None
        publish(base,154)
        assert (live/'index.html').read_text()=='154' and len(list((dest/'sites').iterdir()))==1
`]);
});
