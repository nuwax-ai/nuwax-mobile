import { expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/servers/useRequest", () => ({ default: state.request }));
vi.mock("@/utils/appWebViewDetect", () => ({ applyXClientTypeHeader: () => {} }));
vi.mock("@/utils/authSession", () => ({ applyBearerAuthorization: () => {} }));
import { apiCalendarDetail } from "@/servers/calendar/calendar";
import { CalendarIdReq } from "@/types/interfaces/calendar";

it("聊天卡片的日历详情请求保留 int64 并静默处理后台失败", async () => {
  state.request.mockResolvedValue({ code: "0000", data: {} });
  const req = new CalendarIdReq();
  req.id = "1931463741537304579";
  await apiCalendarDetail(req, true);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/detail", data: '{"id":1931463741537304579}', suppressErrorToast: true, suppressAuthRedirect: true,
  }));
});

it("卡片忙闲查询使用静默选项并按整数毫秒和长 ID 传参", async () => {
  const { apiCalendarBusy } = await import("@/servers/calendar/calendar");
  const { CalendarBusyQueryReq } = await import("@/types/interfaces/calendar");
  state.request.mockClear();
  const req = new CalendarBusyQueryReq();
  req.contactUserId = "1931463741537304579";
  req.beginTime = "1797462000000";
  req.endTime = "1797465600000";
  await apiCalendarBusy(req, true);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/busy", data: '{"contactUserId":"1931463741537304579","beginTime":1797462000000,"endTime":1797465600000}',
    suppressErrorToast: true, suppressAuthRedirect: true,
  }));
});

it("冲突查询列表只取时间重叠的进行中工作日程，并静默失败", async () => {
  const { apiCalendarListForImCard } = await import("@/servers/calendar/calendar");
  const { CalendarEventPageQueryReq } = await import("@/types/interfaces/calendar");
  state.request.mockClear();
  const req = new CalendarEventPageQueryReq();
  req.queryFilter.beginTime = "1797462000000";
  req.queryFilter.endTime = "1797465600000";
  req.queryFilter.category = "WORK";
  req.queryFilter.statuses = ["ACTIVE"];
  req.current = 2;
  req.pageSize = 100;
  await apiCalendarListForImCard(req);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/list-my-created-and-participated",
    data: '{"queryFilter":{"beginTime":1797462000000,"endTime":1797465600000,"category":"WORK","statuses":["ACTIVE"]},"current":2,"pageSize":100}',
    suppressErrorToast: true, suppressAuthRedirect: true,
  }));
});

it("参与人退出日程按 id 与 scope 请求并保留长 ID", async () => {
  const { apiCalendarParticipantLeave } = await import("@/servers/calendar/calendar");
  state.request.mockClear();
  const req = new CalendarIdReq();
  req.id = "1931463741537304579";
  req.scope = "FOLLOWING";
  await apiCalendarParticipantLeave(req);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/participant/leave",
    method: "POST",
    data: '{"id":1931463741537304579,"scope":"FOLLOWING"}',
  }));
  state.request.mockClear();
  req.scope = null;
  await apiCalendarParticipantLeave(req);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    data: '{"id":1931463741537304579}',
  }));
});
