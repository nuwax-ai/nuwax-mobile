import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { loadUtsClass } from "./runtimeHarness";
import { chatTimelineImports } from "./chatTimelineHarness";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function fixture(platform: string, reply: unknown = { code: 503 }, contentId = "") {
  const apiImMessages = vi.fn(async () => reply);
  const stopFling = vi.fn(() => true);
  let deleteVersion = 0;
  const preserve = vi.fn((_body: string, _row: string, done: ((reason: string) => void) | null): (() => void) | null =>
    () => done?.("cancel"));
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports,
    AndroidChatBodyTouchLock: { stopFling },
    uni: { ...chatTimelineImports.uni, getElementById: (id: string) => id === contentId ? {} : null },
    nextTick: (fn: () => void) => Promise.resolve().then(fn),
    apiImMessages, preserveImPrependAnchor: preserve, canRecordLocalDiagnosticLogs: () => false,
    chatDeleteVersion: () => deleteVersion,
    apiResCode: res => res.code, apiResData: res => res.data, SUCCESS_CODE: 0,
    readBool: (row, key) => row[key] === true, readString: (row, key) => String(row[key]),
    createListDiagnosticPerformance: () => ({ scroll: vi.fn() }),
    ChatPerformance: class { historyPage() {} },
  }, platform);
  const session = { pageVisible: true, isChatCurrent: () => true, convId: { value: "test" }, chatUiTimerCount: () => 0,
    isChatActive: () => session.pageVisible };
  const timeline = new Timeline({
    session,
    realtime: { refreshReadStatus: vi.fn() },
    presentation: { readMsgRow: row => Object.assign(new ImMsgRow(), row) },
  });
  timeline.messages.value = [Object.assign(new ImMsgRow(), { msgId: "10", seq: 10 })];
  timeline.hasMore.value = true;
  timeline.scheduleJumpLatestCheck = vi.fn();
  timeline.reportReadAuto = vi.fn();
  timeline.putChatAnchorInWindow = vi.fn();
  timeline.bindOlderLoader();
  return { timeline, apiImMessages, preserve, session, stopFling, setDeleteVersion: (version: number) => { deleteVersion = version; } };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 退出后触顶不翻页，重新进场的滚底让位给用户手势和新定位", async platform => {
  const { timeline: t, session, apiImMessages } = fixture(platform);
  t.listSettled.value = true;
  t.shouldPullHistoryFromTop();
  session.pageVisible = false;
  await t.handleLoadOlder(true);
  expect(apiImMessages).not.toHaveBeenCalled();
  session.pageVisible = true;
  Object.assign(session, { scheduleChatUiTimeout: setTimeout });
  t.view.gestures = { pullEntryDialog: true, resetStageSwipe: vi.fn(), pageTouchResetTimer: 0 };
  const bottom = vi.spyOn(t, "scrollToBottom").mockImplementation(() => {});
  t.preparePullEntryCommit();
  vi.advanceTimersByTime(32);
  expect(bottom).toHaveBeenCalledTimes(2);
  t.preparePullEntryCommit();
  t.shouldPullHistoryFromTop();
  vi.advanceTimersByTime(32);
  expect(bottom).toHaveBeenCalledTimes(3);
  t.preparePullEntryCommit();
  t.pendingJumpId = "history";
  vi.advanceTimersByTime(32);
  expect(bottom).toHaveBeenCalledTimes(4);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 无手势的触顶和零位移不翻页，手动上翻一次只加载一页", async platform => {
  const { timeline: t, apiImMessages } = fixture(platform);
  const scroll = (scrollTop: number, deltaY: number) => t.handleChatScroll({ detail: { scrollTop, deltaY } });
  const body = { scrollTop: 25 };
  const Gestures = loadUtsClass("pages/message/components/chat-view-runtime/chat-gestures.uts", "ChatGestures", {
    ...chatTimelineImports, uni: { ...chatTimelineImports.uni, hideKeyboard: vi.fn(), getElementById: () => body },
    chatMoreDrawerShown: { value: false }, resetChatSwipeClickGuard: vi.fn(), startChatVideoBackSwipe: vi.fn(), finishChatVideoBackSwipe: vi.fn(), markChatSwipeClickSwallowed: vi.fn(), AndroidChatBodyTouchLock: { setLocked: vi.fn(), stopFling: () => false },
  }, platform);
  const gestures = new Gestures({ timeline: t, keyboard: { dismissInputLift: vi.fn() }, messageActions: { inlineSelectMessageId: { value: "" } } });
  const cancel = vi.spyOn(t, "cancelSettle");
  await t.handleLoadOlder(true);
  t.listSettled.value = true;
  await t.handleLoadOlder(true);
  scroll(0, 0);
  scroll(10, -1);
  expect(apiImMessages).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
  scroll(25, 15);
  const touch = (x: number, y: number, identifier: number) => ({ screenX: x, screenY: y, clientX: x, clientY: y, identifier });
  if (platform === "APP-HARMONY") {
    const drawer = vi.fn();
    gestures.moreDrawerRef.value = { $callMethod: drawer };
    gestures.handleBodyTouchStart({ touches: [touch(100, 200, 1)] });
    await t.handleLoadOlder(true);
    scroll(24, 1);
    const preventDefault = vi.fn();
    gestures.handlePageTouchMove({ touches: [touch(30, 212, 1)], preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(drawer).toHaveBeenCalledWith("beginOpenDrag");
    expect(gestures.moreDrawerBodyDirection).toBe("vertical");
    expect(body.scrollTop).toBe(25);
    await t.handleLoadOlder(true);
    const loadOlder = vi.spyOn(t, "handleLoadOlder");
    scroll(0, 24);
    expect(loadOlder).not.toHaveBeenCalled();
    expect(apiImMessages).not.toHaveBeenCalled();
    gestures.handlePageTouchEnd({ touches: [], changedTouches: [touch(30, 212, 1)] });
    body.scrollTop = 0;
    expect(gestures.keepHarmonyDrawerBodyPosition()).toBe(true);
    expect(body.scrollTop).toBe(25);
    expect(apiImMessages).not.toHaveBeenCalled();
    scroll(25, -25);
  }
  gestures.handleBodyTouchStart({ touches: [touch(100, 200, 2)] });
  scroll(25, 0);
  expect(apiImMessages).not.toHaveBeenCalled();
  if (platform === "APP-HARMONY") {
    expect(gestures.keepHarmonyDrawerBodyPosition()).toBe(false);
    gestures.handlePageTouchMove({ touches: [touch(103, 225, 2)] });
  }
  scroll(130, 105);
  scroll(35, -95);
  await vi.advanceTimersByTimeAsync(0);
  await t.handleLoadOlder(true);
  expect(apiImMessages.mock.calls).toEqual([["test", 10, 80]]);
  await t.handleLoadOlder(false);
  expect(apiImMessages).toHaveBeenCalledTimes(2);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 触顶事件支持真实触摸，隐藏后及程序定位不沿用旧手势", async platform => {
  const { timeline: t, apiImMessages } = fixture(platform);
  t.listSettled.value = true;
  t.shouldPullHistoryFromTop();
  t.cancelChatScrollSettle();
  await t.handleLoadOlder(true);
  expect(apiImMessages).not.toHaveBeenCalled();
  t.shouldPullHistoryFromTop();
  await t.handleLoadOlder(true);
  expect(apiImMessages).toHaveBeenCalledTimes(1);
  t.shouldPullHistoryFromTop();
  t.scrollToAnchorWithSettle("msg-10");
  await t.handleLoadOlder(true);
  expect(apiImMessages).toHaveBeenCalledTimes(1);
  t.shouldPullHistoryFromTop();
  await vi.advanceTimersByTimeAsync(3000);
  await t.handleLoadOlder(true);
  expect(apiImMessages).toHaveBeenCalledTimes(1);
});

