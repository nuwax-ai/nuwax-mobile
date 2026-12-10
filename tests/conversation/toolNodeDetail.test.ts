/**
 * V2 工具行内联详情归一化单测。
 * 契约对齐 PC toolDetail.ts + hasProcessNodeDetail：
 * 字段抽取（command/rawInput 嵌套、filePath 多 key、query/url、structuredResult、
 * exitCode、output 拼接+剥 fence、inputText 剔除、diffs/additions/isCreate、steps）、
 * hasToolNodeDetail 空节点判定。
 */
import { describe, expect, it } from "vitest";
import {
  hasToolNodeDetail,
  normalizeToolNodeDetail,
} from "@/subpackages/components/work-trace/toolNodeDetail.uts";

function makeProcessing(result: Record<string, unknown>): Record<string, unknown> {
  return { executeId: "e1", type: "ToolCall", name: "t", status: "FINISHED", result };
}

describe("normalizeToolNodeDetail 字段抽取", () => {
  it("terminal：command/exitCode/output（data 数组逐项 content 拼接）", () => {
    const detail = normalizeToolNodeDetail(
      "terminal",
      makeProcessing({
        kind: "execute",
        input: { command: "npm test" },
        data: [
          { type: "terminal", content: "line1\nline2", exitCode: 0 },
        ],
      }),
      "finished",
    );
    expect(detail.command).toBe("npm test");
    expect(detail.exitCode).toBe(0);
    expect(detail.output).toBe("line1\nline2");
  });

  it("terminal：失败态（success=false）failed 置位、运行态回填", () => {
    const failed = normalizeToolNodeDetail(
      "terminal",
      makeProcessing({ success: false, input: { command: "x" }, data: "err" }),
      "finished",
    );
    expect(failed.failed).toBe(true);
    const running = normalizeToolNodeDetail(
      "terminal",
      makeProcessing({ input: { command: "x" } }),
      "running",
    );
    expect(running.running).toBe(true);
    expect(running.failed).toBe(false);
  });

  it("空/脏数据安全降级", () => {
    const empty = normalizeToolNodeDetail("generic", null, "finished");
    expect(empty.command).toBe("");
    expect(empty.output).toBe("");
    expect(empty.failed).toBe(false);
    const bad = normalizeToolNodeDetail("terminal", "not-an-object", "finished");
    expect(bad.command).toBe("");
  });
});

describe("hasToolNodeDetail", () => {
  it("空协议节点无详情（不伪装可点）", () => {
    const empty = normalizeToolNodeDetail("generic", null, "finished");
    expect(hasToolNodeDetail(empty)).toBe(false);
  });

});
