import { setImmediate as flushPromises } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { ImMsgAtt, ImMsgRow as Row } from "../../pages/message/components/chat-view-model/message-types.uts";
import { failedPayloadToRow, failedRowToPayload } from "../../pages/message/components/chat-view-model/outbox.uts";
import { ChatStagedMedia, readStagedMedia, serializeStagedMedia, stagedMediaMime, stagedMediaName } from "../../utils/im/chatStagedMedia.uts";
import { classifyKind, extOf, urlExtOf } from "../../utils/imChatAttachments.uts";
import { findImCreationEntry, imMessageBizType } from "@/utils/im/imCreationEntries.uts";
import { buildImQuickCreateDraft, ImQuickCreateRange } from "@/utils/im/imQuickCreate.uts";
import { videoAspectRatio, videoBoxStyle } from "@/pages/message/components/chat-view-model/video-layout.uts";
import { loadUtsClass } from "./runtimeHarness";

vi.mock("@/utils/i18n", () => ({ t: (key: string) => key, emptyI18nParams: () => ({}) }));

function media(path: string, kind = "image") {
  const item = new ChatStagedMedia();
  item.localPath = path;
  item.kind = kind;
  return item;
}

function chatHarness(platform = "APP-ANDROID") {
  let id = 0;
  const ref = <T>(value: T) => ({ value });
  const uni = {
    showToast: vi.fn(), navigateTo: vi.fn(), previewImage: vi.fn(),
    chooseImage: vi.fn(), getImageInfo: vi.fn(),
  };
  const normalizeCameraPhoto = vi.fn();
  const messages = ref<Row[]>([]);
  const media = {
    stopChatAudio: vi.fn(), pauseChatVideos: vi.fn(), chatMediaOrigins: new Map(),
    backfillVideoCoverAspect: vi.fn((row: Row, _source: string, aspect: number) => { row.videoAspect = aspect; }),
    resolveRowMedia() {}, continueSentVideo: vi.fn(), resolveSentAttRemote: vi.fn(), preloadChatVideos() {},
    localSendPreviewOf: (path: string) => path, resolveSentImageRemote: vi.fn(),
  };
  const session = {
    convId: ref("42"), convType: ref(2), convSpaceId: ref("7"), peerUserIdFromDetail: ref("peer-1"),
    isAgentPeerConversation: () => false, isSystemConvLike: ref(false),
    convDisbanded: ref(false), isChatCurrent: () => true, isImSessionCurrent: () => true,
    loadConvInfo: vi.fn(),
  };
  const view = {
    composer: {
      inputText: ref(""), quoteTarget: ref(null), resetQuoteMentionSnapshot() {},
      closeGuidePromptSheet() {}, quickCreateKind: ref(""),
      editTarget: ref(null), panelMode: ref(""), rejectIfMuted: () => false,
      applyActiveMarks: (text: string) => text, scanMentions: () => ({ ids: [], all: false }), applyQuoteToRow() {},
    },
    gestures: { pageTapSwallowed: () => false },
    // 发送时并行启动的资料库授权会读这几个会话字段（取值随意，断言里原样核对）。
    session,
    timeline: { messages, maxSeq: () => 20, appendOutgoingMessage(row: Row) { messages.value.push(row); }, scrollToBottom() {} },
    presentation: { applyRichToRow() {} },
    realtime: { reportReadIfNeeded() {}, refreshReadStatus() {} },
    media, attachments: null as any,
  };
  const api = {
    rememberReceivedChatRecord: vi.fn(),
    prepareVideoPreview: vi.fn(async (_poster: string, width: number, height: number) => ({ width, height, jpeg: "/9j/AAABBBCC/9k=" })),
    uploadSingleFile: vi.fn(async (path: string, _id: string, _progress: unknown, name: string) => ({
      success: true, uploadPath: path.startsWith("content://") ? "/cache/upload.mp4" : path,
      file: { url: `/api/f/${encodeURIComponent(path)}`, name, type: "application/octet-stream", size: 123 },
    })),
    apiImSendRichTextMsg: vi.fn(async (..._args: string[]) => ({ code: "0" })),
    apiImSendMediaMsg: vi.fn(async (..._args: unknown[]) => ({ code: "0" })),
    // 这个桩不能省：loadUtsClass 去掉 import 后依赖全靠 scope 提供，缺了它发送函数会在
    // 服务端已确认之后抛 ReferenceError，被 catch 当成发送失败。
    grantRepoDocAccessAfterSend: vi.fn(),
  };
  const shared = { ref, uni, StagedImage: ChatStagedMedia, generateUUID: () => String(++id), t: (key: string) => key };
  const Attachments = loadUtsClass(
    "pages/message/components/chat-view-runtime/chat-attachments.uts", "ChatAttachments",
    {
      ...shared, normalizeCameraPhoto, ensureCameraPermission: async () => ({ granted: true }),
      tCount: shared.t, computed: (read: () => unknown) => ({ get value() { return read(); } }),
    },
    "APP-ANDROID",
  );
  const Delivery = loadUtsClass(
    "pages/message/components/chat-view-runtime/chat-delivery.uts", "ChatDelivery",
    {
      ...shared, ...api, ImMsgRow: Row, ImMsgAtt, classifyKind, extOf, urlExtOf, stagedMediaName, stagedMediaMime,
      imMessageBizType, videoAspectRatio,
      SUCCESS_CODE: "0", apiResCode: (res: { code: string }) => res.code,
      apiResData: () => null, apiResMessage: () => "",
      buildConfirmedRow: (_data: unknown, row: Row) => ({ ...row, msgId: "confirmed", seq: 21, senderId: "self", videoCoverUrl: "", videoAspect: 0, outgoingMedia: [], status: 1 }),
      ChatOutbox: class {
        journalOutgoingRow() {}
        beginMediaSend() { return true; }
        endMediaSend() {}
        markRowFailed() { if (messages.value[0] != null) messages.value[0].status = 2; }
        replaceByClientMsgId(row: Row, publishMediaSettlement: boolean = false) {
          messages.value = [row];
          this.lastPublishMediaSettlement = publishMediaSettlement;
        }
        lastPublishMediaSettlement = false;
        findRowByClientMsgId() { return messages.value[0]; }
      },
    }, platform,
  );
  const attachments = new Attachments(view);
  view.attachments = attachments;
  const delivery = new Delivery(view);
  delivery.queueMediaRow = vi.fn(delivery.queueMediaRow.bind(delivery));
  delivery.localFileReadable = vi.fn(() => true);
  delivery.sendWithRow = vi.fn();
  return { attachments, delivery, composer: view.composer, messages, uni, media, session, normalizeCameraPhoto, ...api };
}

