import { describe, expect, it, vi } from "vitest";
import { ImMsgAtt, ImMsgRow as Row } from "../../pages/message/components/chat-view-model/message-types.uts";
import { failedPayloadToRow, failedRowToPayload } from "../../pages/message/components/chat-view-model/outbox.uts";
import type { UploadResult } from "../../utils/fileUploader.uts";
import { ChatStagedMedia, readStagedMedia, serializeStagedMedia, stagedMediaMime, stagedMediaName } from "../../utils/im/chatStagedMedia.uts";
import { classifyKind, extOf, urlExtOf } from "../../utils/imChatAttachments.uts";
import { loadUtsClass } from "./runtimeHarness";

function media(path: string, kind = "image") {
  const item = new ChatStagedMedia();
  item.localPath = path;
  item.kind = kind;
  return item;
}

function chatHarness() {
  let id = 0;
  const ref = <T>(value: T) => ({ value });
  const uni = { showToast: vi.fn(), navigateTo: vi.fn(), previewImage: vi.fn() };
  const messages = ref<Row[]>([]);
  const media = {
    stopChatAudio: vi.fn(), pauseChatVideos: vi.fn(), chatMediaOrigins: new Map(),
    resolveRowMedia() {}, resolveSentAttRemote: vi.fn(), preloadChatVideos() {},
    localSendPreviewOf: (path: string) => path,
  };
  const view = {
    composer: {
      inputText: ref(""), quoteTarget: ref(null), resetQuoteMentionSnapshot() {},
      applyActiveMarks: (text: string) => text, scanMentions: () => ({ ids: [], all: false }), applyQuoteToRow() {},
    },
    gestures: { pageTapSwallowed: () => false },
    // 发送成功后的资料库授权会读这几个会话字段（取值随意，断言里原样核对）。
    session: {
      convId: ref("42"), convType: ref(2), convSpaceId: ref("7"), peerUserIdFromDetail: ref("peer-1"),
      isAgentPeerConversation: () => false, isSystemConvLike: ref(false),
      convDisbanded: ref(false), isChatCurrent: () => true,
    },
    timeline: { messages, maxSeq: () => 20, scrollToBottom() {} },
    presentation: { applyRichToRow() {} },
    realtime: { reportReadIfNeeded() {}, refreshReadStatus() {} },
    media, attachments: null as any,
  };
  const api = {
    uploadSingleFile: vi.fn(async (path: string, _id: string, _progress: unknown, name: string): Promise<UploadResult> => ({
      success: true, file: { url: `/api/f/${encodeURIComponent(path)}`, name, type: "application/octet-stream", size: 123 },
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
    { ...shared, tCount: shared.t, computed: (read: () => unknown) => ({ get value() { return read(); } }) },
    "APP-ANDROID",
  );
  const Delivery = loadUtsClass(
    "pages/message/components/chat-view-runtime/chat-delivery.uts", "ChatDelivery",
    {
      ...shared, ...api, ImMsgRow: Row, ImMsgAtt, classifyKind, extOf, urlExtOf, stagedMediaName, stagedMediaMime,
      SUCCESS_CODE: "0", apiResCode: (res: { code: string }) => res.code,
      apiResData: () => null, apiResMessage: () => "",
      buildConfirmedRow: (_data: unknown, row: Row) => ({ ...row, outgoingMedia: [], status: 1 }),
      ChatOutbox: class {
        journalOutgoingRow() {}
        markRowFailed() { messages.value[0].status = 2; }
        replaceByClientMsgId(row: Row) { messages.value = [row]; }
        findRowByClientMsgId() { return messages.value[0]; }
      },
    }, "APP-ANDROID",
  );
  const attachments = new Attachments(view);
  view.attachments = attachments;
  const delivery = new Delivery(view);
  delivery.queueMediaRow = vi.fn();
  delivery.localFileReadable = vi.fn(() => true);
  delivery.sendWithRow = vi.fn();
  return { attachments, delivery, messages, uni, media, ...api };
}

describe("album video staging", () => {
  it.each(["content://media/external/video/123", "/tmp/IMG_123.MOV", "/cache/视频.mp4"])("stages instead of sending: %s", (path) => {
    const h = chatHarness();
    h.attachments.stagePickedAlbumFiles([path], [true], 9);
    expect(h.attachments.stagedImages.value[0]).toMatchObject({ kind: "video", localPath: path });
    expect(h.delivery.queueMediaRow).not.toHaveBeenCalled();
    expect(h.uploadSingleFile).not.toHaveBeenCalled();
  });
  it("shares the nine item limit across image and video, preserving posters", () => {
    const h = chatHarness();
    h.attachments.stagedImages.value = Array.from({ length: 8 }, () => media("old.jpg"));
    h.attachments.stagePickedAlbumFiles(["a.mp4", "b.jpg"], [true, false], 1, ["cover.jpg", ""]);
    expect(h.attachments.stagedImages.value).toHaveLength(9);
    expect(h.attachments.stagedImages.value[8].poster).toBe("cover.jpg");
    expect(h.uni.showToast).toHaveBeenCalledOnce();
  });
  it("keeps videos out of the image viewer and preserves video URI through routing", () => {
    const h = chatHarness();
    const path = "content://media/视频?id=1&name=100%25";
    h.attachments.stagedImages.value = [media("a.jpg"), media(path, "video"), media("b.jpg")];
    h.attachments.handleStagedImageTap("b.jpg");
    expect(h.uni.previewImage).toHaveBeenCalledWith({ urls: ["a.jpg", "b.jpg"], current: "b.jpg" });
    h.attachments.handleStagedImageTap(path);
    const url = h.uni.navigateTo.mock.calls[0][0].url;
    expect(decodeURIComponent(url.split("?src=")[1])).toBe(path);
    expect(h.media.stopChatAudio).toHaveBeenCalledOnce();
    expect(h.media.pauseChatVideos).toHaveBeenCalledOnce();
    expect(h.uploadSingleFile).not.toHaveBeenCalled();
  });
  it("sends a lone video through the existing media queue only after send", () => {
    const h = chatHarness();
    h.attachments.stagedImages.value = [media("content://video/123", "video")];
    expect(h.delivery.dispatchStagedSend("")).toBe(true);
    expect(h.delivery.queueMediaRow).toHaveBeenCalledWith("content://video/123", "123.mp4", false, true);
    expect(h.attachments.stagedImages.value).toEqual([]);
  });
  it("uploads mixed media in order and sends one message with text and correct kinds", async () => {
    const h = chatHarness();
    h.attachments.stagedImages.value = [media("v.mov", "video"), media("a.png"), media("b.jpg")];
    expect(h.delivery.dispatchStagedSend("一起发送")).toBe(true);
    expect(h.messages.value[0].videoPlayUrl).toBe("v.mov");
    expect(h.messages.value[0].imageAtts).toHaveLength(2);
    await h.delivery.mediaSendChain;
    const call = h.apiImSendRichTextMsg.mock.calls[0];
    expect(call[1]).toBe("一起发送");
    expect(JSON.parse(call[2]).map((a: any) => [a.kind, a.mime])).toEqual([
      ["video", "video/quicktime"], ["image", "image/png"], ["image", "image/jpeg"],
    ]);
    expect(h.apiImSendRichTextMsg).toHaveBeenCalledOnce();
    // 视频排在前面时，远端图片回填仍使用图片数组的下标。
    expect(h.media.resolveSentAttRemote.mock.calls.map((call: any[]) => call[1])).toEqual([0, 1]);
    expect(h.messages.value[0].videoUrl).toContain("/api/f/");
    expect(h.messages.value[0].imageAtts).toHaveLength(2);
    expect(h.attachments.stagedImages.value).toEqual([]);
    // 发送成功后不该掉进失败分支：沙箱缺发送链路新依赖时会在这里露出 sendFailed toast。
    expect(h.uni.showToast).not.toHaveBeenCalledWith({ title: "Mobile.Message.sendFailed", icon: "none" });
  });
  it("preserves single video kind when the upload service cannot identify its MIME", async () => {
    const h = chatHarness();
    const row = Object.assign(new Row(), { clientMsgId: "c", msgType: "file", videoUrl: "/tmp/123", videoFileName: "clip.mov" });
    h.messages.value = [row];
    await h.delivery.sendMediaWithRow(row, "/tmp/123", "clip.mov");
    const call = h.apiImSendMediaMsg.mock.calls[0];
    expect(call[1]).toBe("video");
    expect(call[5]).toBe("video/quicktime");
    expect(h.messages.value[0].msgType).toBe("video");
  });
  it("retries a failed video with text as rich media, preserving local metadata", async () => {
    const h = chatHarness();
    h.uploadSingleFile.mockResolvedValueOnce({ success: false, error: "offline" });
    h.attachments.stagedImages.value = [media("/cache/no-extension", "video")];
    h.delivery.dispatchStagedSend("video caption");
    await h.delivery.mediaSendChain;
    let failed = h.messages.value[0];
    expect(failed.status).toBe(2);
    // 模拟持久化再恢复发件箱。
    failed = failedPayloadToRow(JSON.parse(JSON.stringify(failedRowToPayload(failed))), [])!;
    h.messages.value = [failed];
    h.delivery.retrySendRow(failed);
    await h.delivery.mediaSendChain;
    expect(JSON.parse(h.apiImSendRichTextMsg.mock.calls[0][2])[0].kind).toBe("video");
    expect(h.delivery.sendWithRow).not.toHaveBeenCalled();
    // 授权是发送成功后的副作用：首发失败那次不授，重发成功后带正文和会话上下文调一次。
    expect(h.grantRepoDocAccessAfterSend.mock.calls).toEqual([["video caption", "42", 2, "7", "peer-1", false, false]]);
    expect(h.messages.value[0].status).toBe(1);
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
    return loadUtsClass("utils/im/chatDrafts.uts", "({getChatDraftMedia,getChatDraftImages,setChatDraft,chatDraftHasContent})", {
      ACCESS_TOKEN: "token", ACCESS_TOKEN_ORIGIN: "origin", ChatStagedMedia, readStagedMedia, serializeStagedMedia,
      readStorageString: (key: string) => `${storage.get(key) ?? ""}`, UTSJSONObject: class {},
      uni: { getStorageSync: (key: string) => storage.get(key) ?? "", setStorageSync: (key: string, value: unknown) => storage.set(key, value) },
    });
  }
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
