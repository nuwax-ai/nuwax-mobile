import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nLangDto } from '@/types/interfaces/i18n.uts';
import { I18N_LANG_LIST_STORAGE_KEY } from '@/constants/i18n.constants.uts';
import { resetApiBaseUrl, setApiBaseUrl } from '@/constants/config.uts';
import { apiI18nLangList } from '@/servers/i18n.uts';
import { ensureLangList, i18nState } from '@/utils/i18n.uts';

vi.mock('vue', () => ({ reactive: (state: unknown) => state, computed: (get: () => unknown) => ({ get value() { return get(); } }) }));
vi.mock('@/servers/i18n.uts', () => ({ apiI18nLangList: vi.fn() }));
vi.mock('@/utils/i18n-third-party.uts', () => ({ syncThirdPartyLocales: vi.fn() }));

const response = (lang: string) => ({ code: '0000', data: [{ id: 1, lang, status: 1 }] });
const languages = () => i18nState.langList.map(item => item.lang);
const cache = new Map<string, string>();
const failed = { code: '500', data: null };

beforeEach(() => {
  cache.clear();
  vi.stubGlobal('uni', {
    getStorageSync: (key: string) => cache.get(key) ?? '',
    setStorageSync: (key: string, value: string) => cache.set(key, value),
    removeStorageSync: (key: string) => cache.delete(key),
  });
  vi.stubGlobal('UTSJSONObject', Object);
  vi.stubGlobal('I18nLangDto', I18nLangDto);
  setApiBaseUrl('https://company.example');
});

afterEach(() => {
  resetApiBaseUrl();
  vi.unstubAllGlobals();
  i18nState.langList = [];
});

it('旧站语言列表迟到时不覆盖新站内容，也不写入缓存', async () => {
  let finishOld!: (value: ReturnType<typeof response>) => void;
  const oldRequest = new Promise<ReturnType<typeof response>>(resolve => { finishOld = resolve; });
  vi.mocked(apiI18nLangList).mockReturnValueOnce(oldRequest).mockResolvedValueOnce(response('en-US'));
  const pending = ensureLangList();
  resetApiBaseUrl();
  await ensureLangList();
  finishOld(response('zh-CN'));
  await pending;
  expect(languages()).toEqual(['en-US']);
  expect([...cache.values()].some(value => value.includes('zh-CN'))).toBe(false);
});

it('切站立即隐藏旧语言，断网只读当前站点的缓存，忽略历史无来源缓存', async () => {
  cache.set(I18N_LANG_LIST_STORAGE_KEY, JSON.stringify(response('de-DE').data));
  vi.mocked(apiI18nLangList).mockResolvedValueOnce(response('zh-CN'))
    .mockResolvedValueOnce(failed).mockResolvedValueOnce(response('en-US'))
    .mockResolvedValueOnce(failed).mockResolvedValueOnce(failed);
  await ensureLangList();
  expect(languages()).toEqual(['zh-CN']);
  resetApiBaseUrl();
  const pending = ensureLangList();
  expect(languages()).toEqual([]);
  await pending;
  expect(languages()).toEqual([]);
  await ensureLangList();
  expect(languages()).toEqual(['en-US']);
  setApiBaseUrl('https://company.example');
  await ensureLangList();
  expect(languages()).toEqual(['zh-CN']);
  resetApiBaseUrl();
  await ensureLangList();
  expect(languages()).toEqual(['en-US']);
});
