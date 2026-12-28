import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it('changes the Android login default without merging the push environments', () => {
  const directory = mkdtempSync(resolve(tmpdir(), 'nuwax-android-resource-'));
  try {
    const sourceDir = resolve(directory, 'uniappx/app-android/src');
    const source = resolve(sourceDir, 'index.kt');
    const script = resolve(import.meta.dirname, '../../scripts/packaging/android/set_app_resource_api_env.py');
    const production = 'https://agent.nuwax.com';
    const test = 'https://testagent.xspaceagi.com';
    const generate = (origin: string) => [
      `val TEST_PUSH_API_ORIGIN = "${test}"`,
      `val PROD_PUSH_API_ORIGIN = "${production}"`,
      'var DEFAULT_API_BASE_URL = ""',
      'val runBlock = run {',
      `    DEFAULT_API_BASE_URL = "${origin}"`,
      '}',
    ].join('\n');
    mkdirSync(sourceDir, { recursive: true });
    writeFileSync(source, generate(production));
    expect(() => execFileSync(/* @test-inputs scripts/packaging/android/set_app_resource_api_env.py */
      'python3', [script, 'test', directory, '--check'], { stdio: 'pipe' })).toThrow();
    expect(readFileSync(/* @fixture */ source, 'utf8')).toBe(generate(production));
    for (const [mode, origin] of [['test', test], ['production', production]]) {
      execFileSync(/* @test-inputs scripts/packaging/android/set_app_resource_api_env.py */ 'python3', [script, mode, directory]);
      expect(readFileSync(/* @fixture */ source, 'utf8')).toBe(generate(origin));
    }
  } finally {
    rmSync(directory, { recursive: true });
  }
});

it('adds a fixed test origin only to the QA host, removes it on a normal rebuild, and rejects a production variant', () => {
  const result = execFileSync(/* @test-inputs scripts/voip-native/device */ 'python3', ['-c', `
import importlib.util, json, sys, tempfile
from pathlib import Path
import xml.etree.ElementTree as ET
sys.path.insert(0, sys.argv[1])
spec = importlib.util.spec_from_file_location('android_host', Path(sys.argv[1])/'configure-android.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
with tempfile.TemporaryDirectory() as directory:
    root = Path(directory); (root/'app/src/main').mkdir(parents=True)
    manifest = root/'app/src/main/AndroidManifest.xml'
    manifest.write_text('<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application><meta-data android:name="existing" android:value="kept"/></application></manifest>')
    variant = root/'qa'; variant.mkdir()
    settings = variant/'nuwax-local-qa.json'
    settings.write_text(json.dumps({'flavor':'voip-business-qa','apiOrigin':'https://testagent.xspaceagi.com'}))
    m.configure_qa_manifest(root, variant); m.configure_qa_manifest(root, variant)
    entries = ET.parse(manifest).getroot().find('application').findall('meta-data')
    assert len([n for n in entries if n.get(m.ANDROID+'name') == m.QA_ORIGIN]) == 1
    before = manifest.read_bytes()
    settings.write_text(json.dumps({'flavor':'voip-business-qa','apiOrigin':'https://agent.nuwax.com'}))
    try: m.configure_qa_manifest(root, variant)
    except SystemExit: pass
    else: raise AssertionError('Production origin must fail closed')
    assert manifest.read_bytes() == before
    m.configure_qa_manifest(root, None)
    entries = ET.parse(manifest).getroot().find('application').findall('meta-data')
    assert len(entries) == 1 and entries[0].get(m.ANDROID+'name') == 'existing'
    for origin in ['http://test.example', 'https://test.example/path', 'https://test.example?query']:
        try: m.configure_qa_manifest(root, None, origin)
        except SystemExit: pass
        else: raise AssertionError('Release policy must require an exact HTTPS origin')
    m.configure_qa_manifest(root, None, 'https://test.example')
    entries = ET.parse(manifest).getroot().find('application').findall('meta-data')
    assert [n.get(m.ANDROID+'value') for n in entries if n.get(m.ANDROID+'name') == m.RELEASE_ORIGIN] == ['https://test.example']
    m.configure_qa_manifest(root, None)
    entries = ET.parse(manifest).getroot().find('application').findall('meta-data')
    assert all(n.get(m.ANDROID+'name') != m.RELEASE_ORIGIN for n in entries)
print('QA host origin isolation verified')
`, resolve(import.meta.dirname, '../../scripts/voip-native/device')], { encoding: 'utf8', timeout: 10_000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  expect(result).toContain('QA host origin isolation verified');
});
