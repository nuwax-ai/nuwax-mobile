import { setImmediate as flushPromises } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";
import { taskField } from "@/utils/taskExecution.uts";
import { readChatPeerAgentId } from "@/utils/taskCenterEntry.uts";

function taskPage() {
  const page = readFileSync("pages/task-center/task-center.uvue", "utf8");
  const conversation = readFileSync("utils/taskConversation.uts", "utf8");
  const source = [
    conversation.slice(conversation.indexOf("export class TaskRun")).replaceAll("export ", ""),
    page.slice(page.indexOf("async function loadRules("), page.indexOf("function openLog(")),
    page.slice(page.indexOf("onLoad((options:"), page.indexOf("</script>")),
    ";({ loadMore, taskConversationPage });",
  ].join("\n");
  const rows = Array.from({ length: 52 }, (_, i) => ({
    id: i + 1, agentId: i === 4 || i === 29 ? 42 : 17, topic: "任务" + i, taskStatus: "EXECUTING",
  }));
  const logs = Array.from({ length: 47 }, (_, i) => ({
    id: i + 1, targetType: i === 7 ? "Workflow" : "Agent", targetId: i === 26 ? "42" : "17",
  }));
  const rules = [{ id: "A", targetType: "Agent", targetId: 17 }];
  const apiAgentConversationList = vi.fn(async ({ limit }) => rows.slice(0, limit));
  const apiTaskCenterLogList = vi.fn(async ({ current, pageSize }) => ({
    records: logs.slice((current - 1) * pageSize, current * pageSize),
  }));
  const loadContext = vi.fn(async () => { ctx.personalSpace.value = 1; return true; });
  const hooks: Record<string, Function> = {};
  const ref = <T>(value: T) => ({ value });
  const ctx = {
    onLoad: (fn: Function) => { hooks.load = fn; }, onShow: (fn: Function) => { hooks.show = fn; },
    onHide: (fn: Function) => { hooks.hide = fn; }, eventBus: { on: vi.fn() }, TASK_CONVERSATION_CHANGED: "", onTaskChanged: vi.fn(),
    getImSessionStamp: () => "current", taskSession: "", pageEpoch: 0, testRefreshTimer: 0, taskPollTimer: 0, taskSwipeBlockUntil: 0, scheduleTaskPoll: vi.fn(),
    tab: ref(0), loading: ref(false), loaded: ref(false), refreshing: ref(false), appending: ref(false), pullVersion: ref(0),
    runMenuOpen: {}, menuRuleId: {}, saving: {}, ruleActionBusy: {}, openingRule: {}, defaultAgentId: {},
    runs: ref<any[]>([]), rules: ref<any[]>([]), runsFailed: ref(false), rulesFailed: ref(false), logsFailed: ref(false),
    hasMoreChats: {}, hasMoreLogs: {}, hasMoreRuns: ref(false), logPage: ref(0), loadedChatCount: 0,
    scopedAgentId: ref(0), executionAgentId: ref(0), sourceConvId: ref(""), personalSpace: ref<number | null>(null),
    apiAgentConversationList, apiTaskCenterLogList, apiTaskCenterAgentList: vi.fn(async () => rules), loadContext,
    ruleFrom: (raw: any) => ({ raw, id: raw.id, running: true }), UTSJSONObject: Object, ConversationListParams: Object,
    apiResData: (data: unknown) => data, apiResCode: () => 0, SUCCESS_CODE: 0, process: { env: {} },
    objectRows: (data: unknown) => data, numberOf: Number, readChatPeerAgentId, taskField, read: taskField,
    taskTimestamp: () => 0, taskDayOffset: () => 0, t: (key: string) => key, toast: vi.fn(),
  };
  const api = runInNewContext(transformSync(source, { loader: "ts" }).code, ctx);
  hooks.load({ executionAgentId: "17" });
  const show = async () => { hooks.show(); await vi.waitUntil(() => !ctx.loading.value, { interval: 2 }); };
  return { ctx, rows, api, hooks, show };
}

it("执行列表仅取当前 Agent 会话，自动化列表查询同一个 Agent", async () => {
  const { ctx, api, show } = taskPage();
  expect(await api.taskConversationPage(0, 0)).toBeNull();
  expect(ctx.apiAgentConversationList).not.toHaveBeenCalled();
  await show();
  await api.loadMore();
  expect(ctx.rules.value.map(row => row.id)).toEqual(["A"]);
  expect(ctx.apiTaskCenterAgentList).toHaveBeenCalledWith(17);
  expect(ctx.runs.value).toHaveLength(38);
  expect(ctx.runs.value.every(row => row.agentId === 17)).toBe(true);
  for (const [params] of ctx.apiAgentConversationList.mock.calls) expect(params).toMatchObject({ agentId: 17, archivedFilter: "exclude", collectedFilter: "all", projectFilter: "all" });
  expect(ctx.apiTaskCenterLogList).not.toHaveBeenCalled();
});

