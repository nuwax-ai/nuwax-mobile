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
  const rules = [{ id: "A", targetType: "Agent", targetId: 17 }, { id: "B", targetType: "Agent", targetId: 42 }];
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
    getImSessionStamp: () => "current", taskSession: "", pageEpoch: 0, testRefreshTimer: 0,
    tab: ref(0), loading: ref(false), loaded: ref(false), refreshing: ref(false), appending: ref(false), pullVersion: ref(0),
    runMenuOpen: {}, menuRuleId: {}, saving: {}, ruleActionBusy: {}, openingRule: {}, defaultAgentId: {},
    runs: ref<any[]>([]), rules: ref<any[]>([]), runsFailed: ref(false), rulesFailed: ref(false), logsFailed: ref(false),
    hasMoreChats: {}, hasMoreLogs: {}, hasMoreRuns: ref(false), logPage: ref(0), loadedChatCount: 0,
    scopedAgentId: ref(0), executionAgentId: ref(0), sourceConvId: ref(""), personalSpace: ref<number | null>(null),
    apiAgentConversationList, apiTaskCenterLogList, apiTaskCenterList: async () => rules, loadContext,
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

it("个人入口执行列表仅取当前 Agent，首屏和续页拒收其他 Agent 以及同 ID 工作流", async () => {
  const { ctx, api, show } = taskPage();
  expect(await api.taskConversationPage(0, 0)).toBeNull();
  expect(ctx.apiAgentConversationList).not.toHaveBeenCalled();
  await show();
  await api.loadMore();
  expect(ctx.rules.value.map(row => row.id)).toEqual(["A", "B"]);
  expect(ctx.runs.value).toHaveLength(38 + 38 + 1);
  expect(ctx.runs.value.every(row => row.agentId === 17)).toBe(true);
  expect(ctx.runs.value.find(row => row.ruleId)?.ruleId).toBe("A");
  for (const [params] of ctx.apiAgentConversationList.mock.calls) expect(params.agentId).toBe(17);
  for (const [body] of ctx.apiTaskCenterLogList.mock.calls) {
    expect(body.queryFilter).toEqual({ spaceId: 1, from: "task_center", targetType: "Agent", targetId: "17" });
  }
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
  ctx.apiTaskCenterLogList.mockRejectedValueOnce(new Error("offline"));
  await show();
  expect(ctx.tab.value).toBe(1);
  expect(ctx.pullVersion.value).toBe(0);
  expect(ctx.runs.value).toBe(refreshed);
  expect(ctx.runsFailed.value).toBe(false);
  ctx.tab.value = 0;
  await api.loadMore();
  expect(ctx.apiTaskCenterLogList.mock.calls.at(-1)?.[0]).toMatchObject({ current: 3, pageSize: 20 });
  expect(new Set(ctx.runs.value.map(row => row.key)).size).toBe(50 + 45 + 1);
  expect(ctx.runs.value).toHaveLength(50 + 45 + 1);
  expect(ctx.hasMoreRuns.value).toBe(false);
});

it("隐藏前未完成的翻页响应不得推进游标或覆盖回页后的任务", async () => {
  const { ctx, api, hooks, show } = taskPage();
  await show();
  let finish!: (response: { records: never[] }) => void;
  ctx.apiTaskCenterLogList.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = api.loadMore();
  await vi.waitUntil(() => finish != null, { interval: 2 });
  hooks.hide();
  await show();
  const current = ctx.runs.value;
  finish({ records: [] });
  await pending;
  expect(ctx.runs.value).toBe(current);
  expect(ctx.loadedChatCount).toBe(20);
  expect(ctx.logPage.value).toBe(1);
  expect(ctx.hasMoreRuns.value).toBe(true);
});