const older = { code: 0, data: { hasMore: true, records: [{ msgId: "9", seq: 9, convId: "test" }] } };

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])('%s 靠近顶部提前请求一页，触顶复用在途请求并保护可见位置', async platform => {
  const { timeline: t, apiImMessages, preserve } = fixture(platform, older);
  let respond!: (value: unknown) => void;
  apiImMessages.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  t.listSettled.value = true;
  t.chatLastScrollTop = 3100;
  t.shouldPullHistoryFromTop();
  const sign = platform === "APP-HARMONY" ? 1 : -1;
  t.handleChatScroll({ detail: { scrollTop: 3000, deltaY: sign * 100 } });
  expect(apiImMessages.mock.calls).toEqual([["test", 10, 80]]);
  t.handleChatScroll({ detail: { scrollTop: 400, deltaY: sign * 2600 } });
  t.handleChatScroll({ detail: { scrollTop: 300, deltaY: sign * 100 } });
  expect(apiImMessages.mock.calls).toEqual([["test", 10, 80]]);
  expect(t.messages.value.map(row => row.msgId)).toEqual(["10"]);
  t.handleChatScroll({ detail: { scrollTop: 0, deltaY: sign * 300 } });
  expect(apiImMessages).toHaveBeenCalledTimes(1);
  respond(older);
  await vi.advanceTimersByTimeAsync(0);
  expect(t.messages.value.map(row => row.msgId)).toEqual(["9", "10"]);
  expect(preserve).toHaveBeenCalledOnce();
});

