import { describe, expect, it } from "vitest";
import { copyTaskCenterParams } from "@/utils/taskCenterParams.uts";

describe("定时任务编辑参数", () => {
  it("保留 PC 任务的变量和执行上下文，只修改提示词", () => {
    const original = { message: "旧内容", variables: { region: "north" }, conversationId: 123, sandboxId: 456, keepConversation: 1 };
    const result = copyTaskCenterParams(original, "Agent", "新内容") as any;
    expect(result).toEqual({ ...original, message: "新内容" });
    expect(original.message).toBe("旧内容");
    expect(result.variables).not.toBe(original.variables);
  });

  it("保留工作流入参，拒绝损坏的历史参数", () => {
    expect(copyTaskCenterParams('{"file":"a","count":2}', "Workflow", "ignored")).toEqual({ file: "a", count: 2 });
    expect(copyTaskCenterParams("not-json", "Agent", "test")).toBeNull();
    expect(copyTaskCenterParams("[]", "Agent", "test")).toBeNull();
    const created = copyTaskCenterParams(null, "Agent", "提示词") as any;
    expect(created.message).toBe("提示词");
    expect(created.variables).toBeDefined();
  });
});
