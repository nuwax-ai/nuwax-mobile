import { expect, it, vi, beforeEach } from "vitest";
const state = vi.hoisted(() => ({ busy: vi.fn() }));
vi.mock("@/servers/calendar/calendar", () => ({ apiCalendarBusy: state.busy }));
vi.mock("@/utils/i18n", () => ({ emptyI18nParams: () => ({}), t: () => "" }));
import { countImCalendarConflicts, fetchImCalendarConflicts } from "@/utils/im/imCalendarConflict";

beforeEach(() => state.busy.mockReset());
it("仅计算实际重叠的其他日程，边界相接不算冲突", () => {
  const slots = [
    { startTime: 1000, endTime: 2000, title: "本日程" },
    { startTime: 1500, endTime: 2500, title: "其他" },
    { startTime: 2000, endTime: 3000, title: "相邻" },
    { startTime: 1, endTime: 1000, title: "前一场" },
  ];
  expect(countImCalendarConflicts(slots, 1000, 2000, "本日程")).toBe(1);
  expect(countImCalendarConflicts([], 1000, 2000, "本日程")).toBe(0);
  expect(countImCalendarConflicts([{ startTime: "bad", endTime: 2000 }], 1000, 2000, "本日程")).toBeNull();
});
it("查询本人的忙闲并保留长 ID；失败或畸形数据不伪报无冲突", async () => {
  state.busy.mockResolvedValueOnce({ code: "0000", data: [] });
  expect(await fetchImCalendarConflicts("1931463741537304579", 1000, 2000, "评审")).toBe(0);
  expect(state.busy).toHaveBeenCalledWith(expect.objectContaining({ contactUserId: "1931463741537304579", beginTime: "1000", endTime: "2000" }), true);
  state.busy.mockResolvedValueOnce({ code: "403", data: [] }).mockResolvedValueOnce({ code: "0000", data: null }).mockRejectedValueOnce(new Error("offline"));
  expect(await fetchImCalendarConflicts("123", 1000, 2000, "评审")).toBeNull();
  expect(await fetchImCalendarConflicts("123", 1000, 2000, "评审")).toBeNull();
  expect(await fetchImCalendarConflicts("123", 1000, 2000, "评审")).toBeNull();
  expect(await fetchImCalendarConflicts("123", 2000, 1000, "评审")).toBeNull();
});
