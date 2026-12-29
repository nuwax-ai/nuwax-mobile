import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { acquireImVoteCard, type ImVoteCardState } from "@/utils/im/imVoteCardState";
import eventBus from "@/utils/eventBus";
import { EVENT_TYPE } from "@/constants/event.constants";

const mock = vi.hoisted(() => ({
  read: vi.fn(), save: vi.fn(), drop: vi.fn(),
  stamp: "secret-session", request: vi.fn(), trace: vi.fn(), toast: vi.fn(),
}));
vi.mock("@/utils/im/chatSnapshots", () => ({
  readChatSnapshot: mock.read, saveChatSnapshot: mock.save, dropChatSnapshot: mock.drop,
}));
vi.mock("vue", () => ({ ref: (value: unknown) => ({ value }), nextTick: (fn: () => void) => queueMicrotask(fn) }));
vi.mock("@/utils/i18n", () => ({ emptyI18nParams: () => ({}), t: (key: string) => key }));
vi.mock("@/utils/im/imSessionScope", () => ({ getImSessionStamp: () => mock.stamp }));
vi.mock("@/servers/useRequest", () => ({ default: mock.request }));
vi.mock("@/utils/diagnostics/index", () => ({ trackDiagnostic: mock.trace }));

const id = "1931463741537304579";
const ok = { code: "0000" };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function detail(myVote: number[] = [], multiSelect = false) {
  return { ...ok, data: {
    id, title: "secret-title", status: "ACTIVE", multiSelect, myVote,
    options: [1, 2, 3].map(no => ({ no, content: "secret-" + no, count: Number(myVote.includes(no)) })),
  } };
}
function hold() {
  let resolve!: (value: unknown) => void;
  const pending = new Promise(r => { resolve = r; });
  mock.request.mockReturnValueOnce(pending);
  return resolve;
}
function push(voteId = id) {
  eventBus.emit(EVENT_TYPE.ImCustomEvent, { eventType: "vote_changed", payload: { voteId } });
}
const mounted: ImVoteCardState[] = [];
function mount(deferLoad = false) {
  const card = acquireImVoteCard(id, deferLoad);
  mounted.push(card);
  return card;
}
function unmount() { mounted.pop()!.release(); }
const submissions = () => mock.request.mock.calls.filter(([req]) => req.url == "/api/vote/submit")
  .map(([req]) => JSON.parse(req.data).optionNos);

