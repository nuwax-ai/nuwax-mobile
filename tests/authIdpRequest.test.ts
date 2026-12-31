import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  base: 'https://tenant.example', pending: null as any, storage: new Map<string, unknown>(),
  clear: vi.fn(), redirect: vi.fn(), bearer: vi.fn(),
}));
vi.mock('../constants/config.uts', () => ({
  getApiBaseUrl: () => state.base, getVoxBaseUrl: () => state.base,
  LOGIN_WHITELIST_URL: [], clearStoragePreservingApiBaseUrl: state.clear,
}));
vi.mock('../utils/authSession.uts', () => ({
  bootstrapH5AccessTokenFromUrl: vi.fn(),
  applyBearerAuthorization: state.bearer,
  hasH5CookieLoginSession: () => false,
}));
vi.mock('../utils/system.uts', () => ({ handleExternalLink: vi.fn() }));
vi.mock('../utils/common.uts', () => ({ getCurrentPageFullPath: () => '/pages/message/message' }));
vi.mock('../utils/authNavigation.uts', () => ({
  LOGIN_PAGE_PATH: '/subpackages/pages/login/login', LOGIN_WEIXIN_PAGE_PATH: '/subpackages/pages/login-weixin/login-weixin',
  redirectToLoginOnce: state.redirect, canRequestNativeLogin: () => false,
}));
vi.mock('../utils/appWebViewDetect.uts', () => ({ applyXClientTypeHeader: vi.fn() }));
vi.mock('../constants/i18n.local.constants.uts', () => ({ getLocalFallback: () => 'failed' }));
import request, { parseJsonKeepInt64 } from '../servers/useRequest.uts';
import { apiAuthIdpLoginList, apiAuthIdpSession } from '../servers/authIdp.uts';
import { apiSpaceInviteInfo, apiSpaceInviteJoin } from '../servers/spaceInvite.uts';
import { apiImConvDetail, apiImCreateP2pConversation, apiImCreateAgentConversation, apiImSpaceEnter, apiImMessages } from '../servers/im.uts';

class WebUTSJSONObject {
  constructor(value = {}) { Object.assign(this, value); }
  static [Symbol.hasInstance](value: unknown) {
    return value != null && typeof value === 'object' && !Array.isArray(value);
  }
}
afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.clearAllMocks();
  state.storage.clear();
  state.storage.set('ACCESS_TOKEN', 'old-session');
  state.storage.set('ACCESS_TOKEN_ORIGIN', state.base);
  vi.stubGlobal('UTSJSONObject', WebUTSJSONObject);
  // 请求层在 H5/WEB 分支会读 window.location（bootstrap token、fragment），node 环境需补一份最小实现。
  vi.stubGlobal('window', { location: { hash: '#/', search: '', origin: 'https://tenant.example', href: 'https://tenant.example/m/' } });
  vi.stubGlobal('uni', {
    getStorageSync: (key: string) => state.storage.get(key) ?? '',
    setStorageSync: (key: string, value: unknown) => state.storage.set(key, value),
    request: (options: any) => { state.pending = options; }, showToast: vi.fn(),
  });
});

describe('可选接口路由探测的错误提示', () => {
  let now = Date.now();
  beforeEach(() => {
    now += 3000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
  });
  afterEach(() => vi.restoreAllMocks());
  it.each([
    { status: 404, suppress: true, expected: 0 },
    { status: 404, suppress: false, expected: 1 },
    { status: 500, suppress: true, expected: 1 },
  ])('HTTP $status / suppressNotFoundToast=$suppress', async ({ status, suppress, expected }) => {
    const result = request({ url: '/api/app/meetings/42/audio-files', method: 'GET', suppressNotFoundToast: suppress });
    state.pending.success({ statusCode: status, data: JSON.stringify({ status, message: `fixture HTTP ${status}` }), header: {} });
    expect((await result).status).toBe(status);
    expect(uni.showToast).toHaveBeenCalledTimes(expected);
  });
});
function respond(code: string, data: unknown = null) {
  state.pending.success({ statusCode: 200, data: JSON.stringify({ code, data, message: '/login?local=1' }), header: {} });
}

it('会话后台刷新不提示临时错误，手动加载仍提示且后台鉴权失效仍跳转', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10000);
  try {
    const background = apiImMessages('group', 0, 40, true);
    respond('IM_10503');
    await background;
    expect(uni.showToast).not.toHaveBeenCalled();

    const foreground = apiImMessages('group', 0, 40);
    respond('IM_10503');
    await foreground;
    expect(uni.showToast).toHaveBeenCalledOnce();

    const expired = apiImMessages('group', 0, 40, true);
    respond('4010');
    await expired;
    expect(state.clear).toHaveBeenCalledOnce();
    expect(state.redirect).toHaveBeenCalledOnce();
  } finally { clock.mockRestore(); }
});

describe('H5 联合登录真实请求层', () => {
  it.each(['4010', '4011'])('邀请接口 %s 向登录处理器传递完整业务目标', async code => {
    for (const api of [apiSpaceInviteInfo, apiSpaceInviteJoin]) {
      state.redirect.mockClear();
      const result = api('school&code');
      respond(code); await result;
      expect(state.redirect).toHaveBeenCalledExactlyOnceWith(
        code === '4010' ? '/subpackages/pages/login/login' : '/subpackages/pages/login/login?local=1',
        '/subpackages/pages/space-invite/space-invite?code=school%26code',
        'api',
      );
    }
  });
  it.each(['4010', '4011'])('普通业务 %s 继续清理过期登录态并跳登录', async code => {
    const result = request({ url: '/api/user/identity/list', method: 'GET' });
    respond(code);
    await result;
    expect(state.clear).toHaveBeenCalledOnce();
    expect(state.redirect).toHaveBeenCalledOnce();
  });
  it.each([apiAuthIdpLoginList, apiAuthIdpSession])('公开能力和 Cookie 验证不带旧 Bearer，也不因鉴权错误循环跳转', async api => {
    const result = api();
    respond('4011');
    expect((await result).code).toBe('4011');
    expect(state.bearer).not.toHaveBeenCalled();
    expect(state.storage.get('ACCESS_TOKEN')).toBe('old-session');
    expect(state.clear).not.toHaveBeenCalled();
    expect(state.redirect).not.toHaveBeenCalled();
  });
});

