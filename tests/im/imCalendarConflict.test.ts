import { expect, it, vi, beforeEach } from "vitest";
const state = vi.hoisted(() => ({ list: vi.fn(), stamp: "account-a" }));
vi.mock("@/servers/calendar/calendar", () => ({ apiCalendarListForImCard: state.list }));
vi.mock("@/utils/im/imSessionScope", () => ({ getImSessionStamp: () => state.stamp }));
vi.mock("@/utils/i18n", () => ({ emptyI18nParams: () => ({}), t: () => "" }));
import { countImCalendarConflicts, fetchImCalendarConflicts } from "@/utils/im/imCalendarConflict";

function event(id: string | number, start: number, end: number, title = "同名日程") {
  return { id, startTime: start, endTime: end, title, category: "WORK", status: "ACTIVE" };
}
function page(records: unknown[], current: number, total: number, size = 2) {
  return { code: "0000", data: { records, total, current, size, pages: Math.ceil(total / size) } };
}
beforeEach(() => { state.list.mockReset(); state.stamp = "account-a"; });

it("只排除当前 ID；同名且完全同时间的另一条仍是冲突", () => {
  const rows = [event("100", 1000, 2000), event("101", 1000, 2000), event("102", 2000, 3000)];
  expect(countImCalendarConflicts(rows, 1000, 2000, "100")).toBe(1);
  expect(countImCalendarConflicts(rows, 1000, 2000, "999")).toBe(2);
  expect(countImCalendarConflicts([], 1000, 2000, "100")).toBe(0);
  expect(countImCalendarConflicts([event(9007199254740992, 1000, 2000)], 1000, 2000, "100")).toBeNull();
  expect(countImCalendarConflicts([event("100", 1000, 2000), event("100", 1000, 2000)], 1000, 2000, "100")).toBeNull();
});

it("逐页读取本人进行中工作日程并保持长 ID，边界相接不计冲突", async () => {
  const calls: unknown[] = [];
  state.list.mockImplementation(async (query) => {
    calls.push({ current: query.current, filter: { ...query.queryFilter } });
    return query.current == 1
      ? page([event("1931463741537304579", 1000, 2000), event("1931463741537304580", 1000, 2000)], 1, 3)
      : page([event("103", 2000, 3000)], 2, 3);
  });
  expect(await fetchImCalendarConflicts("123", 1000, 2000, "1931463741537304579")).toBe(1);
  expect(calls).toEqual([
    { current: 1, filter: expect.objectContaining({ beginTime: "1000", endTime: "2000", category: "WORK", statuses: ["ACTIVE"] }) },
    { current: 2, filter: expect.objectContaining({ beginTime: "1000", endTime: "2000", category: "WORK", statuses: ["ACTIVE"] }) },
  ]);
});

it("异常、缺页、重复、分页变化或过多结果时不伪报无冲突", async () => {
  state.list.mockResolvedValueOnce({ code: "403", data: null })
    .mockResolvedValueOnce(page([], 1, 1))
    .mockResolvedValueOnce(page([event("1", 1000, 2000), event("1", 1000, 2000)], 1, 2))
    .mockResolvedValueOnce({ code: "0000", data: { records: [], total: 2001, size: 100, pages: 21, current: 1 } })
    .mockRejectedValueOnce(new Error("offline"));
  for (let i = 0; i < 5; i++) expect(await fetchImCalendarConflicts("123", 1000, 2000, "100")).toBeNull();
  expect(await fetchImCalendarConflicts("123", 2000, 1000, "100")).toBeNull();
  expect(await fetchImCalendarConflicts("123", NaN, 2000, "100")).toBeNull();
});

it("分页时账号变化则丢弃结果", async () => {
  state.list.mockImplementationOnce(async () => { state.stamp = "account-b"; return page([], 1, 0); });
  expect(await fetchImCalendarConflicts("123", 1000, 2000, "100")).toBeNull();
});

it("分页期间总数发生变化时放弃不完整结果", async () => {
  state.list.mockResolvedValueOnce(page([event("1", 1000, 2000), event("2", 1000, 2000)], 1, 3))
    .mockResolvedValueOnce(page([event("3", 1000, 2000), event("4", 1000, 2000)], 2, 4));
  expect(await fetchImCalendarConflicts("123", 1000, 2000, "100")).toBeNull();
});
