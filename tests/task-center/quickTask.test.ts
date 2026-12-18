import { expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";
import { taskField } from "@/utils/taskExecution.uts";
import { buildImQuickCreateDraft, ImQuickCreateRange } from "@/utils/im/imQuickCreate.uts";
import { imChatPlusActions, findImCreationEntry, imMessageBizType } from "@/utils/im/imCreationEntries.uts";
import { ImMsgRow } from "@/pages/message/components/chat-view-model/message-types.uts";
import { parseImTaskLinks, loadImTaskCard, rememberCreatedTask } from "@/utils/im/imTaskCard.uts";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/servers/useRequest", () => ({ default: request }));
vi.mock("@/utils/im/imSessionScope", () => ({ getImSessionStamp: () => "session" }));
vi.mock("@/utils/im/currentUserId", () => ({ resolveMyUserId: () => "101", ensureMyUserIdReady: async () => "101" }));

const base = {
  taskField, UTSJSONObject: Object, SUCCESS_CODE: "0000",
  apiResData: (res: any) => res.data, apiResCode: (res: any) => res.code,
  isApiSuccess: (res: any) => res.code === "0000",
};

function harness(platform = "H5") {
  const ref = (value: unknown) => ({ value });
  const create = vi.fn(async () => ({ code: "0000", data: { id: "902", agentId: 1596 } }));
  const detail = vi.fn(async () => ({ code: "0000", data: { id: 902, agentId: 1596, taskStatus: "CREATE" } }));
  const update = vi.fn();
  const send = vi.fn(async () => ({ code: "0000", data: {} }));
  const emit = vi.fn();
  const failed = vi.fn();
  const journal = vi.fn();
  const focus = vi.fn();
  const service = vi.fn(async (_body: any, onChunk: (chunk: string) => void, ...args: any[]) => {
    args[4]();
    emit.mockImplementation((value: any) => onChunk(JSON.stringify({ data: {}, ...value })));
  });
  const task = loadUtsClass("utils/im/imQuickTask.uts", "({ createImQuickTask, quickTaskAgent })", {
    ...base, apiAgentConversationCreate: create, ensureConversationTitleFromPrompt: update,
    apiTaskCardConversationDetail: detail,
    readCachedTenantConfig: () => ({ defaultAgentId: "1596" }),
    ChatService: class { sendMessage = service; }, rememberCreatedTask,
  });
  const scope = {
    ...base, ...task, ref, computed: (fn: () => unknown) => ({ get value() { return fn(); } }),
    uni: { showToast: vi.fn(), hideKeyboard: vi.fn(), navigateTo: vi.fn(), $emit: vi.fn() }, t: (key: string) => key,
    nextTick: (fn: () => void) => fn(), chatTodoComposeOn: ref(false), buildImQuickCreateDraft,
    getChatDraftRevision: () => 0, setChatDraft: vi.fn(), CHAT_DRAFTS_CHANGED: "draft",
    ImQuickCreateRange, imChatPlusActions, findImCreationEntry, imMessageBizType, isWorkCommercialBlockedSync: () => false,
    readCachedTenantConfig: () => null, readDefaultIMAgentId: () => 0, readDefaultIMAgentUserId: () => "",
    GUIDE_BIZ_TASK: "Task", GUIDE_BIZ_LIGHT_APP: "LightApp", GUIDE_BIZ_INSPIRATION: "Inspiration",
    resolveRepoRequestOrigin: () => "https://test.example.com",
    ImMsgRow, generateUUID: () => "key", apiImSendTextMsg: send,
    ChatOutbox: class { journalOutgoingRow = journal; markRowFailed = failed; replaceByClientMsgId = vi.fn(); },
    buildConfirmedRow: (_data: unknown, row: unknown) => row, grantRepoDocAccessAfterSend: vi.fn(),
    apiResMessage: () => "",
  };
  const runtime = "pages/message/components/chat-view-runtime/";
  const Composer = loadUtsClass(runtime + "chat-composer.uts", "ChatComposer", scope, platform);
  const Delivery = loadUtsClass(runtime + "chat-delivery.uts", "ChatDelivery", scope, platform);
  const view: any = {
    session: {
      convType: ref(1), convId: ref("original"), peerTag: ref("CloudAssistant"), isAgentPeerConversation: () => true,
      isGroupLike: ref(false), isSystemConvLike: ref(false), isSelfP2p: ref(false), isBotCreationHost: () => true,
      convDisbanded: ref(false), isChatActive: () => true, isChatCurrent: () => true, convSpaceId: ref(""),
      peerUserIdFromDetail: ref("200000000003"),
    },
    navigation: { taskScopedAgentId: () => 0 },
    gestures: { pageTapSwallowed: () => false }, presentation: { applyRichToRow: vi.fn() },
    attachments: { stagedImages: ref([]) }, keyboard: { focusChatInput: focus },
    timeline: { messages: ref([]), maxSeq: () => 42, scrollToBottom: vi.fn() },
    realtime: { reportReadIfNeeded: vi.fn(), refreshReadStatus: vi.fn() },
  };
  const composer = new Composer(view);
  view.composer = composer;
  view.delivery = new Delivery(view);
  composer.panelMode.value = "plus";
  composer.handlePlusPanelTile("task");
  return { view, composer, create, detail, service, send, emit, update, journal, failed, focus, uni: scope.uni, saveDraft: scope.setChatDraft };
}

it("选词只预填，发送时用修改后的提示词创建一次任务，原会话只收到任务链接", async () => {
  const h = harness("APP-ANDROID");
  expect(h.composer.guidePromptVisible.value).toBe(true);
  expect(h.composer.guidePromptBizType.value).toBe("Task");
  h.view.timeline.entryFollowLatest = false;
  h.composer.handleGuidePromptSelected("汇总本周工作");
  h.composer.handleGuidePromptSelected("重复点击");
  await Promise.resolve();
  expect(h.composer.inputText.value).toBe("汇总本周工作");
  expect(h.composer.quickCreateLabel.value).toBe("Mobile.ImCreate.task");
  expect(h.composer.guidePromptVisible.value).toBe(false);
  expect(h.focus).toHaveBeenCalledOnce();
  expect(h.create).not.toHaveBeenCalled();
  expect(h.view.timeline.scrollToBottom).not.toHaveBeenCalled();
  h.composer.inputText.value = "每周汇总本周工作";
  expect(h.composer.sendButtonState.value).toBe("ready");
  h.view.delivery.handleSend();
  expect(h.composer.canSend.value).toBe(false);
  expect(h.composer.sendButtonState.value).toBe("creating");
  h.view.delivery.handleSend();
  expect(h.view.timeline.entryFollowLatest).toBe(true);
  expect(h.view.timeline.scrollToBottom).toHaveBeenCalledExactlyOnceWith(true);
  await vi.waitFor(() => expect(h.service).toHaveBeenCalledOnce());
  expect(h.create).toHaveBeenCalledExactlyOnceWith({ agentId: 1596, devMode: false });
  expect(h.service.mock.calls[0][0]).toMatchObject({ conversationId: 902, message: "每周汇总本周工作", attachments: [] });
  h.emit({ eventType: "HEART_BEAT" });
  expect(h.send).not.toHaveBeenCalled();
  expect(h.composer.inputText.value).toBe("每周汇总本周工作");
  expect(h.composer.sendButtonState.value).toBe("creating");
  expect(h.uni.showToast).not.toHaveBeenCalled();
  h.emit({ eventType: "PROCESSING" });
  h.emit({ eventType: "MESSAGE" });
  await vi.waitFor(() => expect(h.send).toHaveBeenCalledOnce());
  const url = "https://test.example.com/home/chat/902/1596";
  expect(h.send).toHaveBeenCalledWith("original", url, "key", null, false, "", "Task");
  expect(h.view.timeline.scrollToBottom.mock.calls).toEqual([[true], [true], [true]]);
  expect(h.journal).toHaveBeenCalledOnce();
  expect(h.failed).not.toHaveBeenCalled();
  expect(h.update).toHaveBeenCalledExactlyOnceWith(902, "每周汇总本周工作");
  expect(h.composer.inputText.value).toBe("");
  expect(h.composer.quickCreateLabel.value).toBe("");
  expect(h.composer.sendButtonState.value).toBe("disabled");
  expect(h.saveDraft).toHaveBeenLastCalledWith("original", "", [], [], "");
  expect(h.uni.showToast).not.toHaveBeenCalled();
  expect(h.uni.navigateTo).not.toHaveBeenCalled();
  expect(await loadImTaskCard(parseImTaskLinks(url)[0])).toMatchObject({ title: "每周汇总本周工作", status: "EXECUTING" });
  expect(request).not.toHaveBeenCalled();
});

it("关闭任务标签后同一段文字走普通消息，不会误建任务", () => {
  const h = harness();
  h.composer.handleGuidePromptSelected("工作汇总");
  h.composer.clearQuickCreate();
  h.composer.scanMentions = () => ({ ids: [], all: false });
  h.composer.applyActiveMarks = (text: string) => text;
  h.view.delivery.handleSend();
  expect(h.send).toHaveBeenCalledWith("original", "工作汇总", "key", null, false, "", "");
  expect(h.create).not.toHaveBeenCalled();
});

it("取消替换保留原草稿，已有回复和附件不会被示例带走", async () => {
  const h = harness();
  h.composer.inputText.value = "已有草稿";
  h.composer.mayReplaceQuickCreateDraft = vi.fn(async () => false);
  h.composer.handleGuidePromptSelected("工作汇总");
  await Promise.resolve();
  expect(h.composer.mayReplaceQuickCreateDraft).toHaveBeenCalledOnce();
  h.composer.quoteTarget.value = { msgId: "reply" };
  h.view.attachments.stagedImages.value = ["local-image"];
  h.composer.openGuidePromptSheet("Task", "title");
  h.composer.handleGuidePromptSelected("工作汇总");
  expect(h.composer.inputText.value).toBe("已有草稿");
  expect(h.composer.quickCreateLabel.value).toBe("");
  expect(h.composer.quoteTarget.value.msgId).toBe("reply");
  expect(h.view.attachments.stagedImages.value).toEqual(["local-image"]);
  expect(h.create).not.toHaveBeenCalled();
  expect(h.send).not.toHaveBeenCalled();
});

it("等待任务回包时编辑的下一条草稿不会被清空", async () => {
  const h = harness();
  h.composer.handleGuidePromptSelected("工作汇总");
  h.view.delivery.handleSend();
  await vi.waitFor(() => expect(h.service).toHaveBeenCalledOnce());
  h.composer.inputText.value = "补充的文字";
  h.emit({ eventType: "PROCESSING" });
  await vi.waitFor(() => expect(h.send).toHaveBeenCalledOnce());
  expect(h.composer.inputText.value).toBe("补充的文字");
});

it("当前会话已切换，旧任务的回调不能把链接发到新会话", async () => {
  const h = harness();
  const pending = h.composer.startQuickTask("测试");
  await vi.waitFor(() => expect(h.service).toHaveBeenCalledOnce());
  h.view.session.convId.value = "another";
  h.emit({ eventType: "MESSAGE" });
  await pending;
  expect(h.send).not.toHaveBeenCalled();
  expect(h.journal).not.toHaveBeenCalled();
});

it("仅收到心跳时按原会话回读确认执行，迟到的有效事件不会重复投递", async () => {
  vi.useFakeTimers();
  try {
    const h = harness();
    h.detail.mockResolvedValueOnce({ code: "0000", data: { id: 902, agentId: 1596, taskStatus: "EXECUTING" } });
    const pending = h.composer.startQuickTask("测试");
    await vi.advanceTimersByTimeAsync(100);
    h.emit({ eventType: "HEART_BEAT" });
    await vi.advanceTimersByTimeAsync(15000);
    await pending;
    h.emit({ eventType: "MESSAGE" });
    expect(h.detail).toHaveBeenCalledExactlyOnceWith(902);
    expect(h.service).toHaveBeenCalledOnce();
    expect(h.send).toHaveBeenCalledOnce();
    expect(h.composer.quickCreatePending.value).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("指定智能体按当前会话创建，接口返回其他归属时不能发送提示词或链接", async () => {
  const h = harness();
  h.view.navigation.taskScopedAgentId = () => 4175;
  await h.composer.startQuickTask("测试");
  expect(h.create).toHaveBeenCalledExactlyOnceWith({ agentId: 4175, devMode: false });
  expect(h.service).not.toHaveBeenCalled();
  expect(h.send).not.toHaveBeenCalled();
});

it("共用浮层的灵感和轻应用仍只预填输入框", () => {
  const h = harness();
  h.composer.handleGuidePromptSelected("任务提示词");
  for (const kind of ["Inspiration", "LightApp"]) {
    h.composer.openGuidePromptSheet(kind, "title");
    h.composer.handleGuidePromptSelected(kind + " prompt");
    expect(h.composer.inputText.value).toBe(kind + " prompt");
    expect(h.composer.quickCreateKind.value).toBe("");
    expect(h.composer.guidePromptVisible.value).toBe(false);
  }
  expect(h.create).not.toHaveBeenCalled();
  expect(h.send).not.toHaveBeenCalled();
});

it("首包报错且回读未执行时不发链接，不自动重放提示词", async () => {
  const h = harness();
  h.composer.handleGuidePromptSelected("测试");
  h.view.delivery.handleSend();
  await vi.waitFor(() => expect(h.service).toHaveBeenCalledOnce());
  h.emit({ eventType: "ERROR", error: "rejected" });
  await vi.waitFor(() => expect(h.composer.quickCreatePending.value).toBe(false));
  expect(h.detail).toHaveBeenCalledWith(902);
  expect(h.service).toHaveBeenCalledOnce();
  expect(h.send).not.toHaveBeenCalled();
  expect(h.composer.inputText.value).toBe("测试");
  expect(h.composer.quickCreateLabel.value).toBe("Mobile.ImCreate.task");
  expect(h.composer.sendButtonState.value).toBe("ready");
  expect(h.uni.showToast).toHaveBeenCalledExactlyOnceWith({ title: "Mobile.TaskCenter.startUnconfirmed", icon: "none" });
});

it("IM 投递失败重试只重发原地址和幂等键，不再次创建或执行", async () => {
  const h = harness();
  h.send.mockRejectedValueOnce(new Error("offline"));
  const pending = h.composer.startQuickTask("测试");
  await vi.waitFor(() => expect(h.service).toHaveBeenCalledOnce());
  h.emit({ eventType: "PROCESSING" });
  await pending;
  expect(h.failed).toHaveBeenCalledWith("key");
  await h.view.delivery.sendWithRow(h.journal.mock.calls[0][0]);
  expect(h.send.mock.calls[1]).toEqual(h.send.mock.calls[0]);
  expect(h.create).toHaveBeenCalledOnce();
  expect(h.service).toHaveBeenCalledOnce();
});
