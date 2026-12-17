import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";
import { cloneTaskCenterParams } from "@/utils/taskCenterParams.uts";
import { latestBoundLogId, taskField } from "@/utils/taskExecution.uts";

function navigation() {
  const source = readFileSync("pages/task-center/task-center.uvue", "utf8");
  const actions = source.slice(source.indexOf("function openLog("), source.indexOf("function resetDraft("));
  const navigateTo = vi.fn();
  const resume = vi.fn();
  const toast = vi.fn();
  const query = vi.fn();
  const tab = { value: 0 };
  const refreshing = { value: false };
  const loading = { value: false };
  const pullVersion = { value: 0 };
  const reload = vi.fn();
  const code = transformSync(actions + "\n;({ pullExample, openRun, openLatest });", { loader: "ts" }).code;
  const api = runInNewContext(code, {
    tab, refreshing, loading, pullVersion, reload,
    menuRuleId: { value: "" }, openingRule: { value: false }, personalSpace: { value: 1 },
    UTSJSONObject: Object, pageEpoch: 1, uni: { navigateTo }, jumpToAgentDetailPage: resume,
    toast, t: (key: string) => key, read: taskField, numberOf: Number,
    apiTaskCenterLogList: query, SUCCESS_CODE: "0000", apiResCode: (res: any) => res.code,
    apiResData: (res: any) => res.data, objectRows: (rows: unknown) => rows,
    latestBoundLogId, cloneTaskCenterParams,
  });
  return { api, navigateTo, resume, toast, query, tab, refreshing, loading, pullVersion, reload };
}

it("样例跳转与加载中松手均释放下拉控件，自动化刷新异常也收起动画", async () => {
  const { api, navigateTo, tab, refreshing, loading, pullVersion, reload } = navigation();
  loading.value = true;
  await api.pullExample();
  expect(navigateTo).not.toHaveBeenCalled();
  loading.value = false;
  await api.pullExample();
  expect(pullVersion.value).toBe(2);
  expect(refreshing.value).toBe(false);
  tab.value = 1;
  reload.mockRejectedValueOnce(new Error("offline"));
  const pending = api.pullExample();
  expect(refreshing.value).toBe(true);
  await expect(pending).rejects.toThrow("offline");
  expect(refreshing.value).toBe(false);
  expect(navigateTo).toHaveBeenCalledTimes(1);
});

it("下拉打开样例，点击带会话的历史记录仍按日志 ID 进入该次产出", () => {
  const { api, navigateTo, resume } = navigation();
  api.pullExample();
  expect(navigateTo.mock.calls[0][0].url).toBe("/pages/task-center/result?sample=1");
  api.openRun({ logId: "log1", agentId: 12, conversationId: 23 });
  expect(navigateTo.mock.calls[1][0].url).toBe("/pages/task-center/result?id=log1");
  expect(resume).not.toHaveBeenCalled();
  api.openRun({ logId: "", agentId: 12, conversationId: 23 });
  expect(resume).toHaveBeenCalledWith(12, 23);
});

it("未执行和未绑定的规则不误开同一智能体的历史，专属会话可直达结果", async () => {
  const { api, navigateTo, resume, toast, query } = navigation();
  const raw = { targetType: "Agent", targetId: "12", execTimes: 0 };
  await api.openLatest({ raw, latest: "", running: false });
  expect(toast).toHaveBeenCalledWith("Mobile.TaskCenter.noRuns");
  await api.openLatest({ raw, latest: "today", running: false });
  expect(toast).toHaveBeenCalledWith("Mobile.TaskCenter.unbound");
  expect(query).not.toHaveBeenCalled();
  const log = { ...raw, id: "run", from: "task_center", conversationId: "23", createTime: 100 };
  query.mockResolvedValue({ code: "0000", data: { records: [log] } });
  await api.openLatest({ raw: { ...raw, params: { keepConversation: 1, conversationId: 23 } }, latest: "today", running: false });
  expect(query.mock.calls[0][0].queryFilter).toMatchObject({ conversationId: "23", targetId: "12", from: "task_center" });
  expect(navigateTo).toHaveBeenCalledWith({ url: "/pages/task-center/result?id=run" });
  expect(resume).not.toHaveBeenCalled();
});

it("女娲卡片只打开当前智能体最近的有效任务，忽略更新的其他智能体和失败记录", async () => {
  const source = readFileSync("components/im-message-cards/chat-ai-task-card.uvue", "utf8");
  const actions = source.slice(source.indexOf("function open("), source.indexOf("\nrefresh();"));
  const code = transformSync(actions + "\n;({ refresh, open });", { loader: "ts" }).code;
  const resume = vi.fn();
  const run = { value: null };
  const item = { agentId: 12, conversationId: 22, timestamp: 10, status: "COMPLETE" };
  const api = runInNewContext(code, {
    props: { agentId: 12 }, disposed: false, spin: 0, running: { value: false },
    run, jumpToAgentDetailPage: resume,
    taskConversations: async () => [
      { ...item, timestamp: 40, agentId: 14 },
      { ...item, timestamp: 30, status: "FAILED" },
      { ...item, timestamp: 20, conversationId: 23 },
      item,
    ],
  });
  await api.refresh();
  api.open();
  expect(resume).toHaveBeenCalledWith(12, 23);
});

