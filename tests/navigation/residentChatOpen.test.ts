import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function harness(deferNavigation = false, initialRoutes = ["pages/tab-shell/tab-shell", "subpackages/pages/system-messages/system-messages", "subpackages/pages/agent-detail/agent-detail"]) {
  const routes = [...initialRoutes];
  const events: any[] = [];
  const pendingNavigation: any[] = [];
  let accept = false;
  let api: any;
  const uni = {
    $emit: vi.fn((name: string, payload: any) => {
      if (name !== "nuwax:resident-chat") return;
      events.push(payload);
      if (payload.action === "open" && accept && api.acknowledgeResidentChatOpen(payload.revision)) {
        api.setResidentChatVisibleFlag(true);
        api.setResidentChatCoverActive(false);
      }
    }),
    navigateTo: vi.fn((opts: any) => {
      if (deferNavigation) { pendingNavigation.push(opts); return; }
      routes.push(opts.url.slice(1)); opts.success?.({});
    }),
    navigateBack: vi.fn((opts: any) => { routes.splice(-opts.delta); opts.success?.({}); opts.complete?.({}); }),
    redirectTo: vi.fn(), showToast: vi.fn(),
  };
  const source = readFileSync("utils/residentChatShell.uts", "utf8")
    .replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, "");
  const compiled = transformSync(`${source}\n({openResidentChat, flushPendingResidentChat, acknowledgeResidentChatOpen, hideResidentChat, isResidentChatCoverActive, setResidentChatCoverActive, setResidentChatVisibleFlag, setResidentChatBackHandler, clearResidentChatBackHandler, handleResidentChatBackPress});`, { loader: "ts" }).code;
  api = runInNewContext(compiled, {
    UTSJSONObject: class {}, uni, setTimeout, clearTimeout, Date,
    getCurrentPages: () => routes.map(route => ({ route, options: {} })),
    resolveMainTabPagePath: (route: string) => `/${route}`,
    MAIN_TAB_PAGE: "/pages/tab-shell/tab-shell", isMainTabPath: (path: string) => path === "/pages/tab-shell/tab-shell",
    mainTabBarCovered: { value: false }, stageTaskChatHostActive: { value: false },
    buildQueryParams: () => "", getCurrentPageFullPath: () => "", getChatH5EntryUrl: (id: string) => `chat:${id}`,
    consumePendingChatDraft: () => null, serializePendingChatDraft: () => "", t: (key: string) => key,
    switchMainTab: vi.fn(),
  });
  return { api, uni, routes, events, pendingNavigation, setAccept: (value: boolean) => { accept = value; } };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("系统消息打开常驻聊天", () => {
  it("宿主延迟注册时重投递，接收一次并返回原系统消息页", () => {
    const h = harness();
    h.api.openResidentChat(1, 2);
    expect(h.api.isResidentChatCoverActive()).toBe(true);
    expect(h.events.filter(e => e.action === "open")).toHaveLength(1);
    h.setAccept(true);
    vi.advanceTimersByTime(150);
    expect(h.events.filter(e => e.action === "open")).toHaveLength(2);
    expect(h.api.isResidentChatCoverActive()).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(h.events.filter(e => e.action === "open")).toHaveLength(2);
    h.api.hideResidentChat();
    expect(h.uni.navigateBack).toHaveBeenCalledWith(expect.objectContaining({ delta: 2 }));
    expect(h.routes.at(-1)).toBe("subpackages/pages/system-messages/system-messages");
  });

  it("连续切换聊天仍保留来源，关闭后不再重发", () => {
    const h = harness();
    h.setAccept(true);
    h.api.openResidentChat(1, 2);
    h.api.openResidentChat(3, 4);
    h.api.hideResidentChat();
    expect(h.routes.at(-1)).toBe("subpackages/pages/system-messages/system-messages");
    const count = h.events.length;
    vi.advanceTimersByTime(6000);
    expect(h.events).toHaveLength(count);
  });

  it("无宿主接收时有限重试，移除遮罩并提示失败", () => {
    const h = harness();
    h.api.openResidentChat(1, 2);
    vi.advanceTimersByTime(5100);
    expect(h.api.isResidentChatCoverActive()).toBe(false);
    expect(h.uni.showToast).toHaveBeenCalledOnce();
    expect(h.routes.at(-1)).toBe("subpackages/pages/system-messages/system-messages");
    const count = h.events.length;
    vi.advanceTimersByTime(1000);
    expect(h.events).toHaveLength(count);
  });

  it("跳转未完成时更新目标，只创建一个宿主并打开最新会话", () => {
    const h = harness(true);
    h.api.openResidentChat(1, 2);
    h.api.openResidentChat(3, 4);
    expect(h.pendingNavigation).toHaveLength(1);
    h.routes.push("pages/index/index");
    h.setAccept(true);
    h.pendingNavigation[0].success({});
    expect(h.events.filter(e => e.action === "open").map(e => e.id)).toEqual(["3"]);
    h.api.hideResidentChat();
    expect(h.routes.at(-1)).toBe("subpackages/pages/system-messages/system-messages");
  });

  it("跳转失败时从中转页退回原系统消息列表", () => {
    const h = harness(true);
    h.api.openResidentChat(1, 2);
    h.pendingNavigation[0].fail({ errMsg: "navigateTo:fail" });
    expect(h.routes.at(-1)).toBe("subpackages/pages/system-messages/system-messages");
    expect(h.api.isResidentChatCoverActive()).toBe(false);
    expect(h.uni.showToast).toHaveBeenCalledOnce();
  });

  it("跳转尚未完成时取消，等待跳转结束再退回来源页", () => {
    const h = harness(true);
    h.api.openResidentChat(1, 2);
    h.api.hideResidentChat();
    expect(h.uni.navigateBack).not.toHaveBeenCalled();
    h.routes.push("pages/index/index");
    h.pendingNavigation[0].success({});
    expect(h.routes.at(-1)).toBe("subpackages/pages/system-messages/system-messages");
    expect(h.events.filter(e => e.action === "open")).toHaveLength(0);
    expect(h.uni.showToast).not.toHaveBeenCalled();
  });

  it("宿主已显示但跳转回调未到时超时，跳转结束后退回来源", () => {
    const h = harness(true);
    h.api.openResidentChat(1, 2);
    h.routes.push("pages/index/index");
    h.api.flushPendingResidentChat();
    vi.advanceTimersByTime(5100);
    expect(h.uni.navigateBack).not.toHaveBeenCalled();
    h.pendingNavigation[0].success({});
    expect(h.routes.at(-1)).toBe("subpackages/pages/system-messages/system-messages");
    expect(h.uni.showToast).toHaveBeenCalledOnce();
  });

  it("首页直接打开和切换会话不额外压入页面", () => {
    const h = harness(false, ["pages/index/index"]);
    h.setAccept(true);
    h.api.openResidentChat(1, 2);
    h.api.openResidentChat(3, 4);
    expect(h.events.filter(e => e.action === "open").map(e => e.id)).toEqual(["1", "3"]);
    expect(h.uni.navigateTo).not.toHaveBeenCalled();
    h.api.hideResidentChat();
    expect(h.uni.navigateBack).not.toHaveBeenCalled();
    expect(h.routes).toEqual(["pages/index/index"]);
  });

  it("首页经中转页打开时取消，回到原首页而非停在空白中转页", () => {
    const h = harness(true, ["pages/index/index", "subpackages/pages/agent-detail/agent-detail"]);
    h.api.openResidentChat(1, 2);
    h.api.hideResidentChat();
    h.routes.push("pages/index/index");
    h.pendingNavigation[0].success({});
    expect(h.routes).toEqual(["pages/index/index"]);
  });

  it("关闭后立即再打开时旧定时器不清除新遮罩", () => {
    const h = harness();
    h.setAccept(true);
    h.api.openResidentChat(1, 2);
    h.api.hideResidentChat();
    h.setAccept(false);
    h.api.openResidentChat(3, 4);
    expect(h.api.isResidentChatCoverActive()).toBe(true);
    vi.advanceTimersByTime(120);
    expect(h.api.isResidentChatCoverActive()).toBe(true);
    h.setAccept(true);
    vi.advanceTimersByTime(30);
    expect(h.api.isResidentChatCoverActive()).toBe(false);
  });

  it("已打开会话内的切换超时保留原会话", () => {
    const h = harness();
    h.setAccept(true);
    h.api.openResidentChat(1, 2);
    h.setAccept(false);
    h.api.openResidentChat(3, 4);
    vi.advanceTimersByTime(5100);
    expect(h.routes.at(-1)).toBe("pages/index/index");
    expect(h.uni.navigateBack).not.toHaveBeenCalled();
    expect(h.api.isResidentChatCoverActive()).toBe(false);
  });

  it("取消等待后迟到的接收不能重新打开聊天", () => {
    const h = harness();
    h.api.openResidentChat(1, 2);
    const revision = h.events[0].revision;
    h.api.hideResidentChat();
    expect(h.api.acknowledgeResidentChatOpen(revision)).toBe(false);
    const count = h.events.length;
    vi.advanceTimersByTime(6000);
    expect(h.events).toHaveLength(count);
    expect(h.uni.showToast).not.toHaveBeenCalled();
  });

  it("旧宿主卸载不能清理新宿主返回处理器", () => {
    const h = harness();
    const old = () => true;
    const current = vi.fn(() => true);
    h.api.setResidentChatBackHandler(old, 1);
    h.api.setResidentChatBackHandler(current, 2);
    expect(h.api.clearResidentChatBackHandler(1)).toBe(false);
    h.api.setResidentChatVisibleFlag(true);
    expect(h.api.handleResidentChatBackPress()).toBe(true);
    expect(current).toHaveBeenCalledOnce();
  });
});

