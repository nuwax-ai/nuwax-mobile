import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';
import { appLoginPolicy, extractCaptchaVerifyParam } from '@/utils/aliyunCaptcha.uts';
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
const content = script('login-content', 'loginPolicy,configLoading,fetchTenantConfig,applyTenantConfig,tenantConfigRevision');
const form = script('components/login-form/login-form',
  'handleLoginTypeChange,phoneNumber,account,password,submitCurrentLogin,handleGetCode,retryConfig,showAppCaptcha,handleAppCaptchaMessage,closeAppCaptcha,appCaptchaUrl');
const ok = (data: object) => ({ code: '0000', data });
const enabled = { openCaptcha: 1, captchaPrefix: 'a+b', captchaSceneId: 'scene', authType: 1 };
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function mount() {
  const apiTenantConfig = vi.fn();
  const apiSendCode = vi.fn().mockResolvedValue({ code: '0001', message: 'rejected' });
  const apiLogin = vi.fn();
  const noop = () => {};
  let start!: () => void;
  const env = {
    appLoginPolicy, extractCaptchaVerifyParam, isImageCaptchaEnabled, imageCaptchaValidationKey,
    apiResCode, apiResData, LoginFieldType, SendCode, apiTenantConfig, apiSendCode, apiLogin,
    SUCCESS_CODE: '0000', TENANT_CONFIG_INFO: 'config',
    uni: { getStorageSync: () => '{"openCaptcha":0}', setStorageSync: noop, showToast: noop },
    defineProps: () => ({}), ref: (value: unknown) => ({ value }),
    computed: (get: () => unknown) => ({ get value() { return get(); } }),
    onMounted: (fn: () => void) => { start = fn; }, onUnmounted: noop, watch: noop, onResize: noop,
    getApiBaseUrl: () => 'https://example.test', hasConfiguredApiBaseUrl: () => false,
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
  const post = (captchaVerifyParam: string) => child.handleAppCaptchaMessage({
    detail: { data: [{ captchaVerifyParam }] },
  });
  return { start, page, child, post, apiTenantConfig, apiSendCode, apiLogin };
}

describe('NW-049 App 首次发码', () => {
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
