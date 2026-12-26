import { afterEach, expect, it, vi } from "vitest";
import { createConversationNavigation } from "@/utils/im/conversationNavigation.uts";

const record = vi.hoisted(() => vi.fn());
vi.mock("@/utils/diagnostics/events", () => ({ recordDiagnosticMeasurements: record }));

type Navigation = { url: string; success: () => void; complete: () => void; fail: (error: string) => void };

function fixture() {
  vi.useFakeTimers();
  record.mockClear();
  const attempts: Navigation[] = [];
  const pages = [{ route: "pages/tab-shell/tab-shell" }];
  vi.stubGlobal("getCurrentPages", () => pages);
  vi.stubGlobal("uni", { navigateTo: (request: Navigation) => { attempts.push(request); } });
  let visible = true;
  return {
    attempts, pages,
    navigation: createConversationNavigation("/pages/message/message", () => visible),
    setVisible(value: boolean) { visible = value; },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps one route transition outstanding across repeated row taps", () => {
  const { navigation, attempts, pages } = fixture();
  const first = navigation.begin("conversation");
  navigation.open(first, "/pages/message/chat?convId=123");
  expect(navigation.begin("conversation")).toBe(0);
  expect(navigation.begin("space")).toBe(0);
  pages.push({ route: "pages/message/chat" });
  attempts[0].success();
  expect(navigation.canContinue(first)).toBe(false);
  expect(navigation.begin("contact")).toBe(0);
  expect(attempts).toHaveLength(1);
  expect(record.mock.calls.filter((call) => call[2].startsWith("stage=blocked"))).toHaveLength(1);
  expect(JSON.stringify(record.mock.calls)).not.toContain("convId");
  // 快速返回，来源列表未观察到中间的隐藏状态，时钟没有前进。
  pages.pop();
  expect(navigation.begin("contact")).toBeGreaterThan(first);
});

it.each(["failure", "retry", "resolve"])("releases the current ticket if the source becomes inactive at %s", (stage) => {
  const { navigation, attempts, setVisible } = fixture();
  const first = navigation.begin(stage === "resolve" ? "contact" : "conversation");
  if (stage !== "resolve") navigation.open(first, "/pages/message/chat");
  if (stage === "retry") attempts[0].fail("router locked");
  setVisible(false);
  if (stage === "failure") attempts[0].fail("interrupted");
  if (stage === "retry") vi.advanceTimersByTime(80);
  if (stage === "resolve") expect(navigation.canContinue(first)).toBe(false);
  setVisible(true);
  expect(navigation.begin("conversation")).toBeGreaterThan(first);
  expect(attempts.length).toBeLessThanOrEqual(1);
});

it("does not push a second chat if another route opened during the retry delay", () => {
  const { navigation, attempts, pages } = fixture();
  navigation.open(navigation.begin("conversation"), "/pages/message/chat");
  attempts[0].fail("router locked");
  pages.push({ route: "/pages/message/chat" });
  vi.advanceTimersByTime(80);
  expect(attempts).toHaveLength(1);
  pages.pop();
  expect(navigation.begin("conversation")).toBeGreaterThan(0);
});

it("settles complete alone and ignores old callbacks after a new request starts", () => {
  const { navigation, attempts } = fixture();
  const first = navigation.begin("group");
  navigation.open(first, "/pages/message/chat");
  attempts[0].complete();
  const next = navigation.begin("conversation");
  expect(next).toBeGreaterThan(first);
  navigation.open(next, "/pages/message/chat");
  navigation.cancel();
  const latest = navigation.begin("contact");
  attempts[1].success();
  attempts[1].complete();
  expect(navigation.canContinue(latest)).toBe(true);
});

it("recovers on the next tap if no route result or lifecycle event arrives", () => {
  const { navigation, attempts, setVisible } = fixture();
  const first = navigation.beginTraced("conversation", "1-2-1");
  navigation.open(first, "/pages/message/chat?convId=old");
  vi.advanceTimersByTime(1999);
  expect(navigation.beginTraced("conversation", "1-2-2")).toBe(0);
  vi.advanceTimersByTime(1);
  setVisible(false);
  expect(navigation.beginTraced("conversation", "1-2-3")).toBe(0);
  setVisible(true);
  expect(attempts).toHaveLength(1);
  const next = navigation.beginTraced("conversation", "1-2-4");
  expect(next).toBeGreaterThan(first);
  navigation.open(next, "/pages/message/chat?convId=new");
  attempts[0].fail("router locked");
  vi.advanceTimersByTime(80);
  expect(attempts.map(a => a.url)).toEqual(["/pages/message/chat?convId=old", "/pages/message/chat?convId=new"]);
  expect(navigation.canContinue(next)).toBe(true);
  const recovery = record.mock.calls.filter(call => call[2].startsWith("stage=recovered"));
  expect(recovery).toHaveLength(1);
  expect(recovery[0][2]).toContain("interaction=1-2-1 reason=route_timeout");
  expect(JSON.stringify(record.mock.calls)).not.toContain("convId");
});

it("protects slow contact resolution and gives the actual route its own guard window", () => {
  const { navigation } = fixture();
  const contact = navigation.begin("contact");
  vi.advanceTimersByTime(5000);
  expect(navigation.begin("conversation")).toBe(0);
  navigation.open(contact, "/pages/message/chat");
  expect(navigation.begin("conversation")).toBe(0);
  vi.advanceTimersByTime(2000);
  expect(navigation.begin("conversation")).toBeGreaterThan(contact);
});

it("does not let an abandoned request open over the next row after minutes on the list", () => {
  const { navigation, attempts } = fixture();
  const first = navigation.begin("space");
  vi.advanceTimersByTime(239224);
  const next = navigation.beginTraced("conversation", "1-2-62");
  expect(next).toBeGreaterThan(first);
  navigation.open(first, "/stale");
  navigation.resolveFailed(first);
  navigation.open(next, "/current");
  expect(attempts.map(a => a.url)).toEqual(["/current"]);
});

it("allows one locked retry and releases the guard after a final failure", () => {
  const { navigation, attempts } = fixture();
  navigation.open(navigation.begin("conversation"), "/pages/message/chat");
  attempts[0].fail("router locked");
  attempts[0].complete();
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
