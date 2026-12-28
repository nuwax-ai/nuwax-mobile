import { expect, it, vi } from "vitest";
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/servers/useRequest", () => ({ default: request }));
import {
  apiImVoteClose, apiImVoteCreate, apiImVoteDelete, apiImVoteDetail,
  apiImVoteListByGroup, apiImVoteListMyCreated, apiImVoteListMyGroups, apiImVoteSubmit, apiImVoteUpdate,
  buildImVoteCreateBody, buildImVoteGroupBody, buildImVoteIdBody, buildImVoteSubmitBody, buildImVoteUpdateBody,
  imVoteCreatedIdFromResponse, imVoteIdByTitleFromList,
  validateImVoteCreate, validateImVoteId, validateImVoteUpdate,
} from "@/servers/imVote/imVote.uts";
import { ImVoteDraftOption } from "@/utils/im/imCreationDrafts.uts";

function option(id: number, text: string, url = "") {
  const item = new ImVoteDraftOption(id);
  item.label = text;
  item.url = url;
  return item;
}

it("全部投票接口使用用户态请求并原样发送安全序列化的请求体", async () => {
  const createBody = '{"groupConvId":1931463741537304579,"title":"投票","options":["A","B"]}';
  const updateBody = '{"id":1931463741537304579,"title":"新主题","options":null}';
  const submitBody = '{"voteId":1931463741537304579,"optionNos":[1,3]}';
  const idBody = buildImVoteIdBody("1931463741537304579");
  expect(idBody).toBe('{"id":1931463741537304579}');
  const groupBody = buildImVoteGroupBody("1931463741537304579");
  expect(groupBody).toBe('{"groupConvId":1931463741537304579}');
  request.mockResolvedValue({ code: "0000", data: null });
  await apiImVoteCreate(createBody);
  await apiImVoteUpdate(updateBody);
  await apiImVoteSubmit(submitBody);
  await apiImVoteListMyGroups();
  await apiImVoteListMyCreated();
  await apiImVoteListByGroup(groupBody);
  await apiImVoteDetail(idBody);
  await apiImVoteDelete(idBody);
  await apiImVoteClose(idBody);
  expect(request).toHaveBeenNthCalledWith(1, { url: "/api/vote/create", method: "POST", data: createBody, suppressErrorToast: true });
  expect(request).toHaveBeenNthCalledWith(2, { url: "/api/vote/update", method: "POST", data: updateBody, suppressErrorToast: true });
  expect(request).toHaveBeenNthCalledWith(3, { url: "/api/vote/submit", method: "POST", data: submitBody, suppressErrorToast: true });
  expect(request).toHaveBeenNthCalledWith(4, {
    url: "/api/vote/list-my-groups",
    method: "POST",
    header: { "Content-Type": "application/x-www-form-urlencoded" },
    suppressErrorToast: true,
  });
  expect(request).toHaveBeenNthCalledWith(5, {
    url: "/api/vote/list-my-created",
    method: "POST",
    header: { "Content-Type": "application/x-www-form-urlencoded" },
    suppressErrorToast: true,
  });
  expect(request).toHaveBeenNthCalledWith(6, { url: "/api/vote/list-by-group", method: "POST", data: groupBody, suppressErrorToast: true });
  expect(request).toHaveBeenNthCalledWith(7, { url: "/api/vote/detail", method: "POST", data: idBody, suppressErrorToast: true });
  expect(request).toHaveBeenNthCalledWith(8, { url: "/api/vote/delete", method: "POST", data: idBody, suppressErrorToast: true });
  expect(request).toHaveBeenNthCalledWith(9, { url: "/api/vote/close", method: "POST", data: idBody, suppressErrorToast: true });
});

it("投票 id 校验覆盖 int64 边界", () => {
  expect(validateImVoteId("1931463741537304579")).toBe(true);
  expect(validateImVoteId("9223372036854775807")).toBe(true);
  for (const id of ["", "0", "1e3", "123,\"x\":1", "9223372036854775808"]) {
    expect(validateImVoteId(id)).toBe(false);
  }
});

