import { describe, expect, it } from "vitest";
import {
  cardActionClickable,
  cardActionStateOf,
  mergeImCardActionResponse,
  parseImMessageCard,
  visibleImCardActions,
} from "@/utils/im/imMessageCard.uts";

function twoActions() {
  return parseImMessageCard({
    title: "主题",
    actions: [{ key: "a", label: "A" }, { key: "b", label: "B" }],
  })!.actions;
}

describe("通用消息卡片", () => {
  it("拒绝空标题和非对象消息体", () => {
    for (const body of [null, [], 1, { title: 3 }, { title: "  " }]) {
      expect(parseImMessageCard(body)).toBeNull();
    }
  });

  it("按通用语义降级未知卡种，保留有效字段和动作", () => {
    const card = parseImMessageCard({
      kind: "future",
      title: "  主题  ",
      desc: " ",
      subtitle: "旧正文",
      actionUrl: " /help ",
      fields: [null, [], {}, { label: " 方式 ", value: " 匿名 " }, { value: "第二行" }],
      actions: [null, {}, { label: "坏数据" }, { key: "a", label: "A" }, { key: "a", label: "重复" }],
    });
    expect(card).toMatchObject({
      kind: "future", title: "主题", desc: "旧正文", actionUrl: "/help",
      fields: [{ label: "方式", value: "匿名" }, { label: "", value: "第二行" }],
      actions: [{ key: "a", label: "A" }],
    });
    expect(parseImMessageCard({ title: "主题", desc: "正文", subtitle: "旧正文", fields: "invalid", actions: {} }))
      .toMatchObject({ desc: "正文", fields: [], actions: [] });
  });

  it("解析链接卡片的封面图与来源字段", () => {
    const card = parseImMessageCard({
      kind: "link",
      title: "小红书标题",
      desc: "摘要",
      actionUrl: "https://www.xiaohongshu.com/discovery/item/1",
      imageUrl: "https://img.example/cover.jpg",
      sourceName: "小红书",
      sourceHost: "xiaohongshu.com",
    });
    expect(card).toMatchObject({
      kind: "link",
      title: "小红书标题",
      desc: "摘要",
      actionUrl: "https://www.xiaohongshu.com/discovery/item/1",
      imageUrl: "https://img.example/cover.jpg",
      sourceName: "小红书",
      sourceHost: "xiaohongshu.com",
    });
    expect(parseImMessageCard({
      kind: "link",
      title: "兼容旧字段",
      image: "https://img.example/old.jpg",
      siteName: "站名",
    })).toMatchObject({
      imageUrl: "https://img.example/old.jpg",
      sourceName: "站名",
    });
  });

  it("历史卡缺失态可点，未知状态和非待处理状态不可点", () => {
    const values = [null, {}, { state: "" }, { state: "pending" }, { state: "done" },
      { state: "stale" }, { state: "forbidden" }, { state: "future" }, { state: true }];
    const card = parseImMessageCard({
      title: "主题",
      actions: values.map((state, index) => ({ key: String(index), label: "按钮", state })),
    })!;
    expect(card.actions.map(cardActionStateOf)).toEqual([
      "pending", "pending", "pending", "pending", "done", "stale", "forbidden", "unknown", "unknown",
    ]);
    expect(card.actions.map(cardActionClickable)).toEqual([
      true, true, true, true, false, false, false, false, false,
    ]);
  });

  it("旧卡相同终态折叠，不同终态和扩展卡的动作完整展示", () => {
    const state = { state: "done", text: "已审批" };
    const card = parseImMessageCard({
      title: "主题",
      actions: [{ key: "a", label: "同意", state }, { key: "b", label: "拒绝", state }],
    })!;
    expect(visibleImCardActions(card).map(action => action.key)).toEqual(["a"]);
    card.kind = "future";
    expect(visibleImCardActions(card)).toBe(card.actions);
    card.kind = "";
    card.actions[1].stateText = "已拒绝";
    expect(visibleImCardActions(card)).toBe(card.actions);
  });
});

describe("DEV-315 互动卡整卡状态", () => {
  it("一次合并返回的键，被点键以顶层判决为准", () => {
    const original = twoActions();
    const merged = mergeImCardActionResponse(original, "a", {
      state: "done", text: "已提交", at: 5,
      states: { a: { state: "pending" }, b: { state: "forbidden", text: "不可再操作" } },
    });
    expect(merged).not.toBe(original);
    expect(merged).toMatchObject([
      { key: "a", label: "A", state: "done", stateText: "已提交" },
      { key: "b", label: "B", state: "forbidden", stateText: "不可再操作" },
    ]);
    expect(original.every(cardActionClickable)).toBe(true);
  });

  it("保留未返回键和脏状态对应的动作", () => {
    const original = twoActions();
    for (const response of [{ state: "done" }, { state: "done", states: { b: "stale", c: { state: "done" } } }]) {
      const merged = mergeImCardActionResponse(original, "a", response);
      expect(merged[0].state).toBe("done");
      expect(merged[1]).toBe(original[1]);
      expect(cardActionClickable(merged[1])).toBe(true);
    }
  });

  it("兼容空响应、未知键和真正无变化的状态", () => {
    const original = twoActions();
    expect(cardActionStateOf(mergeImCardActionResponse(original, "a", null)[0])).toBe("pending");
    expect(mergeImCardActionResponse(original, "missing", { state: "done" })).toBe(original);
    expect(mergeImCardActionResponse(original, "a", { states: { missing: { state: "done" } } })).toBe(original);
    expect(mergeImCardActionResponse([], "a", { state: "done" })).toEqual([]);
  });
});
