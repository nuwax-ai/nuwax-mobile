import { expect, it, vi } from "vitest";
import { loadImTaskCard, parseImTaskLinks } from "@/utils/im/imTaskCard";

const state = vi.hoisted(() => ({ request: vi.fn(), stamp: "first", userId: "77" }));
vi.mock("@/servers/useRequest", () => ({ default: state.request }));
vi.mock("@/utils/im/imSessionScope", () => ({ getImSessionStamp: () => state.stamp }));
vi.mock("@/utils/im/currentUserId", () => ({
  resolveMyUserId: () => state.userId,
  ensureMyUserIdReady: async () => state.userId,
}));

const home = "https://testagent.xspaceagi.com/home/chat/1696763/3994";
const app = "https://testagent.xspaceagi.com/app/chat/4585/1697039";

it("不同域名的 home/chat 任务链接按会话和智能体解析", () => {
  for (const origin of ["https://testagent.xspaceagi.com", "https://agent.nuwax.com", "https://example.org:8443"]) {
    const raw = origin + "/home/chat/1697197/4602";
    expect(parseImTaskLinks(raw)).toEqual([{ raw, convId: "1697197", agentId: "4602" }]);
  }
});

it("单条绝对任务链接在路径斜杠处换行时仍可解析，文本和数字换行不误合并", () => {
  const url = "https://testagent.xspaceagi.com/home/chat/1697197/4602";
  for (const wrapped of [
    "https://testagent.xspaceagi.com/\nhome/chat/1697197/4602",
    "https://testagent.xspaceagi.com/home\r\n/chat/1697197/4602",
    "https://testagent.xspaceagi.com/home/chat/1697197/\n  4602",
  ]) expect(parseImTaskLinks(wrapped)).toEqual([{ raw: url, convId: "1697197", agentId: "4602" }]);
  expect(parseImTaskLinks("https://testagent.xspaceagi.com/home/chat/1697197/46\n02")).toEqual([]);
  expect(parseImTaskLinks("说明\n" + url)).toEqual([]);
});

it("根据路由交换 ID，按正文顺序跨路由去重，保留回退原文", () => {
  const links = parseImTaskLinks("  " + app + "?a=b#c\n" + home + " /app/chat/3994/1696763");
  expect(links).toEqual([
    { raw: app + "?a=b#c", agentId: "4585", convId: "1697039" },
    { raw: home, agentId: "3994", convId: "1696763" },
  ]);
});

it("混排、残缺地址和超过三张卡片的消息完整保留", () => {
  for (const text of ["请看 " + home, app + "。", home + "/extra", "/home/chat/1", "/app/chat/1/a",
    home + " " + app + " /home/chat/3/4 /app/chat/4/5"]) {
    expect(parseImTaskLinks(text)).toEqual([]);
  }
});

it("合并同智能体请求，按指定会话取归档任务，保留失败状态和创建时间", async () => {
  const [a, b] = parseImTaskLinks(home + " /app/chat/3994/11");
  state.request.mockResolvedValueOnce({ code: "0000", data: [
    { id: 11, topic: "新任务", taskStatus: "EXECUTING", modified: 800 },
    { id: "1696763", agentId: 3994, topic: " hi ", archived: true, taskStatus: "FAILED", created: 600 },
  ] });
  const results = await Promise.all([loadImTaskCard(a), loadImTaskCard(b)]);
  expect(results).toEqual([{ title: "hi", status: "FAILED", time: 600 }, { title: "新任务", status: "EXECUTING", time: 800 }]);
  expect(await loadImTaskCard(a)).toEqual(results[0]);
  expect(state.request).toHaveBeenCalledTimes(1);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/agent/conversation/list", method: "POST", suppressErrorToast: true,
    data: { agentId: 3994, limit: 100, archivedFilter: "all", collectedFilter: "all", projectFilter: "all" },
  }));
});

it("查询失败可重试，换账号丢弃旧结果，不展示其他智能体的同号任务", async () => {
  const [link] = parseImTaskLinks(app);
  state.request.mockRejectedValueOnce(new Error("offline"));
  expect(await loadImTaskCard(link)).toBeNull();
  state.request.mockResolvedValueOnce({ code: "0000", data: [{ id: 1697039, topic: "旧账号" }] });
  const old = loadImTaskCard(link);
  state.stamp = "next";
  expect(await old).toBeNull();
  state.request.mockResolvedValueOnce({ code: "0000", data: [{ id: 1697039, agentId: 1 }] });
  expect(await loadImTaskCard(link)).toBeNull();
});

it("运行中的卡片可绕过缓存刷新，读取服务端最新状态", async () => {
  const [link] = parseImTaskLinks("/home/chat/19876/9876");
  state.request.mockResolvedValueOnce({ code: "0000", data: [{ id: 19876, taskStatus: "EXECUTING" }] });
  expect((await loadImTaskCard(link))?.status).toBe("EXECUTING");
  state.request.mockResolvedValueOnce({ code: "0000", data: [{ id: 19876, taskStatus: "COMPLETE" }] });
  expect((await loadImTaskCard(link, true))?.status).toBe("COMPLETE");
  expect((await loadImTaskCard(link))?.status).toBe("COMPLETE");
});

