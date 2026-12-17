import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";

const drawer = readFileSync("utils/voice-note/partnerVoiceDrawer.uts", "utf8")
  .replace(/^export const partnerVoiceRecordEnabled = false;\n/m, "");
const message = readFileSync("pages/message/message-content.uvue", "utf8");
const start = message.indexOf("  let voiceDragToken = 0;");
const end = message.indexOf("  /** 气泡 - 语音笔记", start);
const handlers = ["handleConvRowTouchEnd", "handleConvRowClick", "rowClickIntercept", "handleConvClick"].map((name) => {
  const start = message.indexOf("  function " + name + "(");
  return message.slice(start, message.indexOf("\n  }", start) + 4);
}).join("\n");
const code = transformSync(drawer + message.slice(start, end) + handlers + `
  export { handlePageTouchStart, handlePageTouchMove, handlePageTouchEnd, handlePageTouchCancel,
    handleConvRowTouchEnd, handleConvRowClick };
`, { loader: "ts", format: "cjs" }).code;

function setup() {
  let now = 1000;
  const vue = { nextTick: (cb: () => void) => cb(), ref: (value: unknown) => ({ value }) };
  const openConversation = vi.fn();
  const flashRowPressed = vi.fn();
  const module = { exports: {} };
  runInNewContext(code, {
    module, exports: module.exports, require: () => vue, Date: { now: () => now },
    uni: { getWindowInfo: () => ({ windowWidth: 360 }), vibrateShort: vi.fn() },
    setTimeout: () => 1, clearTimeout: () => {},
    conversationTapRowId: "", conversationTapTrace: "", conversationTapEndedAt: 0,
    beginConversationTap: () => "", conversationTapForClick: () => "", recordConversationTap: () => {},
    clearRowTouch: () => {}, settleRowTouchEnd: () => true, markPageTouchActive: () => {},
    closeAddDrawerOnOutsideTouch: () => {}, armPageTouchIdleClear: () => {}, touchingRowPending: "row",
    rowTapGuard: { clickFallback: () => true }, addDrawerTouchSwallowed: false, rowMenuTouchSwallowed: false,
    addDrawerVisible: { value: false }, suppressNextSwipeClick: false, rowMenuVisible: { value: false },
    openConversation, flashRowPressed,
  });
  const api = module.exports as any;
  const row = { convId: "row" };
  const point = (dx: number, dy = 0) => ({ screenX: 100 + dx, screenY: 100 + dy, clientX: 100 + dx, clientY: 100 + dy });
  return {
    api, openConversation, flashRowPressed,
    start() { now += 60; api.handlePageTouchStart({ touches: [point(0)] }); },
    move(dx: number, dy = 0) {
      now += 10;
      api.handlePageTouchMove({ touches: [point(dx, dy)], preventDefault() {}, stopPropagation() {} });
    },
    end(dx: number, pageFirst = false) {
      now += 10;
      const event = { changedTouches: [point(dx)] };
      if (pageFirst) api.handlePageTouchEnd(event);
      api.handleConvRowTouchEnd(row, event);
      if (!pageFirst) api.handlePageTouchEnd(event);
    },
    cancel(dx: number) { api.handlePageTouchCancel({ changedTouches: [point(dx)] }); },
    click() { api.handleConvRowClick(row); },
  };
}

it.each([3, 6])("lets a row tap through after %i px of rightward movement", (distance) => {
  const gesture = setup();
  gesture.start();
  gesture.move(distance);
  expect(gesture.api.partnerVoiceDragging.value).toBe(false);
  gesture.end(distance);
  expect(gesture.openConversation).toHaveBeenCalledOnce();
});

it.each([false, true])("suppresses a swipe that returns to its origin (page handles release first: %s)", (pageFirst) => {
  const gesture = setup();
  gesture.start();
  gesture.move(7);
  expect(gesture.api.partnerVoiceDragging.value).toBe(true);
  gesture.move(0);
  gesture.end(0, pageFirst);
  gesture.click();
  expect(gesture.api.partnerVoiceDragging.value).toBe(false);
  expect(gesture.openConversation).not.toHaveBeenCalled();
  expect(gesture.flashRowPressed).not.toHaveBeenCalled();
  gesture.start();
  gesture.end(3, pageFirst);
  expect(gesture.openConversation).toHaveBeenCalledOnce();
});

it("applies the same threshold when the release arrives without a move", () => {
  const gesture = setup();
  gesture.start();
  gesture.end(7);
  gesture.click();
  expect(gesture.api.partnerVoiceOffset.value).toBeGreaterThan(6);
  expect(gesture.openConversation).not.toHaveBeenCalled();
});

it("does not start a drawer swipe from a cancel event", () => {
  const gesture = setup();
  gesture.start();
  gesture.cancel(7);
  expect(gesture.api.partnerVoiceOffset.value).toBe(0);
  expect(gesture.api.partnerVoiceDragging.value).toBe(false);
});
