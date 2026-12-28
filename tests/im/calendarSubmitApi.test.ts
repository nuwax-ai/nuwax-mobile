import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/servers/useRequest", () => ({ default: state.request }));
vi.mock("@/utils/appWebViewDetect", () => ({ applyXClientTypeHeader: () => {} }));
vi.mock("@/utils/authSession", () => ({ applyBearerAuthorization: () => {} }));

it("创建者提交只带状态时不写附件和补充说明，长 ID 按数字字面量保留", async () => {
  const { apiCalendarSubmit } = await import("@/servers/calendar/calendar");
  const { CalendarSubmitReq } = await import("@/types/interfaces/calendar");
  state.request.mockResolvedValue({ code: "0000", data: {} });
  const req = new CalendarSubmitReq();
  req.id = "1931463741537304579";
  req.status = "COMPLETED";
  await apiCalendarSubmit(req);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/submit",
    method: "POST",
    data: '{"id":1931463741537304579,"status":"COMPLETED"}',
  }));
});

it("创建者提交时空附件和空白说明原样写出，表示清空", async () => {
  const { apiCalendarSubmit } = await import("@/servers/calendar/calendar");
  const { CalendarSubmitReq } = await import("@/types/interfaces/calendar");
  state.request.mockClear();
  state.request.mockResolvedValue({ code: "0000", data: {} });
  const req = new CalendarSubmitReq();
  req.id = "1931463741537304579";
  req.completeFileKeys = [];
  req.completeRemark = "";
  await apiCalendarSubmit(req);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/submit",
    data: '{"id":1931463741537304579,"completeFileKeys":[],"completeRemark":""}',
  }));
});

it("创建者提交时 null 的状态、附件和说明都不写入请求体", async () => {
  const { apiCalendarSubmit } = await import("@/servers/calendar/calendar");
  const { CalendarSubmitReq } = await import("@/types/interfaces/calendar");
  state.request.mockClear();
  state.request.mockResolvedValue({ code: "0000", data: {} });
  const req = new CalendarSubmitReq();
  req.id = "42";
  req.status = null;
  req.completeFileKeys = null;
  req.completeRemark = null;
  await apiCalendarSubmit(req);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    data: '{"id":42}',
  }));
});
