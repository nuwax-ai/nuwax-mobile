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

it("按住说话态点击轻应用入口切回输入框模式并打开轻应用浮窗", () => {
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
});
