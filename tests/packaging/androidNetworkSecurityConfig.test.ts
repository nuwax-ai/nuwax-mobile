import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const scripts = resolve(root, 'scripts/packaging/android');

// configure_app.py 在导入时读取 manifest.json 并要求 DCLOUD_APPKEY；这里只调用被测函数，不碰真实宿主。
// 被测函数会像其它配置步骤一样往 stdout 打「✓ …」，所以只取最后一行的 JSON。
function runPython(source: string, ...args: string[]): Record<string, any> {
  const output = execFileSync(/* @test-inputs scripts/packaging/android scripts/local_base_paths.py manifest.json nativeResources/android/res/xml/network_security_config.xml */ 'python3', ['-c', source, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, DCLOUD_APPKEY: 'fixture-app-key' },
  });
  return JSON.parse(output.trim().split('\n').pop() ?? '{}');
}

describe('Android network security config', () => {
  it('derives tester and store variants from the shared source', () => {
    const result = runPython(`
import json, os, runpy, sys, tempfile
import xml.etree.ElementTree as ET
with tempfile.TemporaryDirectory(prefix='nsc-render-') as work:
    os.environ['ANDROID_ESP_WORK'] = work
    ns = runpy.run_path(sys.argv[1], run_name='nsc_fixture')
    render = ns['render_network_security_config']

    def scopes(xml):
        root = ET.fromstring(xml)
        out = {}
        for scope in ('base-config', 'debug-overrides', 'domain-config'):
            for element in root.iter(scope):
                out.setdefault(scope, []).extend(c.get('src') for c in element.iter('certificates'))
        return {'scopes': out, 'cleartext': root.find('base-config').get('cleartextTrafficPermitted')}

    result = {mode: scopes(render(mode)) for mode in ('auto', '1', '0')}
    assert render('0') == render('0'), '输出必须稳定'
    try:
        render('yes')
        result['invalid'] = 'accepted'
    except SystemExit as exc:
        result['invalid'] = exc.code
    print(json.dumps(result))
`, resolve(scripts, 'configure_app.py'));

    // auto：与云打包一致，只有 debuggable 包信任用户 CA。
    expect(result.auto).toEqual({
      scopes: { 'base-config': ['system'], 'debug-overrides': ['system', 'user'] },
      cleartext: 'true',
    });
    // 1：内测 Release 包抓包，base-config 也信任用户 CA。
    expect(result['1']).toEqual({
      scopes: { 'base-config': ['system', 'user'], 'debug-overrides': ['system', 'user'] },
      cleartext: 'true',
    });
    // 0：正式包没有任何用户锚点，也不需要 debug-overrides。
    expect(result['0']).toEqual({ scopes: { 'base-config': ['system'] }, cleartext: 'true' });
    expect(result.invalid).toBe(1);
  });

  it('writes the host XML every time and references it from the manifest only once', () => {
    const result = runPython(`
import json, os, runpy, sys, tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
with tempfile.TemporaryDirectory(prefix='nsc-host-') as work:
    os.environ['ANDROID_ESP_WORK'] = work
    ns = runpy.run_path(sys.argv[1], run_name='nsc_fixture')
    project = Path(work) / 'project'
    (project / 'app/src/main').mkdir(parents=True)
    manifest = project / 'app/src/main/AndroidManifest.xml'
    original = (
        "<?xml version='1.0' encoding='utf-8'?>\\n"
        '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\\n'
        '    <application android:allowBackup="true" tools:replace="android:allowBackup">\\n'
        '        <meta-data android:name="DCLOUD_DEBUG" android:value="true" />\\n'
        '    </application>\\n'
        '</manifest>\\n'
    )
    manifest.write_text(original)
    xml = project / ns['NSC_XML_PATH']

    ns['configure_network_security_config'](project, '1')
    ns['configure_network_security_config'](project, '1')
    tester_manifest = manifest.read_text()
    tester_xml = xml.read_text()

    # 同一份离线宿主接着出正式包：上一轮写进去的 user 锚点必须被覆盖掉。
    ns['configure_network_security_config'](project, '0')
    store_xml = xml.read_text()
    ET.fromstring(store_xml)

    manifest.write_text(original.replace(
        '<application', '<application android:networkSecurityConfig="@xml/other"', 1))
    try:
        ns['configure_network_security_config'](project, '0')
        foreign = 'accepted'
    except SystemExit as exc:
        foreign = exc.code

    print(json.dumps({
        'attrCount': tester_manifest.count('android:networkSecurityConfig'),
        'manifestUntouched': tester_manifest == original.replace(
            '<application', '<application ' + ns['NSC_MANIFEST_ATTR'], 1),
        'testerHasUser': 'src="user"' in tester_xml,
        'storeHasUser': 'src="user"' in store_xml,
        'storeHasDebugOverrides': 'debug-overrides' in store_xml,
        'foreign': foreign,
    }))
`, resolve(scripts, 'configure_app.py'));

    expect(result).toEqual({
      attrCount: 1,
      manifestUntouched: true,
      testerHasUser: true,
      storeHasUser: false,
      storeHasDebugOverrides: false,
      foreign: 1,
    });
  });

  it('reads trust anchors out of aapt2 dumps with obfuscated resource paths', () => {
    const result = runPython(`
import json, runpy, sys
ns = runpy.run_path(sys.argv[1], run_name='nsc_checker_fixture')
resources = '''
    resource 0x7f130000 xml/backup_rules
      () (file) res/Qq.xml type=XML
    resource 0x7f130012 xml/network_security_config
      () (file) res/-Q.xml type=XML
'''
manifest = '''
      E: application (line=14)
        A: http://schemas.android.com/apk/res/android:allowBackup(0x01010280)=true
        A: http://schemas.android.com/apk/res/android:networkSecurityConfig(0x01010527)=@0x7f130012
        E: meta-data (line=20)
          A: http://schemas.android.com/apk/res/android:name(0x01010003)="DCLOUD_DEBUG" (Raw: "DCLOUD_DEBUG")
'''
config = '''E: network-security-config (line=2)
    E: base-config (line=3)
      A: cleartextTrafficPermitted=true
        E: trust-anchors (line=4)
            E: certificates (line=5)
              A: src="system" (Raw: "system")
    E: debug-overrides (line=9)
        E: trust-anchors (line=10)
            E: certificates (line=12)
              A: src="user" (Raw: "user")
'''
print(json.dumps({
    'resource': ns['find_resource'](resources),
    'missing': ns['find_resource'](resources.split('    resource 0x7f130012')[0]),
    'manifest': ns['parse_xmltree'](manifest),
    'scopes': ns['trust_anchors'](ns['parse_xmltree'](config)),
}))
`, resolve(scripts, 'check_apk_network_security.py'));

    expect(result.resource).toEqual(['0x7f130012', 'res/-Q.xml']);
    expect(result.missing).toBeNull();
    expect(result.manifest).toEqual([
      [['application'], 'allowBackup', 'true'],
      [['application'], 'networkSecurityConfig', '@0x7f130012'],
      [['application', 'meta-data'], 'name', 'DCLOUD_DEBUG'],
    ]);
    expect(result.scopes).toEqual({
      'base-config': ['system'],
      'debug-overrides': ['user'],
    });
  });

  it('keeps the store build strict and the tester build capturable', () => {
    const source = readFileSync('nativeResources/android/res/xml/network_security_config.xml', 'utf8');
    const baseConfig = source.match(/<base-config[^>]*>([\s\S]*?)<\/base-config>/)?.[0] ?? '';
    // 一旦声明了本配置，明文开关以 cleartextTrafficPermitted 为准；必须与基座的 usesCleartextTraffic="true" 一致。
    expect(baseConfig).toContain('cleartextTrafficPermitted="true"');
    expect(baseConfig).toContain('<certificates src="system" />');
    expect(baseConfig).not.toContain('src="user"');
    expect(source).toMatch(/<debug-overrides>[\s\S]*<certificates src="user" \/>/);

    // 云打包：根清单引用 nativeResources/android/res 下的同一份配置。
    expect(readFileSync('AndroidManifest.xml', 'utf8'))
      .toContain('<application android:networkSecurityConfig="@xml/network_security_config" />');

    const configureApp = readFileSync('scripts/packaging/android/configure_app.py', 'utf8');
    expect(configureApp).toContain('configure_network_security_config(PROJ)');

    const tester = readFileSync('scripts/packaging/android/build_tester_release_apk.sh', 'utf8');
    expect(tester).toContain('NUWAX_ANDROID_TRUST_USER_CA="${NUWAX_ANDROID_TRUST_USER_CA:-1}"');
    expect(tester).toContain('--expect-user-ca');

    const store = readFileSync('scripts/packaging/android/build_store_release.sh', 'utf8');
    expect(store).toContain('export NUWAX_ANDROID_TRUST_USER_CA=0');
    expect(store).toContain('check_apk_network_security.py" "$APK_DEST" --forbid-user-ca');
    expect(store).toContain('check_apk_network_security.py" "$AAB_DEST" --forbid-user-ca');
  });
});
