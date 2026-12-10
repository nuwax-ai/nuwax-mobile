import { beforeEach, describe, expect, it, vi } from 'vitest';

const context = vi.hoisted(() => ({ base: '', embedded: false }));
vi.mock('@/constants/config', () => ({ getApiBaseUrl: () => context.base }));
vi.mock('@/utils/appWebViewDetect', () => ({ isAppWebViewEmbedded: () => context.embedded }));
import { beginBrowserIdp, canUseBrowserIdp, finishBrowserLogin, idpLoginEntryUrl } from '../utils/idpNavigation.uts';

const origin = 'https://tenant.example';
const assign = vi.fn();
const replace = vi.fn();
beforeEach(() => {
  context.base = '';
  context.embedded = false;
  vi.clearAllMocks();
  vi.stubGlobal('window', { location: { origin, search: '', hash: '', assign, replace } });
});

describe('浏览器 Cookie 登录', () => {
  it('同源启用，跨域开发和原生内嵌禁用', () => {
    expect(canUseBrowserIdp()).toBe(true);
    context.base = origin;
    expect(canUseBrowserIdp()).toBe(true);
    context.base = 'https://other.example';
    expect(beginBrowserIdp('5', '', false)).toBe(false);
    expect(assign).not.toHaveBeenCalled();
    context.base = '';
    context.embedded = true;
    expect(canUseBrowserIdp()).toBe(false);
  });
  it('普通登录后只由浏览器续接后端指定的首次关联页，不放行其它 pending 地址', () => {
    expect(finishBrowserLogin('/auth/bind-or-register?token=fixture&bind=1')).toBe(true);
    expect(replace).toHaveBeenCalledExactlyOnceWith('/auth/bind-or-register?token=fixture&bind=1');
    expect(finishBrowserLogin('/auth/bind-or-register?token=a&redirect=//evil')).toBe(false);
    expect(replace).toHaveBeenCalledOnce();
  });
  // 站内地址回跳由调用方的 redirectTo 负责；登录页 onLoad 已把 Web 邀请等地址规范化为移动路由。
  it('回到登录入口时不注入覆盖服务端自动配置的 local 参数', () => {
    const url = new URL(idpLoginEntryUrl('/pages/message/chat?convId=123'), origin);
    expect(url.searchParams.has('local')).toBe(false);
    expect(url.searchParams.get('redirect')).toBe('/m/#/pages/message/chat?convId=123');
  });
});