it.each(["停稳前", "停稳后"])("%s收到预取结果都不移动视口，触顶才合并", async timing => {
  const platform = "APP-HARMONY";
  const { timeline: t, apiImMessages, preserve } = fixture(platform, older);
  let respond!: (value: unknown) => void;
  apiImMessages.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  t.view.media = { refreshChatWindowMedia: vi.fn(), harmonyAvaHeldIds: new Set() };
  t.updateChatWindow = vi.fn();
  t.listSettled.value = true;
  t.chatLastScrollTop = 500;
  t.shouldPullHistoryFromTop();
  t.handleChatScroll({ detail: { scrollTop: 600, deltaY: -100 } });
  t.handleChatScroll({ detail: { scrollTop: 600, deltaY: 0 } });
  expect(apiImMessages).not.toHaveBeenCalled();
  t.handleChatScroll({ detail: { scrollTop: 400, deltaY: 200 } });
  expect(apiImMessages).toHaveBeenCalledOnce();
  if (timing === "停稳前") respond(older);
  await vi.advanceTimersByTimeAsync(100);
  expect(t.messages.value.map(row => row.msgId)).toEqual(["10"]);
  await vi.advanceTimersByTimeAsync(60);
  if (timing === "停稳后") {
    respond(older);
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(t.messages.value.map(row => row.msgId)).toEqual(["10"]);
  t.handleChatScroll({ detail: { scrollTop: 0, deltaY: 400 } });
  await vi.advanceTimersByTimeAsync(0);
  expect(t.messages.value.map(row => row.msgId)).toEqual(["9", "10"]);
  expect(apiImMessages).toHaveBeenCalledTimes(1);
  expect(preserve).toHaveBeenCalledOnce();
});

it("鸿蒙连续上翻每个游标只请求一次，前插校正和到顶后的手势不多取一页", async () => {
  const { timeline: t, apiImMessages } = fixture("APP-HARMONY", older);
  apiImMessages.mockResolvedValueOnce(older).mockResolvedValueOnce({
    code: 0, data: { hasMore: false, records: [{ msgId: "8", seq: 8, convId: "test" }] },
  });
  t.listSettled.value = true;
  const scroll = (top: number) => t.handleChatScroll({ detail: { scrollTop: top, deltaY: t.chatLastScrollTop - top } });
  for (const cursor of [10, 9]) {
    scroll(3200);
    scroll(3150);
    expect(apiImMessages).toHaveBeenCalledTimes(10 - cursor);
    t.shouldPullHistoryFromTop();
    scroll(3000);
    scroll(2400);
    expect(apiImMessages).toHaveBeenLastCalledWith("test", cursor, 80);
    scroll(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.messages.value[0].seq).toBe(cursor - 1);
  }
  scroll(3200);
  t.shouldPullHistoryFromTop();
  scroll(2000);
  scroll(0);
  await vi.advanceTimersByTimeAsync(0);
  expect(apiImMessages.mock.calls).toEqual([["test", 10, 80], ["test", 9, 80]]);
});

it("预取失败或数据版本变更时触顶重新请求", async () => {
  for (const invalidated of [false, true]) {
    const { timeline: t, apiImMessages, setDeleteVersion } = fixture("APP-ANDROID", older);
    apiImMessages.mockResolvedValueOnce(invalidated ? older : { code: 503 });
    t.listSettled.value = true;
    t.shouldPullHistoryFromTop();
    t.handleChatScroll({ detail: { scrollTop: 400, deltaY: -100 } });
    await Promise.resolve();
    if (invalidated) setDeleteVersion(1);
    t.handleChatScroll({ detail: { scrollTop: 0, deltaY: -400 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.messages.value.map(row => row.msgId)).toEqual(["9", "10"]);
    expect(apiImMessages).toHaveBeenCalledTimes(2);
  }
});

function interruptLoad(platform: string) {
  const { timeline: t, apiImMessages, preserve, session } = fixture(platform, older);
  let respond!: (value: unknown) => void;
  apiImMessages.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  t.listSettled.value = true;
  const first = t.handleLoadOlder();
  t.suspendHistoryForHide();
  t.releasePrependAnchor();
  if (platform === "APP-IOS") t.releaseHistoryLock("hide");
  session.pageVisible = false;
  return { t, session, apiImMessages, preserve, finish: () => { respond(older); return first; } };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 隐藏期间的上翻响应不前插，返回顶部后用新锚点重试", async platform => {
  const { t, session, apiImMessages, preserve, finish } = interruptLoad(platform);
  await finish();
  expect(t.messages.value.map(row => row.msgId)).toEqual(["10"]);
  expect(preserve).not.toHaveBeenCalled();
  expect(apiImMessages).toHaveBeenCalledTimes(1);
  session.pageVisible = true;
  t.resumeInterruptedHistory();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.messages.value.map(row => row.msgId)).toEqual(["9", "10"]);
  expect(apiImMessages).toHaveBeenCalledTimes(2);
  expect(preserve).toHaveBeenCalledOnce();
});

it.each(["APP-ANDROID", "APP-IOS"])("%s 恢复后旧请求才返回，用户已滚离顶部时不重试", async platform => {
  const { t, session, apiImMessages, preserve, finish } = interruptLoad(platform);
  session.pageVisible = true;
  t.chatLastScrollTop = 200;
  t.resumeInterruptedHistory();
  await finish();
  expect(t.messages.value.map(row => row.msgId)).toEqual(["10"]);
  expect(apiImMessages).toHaveBeenCalledTimes(1);
  expect(preserve).not.toHaveBeenCalled();
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 回到顶部后旧请求才返回时只用新请求前插", async platform => {
  const { t, session, apiImMessages, preserve, finish } = interruptLoad(platform);
  session.pageVisible = true;
  t.resumeInterruptedHistory();
  expect(apiImMessages).toHaveBeenCalledTimes(1);
  await finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.messages.value.map(row => row.msgId)).toEqual(["9", "10"]);
  expect(apiImMessages).toHaveBeenCalledTimes(2);
  expect(preserve).toHaveBeenCalledOnce();
});