describe("iOS 聊天边缘手势", () => {
  it("手势中断没有结束事件时，透明层自动恢复；正常结束也立即恢复", () => {
    const source = readFileSync("components/resident-chat-shell/resident-chat-shell.uvue", "utf8");
    const start = source.indexOf("\tlet edgeBackTracking: boolean");
    const end = source.indexOf("\n\t// #endif", start);
    const compiled = transformSync(`${source.slice(start, end)}\n({ onEdgeBackTouchStart, onEdgeBackTouchEnd, edgeBackExpanded });`, { loader: "ts" }).code;
    const gesture = runInNewContext(compiled, {
      ref: (value: unknown) => ({ value }), computed: (fn: () => unknown) => ({ get value() { return fn(); } }),
      getStatusBarHeight: () => 44, uni: { getSystemInfoSync: () => ({ windowWidth: 390 }) },
      onResidentChatSystemBack: vi.fn(), setTimeout, clearTimeout,
    });
    gesture.onEdgeBackTouchStart({ touches: [{ clientX: 1, clientY: 100 }] });
    expect(gesture.edgeBackExpanded.value).toBe(true);
    vi.advanceTimersByTime(3000);
    expect(gesture.edgeBackExpanded.value).toBe(false);
    gesture.onEdgeBackTouchStart({ touches: [{ clientX: 1, clientY: 100 }] });
    gesture.onEdgeBackTouchEnd({ changedTouches: [{ clientX: 2, clientY: 100 }] });
    expect(gesture.edgeBackExpanded.value).toBe(false);
  });
});
