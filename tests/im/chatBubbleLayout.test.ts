import { describe, expect, it } from "vitest";
import { chatBodyNeedsWidth } from "../../pages/message/components/chat-view-model/bubble-layout.uts";
import { plainBodyForCopy } from "../../pages/message/components/chat-view-model/message-rich-text.uts";

describe("chat body width", () => {
  it("keeps short messages compact and constrains long lines", () => {
    expect(chatBodyNeedsWidth("hh", 224)).toBe(false);
    expect(chatBodyNeedsWidth("这一条较长的消息应该在气泡内自动换行", 224)).toBe(true);
  });

  it("uses the available container width and checks lines independently", () => {
    const text = "1234567890";
    expect(chatBodyNeedsWidth(text, 300)).toBe(false);
    expect(chatBodyNeedsWidth(text, 120)).toBe(true);
    expect(chatBodyNeedsWidth("12345\n12345", 120)).toBe(false);
  });

  it("measures formatted body by visible text rather than markdown markers", () => {
    const raw = "**你好世界**~~测试~~<u>内容</u>";
    const visible = plainBodyForCopy(raw, []);
    expect(visible).toBe("你好世界测试内容");
    expect(chatBodyNeedsWidth(raw, 160)).toBe(true);
    expect(chatBodyNeedsWidth(visible, 160)).toBe(false);
  });
});
