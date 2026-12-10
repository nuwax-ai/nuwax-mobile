import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, describe, expect, it, vi } from "vitest";

const listSource = readFileSync("components/skill-list-view/skill-list-view.uvue", "utf8");
const popupSource = readFileSync("components/conversation-input/expert-quick-popup/expert-quick-popup.uvue", "utf8");
const composerSource = readFileSync("components/conversation-input/conversation-input.uvue", "utf8");
const modalSource = readFileSync("components/skill-list-view/skill-payment-modal/skill-payment-modal.uvue", "utf8");

function fragment(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  if (start < 0 || end < 0) throw new Error(`Missing skill payment fragment: ${startMarker}`);
  return source.slice(start, end);
}

function evaluate(script: string, scope: Record<string, unknown>): any {
  const code = transformSync(script, { loader: "ts" }).code;
  return new Function(...Object.keys(scope), code)(...Object.values(scope));
}

function listFixture() {
  const emit = vi.fn(), completeAction = vi.fn(), toggleEnabled = vi.fn(), apiPublishedSkillDetail = vi.fn();
  const ticks: Array<() => void> = [];
  const paid = { targetId: 376, paymentRequired: true, subscribed: false };
  const handlers = evaluate([
    "let paymentHandoffPending = false;",
    fragment(listSource, "  async function runPaymentGate(", "  // 模板内 $event"),
    fragment(listSource, "  function handleSwitchChange(", "  function handlePurchaseSuccess("),
    fragment(listSource, "  function pickHighlight(", "  function refresh("),
    "return { handleSelect, handleSwitchChange, pickHighlight };",
  ].join("\n"), {
    emit, completeAction, toggleEnabled, apiPublishedSkillDetail,
    // 交接锁在下一拍释放；发出的负载是条目副本，再附上 action。
    nextTick: (callback: () => void) => ticks.push(callback),
    props: { externalPayment: true }, subscriptionEnabled: true,
    toPayload: (item: unknown) => ({ ...(item as object) }),
    skillHighlightIndex: { value: 0 }, items: { value: [paid] },
  });
  return { emit, completeAction, toggleEnabled, apiPublishedSkillDetail, paid, handlers,
    flush: () => ticks.splice(0).forEach(callback => callback()) };
}

afterEach(() => vi.useRealTimers());

describe("/ 快捷技能付费", () => {
  it("付费交接后吞掉同一拍内的连续点击（包括免费技能），下一拍释放后再选可直接生效", () => {
    const f = listFixture();
    const free = { targetId: 371, paymentRequired: false, subscribed: false };
    f.handlers.handleSelect(f.paid);
    f.handlers.handleSelect(f.paid);
    f.handlers.handleSelect(free);
    expect(f.emit).toHaveBeenCalledExactlyOnceWith("payment-required", { ...f.paid, action: "select" });
    expect(f.completeAction).not.toHaveBeenCalled();
    expect(f.apiPublishedSkillDetail).not.toHaveBeenCalled();
    f.flush();
    f.handlers.handleSelect(free);
    expect(f.completeAction).toHaveBeenCalledExactlyOnceWith(free, "select");
    expect(f.emit).toHaveBeenCalledOnce();
  });

  it("开关启用未订阅的付费技能同样交给外部付费并带上 action，已订阅或关闭开关不过付费门", () => {
    const f = listFixture();
    f.handlers.handleSwitchChange({ detail: { value: true } }, f.paid);
    expect(f.emit).toHaveBeenCalledExactlyOnceWith("payment-required", { ...f.paid, action: "enable" });
    expect(f.completeAction).not.toHaveBeenCalled();
    expect(f.toggleEnabled).not.toHaveBeenCalled();
    f.flush();
    const subscribed = { ...f.paid, subscribed: true };
    f.handlers.handleSwitchChange({ detail: { value: true } }, subscribed);
    expect(f.completeAction).toHaveBeenCalledExactlyOnceWith(subscribed, "enable");
    f.handlers.handleSwitchChange({ detail: { value: false } }, f.paid);
    expect(f.toggleEnabled).toHaveBeenCalledExactlyOnceWith(f.paid);
    expect(f.emit).toHaveBeenCalledOnce();
  });

});
