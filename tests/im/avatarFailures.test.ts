import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function setup() {
  let saved = "";
  let session = "alice";
  const open = () => loadUtsClass("utils/im/avatarFailures.uts", "getAvatarFailures", {
    getPersistentAuthSessionId: () => session,
    getApiBaseUrl: () => "https://test.example",
    readStorageString: () => saved,
    uni: {
      setStorageSync: (_name: string, data: string) => { saved = data; },
      removeStorageSync: () => { saved = ""; },
    },
  });
  return { open, read: () => saved, switch: () => { session = "bob"; } };
}

const url = "/api/user/avatar/1/abc?signature=old";

it("会话列表和聊天共用失败记录，重启仍生效，换签名或登录不拦截", () => {
  vi.useFakeTimers();
  try {
    const f = setup();
    const open = f.open();
    const list = open();
    const chat = open();
    const expiry = chat.fail(url);
    expect(list.until(url)).toBeGreaterThan(Date.now());
    expect(list.until(url.replace("old", "new"))).toBe(0);
    vi.advanceTimersByTime(100);
    expect(f.read()).not.toMatch(/alice|signature|abc/);
    const next = f.open();
    expect(next().until(url)).toBe(expiry);
    f.switch();
    expect(next().until(url)).toBe(0);
    expect(next().fail("/static/images/a.png")).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("同一 URL 的多行失败不延长冷却，加载成功或过期会恢复", () => {
  vi.useFakeTimers();
  try {
    const f = setup();
    const cache = f.open()();
    const end = cache.fail(url);
    vi.advanceTimersByTime(1000);
    expect(cache.fail(url)).toBe(end);
    cache.loaded(url);
    vi.advanceTimersByTime(100);
    expect(f.open()().until(url)).toBe(0);
    cache.fail(url);
    vi.advanceTimersByTime(600001);
    expect(cache.until(url)).toBe(0);
    expect(f.open()().until(url)).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("快速命中不闪默认图，慢加载时先显示默认图，同址重试不退回空白", () => {
  vi.useFakeTimers();
  try {
    let pending = url;
    let failed = false;
    const updates: Array<() => void> = [];
    let dispose = () => {};
    const fallback = loadUtsClass("uni_modules/nuwax-media-view/core/useAvatarFallback.uts", "useAvatarFallback", {
      ref: (value: boolean) => ({ value }),
      watch: (_source: unknown, update: () => void, options: any) => {
        updates.push(update);
        if (options?.immediate) update();
      },
      onBeforeUnmount: (cb: () => void) => { dispose = cb; },
    });
    const visible = fallback(() => pending, () => failed);
    const tick = () => updates.forEach(update => update());
    vi.advanceTimersByTime(100);
    expect(visible.value).toBe(false);
    pending = "";
    tick();
    vi.advanceTimersByTime(180);
    expect(visible.value).toBe(false);
    pending = url;
    tick();
    vi.advanceTimersByTime(180);
    expect(visible.value).toBe(true);
    pending = "other";
    tick();
    expect(visible.value).toBe(false);
    failed = true;
    tick();
    expect(visible.value).toBe(true);
    failed = false;
    tick();
    expect(visible.value).toBe(true);
    pending = "recycled";
    tick();
    dispose();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
