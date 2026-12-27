import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";

function compile(input: string, exports: string[], ios = false) {
  // Windows 检出多为 CRLF：剥 import / 条件编译块的正则须容忍 \r，否则 import 残留进 runInNewContext 报 ESM 语法错
  let source = input.replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, "");
  if (ios) source = source.replace(/\s*\/\/ #ifndef APP-IOS\r?\n[\s\S]*?\/\/ #endif/g, "");
  return transformSync(`${source}\n({ ${exports.join(",")} });`, { loader: "ts" }).code;
}

function navigation(custom = true, routes = ["pages/tab-shell/tab-shell"], ios = false, tenantConfig = "") {
  const nextTicks: (() => void)[] = [];
  const success = (options: any) => options.success?.({ errMsg: "navigate:ok" });
  const storage: Record<string, unknown> = { TENANT_CONFIG_INFO: tenantConfig };
  const context = {
    CUSTOM_TAB_BAR_ENABLED: custom,
    ref: <T>(value: T) => ({ value }),
    nextTick: (callback: () => void) => nextTicks.push(callback),
    closeAllPopups: vi.fn(),
    activateAppEntryMain: vi.fn(), recordMessageNavigation: vi.fn(),
    isAppEntryLogin: () => false,
    getCurrentPages: () => routes.map(route => ({ route })),
    TENANT_CONFIG_INFO: "TENANT_CONFIG_INFO",
    uni: { switchTab: vi.fn(), navigateBack: vi.fn(success), reLaunch: vi.fn(success), getStorageSync: (name: string) => storage[name] },
  };
  // 底栏版本在模块加载时读租户配置缓存（applyCachedMainTabEdition），缓存读取用真实实现。
  Object.assign(context, runInNewContext(compile(readFileSync("utils/workCommercial.uts", "utf8"), ["readCachedWorkCommercialEdition"]), context));
  const api = runInNewContext(compile(readFileSync("utils/mainTabNavigation.uts", "utf8"), [
    "MAIN_TAB_PATHS", "PERSONAL_MAIN_TAB_PATHS", "mainTabEdition", "mainTabActivePath", "mainTabPageVisible",
    "mainTabShellVisible", "recoverMainTabShellVisibility",
    "visibleMainTabPaths", "isMainTabPath", "switchMainTab", "resolveMainTabPagePath",
  ], ios), context);
  return { ...context, ...api, settle: () => nextTicks.splice(0).forEach(callback => callback()) };
}

describe("常驻主界面路由", () => {
  it("主容器显隐卡在隐藏时可由真实触摸恢复", () => {
    const page = navigation();
    expect(page.mainTabShellVisible.value).toBe(false);
    page.recoverMainTabShellVisibility();
    expect(page.mainTabShellVisible.value).toBe(true);
    expect(page.mainTabPageVisible.value).toBe(true);
  });

  it("切 Tab 只修改内容，保留容器；成功回调在响应式更新后执行", () => {
    const page = navigation();
    const success = vi.fn(); const complete = vi.fn();
    page.switchMainTab({ url: "/pages/union-record/union-record", success, complete });
    expect(page.mainTabActivePath.value).toBe("/pages/union-record/union-record");
    expect(page.uni.switchTab).not.toHaveBeenCalled();
    expect(page.uni.reLaunch).not.toHaveBeenCalled();
    expect(page.uni.navigateBack).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    page.settle();
    expect(success).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ errMsg: "switchTab:ok" }));
    expect(page.resolveMainTabPagePath("pages/tab-shell/tab-shell")).toBe("/pages/union-record/union-record");
  });

  it("登录落地或旧链接直达时才创建容器，并传入目标 Tab", () => {
    const page = navigation(true, ["subpackages/pages/login/login"]);
    page.switchMainTab({ url: "/pages/mine/mine" });
    expect(page.uni.reLaunch).toHaveBeenCalledWith(expect.objectContaining({ url: "/pages/tab-shell/tab-shell?tab=/pages/mine/mine" }));
    expect(page.recordMessageNavigation).toHaveBeenCalledWith("relaunch");
    expect(page.uni.switchTab).not.toHaveBeenCalled();
  });

});

describe("商业版 / 个人版底栏", () => {
  it("缓存判定为个人版时，模块加载即用个人版底栏；消息等溢出页仍在常驻容器里切换", () => {
    const page = navigation(true, ["pages/tab-shell/tab-shell"], false, "{\"workCommercialEdition\":false}");
    expect(page.mainTabEdition.value).toBe("personal");
    expect(page.visibleMainTabPaths()).toEqual([...page.PERSONAL_MAIN_TAB_PATHS]);
    expect(page.mainTabActivePath.value).toBe("/pages/index/index");
    expect(page.isMainTabPath("/pages/index/index")).toBe(true);
    expect(page.isMainTabPath("/pages/app-dev/app-dev")).toBe(true);
    page.switchMainTab({ url: "/pages/message/message" });
    expect(page.uni.switchTab).not.toHaveBeenCalled();
    expect(page.uni.reLaunch).not.toHaveBeenCalled();
    expect(page.mainTabActivePath.value).toBe("/pages/message/message");
    page.switchMainTab({ url: "/pages/message/chat?id=1" });
    expect(page.uni.switchTab).toHaveBeenCalledOnce();
    expect(page.mainTabActivePath.value).toBe("/pages/message/message");
  });

  it.each([
    ["明确为商业版", "{\"workCommercialEdition\":true}", "commercial"],
    ["缺键", "{}", "pending"],
    ["损坏", "not-json", "pending"],
  ])("缓存%s时按商业版底栏起步，个人版首页不算底栏", (_label, tenantConfig, edition) => {
    const page = navigation(true, ["pages/tab-shell/tab-shell"], false, tenantConfig);
    expect(page.mainTabEdition.value).toBe(edition);
    expect(page.mainTabActivePath.value).toBe("/pages/message/message");
    expect(page.isMainTabPath("/pages/index/index")).toBe(false);
    expect(page.isMainTabPath("/pages/mine/mine")).toBe(true);
  });
});