describe("camera image staging", () => {
  it("previews and uploads the photo with its orientation applied", async () => {
    const h = chatHarness();
    h.attachments.handlePickImage("camera");
    await Promise.resolve();
    const options = h.uni.chooseImage.mock.calls[0][0];
    expect(options).toMatchObject({ sourceType: ["camera"], sizeType: ["original"], count: 1 });
    options.success({ tempFilePaths: ["/tmp/camera.jpg"] });
    expect(h.attachments.stagedImages.value).toHaveLength(0);

    const [source, done] = h.normalizeCameraPhoto.mock.calls[0];
    expect(source).toBe("/tmp/camera.jpg");
    const corrected = "/tmp/camera-upright.jpg";
    done(corrected);
    expect(h.uni.getImageInfo).toHaveBeenCalledWith(expect.objectContaining({ src: corrected }));
    h.uni.getImageInfo.mock.calls[0][0].success({ width: 600, height: 800 });

    expect(h.delivery.dispatchStagedSend("")).toBe(true);
    expect(h.messages.value[0]).toMatchObject({ imageUrl: corrected, imageNaturalWidth: 600, imageNaturalHeight: 800 });
    await h.delivery.mediaSendChain;
    expect(h.uploadSingleFile).toHaveBeenCalledWith(corrected, expect.any(String), null, "camera-upright.jpg");
    expect(h.apiImSendMediaMsg).toHaveBeenCalledOnce();
  });
});

