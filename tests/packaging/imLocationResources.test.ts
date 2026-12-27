import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('最终资源校验接受完整包，并拒绝缺少 Vue 的应用包', () => {
  const script = `
import runpy, tempfile, zipfile
from pathlib import Path
ns = runpy.run_path('scripts/verify-im-location-resources.py')
with tempfile.TemporaryDirectory() as temp:
 root = Path(temp) / 'www'
 for name in ns['FILES']:
  p = root / name
  p.parent.mkdir(parents=True, exist_ok=True)
  p.write_text('present')
 ns['verify'](root)
 for complete in (True, False):
  archive = Path(temp) / ('ok.hap' if complete else 'missing.ipa')
  with zipfile.ZipFile(archive, 'w') as z:
   for name in ns['FILES']:
    if complete or not name.endswith('vue.runtime.global.prod.js'):
     z.write(root / name, 'payload/www/' + name)
  try: ns['verify'](archive)
  except ValueError:
   assert not complete
  else:
   assert complete
`;
  expect(() => execFileSync(/* @test-inputs scripts/verify-im-location-resources.py */ 'python3', ['-c', script])).not.toThrow();
});
