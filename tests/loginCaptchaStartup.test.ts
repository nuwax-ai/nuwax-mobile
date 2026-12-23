import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';
import { appLoginPolicy, appCaptchaResult, LEGACY_CAPTCHA_ROUND_SCRIPT } from '@/utils/aliyunCaptcha.uts';
import { isImageCaptchaEnabled, imageCaptchaValidationKey } from '@/utils/imageCaptcha.uts';
import { apiResCode, apiResData } from '@/utils/apiResponse.uts';
import { LoginFieldType, SendCode } from '@/types/interfaces/login.uts';

// 运行 App 父子组件的实际点击、回调和配置请求逻辑。只替代 Vue 生命周期与外部接口。
function script(path: string, expose: string) {
  const source = readFileSync('subpackages/pages/login/' + path + '.uvue', 'utf8')
    .split('<script setup lang="uts">')[1].split('</script>')[0]
    .replace(/\/\/ #(?:ifdef (?:H5 \|\| WEB|MP-WEIXIN)|ifndef APP)\n[\s\S]*?\/\/ #endif/g, '')
    .replace(/^\s*import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, '');
  return transformSync(source + '\n;({' + expose + '})', { loader: 'ts' }).code;
}
const content = script('login-content', 'loginPolicy,configLoading,fetchTenantConfig,applyTenantConfig,tenantConfigRevision,handleEnterpriseLogin,handleValidateDomain,handlePersonalLogin,domainInput,domainConfigured');
const form = script('components/login-form/login-form',
  'handleLoginTypeChange,phoneNumber,account,password,submitCurrentLogin,handleGetCode,retryConfig,showAppCaptcha,handleAppCaptchaMessage,closeAppCaptcha,appCaptchaUrl');
const ok = (data: object) => ({ code: '0000', data });
const enabled = { openCaptcha: 1, captchaPrefix: 'a+b', captchaSceneId: 'scene', authType: 1 };
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function mount() {
  const apiTenantConfig = vi.fn();
  const apiTenantConfigWithUrl = vi.fn();
  const apiSendCode = vi.fn().mockResolvedValue({ code: '0001', message: 'rejected' });
  const apiLogin = vi.fn();
  const clearAccessToken = vi.fn();
  const saveAccessToken = vi.fn();
  const redirectTo = vi.fn();
  const showToast = vi.fn();
  const noop = () => {};
  let start!: () => void;
  let network!: (event: { isConnected: boolean }) => void;
  const offNetworkStatusChange = vi.fn();
  const cleanup: (() => void)[] = [];
  const updates: (() => void)[] = [];
  const appForegroundRevision = { value: 0 };
  const isAppInBackground = vi.fn(() => false);
  let baseUrl = 'https://example.test';
  function watch(read: () => unknown, changed: (next: unknown) => void) {
    let previous = read();
    updates.push(() => {
      const next = read();
      if (next === previous) return;
      previous = next;
      changed(next);
    });
  }
  const flush = () => updates.forEach(fn => fn());
  const env = {
    getCurrentInstance: noop, appLoginPolicy, appCaptchaResult, isImageCaptchaEnabled, imageCaptchaValidationKey,
    apiResCode, apiResData, LoginFieldType, SendCode, apiTenantConfig, apiTenantConfigWithUrl, apiSendCode, apiLogin,
    SUCCESS_CODE: '0000', TENANT_CONFIG_INFO: 'config',
    appForegroundRevision, isAppInBackground, setTimeout, clearTimeout, Date,
    uni: {
      onNetworkStatusChange: (fn: typeof network) => { network = fn; return 17; },
      offNetworkStatusChange,
      getStorageSync: () => '{"openCaptcha":0}', setStorageSync: noop, showToast },
    defineProps: () => ({}), ref: (value: unknown) => ({ value }),
    computed: (get: () => unknown) => ({ get value() { return get(); } }),
    onMounted: (fn: () => void) => { start = fn; }, onUnmounted: (fn: () => void) => cleanup.push(fn), watch, onResize: noop,
    getApiBaseUrl: () => baseUrl, getDefaultApiBaseUrl: () => 'https://example.test', hasConfiguredApiBaseUrl: () => false,
    normalizeApiBaseUrl: (url: string) => url, setApiBaseUrl: (url: string) => { baseUrl = url; return true; },
    resetApiBaseUrl: () => { baseUrl = 'https://example.test'; },
    clearAccessToken, saveAccessToken, redirectTo, trackDiagnostic: noop, AUTH_TRACE_SITE_SWITCHED: 'site-switch',
    emptyI18nParams: noop, useI18n: () => ({ t: noop, ensureLangList: noop }), recordDiagnosticLoginShown: noop,
  };
  const page = runInNewContext(content, env);
  const child = runInNewContext(form, {
    ...env, onMounted: noop,
    defineProps: () => ({
      get loginPolicy() { return page.loginPolicy.value; },
      get configLoading() { return page.configLoading.value; },
    }),
    defineEmits: () => (name: string) => { if (name === 'retry-config') page.fetchTenantConfig(); },
  });
  child.handleLoginTypeChange('phone', 1);
  child.phoneNumber.value = '13000000000';
  const round = () => new URL(child.appCaptchaUrl.value).searchParams.get('captchaRound');
  const post = (captchaVerifyParam: string, captchaRound = round()) => child.handleAppCaptchaMessage({
    detail: { data: [{ data: { captchaRound, captchaVerifyParam } }] },
  });
  const foreground = () => { appForegroundRevision.value++; flush(); };
  const online = (isConnected: boolean) => network({ isConnected });
  const unmount = () => cleanup.forEach(fn => fn());
  return { start, page, child, post, round, flush, online, unmount, foreground, isAppInBackground, offNetworkStatusChange,
    apiTenantConfig, apiTenantConfigWithUrl, apiSendCode, apiLogin, clearAccessToken, saveAccessToken, redirectTo, showToast,
    getBaseUrl: () => baseUrl, setBaseUrl: (value: string) => { baseUrl = value; } };
}

describe('NW-049 App 首次发码', () => {
  it('断网启动且一直没有联网回调，延迟恢复后保留输入，用户点击才出现滑块', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const f = mount();
      f.apiTenantConfig.mockRejectedValue(new Error('offline'));
      f.start();
      await settle();
      await vi.advanceTimersByTimeAsync(90000);
      expect(f.page.loginPolicy.value).toBe('');
      expect(f.apiTenantConfig.mock.calls.length).toBeLessThan(15);
      f.apiTenantConfig.mockResolvedValue(ok(enabled));
      await vi.advanceTimersByTimeAsync(10000);
      expect(f.page.loginPolicy.value).not.toBe('');
      expect(f.child.phoneNumber.value).toBe('13000000000');
      expect(f.child.showAppCaptcha.value).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      f.child.handleGetCode();
      expect(f.child.showAppCaptcha.value).toBe(true);
      expect(f.apiSendCode).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('配置返回失败或残缺时退避重试，恢复后仍须用户主动发码', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const f = mount();
      f.apiTenantConfig.mockResolvedValueOnce({ code: '500', data: null })
        .mockResolvedValueOnce(ok({ ...enabled, captchaSceneId: ' ' }))
        .mockResolvedValueOnce(ok(enabled));
      f.start();
      await settle();
      expect(f.page.loginPolicy.value).toBe('');
      await vi.advanceTimersByTimeAsync(2000);
      expect(f.apiTenantConfig).toHaveBeenCalledTimes(2);
      expect(f.page.loginPolicy.value).toBe('');
      await vi.advanceTimersByTimeAsync(3999);
      expect(f.apiTenantConfig).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(f.apiTenantConfig).toHaveBeenCalledTimes(3);
      expect(f.page.loginPolicy.value).not.toBe('');
      expect(f.apiSendCode).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      f.child.handleGetCode();
      expect(f.child.showAppCaptcha.value).toBe(true);
      expect(f.apiSendCode).not.toHaveBeenCalled();
      f.unmount();
    } finally { vi.useRealTimers(); }
  });

  it.each(['enterprise', 'personal'])('切换到 %s 站点时配置残缺，回登录页后重试当前站点', async site => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const f = mount();
      f.apiTenantConfig.mockResolvedValue(ok(enabled));
      f.start();
      await settle();
      f.apiTenantConfigWithUrl.mockResolvedValueOnce(ok({ ...enabled, captchaSceneId: '' }));
      if (site === 'enterprise') {
        f.page.handleEnterpriseLogin();
        f.page.domainInput.value = 'https://new.example.test';
        await f.page.handleValidateDomain();
      } else {
        f.page.domainConfigured.value = true;
        await f.page.handlePersonalLogin();
      }
      expect(f.page.loginPolicy.value).toBe('');
      expect(f.apiTenantConfig).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(f.apiTenantConfig).toHaveBeenCalledTimes(2);
      expect(f.page.loginPolicy.value).not.toBe('');
      expect(f.apiSendCode).not.toHaveBeenCalled();
      f.unmount();
    } finally { vi.useRealTimers(); }
  });

  it.each(['enterprise', 'personal'])('离开页面后 %s 站点验证迟到，不修改站点或登录态', async site => {
    const f = mount();
    if (site === 'personal') {
      f.setBaseUrl('https://enterprise.example.test');
      f.page.domainConfigured.value = true;
    }
    f.apiTenantConfig.mockResolvedValue(ok(enabled));
    f.start();
    await settle();
    let complete!: (value: object) => void;
    f.apiTenantConfigWithUrl.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    const before = f.getBaseUrl();
    let validation: Promise<void>;
    if (site === 'enterprise') {
      f.page.handleEnterpriseLogin();
      f.page.domainInput.value = 'https://new.example.test';
      validation = f.page.handleValidateDomain();
    } else {
      validation = f.page.handlePersonalLogin();
    }
    f.unmount();
    complete(ok(enabled));
    await validation;
    expect(f.getBaseUrl()).toBe(before);
    expect(f.clearAccessToken).not.toHaveBeenCalled();
    expect(f.showToast).not.toHaveBeenCalled();
    expect(f.apiSendCode).not.toHaveBeenCalled();
  });

  it.each(['code', 'password'])('离开页面后 %s 请求返回，不提示、倒计时或登录', async mode => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const f = mount();
      f.apiTenantConfig.mockResolvedValue(ok(enabled));
      f.start();
      await settle();
      let complete!: (value: object) => void;
      const pending = new Promise(resolve => { complete = resolve; });
      if (mode === 'password') {
        f.apiLogin.mockReturnValueOnce(pending);
        f.child.handleLoginTypeChange('password', 0);
        f.child.account.value = 'test';
        f.child.password.value = 'example';
        f.child.submitCurrentLogin();
      } else {
        f.apiSendCode.mockReturnValueOnce(pending);
        f.child.handleGetCode();
      }
      f.post('verified');
      expect(mode === 'password' ? f.apiLogin : f.apiSendCode).toHaveBeenCalledOnce();
      f.unmount();
      complete(ok({ token: 'test-token' }));
      await settle();
      expect(f.showToast).not.toHaveBeenCalled();
      expect(f.saveAccessToken).not.toHaveBeenCalled();
      expect(f.redirectTo).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('密码登录成功提示后离开页面，取消尚未执行的保存和跳转', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const f = mount();
      f.apiTenantConfig.mockResolvedValue(ok(enabled));
      f.apiLogin.mockResolvedValue(ok({ token: 'test-token' }));
      f.start();
      await settle();
      f.child.handleLoginTypeChange('password', 0);
      f.child.account.value = 'test';
      f.child.password.value = 'example';
      f.child.submitCurrentLogin();
      f.post('verified');
      await settle();
      expect(f.showToast).toHaveBeenCalledOnce();
      f.unmount();
      await vi.advanceTimersByTimeAsync(1000);
      expect(f.saveAccessToken).not.toHaveBeenCalled();
      expect(f.redirectTo).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('联网过早再次失败，后台暂停重试，回前台刷新，卸载后取消', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const f = mount();
      f.apiTenantConfig.mockRejectedValue(new Error('offline'));
      f.start();
      await settle();
      f.online(true);
      await settle();
      f.isAppInBackground.mockReturnValue(true);
      await vi.advanceTimersByTimeAsync(15000);
      expect(f.apiTenantConfig).toHaveBeenCalledTimes(2);
      f.isAppInBackground.mockReturnValue(false);
      f.foreground();
      await settle();
      expect(f.apiTenantConfig).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(1);
      f.unmount();
      expect(vi.getTimerCount()).toBe(0);
      expect(f.apiSendCode).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('缓存关闭、首拉失败，恢复后原地重试只取一次策略，滑块通过才发一次', async () => {
    const f = mount();
    f.apiTenantConfig.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(ok(enabled));
    f.start();
    f.child.handleGetCode();
    await settle();
    f.child.handleGetCode();
    f.child.retryConfig();
    f.child.retryConfig();
    await settle();
    f.flush();
    expect(f.apiTenantConfig).toHaveBeenCalledTimes(2);
    expect(f.page.tenantConfigRevision.value).toBe(0);
    f.child.handleGetCode();
    expect(f.child.showAppCaptcha.value).toBe(true);
    expect(new URL(f.child.appCaptchaUrl.value).searchParams.get('captchaPrefix')).toBe('a+b');
    expect(f.apiSendCode).not.toHaveBeenCalled();
    f.post('fresh');
    f.post('fresh');
    await settle();
    expect(f.apiSendCode).toHaveBeenCalledTimes(1);
    expect(f.apiSendCode.mock.calls[0][0]).toMatchObject({ phone: '13000000000', captchaVerifyParam: 'fresh' });
  });

  it('开关缺失或场景残缺，均不能提交发码和密码登录', async () => {
    const f = mount();
    f.apiTenantConfig.mockResolvedValueOnce(ok({})).mockResolvedValueOnce(ok({ ...enabled, captchaSceneId: ' ' }));
    f.start();
    await settle();
    f.child.handleGetCode();
    await f.page.fetchTenantConfig();
    f.child.handleGetCode();
    f.child.handleLoginTypeChange('password', 0);
    f.child.account.value = 'test';
    f.child.password.value = 'example';
    f.child.submitCurrentLogin();
    expect(f.apiLogin).not.toHaveBeenCalled();
    expect(f.apiSendCode).not.toHaveBeenCalled();
  });

  it('新站点的滑块不被旧站迟到的关闭策略覆盖，关闭弹层或切换策略后丢弃回调', async () => {
    const f = mount();
    f.apiTenantConfig.mockResolvedValue(ok({ openCaptcha: 0 }));
    f.start();
    f.page.applyTenantConfig(enabled, true);
    await settle();
    f.child.handleGetCode();
    expect(f.child.showAppCaptcha.value).toBe(true);
    f.child.closeAppCaptcha();
    f.post('closed');
    f.child.handleGetCode();
    f.page.applyTenantConfig({ ...enabled, captchaSceneId: 'other' });
    f.post('obsolete');
    expect(f.apiSendCode).not.toHaveBeenCalled();
  });

  it('网络恢复立即取新配置，离线期间挂起的请求迟到也不能清除新策略', async () => {
    const f = mount();
    let failOld!: (error: Error) => void;
    f.apiTenantConfig.mockReturnValueOnce(new Promise((_, fail) => { failOld = fail; }))
      .mockResolvedValueOnce(ok(enabled));
    f.start();
    f.online(false);
    f.online(true);
    f.online(true);
    await settle();
    failOld(new Error('late failure'));
    await settle();
    f.flush();
    expect(f.apiTenantConfig).toHaveBeenCalledTimes(2);
    f.child.handleGetCode();
    expect(f.child.showAppCaptcha.value).toBe(true);
    expect(f.apiSendCode).not.toHaveBeenCalled();
    f.unmount();
    expect(f.offNetworkStatusChange).toHaveBeenCalledWith(17);
    f.online(false);
    f.online(true);
    expect(f.apiTenantConfig).toHaveBeenCalledTimes(2);
  });

  it.each(['before', 'after'])('首次授权仅通知联网，首拉失败 %s 后自动恢复，不自动发码', async when => {
    const f = mount();
    f.apiTenantConfig.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(ok(enabled));
    f.start();
    if (when === 'after') await settle();
    f.online(true);
    await settle();
    expect(f.apiTenantConfig).toHaveBeenCalledTimes(2);
    expect(f.page.loginPolicy.value).not.toBe('');
    expect(f.apiSendCode).not.toHaveBeenCalled();
  });

  it('旧页面根据自身 URL 标记消息，不能把后来打开的轮次补给旧回调', () => {
    const messages: unknown[] = [];
    const window = {
      location: { pathname: '/static/aliyun-captcha.html', search: '?captchaRound=100-1' },
      postCaptchaVerifyParamToApp: (_param: string) => {},
      uni: { webView: { postMessage: (msg: { data: unknown }) => messages.push(msg.data) } },
    };
    runInNewContext(LEGACY_CAPTCHA_ROUND_SCRIPT, { window, URLSearchParams });
    window.location.search = '?captchaRound=100-2';
    window.postCaptchaVerifyParamToApp('first');
    expect(appCaptchaResult(messages[0], '100-1')).toBe('first');
    expect(appCaptchaResult(messages[0], '100-2')).toBe('');
  });

  it('同一策略重开只收本轮，未标记、上轮迟到和重复消息均不触发发码', async () => {
    const f = mount();
    f.apiTenantConfig.mockResolvedValue(ok(enabled));
    f.start();
    await settle();
    f.flush();
    f.child.handleGetCode();
    const first = f.round();
    f.child.closeAppCaptcha();
    f.child.handleGetCode();
    expect(f.round()).not.toBe(first);
    f.post('old', first);
    f.post('unmarked', null);
    expect(f.apiSendCode).not.toHaveBeenCalled();
    f.post('fresh');
    f.post('old', first);
    expect(f.apiSendCode).toHaveBeenCalledTimes(1);
    expect(f.apiSendCode.mock.calls[0][0].captchaVerifyParam).toBe('fresh');
  });

  it.each(['same', 'changed', 'failure', 'cancel', 'timeout', 'unmount'])(
    '回前台刷新期间收到的验证结果按刷新结局处理 %s', async mode => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      try {
        const f = mount();
        f.apiTenantConfig.mockResolvedValueOnce(ok(enabled));
        f.start();
        await settle();
        f.flush();
        f.child.handleGetCode();
        if (mode === 'failure') f.apiTenantConfig.mockRejectedValueOnce(new Error('offline'));
        else f.apiTenantConfig.mockResolvedValueOnce(ok(mode === 'changed' ? { ...enabled, captchaSceneId: 'new' } : enabled));
        f.foreground();
        f.post('first');
        f.post('duplicate');
        expect(f.apiSendCode).not.toHaveBeenCalled();
        if (mode === 'cancel') f.child.closeAppCaptcha();
        if (mode === 'unmount') f.unmount();
        if (mode === 'timeout') vi.advanceTimersByTime(5000);
        await settle();
        f.flush();
        expect(f.apiSendCode).toHaveBeenCalledTimes(mode === 'same' ? 1 : 0);
        if (mode === 'same') expect(f.apiSendCode.mock.calls[0][0].captchaVerifyParam).toBe('first');
        expect(f.child.showAppCaptcha.value).toBe(false);
        if (mode === 'failure') f.unmount();
        expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    },
  );

  it('当前站点明确关闭滑块时允许直接发码', async () => {
    const f = mount();
    f.apiTenantConfig.mockResolvedValue(ok({ openCaptcha: 0 }));
    f.start();
    await settle();
    f.child.handleGetCode();
    expect(f.apiSendCode).toHaveBeenCalledTimes(1);
    expect(f.child.showAppCaptcha.value).toBe(false);
  });
});
