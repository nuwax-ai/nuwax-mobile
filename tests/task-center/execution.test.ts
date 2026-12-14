import { describe, expect, it } from "vitest";
import { latestBoundLogId, taskDayOffset, nextTaskSlot, taskClockText, taskDateText } from "@/utils/taskExecution.uts";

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

it("今天、昨天、较早任务按本地零点区分，跨年不按经过的小时数计算", () => {
  const now = new Date(2027, 0, 1, 0, 2);
  expect(taskDayOffset(new Date(2027, 0, 1, 0, 0).getTime(), now)).toBe(0);
  expect(taskDayOffset(new Date(2026, 11, 31, 23, 59).getTime(), now)).toBe(1);
  expect(taskDayOffset(new Date(2026, 11, 30, 23, 59).getTime(), now)).toBe(2);
  expect(taskDayOffset(0, now)).toBe(2);
});