beforeEach(() => {
  vi.resetAllMocks();
  mock.stamp = "secret-session";
  vi.stubGlobal("uni", { showToast: mock.toast });
});
afterEach(() => {
  while (mounted.length) unmount();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("本地投票立即展示，静默刷新前不提交，服务端拒绝时废弃旧内容", async () => {
  mock.read.mockReturnValueOnce(detail([1]).data);
  const finish = hold();
  const card = mount();
  expect(card.selected.value).toEqual([1]);
  expect(card.loading.value).toBe(false);
  card.cast(2);
  expect(submissions()).toEqual([]);
  finish(detail([3]));
  await tick();
  expect(card.selected.value).toEqual([3]);
  expect(mock.save).toHaveBeenCalledWith("vote", id, detail([3]).data);
  mock.request.mockResolvedValueOnce({ code: "403" });
  push();
  await tick();
  expect(card.failed.value).toBe(true);
  expect(mock.drop).toHaveBeenCalledWith("vote", id);
});

it("临时服务故障保留展示快照且不能用缓存选项提交", async () => {
  mock.read.mockReturnValueOnce(detail([1]).data);
  mock.request.mockResolvedValueOnce({ code: "503" }).mockResolvedValueOnce(detail([2]));
  const card = mount();
  await tick();
  expect(card.failed.value).toBe(false);
  expect(card.selected.value).toEqual([1]);
  expect(mock.drop).not.toHaveBeenCalled();
  card.cast(2);
  await tick();
  expect(submissions()).toEqual([]);
});

it("快速滑过的投票不发请求，停稳时仍在窗口的同一投票只查一次", async () => {
  const skipped = mount(true);
  push();
  unmount();
  skipped.startDetail();
  const a = mount(true), b = mount(true);
  a.cast(1);
  expect(a.loading.value).toBe(true);
  expect(mock.request).not.toHaveBeenCalled();
  mock.request.mockResolvedValueOnce(detail([2]));
  a.startDetail();
  b.startDetail();
  await tick();
  expect(b.selected.value).toEqual([2]);
  const returning = mount(true);
  expect(returning.loading.value).toBe(false);
  returning.startDetail();
  expect(mock.request).toHaveBeenCalledTimes(1);
});

it("静止的副本能唤起等待的首查，跨账号的延迟回调不再查旧详情", async () => {
  const previous = mount(true);
  mock.stamp = "new-session";
  previous.startDetail();
  expect(mock.request).not.toHaveBeenCalled();
  const waiting = mount(true);
  mock.request.mockResolvedValueOnce(detail([1]));
  mount();
  await tick();
  expect(waiting.selected.value).toEqual([1]);
  expect(mock.request).toHaveBeenCalledTimes(1);
});

it("投票不存在时显示原因，重试期间共享加载状态并在成功后恢复", async () => {
  mock.request.mockResolvedValueOnce({ ...ok, data: null });
  const card = mount();
  await tick();
  expect(card.failed.value).toBe(true);
  expect(card.failureMessage.value).toBe("Mobile.Message.voteMissing");
  const finish = hold();
  card.retry(); card.retry();
  expect(card.loading.value).toBe(true);
  expect(card.failed.value).toBe(false);
  expect(mock.request).toHaveBeenCalledTimes(2);
  finish(detail());
  await tick();
  expect(card.loading.value).toBe(false);
  expect(card.failed.value).toBe(false);
  expect(card.view.value.title).toBe("secret-title");
});

it("同一投票两处显示共享首查、提交后重查和推送，最后一处卸载才取消监听", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  mock.request.mockResolvedValueOnce(detail()).mockImplementationOnce(async () => {
    push();
    return ok;
  }).mockResolvedValueOnce(detail([1]));
  const a = mount(), b = mount();
  await tick();
  expect(mock.request).toHaveBeenCalledTimes(1);
  a.cast(1);
  await tick();
  expect(b.view.value.myVotes).toEqual([1]);
  expect(mock.request.mock.calls.map(([req]) => req.url)).toEqual(["/api/vote/detail", "/api/vote/submit", "/api/vote/detail"]);
  vi.setSystemTime(Date.now() + 4000);
  mock.request.mockResolvedValueOnce(detail([2]));
  push("999");
  push();
  await tick();
  expect(mock.request).toHaveBeenCalledTimes(4);
  expect(a.view.value.myVotes).toEqual([2]);
  unmount();
  mock.request.mockResolvedValueOnce(detail([3]));
  push();
  await tick();
  expect(a.view.value.myVotes).toEqual([3]);
  unmount();
  push();
  expect(mock.request).toHaveBeenCalledTimes(5);
  mock.request.mockResolvedValueOnce(detail());
  expect(mount().loading.value).toBe(true);
  await tick();
  expect(mock.request).toHaveBeenCalledTimes(6);
});

it("远端推送合并为一次补查，旧请求失败也不能吃掉排队的改票", async () => {
  mock.request.mockResolvedValueOnce(detail([1]));
  const card = mount();
  await tick();
  const older = hold();
  push();
  push();
  push();
  expect(mock.request).toHaveBeenCalledTimes(2);
  mock.request.mockResolvedValueOnce(detail([2]));
  older(detail([1]));
  await tick();
  expect(mock.request).toHaveBeenCalledTimes(3);
  expect(card.selected.value).toEqual([2]);
  const first = hold();
  card.cast(3);
  card.cast(1);
  mock.request.mockResolvedValueOnce(ok).mockResolvedValueOnce(detail([1]));
  first({ code: "503" });
  await tick();
  expect(submissions()).toEqual([[3], [1]]);
  expect(mock.toast).not.toHaveBeenCalled();
  expect(card.view.value.myVotes).toEqual([1]);
});

it("单选只串行提交首个和最终目标，刷新期间改选不会被旧详情覆盖", async () => {
  mock.request.mockResolvedValueOnce(detail());
  const card = mount();
  await tick();
  const first = hold();
  card.cast(1);
  card.cast(2);
  card.cast(3);
  expect(submissions()).toEqual([[1]]);
  expect(card.selected.value).toEqual([3]);
  mock.request.mockResolvedValueOnce(ok);
  const refresh = hold();
  first(ok);
  await tick();
  expect(submissions()).toEqual([[1], [3]]);
  card.cast(2);
  expect(card.selected.value).toEqual([2]);
  const last = hold();
  refresh(detail([3]));
  await tick();
  expect(card.selected.value).toEqual([2]);
  expect(submissions()).toEqual([[1], [3], [2]]);
  mock.request.mockResolvedValueOnce(detail([2]));
  last(ok);
  await tick();
  expect(card.view.value.myVotes).toEqual([2]);
  expect(mock.request).toHaveBeenCalledTimes(6);
});

it("多选按最新勾选累加和取消，禁止清空最后一项，回到在途目标不重复提交", async () => {
  mock.request.mockResolvedValueOnce(detail([1], true));
  const card = mount();
  await tick();
  const first = hold();
  card.cast(1);
  card.cast(2);
  card.cast(3);
  expect(card.selected.value).toEqual([1, 2, 3]);
  card.cast(3);
  mock.request.mockResolvedValueOnce(detail([1, 2], true));
  first(ok);
  await tick();
  expect(submissions()).toEqual([[1, 2]]);
  expect(card.selected.value).toEqual([1, 2]);
});

it("失败时以重查结果纠正勾选，重查失败可重试，鸿蒙日志只写固定字段", async () => {
  const write = vi.fn();
  const track = loadUtsClass("utils/diagnostics/events.uts", "trackDiagnostic", {
    canRecordLocalDiagnosticLogs: () => true, recordPortableDiagnosticEvent: write,
    getCurrentPages: () => [{ route: "pages/message/chat" }],
  }, "APP-HARMONY");
  mock.trace.mockImplementation(track);
  mock.request.mockResolvedValueOnce(detail([1])).mockRejectedValueOnce(new Error("secret-network"))
    .mockResolvedValueOnce(detail([1])).mockResolvedValueOnce({ code: "403", message: "secret-response" })
    .mockRejectedValueOnce(new Error("secret-detail")).mockResolvedValueOnce(detail([2]));
  const card = mount();
  await tick();
  card.cast(2);
  await tick();
  expect(card.selected.value).toEqual([1]);
  card.cast(3);
  await tick();
  expect(card.failed.value).toBe(true);
  card.retry();
  await tick();
  expect(card.failed.value).toBe(false);
  expect(card.selected.value).toEqual([2]);
  unmount();
  const log = write.mock.calls.map(([name, , route, , , fields]) => [name, route, fields].join(" ")).join("\n");
  expect(log).toContain("custom.im.vote_card pages/message/chat");
  expect(log).toContain("stage=submit result=error");
  expect(log).toContain("stage=detail result=error");
  expect(log).toContain("stage=flush result=done");
  expect(log).toContain("cards=0 stage=unmount");
  expect(JSON.stringify(write.mock.calls)).not.toMatch(/secret|1931463741537304579|optionNos|myVote/);
});

it("换账号或卸载后不能续发旧选择、弹跨账号提示或复用旧卡片", async () => {
  mock.request.mockResolvedValueOnce(detail());
  const previous = mount();
  await tick();
  const first = hold();
  previous.cast(1);
  previous.cast(2);
  mock.stamp = "new-session";
  mock.request.mockResolvedValueOnce(detail([3]));
  const next = mount();
  first({ code: "403" });
  await tick();
  expect(next.selected.value).toEqual([3]);
  expect(submissions()).toEqual([[1]]);
  expect(mock.toast).not.toHaveBeenCalled();
  const last = hold();
  next.cast(1);
  unmount();
  last(ok);
  await tick();
  expect(mock.request).toHaveBeenCalledTimes(4);
});

it("快滑命中快照时立即铺开全部选项，停稳才静默更新，不能以快照投票", async () => {
  mock.read.mockReturnValueOnce(detail([1]).data);
  const card = mount(true);
  expect(card.loading.value).toBe(false);
  expect(card.view.value.options).toHaveLength(3);
  card.cast(2);
  expect(mock.request).not.toHaveBeenCalled();
  const finish = hold();
  card.startDetail();
  expect(card.loading.value).toBe(false);
  expect(card.selected.value).toEqual([1]);
  finish(detail([3]));
  await tick();
  expect(card.selected.value).toEqual([3]);
  expect(mock.request).toHaveBeenCalledOnce();
});
