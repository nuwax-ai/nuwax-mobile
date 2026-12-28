import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";
import { loadUtsClass, utsForPlatform } from "../im/runtimeHarness";

afterEach(() => vi.useRealTimers());

it.each(["APP-IOS", "APP-ANDROID", "APP-HARMONY"])("%s 顶部安全区在窗口就绪后校正，隐藏期间不读取其它页面", platform => {
  vi.useFakeTimers();
  const win = { safeAreaInsets: { top: 0 }, statusBarHeight: 0 };
  const info = { safeAreaInsets: { top: 0 }, statusBarHeight: 0 };
  const uni = { getWindowInfo: vi.fn(() => win), getSystemInfoSync: vi.fn(() => info) };
  const source = utsForPlatform(readFileSync("utils/system.uts", "utf8"), platform);
  const start = source.indexOf("export const getStatusBarHeight");
  const code = source.slice(start, source.indexOf("\n};", start) + 3).replace("export ", "");
  const getStatusBarHeight = new Function("uni", transformSync(code, { loader: "ts" }).code + ";return getStatusBarHeight")(uni);
  let top = { value: -1 };
  let resume = () => {};
  const sync = loadUtsClass("hooks/usePageSafeAreaTop.uts", "usePageSafeAreaTop", {
    ref: (value: number) => ({ value }), getStatusBarHeight,
    provide: (_: string, height: typeof top) => { top = height; },
    watch: (_: unknown, fn: () => void) => { resume = fn; }, onUnmounted: vi.fn(),
  }, platform)();
  sync(true);
  expect(top.value).toBe(0);
  win.statusBarHeight = 20;
  info.safeAreaInsets.top = 59;
  vi.runAllTimers();
  expect(top.value).toBe(platform === "APP-IOS" ? 59 : 20);
  win.safeAreaInsets.top = 44;
  resume();
  expect(top.value).toBe(44);
  sync(false);
  win.safeAreaInsets.top = 30;
  resume();
  vi.runAllTimers();
  expect(top.value).toBe(44);
  sync(true);
  expect(top.value).toBe(30);
  win.statusBarHeight = 0;
  win.safeAreaInsets.top = 0;
  info.safeAreaInsets.top = 0;
  sync(true);
  expect(top.value).toBe(30);
  vi.runAllTimers();
  expect(top.value).toBe(0);
});

it("主窗口未就绪或部分边距无效时仍能完成首页布局", () => {
  const getWindowInfo = vi.fn().mockReturnValueOnce({ safeAreaInsets: null })
    .mockImplementationOnce(() => { throw new Error("not ready"); })
    .mockReturnValue({ safeAreaInsets: { left: -1, right: NaN, bottom: 34 } });
  const read = loadUtsClass("utils/mainTabSafeArea.uts", "readMainTabSafeArea", { uni: { getWindowInfo } }, "APP-IOS");
  expect(read()).toEqual({ left: 0, right: 0, bottom: 0 });
  expect(read()).toEqual({ left: 0, right: 0, bottom: 0 });
  expect(read()).toEqual({ left: 0, right: 0, bottom: 34 });
});
