/**
 * V2 轨迹投影层单元测试（对齐 PC 端 tests/conversation/traceItems.test.ts 契约）。
 *
 * 保留工具分组、状态、类型识别和最终回答分离的主要行为。
 */
import { describe, expect, it } from "vitest";
import { getToolTraceActionKind, projectTurnTrace, TurnTraceInput, type TraceItem, type TraceToolRow } from "@/subpackages/components/ai-msg/conversationTrace.uts";

// ---------------------------------------------------------------------------
// 构造工具
// ---------------------------------------------------------------------------

function tag(
  executeId: string,
  type: string,
  status: string,
  name: string,
): string {
  return (
    `<markdown-custom-process executeId="${executeId}" type="${type}"` +
    ` status="${status}" name="${name}"></markdown-custom-process>`
  );
}

function processing(
  executeId: string,
  type: string,
  name: string,
  status: string,
  result: Record<string, unknown> | null = null,
): Record<string, unknown> {
  const item: Record<string, unknown> = {
    executeId,
    type,
    name,
    status,
    targetId: 0,
  };
  if (result != null) {
    item["result"] = result;
  }
  return item;
}

function project(options: {
  body?: string;
  think?: string;
  processing?: Array<Record<string, unknown>> | null;
  finalResult?: Record<string, unknown> | null;
  running?: boolean;
  messageKey?: string;
}) {
  const input = new TurnTraceInput();
  input.bodyText = options.body ?? "";
  input.thinkText = options.think ?? "";
  input.processingList = options.processing ?? null;
  input.finalResult = options.finalResult ?? null;
  input.running = options.running ?? false;
  input.messageKey = options.messageKey ?? "msg-1";
  return projectTurnTrace(input);
}

