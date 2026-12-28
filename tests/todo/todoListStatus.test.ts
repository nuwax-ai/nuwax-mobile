import { describe, expect, it } from "vitest";
import { resolveTodoListCompleted } from "@/utils/todoListStatus.uts";

describe("待办列表完成态", () => {
  it("我要办的按自己的 myStatus 判定完成", () => {
    expect(resolveTodoListCompleted("PENDING", "COMPLETED", 0)).toBe(true);
    expect(resolveTodoListCompleted("COMPLETED", "ACTIVE", 0)).toBe(false);
    expect(resolveTodoListCompleted("PENDING", "PENDING", 0)).toBe(false);
  });

  it("我要办的在 myStatus 缺失时回退整体状态", () => {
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
