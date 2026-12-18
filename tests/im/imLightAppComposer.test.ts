import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { buildImQuickCreateDraft, ImQuickCreateRange } from "@/utils/im/imQuickCreate.uts";
import { findImCreationEntry, imChatPlusActions } from "@/utils/im/imCreationEntries.uts";

it("轻应用示例只写入输入框，不发送消息", async () => {
  const focus = vi.fn();
  const Composer = loadUtsClass("pages/message/components/chat-view-runtime/chat-composer.uts", "ChatComposer", {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    nextTick: (callback: () => void) => callback(),
    ImQuickCreateRange,
    buildImQuickCreateDraft,
    findImCreationEntry,
    imChatPlusActions,
    isWorkCommercialBlockedSync: () => false,
    readCachedTenantConfig: () => null,
    readDefaultIMAgentId: () => 0,
    readDefaultIMAgentUserId: () => "",
    chatTodoComposeOn: { value: false },
    GUIDE_BIZ_BOT_SCENE: "BotScene",
    GUIDE_BIZ_LIGHT_APP: "LightApp",
    t: (key: string) => key,
  }, "H5");
  const composer = new Composer({
    session: { convType: { value: 1 }, isGroupLike: { value: false }, convDisbanded: { value: false }, isChatActive: () => true },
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

it("按住说话态打开轻应用浮窗后，选择提示词填入输入框", () => {
  const Composer = loadUtsClass("pages/message/components/chat-view-runtime/chat-composer.uts", "ChatComposer", {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    nextTick: (callback: () => void) => callback(),
    ImQuickCreateRange,
    buildImQuickCreateDraft,
    findImCreationEntry,
    imChatPlusActions,
    isWorkCommercialBlockedSync: () => false,
    readCachedTenantConfig: () => null,
    readDefaultIMAgentId: () => 0,
    readDefaultIMAgentUserId: () => "",
    chatTodoComposeOn: { value: false },
    GUIDE_BIZ_BOT_SCENE: "BotScene",
    GUIDE_BIZ_LIGHT_APP: "LightApp",
    GUIDE_BIZ_TASK: "Task",
    t: (key: string) => key,
  }, "H5");
  const composer = new Composer({
    session: {
      convType: { value: 1 }, isGroupLike: { value: false },
      convId: { value: "c1" },
      convDisbanded: { value: false },
      isSystemConvLike: { value: false },
      isAgentPeerConversation: () => true,
      isSelfP2p: { value: false },
      isBotCreationHost: () => true,
      peerTag: { value: "CloudAssistant" },
      isChatActive: () => true,
    },
    gestures: { pageTapSwallowed: () => false },
    attachments: { stagedImages: { value: [] } },
    keyboard: { focusChatInput: () => {} },
  });
  composer.panelMode.value = "plus";
  composer.voiceMode.value = true;
  composer.setPanel = vi.fn();
  composer.handleImCreation("lightApp", "guide", "");
  expect(composer.voiceMode.value).toBe(false);
  expect(composer.guidePromptVisible.value).toBe(true);
  expect(composer.guidePromptBizType.value).toBe("LightApp");
  expect(composer.guidePromptTitleKey.value).toBe("Mobile.ImCreate.lightApp");
  composer.handleGuidePromptSelected("帮我做一个可以按月汇总收支的记账工具。");
  expect(composer.guidePromptVisible.value).toBe(false);
  expect(composer.inputText.value).toBe("帮我做一个可以按月汇总收支的记账工具。");
});