function rowById(items: TraceItem[], id: string): TraceToolRow | null {
  for (const item of items) {
    if (item.kind == "tool-group") {
      const found = item.rows.find((row) => row.id == id);
      if (found != null) return found;
    }
    if ((item.kind == "tool-row" || item.kind == "plan") && item.row?.id == id) {
      return item.row;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 分组投影
// ---------------------------------------------------------------------------

describe("分组投影", () => {
  it("连续两条工具成组，组 id 用首个节点 executeId（流式追加稳定）", () => {
    const p = project({
      body: tag("e1", "ToolCall", "FINISHED", "读取文件 a.ts") +
        "\n" +
        tag("e2", "ToolCall", "FINISHED", "执行命令 ls"),
    });
    expect(p.items).toHaveLength(1);
    const group = p.items[0];
    expect(group.kind).toBe("tool-group");
    expect(group.id).toBe("tool-group:e1");
    expect(group.rows.map((row) => row.id)).toEqual(["e1", "e2"]);
  });

  it("真实 update_plan ToolCall 在组内保留 todo 行与结构化步骤", () => {
    const todos = [
      { content: "初始化 workspace", status: "in_progress" },
      { content: "实现前端", status: "pending" },
    ];
    const p = project({
      body:
        tag("p1", "ToolCall", "FINISHED", "2 todos") +
        "\n" +
        tag("e1", "ToolCall", "FINISHED", "执行命令 ls"),
      processing: [
        processing("p1", "ToolCall", "2 todos", "FINISHED", {
          input: { todos },
          data: todos,
        }),
        processing("e1", "ToolCall", "执行命令 ls", "FINISHED", {
          kind: "execute",
          input: { command: "ls" },
        }),
      ],
    });
    expect(p.items).toHaveLength(1);
    expect(p.items[0].kind).toBe("tool-group");
    expect(p.items[0].rows.map((row) => row.kind)).toEqual([
      "todo",
      "terminal",
    ]);
    expect(p.items[0].rows[0].planSteps).toEqual([
      { content: "初始化 workspace", status: "in_progress" },
      { content: "实现前端", status: "pending" },
    ]);
  });

  it("OpenUI 切断分组且输出规范化 HTML 标签段", () => {
    const p = project({
      body:
        tag("e1", "ToolCall", "FINISHED", "读取文件 a.ts") +
        "\n" +
        tag("op1", "Event", "FINISHED", "nuwax_render_openui") +
        "\n" +
        tag("e2", "ToolCall", "FINISHED", "执行命令 ls"),
    });
    const kinds = p.items.map((item) => item.kind);
    expect(kinds).toEqual(["tool-row", "openui", "tool-row"]);
    expect(p.items[1].text).toContain("<markdown-custom-process");
    expect(p.items[1].text).toContain("nuwax_render_openui");
  });

  it("同 executeId 重复标签只保留最后一次（状态取最后一次）", () => {
    const p = project({
      body:
        tag("e1", "ToolCall", "EXECUTING", "执行命令 ls") +
        "\n" +
        tag("e1", "ToolCall", "FINISHED", "执行命令 ls"),
      processing: [
        processing("e1", "ToolCall", "执行命令 ls", "FINISHED", {
          kind: "execute",
          input: { command: "ls" },
        }),
      ],
    });
    const rows = [rowById(p.items, "e1")];
    expect(rows.filter((row) => row != null)).toHaveLength(1);
    const toolItems = p.items.filter(
      (item) => item.kind == "tool-row" || item.kind == "tool-group",
    );
    expect(toolItems).toHaveLength(1);
    expect(rowById(p.items, "e1")?.status).toBe("finished");
  });

});

// ---------------------------------------------------------------------------
// 状态解析
// ---------------------------------------------------------------------------

describe("状态解析", () => {
  it("finalResult 在场时残余 EXECUTING 判 failed（对齐 PC collectProcessingByKey）", () => {
    const p = project({
      running: false,
      body: tag("e1", "ToolCall", "EXECUTING", "执行命令 ls"),
      finalResult: { outputText: "回答", success: true },
    });
    expect(rowById(p.items, "e1")?.status).toBe("failed");
  });

});

// ---------------------------------------------------------------------------
// 工具类型识别（协议优先 → componentType → 名称启发式）
// ---------------------------------------------------------------------------

describe("工具类型识别", () => {
  it("kind=read/edit/write → file-read / file-edit；input.kind 同样生效", () => {
    expect(getToolTraceActionKind("ToolCall", "x", { kind: "read" })).toBe(
      "file-read",
    );
    expect(getToolTraceActionKind("ToolCall", "x", { kind: "edit" })).toBe(
      "file-edit",
    );
    expect(getToolTraceActionKind("ToolCall", "x", { kind: "write" })).toBe(
      "file-edit",
    );
    expect(
      getToolTraceActionKind("ToolCall", "x", { input: { kind: "read" } }),
    ).toBe("file-read");
  });

});

// ---------------------------------------------------------------------------
// 最终回答分离
// ---------------------------------------------------------------------------

describe("最终回答分离", () => {
  it("终态 outputText 优先作为最终回答", () => {
    const p = project({
      body: tag("e1", "ToolCall", "FINISHED", "读取文件 a.ts"),
      finalResult: { outputText: "这是最终回答。", success: true },
    });
    expect(p.finalAnswerText).toBe("这是最终回答。");
  });

  it("末段正文与 outputText 同源（outputText 包含末段）时移出轨迹", () => {
    const p = project({
      body:
        tag("e1", "ToolCall", "FINISHED", "读取文件 a.ts") +
        "\n\n前置说明。\n\n" +
        tag("e2", "ToolCall", "FINISHED", "执行命令 ls") +
        "\n\n这是最终回答的一部分。",
      finalResult: {
        outputText: "这是最终回答的一部分。后续补充内容。",
        success: true,
      },
    });
    expect(p.finalAnswerText).toContain("最终回答");
    const narrations = p.items.filter((item) => item.kind == "narration");
    expect(narrations.map((item) => item.text)).toEqual(["\n\n前置说明。"]);
  });

  it("运行态：末元素为正文段时提升为实时回答区", () => {
    const p = project({
      running: true,
      body:
        tag("e1", "ToolCall", "FINISHED", "读取文件 a.ts") +
        "\n\n过程说明。\n\n" +
        tag("e2", "ToolCall", "FINISHED", "执行命令 ls") +
        "\n\n正在流式输出的回答开头",
    });
    expect(p.finalAnswerText).toBe("正在流式输出的回答开头");
    const narrations = p.items.filter((item) => item.kind == "narration");
    expect(narrations.map((item) => item.text.trim())).toEqual(["过程说明。"]);
  });

});

// ---------------------------------------------------------------------------
// 指标与整轮状态
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 行摘要
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------
