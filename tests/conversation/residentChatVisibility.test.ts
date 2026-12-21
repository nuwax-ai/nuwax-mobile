import { describe, expect, it } from "vitest";
import { ResidentChatVisibility } from "@/components/resident-chat-shell/resident-chat-visibility.uts";

describe("常驻聊天壳异步显示", () => {
  it("关闭或再次打开后，旧的延迟显示不能覆盖最新状态", () => {
    const visibility = new ResidentChatVisibility();
    const first = visibility.open();
    expect(visibility.isCurrent(first)).toBe(true);

    visibility.close();
    expect(visibility.isActive()).toBe(false);
    expect(visibility.isCurrent(first)).toBe(false);

    const second = visibility.open();
    expect(visibility.isActive()).toBe(true);
    expect(visibility.isCurrent(first)).toBe(false);
    expect(visibility.isCurrent(second)).toBe(true);
  });
});
