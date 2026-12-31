import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';

function platformSource(source: string, platforms = ['APP', 'APP-ANDROID']) {
  const active = [true];
  return source.split('\n').filter(line => {
    const directive = line.match(/^\s*\/\/ #(ifdef|ifndef) (.+)$/);
    if (directive) {
      const matches = directive[2].split('||').some(p => platforms.includes(p.trim()));
      active.push(active[active.length - 1] && (directive[1] === 'ifdef' ? matches : !matches));
      return false;
    }
    if (/^\s*\/\/ #endif/.test(line)) { active.pop(); return false; }
    return active[active.length - 1];
  }).join('\n');
}
function evaluate(source: string, names: string[], context: object, platforms?: string[]) {
  source = platformSource(source, platforms)
    .replace(/^\s*import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, '')
    .replace(/^export /gm, '');
  return runInNewContext(transformSync(source + `\n({ ${names.join(',')} });`, { loader: 'ts' }).code, context);
}
function setup(consent = true, initialToken = '', platforms?: string[]) {
  let accepted = consent;
  let pages = [{ route: 'pages/tab-shell/tab-shell' }];
  const ticks: (() => void)[] = [];
  let nextTimer = 0;
  const timers = new Map<number, () => void>();
  const storage: Record<string, unknown> = { token: initialToken };
  const context: any = {
    setTimeout: (task: () => void) => { timers.set(++nextTimer, task); return nextTimer; },
    clearTimeout: (id: number) => timers.delete(id),
    ref: (value: unknown) => ({ value }),
    provide: vi.fn(), MESSAGE_SHELL_OWNER: 'nuwaxMessageShellOwner', recordMessageNavigation: vi.fn(),
    ACCESS_TOKEN: 'token', hasAppPrivacyConsent: () => accepted,
    nextTick: (callback: () => void) => ticks.push(callback),
    watch: (source: () => any, callback: (value: any) => void, options?: { immediate?: boolean }) => {
      if (options != null && options.immediate == true) callback(source());
    },
    CUSTOM_TAB_BAR_ENABLED: true, closeAllPopups: vi.fn(), trackDiagnostic: vi.fn(),
    TENANT_CONFIG_INFO: 'TENANT_CONFIG_INFO',
    getCurrentPages: () => pages.slice(),
    eventBus: { on: vi.fn(), off: vi.fn() },
    IM_SESSION_READY: 'im_session_ready',
    prefetchLoginGuideStep: vi.fn(),
    consumePendingIncomingShare: vi.fn(async () => false),
    hasPendingIncomingShare: vi.fn(() => false),
    isIncomingShareOpening: vi.fn(() => false),
    uni: {
      getStorageSync: (name: string) => storage[name], reLaunch: vi.fn(), navigateBack: vi.fn(), switchTab: vi.fn(),
      navigateTo: vi.fn(),
      setStorageSync: (name: string, value: unknown) => { storage[name] = value; },
      removeStorageSync: (name: string) => { delete storage[name]; },
    },
  };
  Object.assign(context, evaluate(readFileSync('utils/profileSetupGate.uts', 'utf8'), [
    'markLoginCheckPending', 'peekLoginCheckPending', 'clearLoginCheckPending',
    'saveLoginGuideResumeUrl', 'peekLoginGuideResumeUrl',
  ], context, platforms));
  context.isAppInBackground = () => false;
  context.LOGIN_GUIDE_FAILED = -1;
  context.LOGIN_GUIDE_NONE = 0;
  context.resolveLoginGuideStep = vi.fn(() => Promise.resolve(0));
  context.loginGuideUrlForStep = (step: number) =>
    step == 1 ? '/pages/login-guide/login-guide?step=1&assistant=0' : '';
  Object.assign(context, evaluate(readFileSync('utils/appEntryState.uts', 'utf8'), [
    'appEntryStage', 'appEntryLoginReturn', 'attachAppEntry', 'detachAppEntry',
    ...(platforms == null || platforms.includes('APP-ANDROID')
      ? ['hasAppEntryOwner', 'resumeAppEntry', 'isReplacedAppEntry', 'hasDuplicateAppRoots', 'claimAppRootRepair'] : []),
    'resolveAppEntryStage', 'activateAppEntryMain', 'hasAppEntryToken',
    'isAppEntryLogin', 'showAppEntryLogin', 'takeAppEntryColdStart', 'markAppEntryReady', 'isAppEntryMainReady',
  ], context, platforms));
  // 底栏版本在模块加载时读租户配置缓存（applyCachedMainTabEdition），缓存读取用真实实现。
  Object.assign(context, evaluate(readFileSync('utils/workCommercial.uts', 'utf8'), ['readCachedWorkCommercialEdition'], context, platforms));
  Object.assign(context, evaluate(readFileSync('utils/mainTabNavigation.uts', 'utf8'), [
    'MAIN_TAB_PATHS', 'isMainTabPath', 'mainTabPathOnly', 'selectMainTab', 'selectMainTabPath',
    'switchMainTab', 'resolveMainTabPagePath', 'mainTabActivePath',
  ], context, platforms));
  context.getCurrentPageFullPath = () => context.resolveMainTabPagePath(pages[pages.length - 1].route);
  context.mobileLoginDestination = (url: string, back: string) => url.includes('?redirect=')
    ? url : `${url}?redirect=${encodeURIComponent(back || '/pages/message/message')}`;
  // 登录链路诊断的事件名与记录函数用真实实现，最底层的 trackDiagnostic 是上面的桩。
  Object.assign(context, evaluate(readFileSync('utils/diagnostics/authTrace.uts', 'utf8'), [
    'AUTH_TRACE_LOGIN_REDIRECT', 'AUTH_TRACE_LOGIN_REDIRECT_SKIPPED', 'trackAuthLifecycle',
  ], context, platforms));
  Object.assign(context, evaluate(readFileSync('utils/authNavigation.uts', 'utf8'), [
    'redirectToLoginOnce', 'isOnLoginPage',
  ], context, platforms));
  return {
    api: context,
    setToken: (value: string) => { storage.token = value; },
    consent: () => { accepted = true; },
    setRoutes: (value: string[]) => {
      pages = value.map((route, i) => pages[i]?.route === route ? pages[i] : { route });
    },
    setPages: (value: { route: string }[]) => { pages = value; },
    flush: () => {
      const pending = [...timers.values()];
      timers.clear();
      pending.forEach(task => task());
    },
    settle: () => { while (ticks.length > 0) ticks.shift()!(); },
  };
}

describe('固定根页面的鉴权门禁与导航', () => {
  it.each(['', 'saved-token'])('未授权时即使 Token=%s，也不挂载登录/主界面', token => {
    const { api } = setup(false, token);
    api.attachAppEntry();
    expect(api.appEntryStage.value).toBe('privacy');
    api.activateAppEntryMain();
    expect(api.appEntryStage.value).toBe('privacy');
    expect(api.showAppEntryLogin('/pages/message/message')).toBe(false);
  });
  it.each(['APP-IOS', 'APP-HARMONY'])('%s 继续由原有生命周期卸载根页', platform => {
    const { api } = setup(true, 'token', ['APP', platform]);
    const retire = vi.fn();
    const old = api.attachAppEntry(retire);
    const current = api.attachAppEntry();
    api.markAppEntryReady(current);
    api.detachAppEntry(old);
    expect(retire).not.toHaveBeenCalled();
    expect(api.isAppEntryMainReady()).toBe(true);
  });
  it('根页面附着时只有缺少本地登录态才记录进入登录页的诊断', () => {
    const anonymous = setup(true, '');
    anonymous.api.attachAppEntry();
    expect(anonymous.api.trackDiagnostic).toHaveBeenCalledExactlyOnceWith('auth.entry.no_local_session');
    const signedIn = setup(true, 'saved-token');
    signedIn.api.attachAppEntry();
    expect(signedIn.api.trackDiagnostic).not.toHaveBeenCalled();
  });
  it('根页面上的过期登录态原位回登录，并发 401 不覆盖扫码回跳', () => {
    const f = setup(true, 'expired'); const { api } = f;
    api.attachAppEntry(); f.setToken('');
    expect(api.redirectToLoginOnce('/subpackages/pages/login/login', '/pages/mine/mine')).toBe(true);
    expect(api.appEntryStage.value).toBe('login');
    expect(api.isOnLoginPage()).toBe(true);
    const qr = '/subpackages/pages/qr-login/qr-login?sceneId=a&origin=https%3A%2F%2Fagent.nuwax.com';
    expect(api.showAppEntryLogin(qr)).toBe(true);
    expect(api.redirectToLoginOnce('/subpackages/pages/login/login', '/pages/message/message')).toBe(false);
    expect(api.appEntryLoginReturn.value).toBe(qr);
    expect(api.uni.reLaunch).not.toHaveBeenCalled();
  });
});

describe('根页面冷启动生命周期', () => {
  function root(consent: boolean, token: string, f = setup(consent, token)) {
    const { api } = f;
    const hooks: Record<string, (...args: any[]) => any> = {};
    const callbacks: ((accepted: boolean) => void)[] = [];
    for (const name of ['onLoad', 'onShow', 'onHide', 'onReady', 'onUnload', 'onBackPress', 'onResize']) {
      api[name] = (callback: (...args: any[]) => any) => { hooks[name] = callback; };
    }
    api.prepareAppPrivacyConsent = (done: (accepted: boolean) => void) => callbacks.push(done);
    api.routeIncomingQrLogin = vi.fn(() => false);
    api.syncImNoticeRouteVisibility = vi.fn();
    api.scheduleImPushAfterLogin = vi.fn();
    api.schedulePushBackgroundGuideAfterLogin = vi.fn();
    const shell = readFileSync('pages/tab-shell/tab-shell.uvue', 'utf8').split('<script setup lang="uts">')[1].split('</script>')[0];
    const { page } = evaluate(`var page = (() => {
${shell}
return { acceptPrivacy, pageVisible, entryActive, entryOwner }; })();`, ['page'], api);
    return { ...f, hooks, callbacks, page };
  }
  const shell = 'pages/tab-shell/tab-shell';
  function replace() {
    const old = root(true, 'token');
    old.hooks.onLoad({}); old.hooks.onShow(); old.hooks.onReady();
    old.setRoutes([shell, shell]);
    const current = root(true, 'token', old);
    current.hooks.onLoad({});
    return { old, current, api: current.api };
  }
  it('重建先停旧页，再挂新主界面，迟到的旧回调不能覆盖新页显隐或触发导航', () => {
    const { old, current, api } = replace();
    expect(old.page.entryActive.value).toBe(false);
    expect(current.page.entryActive.value).toBe(false);
    expect(api.isReplacedAppEntry(old.page.entryOwner)).toBe(true);
    current.hooks.onShow(); current.hooks.onReady();
    old.hooks.onHide(); old.hooks.onReady(); old.hooks.onUnload(); old.callbacks[0](true);
    expect(current.page.entryActive.value).toBe(true);
    expect(current.page.pageVisible.value).toBe(true);
    expect(api.isAppEntryMainReady()).toBe(true);
    current.hooks.onHide(); old.hooks.onShow();
    expect(current.page.pageVisible.value).toBe(false);
    expect(api.eventBus.off).toHaveBeenCalledTimes(1);
    current.setRoutes([shell]); current.hooks.onShow(); current.flush();
    expect(api.uni.reLaunch).not.toHaveBeenCalled();
  });
  it('等待收尾时按返回，只有唯一留下的旧根页能恢复接管，序号不会被复用', () => {
    const { old, current, api } = replace();
    current.hooks.onShow(); current.hooks.onReady();
    old.hooks.onShow();
    expect(old.page.entryActive.value).toBe(false);
    current.hooks.onUnload(); current.setRoutes([shell]);
    old.hooks.onShow(); current.flush();
    expect(old.page.entryActive.value).toBe(true);
    expect(api.isAppEntryMainReady()).toBe(true);
    expect(api.uni.reLaunch).not.toHaveBeenCalled();
    expect(api.attachAppEntry()).toBeGreaterThan(current.page.entryOwner);
    expect(old.page.entryActive.value).toBe(false);
  });
  it('三星连续返回时原首页先显示，两个替换页迟到的卸载不能让首页失活', () => {
    const { old, current, api } = replace();
    current.hooks.onShow(); current.hooks.onReady();
    const [original] = api.getCurrentPages();
    current.setPages([original]);
    old.hooks.onShow();
    expect(old.page.entryActive.value).toBe(true);
    expect(current.page.entryActive.value).toBe(false);
    old.hooks.onHide();
    current.setPages([original, { route: shell }]);
    const next = root(true, 'token', current);
    next.hooks.onLoad({});
    next.setPages([original]);
    old.hooks.onShow();
    current.hooks.onUnload(); next.hooks.onReady(); next.hooks.onUnload();
    old.flush();
    expect(old.page.entryActive.value).toBe(true);
    expect(old.page.pageVisible.value).toBe(true);
    expect(api.isAppEntryMainReady()).toBe(true);
    expect(api.uni.reLaunch).not.toHaveBeenCalled();
  });
  it('新首页已成为唯一页面时，旧首页的迟到显示不能抢回同一路由', () => {
    const { old, current, api } = replace();
    current.hooks.onShow(); current.hooks.onReady();
    current.setPages([api.getCurrentPages()[1]]);
    old.hooks.onShow(); old.hooks.onUnload();
    expect(old.page.entryActive.value).toBe(false);
    expect(current.page.entryActive.value).toBe(true);
    expect(current.page.pageVisible.value).toBe(true);
    expect(api.isAppEntryMainReady()).toBe(true);
  });
  it('替换页提前就绪时等到显示再挂载消息列表和预热聊天', () => {
    const { current } = replace();
    current.hooks.onReady();
    expect(current.page.entryActive.value).toBe(false);
    current.hooks.onShow();
    expect(current.page.entryActive.value).toBe(true);
  });
  it.each(['已关闭旧页', '聊天打开', '退后台', '收到分享', '切到登录', '新页隐藏', '又一次重建'])('等待清理时%s，保留已有页面', change => {
    const { current, api } = replace();
    current.hooks.onReady(); current.hooks.onShow();
    if (change === '已关闭旧页') current.setRoutes([shell]);
    if (change === '聊天打开') current.setRoutes([shell, shell, 'pages/message/chat']);
    if (change === '退后台') api.isAppInBackground = () => true;
    if (change === '收到分享') api.hasPendingIncomingShare.mockReturnValue(true);
    if (change === '切到登录') api.showAppEntryLogin('');
    if (change === '新页隐藏') current.hooks.onHide();
    if (change === '又一次重建') api.attachAppEntry();
    current.flush();
    expect(api.uni.reLaunch).not.toHaveBeenCalled();
  });
  it('仅残留的纯主页面栈可恢复一次，直到单页重新稳定，夹有聊天时不清栈', () => {
    const { current, api } = replace();
    current.setRoutes([shell, 'pages/message/chat', shell]);
    current.hooks.onShow(); current.hooks.onReady(); current.flush();
    expect(api.uni.reLaunch).not.toHaveBeenCalled();
    current.setRoutes([shell, '/' + shell]);
    current.hooks.onShow(); current.flush();
    expect(api.uni.reLaunch).toHaveBeenCalledExactlyOnceWith({ url: '/' + shell });
    const next = root(true, 'token', current);
    next.hooks.onShow(); next.hooks.onReady(); next.flush();
    expect(api.uni.reLaunch).toHaveBeenCalledTimes(1);
    next.setRoutes([shell]); next.hooks.onShow();
    next.setRoutes([shell, shell]); next.hooks.onShow(); next.flush();
    expect(api.uni.reLaunch).toHaveBeenCalledTimes(2);
  });
  it('推送只在当前根页实际就绪且已经进入主界面时放行', () => {
    const f = root(true, 'token');
    f.hooks.onLoad({}); f.hooks.onShow();
    expect(f.api.isAppEntryMainReady()).toBe(false);
    f.hooks.onReady();
    expect(f.api.isAppEntryMainReady()).toBe(true);
    f.api.showAppEntryLogin('');
    expect(f.api.isAppEntryMainReady()).toBe(false);
    const next = f.api.attachAppEntry();
    f.hooks.onReady();
    expect(f.api.isAppEntryMainReady()).toBe(false);
    f.api.markAppEntryReady(next);
    f.hooks.onUnload();
    const owner = f.api.provide.mock.calls[0][1];
    expect(owner).not.toBe(next);
    expect(f.api.recordMessageNavigation.mock.calls).toEqual([['load', owner], ['show', owner], ['unload', owner]]);
    expect(f.api.isAppEntryMainReady()).toBe(true);
    f.api.detachAppEntry(next);
    expect(f.api.isAppEntryMainReady()).toBe(false);
  });
  it.each(['', 'saved-token'])('普通冷启动 Token=%s 不进行跨页面跳转，首屏不等接口', token => {
    const f = root(true, token);
    f.hooks.onLoad({}); f.hooks.onShow(); f.hooks.onReady(); f.settle();
    expect(f.api.appEntryStage.value).toBe(token ? 'main' : 'login');
    expect(f.api.routeIncomingQrLogin).toHaveBeenCalledWith(token.length > 0, '', true);
    expect(f.api.uni.reLaunch).not.toHaveBeenCalled();
    expect(f.api.uni.switchTab).not.toHaveBeenCalled();
    f.callbacks[0](true); f.settle();
    expect(f.api.routeIncomingQrLogin).toHaveBeenCalledOnce();
  });
  it('首次隐私同意前不读启动链接、不注册推送，同意后在本页面显示登录', () => {
    const f = root(false, '');
    f.hooks.onLoad({}); f.hooks.onReady(); f.settle();
    expect(f.api.routeIncomingQrLogin).not.toHaveBeenCalled();
    expect(f.api.scheduleImPushAfterLogin).not.toHaveBeenCalled();
    f.consent(); f.page.acceptPrivacy(); f.settle();
    expect(f.api.appEntryStage.value).toBe('login');
    expect(f.api.routeIncomingQrLogin).toHaveBeenCalledOnce();
    expect(f.api.uni.reLaunch).not.toHaveBeenCalled();
  });
  it('卸载后忽略晚到的隐私准备回调，页面显隐传给内容', () => {
    const f = root(false, 'token');
    f.hooks.onLoad({}); f.hooks.onShow();
    expect(f.page.pageVisible.value).toBe(true);
    f.hooks.onHide(); expect(f.page.pageVisible.value).toBe(false);
    f.hooks.onUnload(); f.consent(); f.callbacks[0](true); f.settle();
    expect(f.api.appEntryStage.value).toBe('privacy');
    expect(f.api.scheduleImPushAfterLogin).not.toHaveBeenCalled();
  });
  it('登录成功广播会话就绪时预取引导判定，不遮挡首页', () => {
    const f = root(true, '');
    f.hooks.onLoad({}); f.hooks.onShow(); f.hooks.onReady(); f.settle();
    const onReady = f.api.eventBus.on.mock.calls.find((call: any[]) => call[0] == 'im_session_ready');
    expect(onReady).toBeTruthy();
    expect(f.page.pageVisible.value).toBe(true);
    onReady![1]({});
    expect(f.api.prefetchLoginGuideStep).toHaveBeenCalledOnce();
  });
});
