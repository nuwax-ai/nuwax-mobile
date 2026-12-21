import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function harness() {
  const routes = ["pages/tab-shell/tab-shell", "subpackages/pages/system-messages/system-messages", "subpackages/pages/agent-detail/agent-detail"];
  const events: any[] = [];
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
    navigateTo: vi.fn((opts: any) => { routes.push(opts.url.slice(1)); opts.success?.({}); }),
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
  return { api, uni, routes, events, setAccept: (value: boolean) => { accept = value; } };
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
    const count = h.events.length;
    vi.advanceTimersByTime(1000);
    expect(h.events).toHaveLength(count);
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
