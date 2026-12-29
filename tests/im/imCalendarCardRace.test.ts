import { setImmediate as flushPromises } from "node:timers/promises";
import { noChatSnapshots } from "./runtimeHarness";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";
vi.mock("@/utils/i18n", () => ({ emptyI18nParams: () => ({}), t: () => "" }));
import { parseImCalendarCard, ImCalendarCardView } from "@/utils/im/imCalendarCard";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

it("日程详情为空时说明内容不存在，重试中显示加载并恢复正常内容", async () => {
  const response = deferred<unknown>();
  const detail = vi.fn().mockResolvedValueOnce({ code: "0000", data: null }).mockReturnValueOnce(response.promise);
  const source = readFileSync("components/im-message-cards/chat-calendar-ref-card.uvue", "utf8").split('<script setup lang="uts">')[1].split("</script>")[0]
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, "");
  const code = transformSync(source, { loader: "ts" }).code;
  const scope = {
    ...noChatSnapshots,
    readChatSnapshot: () => ({ id: "2", category: "WORK", title: "上次日程" }),
    dropChatSnapshot: vi.fn(),
    computed: (fn: () => unknown) => ({ get value() { return fn(); } }), ref: (value: unknown) => ({ value }), onUnmounted: () => {},
    defineProps: () => ({ dataId: "2", wireKind: "schedule", preview: null, canActivate: () => true }), defineEmits: () => () => {},
    ImCalendarCardView, parseImCalendarCard, fetchImCalendarConflicts: async () => null,
    takeCalendarPrefetch: () => null, ensureMyUserIdReady: async () => "1", resolveMyUserId: () => "1", getImSessionStamp: () => "s",
    CalendarIdReq: class { id = ""; }, apiCalendarDetail: detail, validateImVoteId: () => true,
    isApiSuccess: (r: { code: string }) => r.code === "0000", apiResData: (r: { data: unknown }) => r.data,
    apiResMessage: (r: { message?: string }) => r.message ?? "",
    eventBus: { on: () => {}, off: () => {} }, EVENT_TYPE: { ImCustomEvent: "custom" }, t: (key: string) => key,
  };
  const state = new Function(...Object.keys(scope), `${code}; return { load, retry, loading, failed, failureMessage, view };`)(...Object.values(scope));
  expect(state.view.value.title).toBe("上次日程");
  expect(state.loading.value).toBe(false);
  await flushPromises();
  expect(state.failed.value).toBe(true);
  expect(scope.dropChatSnapshot).toHaveBeenCalledWith("calendar", "2");
  expect(state.failureMessage.value).toBe("Mobile.Message.scheduleMissing");
  state.retry(); state.retry();
  expect(state.loading.value).toBe(true);
  await flushPromises();
  expect(detail).toHaveBeenCalledTimes(2);
  response.resolve({ code: "0000", data: { id: "2", category: "WORK", title: "评审" } });
  await flushPromises();
  expect(state.loading.value).toBe(false);
  expect(state.failed.value).toBe(false);
  expect(state.view.value.title).toBe("评审");
  detail.mockRejectedValueOnce(new Error("network"));
  await state.load();
  expect(state.failureMessage.value).toBe("Mobile.Message.cardLoadFailed");
  detail.mockResolvedValueOnce({ code: "403", message: "无权查看日程" });
  await state.load();
  expect(state.failureMessage.value).toBe("无权查看日程");
});

