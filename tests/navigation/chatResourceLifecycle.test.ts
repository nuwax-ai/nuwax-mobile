import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";

const shell = readFileSync("pages/message/chat.uvue", "utf8");
const tabs = readFileSync("components/main-tab-content/main-tab-content.uvue", "utf8");
const chat = readFileSync("pages/message/components/chat-view.uvue", "utf8");
const chatMessageList = readFileSync("pages/message/components/chat-message-list.uvue", "utf8");
const chatMessageRow = readFileSync("pages/message/components/chat-message-row.uvue", "utf8");
const timeline = readFileSync("pages/message/components/chat-view-runtime/chat-timeline.uts", "utf8");
const messageList = readFileSync("pages/message/message-content.uvue", "utf8");

function body(source: string, name: string): string {
  const start = source.search(new RegExp(`^  (?:(?:private|async|function) )*${name}\\(`, "m"));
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

it("reuses the prepared chat when the message list returns to the same target", () => {
  const initialize = vi.fn();
  const unload = vi.fn();
  let promptSelection = 0;
  execute(`
    let pullChatUrl = "", pullChatOptions = null, pullChatShown = false, stageChatEl = null;
    const stageAnimating = false, pullGestureActive = false, closeGestureActive = false;
    const pullChatPrepared = { value: false }, pullChatActive = { value: false }, pullChatKey = { value: 0 };
    ${body(messageList, "buildAgentChatUrl")}
    ${["chatUrlParam", "makePullChatOptions", "preparePullChat"].map((name) => body(tabs, name)).join("\n")}
    preparePullChat(buildAgentChatUrl(10, "same-chat", 1, "Agent", "20"));
    preparePullChat(buildAgentChatUrl(10, "same-chat", 1, "Agent", "20"));
    preparePullChat(buildAgentChatUrl(10, "another-chat", 1, "Agent", "20"));
  `, {
    guidePromptQuery: () => `&guidePrompt=prompt-${++promptSelection}`,
    nextTick: (callback: () => void) => callback(),
    initPreparedChat: initialize,
    unloadPreparedChat: unload,
    chatWarmupBlocked: { value: false },
    samplePullChatPrepare() {},
    samplePullChatReuse() {},
  });
  expect(initialize.mock.calls).toEqual([[1, 0], [2, 0]]);
  expect(unload).toHaveBeenCalledTimes(1);
});

it("releases a hidden pull chat after degradation and cold-opens only after a confirmed pull", () => {
  const navigateTo = vi.fn();
  const unload = vi.fn();
  const initialize = vi.fn();
  const chatWarmupBlocked = { value: true };
  const stage = execute(`
    let pullChatUrl = "", pullChatOptions = null, stageChatEl = null;
    let stageAnimating = false, pullGestureActive = false, closeGestureActive = false, pullReachedTrigger = false;
    const pullChatPrepared = { value: true }, pullChatActive = { value: false }, activeIndex = { value: 0 };
    const PULL_TRIGGER_PX = 182, PULL_FAST_MIN_PX = 142, PULL_FAST_VELOCITY = 900;
    ${["releasePausedPullChat", "preparePullChat", "handlePullGestureStart", "handlePullGestureMove", "handlePullGestureEnd", "handlePullGestureCancel"]
      .map((name) => body(forPlatform(tabs, "APP-ANDROID"), name)).join("\n")}
    return { releasePausedPullChat, preparePullChat, handlePullGestureStart, handlePullGestureMove,
      handlePullGestureEnd, handlePullGestureCancel, pullChatActive };
  `, {
    uni: { navigateTo }, unloadPreparedChat: unload, initPreparedChat: initialize, chatWarmupBlocked,
  });
  stage.pullChatActive.value = true;
  stage.releasePausedPullChat();
  expect(unload).not.toHaveBeenCalled();
  stage.pullChatActive.value = false;
  stage.releasePausedPullChat();
  stage.preparePullChat("/pages/message/chat?convId=42&pullEntry=1");
  expect(unload).toHaveBeenCalledTimes(1);
  expect(initialize).not.toHaveBeenCalled();
  stage.handlePullGestureStart();
  stage.handlePullGestureMove(210);
  stage.handlePullGestureEnd(155, 1600);
  stage.handlePullGestureStart();
  stage.handlePullGestureCancel();
  expect(navigateTo).not.toHaveBeenCalled();
  chatWarmupBlocked.value = false;
  stage.handlePullGestureStart();
  stage.handlePullGestureEnd(200, 1000);
  expect(navigateTo).toHaveBeenCalledExactlyOnceWith({ url: "/pages/message/chat?convId=42" });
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
    createImWorkSampler: () => vi.fn(),
    uni: { downloadFile }, resolveAuthProtectedFileFetchUrl: (url: string) => url,
    buildAuthProtectedFileHeaders: () => ({}), releaseDisplayImageUrl: vi.fn(),
  };
  const Session = loadUtsClass("pages/message/components/chat-view-runtime/chat-session.uts", "ChatSession", scope, "APP-ANDROID");
  const Media = loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", scope, "APP-ANDROID");
  const view = { session: null as any, timeline: { historyDiagnostics: { listInstance: "test" } } };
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

it("keeps message scans out of repeated chat scroll position probes", () => {
  const probe = body(timeline, "checkJumpLatest");
  expect(probe).toContain("markNewMsgTipSeen()");
  expect(probe).toContain("refreshNewMsgTipCount()");
  expect(body(timeline, "maxSeq")).toContain("return this.latestMessageSeq.value");
  expect(body(timeline, "refreshNewMsgTipCount")).toContain("newMsgTipCount = this.unreadTipCount.value");
  expect(body(timeline, "maxSeq")).not.toContain("messages.value");
  expect(body(timeline, "refreshNewMsgTipCount")).not.toContain("messages.value");
});

it("updates measured chat height without rebuilding the message index", () => {
  const measure = body(timeline, "measureChatWindow");
  expect(measure).toContain("chatRowOffsets.setHeight(entry.index, height)");
  expect(measure).not.toContain("syncChatWindowRows");
  expect(measure).not.toContain("messages.value");
});

it("keeps image loading animation ticks out of the chat page render", () => {
  expect(chat).toContain('<chat-message-list :runtime="chat" />');
  expect(chatMessageList).toContain("<chat-message-row");
  expect(chatMessageRow).toContain('<chat-staged-spinner v-if="(automaticImagesAllowed || msg.local) && msg.imageLoaded != true" :size="22" />');
  expect(chatMessageRow).toContain('<chat-staged-spinner v-if="(automaticImagesAllowed || msg.local) && att.loaded != true" :size="22" />');
  expect(chatMessageRow).not.toContain("imgSpinDeg");
  expect(chat).not.toContain("imgSpinDeg");
});

it("loads an older page after one downward pull starting at the message boundary", () => {
  const load = vi.fn();
  const Gestures = loadUtsClass("pages/message/components/chat-view-runtime/chat-gestures.uts", "ChatGestures", {
    ref: (value: unknown) => ({ value }),
    resetChatSwipeClickGuard: vi.fn(),
    startChatVideoBackSwipe: vi.fn(),
  }, "APP-ANDROID");
  const gestures = new Gestures({
    timeline: { shouldPullHistoryFromTop: () => true, handleLoadOlder: load },
    keyboard: { dismissInputLift() {} },
  });
  gestures.handlePageTouchEnd = vi.fn();
  gestures.handleBodyTouchStart({ touches: [{ screenX: 20, screenY: 70 }] });
  const event = { changedTouches: [{ screenX: 20, screenY: 120 }] };
  gestures.handleBodyTouchEnd(event);
  gestures.handleBodyTouchEnd(event);
  expect(load).toHaveBeenCalledTimes(1);
});