type Owner = { parent?: Owner; values: Map<string, unknown>; mounts: (() => void)[]; unmounts: (() => void)[] };
function lifecycle() {
  let owner: Owner;
  const watches: { getter: () => unknown; callback: (value: any, old: any) => void; last: unknown }[] = [];
  const active = { value: "/pages/message/message" }; const visible = { value: false };
  const fallbackShow = vi.fn(); const fallbackHide = vi.fn(); const fallbackUnload = vi.fn();
  const context = {
    mainTabActivePath: active, mainTabPageVisible: visible,
    CUSTOM_TAB_BAR_ENABLED: true, switchMainTab: vi.fn(), closeTopPopup: vi.fn(() => false),
    ref: <T>(value: T) => ({ value }),
    computed: (getter: () => unknown) => ({ get value() { return getter(); } }),
    provide: (key: string, value: unknown) => owner.values.set(key, value),
    inject: (key: string, fallback: unknown) => owner.parent?.values.get(key) ?? fallback,
    onMounted: (callback: () => void) => owner.mounts.push(callback),
    onUnmounted: (callback: () => void) => owner.unmounts.push(callback),
    watch: (getter: () => unknown, callback: (value: any, old: any) => void) => watches.push({ getter, callback, last: getter() }),
    onPageShow: fallbackShow, onPageHide: fallbackHide, onPageUnload: fallbackUnload,
  };
  const api = runInNewContext(compile(readFileSync("hooks/useMainTabLifecycle.uts", "utf8"), [
    "useMainTabLifecycle", "onTabPageShow", "onTabPageHide", "dispatchMainTabBack", "dispatchMainTabResize", "dispatchMainTabRetap",
  ]), context);
  return {
    ...api, active, visible, fallbackShow, fallbackHide,
    setup: (parent?: Owner): Owner => { owner = { parent, values: new Map(), mounts: [], unmounts: [] }; return owner; },
    mount: (value: Owner) => value.mounts.forEach(callback => callback()),
    unmount: (value: Owner) => value.unmounts.forEach(callback => callback()),
    flush: () => watches.forEach(watcher => {
      const next = watcher.getter();
      if (next !== watcher.last) { const old = watcher.last; watcher.last = next; watcher.callback(next, old); }
    }),
  };
}

describe("Tab 内容显隐生命周期", () => {
  it("首次初始化一次，切走保留实例，切回只触发显示刷新", () => {
    const page = lifecycle();
    const owner = page.setup();
    const hooks = page.useMainTabLifecycle("/pages/message/message");
    const load = vi.fn(); const show = vi.fn(); const hide = vi.fn(); const unload = vi.fn();
    hooks.onLoad(load); hooks.onShow(show); hooks.onHide(hide); hooks.onUnload(unload);
    page.visible.value = true; page.flush(); page.mount(owner);
    expect(load).toHaveBeenCalledTimes(1); expect(show).toHaveBeenCalledTimes(1);
    page.active.value = "/pages/union-record/union-record"; page.flush();
    expect(hide).toHaveBeenCalledTimes(1); expect(unload).not.toHaveBeenCalled();
    page.active.value = "/pages/message/message"; page.flush();
    expect(show).toHaveBeenCalledTimes(2); expect(load).toHaveBeenCalledTimes(1);
    page.unmount(owner); expect(unload).toHaveBeenCalledTimes(1);
  });

  it("详情返回或 App 前台恢复，只唤醒当前 Tab，隐藏 Tab 不跟随刷新", () => {
    const page = lifecycle();
    const messageOwner = page.setup();
    const message = page.useMainTabLifecycle("/pages/message/message");
    const messageShow = vi.fn(); message.onShow(messageShow);
    const taskOwner = page.setup();
    const task = page.useMainTabLifecycle("/pages/union-record/union-record");
    const taskShow = vi.fn(); task.onShow(taskShow);
    page.visible.value = true; page.flush(); page.mount(messageOwner); page.mount(taskOwner);
    page.active.value = "/pages/union-record/union-record"; page.flush();
    page.visible.value = false; page.flush(); page.visible.value = true; page.flush();
    expect(messageShow).toHaveBeenCalledTimes(1);
    expect(taskShow).toHaveBeenCalledTimes(2);
  });

});
