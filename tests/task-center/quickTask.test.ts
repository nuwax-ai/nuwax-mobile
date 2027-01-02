import { setImmediate as flushPromises } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";
import { buildImQuickCreateDraft, ImQuickCreateRange } from "@/utils/im/imQuickCreate.uts";
import { imChatPlusActions, findImCreationEntry, imMessageBizType } from "@/utils/im/imCreationEntries.uts";
import { ImMentionScan, ImMsgRow } from "@/pages/message/components/chat-view-model/message-types.uts";

function harness() {
  const ref = (value: unknown) => ({ value });
  const request = vi.fn(async (_options: { url: string; method: string; data: string }) => ({ code: "0000", data: {} }));
  // 只替换网络传输，验证从聊天入口到 IM 请求正文的实际序列化。
  const apiImSendTextMsg = loadUtsClass("servers/im.uts", "apiImSendTextMsg", {
    request, uni: { getStorageSync: () => "device" }, IM_DEVICE_BASE_ID_STORAGE_KEY: "device-key",
  }, "APP-ANDROID");
  const failed = vi.fn();
  const journal = vi.fn();
  const focus = vi.fn();
  const scope = {
    ref, computed: (fn: () => unknown) => ({ get value() { return fn(); } }),
    SUCCESS_CODE: "0000", apiResData: (res: any) => res.data, apiResCode: (res: any) => res.code,
    uni: { showToast: vi.fn(), showModal: vi.fn(), hideKeyboard: vi.fn(), navigateTo: vi.fn(), $emit: vi.fn() }, t: (key: string) => key,
    nextTick: (fn: () => void) => fn(), chatTodoComposeOn: ref(false), buildImQuickCreateDraft,
    ImQuickCreateRange, imChatPlusActions, findImCreationEntry, imMessageBizType, isWorkCommercialBlockedSync: () => false,
    readCachedTenantConfig: () => null, readDefaultIMAgentId: () => 0, readDefaultIMAgentUserId: () => "",
    GUIDE_BIZ_TASK: "Task", GUIDE_BIZ_LIGHT_APP: "LightApp", GUIDE_BIZ_INSPIRATION: "Inspiration", GUIDE_BIZ_BOT_SCENE: "BotScene",
    ImMentionScan, ImMsgRow, generateUUID: () => "key", apiImSendTextMsg,
    ChatOutbox: class { journalOutgoingRow = journal; markRowFailed = failed; replaceByClientMsgId = vi.fn(); },
    buildConfirmedRow: (_data: unknown, row: unknown) => row, grantRepoDocAccessAfterSend: vi.fn(),
    apiResMessage: () => "",
  };
  const Composer = loadUtsClass("pages/message/components/chat-view-runtime/chat-composer.uts", "ChatComposer", scope, "APP-ANDROID");
  const Delivery = loadUtsClass("pages/message/components/chat-view-runtime/chat-delivery.uts", "ChatDelivery", scope, "APP-ANDROID");
  const messages = ref([] as any[]);
  const view: any = {
    session: {
      convType: ref(1), convId: ref("42"), peerTag: ref("CloudAssistant"), isAgentPeerConversation: () => true,
      isGroupLike: ref(false), isSystemConvLike: ref(false), isSelfP2p: ref(false), isBotCreationHost: () => true,
      convDisbanded: ref(false), isChatActive: () => true, isChatCurrent: () => true, convSpaceId: ref(""),
      peerUserIdFromDetail: ref("200000000003"),
    },
    gestures: { pageTapSwallowed: () => false }, presentation: { applyRichToRow: vi.fn() },
    attachments: { stagedImages: ref([]) }, keyboard: { focusChatInput: focus },
    timeline: {
      messages, maxSeq: () => 42,
      appendOutgoingMessage: (row: unknown) => { messages.value.push(row); },
      scrollToBottom: vi.fn(),
    },
    realtime: { reportReadIfNeeded: vi.fn(), refreshReadStatus: vi.fn() },
  };
  const composer = new Composer(view);
  view.composer = composer;
  view.delivery = new Delivery(view);
  composer.panelMode.value = "plus";
  composer.handlePlusPanelTile("task");
  return { view, composer, request, journal, failed, focus, uni: scope.uni };
}

it("任务选词只预填且不主动聚焦，发送时向原会话提交 Task 文本", () => {
  const h = harness();
  expect(h.composer.guidePromptBizType.value).toBe("Task");
  expect(h.composer.quickCreateLabel.value).toBe("Mobile.TaskCenter.taskAi");
  expect(h.composer.inputText.value).toBe("");
  h.composer.handleGuidePromptSelected("汇总本周工作");
  expect(h.composer.inputText.value).toBe("汇总本周工作");
  expect(h.composer.quickCreateLabel.value).toBe("Mobile.TaskCenter.taskAi");
  expect(h.composer.guidePromptVisible.value).toBe(false);
  expect(h.focus).not.toHaveBeenCalled();
  expect(h.request).not.toHaveBeenCalled();
  const text = '汇总本周“项目”进展\n列出 "风险"';
  h.composer.inputText.value = text;
  h.view.delivery.handleSend();
  h.view.delivery.handleSend();
  expect(h.request).toHaveBeenCalledOnce();
  const [options] = h.request.mock.calls[0];
  expect(options).toMatchObject({ url: "/api/instant-message/messages", method: "POST" });
  expect(JSON.parse(options.data)).toEqual({
    convId: 42, msgType: "text", clientMsgId: "key", deviceId: "device", bizType: "Task", body: { text },
  });
  expect(h.composer.inputText.value).toBe("");
  expect(h.view.timeline.scrollToBottom).toHaveBeenCalled();
  expect(h.journal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ bodyText: text, bizType: "Task" }));
  expect(h.uni.showToast).not.toHaveBeenCalled();
});

