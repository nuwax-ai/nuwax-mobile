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
