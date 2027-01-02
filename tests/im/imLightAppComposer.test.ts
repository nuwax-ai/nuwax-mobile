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

it("H5 点击轻应用打开引导即写入组件类型，未选提示词关闭后直接输入仍保留", () => {
  const Composer = loadUtsClass("pages/message/components/chat-view-runtime/chat-composer.uts", "ChatComposer", {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    nextTick: (callback: () => void) => callback(),
    ImQuickCreateRange, buildImQuickCreateDraft, findImCreationEntry, imChatPlusActions,
    isWorkCommercialBlockedSync: () => false, readCachedTenantConfig: () => null,
    readDefaultIMAgentId: () => 0, readDefaultIMAgentUserId: () => "",
    chatTodoComposeOn: { value: false },
    GUIDE_BIZ_BOT_SCENE: "BotScene",
    GUIDE_BIZ_LIGHT_APP: "LightApp",
    GUIDE_BIZ_INSPIRATION: "Inspiration",
    GUIDE_BIZ_TASK: "Task",
    uni: { hideKeyboard: vi.fn() },
    t: (key: string) => key,
  }, "H5");
  const composer = new Composer({
    session: {
      convType: { value: 1 }, isGroupLike: { value: false }, convId: { value: "c1" },
      convDisbanded: { value: false }, isSystemConvLike: { value: false },
      isAgentPeerConversation: () => true, isSelfP2p: { value: false },
      isBotCreationHost: () => true, peerTag: { value: "CloudAssistant" }, isChatActive: () => true,
    },
    gestures: { pageTapSwallowed: () => false },
    attachments: { stagedImages: { value: [] } },
    keyboard: { focusChatInput: () => {} },
  });
  composer.panelMode.value = "plus";
  composer.setPanel = vi.fn();
  composer.handleImCreation("lightApp", "guide", "");
  expect(composer.guidePromptVisible.value).toBe(true);
  expect(composer.quickCreateKind.value).toBe("lightApp");
  composer.closeGuidePromptSheet();
  expect(composer.quickCreateLabel.value).toBe("Mobile.ImCreate.lightApp");
  composer.inputText.value = "直接输入内容";
  expect(composer.quickCreateKind.value).toBe("lightApp");

  const marker = composer.nativeChatText().charAt(0);
  expect(composer.nativeChatText()).toBe(marker + "直接输入内容");
  composer.updateNativeChatText(marker);
  expect(composer.inputText.value).toBe("");
  expect(composer.quickCreateKind.value).toBe("lightApp");
  composer.updateNativeChatText("");
  expect(composer.quickCreateLabel.value).toBe("");
  expect(composer.nativeChatText()).toBe("");

  composer.openGuidePromptSheet("LightApp", "Mobile.ImCreate.lightApp");
  composer.handleGuidePromptSelected("保留提示词");
  composer.updateNativeChatText("保留提示词");
  expect(composer.quickCreateKind.value).toBe("");
  expect(composer.inputText.value).toBe("保留提示词");

  composer.openGuidePromptSheet("LightApp", "Mobile.ImCreate.lightApp");
  composer.openGuidePromptSheet("Inspiration", "Mobile.Chat.inspiration");
  expect(composer.guidePromptVisible.value).toBe(true);
  expect(composer.quickCreateLabel.value).toBe("");
  expect(composer.quickCreateKind.value).toBe("");
  expect(composer.inputText.value).toBe("");

  composer.inputText.value = "上一个入口的文案";
  composer.panelMode.value = "plus";
  expect(composer.handlePlusPanelTile("task")).toBe(true);
  expect(composer.guidePromptVisible.value).toBe(true);
  expect(composer.inputText.value).toBe("");
  expect(composer.quickCreateKind.value).toBe("task");
});

it.each([
  { action: "lightApp", bizType: "LightApp", titleKey: "Mobile.ImCreate.lightApp", label: "Mobile.ImCreate.lightApp" },
  { action: "bot", bizType: "BotScene", titleKey: "Mobile.ImCreate.botFormTitle", label: "Mobile.ImCreate.bot" },
  { action: "inspiration", bizType: "Inspiration", titleKey: "Mobile.Chat.inspiration", label: "" },
])("按住说话态打开 $bizType 引导并选择提示词", ({ action, bizType, titleKey, label }) => {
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
    GUIDE_BIZ_INSPIRATION: "Inspiration",
    GUIDE_BIZ_TASK: "Task",
    uni: { hideKeyboard: vi.fn() },
    t: (key: string) => key,
  }, "APP-ANDROID");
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
  composer.inputText.value = "上一个入口的文案";
  if (action == "inspiration") {
    composer.handlePlusPanelTile(action);
  } else {
    composer.handleImCreation(action, "guide", "");
  }
  expect(composer.voiceMode.value).toBe(action == "inspiration");
  expect(composer.guidePromptVisible.value).toBe(true);
  expect(composer.guidePromptBizType.value).toBe(bizType);
  expect(composer.guidePromptTitleKey.value).toBe(titleKey);
  expect(composer.quickCreateLabel.value).toBe(label);
  expect(composer.inputText.value).toBe("");
  const prompt = "帮我整理近一周的收支并按分类汇总。";
  composer.handleGuidePromptSelected(prompt);
  expect(composer.guidePromptVisible.value).toBe(false);
  expect(composer.voiceMode.value).toBe(false);
  expect(composer.inputText.value).toBe(prompt);
  expect(composer.quickCreateLabel.value).toBe(label);
});

it("位置入口仅在当前聊天打开真实选点，禁言或会话失效时不进入", () => {
  const pickLocation = vi.fn();
  const Composer = loadUtsClass("pages/message/components/chat-view-runtime/chat-composer.uts", "ChatComposer", {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    nextTick: (callback: () => void) => callback(),
    ImQuickCreateRange, buildImQuickCreateDraft, findImCreationEntry, imChatPlusActions,
    isWorkCommercialBlockedSync: () => false, readCachedTenantConfig: () => null,
    readDefaultIMAgentId: () => 0, readDefaultIMAgentUserId: () => "",
    chatTodoComposeOn: { value: false }, uni: { hideKeyboard: vi.fn() },
    t: (key: string) => key,
  }, "APP-ANDROID");
  let current = true;
  const composer = new Composer({
    session: { isChatCurrent: () => current },
    gestures: { pageTapSwallowed: () => false },
    delivery: { pickLocation },
    attachments: { stagedImages: { value: [] } },
  });
  composer.isPlusTileAvailable = () => true;
  composer.rejectIfMuted = () => false;
  composer.setPanel = vi.fn();
  composer.panelMode.value = "plus";
  expect(composer.handlePlusPanelTile("location")).toBe(true);
  expect(pickLocation).toHaveBeenCalledOnce();
  current = false;
  composer.handlePlusPanelTile("location");
  composer.rejectIfMuted = () => true;
  current = true;
  composer.handlePlusPanelTile("location");
  expect(pickLocation).toHaveBeenCalledOnce();
});