it.each(["APP-ANDROID", "APP-IOS"])("%s 等待搜索定位时不自动重试上翻", async platform => {
  const { t, session, apiImMessages, preserve, finish } = interruptLoad(platform);
  session.pageVisible = true;
  t.pendingJumpId = "target";
  await finish();
  expect(t.messages.value.map(row => row.msgId)).toEqual(["10"]);
  expect(apiImMessages).toHaveBeenCalledTimes(1);
  expect(preserve).not.toHaveBeenCalled();
});

it.each([{ code: 503 }, { code: 0, data: null }, { code: 0, data: { records: [] } }])(
  "iOS 无需校正位置时，普通翻页和定位回翻均立即解锁 %j", async reply => {
    const { timeline: t, preserve } = fixture("APP-IOS", reply);
    t.listSettled.value = true;
    await t.handleLoadOlder();
    expect(t.historyLock.value).toBe(false);
    await t.runLocatedPage(10);
    expect(t.historyLock.value).toBe(false);
    expect(preserve).not.toHaveBeenCalled();
  });

it("iOS 真实前插保留交互锁至锚点稳定，下一次翻页失败可立即重试", async () => {
  const { timeline: t, preserve, apiImMessages } = fixture("APP-IOS", older);
  t.listSettled.value = true;
  await t.handleLoadOlder();
  expect(t.messages.value.map(row => row.msgId)).toEqual(["9", "10"]);
  expect(t.historyLock.value).toBe(true);
  await t.handleLoadOlder();
  expect(apiImMessages).toHaveBeenCalledOnce();
  preserve.mock.calls[0][2]("stable");
  expect(t.historyLock.value).toBe(false);
  apiImMessages.mockResolvedValueOnce({ code: 503 });
  await t.handleLoadOlder();
  expect(t.historyLock.value).toBe(false);
  expect(apiImMessages).toHaveBeenLastCalledWith("test", 9, 80);
});

it("iOS 交互锁超时同时取消等待中的位置校正，交还触摸控制权", async () => {
  const { timeline: t, preserve } = fixture("APP-IOS", older);
  const cancel = vi.fn();
  preserve.mockReturnValueOnce(cancel);
  t.listSettled.value = true;
  await t.handleLoadOlder();
  expect(t.historyLock.value).toBe(true);
  await vi.advanceTimersByTimeAsync(2500);
  expect(t.historyLock.value).toBe(false);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("iOS 锚点节点不可用时退回普通定位，保留新增消息且不阻挡手势", async () => {
  const { timeline: t, preserve } = fixture("APP-IOS", older);
  t.scrollToAnchorWithSettle = vi.fn();
  preserve.mockReturnValueOnce(null);
  await t.handleLoadOlder();
  expect(t.messages.value[0].msgId).toBe("9");
  expect(t.scrollToAnchorWithSettle).toHaveBeenCalledWith("msg-10");
  expect(t.historyLock.value).toBe(false);
});

it("iOS 快速退群时原生页已卸载，放弃位置快照并继续使在途翻页失效", () => {
  const getElementById = vi.fn(() => { throw new TypeError("native page detached"); });
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
    uni: { getWindowInfo: () => ({ windowHeight: 800 }), getElementById },
  }, "APP-IOS");
  const scheduleChatUiTimeout = vi.fn();
  const t = new Timeline({ session: { isChatActive: () => true, scheduleChatUiTimeout } });
  t.listSettled.value = true;
  t.messages.value = [Object.assign(new ImMsgRow(), { msgId: "10" })];
  t.chatRenderWindow.value.end = 1;
  t.chatLastScrollTop = 1032;
  t.resumeRowId = "9";
  const revision = t.historyVisibilityRevision;
  t.suspendHistoryForHide();
  expect(getElementById).toHaveBeenCalled();
  expect(t.historyVisibilityRevision).toBeGreaterThan(revision);
  t.restoreVisibleRow();
  expect(scheduleChatUiTimeout).not.toHaveBeenCalled();
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 恢复时只补偿原行的偏移，触摸后不再校正", platform => {
  const timers: (() => void)[] = [];
  const boxes = new Map([
    ["im-chat-body", { top: 100, height: 640 }], ["chat-bottom", { top: 3000, height: 1 }],
    ["chat-window-origin", { top: -900, height: 0 }], ["msg-10", { top: 52, height: 170 }],
  ]);
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
    uni: { getWindowInfo: () => ({ windowHeight: 800 }), getElementById: (id: string) =>
      boxes.has(id) ? { getBoundingClientRect: () => boxes.get(id) } : null },
  }, platform);
  const t = new Timeline({ session: { isChatActive: () => true, scheduleChatUiTimeout: (fn: () => void) => timers.push(fn) } });
  t.listSettled.value = true;
  t.messages.value = [Object.assign(new ImMsgRow(), { msgId: "10" })];
  t.chatRenderWindow.value.end = 1;
  t.chatRowsOrigin = 32;
  t.chatLastScrollTop = 1032;
  t.suspendHistoryForHide();
  t.restoreVisibleRow();
  timers[0]();
  expect(t.resumeScrollTop.value).toBe(0);
  boxes.get("msg-10")!.top += 70;
  timers[1]();
  expect(t.resumeScrollTop.value).toBe(1102);
  t.suspendHistoryForHide();
  t.restoreVisibleRow();
  t.shouldPullHistoryFromTop();
  boxes.get("msg-10")!.top += 120;
  timers[2]();
  timers[3]();
  expect(t.resumeScrollTop.value).toBe(1102);
});

