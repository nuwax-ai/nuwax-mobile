import { afterEach, expect, it, vi } from "vitest";
import { createConversationNavigation } from "@/utils/im/conversationNavigation.uts";

const record = vi.hoisted(() => vi.fn());
vi.mock("@/utils/diagnostics/events", () => ({ recordDiagnosticMeasurements: record }));

type Navigation = { url: string; success: () => void; fail: (error: string) => void };

function fixture() {
  vi.useFakeTimers();
  record.mockClear();
  const attempts: Navigation[] = [];
  vi.stubGlobal("uni", { navigateTo: (request: Navigation) => { attempts.push(request); } });
  let visible = true;
  return {
    attempts,
    navigation: createConversationNavigation("/pages/message/message", () => visible),
    setVisible(value: boolean) { visible = value; },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps one route transition outstanding across repeated row taps", () => {
  const { navigation, attempts } = fixture();
  const first = navigation.begin("conversation");
  navigation.open(first, "/pages/message/chat?convId=123");
  expect(navigation.begin("conversation")).toBe(0);
  expect(navigation.begin("space")).toBe(0);
  attempts[0].success();
  expect(navigation.begin("contact")).toBe(0);
  expect(attempts).toHaveLength(1);
  expect(record.mock.calls.filter((call) => call[2].startsWith("stage=blocked"))).toHaveLength(1);
  expect(JSON.stringify(record.mock.calls)).not.toContain("convId");
  navigation.cancel();
  expect(navigation.begin("contact")).toBeGreaterThan(first);
});

it("allows one locked retry and releases the guard after a final failure", () => {
  const { navigation, attempts } = fixture();
  navigation.open(navigation.begin("conversation"), "/pages/message/chat");
  attempts[0].fail("router locked");
  expect(navigation.begin("space")).toBe(0);
  vi.advanceTimersByTime(80);
  expect(attempts).toHaveLength(2);
  attempts[1].fail("router locked");
  vi.runAllTimers();
  expect(attempts).toHaveLength(2);
  expect(navigation.begin("conversation")).toBeGreaterThan(0);
});

it("correlates a single tap through retry and success without logging its target", () => {
  const { navigation, attempts } = fixture();
  navigation.open(navigation.beginTraced("conversation", "1-2-3"), "/pages/message/chat?convId=private");
  attempts[0].fail("router locked: private");
  vi.advanceTimersByTime(80);
  navigation.cancel(); // The source hides before navigateTo acknowledges success.
  attempts[1].success();
  const measurements = record.mock.calls.map((call) => call[2]);
  expect(measurements.map((value) => value.match(/stage=([a-z_]+)/)?.[1])).toEqual(["requested", "retry", "opened"]);
  expect(measurements.every((value) => value.includes("interaction=1-2-3"))).toBe(true);
  expect(measurements.join(" ")).not.toContain("private");
});

it("records inactive, duplicate, cancelled and failed navigation using their own trace IDs", () => {
  const { navigation, attempts, setVisible } = fixture();
  setVisible(false);
  expect(navigation.beginTraced("conversation", "1-2-1")).toBe(0);
  setVisible(true);
  navigation.open(navigation.beginTraced("conversation", "1-2-2"), "/pages/message/chat");
  expect(navigation.beginTraced("conversation", "1-2-3")).toBe(0);
  attempts[0].fail("router locked");
  navigation.cancel();
  vi.advanceTimersByTime(80);
  expect(attempts).toHaveLength(1);
  navigation.open(navigation.beginTraced("conversation", "1-2-4"), "/pages/message/chat");
  navigation.cancel();
  attempts[1].fail("navigation interrupted");
  const measurements = record.mock.calls.map((call) => call[2]);
  expect(measurements).toEqual(expect.arrayContaining([
    expect.stringContaining("interaction=1-2-1 reason=source_inactive"),
    expect.stringContaining("interaction=1-2-3 reason=navigation_pending"),
    expect.stringMatching(/stage=cancelled .*interaction=1-2-2 reason=retry_cancelled/),
    expect.stringMatching(/stage=failed .*interaction=1-2-4 reason=navigate_failed/),
  ]));
});
