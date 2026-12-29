import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.fn();
vi.mock("@/servers/calendar/calendar.uts", () => ({
  apiCalendarListMyCreatedAndParticipated: (...args: unknown[]) => apiMock(...args),
}));
vi.mock("@/utils/apiResponse", () => ({
  apiResCode: (res: { code: string }) => res.code,
  apiResData: (res: { data: unknown }) => res.data,
}));
vi.mock("@/utils/i18n", () => ({
  emptyI18nParams: () => new Map(),
  t: (key: string) => key,
  toI18nParams: (params: unknown) => params,
}));

function record(id: string, start: number) {
  return {
    id,
    title: `日程 ${id}`,
    startTime: `${start}`,
    endTime: `${start + 30 * 60 * 1000}`,
    allDay: false,
  };
}

describe("fetchMySchedulePage", () => {
  beforeEach(() => {
    apiMock.mockReset();
  });

  it("uses pageSize 300 and fetches all remaining pages within the range", async () => {
    const start = new Date(2026, 11, 21, 9, 0, 0).getTime();
    const requests: Array<{ pageSize: number; current: number }> = [];
    apiMock.mockImplementation(async (query: { pageSize: number; current: number }) => {
      requests.push({ pageSize: query.pageSize, current: query.current });
      if (query.current === 1) {
        return { code: "0000", data: { records: [record("1", start)], total: 301, size: 300, current: 1, pages: 2 } };
      }
      return { code: "0000", data: { records: [record("2", start + 60 * 60 * 1000)], total: 301, size: 300, current: 2, pages: 2 } };
    });
    const { fetchMySchedulePage } = await import("@/utils/scheduleRemote.uts");
    const result = await fetchMySchedulePage("2026-12-21", "2026-12-21", "", 1);
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(requests.map((item) => item.pageSize)).toEqual([300, 300]);
    expect(requests.map((item) => item.current)).toEqual([1, 2]);
    expect(result).not.toBeNull();
    expect(result!.items.map((item) => item.id)).toEqual(["1", "2"]);
    expect(result!.hasMore).toBe(false);
  });

  it("stops after the first page when there is no next page", async () => {
    const start = new Date(2026, 11, 22, 9, 0, 0).getTime();
    apiMock.mockResolvedValueOnce({
      code: "0000",
      data: { records: [record("3", start)], total: 1, size: 300, current: 1, pages: 1 },
    });
    const { invalidateScheduleItemsCache, fetchMySchedulePage } = await import("@/utils/scheduleRemote.uts");
    invalidateScheduleItemsCache();
    const result = await fetchMySchedulePage("2026-12-22", "2026-12-22", "", 1);
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(result!.items.map((item) => item.id)).toEqual(["3"]);
    expect(result!.hasMore).toBe(false);
  });
});
