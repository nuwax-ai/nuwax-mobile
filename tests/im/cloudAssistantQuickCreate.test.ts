import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { ImQuickCreateRange } from "@/utils/im/imQuickCreate.uts";
import { ImMentionScan, ImMsgRow } from "@/pages/message/components/chat-view-model/message-types.uts";

type DraftCall = [string, string, string[], unknown[], string];

function harness(
  assistant: { id: number; uid: string; name: string } | null,
  options: {
    convType?: number; convId?: string; isGroupLike?: boolean; titleName?: string;
    fallbackAgent?: { id: number; uid?: string; name?: string } | null;
  } = {},
) {
  const ref = <T>(value: T) => ({ value });
  const quickCreateAgent = assistant != null
    ? { id: assistant.id, uid: assistant.uid, name: assistant.name, fromDefaultConfig: false }
    : options.fallbackAgent != null
      ? { id: options.fallbackAgent.id, uid: options.fallbackAgent.uid ?? "", name: options.fallbackAgent.name ?? "", fromDefaultConfig: true }
      : null;
  const computed = (fn: () => unknown) => ({ get value() { return fn(); } });
  const request = vi.fn(async (_agentId: string, _returnUrl: string, _suppressToast: boolean) => ({
    code: "0000",
    data: { convId: "9001", convType: 1, peerName: "小云", peerUserId: "3001" },
  }));
  const setChatDraft = vi.fn((..._args: DraftCall) => {});
  const navigateTo = vi.fn();
  const showToast = vi.fn();
  const focusChatInput = vi.fn();
  const scope = {
    ref, computed,
    SUCCESS_CODE: "0000", apiResCode: (res: any) => res.code, apiResData: (res: any) => res.data,
    uni: { showToast, navigateTo, hideKeyboard: vi.fn() },
    t: (key: string) => key,
    translateFn: (key: string, params: any, _fallback: string) => key == "Mobile.ImCreate.voteGroupLead" ? `vote:${params.group}:` : key,
    objectI18nParams: (value: unknown) => value,
    readString: (obj: Record<string, unknown>, key: string) => obj[key] != null ? String(obj[key]) : "",
    readCachedTenantConfig: () => null,
    readDefaultIMAgentId: () => 0,
    readDefaultIMAgentUserId: () => "",
    readCloudAssistantInfo: () => assistant,
    readQuickCreateAgent: () => quickCreateAgent,
    apiImCreateAgentConversation: request,
    setChatDraft,
    chatMuteKindOf: () => "none", chatMuteRejectText: () => "muted",
    CHAT_MUTE_ALL: "all", CHAT_MUTE_NONE: "none",
    findImCreationEntry: (kind: string) => ({ kind, leadKey: "Mobile.ImCreate." + kind + "Lead" }),
    buildImQuickCreateDraft: (lead: string) => ({ text: lead, selection: { start: lead.length, end: lead.length } }),
    nextTick: (fn: () => void) => fn(),
    ImQuickCreateRange, ImMentionScan, ImMsgRow,
  };
  const Composer = loadUtsClass("pages/message/components/chat-view-runtime/chat-composer.uts", "ChatComposer", scope, "H5");
  const view: any = {
    session: {
      convType: ref(options.convType ?? 2), convId: ref(options.convId ?? "77"),
      titleName: ref(options.titleName ?? "设计组"), muteTick: ref(0),
      convDisbanded: ref(false), isGroupLike: ref(options.isGroupLike ?? true),
      isChatActive: () => true, isChatCurrent: () => true,
    },
    gestures: { pageTapSwallowed: () => false },
    attachments: { stagedImages: ref([]) },
    keyboard: { applyKeyboardHeight: vi.fn(), focusChatInput },
  };
  const composer = new Composer(view);
  composer.panelMode.value = "plus";
  return { composer, request, setChatDraft, navigateTo, showToast, focusChatInput };
}

