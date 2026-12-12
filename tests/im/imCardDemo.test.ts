import { expect, it, vi } from "vitest";
vi.mock("@/utils/im/imRepoDocPreview", () => ({ ImRepoDocLink: class { raw = ""; title = ""; excerpt = ""; owner = ""; permissionKey = ""; inaccessible = false; } }));
vi.mock("@/utils/im/chatStagedMedia", () => ({ ChatStagedMedia: class {} }));
vi.mock("@/utils/im/imAgentStatus", () => ({ ImAgentStatusItem: class {} }));
import { imCardDemoDoc, imCardDemoItems, imCardDemoTodo } from "@/subpackages/pages/im-cards-demo/im-cards-demo-data.uts";
import { cardActionClickable, visibleImCardActions } from "@/utils/im/imMessageCard.uts";

it("演示卡片状态可重置，无权限样例不含文档内容", () => {
  const first = imCardDemoItems();
  const ai = first.find((item) => item.card.kind === "task")!;
  expect(cardActionClickable(ai.card.actions[0])).toBe(true);
  ai.card.actions[0].state = "done";
  expect(cardActionClickable(ai.card.actions[0])).toBe(false);
  const fresh = imCardDemoItems().find((item) => item.card.kind === "task")!;
  expect(cardActionClickable(fresh.card.actions[0])).toBe(true);
  const stateCard = first.find((item) => item.labelKey.endsWith("states"))!.card;
  expect(visibleImCardActions(stateCard).map(cardActionClickable)).toEqual([true, false, false]);
  const hidden = imCardDemoDoc(true);
  expect(hidden.inaccessible).toBe(true);
  expect([hidden.title, hidden.excerpt, hidden.owner]).toEqual(["", "", ""]);
  expect(imCardDemoTodo().cardActionUrl).not.toBe("");
});
