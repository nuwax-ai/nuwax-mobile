import { expect, it, vi } from "vitest";
vi.mock("@/utils/i18n", () => ({ emptyI18nParams: () => ({}), t: () => "" }));
import { imVoteApplyPendingVote } from "@/utils/im/imVoteTally.uts";
import { imVoteCreatorName, imVoteUserViews } from "@/utils/im/imVoteDisplay.uts";

it("首次投票时实时增加该选项票数、总票数与占比", () => {
  const result = imVoteApplyPendingVote([1, 2], [0, 0], [], [1]);
  expect(result.total).toBe(1);
  expect(result.options.map((row) => [row.no, row.count, row.percent])).toEqual([[1, 1, 100], [2, 0, 0]]);
});

it("切换已投选项时从旧选项扣减并加到新选项，总票数不变", () => {
  const result = imVoteApplyPendingVote([1, 2, 3], [3, 1, 0], [1], [3]);
  expect(result.total).toBe(4);
  expect(result.options.map((row) => [row.no, row.count])).toEqual([[1, 2], [2, 1], [3, 1]]);
  expect(result.options.map((row) => Math.round(row.percent))).toEqual([50, 25, 25]);
});

it("多选改选按最终选择重算，取消全部选择时扣除本人原票", () => {
  const changed = imVoteApplyPendingVote([1, 2, 3], [2, 3, 0], [1, 2], [2, 3]);
  expect(changed.total).toBe(5);
  expect(changed.options.map((row) => row.count)).toEqual([1, 3, 1]);
  expect(changed.options.map((row) => row.percent)).toEqual([20, 60, 20]);

  const cleared = imVoteApplyPendingVote([1, 2], [2, 1], [1], []);
  expect(cleared.total).toBe(2);
  expect(cleared.options.map((row) => row.count)).toEqual([1, 1]);
  expect(cleared.options.map((row) => row.percent)).toEqual([50, 50]);
});

it("解析投票人昵称头像列表并兼容 null/缺失字段", () => {
  const voters = imVoteUserViews({ voters: [
    { userId: "1931463741537304579", nickName: "小明", userName: "ming", avatar: "https://example.com/a.png" },
    { userId: 42, nickName: "", userName: "lisi", avatar: null },
    null,
    "bad",
  ] }, "voters");
  expect(voters.map((v) => [v.userId, v.displayName, v.avatarRaw])).toEqual([
    ["1931463741537304579", "小明", "https://example.com/a.png"],
    ["42", "lisi", ""],
  ]);
  expect(imVoteUserViews({ voters: null }, "voters")).toEqual([]);
  expect(imVoteCreatorName({ creatorNickName: "发起人", creatorUserName: "creator" })).toBe("发起人");
  expect(imVoteCreatorName({ creatorNickName: null, creatorUserName: "creator" })).toBe("creator");
  expect(imVoteCreatorName({})).toBe("");
});