it("创建请求体保留长群 ID 并安全编码标题、选项和链接", () => {
  const options = [option(1, ' A "quoted" '), option(2, "周五")];
  expect(validateImVoteCreate("1931463741537304579", " 投票 ", options, 0, 123, "")).toBe("");
  const body = buildImVoteCreateBody("1931463741537304579", " 投票 ", options, true, false, 0, "");
  expect(body).toContain('"groupConvId":1931463741537304579');
  expect(JSON.parse(body)).toMatchObject({ title: "投票", link: null, options: ['A "quoted"', "周五"], multiSelect: true, anonymous: false, deadline: null });
  const withLink = JSON.parse(buildImVoteCreateBody("1931463741537304579", "投票", options, false, false, 0, " https://example.com/a "));
  expect(withLink).toMatchObject({ link: "https://example.com/a" });
});

it("创建校验拒绝非法群 ID、过期时间、选项链接与非法投票链接", () => {
  const options = [option(1, "A"), option(2, "B")];
  for (const id of ["", "0", "1e3", "123,\"x\":1", "9223372036854775808"]) {
    expect(validateImVoteCreate(id, "标题", options, 0, 100, "")).toBe("Mobile.ImCreate.voteGroupRequired");
  }
  expect(validateImVoteCreate("123", "标题", options, 100, 100, "")).toBe("Mobile.ImCreate.deadlineExpired");
  expect(validateImVoteCreate("123", "标题", [option(1, "A", "https://example.com"), option(2, "B")], 0, 100, ""))
    .toBe("Mobile.ImCreate.voteOptionLinkUnsupported");
  expect(validateImVoteCreate("123", "标题", Array.from({ length: 21 }, (_, i) => option(i, `option ${i}`)), 0, 100, ""))
    .toBe("Mobile.ImCreate.voteOptionLimit");
  expect(validateImVoteCreate("123", "标题", [option(1, "x".repeat(101)), option(2, "B")], 0, 100, ""))
    .toBe("Mobile.ImCreate.voteOptionLength");
  expect(validateImVoteCreate("123", "标题", options, 0, 100, "ftp://example.com")).toBe("Mobile.ImCreate.voteLinkInvalid");
  expect(validateImVoteCreate("123", "标题", options, 0, 100, "https://example.com")).toBe("");
  expect(validateImVoteCreate("123", "标题", options, 0, 100, "  https://example.com/a?b=1  ")).toBe("");
  expect(validateImVoteCreate("123", "x".repeat(251), options, 0, 100, "")).toBe("Mobile.ImCreate.voteTitleTooLong");
  expect(validateImVoteCreate("123", "x".repeat(250), options, 0, 100, "")).toBe("");
  expect(validateImVoteCreate("123", "标题", options, 0, 100, `https://example.com/${"x".repeat(981)}`)).toBe("Mobile.ImCreate.voteLinkInvalid");
  expect(validateImVoteCreate("123", "标题", options, 0, 100, `https://example.com/${"x".repeat(980)}`)).toBe("");
  expect(validateImVoteCreate("123", "标题", options, 0, 100, `http://example.com/${"x".repeat(1000)}`)).toBe("Mobile.ImCreate.voteLinkInvalid");
});

it("更新请求体保留投票 id 精度，未锁定时提交选项、投票方式与链接", () => {
  const options = [option(1, ' A "quoted" '), option(2, "周五")];
  expect(validateImVoteUpdate("1931463741537304579", " 新主题 ", options, false, 0, 100, "https://example.com")).toBe("");
  const body = buildImVoteUpdateBody("1931463741537304579", " 新主题 ", options, true, false, 0, " https://example.com ", false);
  expect(body).toContain('"id":1931463741537304579');
  expect(JSON.parse(body)).toMatchObject({
    title: "新主题",
    description: null,
    link: "https://example.com",
    deadline: null,
    options: ['A "quoted"', "周五"],
    multiSelect: true,
    anonymous: false,
  });
});

