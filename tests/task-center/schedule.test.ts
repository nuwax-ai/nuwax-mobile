import { describe, expect, it } from "vitest";
import { parseTaskCenterCron, taskCenterCron, taskCenterScheduleForEdit } from "@/utils/taskCenterSchedule.uts";

describe("任务频率", () => {
  it("生成符合服务端格式的周期与间隔，并能还原", () => {
    const weekly = taskCenterCron("weekly", 8, 30, 4, 1, 60);
    expect(weekly).toBe("0 30 8 ? * FRI");
    expect(parseTaskCenterCron(weekly)).toMatchObject({ period: "weekly", weekday: 4, hour: 8, minute: 30 });
    expect(parseTaskCenterCron(taskCenterCron("monthly", 9, 0, 0, 15, 60))).toMatchObject({ period: "monthly", day: 15 });
    expect(parseTaskCenterCron(taskCenterCron("interval", 0, 0, 0, 1, 120))).toMatchObject({ period: "interval", intervalMinutes: 120 });
  });

  it("拒绝越界频率，并保留不能编辑的既有 cron", () => {
    expect(taskCenterCron("weekly", 24, 0, 0, 1, 60)).toBe("");
    expect(taskCenterCron("interval", 0, 0, 0, 1, 45)).toBe("");
    expect(parseTaskCenterCron("0 15/5 9 * * ?").period).toBe("custom");
    expect(parseTaskCenterCron("0 15 9 ? * MON-FRI")).toMatchObject({ period: "custom", cron: "0 15 9 ? * MON-FRI" });
  });

  it("编辑单次任务时保留单次语义，缺失日期时要求重新选择", () => {
    expect(taskCenterScheduleForEdit("0 30 8 16 12 ?", 1, "2026-12-16T08:30:00")).toMatchObject({
      period: "once", date: "2026-12-16", hour: 8, minute: 30,
    });
    expect(taskCenterScheduleForEdit("0 0 9 * * ?", 1, "")).toMatchObject({ period: "once", date: "" });
    expect(taskCenterScheduleForEdit("0 0 9 * * ?", 0, "").period).toBe("daily");
    const exact = new Date("2026-12-16T08:30:42").getTime();
    expect(taskCenterScheduleForEdit("0 30 8 16 12 ?", 1, `${exact}`).timestamp).toBe(exact);
  });

  it("单次规则按设备本地日期和时间还原服务端带偏移的时间", () => {
    const local = new Date(2026, 11, 18, 0, 30);
    const utc = local.toISOString().replace("Z", "+00:00");
    expect(taskCenterScheduleForEdit("", 1, utc)).toMatchObject({
      period: "once", date: "2026-12-18", hour: 0, minute: 30, timestamp: local.getTime(),
    });
  });

  it("单次任务领取后使用真实执行时间，重新排期后仍显示新时间", () => {
    const latest = new Date(2026, 11, 18, 13, 30, 3).getTime();
    const next = new Date(2027, 11, 18, 13, 30).toISOString();
    const cron = "0 30 13 18 12 ?";
    expect(taskCenterScheduleForEdit(cron, 1, next, "COMPLETE", latest)).toMatchObject({
      period: "once", date: "2026-12-18", hour: 13, minute: 30, timestamp: latest,
    });
    expect(taskCenterScheduleForEdit(cron, 1, next, "CREATE", latest).date).toBe("2027-12-18");
  });
});
