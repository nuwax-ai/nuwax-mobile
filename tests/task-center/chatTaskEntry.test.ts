import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { runInNewContext } from "node:vm";
import { taskField } from "@/utils/taskExecution.uts";
import { expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";
import * as taskEntry from "@/utils/taskCenterEntry.uts";
import { CHAT_TAB_TASK } from "@/utils/im/chatSubpageTabs.uts";

function chat(detail: Record<string, unknown>) {
  const navigateTo = vi.fn();
  const showToast = vi.fn();
  const scope = {
    ...taskEntry, CHAT_TAB_TASK, SUCCESS_CODE: "0000",
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    uni: { navigateTo, showToast }, t: (key: string) => key,
    getImSessionStamp: () => "test", readCachedTenantConfig: () => null,
    readDefaultIMAgentId: () => 1596, readDefaultIMAgentUserId: () => "10000000001",
    apiImConvDetail: async () => ({ code: "0000", data: detail }),
    apiResCode: (res: any) => res.code, apiResData: (res: any) => res.data,
    readString: (obj: any, key: string) => String(obj[key] ?? ""),
    readNumber: (obj: any, key: string, fallback: number) => Number(obj[key] ?? fallback),
    prefetchGuideInspiration: vi.fn(), prefetchGuideLightApps: vi.fn(),
    prefetchGuidePrompts: vi.fn(), GUIDE_BIZ_BOT_SCENE: "BotScene",
    cacheDefaultAgentName: vi.fn(), getCachedContactRemarks: () => null,
  };
  const Session = loadUtsClass("pages/message/components/chat-view-runtime/chat-session.uts", "ChatSession", scope, "APP-ANDROID");
  const Navigation = loadUtsClass("pages/message/components/chat-view-runtime/chat-navigation.uts", "ChatNavigation", scope, "APP-ANDROID");
  const session = new Session({ composer: { isCreationAssistant: { value: false } } });
  session.convId.value = "252446622888230912";
  session.peerSubjectSaysAgent = true;
  const navigation = new Navigation({ session });
  return { session, navigateTo, showToast, tap: () => navigation.handleMoreDrawerAction(CHAT_TAB_TASK) };
}

it("右侧浮窗读取会话详情的 peerAgentId，进入当前智能体任务页", async () => {
  const view = chat({ peerTag: "TaskAgent", peerUserId: "10000000002", peerAgentId: "4175" });
  await view.session.loadConvInfo();
  view.tap();
  expect(view.navigateTo).toHaveBeenCalledExactlyOnceWith({ url: "/pages/task-center/task-center?agentId=4175" });
  expect(view.showToast).not.toHaveBeenCalled();
});

it("女娲会话在详情未返回原生 ID 时也能进入个人任务页", async () => {
  const view = chat({ peerTag: "CloudAssistant", peerUserId: "10000000001" });
  await view.session.loadConvInfo();
  view.tap();
  expect(view.navigateTo).toHaveBeenCalledExactlyOnceWith({ url: "/pages/task-center/task-center" });
});

it("智能体 ID 暂缺仍打开任务页按会话补查，不能把 IM 用户 ID 当作智能体或直接打开全部任务", async () => {
  const view = chat({ peerTag: "TaskAgent", peerUserId: "10000000002", peerAgentId: null });
  await view.session.loadConvInfo();
  view.tap();
  expect(view.navigateTo).toHaveBeenCalledExactlyOnceWith({ url: "/pages/task-center/task-center?sourceConvId=252446622888230912" });
});

it("入口先带原生智能体 ID 时无需等待详情，群聊及系统通知不跳转", () => {
  const view = chat({});
  view.session.agentIdFromDetail.value = 4175;
  view.tap();
  for (const type of [2, 3, 4]) {
    view.session.convType.value = type;
    view.tap();
  }
  expect(view.navigateTo).toHaveBeenCalledExactlyOnceWith({ url: "/pages/task-center/task-center?agentId=4175" });
});

it("任务页补查失败不加载全部任务，点击重试以正确范围查询两个标签", async () => {
  const page = readFileSync("pages/task-center/task-center.uvue", "utf8");
  const source = page.slice(page.indexOf("async function resolveTaskScope("), page.indexOf("async function loadMore("));
  const convId = "252446622888230912";
  const data = { convId, convType: 1, peerTag: "TaskAgent", peerUserId: "10000000002" };
  const apiImConvDetail = vi.fn().mockResolvedValueOnce({ data }).mockResolvedValueOnce({ data: { ...data, peerAgentId: 4175 } });
  const scopedAgentId = { value: 0 };
  const sourceConvId = { value: convId };
  const loadLists = vi.fn(() => scopedAgentId.value > 0);
  const loading = { value: false }, runsFailed = { value: false }, rulesFailed = { value: false };
  const reload = runInNewContext(transformSync(source + "\nreload;", { loader: "ts" }).code, {
    ...taskEntry, apiImConvDetail, sourceConvId, scopedAgentId, pageEpoch: 1,
    read: taskField, numberOf: Number, readCachedTenantConfig: () => null, readDefaultIMAgentId: () => 1596,
    apiResData: (r: any) => r.data, apiResCode: () => "0000", SUCCESS_CODE: "0000",
    loaded: {}, loading, runsFailed, rulesFailed, loadContext: () => true, loadRules: loadLists, loadRuns: loadLists,
  });
  await reload();
  expect(loadLists).not.toHaveBeenCalled();
  expect([loading.value, runsFailed.value, rulesFailed.value]).toEqual([false, true, true]);
  await reload();
  expect(scopedAgentId.value).toBe(4175);
  expect(sourceConvId.value).toBe("");
  expect(loadLists).toHaveBeenCalledTimes(2);
  expect([loading.value, runsFailed.value, rulesFailed.value]).toEqual([false, false, false]);
});