it.each([0, 600])("安卓前插前只终止仍在旧页顶的惯性，滚动距离 %i", async top => {
  const { timeline: t, stopFling } = fixture("APP-ANDROID", older);
  t.listSettled.value = true;
  t.chatScrolling.value = true;
  t.chatLastScrollTop = top;
  await t.handleLoadOlder();
  expect(t.messages.value[0].msgId).toBe("9");
  expect(stopFling).toHaveBeenCalledTimes(top === 0 ? 1 : 0);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 翻页中反向滚动，按回包时的首条可见消息安装守卫和渲染窗口", async platform => {
  const { timeline: t, apiImMessages, preserve } = fixture(platform, older, "content-msg-11");
  const second = Object.assign(new ImMsgRow(), { msgId: "11", seq: 11 });
  t.messages.value.push(second);
  let visible = t.messages.value[0];
  t.firstVisibleRowKey = () => visible;
  let reply!: (value: unknown) => void;
  apiImMessages.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
  t.listSettled.value = true;
  t.nearChatBottom.value = true;
  const pending = t.handleLoadOlder();
  expect(t.nearChatBottom.value).toBe(false);
  visible = second;
  reply(older);
  await pending;
  expect(t.messages.value.map(r => r.msgId)).toEqual(["9", "10", "11"]);
  // 时间分隔条是行首子节点，插入同一时段的消息后会消失，正文锚点仍然保留。
  expect(preserve.mock.calls[0][1]).toBe("content-msg-11");
  expect(t.putChatAnchorInWindow).toHaveBeenCalledWith("msg-11");
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 主动返回最新以后，迟到的历史页不能再移动窗口", async platform => {
  const { timeline: t, apiImMessages, preserve } = fixture(platform);
  let reply!: (value: unknown) => void;
  apiImMessages.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
  t.listSettled.value = true;
  const pending = t.handleLoadOlder();
  t.scrollToBottom();
  reply(older);
  await pending;
  expect(preserve).not.toHaveBeenCalled();
  expect(t.messages.value.map(r => r.msgId)).toEqual(["10"]);
  expect(t.scrollAnchor.value).toBe("chat-bottom");
  expect(t.historyLock.value).toBe(false);
});

it("iOS 翻页与窗口同时定位，保留正文屏内偏移，不再二次补一整页", async () => {
  let y = 0;
  let height = 900;
  let contentOffset = 76;
  const writes: number[] = [];
  const body = {
    getBoundingClientRect: () => ({ top: 100, height: 640 }),
    get scrollHeight() { return height; },
    get scrollTop() { return y; },
    set scrollTop(value: number) { writes.push(value); y = value; },
  };
  const content = { getBoundingClientRect: () => ({ top: 100 + contentOffset - y, height: 120 }) };
  const uni = { ...chatTimelineImports.uni, getElementById: (id: string) =>
    id === "im-chat-body" ? body : id === "content-msg-10" ? content : null };
  const preserveImPrependAnchor = loadUtsClass("utils/im/imPrependAnchor.uts", "preserveImPrependAnchor", { uni }, "APP-IOS");
  const preserveIosChatPosition = vi.fn();
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}), preserveImPrependAnchor, preserveIosChatPosition, uni,
  }, "APP-IOS");
  const t = new Timeline({ session: { isChatActive: () => true }, presentation: { dividerTimeOf: () => "" } });
  t.updateChatWindow = vi.fn();
  t.chatRowsOrigin = 42;
  t.entryUserTouched = true;
  t.historyLock.value = true;
  const after = t.engagePrependAnchor("msg-10");
  expect(preserveIosChatPosition).toHaveBeenCalledWith(body, content);
  t.chatRowIndices.set("10", 2);
  t.chatRowOffsets.replace([500, 600, 120]);
  after();
  expect(t.resumeScrollTop.value).toBe(1066);
  y = t.resumeScrollTop.value;
  height += 1066;
  contentOffset += 1066;
  await vi.advanceTimersByTimeAsync(16);
  expect(writes).toEqual([]);
  contentOffset += 30;
  height += 30;
  await vi.advanceTimersByTimeAsync(128);
  expect(writes).toEqual([1096]);
  expect(t.historyLock.value).toBe(false);
  expect(t.chatLastScrollTop).toBe(1096);
});

