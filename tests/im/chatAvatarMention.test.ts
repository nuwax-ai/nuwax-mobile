import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const sender = { msgId: "message", senderId: "member" };
const touch = (clientX = 20) => ({ touches: [{ clientX, clientY: 30 }] });

function fixture(platform: string) {
  const Gestures = loadUtsClass("pages/message/components/chat-view-runtime/chat-gestures.uts", "ChatGestures", {
    ref: (value: unknown) => ({ value }),
  }, platform);
  const appendMentionText = vi.fn();
  const focusChatInput = vi.fn();
  const gestures = new Gestures({
    session: {
      loadMembers: vi.fn(async () => {}),
      members: { value: [{ userId: "member", token: "昵称" }] },
    },
    composer: {
      expanded: { value: false }, voiceMode: { value: false }, panelMode: { value: "" }, appendMentionText,
    },
    keyboard: { focusChatInput },
  });
  return { gestures, appendMentionText, focusChatInput };
}

it("鸿蒙长按头像在抬手后提及一次，并拦住派生点击", async () => {
  const { gestures, appendMentionText, focusChatInput } = fixture("APP-HARMONY");
  gestures.handleAvatarPress(0, sender, touch());
  await vi.advanceTimersByTimeAsync(700);
  expect(appendMentionText).not.toHaveBeenCalled();
  expect(focusChatInput).not.toHaveBeenCalled();

  gestures.handleAvatarPress(2, sender, {});
  gestures.handleAvatarPress(2, sender, {});
  const event = { stopPropagation: vi.fn() };
  gestures.handleAvatarTap(sender, event);
  await vi.advanceTimersByTimeAsync(0);
  expect(event.stopPropagation).toHaveBeenCalledOnce();
  expect(appendMentionText).toHaveBeenCalledExactlyOnceWith("昵称", false);
  expect(focusChatInput).toHaveBeenCalledOnce();
});

it.each(["短按", "滑动", "触摸取消"])("鸿蒙头像%s不会插入提及或聚焦", async gesture => {
  const { gestures, appendMentionText, focusChatInput } = fixture("APP-HARMONY");
  gestures.handleAvatarPress(0, sender, touch());
  await vi.advanceTimersByTimeAsync(gesture === "短按" ? 200 : 700);
  if (gesture === "滑动") gestures.handleAvatarPress(1, sender, touch(40));
  gestures.handleAvatarPress(gesture === "触摸取消" ? 3 : 2, sender, {});
  await vi.advanceTimersByTimeAsync(0);
  expect(appendMentionText).not.toHaveBeenCalled();
  expect(focusChatInput).not.toHaveBeenCalled();
});

it.each(["APP-ANDROID", "APP-IOS", "H5"])("%s 长按满 500ms 即提及，抬手后无须原生指针事件", async platform => {
  const { gestures, appendMentionText, focusChatInput } = fixture(platform);
  gestures.handleAvatarPress(0, sender, touch());
  await vi.advanceTimersByTimeAsync(500);
  expect(appendMentionText).toHaveBeenCalledOnce();
  gestures.handleAvatarPress(2, sender, {});
  gestures.handleAvatarTap(sender, {});
  await vi.advanceTimersByTimeAsync(0);
  expect(appendMentionText).toHaveBeenCalledExactlyOnceWith("昵称");
  expect(focusChatInput).toHaveBeenCalledOnce();
});
