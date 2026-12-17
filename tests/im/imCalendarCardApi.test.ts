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