it.each([false, true])("鸿蒙前插先补位，正文实测后修正，再次触摸取消剩余补偿（列表已绑定 %s）", bound => {
  const boxes = new Map([
    ["im-chat-body", { top: 100, height: 640 }],
    ["content-msg-10", { top: 176, height: 120 }],
    ["chat-window-origin", { top: 142, height: 0 }],
  ]);
  const timers: (() => void)[] = [];
  const element = (id: string) => ({
    isConnected: true, getAttribute: () => id, getBoundingClientRect: () => boxes.get(id),
  });
  const lookup = vi.fn((id: string) => boxes.has(id) ? element(id) : null);
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
    preserveImPrependAnchor: () => null,
    uni: { ...chatTimelineImports.uni, getElementById: lookup },
  }, "APP-HARMONY");
  const t = new Timeline({
    session: { isChatActive: () => true, scheduleChatUiTimeout: (fn: () => void) => timers.push(fn) },
    presentation: { dividerTimeOf: () => "" },
  });
  if (bound) {
    const row = { ...element("msg-10"), children: [element("content-msg-10")] };
    const body = { ...element("im-chat-body"), children: [element("chat-window-origin")] };
    t.chatListElement = { isConnected: true, parentElement: body, children: [{ children: [row] }] };
  }
  t.chatRowsOrigin = 42;
  t.listSettled.value = true;
  const after = t.engagePrependAnchor("msg-10");
  // 新窗口前插两条，时间分隔条消失；真实排版比原先估计多出 30px。
  t.chatRowIndices.set("10", 2);
  t.chatRowOffsets.replace([500, 600, 120]);
  after();
  expect(t.resumeScrollTop.value).toBe(1066);
  expect(t.scrollAnchor.value).toBe("");
  boxes.get("chat-window-origin")!.top = 142 - 1066;
  boxes.get("content-msg-10")!.top = 206;
  timers[0]();
  expect(t.resumeScrollTop.value).toBe(1096);
  t.releasePrependAnchor();
  boxes.get("content-msg-10")!.top += 400;
  timers[1]();
  expect(t.resumeScrollTop.value).toBe(1096);
  if (bound) expect(lookup).not.toHaveBeenCalled();
});

it.each([false, true])("鸿蒙前插只修正新布局的差值，提前收到旧布局回调 %s，连续上翻不被旧坐标拉回", early => {
  const boxes = new Map([
    ["im-chat-body", { top: 100, height: 640 }],
    ["content-msg-10", { top: 176, height: 120 }],
    ["chat-window-origin", { top: 142, height: 0 }],
  ]);
  const timers: (() => void)[] = [];
  const renderCallbacks: (() => void)[] = [];
  const nativeScrollTo = vi.fn();
  const element = (id: string) => ({
    isConnected: true, getAttribute: () => id, getBoundingClientRect: () => boxes.get(id),
    ...(id === "im-chat-body" ? {
      scroller: { scrollTo: nativeScrollTo },
      page: { document: { waitNativeRender: (fn: () => void) => renderCallbacks.push(fn) } },
    } : {}),
  });
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, nextTick: vi.fn(), createListDiagnosticPerformance: () => ({ scroll: vi.fn(), observeWindowFlush: vi.fn() }),
    preserveImPrependAnchor: () => null,
    uni: { ...chatTimelineImports.uni, getElementById: (id: string) => boxes.has(id) ? element(id) : null },
  }, "APP-HARMONY");
  const t = new Timeline({
    session: { isChatActive: () => true, scheduleChatUiTimeout: (fn: () => void) => timers.push(fn) },
    presentation: { dividerTimeOf: () => "" },
    gestures: { cancelChatRowPress: vi.fn() },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn(), restoreCachedChatWindowRow: vi.fn() },
  });
  t.chatRowsOrigin = 42;
  t.chatLastScrollTop = 20;
  t.chatScrolling.value = true;
  t.chatScrollDirection = -1;
  t.chatLastScrollAt = Date.now() - 16;
  t.listSettled.value = true;
  t.messages.value = [Object.assign(new ImMsgRow(), { msgId: "10", seq: 10 })];
  const after = t.engagePrependAnchor("msg-10");
  t.messages.value = [
    Object.assign(new ImMsgRow(), { msgId: "8", seq: 8 }),
    Object.assign(new ImMsgRow(), { msgId: "9", seq: 9 }),
    Object.assign(new ImMsgRow(), { msgId: "10", seq: 10 }),
  ];
  t.chatMeasuredHeights.set("8", 500);
  t.chatMeasuredHeights.set("9", 600);
  t.chatMeasuredHeights.set("10", 120);
  t.putChatAnchorInWindow("msg-10");
  after();
  // pre-layout 只更新 resumeScrollTop，不提前覆盖 chatLastScrollTop 以防旧高度截断后窗口脱节。
  expect(t.resumeScrollTop.value).toBe(1066);
  expect(t.chatLastScrollTop).toBe(20);
  expect(renderCallbacks).toHaveLength(1);
  if (early) {
    renderCallbacks[0]();
    expect(nativeScrollTo).not.toHaveBeenCalled();
  }
  // 连续上滑的 touchstart 不应取消正在进行的翻页补偿。
  t.shouldPullHistoryFromTop();
  boxes.get("chat-window-origin")!.top = 142 - 1066;
  boxes.get("content-msg-10")!.top = 206;
  renderCallbacks[0]();
  expect(nativeScrollTo).toHaveBeenCalledWith({ xOffset: 0, yOffset: 1096, animation: false });
  expect(t.resumeScrollTop.value).toBe(1096);
  expect(t.chatLastScrollTop).toBe(1096);
  expect(t.chatScrollDirection).toBe(0);
  t.handleChatScroll({ detail: { scrollTop: t.resumeScrollTop.value, deltaY: 0 } });
  expect(t.chatScrollDirection).toBe(0);
  const win = t.chatRenderWindow.value;
  expect(win.start).toBeLessThanOrEqual(2);
  expect(win.end).toBeGreaterThan(2);
  // 原生已经完成对齐。延时复核时手指又上翻了 22px，正文和原点一起移动。
  boxes.get("chat-window-origin")!.top = 142 - 1096;
  boxes.get("content-msg-10")!.top = 176;
  if (!early) timers[0]();
  boxes.get("chat-window-origin")!.top += 22;
  boxes.get("content-msg-10")!.top += 22;
  timers[1]();
  expect(nativeScrollTo).toHaveBeenCalledTimes(1);
  // 同时有 10px 的内容增高，只补差值，保留手指的 22px。
  boxes.get("content-msg-10")!.top += 10;
  timers[1]();
  expect(nativeScrollTo).toHaveBeenLastCalledWith({ xOffset: 0, yOffset: 1084, animation: false });
  expect(t.resumeScrollTop.value).toBe(1084);
  // 主动回到最新会取消剩余补偿。
  t.scrollToBottom();
  boxes.get("content-msg-10")!.top += 400;
  timers[0]();
  expect(t.resumeScrollTop.value).toBe(1084);
});

