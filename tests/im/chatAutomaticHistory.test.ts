import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { chatTimelineImports, loadUtsClass } from "./runtimeHarness";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function fixture(platform: string, reply: unknown = { code: 503 }) {
  const apiImMessages = vi.fn(async () => reply);
  const preserve = vi.fn((_body: string, _row: string, done: (reason: string) => void): (() => void) | null =>
    () => done("cancel"));
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, nextTick: (fn: () => void) => Promise.resolve().then(fn),
    apiImMessages, preserveImPrependAnchor: preserve, canRecordLocalDiagnosticLogs: () => false,
    apiResCode: res => res.code, apiResData: res => res.data, SUCCESS_CODE: 0,
    readBool: (row, key) => row[key] === true, readString: (row, key) => String(row[key]),
    createListDiagnosticPerformance: () => ({ scroll: vi.fn() }),
    ChatPerformance: class { historyPage() {} },
  }, platform);
  const timeline = new Timeline({
    session: { isChatActive: () => true, pageVisible: true, isChatCurrent: () => true, convId: { value: "test" }, chatUiTimerCount: () => 0 },
    realtime: { refreshReadStatus: vi.fn() },
    presentation: { readMsgRow: row => Object.assign(new ImMsgRow(), row) },
  });
  timeline.messages.value = [Object.assign(new ImMsgRow(), { msgId: "10", seq: 10 })];
  timeline.hasMore.value = true;
  timeline.scheduleJumpLatestCheck = vi.fn();
  timeline.reportReadAuto = vi.fn();
  timeline.putChatAnchorInWindow = vi.fn();
  timeline.bindOlderLoader();
  return { timeline, apiImMessages, preserve };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 无手势的触顶和零位移不翻页，手动上翻一次只加载一页", async platform => {
  const { timeline: t, apiImMessages } = fixture(platform);
  const scroll = (scrollTop: number, deltaY: number) => t.handleChatScroll({ detail: { scrollTop, deltaY } });
  const Gestures = loadUtsClass("pages/message/components/chat-view-runtime/chat-gestures.uts", "ChatGestures", {
    ...chatTimelineImports, resetChatSwipeClickGuard: vi.fn(), startChatVideoBackSwipe: vi.fn(),
  }, platform);
  const gestures = new Gestures({ timeline: t, keyboard: { dismissInputLift: vi.fn() } });
  const cancel = vi.spyOn(t, "cancelSettle");
  await t.handleLoadOlder(true);
  t.listSettled.value = true;
  await t.handleLoadOlder(true);
  scroll(0, 0);
  scroll(10, -1);
  expect(apiImMessages).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
  scroll(25, 15);
  gestures.handleBodyTouchStart({ touches: [{ screenX: 100, screenY: 200, clientX: 100, clientY: 200, identifier: 1 }] });
  scroll(25, 0);
  expect(apiImMessages).not.toHaveBeenCalled();
  scroll(130, 105);
  scroll(35, -95);
  await vi.advanceTimersByTimeAsync(0);
  await t.handleLoadOlder(true);
  expect(apiImMessages.mock.calls).toEqual([["test", 10, 40]]);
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
  expect(apiImMessages).toHaveBeenLastCalledWith("test", 9, 40);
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
