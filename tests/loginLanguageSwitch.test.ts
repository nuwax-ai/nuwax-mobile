import { afterEach, expect, it, vi } from 'vitest';
import { I18nLangDto } from '@/types/interfaces/i18n.uts';
import { I18N_LANG_LIST_STORAGE_KEY } from '@/constants/i18n.constants.uts';
import { apiI18nLangList } from '@/servers/i18n.uts';
import { ensureLangList, i18nState } from '@/utils/i18n.uts';

vi.mock('vue', () => ({ reactive: (state: unknown) => state, computed: (get: () => unknown) => ({ get value() { return get(); } }) }));
vi.mock('@/servers/i18n.uts', () => ({ apiI18nLangList: vi.fn() }));
vi.mock('@/utils/i18n-third-party.uts', () => ({ syncThirdPartyLocales: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  i18nState.langList = [];
});

it('旧站语言列表迟到时，内存和本地缓存都保留新站结果', async () => {
  const setStorageSync = vi.fn();
  vi.stubGlobal('uni', { setStorageSync, getStorageSync: () => '' });
  vi.stubGlobal('UTSJSONObject', Object);
  vi.stubGlobal('I18nLangDto', I18nLangDto);
  const response = (lang: string) => ({ code: '0000', data: [{ id: 1, lang, status: 1 }] });
  let finishOld!: (value: ReturnType<typeof response>) => void;
  const oldRequest = new Promise<ReturnType<typeof response>>(resolve => { finishOld = resolve; });
  vi.mocked(apiI18nLangList).mockReturnValueOnce(oldRequest).mockResolvedValueOnce(response('en-US'));
  const pending = ensureLangList();
  await ensureLangList();
  finishOld(response('zh-CN'));
  await pending;
  expect(i18nState.langList.map(item => item.lang)).toEqual(['en-US']);
  expect(setStorageSync).toHaveBeenCalledTimes(1);
  expect(setStorageSync).toHaveBeenCalledWith(I18N_LANG_LIST_STORAGE_KEY, expect.stringContaining('en-US'));
});
