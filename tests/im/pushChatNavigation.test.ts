import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function fixture(platform: string) {
  const state = { route: "pages/tab-shell/tab-shell", background: false, ready: true, stamp: "one" };
  let callback: (event: unknown) => void;
  const uni = {
    getStorageSync: () => "token", onPushMessage: (fn: typeof callback) => { callback = fn; },
    navigateTo: vi.fn(), redirectTo: vi.fn(),
  };
  const listen = loadUtsClass("utils/im/imPushClient.uts", "registerPushListener", {
    uni, ACCESS_TOKEN: "token", getImSessionStamp: () => state.stamp,
    getCurrentPages: () => state.route ? [{ route: state.route }] : [],
    isAppInBackground: () => state.background, isAppEntryMainReady: () => state.ready,
    trackDiagnostic: vi.fn(), console: { log: vi.fn(), error: vi.fn() },
  }, platform);
  listen();
  const click = (convId: string) => callback({
    type: "click", data: { title: "sender", payload: { payload: { convId, convType: 2, name: "群&A" } } },
  });
  return { uni, state, click };
}

it.each(["APP-IOS", "APP-ANDROID", "APP-HARMONY"])("%s 等待回前台与根页就绪，连续通知仅打开最新会话", platform => {
  const { uni, state, click } = fixture(platform);
  state.background = true;
  click("A");
  vi.advanceTimersByTime(300);
  expect(uni.navigateTo).not.toHaveBeenCalled();
  state.background = false;
  state.ready = false;
  vi.advanceTimersByTime(300);
  expect(uni.navigateTo).not.toHaveBeenCalled();
  click("B/1");
  click("B/1");
  state.ready = true;
  vi.advanceTimersByTime(600);
  expect(uni.navigateTo).toHaveBeenCalledTimes(1);
  expect(uni.navigateTo.mock.calls[0][0].url).toBe(
    "/pages/message/chat?convId=B%2F1&convType=2&name=" + encodeURIComponent("群&A"));
  click("C");
  vi.advanceTimersByTime(300);
  expect(uni.navigateTo).toHaveBeenCalledTimes(1);
  state.route = "pages/message/chat";
  uni.navigateTo.mock.calls[0][0].complete();
  vi.advanceTimersByTime(300);
  expect(uni.redirectTo).toHaveBeenCalledTimes(1);
  expect(uni.redirectTo.mock.calls[0][0].url).toContain("convId=C&");
});

it("跳转遇到导航锁后重新检查栈顶，不重放已换账号的请求", () => {
  const { uni, state, click } = fixture("APP-IOS");
  click("A");
  vi.advanceTimersByTime(300);
  const nav = uni.navigateTo.mock.calls[0][0];
  nav.fail({ errMsg: "navigateTo:fail page locked" });
  nav.complete();
  state.route = "pages/message/chat";
  vi.advanceTimersByTime(300);
  expect(uni.redirectTo).toHaveBeenCalledTimes(1);
  uni.redirectTo.mock.calls[0][0].complete();
  click("B");
  state.stamp = "two";
  vi.runAllTimers();
  expect(uni.redirectTo).toHaveBeenCalledTimes(1);
});

it.each(["", "pages/launch/launch", "subpackages/pages/login/login"])("等待超时不强行打开，随后新通知可正常跳转 [%s]", route => {
  const { uni, state, click } = fixture("APP-IOS");
  state.route = route;
  click("A");
  vi.runAllTimers();
  expect(uni.navigateTo).not.toHaveBeenCalled();
  state.route = "pages/tab-shell/tab-shell";
  click("B");
  vi.runAllTimers();
  expect(uni.navigateTo).toHaveBeenCalledTimes(1);
});

it("旧导航回调丢失后新通知能恢复，迟到的完成回调不解开新导航", () => {
  const { uni, state, click } = fixture("APP-IOS");
  click("A");
  vi.advanceTimersByTime(300);
  state.route = "pages/message/chat";
  click("B");
  vi.advanceTimersByTime(3000);
  expect(uni.redirectTo).toHaveBeenCalledTimes(1);
  click("C");
  uni.navigateTo.mock.calls[0][0].complete();
  vi.advanceTimersByTime(300);
  expect(uni.redirectTo).toHaveBeenCalledTimes(1);
  uni.redirectTo.mock.calls[0][0].complete();
  vi.advanceTimersByTime(300);
  expect(uni.redirectTo.mock.calls[1][0].url).toContain("convId=C&");
});
