import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

async function boot(saved: string, write = vi.fn()) {
  vi.resetModules();
  vi.stubGlobal('uni', { getStorageSync: () => saved, setStorageSync: write });
  return { config: await import('@/constants/config.uts'), write };
}

it('启动时只修正旧站点的大小写，新保存的域名同样规范化并保留端口', async () => {
  const { config, write } = await boot('https://TestAgent.Example:9443');
  expect(config.getApiBaseUrl()).toBe('https://testagent.example:9443');
  expect(write).toHaveBeenCalledExactlyOnceWith(config.API_BASE_URL_STORAGE_KEY, config.getApiBaseUrl());
  expect(config.setApiBaseUrl(' HTTP://Foo.Example:8080/ ')).toBe(true);
  expect(write).toHaveBeenLastCalledWith(config.API_BASE_URL_STORAGE_KEY, 'http://foo.example:8080');
  for (const invalid of ['host/Path', 'a@b', 'host?key=A', 'host#x']) expect(config.setApiBaseUrl(invalid)).toBe(false);
  expect(write).toHaveBeenCalledTimes(2);
});

it('规范地址不重复写盘，旧地址回写失败时仍在原站点', async () => {
  const { write } = await boot('https://abc.example');
  expect(write).not.toHaveBeenCalled();
  const { config } = await boot('https://Abc.Example', vi.fn(() => { throw Error('storage unavailable'); }));
  expect(config.getApiBaseUrl()).toBe('https://abc.example');
  expect(config.getVoxBaseUrl()).toBe(config.getApiBaseUrl());
});
