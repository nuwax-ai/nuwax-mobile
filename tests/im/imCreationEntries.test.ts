import { expect, it } from "vitest";
import { imChatPlusActions, imCreationFormUrl, imMessageBizType } from "@/utils/im/imCreationEntries.uts";

const common = ["album", "camera", "call", "file"];

it.each([
  [1, "ChatBot", true, false, common],
  [1, "CloudAssistant", true, true, [...common, "vote", "todo", "schedule", "task", "lightApp", "library", "inspiration", "bot"]],
  [1, "CloudBot", true, false, [...common, "task", "lightApp", "library", "inspiration"]],
  [1, "LocalBot", true, false, [...common, "task", "lightApp", "library", "inspiration"]],
  [1, "", false, false, [...common, "todo", "schedule", "library"]],
  [2, "", false, false, [...common, "vote", "todo", "schedule", "library"]],
] as const)("按格位顺序显示会话 %i %s 的入口", (type, tag, agent, assistant, expected) => {
  expect(imChatPlusActions(type, type === 2 || type === 4, tag, agent, assistant, false, false, true, true)).toEqual(expected);
});

it("位置入口在 App 所有会话中均按固定顺序展示", () => {
  const appOrder = ["location", "vote", "todo", "schedule", "task", "lightApp", "library", "inspiration", "bot"];
  expect(imChatPlusActions(4, true, "", false, false, false, false, true, true, true))
    .toEqual([...common, "location", "vote", "todo", "schedule", "library"]);
  expect(imChatPlusActions(1, false, "", false, false, false, false, true, true, true))
    .toEqual([...common, "location", "todo", "schedule", "library"]);
  expect(imChatPlusActions(1, false, "LocalAssistant", true, true, false, false, true, true, true))
    .toEqual([...common, ...appOrder]);
  expect(imChatPlusActions(1, false, "ChatBot", true, false, false, false, true, true, true))
    .toEqual([...common, "location"]);
  expect(imChatPlusActions(1, false, "", false, false, false, true, true, true, true))
    .toEqual(["file", "location", "library"]);
});

it("按平台和租户能力隐藏通话和资料，并保留其他按钮的次序", () => {
  expect(imChatPlusActions(2, true, "", false, false, false, false, false, false))
    .toEqual(["album", "camera", "file", "vote", "todo", "schedule"]);
  expect(imChatPlusActions(1, false, "", false, false, false, true, true, true)).toEqual(["file", "library"]);
});

it("把待办、日程指向现有真实创建页，保留群会话 ID 的精度", () => {
  expect(imCreationFormUrl("todo", "7890123456789012345"))
    .toBe("/pages/todo/todo?create=1&groupConvId=7890123456789012345");
  expect(imCreationFormUrl("todo", "")).toBe("/pages/todo/todo?create=1");
  expect(imCreationFormUrl("schedule", "")).toBe("/pages/schedule/schedule-create");
  expect(imCreationFormUrl("schedule", "7890123456789012345"))
    .toBe("/pages/schedule/schedule-create?groupConvId=7890123456789012345");
  for (const kind of ["vote", "lightApp", "bot"]) expect(imCreationFormUrl(kind, "")).toBe("");
});

it("创建入口映射到 IM 消息组件 bizType，普通入口不带", () => {
  expect(["vote", "task", "lightApp", "todo", "schedule", "bot"].map(imMessageBizType))
    .toEqual(["Vote", "Task", "lightApp", "Todo", "Calendar", "Bot"]);
  expect(imMessageBizType("inspiration")).toBe("");
});

it("通话和 Bot 开关分别控制加号入口，其他助理功能保持原样", () => {
  const actions = imChatPlusActions(1, false, "CloudAssistant", true, true, false, false, false, true, true, false);
  expect(actions).not.toContain("call");
  expect(actions).not.toContain("bot");
  expect(actions).toContain("task");
  expect(actions).toContain("library");
});
