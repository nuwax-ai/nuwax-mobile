import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";

const shell = readFileSync("pages/message/chat.uvue", "utf8");
const tabs = readFileSync("components/main-tab-content/main-tab-content.uvue", "utf8");

function body(source: string, name: string): string {
  const start = source.indexOf(`  function ${name}(`);
  if (start < 0) throw new Error(`Missing ${name}`);
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}

function forPlatform(source: string, platform: string): string {
  const active = [true];
  return source.split("\n").filter((line) => {
    const directive = line.match(/^\s*\/\/\s*#(ifdef|ifndef|endif)\s*(.*)$/);
    if (directive == null) return active.at(-1);
    if (directive[1] === "endif") active.pop();
    else {
      const match = directive[2].split("||").some((flag) => ["APP", platform].includes(flag.trim()));
      active.push(Boolean(active.at(-1)) && (directive[1] === "ifdef" ? match : !match));
    }
    return false;
  }).join("\n");
}

function execute(source: string, context: Record<string, unknown>) {
  const code = transformSync(source, { loader: "ts" }).code;
  return new Function(...Object.keys(context), code)(...Object.values(context));
}

function chatPage() {
  const script = shell.split('<script setup lang="uts">')[1].split("</script>")[0]
    .replace(/^\s*import .*;\r?$/gm, "");
  const events: Record<string, (options?: unknown) => void> = {};
  const bindings = Object.fromEntries(
    ["onLoad", "onReady", "onShow", "onHide", "onUnload", "onBackPress", "onUnmounted"]
      .map((name) => [name, (callback: (options?: unknown) => void) => { events[name] = callback; }]),
  );
  const ticks: (() => void)[] = [];
  const current = { value: null as { $callMethod: ReturnType<typeof vi.fn> } | null };
  const method = vi.fn();
  execute(script, {
    ...bindings,
    ref: () => current,
    nextTick: (callback: () => void) => ticks.push(callback),
    clearAiContentHint() {},
    applyAiContentHintFromRoute() {},
  });
  return {
    events,
    method,
    attach: () => { current.value = { $callMethod: method }; },
    flush: () => { ticks.splice(0).forEach((callback) => callback()); },
  };
}

afterEach(() => vi.useRealTimers());

it("does not initialize after a fast back when the child ref has not mounted", () => {
  vi.useFakeTimers();
  const page = chatPage();
  page.events.onLoad({ convId: "42" });
  page.events.onReady();
  page.events.onShow();
  page.flush();
  expect(vi.getTimerCount()).toBe(1);
  page.events.onUnload();
  page.attach();
  vi.runAllTimers();
  page.flush();
  expect(page.method).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("discards a deferred show when hidden and only delegates unload once", () => {
  const page = chatPage();
  page.events.onLoad({ convId: "42" });
  page.events.onShow();
  page.events.onHide();
  page.attach();
  page.flush();
  expect(page.method.mock.calls).toEqual([["initFromOptions", { convId: "42" }], ["onPageHide"]]);
  page.events.onShow();
  page.flush();
  page.events.onUnload();
  page.events.onUnmounted();
  expect(page.method.mock.calls.filter(([name]) => name === "onPageShow")).toHaveLength(1);
  expect(page.method.mock.calls.filter(([name]) => name === "onPageUnload")).toHaveLength(1);
});

function tabStage(platform: string, prepared: boolean) {
  const props = { visible: true };
  const ticks: (() => void)[] = [];
  const setProperty = vi.fn();
  const getElementById = vi.fn(() => ({ style: { setProperty } }));
  const nativeScroll = vi.fn();
  const source = forPlatform(tabs.split('<script setup lang="uts">')[1], platform);
  const methods = ["showContent", "hideContent"];
  if (platform !== "APP-HARMONY") methods.push("setStageHitTesting");
  const api = execute(`
    let safeArea = { value: null }, contentMounted = true, contentReady = true, stageAnimating = false;
    let contentVisibilityRevision = 0, stageShellEl = null, stageChatEl = null;
    ${methods.map((name) => body(source, name)).join("\n")}
    return { show: showContent, hide: hideContent };
  `, {
    props,
    showCommercialTabs: { value: true },
    pullChatPrepared: { value: prepared },
    pullChatActive: { value: true },
    mainTabPageVisible: { value: false },
    mainTabActivePath: { value: "/pages/message/message" },
    nextTick: (callback: () => void) => ticks.push(callback),
    isAppInBackground: () => false,
    uni: { getElementById },
    syncMainTabEdition() {}, readMainTabSafeArea() {}, syncNativeTabBarState() {}, syncMainTabLocation() {},
    recordDiagnosticTabShow() {}, showPreparedChat() {}, promptProfileSetup() {}, warmPartnerVoiceSurface() {},
    hidePreparedChat() {}, setAndroidScrollInteractionEnabled: nativeScroll,
  });
  return { ...api, props, nativeScroll, getElementById, setProperty, flush: () => ticks.splice(0).forEach((callback) => callback()) };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("skips stage lookup without a prepared chat on %s", (platform) => {
  const tab = tabStage(platform, false);
  tab.show();
  tab.flush();
  expect(tab.getElementById).not.toHaveBeenCalled();
  expect(tab.nativeScroll).not.toHaveBeenCalled();
});

it("restores a prepared Harmony chat with no DOM lookup", () => {
  const tab = tabStage("APP-HARMONY", true);
  tab.show();
  tab.flush();
  expect(tab.getElementById).not.toHaveBeenCalled();
});

it.each(["APP-ANDROID", "APP-IOS"])("drops stale foreground work and looks up only the two hit-test nodes on %s", (platform) => {
  const tab = tabStage(platform, true);
  tab.show();
  tab.props.visible = false;
  tab.hide();
  tab.props.visible = true;
  tab.show();
  tab.flush();
  expect(tab.getElementById.mock.calls).toEqual([["partner-pull-shell"], ["partner-pull-chat"]]);
  expect(tab.setProperty.mock.calls).toEqual([["pointer-events", "none"], ["pointer-events", "auto"]]);
});

it("does not let a retry from the old preloaded chat initialize the replacement", () => {
  vi.useFakeTimers();
  const target = forPlatform(tabs.split('<script setup lang="uts">')[1], "APP-HARMONY");
  const source = ["isPreparedChatCurrent", "initPreparedChat", "unloadPreparedChat"].map((name) => body(target, name)).join("\n");
  const key = { value: 1 };
  const method = vi.fn();
  const current = { value: null as { $callMethod: ReturnType<typeof vi.fn> } | null };
  const ticks: (() => void)[] = [];
  const reset = vi.fn();
  const api = execute(`
    let contentMounted = true, pullChatShown = false, pullGestureActive = false, stageAnimating = false;
    let pullChatInitTimer = 0, pullChatLayoutTimer = 0;
    const pullChatOptions = {convId: "42"};
    ${source}
    return { initPreparedChat, unloadPreparedChat };
  `, {
    pullChatKey: key, pullChatRef: current, showCommercialTabs: { value: true },
    pullChatActive: { value: false }, pullChatPrepared: { value: true },
    props: { visible: true }, isAppInBackground: () => false,
    nextTick: (callback: () => void) => ticks.push(callback), resetPullStage: reset, hidePreparedChat() {},
  });
  api.initPreparedChat(1, 0);
  expect(vi.getTimerCount()).toBe(1);
  api.unloadPreparedChat();
  key.value = 2;
  current.value = { $callMethod: method };
  vi.runAllTimers();
  expect(method).not.toHaveBeenCalled();
  api.initPreparedChat(2, 0);
  expect(method.mock.calls.map(([name]) => name)).toEqual(["initFromOptions", "onPageReady"]);
  key.value = 3;
  ticks.forEach((callback) => callback());
  expect(reset).not.toHaveBeenCalled();
});

it("clears page-owned timers and aborts video downloads even when native abort gives no callback", async () => {
  vi.useFakeTimers();
  const abort = vi.fn();
  const onProgressUpdate = vi.fn();
  const downloadFile = vi.fn(() => ({ abort, onProgressUpdate }));
  const scope = {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    getImSessionStamp: () => "test-account",
    chatVideoFullscreen: { value: false }, ChatAudioPlayback: class {},
    uni: { downloadFile }, resolveAuthProtectedFileFetchUrl: (url: string) => url,
    buildAuthProtectedFileHeaders: () => ({}), releaseDisplayImageUrl: vi.fn(),
  };
  const Session = loadUtsClass("pages/message/components/chat-view-runtime/chat-session.uts", "ChatSession", scope, "APP-ANDROID");
  const Media = loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", scope, "APP-ANDROID");
  const view = { session: null as any };
  const session = new Session(view);
  view.session = session;
  const media = new Media(view);
  const dispose = () => {
    session.pageDisposed = true;
    session.cancelChatUiTimeouts();
    media.releaseChatVideos();
  };
  const task = vi.fn();
  const progress = vi.fn();
  session.scheduleChatUiTimeout(task, 6000);
  const result = expect(media.fetchChatVideoProtectedUrl("https://example.test/video", progress)).rejects.toThrow("chat closed");
  dispose();
  dispose();
  const emitProgress = onProgressUpdate.mock.calls[0] as unknown as [(value: { progress: number }) => void];
  emitProgress[0]({ progress: 80 });
  vi.runAllTimers();
  await result;
  expect(abort).toHaveBeenCalledTimes(1);
  expect(task).not.toHaveBeenCalled();
  expect(progress).not.toHaveBeenCalled();
});