describe("composer send", () => {
  it("closes the plus panel when sending a selected document link", () => {
    const h = chatHarness();
    const link = "https://example.com/repo/doc/selected-document";
    h.composer.panelMode.value = "plus";
    h.composer.inputText.value = `${link} `;

    h.delivery.handleSend();

    expect(h.composer.panelMode.value).toBe("");
    expect(h.delivery.sendWithRow).toHaveBeenCalledWith(expect.objectContaining({ bodyText: link, bizType: "" }));
  });

  it("labels creation-entry messages with component bizType and keeps it for retries", () => {
    const h = chatHarness();
    h.composer.quickCreateKind.value = "schedule";
    h.composer.inputText.value = "明天下午开会";
    h.delivery.handleSend();
    expect(h.delivery.sendWithRow).toHaveBeenCalledWith(
      expect.objectContaining({ bodyText: "明天下午开会", bizType: "Calendar" }),
    );
    const row = h.delivery.sendWithRow.mock.calls[0][0] as Row;
    expect(failedPayloadToRow(failedRowToPayload(row), [])?.bizType).toBe("Calendar");
  });

  it("sends the optional Todo field only while the composer still has the tag", async () => {
    const request = vi.fn();
    const { apiImSendTextMsg } = loadUtsClass("servers/im.uts", "({ apiImSendTextMsg })", {
      request, generateUUID: () => "device",
      uni: { getStorageSync: () => "", setStorageSync: vi.fn() },
    }, "H5");
    for (const kind of ["todo", ""]) {
      const h = chatHarness();
      h.composer.quickCreateKind.value = kind;
      h.composer.inputText.value = "@女娲 新建待办：";
      h.delivery.handleSend();
      const row = h.delivery.sendWithRow.mock.calls[0][0] as Row;
      await apiImSendTextMsg("42", row.bodyText, row.clientMsgId, null, false, "", row.bizType);
    }
    const [tagged, untagged] = request.mock.calls.map(([req]) => JSON.parse(req.data));
    expect(tagged).toMatchObject({ bizType: "Todo", body: { text: "@女娲 新建待办：" } });
    expect(untagged.body).toEqual(tagged.body);
    expect(untagged).not.toHaveProperty("bizType");
  });
});

