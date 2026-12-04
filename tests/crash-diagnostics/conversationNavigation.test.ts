import { afterEach, expect, it, vi } from "vitest";
import { createConversationNavigation } from "@/utils/im/conversationNavigation.uts";

type Navigation = { url: string; success: () => void; fail: (error: string) => void };

function fixture() {
  vi.useFakeTimers();
  const attempts: Navigation[] = [];
  vi.stubGlobal("uni", { navigateTo: (request: Navigation) => { attempts.push(request); } });
  let visible = true;
  return {
    attempts,
    navigation: createConversationNavigation(() => visible),
    setVisible(value: boolean) { visible = value; },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps one route transition outstanding across repeated row taps", () => {
  const { navigation, attempts } = fixture();
  const first = navigation.begin();
  navigation.open(first, "/pages/message/chat?convId=123");
  expect(navigation.begin()).toBe(0);
  expect(navigation.begin()).toBe(0);
  attempts[0].success();
  expect(navigation.begin()).toBe(0);
  expect(attempts).toHaveLength(1);
  navigation.cancel();
  expect(navigation.begin()).toBeGreaterThan(first);
});

it("allows one locked retry and releases the guard after a final failure", () => {
  const { navigation, attempts } = fixture();
  navigation.open(navigation.begin(), "/pages/message/chat");
  attempts[0].fail("router locked");
  expect(navigation.begin()).toBe(0);
  vi.advanceTimersByTime(80);
  expect(attempts).toHaveLength(2);
  attempts[1].fail("router locked");
  vi.runAllTimers();
  expect(attempts).toHaveLength(2);
  expect(navigation.begin()).toBeGreaterThan(0);
});

it("drops a stale contact response and cancels a deferred retry when the source page is left", () => {
  const { navigation, attempts, setVisible } = fixture();
  const contact = navigation.begin();
  setVisible(false);
  navigation.cancel();
  setVisible(true);
  const current = navigation.begin();
  navigation.open(contact, "stale");
  navigation.open(current, "current");
  expect(attempts.map((attempt) => attempt.url)).toEqual(["current"]);
  attempts[0].fail("router locked");
  setVisible(false);
  navigation.cancel();
  vi.runAllTimers();
  expect(attempts).toHaveLength(1);
});