it("按已加载会话数续页，失败重试不跳项，重叠日志与会话从原末行后追加", async () => {
  const source = readFileSync("pages/task-center/task-center.uvue", "utf8");
  const actions = source.slice(source.indexOf("function updateRunSections("), source.indexOf("async function reload("));
  const code = transformSync(actions + "\n;loadRuns;", { loader: "ts" }).code;
  const first = { key: "conv:3", timestamp: 30, section: "Mobile.Message.today" };
  const next = { key: "conv:2", conversationId: 2, timestamp: 20 };
  const runs = { value: [first] };
  const original = runs.value;
  const hasMoreRuns = { value: true };
  const hasMoreLogs = { value: false };
  const taskConversationPage = vi.fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ rows: [first, next], count: 20, hasMore: true })
    .mockResolvedValueOnce({ rows: [first, next], count: 21, hasMore: false });
  const loadRuns = runInNewContext(code, {
    process: { env: {} }, loadedChatCount: 0, taskConversationPage,
    runs, hasMoreRuns, hasMoreLogs, pageEpoch: 1, hasMoreChats: { value: true },
    scopedAgentId: { value: 0 },
    t: (key: string) => key, taskDayOffset: () => 0, taskClockText: () => "09:00",
    personalSpace: { value: 1 }, logsFailed: { value: false }, logPage: { value: 0 },
    UTSJSONObject: Object, apiTaskCenterLogList: async () => ({}), apiResCode: () => 0, SUCCESS_CODE: 0,
    apiResData: () => ({ records: [{ key: "log:1", logId: "1", timestamp: 25 }] }),
    objectRows: (rows: unknown) => rows, logToRun: (row: unknown) => row,
  });
  expect(await loadRuns(true)).toBe(false);
  expect(runs.value).toHaveLength(1);
  await loadRuns(true);
  expect(runs.value).toBe(original);
  expect(runs.value.map(row => row.section)).toEqual(["Mobile.Message.today", ""]);
  hasMoreLogs.value = true;
  await loadRuns(true);
  expect(runs.value.map(row => row.key)).toEqual(["conv:3", "conv:2", "log:1"]);
  expect(taskConversationPage.mock.calls.map(call => call[1])).toEqual([0, 0, 20]);
  expect(hasMoreRuns.value).toBe(false);
});

it("置顶的旧会话夹在首批时仍能按已加载数继续，预读项只在下一页展示", async () => {
  const source = readFileSync("utils/taskConversation.uts", "utf8");
  const actions = source.slice(source.indexOf("export class TaskRun")).replaceAll("export ", "");
  const code = transformSync(actions + "\n;taskConversationPage;", { loader: "ts" }).code;
  const rows = Array.from({ length: 41 }, (_, index) => ({ id: index === 0 ? 1 : 100 - index, agentId: 2 }));
  const query = vi.fn(async ({ limit }) => rows.slice(0, limit));
  const page = runInNewContext(code, {
    ConversationListParams: Object, apiAgentConversationList: query, apiResData: (res: unknown) => res,
    apiResCode: () => 0, SUCCESS_CODE: 0, taskField, taskTimestamp: () => 0,
  });
  const first = await page(2, 0);
  const seen = new Set(first.rows.map((row: { key: string }) => row.key));
  const second = await page(2, first.count, seen);
  for (const row of second.rows) seen.add(row.key);
  const third = await page(2, second.count, seen);
  expect(query.mock.calls.map(([params]) => params.limit)).toEqual([21, 41, 61]);
  expect(first.rows).toHaveLength(20);
  expect(second.rows).toHaveLength(20);
  expect(second.rows[0].conversationId).toBe(80);
  expect(second.hasMore).toBe(true);
  expect(third.rows).toHaveLength(1);
  expect(third.rows[0].conversationId).toBe(60);
  expect(third.hasMore).toBe(false);
});

it("纯历史不显示标题，有今天的任务才在跨页切到历史时显示更早", async () => {
  const source = readFileSync("pages/task-center/task-center.uvue", "utf8");
  const actions = source.slice(source.indexOf("function updateRunSections("), source.indexOf("async function reload("));
  const code = transformSync(actions + "\n;loadRuns;", { loader: "ts" }).code;
  const runs = { value: [] as { section: string }[] };
  const history = { key: "conv:1", timestamp: 1 };
  const today = { key: "conv:2", timestamp: 2 };
  const load = runInNewContext(code, {
    runs, pageEpoch: 1, loadedChatCount: 0, rules: { value: [] }, process: { env: {} },
    hasMoreChats: {}, hasMoreLogs: {}, hasMoreRuns: {}, logPage: {}, logsFailed: {},
    personalSpace: { value: null }, scopedAgentId: { value: 0 },
    taskConversationPage: vi.fn()
      .mockResolvedValueOnce({ rows: [history], count: 1, hasMore: false })
      .mockResolvedValueOnce({ rows: [today], count: 1, hasMore: true })
      .mockResolvedValueOnce({ rows: [history], count: 2, hasMore: false }),
    t: (key: string) => key, taskDayOffset: (time: number) => time === 2 ? 0 : 1, taskClockText: () => "09:00",
  });
  await load(false);
  expect(runs.value.map(row => row.section)).toEqual([""]);
  await load(false);
  expect(runs.value.map(row => row.section)).toEqual(["Mobile.Message.today"]);
  await load(true);
  expect(runs.value.map(row => row.section)).toEqual(["Mobile.Message.today", "Mobile.TaskCenter.earlier"]);
});