it("首批 100 条未命中时按会话 ID 查询历史任务，合并并发并可刷新", async () => {
  state.request.mockClear();
  const [link] = parseImTaskLinks("/home/chat/8001/8002");
  const rows = Array.from({ length: 100 }, (_, index) => ({ id: 9000 + index, agentId: 8002 }));
  const old = { id: 8001, agentId: 8002, userId: 77, devMode: 0, topicUpdated: 1, type: "Chat",
    topic: " 历史任务 ", taskStatus: "EXECUTING", created: 600, messageList: [{ text: "不应缓存" }] };
  state.request.mockResolvedValueOnce({ code: "0000", data: rows });
  state.request.mockResolvedValueOnce({ code: "0000", data: old });
  const result = await Promise.all([loadImTaskCard(link), loadImTaskCard(link)]);
  expect(result).toEqual([{ title: "历史任务", status: "EXECUTING", time: 600 }, { title: "历史任务", status: "EXECUTING", time: 600 }]);
  expect(state.request).toHaveBeenCalledTimes(2);
  expect(state.request).toHaveBeenNthCalledWith(2, expect.objectContaining({
    url: "/api/agent/conversation/8001", method: "POST", suppressErrorToast: true, suppressAuthRedirect: true,
  }));
  expect(await loadImTaskCard(link)).toEqual(result[0]);
  expect(state.request).toHaveBeenCalledTimes(2);
  state.request.mockResolvedValueOnce({ code: "0000", data: { ...old, taskStatus: "COMPLETE" } });
  expect((await loadImTaskCard(link, true))?.status).toBe("COMPLETE");
  expect(state.request).toHaveBeenCalledTimes(3);
});

it("详情查找不展示其他用户、其他智能体或不属于原列表范围的会话", async () => {
  state.request.mockClear();
  const [link] = parseImTaskLinks("/home/chat/8101/8102");
  const base = { id: 8101, agentId: 8102, userId: 77, devMode: 0, topicUpdated: 1, type: "Chat" };
  state.request.mockResolvedValueOnce({ code: "0000", data: Array.from({ length: 100 }, (_, index) => ({ id: 9000 + index, agentId: 8102 })) });
  for (const data of [
    { ...base, userId: 78 }, { ...base, agentId: 2 }, { ...base, id: 8100 },
    { ...base, devMode: 1 }, { ...base, topicUpdated: 0 }, { ...base, type: "Repo" },
    { ...base, userId: 9007199254740992 },
  ]) {
    state.request.mockResolvedValueOnce({ code: "0000", data });
    expect(await loadImTaskCard(link)).toBeNull();
  }
  state.request.mockResolvedValueOnce({ code: "0000", data: { ...base, type: "Development", devTargetType: "NormalProject", topic: "项目任务" } });
  expect((await loadImTaskCard(link))?.title).toBe("项目任务");
});

it("列表未命中且无法获取个人空间时降级，不查询会话详情", async () => {
  state.request.mockClear();
  const [link] = parseImTaskLinks("/home/chat/8301/8302");
  state.request.mockResolvedValueOnce({ code: "0000", data: [{ id: 8300, agentId: 8302 }] });
  expect(await loadImTaskCard(link)).toBeNull();
  expect(state.request).toHaveBeenCalledTimes(2);
  expect(state.request.mock.calls[1][0].url).toBe("/api/space/list");
});

it("普通会话未命中时按个人空间、智能体及会话精确匹配定时执行记录", async () => {
  state.request.mockClear();
  const [link] = parseImTaskLinks("https://testagent.xspaceagi.com/home/chat/1697197/4602");
  state.request.mockResolvedValueOnce({ code: "0000", data: [] });
  state.request.mockResolvedValueOnce({ code: "0000", data: [{ id: 55, type: "Personal" }] });
  state.request.mockResolvedValueOnce({ code: "0000", data: { records: [
    { conversationId: 1697197, targetType: "Agent", targetId: 999, from: "task_center", input: "错误记录" },
    { conversationId: 1697197, targetType: "Agent", targetId: 4602, from: "task_center", input: "内部执行指令", resultCode: "0000", createTime: 600 },
  ] } });
  state.request.mockResolvedValueOnce({ code: "0000", data: [
    { targetType: "Agent", targetId: 4602, params: { conversationId: 1697197 }, taskName: "语音提醒" },
  ] });
  expect(await loadImTaskCard(link)).toEqual({ title: "语音提醒", status: "COMPLETE", time: 600 });
  expect(state.request.mock.calls[2][0]).toMatchObject({ url: "/api/requestLogs/list", suppressErrorToast: true,
    data: { queryFilter: { spaceId: 55, from: "task_center", targetType: "Agent", targetId: "4602", conversationId: "1697197" }, current: 1, pageSize: 20 } });
});

