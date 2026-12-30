import {
  CONV_REACTION_EMOJIS_MAX,
  distinctReactionEmojis,
  parseSummaryReactionEmojis,
  reactionEmojisEqual,
} from "@/utils/im/convReaction.uts";
import { describe, expect, it } from "vitest";

describe("会话列表末条消息表情回应", () => {
  it("摘要表情数组按首次顺序去重并丢弃空项/缺键", () => {
    expect(CONV_REACTION_EMOJIS_MAX).toBe(3);
    expect(parseSummaryReactionEmojis(["👍", "❤️", "👍", "", null])).toEqual(["👍", "❤️"]);
    expect(parseSummaryReactionEmojis(null)).toEqual([]);
    expect(parseSummaryReactionEmojis(undefined)).toEqual([]);
  });

  it("3008 快照只取去重表情集合", () => {
    const snapshot = [
      { emoji: "😄", userId: "1", userName: "甲" },
      { emoji: "👍", userId: "2", userName: "乙" },
      { emoji: "😄", userId: "3", userName: "丙" },
      { emoji: "", userId: "4", userName: "丁" },
    ];
    expect(distinctReactionEmojis(snapshot)).toEqual(["😄", "👍"]);
    expect(distinctReactionEmojis([])).toEqual([]);
    expect(distinctReactionEmojis(null)).toEqual([]);
  });

  it("表情列表按顺序判等", () => {
    expect(reactionEmojisEqual(["👍", "❤️"], ["👍", "❤️"])).toBe(true);
    expect(reactionEmojisEqual(["👍"], ["👍", "❤️"])).toBe(false);
    expect(reactionEmojisEqual(["👍", "❤️"], ["❤️", "👍"])).toBe(false);
  });
});
