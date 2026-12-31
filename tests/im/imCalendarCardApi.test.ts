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
  req.scope = "ALL";
  await apiCalendarDetail(req, true);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/detail", method: "POST", data: '{"id":1931463741537304579}', suppressErrorToast: true, suppressAuthRedirect: true,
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

it("我创建的日程分页按平台分页结构提交 queryFilter，含 myStatuses 且未传不输出", async () => {
  const { apiCalendarListMyCreated } = await import("@/servers/calendar/calendar");
  const { CalendarEventPageQueryReq } = await import("@/types/interfaces/calendar");
  state.request.mockClear();
  const req = new CalendarEventPageQueryReq();
  req.queryFilter.beginTime = "1797462000000";
  req.queryFilter.endTime = "1797465600000";
  req.queryFilter.category = "TODO";
  req.queryFilter.statuses = ["PENDING", "ACTIVE"];
  req.queryFilter.myStatuses = ["ACTIVE", "ON_HOLD"];
  req.queryFilter.keyword = "方案";
  req.queryFilter.groupConvId = "1931463741537304579";
  req.current = 1;
  req.pageSize = 20;
  await apiCalendarListMyCreated(req);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/list-my-created",
    method: "POST",
    data: '{"queryFilter":{"beginTime":1797462000000,"endTime":1797465600000,"category":"TODO","statuses":["PENDING","ACTIVE"],"myStatuses":["ACTIVE","ON_HOLD"],"keyword":"方案","groupConvId":"1931463741537304579"},"current":1,"pageSize":20}',
  }));

  state.request.mockClear();
  const minimal = new CalendarEventPageQueryReq();
  await apiCalendarListMyCreated(minimal);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    data: '{"queryFilter":{},"current":1,"pageSize":10}',
  }));
});

it("我的列表合并分页支持 myStatuses，与整体状态过滤同传", async () => {
  const { apiCalendarListMyCreatedAndParticipated } = await import("@/servers/calendar/calendar");
  const { CalendarEventPageQueryReq } = await import("@/types/interfaces/calendar");
  state.request.mockClear();
  const req = new CalendarEventPageQueryReq();
  req.queryFilter.category = "TODO";
  req.queryFilter.statuses = ["ACTIVE"];
  req.queryFilter.myStatuses = ["PENDING", "ACTIVE"];
  req.queryFilter.groupConvId = "1931463741537304579";
  req.current = 3;
  req.pageSize = 15;
  await apiCalendarListMyCreatedAndParticipated(req);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/list-my-created-and-participated",
    method: "POST",
    data: '{"queryFilter":{"category":"TODO","statuses":["ACTIVE"],"myStatuses":["PENDING","ACTIVE"],"groupConvId":"1931463741537304579"},"current":3,"pageSize":15}',
  }));
});

it("群待办分页按来源群查询并提交 myStatuses 过滤", async () => {
  const { apiCalendarListByGroup } = await import("@/servers/calendar/calendar");
  const { CalendarEventPageQueryReq } = await import("@/types/interfaces/calendar");
  state.request.mockClear();
  const req = new CalendarEventPageQueryReq();
  req.queryFilter.groupConvId = "1931463741537304579";
  req.queryFilter.statuses = ["PENDING", "ACTIVE"];
  req.queryFilter.myStatuses = ["ACTIVE"];
  req.current = 1;
  req.pageSize = 10;
  await apiCalendarListByGroup(req);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/list-by-group",
    method: "POST",
    data: '{"queryFilter":{"statuses":["PENDING","ACTIVE"],"myStatuses":["ACTIVE"],"groupConvId":"1931463741537304579"},"current":1,"pageSize":10}',
  }));
});