it.each([true, false])("iOS 触顶等旧窗口提交后再插入，等待时离页=%s", async hidden => {
  const { timeline: t, session, preserve } = fixture("APP-IOS", older);
  t.listSettled.value = true;
  t.entryUserTouched = true;
  t.chatScrolling.value = true;
  const pending = t.handleLoadOlder();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.historyLock.value).toBe(true);
  expect(t.messages.value.map(row => row.msgId)).toEqual(["10"]);
  expect(preserve).not.toHaveBeenCalled();
  if (hidden) {
    t.suspendHistoryForHide();
    session.pageVisible = false;
  }
  await vi.advanceTimersByTimeAsync(32);
  await pending;
  expect(t.messages.value.map(row => row.msgId)).toEqual(hidden ? ["10"] : ["9", "10"]);
  expect(preserve).toHaveBeenCalledTimes(hidden ? 0 : 1);
  if (!hidden) preserve.mock.calls[0][2]("stable");
  expect(t.historyLock.value).toBe(false);
});

it.each(["正常布局", "范围截断", "已切走", "旧帧读数", "布局前继续滑动", "排版后拖动", "图片增高并拖动", "反向拖动", "上方缩短"])("鸿蒙前插 80 条，第二个手势和旧滚动回调不能把 #0447 换成 #0367（%s）", mode => {
  const layout: (() => void)[] = [], rendered: (() => void)[] = [], timers: (() => void)[] = [];
  // 旧树还显示最后一次滑动前的位置，原生在本轮提交时已经到顶。
  let nativeOffset = mode === "布局前继续滑动" ? 80 : 0;
  const scrollTo = vi.fn();
  const body = {
    getBoundingClientRect: () => ({ top: 100, height: 640 }), scroller: { scrollTo, currentOffset: () => ({ yOffset: nativeOffset }) },
    page: { document: {
      requestRenderQueue: (fn: () => void) => layout.push(fn),
      waitNativeRender: (fn: () => void) => rendered.push(fn),
    } },
  };
  let offset = mode === "旧帧读数" || mode === "布局前继续滑动" ? 80 : 0, addedHeight = 0;
  const nodes = new Map<string, unknown>([
    ["im-chat-body", body],
    ["chat-window-origin", { getBoundingClientRect: () => ({ top: 142 - offset, height: 0 }) }],
    ["content-msg-447", { getBoundingClientRect: () => ({ top: 142 + addedHeight - offset, height: 120 }) }],
  ]);
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, preserveImPrependAnchor: () => null,
    createListDiagnosticPerformance: () => ({ scroll: vi.fn(), observeWindowFlush: vi.fn() }),
    nextTick: (fn: () => void) => fn(),
    uni: { ...chatTimelineImports.uni, getElementById: (id: string) => nodes.get(id) ?? null },
  }, "APP-HARMONY");
  const t = new Timeline({
    session: { isChatActive: () => true, scheduleChatUiTimeout: (fn: () => void) => timers.push(fn) },
    presentation: { dividerTimeOf: () => "" }, gestures: { cancelChatRowPress: vi.fn() },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn(), restoreCachedChatWindowRow: vi.fn() },
  });
  t.chatRowsOrigin = 42;
  t.chatViewport = 640;
  t.listSettled.value = t.chatScrolling.value = t.entryUserTouched = true;
  t.loadingOlder.value = true;
  t.entryFollowLatest = false;
  const rows = Array.from({ length: 100 }, (_, i) => Object.assign(new ImMsgRow(), { msgId: String(i + 367), seq: i + 367 }));
  t.messages.value = rows.slice(80);
  const after = t.engagePrependAnchor("msg-447");
  t.messages.value = rows;
  rows.forEach(row => t.chatMeasuredHeights.set(row.msgId, 120));
  t.putChatAnchorInWindow("msg-447");
  after();
  t.loadingOlder.value = false;
  // 下一次触摸先于上一帧布局，原生还在旧页的顶部。
  t.shouldPullHistoryFromTop();
  t.handleChatScroll({ detail: { scrollTop: 0, deltaY: 0 } });
  t.updateChatWindow();
  expect(t.isChatRowDetailed("447")).toBe(true);
  expect(t.isChatRowDetailed("367")).toBe(false);
  expect(scrollTo).not.toHaveBeenCalled();
  expect(t.resumeScrollTop.value).toBe(0);
  if (mode == "已切走") t.releasePrependAnchor();
  expect(layout).toHaveLength(1);
  nativeOffset = 0;
  layout[0]();
  if (mode == "已切走") {
    expect(scrollTo).not.toHaveBeenCalled();
    return;
  }
  // #0367 的位置在原生定位之后、首个新布局回调之前又随手势移动。
  // 原生比节点坐标多走的 52px 也必须保留。补偿只能包括行高变化。
  const drag = mode === "排版后拖动" ? 385 : mode === "图片增高并拖动" ? 320 :
    mode === "反向拖动" ? -60 : mode === "上方缩短" ? 110 : 0;
  const change = mode === "图片增高并拖动" ? 43 : mode === "上方缩短" ? -38 : 0;
  const projected = 80 * 120;
  addedHeight = projected + change;
  nativeOffset = mode === "范围截断" ? 5000 : projected - drag;
  offset = nativeOffset + (mode === "图片增高并拖动" ? 52 : 0);
  expect(scrollTo).toHaveBeenCalledWith({ xOffset: 0, yOffset: projected, animation: false });
  rendered.forEach(fn => fn());
  const adjusted = mode === "范围截断" || change !== 0;
  expect(scrollTo).toHaveBeenCalledTimes(adjusted ? 2 : 1);
  const expected = addedHeight - drag;
  if (adjusted) expect(scrollTo).toHaveBeenLastCalledWith({ xOffset: 0, yOffset: expected, animation: false });
  nativeOffset = offset = expected;
  timers.forEach(fn => fn());
  expect(scrollTo).toHaveBeenCalledTimes(adjusted ? 2 : 1);
  expect(t.resumeScrollTop.value).toBe(0);
  expect(t.chatLastScrollTop).toBe(expected);
  // 已经对齐，不再锁住新手势的换窗。
  t.handleChatScroll({ detail: { scrollTop: offset - 3000, deltaY: 3000 } });
  expect(t.isChatRowDetailed("422")).toBe(true);
});

