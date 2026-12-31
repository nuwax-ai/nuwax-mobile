import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";
import { loadUtsClass, utsForPlatform } from "./runtimeHarness";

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

const ref = (value: unknown) => ({ value });

function fallbackFixture() {
  const updates: Array<() => void> = [];
  let dispose = () => {};
  const fallback = loadUtsClass("utils/im/useAvatarFallback.uts", "({ useAvatarFallback, isLocalAvatarPath })", {
    ref,
    watch: (_source: unknown, update: () => void, options: any) => {
      updates.push(update);
      if (options?.immediate) update();
    },
    onBeforeUnmount: (cb: () => void) => { dispose = cb; },
  });
  return { fallback, tick: () => updates.forEach(update => update()), dispose: () => dispose() };
}

it("鸿蒙聊天首帧等待不触发字母头像，放行后本地命中直接显示，慢加载仍有兜底", () => {
  vi.useFakeTimers();
  try {
    const { fallback, tick } = fallbackFixture();
    const media = {
      harmonyImgOn: ref(false), harmonyAvaSettleTick: ref(0), harmonyAvaHoldOf: () => false,
      avatarResolveTick: ref(0), avatarFailedOf: () => false, avatarLoadedOf: () => false,
      avatarRawOfRow: () => url, avatarSrcOf: vi.fn(() => "/data/cache/avatar"),
    };
    const runtime = { media, session: {}, messageActions: {}, timeline: {}, gestures: {}, preview: {}, realtime: {}, presentation: {} };
    const scope = {
      ...fallback, defineProps: () => ({ runtime, message: {} }), useReleaseDetachedDom: vi.fn(),
      computed: (read: () => unknown) => ({ get value() { return read(); } }), watch: vi.fn(), ref,
    };
    const source = readFileSync("pages/message/components/chat-message-row.uvue", "utf8")
      .split('<script setup lang="uts">')[1].split("</script>")[0].replace(/^\s*import .*$/gm, "");
    const script = transformSync(utsForPlatform(source, "APP-HARMONY"), { loader: "ts" }).code;
    const row = new Function(...Object.keys(scope), script + "\nreturn {avatarFallbackVisible, avatarSources};")(...Object.values(scope));
    vi.advanceTimersByTime(650);
    expect(row.avatarFallbackVisible.value).toBe(false);
    expect(row.avatarSources.value).toEqual([]);
    media.harmonyImgOn.value = true;
    tick();
    expect(row.avatarFallbackVisible.value).toBe(false);
    expect(row.avatarSources.value).toEqual(["/data/cache/avatar"]);
    media.avatarSrcOf.mockReturnValue("");
    tick();
    vi.advanceTimersByTime(180);
    expect(row.avatarFallbackVisible.value).toBe(true);
  } finally { vi.useRealTimers(); }
});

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
    const { fallback, tick, dispose } = fallbackFixture();
    const visible = fallback.useAvatarFallback(() => pending, () => failed);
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
