import { expect, it } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { ImQuickCreateRange } from "@/utils/im/imQuickCreate.uts";
import { findImCreationEntry, imChatPlusActions } from "@/utils/im/imCreationEntries.uts";
import { applyDockCallHintFromOptions, readDockCallHint, resetDockCallHint } from "@/utils/chatDockCallHint.uts";

function createComposer(options: {
  group?: boolean;
  assistant?: boolean;
  system?: boolean;
  features?: Record<string, boolean>;
  platform?: string;
  convId?: string;
} = {}) {
  const features = options.features ?? {};
  const Composer = loadUtsClass("pages/message/components/chat-view-runtime/chat-composer.uts", "ChatComposer", {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    ImQuickCreateRange,
    findImCreationEntry,
    imChatPlusActions,
    isWorkCommercialBlockedSync: () => false,
    isTenantFeatureEnabled: (key: string) => features[key] !== false,
    readDefaultIMAgentId: () => 0,
    readDefaultIMAgentUserId: () => "",
    readCachedTenantConfig: () => null,
    chatTodoComposeOn: { value: false },
  }, options.platform ?? "APP-ANDROID");
  return new Composer({
    session: {
      convId: { value: options.convId ?? "conv-1" },
      convType: { value: options.group ? 2 : 1 },
      isGroupLike: { value: options.group ?? false },
      peerTag: { value: "" },
      isAgentPeerConversation: () => options.assistant === true,
      isBotCreationHost: () => options.assistant === true,
      isSelfP2p: { value: false },
      isSystemConvLike: { value: options.system === true },
    },
    keyboard: { safeBottomPx: { value: 20 } },
    gestures: { pageTapSwallowed: () => false },
  });
}

it("普通会话末位工具格显示视频通话，图片键仍弹动作单", () => {
  const composer = createComposer();
  expect(composer.dockCallKind.value).toBe("video");
  expect(composer.dockExtraTool.value).toBe("video");
  expect(composer.hasCallEntry.value).toBe(true);
});

it("智能体单聊末位工具格显示语音通话", () => {
  const composer = createComposer({ assistant: true });
  expect(composer.dockCallKind.value).toBe("audio");
  expect(composer.dockExtraTool.value).toBe("phone");
  expect(composer.hasCallEntry.value).toBe(true);
});

it("租户关闭视频能力或系统会话时末位工具格显示拍摄且图片键直接进相册", () => {
  const disabled = createComposer({ features: { videoEnabled: false } });
  disabled.refreshTenantFeatureFlags();
  expect(disabled.dockExtraTool.value).toBe("camera");
  expect(disabled.hasCallEntry.value).toBe(false);

  const system = createComposer({ system: true });
  expect(system.dockExtraTool.value).toBe("camera");
  expect(system.hasCallEntry.value).toBe(false);
});

it("H5 端无通话能力，末位工具格显示拍摄", () => {
  const composer = createComposer({ platform: "H5" });
  expect(composer.dockExtraTool.value).toBe("camera");
  expect(composer.hasCallEntry.value).toBe(false);
});

it("路由入参首帧提示与主判据同口径", () => {
  applyDockCallHintFromOptions({ convType: 1, peerSubject: 2 });
  expect(readDockCallHint()).toBe("audio");
  applyDockCallHintFromOptions({ convType: 1 });
  expect(readDockCallHint()).toBe("video");
  applyDockCallHintFromOptions({ convType: 3 });
  expect(readDockCallHint()).toBe("");
  applyDockCallHintFromOptions({ convType: 1, peerId: "1999999999999" });
  expect(readDockCallHint()).toBe("");
  resetDockCallHint();
  expect(readDockCallHint()).toBe("video");
});

it("会话未初始化前末位工具格用入口提示，初始化后以会话为准", () => {
  const uninitialized = createComposer({ convId: "", assistant: true });
  uninitialized.dockEntryHint.value = "video";
  expect(uninitialized.dockExtraTool.value).toBe("video");
  uninitialized.dockEntryHint.value = "audio";
  expect(uninitialized.dockExtraTool.value).toBe("phone");

  // convId 非空后忽略入口提示，改为按会话智能体身份判定（智能体 → 语音通话）
  const initialized = createComposer({ assistant: true });
  initialized.dockEntryHint.value = "video";
  expect(initialized.dockExtraTool.value).toBe("phone");
});

it("刷新租户开关后末位工具格随通话能力切换", () => {
  const features: Record<string, boolean> = { videoEnabled: false };
  const composer = createComposer({ features });
  composer.refreshTenantFeatureFlags();
  expect(composer.dockExtraTool.value).toBe("camera");
  features.videoEnabled = true;
  composer.refreshTenantFeatureFlags();
  expect(composer.dockExtraTool.value).toBe("video");
});