it.each([["0001", "FAILED"], ["", "UNKNOWN"]])("定时记录结果码 %s 正确映射且无匹配规则时不泄露执行指令", async (code, status) => {
  state.request.mockClear();
  const id = code ? "8601" : "8603";
  const [link] = parseImTaskLinks(`/home/chat/${id}/8602`);
  state.request.mockResolvedValueOnce({ code: "0000", data: [] });
  state.request.mockResolvedValueOnce({ code: "0000", data: [{ id: 55, type: "Personal" }] });
  state.request.mockResolvedValueOnce({ code: "0000", data: { records: [
    { conversationId: id, targetType: "Agent", targetId: 8602, from: "task_center", input: "内部指令 /home/user/秘密", resultCode: code },
  ] } });
  state.request.mockResolvedValueOnce({ code: "0000", data: [{ targetType: "Agent", targetId: 8602, params: { conversationId: "999" }, taskName: "其他任务" }] });
  expect(await loadImTaskCard(link)).toEqual({ title: "", status, time: 0 });
});

it("定时记录的会话、智能体或来源不一致时保留原链接", async () => {
  state.request.mockClear();
  const [link] = parseImTaskLinks("/home/chat/8501/8502");
  state.request.mockResolvedValueOnce({ code: "0000", data: [] });
  state.request.mockResolvedValueOnce({ code: "0000", data: [{ id: 55, type: "Personal" }] });
  const row = { conversationId: 8501, targetType: "Agent", targetId: 8502, from: "task_center", input: "其他记录" };
  state.request.mockResolvedValueOnce({ code: "0000", data: { records: [
    { ...row, conversationId: 8500 }, { ...row, targetId: 8500 }, { ...row, from: "other" },
  ] } });
  expect(await loadImTaskCard(link)).toBeNull();
});

it("缓存列表未包含新任务时重新拉取并展示新任务", async () => {
  state.request.mockClear();
  const [oldLink, newLink] = parseImTaskLinks("/home/chat/8401/8400 /home/chat/8402/8400");
  state.request.mockResolvedValueOnce({ code: "0000", data: [{ id: 8401, topic: "旧任务" }] });
  expect((await loadImTaskCard(oldLink))?.title).toBe("旧任务");
  state.request.mockResolvedValueOnce({ code: "0000", data: [{ id: 8402, topic: "新任务" }] });
  expect((await loadImTaskCard(newLink))?.title).toBe("新任务");
  expect(state.request).toHaveBeenCalledTimes(2);
});

it("历史任务查询失败可重试，账号切换丢弃旧详情", async () => {
  state.request.mockClear();
  const [link] = parseImTaskLinks("/home/chat/8201/8202");
  state.request.mockResolvedValueOnce({ code: "0000", data: Array.from({ length: 100 }, (_, index) => ({ id: 9000 + index, agentId: 8202 })) });
  state.request.mockRejectedValueOnce(new Error("offline"));
  expect(await loadImTaskCard(link)).toBeNull();
  let finish: (value: unknown) => void = () => {};
  state.request.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const pending = loadImTaskCard(link);
  state.stamp = "another-session";
  finish({ code: "0000", data: { id: 8201, agentId: 8202, userId: 77, devMode: 0, topicUpdated: 1, type: "Chat", topic: "旧账号" } });
  expect(await pending).toBeNull();
});

it("任务状态事件只更新对应任务，并兼容缺省状态", async () => {
  const { taskStatusFromEvent } = await import("@/utils/im/imTaskCard");
  expect(taskStatusFromEvent({ eventType: "chat_start", payload: { conversationId: "1696763" } }, "1696763")).toBe("EXECUTING");
  expect(taskStatusFromEvent({ eventType: "chat_finished", payload: { convId: "1696763", status: "FAILED" } }, "1696763")).toBe("FAILED");
  expect(taskStatusFromEvent({ eventType: "chat_finished", payload: { conversationId: "999" } }, "1696763")).toBe("");
  expect(taskStatusFromEvent({ eventType: "vote_changed", payload: { conversationId: "1696763" } }, "1696763")).toBe("");
});

it("静默刷新临时失败保留快照，明确无权后撤销并停止复用旧列表", async () => {
  const [link] = parseImTaskLinks("/home/chat/80000/90000");
  const revoked = vi.fn();
  state.request.mockReset().mockResolvedValueOnce({ code: "0000", data: [{ id: 80000, agentId: 90000, topic: "历史任务" }] })
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ code: "403" }).mockResolvedValueOnce({ code: "403" });
  expect((await loadImTaskCard(link))?.title).toBe("历史任务");
  expect(await loadImTaskCard(link, true, revoked)).toBeNull();
  expect(revoked).not.toHaveBeenCalled();
  expect(await loadImTaskCard(link, true, revoked)).toBeNull();
  expect(revoked).toHaveBeenCalledOnce();
  expect(await loadImTaskCard(link)).toBeNull();
});