it("旧忙闲响应及卸载后的响应不能覆盖更新后的卡片", async () => {
  const first = deferred<number | null>();
  const second = deferred<number | null>();
  const third = deferred<number | null>();
  const fetchBusy = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise);
  const detail = vi.fn().mockResolvedValue({ code: "0000", data: { id: "2", category: "WORK", title: "评审", startTime: 1000, endTime: 2000 } });
  let unmount = () => {};
  const source = readFileSync("components/im-message-cards/chat-calendar-ref-card.uvue", "utf8").split('<script setup lang="uts">')[1].split("</script>")[0]
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, "");
  const code = transformSync(source, { loader: "ts" }).code;
  const scope = {
    ...noChatSnapshots,
    computed: (fn: () => unknown) => ({ get value() { return fn(); } }),
    ref: (value: unknown) => ({ value }), onUnmounted: (fn: () => void) => { unmount = fn; },
    defineProps: () => ({ dataId: "2", wireKind: "schedule", preview: null, canActivate: () => true }), defineEmits: () => () => {},
    ImCalendarCardView, parseImCalendarCard, fetchImCalendarConflicts: fetchBusy,
    takeCalendarPrefetch: () => null, ensureMyUserIdReady: async () => "1", resolveMyUserId: () => "1", getImSessionStamp: () => "s",
    CalendarIdReq: class { id = ""; }, apiCalendarDetail: detail, validateImVoteId: () => true,
    isApiSuccess: (r: { code: string }) => r.code === "0000", apiResData: (r: { data: unknown }) => r.data,
    eventBus: { on: () => {}, off: () => {} }, EVENT_TYPE: { ImCustomEvent: "custom" },
  };
  const state = new Function(...Object.keys(scope), `${code}; return { load, conflicts };`)(...Object.values(scope));
  await flushPromises();
  expect(fetchBusy).toHaveBeenCalledTimes(1);
  await state.load();
  expect(fetchBusy).toHaveBeenCalledTimes(2);
  second.resolve(0);
  await flushPromises();
  expect(state.conflicts.value).toBe(0);
  first.resolve(2);
  await Promise.resolve();
  expect(state.conflicts.value).toBe(0);
  await state.load();
  expect(state.conflicts.value).toBeNull();
  unmount();
  third.resolve(4);
  await Promise.resolve();
  expect(state.conflicts.value).toBeNull();
});

it("演示日程展示全天、本人待定、参与人数和冲突文案", async () => {
  const { imCalendarClock, imCalendarDayOffset, imCalendarSameDay } = await import("@/utils/im/imCalendarCard");
  const tomorrow = new Date();
  tomorrow.setHours(9, 0, 0, 0);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const data = { category: "WORK", title: "评审", status: "ACTIVE", allDay: true,
    startTime: tomorrow.getTime(), endTime: tomorrow.getTime() + 3600000, requireConfirmation: true,
    participants: [{ userId: "demo-user", nickName: "本人", replyStatus: "TENTATIVE" },
      ...["A", "B", "C", "D", "E"].map((name, index) => ({ userId: String(index + 1), nickName: name, replyStatus: "ACCEPTED" }))] };
  const source = readFileSync("components/im-message-cards/chat-calendar-ref-card.uvue", "utf8").split('<script setup lang="uts">')[1].split("</script>")[0]
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, "");
  const code = transformSync(source, { loader: "ts" }).code;
  const words: Record<string, string> = {
    "Mobile.CalendarCard.replyTentative": "待定", "Mobile.Discover.scheduleMine": "我",
    "Mobile.ImVote.dayTomorrow": "明天", "Mobile.Discover.scheduleAllDay": "全天",
  };
  const scope = {
    ...noChatSnapshots,
    computed: (fn: () => unknown) => ({ get value() { return fn(); } }), ref: (value: unknown) => ({ value }), onUnmounted: () => {},
    defineProps: () => ({ dataId: "demo", wireKind: "schedule", preview: data, previewConflicts: 2, canActivate: () => true }), defineEmits: () => () => {},
    ImCalendarCardView, parseImCalendarCard, imCalendarClock, imCalendarDayOffset, imCalendarSameDay,
    getImSessionStamp: () => "s", eventBus: { on: () => {}, off: () => {} }, EVENT_TYPE: { ImCustomEvent: "custom" },
    t: (key: string) => words[key] ?? key, toI18nParams: (p: Map<string, unknown>) => p,
    translate: (key: string, p: Map<string, unknown>) => key === "Mobile.CalendarCard.conflicts" ? `冲突 ${p.get("count")}` : `${p.get("name")} 等 ${p.get("count")} 人`,
  };
  const state = new Function(...Object.keys(scope), `${code}; return { timeText, statusText, participantsText, footerText };`)(...Object.values(scope));
  expect(state.timeText.value).toBe("明天 全天");
  expect(state.statusText.value).toBe("待定");
  expect(state.participantsText.value).toBe("我、A、B、C、D 等 6 人");
  expect(state.footerText.value).toBe("冲突 2");
});