describe("media send lifecycle", () => {
  it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 单视频、混排只携带发送时已知的有效秒数", async platform => {
    for (const caption of ["", "caption"]) {
      for (const seconds of [8.75, 0, Infinity]) {
        const h = chatHarness(platform);
        h.attachments.stagedImages.value = [media("/cache/video.mp4", "video")];
        h.delivery.dispatchStagedSend(caption);
        h.messages.value[0].videoDuration = seconds;
        await h.delivery.mediaSendChain;
        const duration = seconds === 8.75 ? 8 : undefined;
        if (caption) {
          expect(JSON.parse(h.apiImSendRichTextMsg.mock.calls[0][2])[0].duration).toBe(duration);
        } else {
          expect(h.apiImSendMediaMsg.mock.calls[0][8]).toBe(duration ?? -1);
          expect(h.rememberReceivedChatRecord.mock.calls[0][0].body.duration).toBe(duration);
        }
      }
    }
  });

  it.each(["", "with caption"])("keeps the selected video and its cover across confirmation (%s)", async (caption) => {
    const h = chatHarness();
    const video = media("content://media/external/video/123", "video");
    video.poster = "/tmp/thumb.jpg";
    video.width = 1920;
    video.height = 1080;
    h.attachments.stagedImages.value = [video];
    expect(h.delivery.dispatchStagedSend(caption)).toBe(true);
    expect(h.messages.value[0].videoCoverUrl).toBe(video.poster);
    const aspect = h.messages.value[0].videoAspect;
    expect(aspect).toBe(16 / 9);
    await h.delivery.mediaSendChain;
    const confirmed = h.messages.value[0];
    expect(videoBoxStyle(confirmed.videoAspect, false)).toEqual(videoBoxStyle(aspect, false));
    expect(confirmed.status).toBe(1);
    expect(confirmed.videoUrl).toBe("/api/f/" + encodeURIComponent(video.localPath));
    expect(confirmed.videoLocalSource).toBe("/cache/upload.mp4");
    expect(confirmed.videoCoverUrl).toBe(video.poster);
    expect(confirmed.videoPlayUrl).toBe("");
    expect(h.media.continueSentVideo).toHaveBeenCalledWith("local-1", confirmed);
    const sent = JSON.stringify([h.apiImSendMediaMsg.mock.calls, h.apiImSendRichTextMsg.mock.calls]);
    if (caption) {
      expect(JSON.parse(h.apiImSendRichTextMsg.mock.calls[0][2])[0]).toMatchObject({ width: 1920, height: 1080, videoPreview: "/9j/AAABBBCC/9k=" });
    } else {
      expect(h.apiImSendMediaMsg.mock.calls[0].slice(10)).toEqual([1920, 1080, "/9j/AAABBBCC/9k="]);
      const record = h.rememberReceivedChatRecord.mock.calls[0][0];
      expect(record).toMatchObject({ convId: "42", msgId: "confirmed", seq: 21, senderId: "self",
        body: { url: confirmed.videoUrl, width: 1920, height: 1080, videoPreview: "/9j/AAABBBCC/9k=" } });
      expect(JSON.stringify(record)).not.toMatch(/\/tmp\/thumb|\/cache\/upload|content:\/\//);
    }
    expect(sent).not.toContain(video.poster);
    expect(sent).not.toContain(confirmed.videoLocalSource);
  });

  it.each(["", "with caption"])("uses the poster measured during upload for both sender and recipient (%s)", async caption => {
    const h = chatHarness();
    const video = media("/cache/portrait.mp4", "video");
    video.poster = "/cache/portrait.jpg";
    h.attachments.stagedImages.value = [video];
    // 刚选好就发送，暂存条还没读到宽高。上传时拿到尺寸，JPEG 压缩失败。
    h.prepareVideoPreview.mockResolvedValue({ width: 149, height: 320, jpeg: "" });
    let confirm!: () => void;
    const response = new Promise<{code: string}>(resolve => { confirm = () => resolve({ code: "0" }); });
    h.apiImSendMediaMsg.mockReturnValue(response);
    h.apiImSendRichTextMsg.mockReturnValue(response);
    expect(h.delivery.dispatchStagedSend(caption)).toBe(true);
    const pending = h.messages.value[0];
    expect(pending.videoAspect).toBe(0);
    await flushPromises();
    expect(pending.videoAspect).toBe(149 / 320);
    if (caption) {
      expect(JSON.parse(h.apiImSendRichTextMsg.mock.calls[0][2])[0]).toMatchObject({ width: 149, height: 320 });
    } else {
      expect(h.apiImSendMediaMsg.mock.calls[0].slice(10)).toEqual([149, 320, ""]);
    }
    confirm();
    await h.delivery.mediaSendChain;
    expect(h.messages.value[0]).toMatchObject({ status: 1, videoAspect: 149 / 320, videoCoverUrl: video.poster });
  });

  it.each(["", "with caption"])("preserves the measured aspect on confirmation even after leaving the page (%s)", async caption => {
    const h = chatHarness();
    const video = media("/cache/portrait.mp4", "video");
    video.poster = "/cache/portrait.jpg";
    h.attachments.stagedImages.value = [video];
    h.prepareVideoPreview.mockResolvedValue({ width: 149, height: 320, jpeg: "" });
    h.delivery.dispatchStagedSend(caption);
    h.session.isChatCurrent = () => false;
    await h.delivery.mediaSendChain;
    expect(h.media.backfillVideoCoverAspect).not.toHaveBeenCalled();
    expect(h.messages.value[0]).toMatchObject({ status: 1, videoAspect: 149 / 320 });
  });

  it("continues upload and sends the image after the chat page is unloaded", async () => {
    const h = chatHarness();
    h.session.isChatCurrent = () => false;
    const row = Object.assign(new Row(), {
      clientMsgId: "image-1", msgId: "local-image-1", local: true, status: 0,
      msgType: "image", imageUrl: "/tmp/photo.jpg", localPath: "/tmp/photo.jpg",
    });

    await (h.delivery as any).sendMediaWithRow(row, "/tmp/photo.jpg", "photo.jpg");

    expect(h.uploadSingleFile).toHaveBeenCalledOnce();
    expect(h.apiImSendMediaMsg).toHaveBeenCalledOnce();
    expect((h.delivery as any).chatOutbox.lastPublishMediaSettlement).toBe(true);
  });

  it.each([["vote", "Vote"], ["task", "Task"]])("sends %s with attachments via the shared rich_text flow", async (kind, bizType) => {
    const h = chatHarness();
    h.composer.quickCreateKind.value = kind;
    h.composer.inputText.value = "整理图片";
    h.attachments.stagedImages.value = [media("/tmp/a.jpg", "image")];
    h.delivery.handleSend();
    await h.delivery.mediaSendChain;
    expect(h.apiImSendRichTextMsg.mock.calls[0][7]).toBe(bizType);
  });
});

