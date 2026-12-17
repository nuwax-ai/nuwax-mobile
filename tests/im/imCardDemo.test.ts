import { expect, it, vi } from "vitest";
vi.mock("@/utils/im/imRepoDocPreview", () => ({ ImRepoDocLink: class { raw = ""; title = ""; excerpt = ""; owner = ""; permissionKey = ""; inaccessible = false; } }));
vi.mock("@/utils/im/chatStagedMedia", () => ({ ChatStagedMedia: class {} }));
vi.mock("@/utils/im/imAgentStatus", () => ({ ImAgentStatusItem: class {} }));
vi.mock("@/servers/useRequest", () => ({ default: vi.fn() }));
vi.mock("@/utils/im/currentUserId", () => ({ resolveMyUserId: () => "", ensureMyUserIdReady: async () => "" }));
import { imCardDemoTasks, imCardDemoDoc, imCardDemoItems, imCardDemoTodo } from "@/subpackages/pages/im-cards-demo/im-cards-demo-data.uts";
import { cardActionClickable, visibleImCardActions } from "@/utils/im/imMessageCard.uts";

it("演示卡片状态可重置，无权限样例不含文档内容", () => {
  const first = imCardDemoItems();
  const stateCard = first.find((item) => item.labelKey.endsWith("states"))!.card;
  expect(visibleImCardActions(stateCard).map(cardActionClickable)).toEqual([true, false, false]);
  stateCard.actions[0].state = "done";
  expect(cardActionClickable(stateCard.actions[0])).toBe(false);
  const fresh = imCardDemoItems().find((item) => item.labelKey.endsWith("states"))!;
  expect(cardActionClickable(fresh.card.actions[0])).toBe(true);
  const hidden = imCardDemoDoc(true);
  expect(hidden.inaccessible).toBe(true);
  expect([hidden.title, hidden.excerpt, hidden.owner]).toEqual(["", "", ""]);
  expect(imCardDemoTodo().cardActionUrl).not.toBe("");
});

it("任务卡片演示使用两种会话路由，切换状态后可恢复截图中的样例", () => {
  const now = new Date(2026, 11, 14);
  const tasks = imCardDemoTasks(now);
  expect(tasks.map(({ link, meta }) => [link.agentId, link.convId, meta.status, meta.time])).toEqual([
    ["3994", "1696763", "COMPLETE", new Date(2026, 10, 30).getTime()],
    ["4585", "1697039", "FAILED", new Date(2026, 11, 14, 18, 38).getTime()],
  ]);
  tasks[1].meta.status = "EXECUTING";
  expect(imCardDemoTasks(now)[1].meta.status).toBe("FAILED");
});
