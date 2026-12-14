import { describe, expect, it } from "vitest";
import { latestBoundLogId, nextTaskSlot, taskClockText, taskDateText } from "@/utils/taskExecution.uts";

describe("任务执行定位", () => {
  const item = { id: "run-1", targetType: "Agent", targetId: "9", conversationId: "81", from: "task_center", requestStartTime: 100, createTime: 900 };
  it("共用智能体时只取绑定会话最近启动的任务，不混入手动对话或晚入库的旧日志", () => {
    const logs = [
      { ...item, id: "other", conversationId: "82", requestStartTime: 500 },
      { ...item, id: "chat", from: "chat", requestStartTime: 400 },
      item,
      { ...item, id: "run-2", requestStartTime: 200, createTime: 300 },
    ];
    expect(latestBoundLogId(logs, "81", "9")).toBe("run-2");
    expect(latestBoundLogId(logs, "", "9")).toBe("");
    expect(latestBoundLogId(logs, "81", "10")).toBe("");
  });
  it("新建单次任务的下一时间档跨日时同步日期", () => {
    const slot = nextTaskSlot(new Date(2026, 11, 31, 23, 48));
    expect(taskClockText(slot)).toBe("00:00");
    expect(taskDateText(slot)).toBe("2027-01-01");
    expect(taskClockText(nextTaskSlot(new Date(2026, 11, 14, 14, 0)))).toBe("14:30");
  });
});
