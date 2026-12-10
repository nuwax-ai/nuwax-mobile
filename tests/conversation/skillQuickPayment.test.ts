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

function modalFixture() {
  vi.useFakeTimers();
  const emit = vi.fn(), hideKeyboard = vi.fn();
  const unmount: Array<() => void> = [];
  let resolveDetail: (value: unknown) => void = () => {};
  const apiPublishedSkillDetail = vi.fn(() => new Promise(resolve => { resolveDetail = resolve; }));
  let state: any;
  const modal = { $callMethod: vi.fn((method: string) => state.handleVisibleChange(method === "open")) };
  const script = modalSource.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)![1]
    .replace(/^  import .*;\n/gm, "")
    .replace(/  defineExpose\([\s\S]*$/, "return { open, close, handleVisibleChange, handlePurchaseSuccess, modalRef, modalMounted, pendingItem, targetId };");
  state = evaluate(script, {
    ref: (value: unknown) => ({ value }),
    defineEmits: () => emit,
    onUnmounted: (callback: () => void) => unmount.push(callback),
    nextTick: async () => { if (state.modalMounted.value) state.modalRef.value = modal; },
    apiPublishedSkillDetail, apiResCode: (res: any) => res.code, apiResData: (res: any) => res.data,
    SUCCESS_CODE: "0000", setTimeout, clearTimeout, uni: { hideKeyboard },
  });
  return { state, emit, modal, hideKeyboard, unmount, apiPublishedSkillDetail,
    resolve: (data: unknown) => resolveDetail({ code: "0000", data }) };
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

  it("键盘选择也执行付费门，已订阅技能仍可直接选择", () => {
    const f = listFixture();
    f.handlers.pickHighlight();
    expect(f.emit).toHaveBeenCalledExactlyOnceWith("payment-required", { ...f.paid, action: "select" });
    expect(f.completeAction).not.toHaveBeenCalled();
    const subscribed = listFixture();
    subscribed.handlers.handleSelect({ ...subscribed.paid, subscribed: true });
    expect(subscribed.completeAction).toHaveBeenCalledOnce();
    expect(subscribed.emit).not.toHaveBeenCalled();
  });

  it("复核已订阅可选择，购买成功也只回填一次", async () => {
    const f = modalFixture(), item = { targetId: 376, subscribed: false };
    const open = f.state.open(item);
    f.resolve({ paymentRequired: true, subscribed: true }); await open;
    expect(f.emit).toHaveBeenCalledExactlyOnceWith("select", { ...item, paymentRequired: true, subscribed: true });
    expect(f.modal.$callMethod).not.toHaveBeenCalled();
    const paid = modalFixture(), paidItem = { targetId: 351, subscribed: false };
    const payOpen = paid.state.open(paidItem);
    paid.resolve({ paymentRequired: true, subscribed: false }); await payOpen;
    paid.state.handlePurchaseSuccess(); paid.state.handlePurchaseSuccess();
    expect(paid.emit).toHaveBeenCalledExactlyOnceWith("select", { ...paidItem, subscribed: true });
  });

  it("请求期间取消或输入组件卸载后，迟到的响应不会重新弹出或插入", async () => {
    for (const cancel of ["close", "unmount"]) {
      const f = modalFixture();
      const pending = f.state.open({ targetId: 376 });
      if (cancel === "close") f.state.close();
      else f.unmount.forEach(callback => callback());
      f.resolve({ paymentRequired: false, subscribed: true }); await pending;
      expect(f.modal.$callMethod).not.toHaveBeenCalled();
      expect(f.emit).not.toHaveBeenCalled();
    }
  });
});
