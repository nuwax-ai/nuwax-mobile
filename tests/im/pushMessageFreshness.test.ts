import { describe, expect, it } from "vitest";
import { isStalePushMessage, pushMessageSentAtMs } from "@/utils/push/pushMessageFreshness.uts";

describe("离线推送消息新鲜度", () => {
  it("从雪花 msgId 解析发送时间", () => {
    expect(pushMessageSentAtMs("264222140218216448")).toBe(1798685067238);
    expect(pushMessageSentAtMs("264221719533719552")).toBe(1798684966939);
  });

  it("非雪花或缺失 msgId 不做旧消息判定", () => {
    expect(pushMessageSentAtMs("")).toBe(0);
    expect(pushMessageSentAtMs("abc")).toBe(0);
    expect(pushMessageSentAtMs("12345")).toBe(0);
    expect(isStalePushMessage("", 1798685069000)).toBe(false);
    expect(isStalePushMessage("not-a-snowflake", 1798685069000)).toBe(false);
  });

  it("早于最近前后台切换的消息判为旧消息", () => {
    const sentAt = pushMessageSentAtMs("264222140218216448");
    // 用户在消息到达后打开 App（基线晚于发送时间）：后台迟到的透传不补通知
    expect(isStalePushMessage("264222140218216448", sentAt + 5000)).toBe(true);
    // 在 1s 容差内不误伤
    expect(isStalePushMessage("264222140218216448", sentAt + 500)).toBe(false);
    // 基线早于消息发送时间：正常补通知
    expect(isStalePushMessage("264222140218216448", sentAt - 5000)).toBe(false);
  });
});
