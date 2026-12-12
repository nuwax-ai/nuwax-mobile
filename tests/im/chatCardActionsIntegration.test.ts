import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

it("只更新服务端返回的卡片动作状态，并保留其他可操作按钮", async () => {
  const run = vi.fn(async () => ({ code: "0000", data: { state: "done", text: "已完成" } }));
  const Actions = loadUtsClass("pages/message/components/chat-view-runtime/chat-message-actions.uts", "ChatMessageActions", {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    apiImMsgRunAction: run,
    apiResCode: (res: { code: string }) => res.code,
    apiResData: (res: { data: unknown }) => res.data,
    SUCCESS_CODE: "0000",
    readString: (obj: Record<string, unknown>, key: string) => String(obj[key] ?? ""),
    t: (key: string) => key,
    uni: { showToast: vi.fn() },
  }, "APP-ANDROID");
  let current: unknown;
  const actions = new Actions({
    gestures: { pageTapSwallowed: () => false },
    presentation: { isConfirmedRow: () => true },
    timeline: { findMsgById: () => current },
    session: { convId: { value: "conv" }, isChatCurrent: () => true },
  });
  const row = {
    msgId: "message", cardKind: "vote", cardActions: [
      { key: "yes", label: "赞成", style: "", state: "", stateText: "" },
      { key: "no", label: "反对", style: "", state: "", stateText: "" },
    ],
  };
  current = row;
  await actions.handleCardActionTap(row, row.cardActions[0]);
  expect(run).toHaveBeenCalledWith("message", "conv", "yes");
  expect(row.cardActions[0]).toMatchObject({ state: "done", stateText: "已完成" });
  expect(row.cardActions[1]).toMatchObject({ state: "", stateText: "" });
  expect(actions.cardVisibleActions(row)).toHaveLength(2);
});