describe("album video staging", () => {
  it.each(["content://media/external/video/123", "/tmp/IMG_123.MOV", "/cache/视频.mp4"])("stages instead of sending: %s", (path) => {
    const h = chatHarness();
    h.attachments.stagePickedAlbumFiles([path], [true], 9);
    expect(h.attachments.stagedImages.value[0]).toMatchObject({ kind: "video", localPath: path });
    expect(h.delivery.queueMediaRow).not.toHaveBeenCalled();
    expect(h.uploadSingleFile).not.toHaveBeenCalled();
  });
  it("keeps an expired video in failed state and asks for reselection without uploading", () => {
    const h = chatHarness();
    const failed = Object.assign(new Row(), { status: 2, local: true, msgType: "rich_text", outgoingMedia: [media("/expired", "video")] });
    h.delivery.localFileReadable.mockReturnValue(false);
    h.delivery.retrySendRow(failed);
    expect(failed.status).toBe(2);
    expect(h.uni.showToast).toHaveBeenCalledWith({ title: "Mobile.Message.sendFileExpired", icon: "none" });
    expect(h.uploadSingleFile).not.toHaveBeenCalled();
  });
});

describe("media drafts", () => {
  function drafts(storage: Map<string, unknown>) {
    return loadUtsClass("utils/im/chatDrafts.uts", "({getChatDraft,getChatDraftMedia,getChatDraftImages,getChatDraftQuickCreateKind,getChatDraftRevision,setChatDraft,chatDraftHasContent,CHAT_DRAFTS_CHANGED})", {
      ChatStagedMedia, readStagedMedia, serializeStagedMedia, UTSJSONObject: class {},
      getAuthSessionIdentity: () => "|",
      uni: { getStorageSync: (key: string) => storage.get(key) ?? "", setStorageSync: (key: string, value: unknown) => storage.set(key, value) },
    });
  }
  it("restores the vote label and text in a new composer and keeps the text after label removal", async () => {
    const storage = new Map<string, unknown>();
    const focus = vi.fn();
    function composerFor(convId: string) {
      const Composer = loadUtsClass("pages/message/components/chat-view-runtime/chat-composer.uts", "ChatComposer", {
        ...drafts(storage),
        ref: (value: unknown) => ({ value }),
        computed: (read: () => unknown) => ({ get value() { return read(); } }),
        nextTick: (callback: () => void) => callback(),
        buildImQuickCreateDraft, ImQuickCreateRange, findImCreationEntry,
        readCachedTenantConfig: () => null,
        readDefaultIMAgentId: () => 0,
        readDefaultIMAgentUserId: () => "",
        readCloudAssistantInfo: () => ({ id: 22, uid: "assistant-1", name: "小云" }),
        readQuickCreateAgent: () => ({ id: 22, uid: "assistant-1", name: "小云", fromDefaultConfig: false }),
        apiImCreateAgentConversation: async () => ({ code: "0000", data: { convId, convType: 1, peerName: "小云", peerUserId: "3001" } }),
        SUCCESS_CODE: "0000", apiResCode: (res: any) => res.code, apiResData: (res: any) => res.data,
        readString: (obj: any, key: string) => obj[key] != null ? String(obj[key]) : "",
        uni: { $emit: vi.fn(), hideKeyboard: vi.fn() },
        t: (key: string) => key,
      }, "H5");
      const composer = new Composer({
        session: {
          convId: { value: convId }, convType: { value: 1 }, isGroupLike: { value: false },
          convDisbanded: { value: false }, isChatActive: () => true,
        },
        attachments: { stagedImages: { value: [] } },
        keyboard: { focusChatInput: focus },
      });
      composer.setPanel = vi.fn();
      composer.syncComposerFromDraft();
      return composer;
    }
    const original = composerFor("vote-conversation");
    original.panelMode.value = "plus";
    await original.applyImQuickCreate("vote", "发起周会时间投票", true);
    original.flushChatDraft();

    const reopened = composerFor("vote-conversation");
    expect(reopened.quickCreateLabel.value).toBe("Mobile.ImCreate.vote");
    expect(reopened.inputText.value).toBe("发起周会时间投票");
    expect(composerFor("other").quickCreateLabel.value).toBe("");
    expect(focus).toHaveBeenCalledOnce();

    reopened.clearQuickCreate();
    reopened.flushChatDraft();
    const afterRemoval = composerFor("vote-conversation");
    expect(afterRemoval.quickCreateLabel.value).toBe("");
    expect(afterRemoval.inputText.value).toBe("发起周会时间投票");
  });
  it("restores the quick-create kind from an existing task draft", () => {
    const storage = new Map<string, unknown>([["IM_CHAT_DRAFTS", JSON.stringify({ s: "|", items: [{ id: "task", t: "汇总", kind: "task" }] })]]);
    expect(drafts(storage).getChatDraftQuickCreateKind("task")).toBe("task");
  });
  it("restores old image drafts and preserves video types across a module reload", () => {
    const storage = new Map<string, unknown>([["IM_CHAT_DRAFTS", JSON.stringify({ s: "|", items: [{ id: "legacy", t: "", imgs: ["old.jpg"] }] })]]);
    const d = drafts(storage);
    expect(d.getChatDraftMedia("legacy")[0].kind).toBe("image");
    d.setChatDraft("new", "", [], [media("content://video/123", "video"), media("/tmp/a.jpg")]);
    const restored = drafts(storage);
    expect(restored.getChatDraftMedia("new").map((m: ChatStagedMedia) => m.kind)).toEqual(["video", "image"]);
    expect(restored.getChatDraftImages("new")).toEqual(["/tmp/a.jpg"]);
    expect(restored.chatDraftHasContent("new")).toBe(true);
    restored.setChatDraft("new", "");
    expect(drafts(storage).chatDraftHasContent("new")).toBe(false);
  });
  it("retains video-only drafts and returns independent media objects", () => {
    const d = drafts(new Map());
    d.setChatDraft("c", "", [], [media("/cache/123", "video")]);
    d.getChatDraftMedia("c")[0].kind = "image";
    expect(d.getChatDraftMedia("c")[0].kind).toBe("video");
    expect(d.chatDraftHasContent("c")).toBe(true);
    expect(d.getChatDraftImages("c")).toEqual([]);
  });
});

it("sends measured video dimensions with the small preview, keeping other message types unchanged", async () => {
  const send = loadUtsClass("servers/im.uts", "apiImSendMediaMsg", {
    uni: { getStorageSync: () => "test-device" }, getStableDeviceBaseId: () => "test-device",
    request: ({ data }: { data: string }) => JSON.parse(data).body,
  }, "APP-ANDROID");
  const jpeg = "/9j/AAABBBCC/9k=";
  const body = (kind: string, value: string) =>
    send("123", kind, "/asset", 'a"b', 3200, kind + "/mp4", "local", "", -1, "", 540, 960, value);
  expect(await body("video", jpeg)).toMatchObject({ fileName: 'a"b', width: 540, height: 960, videoPreview: jpeg });
  expect(await body("video", jpeg.repeat(513))).not.toHaveProperty("videoPreview");
  expect(await body("image", jpeg)).not.toHaveProperty("videoPreview");
});
