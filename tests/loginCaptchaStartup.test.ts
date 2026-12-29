import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';
import { appLoginPolicy, appCaptchaResult, LEGACY_CAPTCHA_ROUND_SCRIPT } from '@/utils/aliyunCaptcha.uts';
import { isImageCaptchaEnabled, imageCaptchaValidationKey } from '@/utils/imageCaptcha.uts';
import { apiResCode, apiResData, apiResMessage } from '@/utils/apiResponse.uts';
import { LoginFieldType, SendCode, CodeLogin } from '@/types/interfaces/login.uts';

// 运行 App 父子组件的实际点击、回调和配置请求逻辑。只替代 Vue 生命周期与外部接口。
function script(page: string, expose: string) {
  const source = page
    .split('<script setup lang="uts">')[1].split('</script>')[0]
    .replace(/\/\/ #(?:ifdef (?:H5 \|\| WEB|MP-WEIXIN)|ifndef APP)\n[\s\S]*?\/\/ #endif/g, '')
    .replace(/^\s*import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, '');
  return transformSync(source + '\n;({' + expose + '})', { loader: 'ts' }).code;
}
const autofillScript = transformSync(readFileSync('subpackages/pages/login/login-autofill.uts', 'utf8')
  .replace(/^import .+;$/gm, '').replace('export function', 'function') + '\nuseLoginAutofill;', { loader: 'ts' }).code;
const content = script(readFileSync('subpackages/pages/login/login-content.uvue', 'utf8'), 'loginActiveField,handleLoginFocus,loginFormRevision,loginPolicy,configLoading,configFailed,configCheckedAt,handleInlineCodeLogin,inlineCodeLoginLoading,fetchTenantConfig,applyTenantConfig,tenantConfigRevision,handleEnterpriseLogin,handleDomainBack,handleValidateDomain,handlePersonalLogin,cancelDomainValidation,domainInput,domainConfigured,domainReady,domainValidating,currentFormType');
const form = script(readFileSync('subpackages/pages/login/components/login-form/login-form.uvue', 'utf8'),
  'handlePhoneInput,emailNumber,handleInputFocus,handleInputBlur,handleAccountConfirm,passwordInput,codeInput,inputDisabled,focusPassword,handleLoginWindowResize,editionSwitchText,handleLoginEditionSwitch,showConfigStatus,loginButtonDisabled,loginButtonRenderKey,handleLoginTypeChange,toggleLoginType,changeVerificationTarget,handleImageCaptchaChange,needImageCaptcha,codeCountdown,codeSent,agreeTerms,loginButtonReady,canSendCode,phoneNumber,verifyCode,account,password,submitCurrentLogin,handleGetCode,retryConfig,showAppCaptcha,handleAppCaptchaMessage,closeAppCaptcha,appCaptchaUrl');
const ok = (data: object) => ({ code: '0000', data });
const enabled = { openCaptcha: 1, captchaPrefix: 'a+b', captchaSceneId: 'scene', authType: 1 };
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function mount(autofill = (_id: string) => true) {
  const configureLoginAutofill = vi.fn(autofill);
  const ensureLangList = vi.fn();
  const apiTenantConfig = vi.fn();
  const apiTenantConfigWithUrl = vi.fn();
  const apiSendCode = vi.fn().mockResolvedValue({ code: '0001', message: 'rejected' });
  const apiLogin = vi.fn();
  const apiLoginCode = vi.fn();
  const emitted: unknown[][] = [];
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
  function watch(read: () => unknown, changed: (next: unknown) => void, options?: { immediate?: boolean }) {
    let previous = read();
    if (options?.immediate) changed(previous);
    updates.push(() => {
      const next = read();
      if (next === previous) return;
      previous = next;
      changed(next);
    });
  }
  const flush = () => updates.forEach(fn => fn());
  const env = {
    configureLoginAutofill, nextTick: queueMicrotask, getCurrentInstance: noop, appLoginPolicy, appCaptchaResult, isImageCaptchaEnabled, imageCaptchaValidationKey,
    apiResCode, apiResData, apiResMessage, LoginFieldType, SendCode, CodeLogin, apiTenantConfig, apiTenantConfigWithUrl, apiSendCode, apiLogin, apiLoginCode,
    SUCCESS_CODE: '0000', TENANT_CONFIG_INFO: 'config',
    appForegroundRevision, isAppInBackground, setTimeout, clearTimeout, setInterval, clearInterval, Date,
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
    emptyI18nParams: noop, useI18n: () => ({ t: (key: string) => key, ensureLangList }), recordDiagnosticLoginShown: noop,
  };
  const useLoginAutofill = runInNewContext(autofillScript, env);
  const page = runInNewContext(content, { ...env, useLoginAutofill });
  const child = runInNewContext(form, {
    ...env, useLoginAutofill, onMounted: noop,
    defineProps: () => ({
      get isEnterpriseDomain() { return page.domainConfigured.value; },
      get switchingEdition() { return page.domainValidating.value; },
      get loginPolicy() { return page.loginPolicy.value; },
      get configCheckedAt() { return page.configCheckedAt.value; },
      get configLoading() { return page.configLoading.value; },
      get configFailed() { return page.configFailed.value; },
    }),
    defineEmits: () => (name: string, ...args: unknown[]) => {
      emitted.push([name, ...args]);
      if (name === 'retry-config') page.fetchTenantConfig();
      if (name === 'input-focus') page.handleLoginFocus(args[0]);
    },
  });
  child.handleLoginTypeChange('phone', 1);
  child.agreeTerms.value = true;
  child.phoneNumber.value = '13000000000';
  const round = () => new URL(child.appCaptchaUrl.value).searchParams.get('captchaRound');
  const post = (captchaVerifyParam: string, captchaRound = round()) => child.handleAppCaptchaMessage({
    detail: { data: [{ data: { captchaRound, captchaVerifyParam } }] },
  });
  const foreground = () => { appForegroundRevision.value++; flush(); };
  const online = (isConnected: boolean) => network({ isConnected });
  const unmount = () => cleanup.forEach(fn => fn());
  return { start, page, child, configureLoginAutofill, ensureLangList, post, round, flush, online, unmount, foreground, isAppInBackground, offNetworkStatusChange,
    apiTenantConfig, apiTenantConfigWithUrl, apiSendCode, apiLogin, apiLoginCode, clearAccessToken, saveAccessToken, redirectTo, showToast, emitted,
    getBaseUrl: () => baseUrl, setBaseUrl: (value: string) => { baseUrl = value; } };
}

describe('企业登录入口', () => {
  it('个人版校验时立即提示并防连点，校验成功后语言请求不阻塞再次切换', async () => {
    const f = mount();
    f.setBaseUrl('https://company.example');
    f.page.domainConfigured.value = true;
    let validate!: (value: unknown) => void;
    f.apiTenantConfigWithUrl.mockReturnValueOnce(new Promise(resolve => { validate = resolve; }));
    let finishLanguages!: () => void;
    f.ensureLangList.mockReturnValue(new Promise<void>(resolve => { finishLanguages = resolve; }));
    const pending = f.page.handlePersonalLogin();
    expect(f.child.editionSwitchText.value).toBe('Mobile.Common.loading');
    f.child.handleLoginEditionSwitch();
    expect(f.emitted).toHaveLength(0);
    expect(f.getBaseUrl()).toBe('https://company.example');
    expect(f.clearAccessToken).not.toHaveBeenCalled();
    validate(ok(enabled));
    await settle();
    expect(f.ensureLangList).toHaveBeenCalledOnce();
    expect(f.getBaseUrl()).toBe('https://example.test');
    expect(f.child.editionSwitchText.value).toBe('Mobile.Auth.enterpriseLogin');
    f.child.handleLoginEditionSwitch();
    expect(f.emitted).toContainEqual(['enterprise-login']);
    f.page.handleEnterpriseLogin();
    expect(f.page.currentFormType.value).toBe('domain');
    f.page.domainInput.value = 'https://company.example';
    f.apiTenantConfigWithUrl.mockResolvedValueOnce(ok(enabled));
    const enterprise = f.page.handleValidateDomain();
    await settle();
    expect(f.page.currentFormType.value).toBe('login');
    expect(f.child.editionSwitchText.value).toBe('Mobile.Auth.redesignPersonalLogin');
    expect(f.page.domainValidating.value).toBe(false);
    finishLanguages();
    await Promise.all([pending, enterprise]);
    f.unmount();
  });

  it('个人版校验失败时恢复切换入口，保留企业站点和认证状态', async () => {
    const f = mount();
    f.setBaseUrl('https://company.example');
    f.page.domainConfigured.value = true;
    f.apiTenantConfigWithUrl.mockRejectedValueOnce(new Error('offline'));
    await f.page.handlePersonalLogin();
    expect(f.getBaseUrl()).toBe('https://company.example');
    expect(f.clearAccessToken).not.toHaveBeenCalled();
    expect(f.ensureLangList).not.toHaveBeenCalled();
    expect(f.child.editionSwitchText.value).toBe('Mobile.Auth.redesignPersonalLogin');
    f.child.handleLoginEditionSwitch();
    expect(f.emitted).toContainEqual(['personal-login']);
    f.unmount();
  });

  it.each(['personal', 'enterprise'])('取消 %s 校验后可立刻重试，旧请求不能切站或解锁新请求', async site => {
    const f = mount();
    f.setBaseUrl('https://old.example');
    f.page.domainConfigured.value = true;
    if (site === 'enterprise') {
      f.page.handleEnterpriseLogin();
      f.page.domainInput.value = 'https://new.example';
    }
    const validate = site === 'personal' ? f.page.handlePersonalLogin : f.page.handleValidateDomain;
    let finishOld!: (result: unknown) => void;
    let finishNew!: (result: unknown) => void;
    f.apiTenantConfigWithUrl.mockReturnValueOnce(new Promise(resolve => { finishOld = resolve; }))
      .mockReturnValueOnce(new Promise(resolve => { finishNew = resolve; }));
    const first = validate();
    f.page.cancelDomainValidation();
    expect(f.page.domainValidating.value).toBe(false);
    const second = validate();
    finishOld(ok(enabled));
    await first;
    expect(f.page.domainValidating.value).toBe(true);
    expect(f.getBaseUrl()).toBe('https://old.example');
    expect(f.clearAccessToken).not.toHaveBeenCalled();
    expect(f.showToast).not.toHaveBeenCalled();
    finishNew(ok(enabled));
    await second;
    expect(f.page.domainValidating.value).toBe(false);
    expect(f.getBaseUrl()).toBe(site === 'personal' ? 'https://example.test' : 'https://new.example');
    expect(f.clearAccessToken).toHaveBeenCalledOnce();
    expect(f.ensureLangList).toHaveBeenCalledOnce();
    f.unmount();
  });

  it('填写域名后显示可用态，验证期间禁止返回和重复提交', async () => {
    const f = mount();
    f.child.agreeTerms.value = true;
    f.page.handleEnterpriseLogin();
    expect(f.page.domainReady.value).toBe(false);
    f.page.domainInput.value = 'https://company.example';
    expect(f.page.domainReady.value).toBe(true);
    let finish!: (result: unknown) => void;
    f.apiTenantConfigWithUrl.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const pending = f.page.handleValidateDomain();
    expect(f.page.domainReady.value).toBe(false);
    f.page.handleDomainBack();
    expect(f.page.currentFormType.value).toBe('domain');
    await f.page.handleValidateDomain();
    expect(f.apiTenantConfigWithUrl).toHaveBeenCalledTimes(1);
    finish({ code: '500', message: 'failed' });
    await pending;
    expect(f.page.domainReady.value).toBe(true);
    f.unmount();
  });
});

// 运行两个原生入口的实际分支，只替换系统控件。系统是否会提供和写入凭据须真机确认。
function nativeFields(platform: 'ios' | 'android') {
  const source = platform === 'ios'
    ? readFileSync('uni_modules/nuwax-login-autofill/utssdk/app-ios/index.uts', 'utf8')
    : readFileSync('uni_modules/nuwax-login-autofill/utssdk/app-android/index.uts', 'utf8');
  const code = transformSync(source.replace(/^import .+;$/gm, '').replace('export function', 'function')
    + '\nconfigureLoginAutofill;', { loader: 'ts' }).code;
  class Field {
    textContentType = '';
    setAutofillHints(role: string) { this.textContentType = role; }
    setImportantForAutofill(role: string) { this.textContentType = role; }
  }
  const account = new Field();
  const password = new Field();
  const fields = new Map([['login-account', account], ['login-password', password]]);
  for (const name of ['phone', 'email', 'domain', 'sms-code', 'email-code', 'new-password', 'confirm-password']) {
    fields.set('login-' + name, new Field());
  }
  const getElementById = (id: string) => ({
    getIOSView: () => fields.get(id), getAndroidView: () => fields.get(id),
  });
  const configure = runInNewContext(code, {
    uni: { getElementById }, UITextField: Field, UITextContentType: {
      username: 'username', password: 'password', telephoneNumber: 'telephoneNumber',
      emailAddress: 'emailAddress', URL: 'URL', oneTimeCode: 'oneTimeCode', newPassword: 'newPassword',
    },
    uniGetElementById: getElementById, Build: { VERSION: { SDK_INT: 26 } },
    View: {
      AUTOFILL_HINT_USERNAME: 'username', AUTOFILL_HINT_PASSWORD: 'password',
      AUTOFILL_HINT_EMAIL_ADDRESS: 'emailAddress', IMPORTANT_FOR_AUTOFILL_NO: 'no',
    },
  });
  return { configure, account, password, fields, role: (name: string) => fields.get('login-' + name)?.textContentType };
}

describe('从手机验证码切换到账号密码', () => {
  it.each(['点密码框', '键盘下一项'])('%s直接聚焦密码，账号迟到的失焦不会打断输入', action => {
    const f = mount();
    f.child.toggleLoginType();
    f.child.account.value = 'fixture';
    f.child.handleInputFocus('account');
    const focus = vi.fn(() => f.child.handleInputFocus('password'));
    f.child.passwordInput.value = { focus };
    if (action === '点密码框') f.child.focusPassword();
    else f.child.handleAccountConfirm();
    f.child.handleInputBlur('account');
    expect(focus).toHaveBeenCalledOnce();
    expect(f.page.loginActiveField.value).toBe('password');
    expect(f.child.account.value).toBe('fixture');
    expect(f.apiLogin).not.toHaveBeenCalled();
    f.child.handleInputBlur('password');
    expect(f.page.loginActiveField.value).toBe('');
    f.unmount();
  });

  it('新建的账号和密码框在首次聚焦前完成配对，回前台保留首填并等待用户提交', async () => {
    const native = nativeFields('ios');
    const f = mount(native.configure);
    f.apiTenantConfig.mockResolvedValue(ok({ openCaptcha: 0 }));
    f.apiLogin.mockResolvedValue({ code: '0001' });
    f.start();
    await settle();
    f.flush();
    expect(f.configureLoginAutofill).not.toHaveBeenCalledWith('login-account');
    f.child.toggleLoginType();
    f.flush();
    await settle();
    expect(native.account.textContentType).toBe('username');
    expect(native.password.textContentType).toBe('password');
    f.child.handleInputFocus();
    f.foreground();
    f.child.account.value = 'fixture';
    f.child.password.value = 'example';
    await settle();
    f.flush();
    expect(f.configureLoginAutofill.mock.calls.filter(([id]) => id === 'login-account')).toHaveLength(1);
    expect(f.child.loginButtonReady.value).toBe(true);
    expect(f.apiLogin).not.toHaveBeenCalled();
    f.child.submitCurrentLogin();
    expect(f.apiLogin).toHaveBeenCalledOnce();
    expect(f.apiLogin.mock.calls[0][0]).toMatchObject({ phoneOrEmail: 'fixture', password: 'example' });
    f.unmount();
  });

  it('原生框延迟挂载时首次聚焦补配对，键盘高度变化不干扰，宽屏重建后重新配对', async () => {
    const native = nativeFields('android');
    native.fields.delete('login-password');
    const f = mount(native.configure);
    await settle();
    f.configureLoginAutofill.mockClear();
    f.child.toggleLoginType();
    f.flush();
    await settle();
    expect(native.account.textContentType).toBe('');
    native.fields.set('login-password', native.password);
    f.child.handleInputFocus();
    expect(native.account.textContentType).toBe('username');
    expect(native.password.textContentType).toBe('password');
    const resize = (windowWidth: number, windowHeight: number) => {
      f.child.handleLoginWindowResize({ size: { windowWidth, windowHeight } });
      f.flush();
    };
    resize(390, 800);
    resize(390, 460);
    await settle();
    expect(f.configureLoginAutofill).toHaveBeenCalledTimes(2);
    resize(760, 460);
    await settle();
    expect(f.configureLoginAutofill).toHaveBeenCalledTimes(3);
    f.unmount();
  });

  it('未挂载就切回手机号或退出页面，旧回调不能处理其他表单', async () => {
    const f = mount();
    f.child.toggleLoginType();
    f.flush();
    f.child.toggleLoginType();
    f.flush();
    await settle();
    f.child.handleInputFocus();
    f.child.toggleLoginType();
    f.flush();
    f.unmount();
    await settle();
    expect(f.configureLoginAutofill).not.toHaveBeenCalledWith('login-account');
  });
});

describe('登录输入框随步骤切换', () => {
  it.each(['ios', 'android'] as const)('%s 首屏、域名、邮箱、验证码和新密码使用各自用途', async platform => {
    const native = nativeFields(platform);
    const f = mount(native.configure);
    await settle();
    expect(native.role('phone')).toBe(platform === 'ios' ? 'telephoneNumber' : 'phoneNational');
    f.page.handleEnterpriseLogin();
    f.flush();
    await settle();
    expect(native.role('domain')).toBe(platform === 'ios' ? 'URL' : 'no');
    const revision = f.page.loginFormRevision.value;
    f.page.domainInput.value = 'https://company.example';
    f.apiTenantConfigWithUrl.mockResolvedValueOnce(ok({ openCaptcha: 0, authType: 3 }));
    await f.page.handleValidateDomain();
    f.flush();
    await settle();
    expect(f.page.loginFormRevision.value).toBeGreaterThan(revision);
    expect(native.role('email')).toBe('emailAddress');
    f.child.emailNumber.value = ' user@example.test ';
    f.apiSendCode.mockResolvedValueOnce(ok({}));
    f.child.submitCurrentLogin();
    await settle();
    f.flush();
    await settle();
    expect(native.role('email-code')).toBe(platform === 'ios' ? 'oneTimeCode' : 'emailOTPCode');
    expect(f.apiSendCode.mock.calls[0][0].email).toBe('user@example.test');
    f.child.verifyCode.value = '012345';
    f.child.submitCurrentLogin();
    expect(f.emitted).toContainEqual(['code-login', 'user@example.test', '012345']);
    expect(native.configure('login-new-password')).toBe(true);
    expect(native.role('new-password')).toBe('newPassword');
    expect(native.role('confirm-password')).toBe('newPassword');
    f.unmount();
  });

  it.each(['ios', 'android'] as const)('%s 号码整串填入、重发和返回手机号', async platform => {
    const native = nativeFields(platform);
    const f = mount(native.configure);
    f.page.applyTenantConfig({ openCaptcha: 0 });
    f.flush();
    await settle();
    const input = (value: string) => f.child.handlePhoneInput({ detail: { value } });
    for (const invalid of ['+1 13000000000', '130000000001', '13000x000000', '1300000000']) {
      input(invalid);
      expect(f.child.canSendCode.value).toBe(false);
    }
    for (const valid of ['13000000000', '0086 130-0000-0000', '+86 (130) 0000 0000']) {
      expect(input(valid)).toBe('13000000000');
    }
    f.apiSendCode.mockResolvedValueOnce(ok({})).mockResolvedValueOnce({ code: '500' }).mockResolvedValueOnce(ok({}));
    f.child.submitCurrentLogin();
    await settle();
    f.flush();
    await settle();
    expect(native.role('sms-code')).toBe(platform === 'ios' ? 'oneTimeCode' : 'smsOTPCode');
    expect(f.apiSendCode.mock.calls[0][0].phone).toBe('13000000000');
    f.child.verifyCode.value = '012345';
    f.child.codeCountdown.value = 0;
    f.child.handleGetCode();
    await settle();
    expect(f.child.verifyCode.value).toBe('012345');
    f.child.handleGetCode();
    await settle();
    expect(f.child.verifyCode.value).toBe('');
    expect(f.child.loginButtonReady.value).toBe(false);
    f.child.changeVerificationTarget();
    f.flush();
    await settle();
    expect(f.configureLoginAutofill).toHaveBeenLastCalledWith('login-phone');
    f.unmount();
  });

  it('刷新配置后收件方式发生变化，不能把邮箱验证码提交到之前的手机号', async () => {
    const f = mount();
    f.page.applyTenantConfig({ openCaptcha: 0, authType: 3 });
    f.flush();
    f.child.emailNumber.value = 'user@example.test';
    f.apiSendCode.mockResolvedValueOnce(ok({}));
    f.child.submitCurrentLogin();
    await settle();
    f.flush();
    f.child.verifyCode.value = '012345';
    f.page.loginPolicy.value = '';
    f.flush();
    expect(f.child.codeSent.value).toBe(true);
    expect(f.child.verifyCode.value).toBe('012345');
    expect(f.child.canSendCode.value).toBe(false);
    f.page.applyTenantConfig({ openCaptcha: 0, authType: 1 });
    f.child.submitCurrentLogin();
    expect(f.emitted.some(([name]) => name === 'code-login')).toBe(false);
    f.flush();
    expect(f.child.codeSent.value).toBe(false);
    expect(f.child.verifyCode.value).toBe('');
    f.unmount();
  });
});

describe('新版验证码登录', () => {
  it('只有发码成功才进入验证码步骤，并用原号码和验证码提交', async () => {
    const f = mount();
    f.apiTenantConfig.mockResolvedValue(ok({ ...enabled, openCaptcha: 0 }));
    f.start();
    await settle();
    const focus = vi.fn();
    f.child.codeInput.value = { focus };
    f.child.handleInputFocus('phone');
    f.apiSendCode.mockResolvedValueOnce({ code: '500', message: 'failed' });
    f.child.submitCurrentLogin();
    expect(f.child.inputDisabled.value).toBe(false);
    expect(f.child.loginButtonDisabled.value).toBe(true);
    await settle();
    expect(f.child.codeSent.value).toBe(false);
    expect(focus).not.toHaveBeenCalled();
    f.apiSendCode.mockResolvedValueOnce(ok({}));
    f.child.submitCurrentLogin();
    await settle();
    expect(f.child.codeSent.value).toBe(true);
    expect(focus).toHaveBeenCalledOnce();
    f.child.verifyCode.value = '123456';
    f.child.submitCurrentLogin();
    expect(f.emitted).toContainEqual(['code-login', '13000000000', '123456']);
    f.unmount();
  });

  it.each(['改号', '退出页面', '切后台'])('发码期间%s，成功回包不再抢焦点', async reason => {
    const f = mount();
    f.apiTenantConfig.mockResolvedValue(ok({ ...enabled, openCaptcha: 0 }));
    f.start();
    await settle();
    const focus = vi.fn();
    f.child.codeInput.value = { focus };
    f.apiSendCode.mockResolvedValueOnce(ok({}));
    f.child.submitCurrentLogin();
    expect(f.apiSendCode).toHaveBeenCalledOnce();
    if (reason === '改号') f.child.phoneNumber.value = '13000000001';
    if (reason === '退出页面') f.unmount();
    if (reason === '切后台') f.isAppInBackground.mockReturnValue(true);
    await settle();
    expect(focus).not.toHaveBeenCalled();
    if (reason !== '切后台') expect(f.child.codeSent.value).toBe(false);
    if (reason !== '退出页面') f.unmount();
  });

  it('重发需要协议，切换登录方式或修改号码会清空验证码步骤', async () => {
    const f = mount();
    f.apiTenantConfig.mockResolvedValue(ok({ ...enabled, openCaptcha: 0 }));
    f.start();
    await settle();
    f.child.agreeTerms.value = false;
    f.child.handleGetCode();
    expect(f.apiSendCode).not.toHaveBeenCalled();
    f.child.agreeTerms.value = true;
    f.apiSendCode.mockResolvedValue(ok({}));
    f.child.submitCurrentLogin();
    await settle();
    f.child.verifyCode.value = '123456';
    f.child.toggleLoginType();
    expect(f.child.codeSent.value).toBe(false);
    expect(f.child.verifyCode.value).toBe('');
    f.child.toggleLoginType();
    f.child.changeVerificationTarget();
    expect(f.child.codeSent.value).toBe(false);
    f.unmount();
  });

  it('按钮随输入切换状态，倒计时内可回到已发码步骤', async () => {
    const f = mount();
    f.apiTenantConfig.mockResolvedValue(ok({ ...enabled, openCaptcha: 0 }));
    f.start();
    await settle();
    expect(f.child.loginButtonReady.value).toBe(true);
    f.child.agreeTerms.value = false;
    expect(f.child.loginButtonReady.value).toBe(true);
    f.child.agreeTerms.value = true;
    f.apiSendCode.mockResolvedValue(ok({}));
    f.child.submitCurrentLogin();
    await settle();
    expect(f.child.loginButtonReady.value).toBe(false);
    f.child.changeVerificationTarget();
    expect(f.child.loginButtonReady.value).toBe(true);
    f.child.submitCurrentLogin();
    expect(f.child.codeSent.value).toBe(true);
    expect(f.apiSendCode).toHaveBeenCalledTimes(1);
    f.unmount();
  });

  it('图形验证码换图后撤销高亮，已收到的短信仍可直接登录', async () => {
    const f = mount();
    f.apiTenantConfig.mockResolvedValue(ok({ openCaptcha: 0, openImageCaptcha: 1, authType: 1 }));
    f.start();
    await settle();
    const form = f.child;
    form.handleImageCaptchaChange('first', '');
    expect(form.loginButtonReady.value).toBe(false);
    form.handleImageCaptchaChange('first', 'Ab12');
    expect(form.loginButtonReady.value).toBe(true);
    form.handleImageCaptchaChange('', '');
    expect(form.loginButtonReady.value).toBe(false);
    form.handleGetCode();
    expect(f.apiSendCode).not.toHaveBeenCalled();

    form.handleImageCaptchaChange('second', 'Xy34');
    const focus = vi.fn(() => form.handleInputFocus('code'));
    form.codeInput.value = { focus };
    form.handleInputFocus('image');
    f.apiSendCode.mockResolvedValueOnce(ok({}));
    form.submitCurrentLogin();
    await settle();
    expect(focus).toHaveBeenCalledOnce();
    form.handleInputBlur('image');
    expect(f.page.loginActiveField.value).toBe('code');
    form.changeVerificationTarget();
    expect(form.loginButtonReady.value).toBe(true);
    form.submitCurrentLogin();
    form.codeCountdown.value = 0;
    form.verifyCode.value = '123456';
    expect(form.canSendCode.value).toBe(false);
    expect(form.loginButtonReady.value).toBe(true);
    form.submitCurrentLogin();
    expect(f.emitted).toContainEqual(['code-login', '13000000000', '123456']);
    expect(f.apiSendCode).toHaveBeenCalledOnce();
    f.unmount();
  });

  it('账号密码填完后还需填写当前图片的验证码才高亮', async () => {
    const f = mount();
    f.apiTenantConfig.mockResolvedValue(ok({ openCaptcha: 0, openImageCaptcha: 1, authType: 1 }));
    f.start();
    await settle();
    f.child.toggleLoginType();
    f.child.account.value = 'test';
    f.child.password.value = 'fixture';
    expect(f.child.loginButtonReady.value).toBe(false);
    f.child.handleImageCaptchaChange('current', 'Ab12');
    expect(f.child.loginButtonReady.value).toBe(true);
    f.child.handleImageCaptchaChange('current', '');
    expect(f.child.loginButtonReady.value).toBe(false);
    f.unmount();
  });

  it('发码期间号码变更时不把旧请求结果用于新号码', async () => {
    const f = mount();
    f.apiTenantConfig.mockResolvedValue(ok({ ...enabled, openCaptcha: 0 }));
    f.start();
    await settle();
    let complete!: (value: unknown) => void;
    f.apiSendCode.mockReturnValue(new Promise(resolve => { complete = resolve; }));
    f.child.submitCurrentLogin();
    f.child.phoneNumber.value = '13100000000';
    complete(ok({}));
    await settle();
    expect(f.child.codeSent.value).toBe(false);
    f.unmount();
  });
});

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

describe('首次配置状态提示', () => {
  it('首次和慢加载均不显示重试区域，成功后仍不显示', async () => {
    const f = mount();
    let complete!: (value: object) => void;
    f.apiTenantConfig.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    expect(f.child.showConfigStatus.value).toBe(false);
    expect(f.child.canSendCode.value).toBe(false);
    f.start();
    expect(f.child.showConfigStatus.value).toBe(false);
    expect(f.child.canSendCode.value).toBe(false);
    complete(ok(enabled));
    await settle();
    f.flush();
    expect(f.child.showConfigStatus.value).toBe(false);
    expect(f.child.canSendCode.value).toBe(true);
    expect(f.apiSendCode).not.toHaveBeenCalled();
    f.unmount();
  });

  it.each(['offline', 'invalid'])('确实失败后显示重试，自动恢复后消失 %s', async mode => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const f = mount();
      if (mode === 'offline') f.apiTenantConfig.mockRejectedValueOnce(new Error('offline'));
      else f.apiTenantConfig.mockResolvedValueOnce(ok({}));
      f.apiTenantConfig.mockResolvedValueOnce(ok(enabled));
      f.start();
      await settle();
      expect(f.child.showConfigStatus.value).toBe(true);
      expect(f.child.canSendCode.value).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      f.flush();
      expect(f.child.showConfigStatus.value).toBe(false);
      expect(f.child.canSendCode.value).toBe(true);
      expect(f.apiSendCode).not.toHaveBeenCalled();
      f.unmount();
    } finally { vi.useRealTimers(); }
  });
});

