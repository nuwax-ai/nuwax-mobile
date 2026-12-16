import { expect, it } from "vitest";
import { imVoteApplyPendingVote } from "@/utils/im/imVoteTally.uts";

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
