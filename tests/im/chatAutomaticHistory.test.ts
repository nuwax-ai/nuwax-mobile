import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import { ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { chatTimelineImports, loadUtsClass } from "./runtimeHarness";

function upperHandler(timeline: any): () => Promise<void> {
  const source = readFileSync("pages/message/components/chat-view.uvue", "utf8");
  const start = source.indexOf("  function handleLoadOlder(): Promise<void>");
  const end = source.indexOf("  function handleRetry(): void", start);
  if (start < 0 || end < 0) throw new Error("chat history handler not found");
  const code = transformSync(`${source.slice(start, end)}\nreturn handleLoadOlder;`, { loader: "ts" }).code;
  return new Function("chat", code)({ timeline });
}

describe("会话首屏翻页", () => {
  it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 定位中忽略顶部事件，落定后仍可加载历史", async platform => {
    const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
      ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
    }, platform);
    const timeline = new Timeline({ session: { isChatActive: () => true, isChatCurrent: () => true, convId: { value: "test" } } });
    const row = Object.assign(new ImMsgRow(), { msgId: "10", seq: 10 });
    timeline.messages.value = [row];
    timeline.hasMore.value = true;
    timeline.firstVisibleRowKey = () => row;
    timeline.cancelSettle = vi.fn();
    timeline.loadHistory = vi.fn(async () => {});
    const onUpper = upperHandler(timeline);
    await onUpper();
    expect(timeline.loadHistory).not.toHaveBeenCalled();
    expect(timeline.cancelSettle).not.toHaveBeenCalled();
    timeline.listSettled.value = true;
    await onUpper();
    expect(timeline.loadHistory).toHaveBeenCalledWith(10, "msg-10");
  });
});