describe('首次加载时登录按钮状态', () => {
  it('配置加载和恢复时禁用状态同步，原生按钮获得新实例', async () => {
    const f = mount();
    let complete!: (value: object) => void;
    f.apiTenantConfig.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    f.start();
    f.child.handleLoginTypeChange('password', 0);
    expect(f.child.loginButtonDisabled.value).toBe(true);
    const loadingKey = f.child.loginButtonRenderKey.value;
    f.child.account.value = 'test';
    f.child.password.value = 'example';
    f.child.submitCurrentLogin();
    expect(f.apiLogin).not.toHaveBeenCalled();
    complete(ok(enabled));
    await settle();
    f.flush();
    expect(f.child.loginButtonDisabled.value).toBe(false);
    expect(f.child.loginButtonRenderKey.value).not.toBe(loadingKey);
    f.unmount();
  });
});

describe('NW-049 登录页停留后复查', () => {
  const initial = { openCaptcha: 0, authType: 1, openImageCaptcha: 0 };
  async function start(config: object = initial) {
    const f = mount();
    f.apiTenantConfig.mockResolvedValue(ok(config));
    f.start();
    await settle();
    f.flush();
    return f;
  }

  it.each(['first', 'resend', 'password'])('%s 过期后复查一次，新开启的图片与滑块都通过才提交', async mode => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const f = await start();
      if (mode === 'resend') {
        f.apiSendCode.mockResolvedValueOnce(ok({}));
        f.child.handleGetCode();
        await settle();
        expect(f.child.codeCountdown.value).toBe(60);
        f.apiSendCode.mockClear();
      }
      if (mode === 'password') {
        f.child.handleLoginTypeChange('password', 0);
        f.child.account.value = 'test';
        f.child.password.value = 'fixture';
        f.apiLogin.mockResolvedValue({ code: '0001' });
        f.flush();
      }
      const submit = mode === 'password' ? f.child.submitCurrentLogin : f.child.handleGetCode;
      const request = mode === 'password' ? f.apiLogin : f.apiSendCode;
      f.apiTenantConfig.mockResolvedValue(ok({ ...enabled, openImageCaptcha: 1 }));
      await vi.advanceTimersByTimeAsync(60000);
      submit();
      submit();
      await settle();
      f.flush();
      expect(f.apiTenantConfig).toHaveBeenCalledTimes(2);
      expect(f.child.needImageCaptcha.value).toBe(true);
      expect(f.child.showAppCaptcha.value).toBe(false);
      expect(request).not.toHaveBeenCalled();
      f.child.handleImageCaptchaChange('new-id', 'answer');
      submit();
      expect(f.child.showAppCaptcha.value).toBe(true);
      f.post('fresh');
      f.post('fresh');
      expect(request).toHaveBeenCalledOnce();
      expect(request.mock.calls[0][0]).toMatchObject({
        captchaId: 'new-id', captchaCode: 'answer', captchaVerifyParam: 'fresh',
      });
      await settle();
      f.unmount();
    } finally { vi.useRealTimers(); }
  });

  it('图片按加载时间过期，输入不续期，复查不作废刚换的新图', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const f = await start({ ...initial, openImageCaptcha: 1 });
      f.child.handleImageCaptchaChange('old', '');
      vi.advanceTimersByTime(61000);
      f.child.handleImageCaptchaChange('old', 'answer');
      f.child.handleGetCode();
      await settle();
      f.flush();
      expect(f.apiSendCode).not.toHaveBeenCalled();
      vi.advanceTimersByTime(61000);
      f.child.handleImageCaptchaChange('new', 'answer');
      f.child.handleGetCode();
      await settle();
      f.flush();
      expect(f.apiSendCode).toHaveBeenCalledOnce();
      expect(f.apiSendCode.mock.calls[0][0].captchaId).toBe('new');
      f.unmount();
    } finally { vi.useRealTimers(); }
  });

  it('复查期间更换号码会取消旧点击，新号码仍需用户确认', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const f = await start();
      vi.advanceTimersByTime(60000);
      f.child.handleGetCode();
      f.child.phoneNumber.value = '13100000000';
      await settle();
      f.flush();
      expect(f.apiSendCode).not.toHaveBeenCalled();
      f.child.handleGetCode();
      expect(f.apiSendCode.mock.calls[0][0].phone).toBe('13100000000');
      f.unmount();
    } finally { vi.useRealTimers(); }
  });

  it('刷新失败不沿用旧策略，自动恢复后需重新点击', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const f = await start();
      vi.advanceTimersByTime(60000);
      f.apiTenantConfig.mockRejectedValueOnce(new Error('offline'));
      f.child.handleGetCode();
      await settle();
      f.flush();
      expect(f.child.canSendCode.value).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      f.flush();
      expect(f.child.canSendCode.value).toBe(true);
      expect(f.apiSendCode).not.toHaveBeenCalled();
      f.child.handleGetCode();
      expect(f.apiSendCode).toHaveBeenCalledOnce();
      f.unmount();
    } finally { vi.useRealTimers(); }
  });

  it.each(['same', 'changed'])('滑块上停留超时，只有复查策略未变才使用本轮回调 %s', async mode => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const f = await start(enabled);
      f.child.handleGetCode();
      vi.advanceTimersByTime(61000);
      if (mode === 'changed') f.apiTenantConfig.mockResolvedValue(ok({ ...enabled, captchaSceneId: 'new' }));
      f.post('verified');
      f.flush();
      expect(f.apiSendCode).not.toHaveBeenCalled();
      await settle();
      f.flush();
      expect(f.apiTenantConfig).toHaveBeenCalledTimes(2);
      expect(f.apiSendCode).toHaveBeenCalledTimes(mode === 'same' ? 1 : 0);
      expect(vi.getTimerCount()).toBe(0);
      f.unmount();
    } finally { vi.useRealTimers(); }
  });
});