describe('IM 承接的真实请求层鉴权隔离', () => {
  it.each([apiImConvDetail, apiImCreateP2pConversation, apiImCreateAgentConversation, apiImSpaceEnter])('承接调用只返回业务鉴权码，不提前清理或重定向', async api => {
    const target = '/subpackages/pages/im-invite/im-invite?spaceId=9007199254740993';
    for (const code of ['4010', '4011', 'IM_10401', 'IM_10402']) {
      const result = api('9007199254740993', target, true, true);
      respond(code);
      expect((await result).code).toBe(code);
      expect(state.clear).not.toHaveBeenCalled();
      expect(state.redirect).not.toHaveBeenCalled();
      expect(state.storage.get('ACCESS_TOKEN')).toBe('old-session');
    }
  });
  it('普通调用默认仍由请求层踢登录，回跳目标保留', async () => {
    const target = '/subpackages/pages/space-invite/space-invite?code=old-flow';
    const result = apiImSpaceEnter('1140', target);
    respond('4010');await result;
    expect(state.clear).toHaveBeenCalledOnce();
    expect(state.redirect).toHaveBeenCalledExactlyOnceWith('/subpackages/pages/login/login', target, 'api');
  });
  it.each([[apiImCreateP2pConversation, 'targetUserId'], [apiImCreateAgentConversation, 'agentId']])('直达请求体保留雪花ID的原始数字字面量', async (api, key) => {
    const result = api('9007199254740993', '', true, true);
    expect(state.pending.data).toBe('{"'+key+'":9007199254740993}');
    respond('0000', {convId: '9007199254740995', convType: 1});
    expect((await result).data.convId).toBe('9007199254740995');
  });
});

describe('鉴权响应晚于同一会话的凭证更新', () => {
  it('用新凭证重试一次 GET，同时保留当前登录会话', async () => {
    state.storage.set('AUTH_SESSION_ID', 'same-login');
    const result = request({ url: '/api/user/identity/list', method: 'GET' });
    const first = state.pending;
    state.storage.set('ACCESS_TOKEN', 'replacement');

    respond('4010');
    expect(state.pending).not.toBe(first);
    expect(state.bearer.mock.calls.at(-1)?.[1]).toBe('replacement');
    respond('0000');
    expect((await result).code).toBe('0000');
    expect(state.clear).not.toHaveBeenCalled();
    expect(state.redirect).not.toHaveBeenCalled();
  });

  it('把失败返回给写操作的调用方，保留新凭证', async () => {
    state.storage.set('AUTH_SESSION_ID', 'same-login');
    const result = request({ url: '/api/user/identity/update', method: 'POST' });
    const first = state.pending;
    state.storage.set('ACCESS_TOKEN', 'replacement');

    respond('4010');
    expect((await result).code).toBe('4010');
    expect(state.pending).toBe(first);
    expect(state.clear).not.toHaveBeenCalled();
    expect(state.redirect).not.toHaveBeenCalled();
  });
});

describe('请求和 IM 推送的长整数解析', () => {
  it('批量补拉时保留每个雪花号和相邻文本，首尾空白与 BOM 不影响位置', () => {
    const messages = Array.from({ length: 2000 }, (_, i) => ({
      convId: String(225429701454200828n + BigInt(i)),
      msgId: String(9007199254740991000n + BigInt(i)),
      seq: i,
      text: `第 ${i} 条 🐾 "id":1234567890123456789 \\`,
    }));
    const rows = messages.map(({ convId, msgId, seq, text }) =>
      `{"convId": ${convId},"text":${JSON.stringify(text)},"seq":${seq},"msgId":${msgId}}`);
    const result = parseJsonKeepInt64(` \uFEFF\n{"messages":[${rows.join(',')}]} \t`);
    expect(result).toEqual({ messages });
  });

  it('仅改写对象值里的无符号长整数，保留其他 JSON 数字类型', () => {
    const raw = '[{"short":123456789012345,"long":\n\t1234567890123456,"neg":-1234567890123456,' +
      '"frac":1234567890123456.5,"exp":1234567890123456E-8,"nested":[1234567890123456,{"id":9223372036854775807}]}]';
    expect(parseJsonKeepInt64(raw)).toEqual([{
      short: 123456789012345, long: '1234567890123456', neg: -1234567890123456,
      frac: 1234567890123456.5, exp: 1234567890123456e-8, nested: [1234567890123456, { id: '9223372036854775807' }],
    }]);
  });

  it('无长整数时正常解析，非 JSON 或损坏的响应保留原文', () => {
    expect(parseJsonKeepInt64('{"text":"id:1234567890123456789","code":0}')).toEqual({ text: 'id:1234567890123456789', code: 0 });
    expect(parseJsonKeepInt64('  Bad Gateway ')).toBe('Bad Gateway');
    expect(parseJsonKeepInt64('{"id":9223372036854775807,}')).toBe('{"id":9223372036854775807,}');
    expect(parseJsonKeepInt64(' \n ')).toBeNull();
  });
});