it.each(["关闭浮窗", "点掉标签", "直接发送"])("未选提示词时%s，原草稿按原类型发送", (action) => {
  const h = harness();
  h.composer.inputText.value = "已有草稿";
  h.composer.quickCreateKind.value = "lightApp";
  expect(h.composer.quickCreateLabel.value).toBe("Mobile.TaskCenter.taskAi");
  if (action == "关闭浮窗") h.composer.closeGuidePromptSheet();
  if (action == "点掉标签") h.composer.removeQuickCreateLabel();
  if (action != "直接发送") expect(h.composer.quickCreateLabel.value).toBe("Mobile.ImCreate.lightApp");
  h.view.delivery.handleSend();
  expect(h.composer.guidePromptVisible.value).toBe(false);
  expect(JSON.parse(h.request.mock.calls[0][0].data)).toMatchObject({ bizType: "lightApp", body: { text: "已有草稿" } });
});

it("关闭任务标签后同一段文字按无 bizType 的普通消息发送", () => {
  const h = harness();
  h.composer.handleGuidePromptSelected("工作汇总");
  h.composer.clearQuickCreate();
  h.view.delivery.handleSend();
  const payload = JSON.parse(h.request.mock.calls[0][0].data);
  expect(payload).toMatchObject({ msgType: "text", body: { text: "工作汇总" } });
  expect(payload).not.toHaveProperty("bizType");
});

it("投递失败按原客户端消息 ID 重发 Task 文本，后续草稿不受回执影响", async () => {
  const h = harness();
  h.composer.handleGuidePromptSelected("工作汇总");
  h.request.mockRejectedValueOnce(new Error("offline"));
  h.view.delivery.handleSend();
  h.composer.inputText.value = "下一条消息";
  await flushPromises();
  expect(h.failed).toHaveBeenCalledWith("key");
  await h.view.delivery.sendWithRow(h.journal.mock.calls[0][0]);
  expect(h.request).toHaveBeenCalledTimes(2);
  expect(h.request.mock.calls[1]).toEqual(h.request.mock.calls[0]);
  expect(h.composer.inputText.value).toBe("下一条消息");
});

it("切换快速创建直接替换原草稿，已有回复和附件不会被示例带走", async () => {
  const h = harness();
  h.composer.inputText.value = "已有草稿";
  h.composer.openGuidePromptSheet("Task", "title");
  h.composer.handleGuidePromptSelected("工作汇总");
  await flushPromises();
  expect(h.composer.inputText.value).toBe("工作汇总");
  expect(h.uni.showModal).not.toHaveBeenCalled();
  h.composer.quoteTarget.value = { msgId: "reply" };
  h.view.attachments.stagedImages.value = ["local-image"];
  h.composer.openGuidePromptSheet("Task", "title");
  h.composer.handleGuidePromptSelected("另一条任务");
  await Promise.resolve();
  expect(h.composer.inputText.value).toBe("工作汇总");
  expect(h.composer.quickCreateKind.value).toBe("task");
  expect(h.composer.quoteTarget.value.msgId).toBe("reply");
  expect(h.view.attachments.stagedImages.value).toEqual(["local-image"]);
  expect(h.request).not.toHaveBeenCalled();
});

it("切换到灵感、轻应用或 Bot 后不沿用任务标签，也不自动发送", () => {
  const h = harness();
  h.composer.handleGuidePromptSelected("任务提示词");
  for (const [kind, label] of [["LightApp", "lightApp"], ["BotScene", "bot"], ["Inspiration", ""]]) {
    h.composer.openGuidePromptSheet(kind, "title");
    h.composer.handleGuidePromptSelected(kind + " prompt");
    expect(h.composer.inputText.value).toBe(kind + " prompt");
    expect(h.composer.quickCreateKind.value).toBe(label);
    expect(h.composer.guidePromptVisible.value).toBe(false);
  }
  expect(h.request).not.toHaveBeenCalled();
});

it.each([
  ["lightApp", "LightApp", "lightApp", "Mobile.ImCreate.lightApp"],
  ["bot", "BotScene", "Bot", "Mobile.ImCreate.bot"],
  ["task", "Task", "Task", "Mobile.TaskCenter.taskAi"],
])("点选 %s 后不选提示词、直接输入内容发送也携带 bizType", (kind, guideBizType, bizType, labelKey) => {
  const h = harness();
  h.composer.openGuidePromptSheet(guideBizType, "title");
  expect(h.composer.quickCreateKind.value).toBe(kind);
  expect(h.composer.quickCreateLabel.value).toBe(labelKey);
  h.composer.closeGuidePromptSheet();
  expect(h.composer.quickCreateLabel.value).toBe(labelKey);
  h.composer.inputText.value = "自定义内容";
  h.view.delivery.handleSend();
  const payload = JSON.parse(h.request.mock.calls[0][0].data);
  expect(payload).toMatchObject({ bizType, body: { text: "自定义内容" } });
});

it("引导打开中点掉标签后按无 bizType 的普通消息发送", () => {
  const h = harness();
  h.composer.openGuidePromptSheet("LightApp", "title");
  expect(h.composer.quickCreateKind.value).toBe("lightApp");
  h.composer.removeQuickCreateLabel();
  expect(h.composer.quickCreateLabel.value).toBe("");
  h.composer.inputText.value = "普通内容";
  h.view.delivery.handleSend();
  const payload = JSON.parse(h.request.mock.calls[0][0].data);
  expect(payload).not.toHaveProperty("bizType");
  expect(payload.body.text).toBe("普通内容");
});
