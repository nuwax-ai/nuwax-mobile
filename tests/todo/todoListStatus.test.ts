import { describe, expect, it } from "vitest";
import { resolveTodoListCompleted, resolveTodoMyPartCompleted } from "@/utils/todoListStatus.uts";

describe("待办列表完成态", () => {
  it("我要办的优先看整体状态，整体未完成再看个人 myStatus", () => {
    expect(resolveTodoListCompleted("COMPLETED", "ACTIVE", 0)).toBe(true);
    expect(resolveTodoListCompleted("COMPLETED", "PENDING", 0)).toBe(true);
    expect(resolveTodoListCompleted("PENDING", "COMPLETED", 0)).toBe(true);
    expect(resolveTodoListCompleted("PENDING", "PENDING", 0)).toBe(false);
    expect(resolveTodoListCompleted("ACTIVE", "ACTIVE", 0)).toBe(false);
  });

  it("我要办的在 myStatus 缺失时只按整体状态", () => {
    expect(resolveTodoListCompleted("COMPLETED", "", 0)).toBe(true);
    expect(resolveTodoListCompleted("PENDING", "", 0)).toBe(false);
  });

  it("我分配的与群待办继续按整体状态判定", () => {
    expect(resolveTodoListCompleted("PENDING", "COMPLETED", 1)).toBe(false);
    expect(resolveTodoListCompleted("COMPLETED", "ACTIVE", 1)).toBe(true);
    expect(resolveTodoListCompleted("COMPLETED", "PENDING", 2)).toBe(true);
    expect(resolveTodoListCompleted("ACTIVE", "COMPLETED", 3)).toBe(false);
  });
});

describe("待办我自己那一份的完成态", () => {
  it("仅 myStatus 为已完成时判定为已完成", () => {
    expect(resolveTodoMyPartCompleted("COMPLETED")).toBe(true);
    expect(resolveTodoMyPartCompleted("PENDING")).toBe(false);
    expect(resolveTodoMyPartCompleted("ACTIVE")).toBe(false);
    expect(resolveTodoMyPartCompleted("")).toBe(false);
  });
});