it("群聊待办快速创建跳转云助理会话并写入待办草稿", async () => {
  const h = harness({ id: 22, uid: "assistant-1", name: "小云" });
  await h.composer.applyImQuickCreate("todo", "", true);
  expect(h.request).toHaveBeenCalledWith("22", "", true);
  expect(h.setChatDraft).toHaveBeenCalledWith(
    "9001", "Mobile.ImCreate.todoLead", [], [], "todo",
  );
  const [nav] = h.navigateTo.mock.calls[0];
  expect(nav.url).toContain("/pages/message/chat?convId=9001&convType=1");
  expect(nav.url).toContain("peerTag=CloudAssistant");
  expect(nav.url).toContain("agentId=22");
  expect(nav.url).toContain("peerId=3001");
  expect(h.showToast).not.toHaveBeenCalled();
});

it("群聊投票草稿保留群名称，且不再带入群内 @ 提及", async () => {
  const h = harness({ id: 22, uid: "assistant-1", name: "小云" });
  await h.composer.applyImQuickCreate("vote", "", true);
  const draftText = h.setChatDraft.mock.calls[0][1];
  expect(draftText).toBe("vote:设计组:");
  expect(h.setChatDraft.mock.calls[0][4]).toBe("vote");
});

it("本地无云助理时保持当前群会话不变", async () => {
  const h = harness(null);
  await h.composer.applyImQuickCreate("schedule", "", true);
  expect(h.request).not.toHaveBeenCalled();
  expect(h.setChatDraft).not.toHaveBeenCalled();
  expect(h.navigateTo).not.toHaveBeenCalled();
  expect(h.showToast).not.toHaveBeenCalled();
});

it("本地无云助理时使用租户默认智能体兜底，不带云助理身份标签", async () => {
  const h = harness(null, { fallbackAgent: { id: 33, uid: "303", name: "小夏" } });
  await h.composer.applyImQuickCreate("schedule", "", true);
  expect(h.request).toHaveBeenCalledWith("33", "", true);
  expect(h.setChatDraft).toHaveBeenCalledWith("9001", "Mobile.ImCreate.scheduleLead", [], [], "schedule");
  const [nav] = h.navigateTo.mock.calls[0];
  expect(nav.url).toContain("agentId=33");
  expect(nav.url).not.toContain("peerTag=CloudAssistant");
  expect(h.showToast).not.toHaveBeenCalled();
});

it("云助理会话草稿写入失败时仍进入会话，不中断创建流程", async () => {
  const h = harness({ id: 22, uid: "assistant-1", name: "小云" });
  h.setChatDraft.mockImplementation(() => {
    throw new Error("storage unavailable");
  });
  await h.composer.applyImQuickCreate("todo", "", true);
  expect(h.request).toHaveBeenCalledWith("22", "", true);
  const [nav] = h.navigateTo.mock.calls[0];
  expect(nav.url).toContain("/pages/message/chat?convId=9001&convType=1");
  expect(h.showToast).not.toHaveBeenCalled();
});

it.each(["schedule", "vote"] as const)("私聊 %s 快速创建使用通用提示词并跳转云助理会话", async kind => {
  const h = harness({ id: 22, uid: "assistant-1", name: "小云" }, { convType: 1, convId: "88", isGroupLike: false, titleName: "" });
  await h.composer.applyImQuickCreate(kind, "", true);
  expect(h.showToast).not.toHaveBeenCalled();
  expect(h.request).toHaveBeenCalledWith("22", "", true);
  expect(h.setChatDraft).toHaveBeenCalledWith("9001", `Mobile.ImCreate.${kind}Lead`, [], [], kind);
  expect(h.navigateTo).toHaveBeenCalledOnce();
});

it("已在云助理会话中时直接预填当前输入框而不重复跳页", async () => {
  const h = harness({ id: 22, uid: "assistant-1", name: "小云" }, { convType: 1, convId: "9001", isGroupLike: false, titleName: "小云" });
  await h.composer.applyImQuickCreate("schedule", "", true);
  expect(h.request).toHaveBeenCalledWith("22", "", true);
  expect(h.setChatDraft).not.toHaveBeenCalled();
  expect(h.navigateTo).not.toHaveBeenCalled();
  expect(h.composer.inputText.value).toBe("Mobile.ImCreate.scheduleLead");
  expect(h.composer.quickCreateKind.value).toBe("schedule");
  expect(h.focusChatInput).toHaveBeenCalledOnce();
  expect(h.showToast).not.toHaveBeenCalled();
});
