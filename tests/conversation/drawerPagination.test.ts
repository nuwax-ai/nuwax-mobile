import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformWithOxc } from "vite";
import { describe, expect, it, vi } from "vitest";
import { clearDrawerTitles, beginDrawerTitleRead, protectConversationTitles, recordDrawerTitle, resolveDrawerTitle } from "@/utils/drawerTitleState.uts";

const drawer = readFileSync("components/project-task-drawer/project-task-drawer.uvue", "utf8");
const tasks = readFileSync("components/conversation-history-list/conversation-history-list.uvue", "utf8");
const cache = readFileSync("utils/conversationListCache.uts", "utf8");

// 执行组件的真实函数，模拟请求顺序与滚动状态；不模拟原生布局。
async function bind(source: string, names: string[], state: Record<string, any>) {
  const functions = names.map(name => {
    const start = source.search(new RegExp(`  (?:async )?function ${name}\\(`));
    if (start < 0) throw new Error(`Missing function: ${name}`);
    return source.slice(start, source.indexOf("\n  }", start) + 4);
  });
  const { code } = await transformWithOxc(functions.join("\n"), "drawer-test.ts", { lang: "ts" });
  return runInNewContext(`${code}\n({${names.join(",")}})`, state);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("抽屉分页与刷新", () => {
  it("未打开且没有任务组件实例时也预取项目与任务", async () => {
    const state = {
      props: { isLoggedIn: true }, projectRequestPromise: null, projectLoadedOnce: false,
      drawerHostVisible: { value: true }, mainTabBarCovered: { value: false },
      requestProjects: vi.fn(async () => true), prefetchConversationList: vi.fn(async () => true),
      taskListRef: { value: null }, callRefMethod: vi.fn(),
    };
    const api = await bind(drawer, ["preloadDrawerData"], state);
    await api.preloadDrawerData();
    expect(state.requestProjects).toHaveBeenCalledTimes(1);
    expect(state.prefetchConversationList).toHaveBeenCalledTimes(1);
    state.props.isLoggedIn = false;
    await api.preloadDrawerData();
    expect(state.prefetchConversationList).toHaveBeenCalledTimes(1);
  });

  it.each(["", "project", "task"])("项目折叠时，吸顶状态 %s 不影响任务分页", async floating => {
    const state = {
      refreshInFlight: false, drawerVisible: { value: true },
      taskSectionCollapsed: { value: false }, projectSectionCollapsed: { value: true },
      floatingHeaderKey: { value: floating }, projectHasMore: true,
      taskListHasMore: { value: true }, taskListRef: { value: {} },
      callRefMethod: vi.fn(), loadMoreProjects: vi.fn(),
    };
    const api = await bind(drawer, ["handleScrollTolower"], state);
    api.handleScrollTolower();
    expect(state.callRefMethod).toHaveBeenCalledWith(state.taskListRef.value, "loadMore");
    expect(state.loadMoreProjects).not.toHaveBeenCalled();
    // 任务到底也不能在视口上方插入项目。
    state.taskListHasMore.value = false;
    api.handleScrollTolower();
    expect(state.loadMoreProjects).not.toHaveBeenCalled();
    state.taskSectionCollapsed.value = true;
    api.handleScrollTolower();
    expect(state.loadMoreProjects).not.toHaveBeenCalled();
    state.projectSectionCollapsed.value = false;
    api.handleScrollTolower();
    expect(state.loadMoreProjects).toHaveBeenCalledTimes(1);
    state.refreshInFlight = true;
    api.handleScrollTolower();
    expect(state.loadMoreProjects).toHaveBeenCalledTimes(1);
  });

});

async function cacheApi(request: any) {
  const { code } = await transformWithOxc(
    cache.replace(/^import .*;\n/gm, "").replaceAll("export ", ""),
    "cache-test.ts", { lang: "ts" },
  );
  return runInNewContext(`${code}\n({prefetchConversationList, getCachedConversationList, getCachedLastId, getCachedHasMore, clearCachedConversationList})`, {
    apiAgentConversationList: request, ConversationListParams: class {}, SUCCESS_CODE: 0,
    clearDrawerTitles, beginDrawerTitleRead, protectConversationTitles,
    apiResCode: (res: any) => res.code, apiResData: (res: any) => res.data, console,
  });
}

describe("侧栏初始化预取缓存", () => {
  it("预取旧包晚于标题写回返回时缓存仍是新标题；无组件时的标题变更也能恢复", async () => {
    clearDrawerTitles();
    const response = deferred<any>();
    const api = await cacheApi(vi.fn(() => response.promise));
    const pending = api.prefetchConversationList();
    recordDrawerTitle("conversation", 20, "新标题", "");
    response.resolve({ code: 0, data: [{ id: 20, topic: "旧标题" }] });
    await pending;
    expect(api.getCachedConversationList()[0].topic).toBe("新标题");
    recordDrawerTitle("conversation", 20, "再次改名", "");
    expect(api.getCachedConversationList()[0].topic).toBe("再次改名");
    // 读缓存不能确认服务端已经追上写回。
    expect(resolveDrawerTitle("conversation", 20, "", "旧副本", beginDrawerTitleRead())).toBe("再次改名");
  });

  it("退出后丢弃旧账号的预取回包，新请求正常写入", async () => {
    const oldResponse = deferred<any>();
    const newResponse = deferred<any>();
    const request = vi.fn().mockReturnValueOnce(oldResponse.promise).mockReturnValueOnce(newResponse.promise);
    const api = await cacheApi(request);
    const oldRequest = api.prefetchConversationList();
    api.clearCachedConversationList();
    const newRequest = api.prefetchConversationList();
    oldResponse.resolve({ code: 0, data: [{ id: 1 }] });
    expect(await oldRequest).toBe(false);
    expect(api.getCachedConversationList()).toHaveLength(0);
    newResponse.resolve({ code: 0, data: [{ id: 2 }] });
    expect(await newRequest).toBe(true);
    expect(api.getCachedLastId()).toBe(2);
  });
});
