/**
 * V2 轨迹投影层单元测试（对齐 PC 端 tests/conversation/traceItems.test.ts 契约）。
 *
 * 保留工具分组、状态、类型识别和最终回答分离的主要行为。
 */
import { describe, expect, it } from "vitest";
import {
  getToolTraceActionKind,
  projectTurnTrace,
  readTracePlanSteps,
  TurnTraceInput,
  type TraceItem,
  type TraceToolRow,
} from "@/subpackages/components/ai-msg/conversationTrace.uts";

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

function groupItems(items: TraceItem[]): TraceItem[] {
  return items.filter((item) => item.kind == "tool-group");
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

  it("正文切断分组：工具组-正文-工具组 产生两组与中间 narration（末段提升为回答）", () => {
    const p = project({
      body:
        tag("e1", "ToolCall", "FINISHED", "读取文件 a.ts") +
        "\n" +
        tag("e2", "ToolCall", "FINISHED", "执行命令 ls") +
        "\n\n中间说明正文。\n\n" +
        tag("e3", "ToolCall", "FINISHED", "读取文件 b.ts") +
        "\n" +
        tag("e4", "ToolCall", "FINISHED", "执行命令 pwd"),
    });
    const groups = groupItems(p.items);
    expect(groups).toHaveLength(2);
    expect(groups[0].id).toBe("tool-group:e1");
    expect(groups[1].id).toBe("tool-group:e3");
    // 终态无 outputText 回退：从后向前找最后一段非空正文（跳过工具，对齐 PC）
    // → 「中间说明正文」提升为回答区，轨迹内不再保留 narration
    expect(p.finalAnswerText).toContain("中间说明正文");
    expect(p.items.some((item) => item.kind == "narration")).toBe(false);
  });

  it("Plan 切断分组且自身为独立 plan 项", () => {
    const p = project({
      body:
        tag("e1", "ToolCall", "FINISHED", "读取文件 a.ts") +
        "\n" +
        tag("p1", "Plan", "FINISHED", "执行计划") +
        "\n" +
        tag("e2", "ToolCall", "FINISHED", "执行命令 ls"),
    });
    const kinds = p.items.map((item) => item.kind);
    expect(kinds).toEqual(["tool-row", "plan", "tool-row"]);
    expect(p.items[1].row?.componentType).toBe("Plan");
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

  it("单独出现的 update_plan ToolCall 使用 plan 展示项", () => {
    const todos = [{ content: "回归验证", status: "pending" }];
    const p = project({
      body: tag("p1", "ToolCall", "FINISHED", "1 todos"),
      processing: [
        processing("p1", "ToolCall", "1 todos", "FINISHED", {
          input: { todos },
          data: todos,
        }),
      ],
    });
    expect(p.items).toHaveLength(1);
    expect(p.items[0].kind).toBe("plan");
    expect(p.items[0].row?.planSteps).toHaveLength(1);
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

  it("验收场景4 复现：同 executeId 两次标签 + 两个重复读取 + 独立末段正文", () => {
    const p = project({
      body:
        tag("d1", "ToolCall", "EXECUTING", "执行命令 npm ls") +
        "\n" +
        tag("d1", "ToolCall", "FINISHED", "执行命令 npm ls") +
        "\n" +
        tag("d2", "ToolCall", "FINISHED", "读取文件 a.ts") +
        "\n" +
        tag("d3", "ToolCall", "FINISHED", "读取文件 b.ts") +
        "\n\n以上过程展示了重复调用的合并与保留。",
      processing: [
        processing("d1", "ToolCall", "执行命令 npm ls", "FINISHED", {
          kind: "execute",
          input: { command: "npm ls" },
        }),
        processing("d2", "ToolCall", "读取文件 a.ts", "FINISHED", {
          kind: "read",
          input: { file_path: "/workspace/a.ts" },
        }),
        processing("d3", "ToolCall", "读取文件 b.ts", "FINISHED", {
          kind: "read",
          input: { file_path: "/workspace/b.ts" },
        }),
      ],
      finalResult: {
        outputText: "去重规则与 PC 一致：同 executeId 保留最后一次状态，不同 executeId 的重复动作逐次保留。",
        success: true,
      },
    });
    // d1 去重合并：d1+d2+d3 连续成一组 3 行，无独立 d1 行
    const groups = groupItems(p.items);
    expect(groups).toHaveLength(1);
    expect(groups[0].rows.map((row) => row.id)).toEqual(["d1", "d2", "d3"]);
    expect(p.items.some((item) => item.kind == "tool-row")).toBe(false);
    // 末段正文与 outputText 不同源 → 保留在轨迹内
    const narrations = p.items.filter((item) => item.kind == "narration");
    expect(narrations).toHaveLength(1);
    expect(narrations[0].text).toContain("以上过程");
    // d1 行状态取最终态（FINISHED）
    const d1Row = groups[0].rows.find((row) => row.id == "d1");
    expect(d1Row?.status).toBe("finished");
  });

  it("活动组：仅运行轮最末尾未被超越的组为 active", () => {
    const p = project({
      running: true,
      body:
        tag("e1", "ToolCall", "FINISHED", "读取文件 a.ts") +
        "\n" +
        tag("e2", "ToolCall", "FINISHED", "执行命令 ls") +
        "\n\n中间正文。\n\n" +
        tag("e3", "ToolCall", "FINISHED", "读取文件 b.ts") +
        "\n" +
        tag("e4", "ToolCall", "EXECUTING", "执行命令 pwd"),
    });
    const groups = groupItems(p.items);
    expect(groups).toHaveLength(2);
    expect(groups[0].active).toBe(false);
    expect(groups[1].active).toBe(true);
    // 运行态末元素为工具：正文段留轨迹、无实时回答区
    expect(p.finalAnswerText).toBe("");
    expect(
      p.items.some((item) => item.kind == "narration"),
    ).toBe(true);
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

  it("processingList 状态优先于标签 status", () => {
    const p = project({
      body: tag("e1", "ToolCall", "EXECUTING", "执行命令 ls"),
      processing: [processing("e1", "ToolCall", "执行命令 ls", "FAILED")],
    });
    expect(rowById(p.items, "e1")?.status).toBe("failed");
  });

});

// ---------------------------------------------------------------------------
// 工具类型识别（协议优先 → componentType → 名称启发式）
// ---------------------------------------------------------------------------

describe("Plan 步骤协议兼容", () => {
  it("兼容 PC 实际 payload 的 result.input.todos", () => {
    expect(
      readTracePlanSteps({
        input: {
          todos: [
            { content: "初始化 workspace", status: "in_progress" },
            { content: "构建验证", status: "pending" },
          ],
        },
      }),
    ).toEqual([
      { content: "初始化 workspace", status: "in_progress" },
      { content: "构建验证", status: "pending" },
    ]);
  });
});

describe("工具类型识别", () => {
  it("kind=execute 或 input.command（含 rawInput 嵌套）→ terminal", () => {
    expect(getToolTraceActionKind("ToolCall", "x", { kind: "execute" })).toBe(
      "terminal",
    );
    expect(
      getToolTraceActionKind("ToolCall", "x", { input: { command: "ls" } }),
    ).toBe("terminal");
    expect(
      getToolTraceActionKind("ToolCall", "x", {
        input: { rawInput: { command: "ls" } },
      }),
    ).toBe("terminal");
  });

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

  it("componentType 映射：Plan→todo Skill→skill Knowledge→search Page→browser", () => {
    expect(getToolTraceActionKind("Plan", "任意", null)).toBe("todo");
    expect(getToolTraceActionKind("Skill", "任意", null)).toBe("skill");
    expect(getToolTraceActionKind("Knowledge", "任意", null)).toBe("search");
    expect(getToolTraceActionKind("Page", "任意", null)).toBe("browser");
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

  it("终态无 outputText 时回退：最后一段非空正文提升为回答", () => {
    const p = project({
      body:
        tag("e1", "ToolCall", "FINISHED", "读取文件 a.ts") +
        "\n\n过程说明。\n\n" +
        tag("e2", "ToolCall", "FINISHED", "执行命令 ls") +
        "\n\n这段是最终回答。",
      finalResult: { outputText: "", success: true },
    });
    expect(p.finalAnswerText).toBe("这段是最终回答。");
    const narrations = p.items.filter((item) => item.kind == "narration");
    expect(narrations.map((item) => item.text.trim())).toEqual(["过程说明。"]);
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

describe("轨迹指标", () => {
  it("hasTrace 边界：纯文本终态无轨迹；有思考或运行中则有轨迹", () => {
    expect(project({ body: "只有正文的回答。" }).hasTrace).toBe(false);
    expect(project({ body: "回答。", think: "思考内容" }).hasTrace).toBe(true);
    expect(project({ running: true, body: "流式回答" }).hasTrace).toBe(true);
    expect(
      project({ body: tag("e1", "ToolCall", "FINISHED", "读取文件") }).hasTrace,
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 行摘要
// ---------------------------------------------------------------------------

describe("行摘要", () => {
  it("file-edit 多 diff：fileCount=N、meta=+N -M、单路径 target；全新建 isCreate", () => {
    const p = project({
      body: tag("e1", "ToolCall", "FINISHED", "编辑文件"),
      processing: [
        processing("e1", "ToolCall", "编辑文件", "FINISHED", {
          kind: "edit",
          input: {},
          data: [
            { type: "diff", path: "a.ts", oldText: "", newText: "line1\nline2" },
            { type: "diff", path: "b.ts", oldText: "old", newText: "new" },
          ],
        }),
      ],
    });
    const row = rowById(p.items, "e1");
    expect(row?.kind).toBe("file-edit");
    expect(row?.fileCount).toBe(2);
    expect(row?.target).toBe("a.ts");
    expect(row?.meta).toBe("+3 -1");
    expect(row?.isCreate).toBe(false);
  });

  it("files 徽标链数据（对齐 PC ProcessNodeRow.files）：file-read 单路径、file-edit=diffs 路径、其余为空", () => {
    const read = project({
      body: tag("r1", "ToolCall", "FINISHED", "读取文件 a.ts"),
      processing: [
        processing("r1", "ToolCall", "读取文件 a.ts", "FINISHED", {
          kind: "read",
          input: { file_path: "/home/user/9/a.ts" },
        }),
      ],
    });
    expect(rowById(read.items, "r1")?.files).toEqual(["/home/user/9/a.ts"]);

    const edit = project({
      body: tag("e1", "ToolCall", "FINISHED", "编辑文件"),
      processing: [
        processing("e1", "ToolCall", "编辑文件", "FINISHED", {
          kind: "edit",
          input: {},
          data: [
            { type: "diff", path: "/home/user/9/a.ts", oldText: "", newText: "x" },
            { type: "diff", path: "b.md", oldText: "y", newText: "z" },
          ],
        }),
      ],
    });
    expect(rowById(edit.items, "e1")?.files).toEqual([
      "/home/user/9/a.ts",
      "b.md",
    ]);

    const terminal = project({
      body: tag("t1", "ToolCall", "FINISHED", "执行命令 ls"),
      processing: [
        processing("t1", "ToolCall", "执行命令 ls", "FINISHED", {
          kind: "execute",
          input: { command: "ls" },
        }),
      ],
    });
    expect(rowById(terminal.items, "t1")?.files).toEqual([]);
  });

});

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------
