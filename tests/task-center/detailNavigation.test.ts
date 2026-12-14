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
  const source = readFileSync("pages/message/components/chat-ai-task-card.uvue", "utf8");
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

it("翻页保留已有行与分组，重复游标停止加载，日志时间交叠时仍按时间排序", async () => {
  const source = readFileSync("pages/task-center/task-center.uvue", "utf8");
  const actions = source.slice(source.indexOf("async function loadRuns("), source.indexOf("async function reload("));
  const code = transformSync(actions + "\n;loadRuns;", { loader: "ts" }).code;
  const first = { key: "conv:3", timestamp: 30, section: "Mobile.Message.today" };
  const next = { key: "conv:2", conversationId: 2, timestamp: 20 };
  const runs = { value: [first] };
  const original = runs.value;
  const hasMoreRuns = { value: true };
  const hasMoreLogs = { value: false };
  const loadRuns = runInNewContext(code, {
    runs, hasMoreRuns, hasMoreLogs, pageEpoch: 1, hasMoreChats: { value: true },
    scopedAgentId: { value: 0 }, runCursor: { value: 3 }, taskConversations: async () => [next],
    t: (key: string) => key, taskDayOffset: () => 0, taskClockText: () => "09:00",
    personalSpace: { value: 1 }, logsFailed: { value: false }, logPage: { value: 0 },
    UTSJSONObject: Object, apiTaskCenterLogList: async () => ({}), apiResCode: () => 0, SUCCESS_CODE: 0,
    apiResData: () => ({ records: [{ key: "log:1", logId: "1", timestamp: 25 }] }),
    objectRows: (rows: unknown) => rows, logToRun: (row: unknown) => row,
  });
  await loadRuns(true);
  expect(runs.value).toBe(original);
  expect(runs.value.map(row => row.section)).toEqual(["Mobile.Message.today", ""]);
  hasMoreLogs.value = true;
  await loadRuns(true);
  expect(runs.value.map(row => row.key)).toEqual(["conv:3", "log:1", "conv:2"]);
  expect(hasMoreRuns.value).toBe(false);
});
