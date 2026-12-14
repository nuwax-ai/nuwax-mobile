import { expect, it } from "vitest";
import { imCreationEntriesFor, imCreationFormUrl, withoutTaskCreationEntry } from "@/utils/im/imCreationEntries.uts";

it("为云助理、普通群、私聊和智能体配置各自的创建入口", () => {
  const kinds = (...context: [boolean, boolean, boolean, boolean]) =>
    imCreationEntriesFor(...context).map((entry) => entry.kind);
  expect(kinds(false, true, true, false)).toEqual(["vote", "task", "lightApp", "todo", "schedule", "bot"]);
  expect(kinds(true, false, false, false)).toEqual(["vote", "todo"]);
  expect(kinds(false, false, false, true)).toEqual(["vote", "task", "lightApp", "todo", "schedule", "bot"]);
  expect(kinds(false, true, false, false)).toEqual(["vote", "task", "lightApp", "todo", "schedule", "bot"]);
  expect(kinds(false, false, false, false)).toEqual([]);
});

it("会话面板复用独立任务入口，创建区不再重复展示任务", () => {
  const entries = imCreationEntriesFor(false, true, false, false);
  expect(withoutTaskCreationEntry(entries).map((entry) => entry.kind))
    .toEqual(["vote", "lightApp", "todo", "schedule", "bot"]);
  expect(entries.map((entry) => entry.kind)).toContain("task");
  expect(withoutTaskCreationEntry(imCreationEntriesFor(true, false, false, false)).map((entry) => entry.kind))
    .toEqual(["vote", "todo"]);
});

it("把待办、日程指向现有真实创建页，保留群会话 ID 的精度", () => {
  expect(imCreationFormUrl("todo", "7890123456789012345"))
    .toBe("/pages/todo/todo?create=1&groupConvId=7890123456789012345");
  expect(imCreationFormUrl("todo", "")).toBe("/pages/todo/todo?create=1");
  expect(imCreationFormUrl("schedule", "")).toBe("/pages/schedule/schedule-create");
  for (const kind of ["vote", "lightApp", "bot"]) expect(imCreationFormUrl(kind, "")).toBe("");
});