describe('短信码登录回包', () => {
  it('业务失败有提示，缺少登录数据不锁住表单', async () => {
    const f = mount();
    f.apiLoginCode.mockResolvedValueOnce({ code: '0001', message: '验证码错误' })
      .mockResolvedValueOnce({ code: '0000', data: null });
    await f.page.handleInlineCodeLogin('13000000000', '111111');
    expect(f.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '验证码错误' }));
    await f.page.handleInlineCodeLogin('13000000000', '222222');
    expect(f.apiLoginCode).toHaveBeenCalledTimes(2);
    expect(f.page.inlineCodeLoginLoading.value).toBe(false);
    expect(f.saveAccessToken).not.toHaveBeenCalled();
    expect(f.apiTenantConfig).not.toHaveBeenCalled();
  });

  it.each(['pending', 'redirect'])('离开登录页后不处理迟到的登录结果或跳转 %s', async phase => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const f = mount();
      f.apiLoginCode.mockResolvedValue(ok({ token: 'fixture' }));
      const login = f.page.handleInlineCodeLogin('13000000000', '111111');
      if (phase === 'redirect') await login;
      f.unmount();
      await login;
      await vi.advanceTimersByTimeAsync(1000);
      expect(f.saveAccessToken).toHaveBeenCalledTimes(phase === 'pending' ? 0 : 1);
      expect(f.redirectTo).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});
