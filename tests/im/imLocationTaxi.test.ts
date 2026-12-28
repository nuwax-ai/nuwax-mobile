import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { expect, it, vi } from 'vitest';

it('打车每次只复制地点，不打开会话或覆盖聊天草稿', () => {
  const source = readFileSync('subpackages/pages/im-location/im-location.uvue', 'utf8');
  const body = source.slice(source.indexOf('function taxi(): void'), source.indexOf('\nonLoad('));
  const setClipboardData = vi.fn();
  const navigateTo = vi.fn();
  const context = { point: { value: { name: '目的地', address: '测试地址' } },
    address: { value: '测试地址' }, valid: () => true, t: (s: string) => s,
    toast: vi.fn(), uni: { setClipboardData, navigateTo } };
  const taxi = vm.runInNewContext(stripTypeScriptTypes(body) + '\ntaxi', context);
  taxi(); taxi();
  expect(setClipboardData.mock.calls.map(([arg]) => arg.data)).toEqual(['目的地\n测试地址', '目的地\n测试地址']);
  expect(navigateTo).not.toHaveBeenCalled();
});