it("联系人工作日程分页提交 contactUserId 与 myStatuses 联系人参与状态", async () => {
  const { apiCalendarListContact } = await import("@/servers/calendar/calendar");
  const { CalendarContactPageQueryReq } = await import("@/types/interfaces/calendar");
  state.request.mockClear();
  const req = new CalendarContactPageQueryReq();
  req.queryFilter.contactUserId = "1931463741537304579";
  req.queryFilter.beginTime = "1797462000000";
  req.queryFilter.endTime = "1797465600000";
  req.queryFilter.category = "WORK";
  req.queryFilter.statuses = ["ACTIVE"];
  req.queryFilter.myStatuses = ["COMPLETED"];
  req.queryFilter.keyword = "评审";
  req.current = 1;
  req.pageSize = 10;
  await apiCalendarListContact(req);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/list-by-contact",
    method: "POST",
    data: '{"queryFilter":{"beginTime":1797462000000,"endTime":1797465600000,"category":"WORK","statuses":["ACTIVE"],"myStatuses":["COMPLETED"],"keyword":"评审","contactUserId":"1931463741537304579"},"current":1,"pageSize":10}',
  }));
});

it("创建日程提交明细字段并保留长 ID 与 epoch 毫秒格式", async () => {
  const { apiCalendarCreate } = await import("@/servers/calendar/calendar");
  const { CalendarEventCreateDto, CalendarParticipantReq, CalendarRepeatDto } = await import("@/types/interfaces/calendar");
  state.request.mockClear();
  const req = new CalendarEventCreateDto();
  req.category = "TODO";
  req.groupConvId = "1931463741537304579";
  req.title = "准备评审";
  req.description = "整理材料";
  req.allDay = false;
  req.startTime = "1797462000000";
  req.endTime = "1797465600000";
  req.priority = 3;
  req.remindEnabled = true;
  req.remindType = "ONCE";
  const participant = new CalendarParticipantReq();
  participant.userId = "1931463741537304580";
  participant.role = "EDITOR";
  req.participants = [participant];
  req.inviteGroupConvIds = ["1931463741537304579"];
  req.completeMode = "ANY_ONE";
  req.requireConfirmation = true;
  const repeat = new CalendarRepeatDto();
  repeat.freq = "WEEKLY";
  repeat.interval = 1;
  req.repeat = repeat;
  await apiCalendarCreate(req);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/create",
    method: "POST",
    data: '{"category":"TODO","groupConvId":"1931463741537304579","title":"准备评审","description":"整理材料","allDay":false,"startTime":1797462000000,"endTime":1797465600000,"priority":3,"remindEnabled":true,"remindType":"ONCE","participants":[{"userId":"1931463741537304580","role":"EDITOR"}],"inviteGroupConvIds":[1931463741537304579],"completeMode":"ANY_ONE","requireConfirmation":true,"repeat":{"freq":"WEEKLY","interval":1}}',
  }));
});

it("更新日程支持 scope/repeat/stopRepeat/clearEndTime 且 null 字段不输出", async () => {
  const { apiCalendarUpdate } = await import("@/servers/calendar/calendar");
  const { CalendarEventUpdateDto, CalendarRepeatDto } = await import("@/types/interfaces/calendar");
  state.request.mockClear();
  const req = new CalendarEventUpdateDto();
  req.id = "1931463741537304579";
  req.title = "更新标题";
  req.startTime = "1797462000000";
  req.endTime = "1797465600000";
  req.scope = "ALL";
  const repeat = new CalendarRepeatDto();
  repeat.freq = "WEEKLY";
  repeat.interval = 2;
  repeat.weekdays = [1, 3, 5];
  req.repeat = repeat;
  await apiCalendarUpdate(req);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    url: "/api/calendar/update",
    method: "POST",
    data: '{"id":1931463741537304579,"title":"更新标题","startTime":1797462000000,"endTime":1797465600000,"scope":"ALL","repeat":{"freq":"WEEKLY","interval":2,"weekdays":[1,3,5]}}',
  }));

  state.request.mockClear();
  const clearReq = new CalendarEventUpdateDto();
  clearReq.id = "1931463741537304579";
  clearReq.stopRepeat = true;
  clearReq.clearEndTime = true;
  await apiCalendarUpdate(clearReq);
  expect(state.request).toHaveBeenCalledWith(expect.objectContaining({
    data: '{"id":1931463741537304579,"stopRepeat":true,"clearEndTime":true}',
  }));
});
