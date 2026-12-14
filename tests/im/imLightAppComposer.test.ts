import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { buildImQuickCreateDraft, ImQuickCreateRange } from "@/utils/im/imQuickCreate.uts";
import { findImCreationEntry } from "@/utils/im/imCreationEntries.uts";

it("轻应用示例只写入输入框，不发送消息", async () => {
  const focus = vi.fn();
  const Composer = loadUtsClass("pages/message/components/chat-view-runtime/chat-composer.uts", "ChatComposer", {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    nextTick: (callback: () => void) => callback(),
    ImQuickCreateRange,
    buildImQuickCreateDraft,
    findImCreationEntry,
    readCachedTenantConfig: () => null,
    readDefaultIMAgentId: () => 0,
    readDefaultIMAgentUserId: () => "",
    chatTodoComposeOn: { value: false },
    t: (key: string) => key,
  }, "H5");
  const composer = new Composer({
    session: { convType: { value: 1 }, convDisbanded: { value: false }, isChatActive: () => true },
    attachments: { stagedImages: { value: [] } },
    keyboard: { focusChatInput: focus },
  });
  composer.panelMode.value = "plus";
  composer.setPanel = vi.fn();
  await composer.applyImQuickCreate("lightApp", "做一个记账小应用", true);
  expect(composer.inputText.value).toBe("做一个记账小应用");
  expect(composer.quickCreateRange.value.start).toBe(composer.inputText.value.length);
  expect(composer.quickCreateRange.value.end).toBe(composer.inputText.value.length);
  expect(focus).toHaveBeenCalledOnce();
});
