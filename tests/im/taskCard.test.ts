import { expect, it, vi } from "vitest";
import { loadImTaskCard, parseImTaskLinks } from "@/utils/im/imTaskCard";

const state = vi.hoisted(() => ({ request: vi.fn(), stamp: "first" }));
vi.mock("@/servers/useRequest", () => ({ default: state.request }));
vi.mock("@/utils/im/imSessionScope", () => ({ getImSessionStamp: () => state.stamp }));

const home = "https://testagent.xspaceagi.com/home/chat/1696763/3994";
const app = "https://testagent.xspaceagi.com/app/chat/4585/1697039";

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

it("任务状态事件只更新对应任务，并兼容缺省状态", async () => {
  const { taskStatusFromEvent } = await import("@/utils/im/imTaskCard");
  expect(taskStatusFromEvent({ eventType: "chat_start", payload: { conversationId: "1696763" } }, "1696763")).toBe("EXECUTING");
  expect(taskStatusFromEvent({ eventType: "chat_finished", payload: { convId: "1696763", status: "FAILED" } }, "1696763")).toBe("FAILED");
  expect(taskStatusFromEvent({ eventType: "chat_finished", payload: { conversationId: "999" } }, "1696763")).toBe("");
  expect(taskStatusFromEvent({ eventType: "vote_changed", payload: { conversationId: "1696763" } }, "1696763")).toBe("");
});