it.each(["正常", "离页", "回调缺失"])("鸿蒙预取命中先等旧页排版，再按当前正文前插（%s）", async mode => {
  const { timeline: t, session, preserve } = fixture("APP-HARMONY", older);
  const callbacks: (() => void)[] = [];
  const body = {
    getAttribute: () => "im-chat-body", getBoundingClientRect: () => ({ top: 0, height: 640 }),
    page: { document: { waitNativeRender: (fn: () => void) => callbacks.push(fn) } },
    children: [],
  };
  t.chatListElement = { isConnected: true, children: [], parentElement: body };
  t.listSettled.value = t.entryUserTouched = t.chatScrolling.value = true;
  const pending = t.handleLoadOlder();
  await vi.advanceTimersByTimeAsync(0);
  expect(t.messages.value.map(row => row.msgId)).toEqual(["10"]);
  expect(callbacks).toHaveLength(1);
  if (mode == "离页") {
    t.suspendHistoryForHide();
    session.pageVisible = false;
  }
  if (mode == "回调缺失") await vi.advanceTimersByTimeAsync(150);
  else callbacks[0]();
  await pending;
  expect(t.messages.value.map(row => row.msgId)).toEqual(mode == "离页" ? ["10"] : ["9", "10"]);
  expect(preserve).toHaveBeenCalledTimes(mode == "离页" ? 0 : 1);
  expect(t.loadingOlder.value).toBe(false);
});

it("iOS 滚到第一条消息时扣除顶部临时留白，反向和已消费的手势不再触发翻页", () => {
  const { timeline: t } = fixture("APP-IOS");
  t.listSettled.value = true;
  t.chatRowsOrigin = 66;
  t.iosTopSlack.value = 143;
  t.chatLastScrollTop = 260;
  t.prefetchOlderHistory = vi.fn();
  const load = vi.spyOn(t, "loadOlderPage").mockResolvedValue(undefined);
  expect(t.shouldPullHistoryFromTop()).toBe(false);
  t.handleChatScroll({ detail: { scrollTop: 262, deltaY: 2 } });
  expect(load).not.toHaveBeenCalled();
  t.handleChatScroll({ detail: { scrollTop: 209, deltaY: -53 } });
  expect(load).toHaveBeenCalledOnce();
  t.handleChatScroll({ detail: { scrollTop: 206, deltaY: -3 } });
  expect(load).toHaveBeenCalledOnce();
  expect(t.shouldPullHistoryFromTop()).toBe(true);
});
