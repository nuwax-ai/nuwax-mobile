import { expect, it } from "vitest";
import { ImVoteDraftOption } from "@/utils/im/imCreationDrafts.uts";
import { buildImVoteCreateBody, validateImVoteCreate } from "@/utils/im/imVoteCreate.uts";

function option(id: number, text: string, url = "") {
  const item = new ImVoteDraftOption(id);
  item.label = text;
  item.url = url;
  return item;
}

it("与现有群投票接口对齐，保留长群 ID 并安全编码标题和选项", () => {
  const options = [option(1, ' A "quoted" '), option(2, "周五")];
  expect(validateImVoteCreate("1931463741537304579", " 投票 ", options, 0, 123)).toBe("");
  const body = buildImVoteCreateBody("1931463741537304579", " 投票 ", options, true, false, 0);
  expect(body).toContain('"groupConvId":1931463741537304579');
  expect(JSON.parse(body)).toMatchObject({ title: "投票", options: ['A "quoted"', "周五"], multiSelect: true, anonymous: false, deadline: null });
});

it("拒绝非法群 ID、过期时间及后端尚不支持的选项链接", () => {
  const options = [option(1, "A"), option(2, "B")];
  for (const id of ["", "0", "1e3", "123,\"x\":1", "9223372036854775808"]) {
    expect(validateImVoteCreate(id, "标题", options, 0, 100)).toBe("Mobile.ImCreate.voteGroupRequired");
  }
  expect(validateImVoteCreate("123", "标题", options, 100, 100)).toBe("Mobile.ImCreate.deadlineExpired");
  expect(validateImVoteCreate("123", "标题", [option(1, "A", "https://example.com"), option(2, "B")], 0, 100))
    .toBe("Mobile.ImCreate.voteOptionLinkUnsupported");
});

it("限制选项数量与每项长度，符合现有接口边界", () => {
  const longList = Array.from({ length: 21 }, (_, i) => option(i, `option ${i}`));
  expect(validateImVoteCreate("123", "标题", longList, 0, 100)).toBe("Mobile.ImCreate.voteOptionLimit");
  expect(validateImVoteCreate("123", "标题", [option(1, "x".repeat(101)), option(2, "B")], 0, 100))
    .toBe("Mobile.ImCreate.voteOptionLength");
});