it("更新在有人投票后锁定：选项、多选、匿名以 null 提交，链接仍可改且空串=清除", () => {
  const body = buildImVoteUpdateBody("123", "主题", [option(1, "A"), option(2, "B")], true, true, 1700000000000, "", true);
  expect(JSON.parse(body)).toMatchObject({ id: 123, link: "", options: null, multiSelect: null, anonymous: null, deadline: 1700000000000 });
  expect(validateImVoteUpdate("123", "主题", [], true, 0, 100, "")).toBe("");
  expect(validateImVoteUpdate("123", "主题", [option(1, "A")], true, 0, 100, "ftp://bad")).toBe("Mobile.ImCreate.voteLinkInvalid");
  expect(validateImVoteUpdate("123", "主题", [], true, 0, 100, `https://example.com/${"x".repeat(981)}`)).toBe("Mobile.ImCreate.voteLinkInvalid");
  expect(validateImVoteUpdate("123", "主题", [], true, 0, 100, `https://example.com/${"x".repeat(980)}`)).toBe("");
});

it("更新校验非法投票 id、空标题、过期截止时间与选项边界", () => {
  const options = [option(1, "A"), option(2, "B")];
  for (const id of ["", "0", "1e3", "123,\"x\":1", "9223372036854775808"]) {
    expect(validateImVoteUpdate(id, "主题", options, false, 0, 100, "")).toBe("Mobile.Common.operationFailed");
  }
  expect(validateImVoteUpdate("123", " ", options, false, 0, 100, "")).toBe("Mobile.ImCreate.requiredFields");
  expect(validateImVoteUpdate("123", "x".repeat(251), options, false, 0, 100, "")).toBe("Mobile.ImCreate.voteTitleTooLong");
  expect(validateImVoteUpdate("123", "x".repeat(250), options, false, 0, 100, "")).toBe("");
  expect(validateImVoteUpdate("123", "主题", options, false, 100, 100, "")).toBe("Mobile.ImCreate.deadlineExpired");
  expect(validateImVoteUpdate("123", "主题", [option(1, "A")], false, 0, 100, "")).toBe("Mobile.ImCreate.optionRequired");
  expect(validateImVoteUpdate("123", "主题", [option(1, "A"), option(2, " a ")], false, 0, 100, "")).toBe("Mobile.ImCreate.optionDuplicate");
  expect(validateImVoteUpdate("123", "主题", [option(1, "x".repeat(101)), option(2, "B")], false, 0, 100, ""))
    .toBe("Mobile.ImCreate.voteOptionLength");
});

it("提交请求体保留投票 id 精度，选项序号去重、丢弃非正数并保持顺序", () => {
  expect(buildImVoteSubmitBody("1931463741537304579", [3, 1, 3, 0, -2, 1])).toBe(
    '{"voteId":1931463741537304579,"optionNos":[3,1]}',
  );
  expect(buildImVoteSubmitBody("123", [2])).toBe('{"voteId":123,"optionNos":[2]}');
});

it("创建投票响应兼容直接 ID、VoteDto 与包装对象，缺失时按群列表标题兜底", () => {
  expect(imVoteCreatedIdFromResponse({ data: "1931463741537304579" } as any)).toBe("1931463741537304579");
  expect(imVoteCreatedIdFromResponse({ data: 123 } as any)).toBe("123");
  expect(imVoteCreatedIdFromResponse({ data: { id: "1931463741537304579", title: "投票" } } as any)).toBe("1931463741537304579");
  expect(imVoteCreatedIdFromResponse({ data: { voteId: "456" } } as any)).toBe("456");
  expect(imVoteCreatedIdFromResponse({ data: { vote: { id: "789" } } } as any)).toBe("789");
  expect(imVoteCreatedIdFromResponse({ data: null } as any)).toBe("");
  expect(imVoteCreatedIdFromResponse({ data: {} } as any)).toBe("");

  const list = {
    data: [
      { id: "100", title: "旧投票" },
      { id: "900", title: " 投票 " },
      { id: "901", title: "其他" },
      { id: "800", title: "投票" },
    ],
  };
  expect(imVoteIdByTitleFromList(list as any, "投票")).toBe("900");
  expect(imVoteIdByTitleFromList({ data: [] } as any, "投票")).toBe("");
  expect(imVoteIdByTitleFromList({ data: null } as any, "投票")).toBe("");
});