it("详情返回保留原页签和两页数据，更新深页状态，失败不清空，续页不重不漏", async () => {
  const { ctx, rows, hooks, api, show } = taskPage();
  await show();
  await api.loadMore();
  const old = ctx.runs.value;
  hooks.hide();
  rows[35].taskStatus = "COMPLETE";
  const ready = show();
  expect(ctx.loaded.value).toBe(true);
  expect(ctx.runs.value).toBe(old);
  await ready;
  expect(ctx.runs.value.find(row => row.conversationId === 36)?.running).toBe(false);
  expect(ctx.apiAgentConversationList.mock.calls.map(([params]) => params.limit)).toEqual([21, 41, 41]);
  expect(ctx.loadContext).toHaveBeenCalledOnce();
  const refreshed = ctx.runs.value;
  ctx.tab.value = 1;
  hooks.hide();
  ctx.apiAgentConversationList.mockRejectedValueOnce(new Error("offline"));
  await show();
  expect(ctx.tab.value).toBe(1);
  expect(ctx.pullVersion.value).toBe(0);
  expect(ctx.runs.value).toBe(refreshed);
  expect(ctx.runsFailed.value).toBe(false);
  ctx.tab.value = 0;
  await api.loadMore();
  expect(new Set(ctx.runs.value.map(row => row.key)).size).toBe(50);
  expect(ctx.runs.value).toHaveLength(50);
  expect(ctx.hasMoreRuns.value).toBe(false);
});

it("隐藏前未完成的翻页响应不得推进游标或覆盖回页后的任务", async () => {
  const { ctx, api, hooks, show } = taskPage();
  await show();
  let finish!: (response: never[]) => void;
  ctx.apiAgentConversationList.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = api.loadMore();
  await vi.waitUntil(() => finish != null, { interval: 2 });
  hooks.hide();
  await show();
  const current = ctx.runs.value;
  finish([]);
  await pending;
  expect(ctx.runs.value).toBe(current);
  expect(ctx.loadedChatCount).toBe(20);
  expect(ctx.hasMoreRuns.value).toBe(true);
});


it("会话请求在实际序列化后保留归档、收藏和项目过滤条件", () => {
  const source = readFileSync("servers/conversation.uts", "utf8");
  const method = source.slice(source.indexOf("function buildConversationListBody("), source.indexOf("// 根据用户消息更新会话主题"));
  const build = runInNewContext(transformSync(method + "\n;buildConversationListBody;", { loader: "ts" }).code, { UTSJSONObject: Object });
  const body = build({ agentId: 17, lastId: null, limit: 21, topic: null, archivedFilter: "exclude", collectedFilter: "all", projectFilter: "all" });
  expect(body).toMatchObject({ agentId: 17, archivedFilter: "exclude", collectedFilter: "all", projectFilter: "all" });
});

it("仅轮询当前页的执行中任务，页面失效后不再调度", async () => {
  const source = readFileSync("pages/task-center/task-center.uvue", "utf8");
  const method = source.slice(source.indexOf("function scheduleTaskPoll("), source.indexOf("const onTaskChanged ="));
  const timers: Array<() => void> = [];
  const ctx = {
    taskPollTimer: 0, pageEpoch: 1, setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; }, clearTimeout: vi.fn(),
    loading: { value: false }, saving: { value: false }, ruleActionBusy: { value: false }, tab: { value: 0 },
    runs: { value: [{ running: true }] }, rules: { value: [{ running: true }] },
    loadRuns: vi.fn(async () => true), loadRules: vi.fn(async () => true),
  };
  const schedule = runInNewContext(transformSync(method + "\n;scheduleTaskPoll;", { loader: "ts" }).code, ctx);
  schedule(1);
  timers.shift()!();
  await flushPromises();
  expect(timers).toHaveLength(1);
  expect(ctx.loadRuns).toHaveBeenCalledWith(false, 1, true);
  ctx.tab.value = 1;
  timers.shift()!();
  await flushPromises();
  expect(timers).toHaveLength(1);
  expect(ctx.loadRules).toHaveBeenCalledWith(1);
  ctx.pageEpoch++;
  timers.shift()!();
  await Promise.resolve();
  expect(timers).toHaveLength(0);
});

it("返回刷新时，跨分页的修改时间交错不改变已展示任务的相对顺序", async () => {
  const { ctx, rows, api, hooks, show } = taskPage();
  ctx.taskTimestamp = (value: string) => Number(value) || 0;
  (ctx as any).taskClockText = () => "09:00";
  (ctx as any).formatListTimeAgo = () => "";
  rows.forEach((row, index) => { (row as any).modified = String(2000000 - index * 1000); });
  (rows[0] as any).modified = "100";
  (rows[1] as any).modified = "200";
  await show();
  await api.loadMore();
  const before = ctx.runs.value.map(row => row.key);
  hooks.hide();
  rows[35].taskStatus = "COMPLETE";
  await show();
  expect(ctx.runs.value.map(row => row.key)).toEqual(before);
  expect(ctx.runs.value.find(row => row.conversationId === 36)?.running).toBe(false);
});

it("刷新时保留已有任务顺序，同时更新状态并反映新增和移除", async () => {
  const { ctx, rows, hooks, show } = taskPage();
  await show();
  const initial = ctx.runs.value.map(row => row.key);
  rows.splice(0, 1);
  rows.unshift({ id: 999, agentId: 17, topic: "新任务", taskStatus: "EXECUTING" });
  rows[3].taskStatus = "COMPLETE";
  hooks.hide();
  await show();
  expect(ctx.runs.value.map(row => row.key)).toEqual([...initial.filter(key => key !== "conv:1"), "conv:999"]);
  expect(ctx.runs.value.find(row => row.conversationId === 4)?.running).toBe(false);
});
