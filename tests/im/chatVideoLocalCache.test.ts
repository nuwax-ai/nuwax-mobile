import { describe, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";

const ref = <T>(value: T) => ({ value });

function setup(platform: string) {
  let stamp = "account-a";
  let progress: (value: any) => void = () => {};
  let callbacks: any;
  const abort = vi.fn();
  const downloadFile = vi.fn((options) => {
    callbacks = options;
    return { abort, onProgressUpdate: (fn: typeof progress) => { progress = fn; } };
  });
  const play = vi.fn();
  const lookup = vi.fn(async () => "");
  const resolve = vi.fn((_url, _kind, _conv, fetch) => fetch());
  const sign = vi.fn(async (url: string, _forDownload?: boolean) => `https://example.com${url}?ak=stream`);
  const Media = loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", {
    ref, ChatAudioPlayback: class {}, ChatThumbnailCache: class {}, IMAGE_CHAT_WIDTH: 448, IMAGE_AVATAR_WIDTH: 192,
    chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    uni: { downloadFile, getElementById: () => ({ play, pause: vi.fn() }) },
    lookupLocalMediaFile: lookup, resolveLocalMediaFile: resolve,
    localMediaResourceKey: (url: string) => url.startsWith("/api/f/s3/") ? url : "",
    getApiBaseUrl: () => "https://example.com", getImSessionStamp: () => stamp,
    resolveAuthProtectedFileFetchUrl: (url: string) => url.startsWith("https://") ? url : `https://example.com${url}`,
    buildAuthProtectedFileHeaders: () => ({ Authorization: "Bearer secret" }), isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    fetchAuthProtectedFileAkUrl: sign,
    isChatVideoPlaying: () => false, isVoipAudioOccupied: () => false, setChatVideoPlaying: vi.fn(),
  }, platform);
  const media = new Media({
    session: { convId: ref("conv"), isChatCurrent: () => true },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false },
    messageActions: { multiGuard: () => false },
    timeline: { historyDiagnostics: { listInstance: "test" } },
  });
  media.stopChatAudio = vi.fn();
  const row = { msgId: "v", videoUrl: "/api/f/s3/v.mp4", videoPlayUrl: "stream", videoSize: 1024, status: 0, local: false };
  return { media, row, lookup, resolve, sign, downloadFile, abort, play, progress: (v: any) => progress(v),
    finish: (path = "/tmp/video") => { callbacks.success({ statusCode: 200, tempFilePath: path }); callbacks.complete(); },
    switchAccount: () => { stamp = "account-b"; } };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("prepares multiple visible covers serially during pressure on %s", async (platform) => {
  const rows = ["one", "two"].map((id) => Object.assign(new ImMsgRow(), { msgId: id, videoUrl: `/api/f/s3/${id}.mp4` }));
  const pending: Array<(path: string) => void> = [];
  const build = vi.fn((_source: string, callback: (path: string) => void) => { pending.push(callback); });
  const Media = loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", {
    ref, ChatAudioPlayback: class {}, ChatThumbnailCache: class {}, IMAGE_CHAT_WIDTH: 448, IMAGE_AVATAR_WIDTH: 192,
    chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    getImSessionStamp: () => "session", getApiBaseUrl: () => "https://example.com",
    lookupLocalMediaFile: async () => "/cache/video.mp4", resolveLocalMediaFile: async (_url: string, _kind: string, _conv: string, fetch: () => Promise<string>) => await fetch(),
    buildVideoCover: build, deleteVideoCover: vi.fn(), isAuthProtectedFileUrl: () => true,
  }, platform);
  const media = new Media({ session: { convId: ref("g"), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { messages: ref(rows), chatRenderWindow: ref({ start: 0, end: 2 }), chatScrolling: ref(false),
      chatRenderProtected: ref(true), historyDiagnostics: { listInstance: "test" } } });
  media.scheduleChatMediaRefresh = vi.fn();
  media.refreshVideoCovers();
  await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(1));
  pending.shift()!("/tmp/cover-two.jpg");
  await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(2));
  expect(rows[1].videoCoverUrl).toBe("/tmp/cover-two.jpg");
  pending.shift()!("/tmp/cover-one.jpg");
  await vi.waitFor(() => expect(rows[0].videoCoverUrl).toBe("/tmp/cover-one.jpg"));
  expect(build).toHaveBeenCalledTimes(2);
  rows[0].videoCoverUrl = "";
  media.refreshVideoCovers();
  expect(rows[0].videoCoverUrl).toBe("/tmp/cover-one.jpg");
  expect(build).toHaveBeenCalledTimes(2);
});

it("discards a cover completed after chat release", async () => {
  const row = Object.assign(new ImMsgRow(), { msgId: "old", videoUrl: "/api/f/s3/old.mp4" });
  let finish!: (path: string) => void;
  const remove = vi.fn();
  const Media = loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", {
    ref, ChatAudioPlayback: class {}, IMAGE_CHAT_WIDTH: 448, IMAGE_AVATAR_WIDTH: 192,
    chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    getImSessionStamp: () => "session", getApiBaseUrl: () => "https://example.com",
    lookupLocalMediaFile: async () => "/cache/video.mp4", resolveLocalMediaFile: async (_url: string, _kind: string, _conv: string, fetch: () => Promise<string>) => await fetch(),
    buildVideoCover: (_source: string, callback: (path: string) => void) => { finish = callback; },
    deleteVideoCover: remove, releaseDisplayImageUrl: vi.fn(), isAuthProtectedFileUrl: () => true,
  }, "APP-ANDROID");
  const media = new Media({ session: { convId: ref("g"), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { messages: ref([row]), chatRenderWindow: ref({ start: 0, end: 1 }), chatScrolling: ref(false),
      historyDiagnostics: { listInstance: "test" } } });
  media.scheduleChatMediaRefresh = vi.fn();
  media.refreshVideoCovers();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  media.releaseChatVideos();
  finish("/tmp/old-cover.jpg");
  await vi.waitFor(() => expect(remove).toHaveBeenCalledWith("/tmp/old-cover.jpg"));
  expect(row.videoCoverUrl).toBe("");
});

it("does not download a remote Harmony video solely to obtain its cover", async () => {
  const s = setup("APP-HARMONY");
  s.media.view.session.isChatActive = () => true;
  expect(await s.media.resolveVideoCoverSource("/api/f/s3/unwatched.mp4"))
    .toBe("https://example.com/api/f/s3/unwatched.mp4?ak=stream");
  expect(s.downloadFile).not.toHaveBeenCalled();
  expect(s.sign).toHaveBeenCalledOnce();
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("does not strip an unknown protected URL query when preparing a cover on %s", async (platform) => {
  const s = setup(platform);
  s.media.view.session.isChatActive = () => true;
  // The shared cache identity rejects unknown queries, even for our own host.
  s.media.resolveChatVideo = vi.fn();
  s.media.view.session.isChatCurrent = () => true;
  s.lookup.mockResolvedValue("");
  const Media = loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", {
    ref, ChatAudioPlayback: class {}, ChatThumbnailCache: class {}, IMAGE_CHAT_WIDTH: 448, IMAGE_AVATAR_WIDTH: 192,
    chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {}, lookupLocalMediaFile: s.lookup,
    isAuthProtectedFileUrl: () => true, localMediaResourceKey: () => "", getApiBaseUrl: () => "https://example.com",
  }, platform);
  const media = new Media({ session: { convId: ref("g") }, timeline: { historyDiagnostics: { listInstance: "test" } } });
  media.resolveChatVideo = s.media.resolveChatVideo;
  expect(await media.resolveVideoCoverSource("/api/f/s3/video.mp4?sk=unknown")).toBe("");
  expect(media.resolveChatVideo).not.toHaveBeenCalled();
});

it("previews one visible Android history video and replaces it after leaving the window", async () => {
  const s = setup("APP-ANDROID");
  const first = { ...s.row, msgId: "one", videoPlayUrl: "", videoAutoAttempted: false };
  const second = { ...s.row, msgId: "two", videoUrl: "/api/f/s3/other.mp4", videoPlayUrl: "", videoAutoAttempted: false };
  const range = ref({ start: 0, end: 1 });
  s.media.view.session.isChatActive = () => true;
  Object.assign(s.media.view.timeline, {
    messages: ref([first, second]), chatRowIndices: new Map([["one", 0], ["two", 1]]),
    chatRenderWindow: range, chatScrolling: ref(false), chatRenderProtected: ref(false),
    chatRowBindingOf: (row: typeof first) => row === (range.value.start === 0 ? first : second) ? 1 : 0,
    isInitialChatWindow: () => false,
  });
  s.media.scheduleChatMediaRefresh = vi.fn();
  await s.media.preloadChatVideos();
  expect(first.videoPlayUrl).toContain("?ak=stream");
  expect(second.videoPlayUrl).toBe("");
  range.value = { start: 1, end: 2 };
  s.media.releaseChatWindowRow(first);
  expect(first.videoPlayUrl).toBe("");
  await s.media.preloadChatVideos();
  expect(second.videoPlayUrl).toContain("?ak=stream");
  range.value = { start: 0, end: 1 };
  s.media.releaseChatWindowRow(second);
  await s.media.preloadChatVideos();
  expect(first.videoPlayUrl).toContain("?ak=stream");
});

it("abandons an Android preview that finishes after its row leaves and resumes the queue", async () => {
  const s = setup("APP-ANDROID");
  const row = { ...s.row, msgId: "old", videoPlayUrl: "", videoAutoAttempted: false };
  const range = ref({ start: 0, end: 1 });
  s.media.view.session.isChatActive = () => true;
  Object.assign(s.media.view.timeline, {
    messages: ref([row]), chatRowIndices: new Map([["old", 0]]), chatRenderWindow: range,
    chatScrolling: ref(false), chatRenderProtected: ref(false), chatRowBindingOf: () => range.value.start === 0 ? 1 : 0,
    isInitialChatWindow: () => false,
  });
  let finish!: (value: string) => void;
  s.media.resolveChatVideo = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  s.media.scheduleChatMediaRefresh = vi.fn();
  s.media.refreshChatWindowMedia = vi.fn();
  const pending = s.media.preloadChatVideos();
  range.value = { start: 1, end: 1 };
  s.media.releaseChatWindowRow(row);
  finish("/tmp/video.mp4");
  await pending;
  expect(row.videoPlayUrl).toBe("");
  expect(row.videoAutoAttempted).toBe(false);
  expect(s.media.refreshChatWindowMedia).toHaveBeenCalledOnce();
});

describe.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("video cache on %s", (platform) => {
  it("caches when playback starts through native controls", async () => {
    const s = setup(platform);
    s.media.view.timeline.chatRowIndices = new Map([[s.row.msgId, 0]]);
    s.media.view.timeline.messages = ref([s.row]);
    s.media.view.timeline.setChatVideoPinned = vi.fn();
    s.media.handleVideoPlaying(s.row.msgId);
    await vi.waitFor(() => expect(s.downloadFile).toHaveBeenCalledOnce());
    s.finish();
    await vi.waitFor(() => expect(s.media.chatVideoCacheBusy).toBe(false));
  });

  it("streams on a miss and uses a completed local file on the next resolution", async () => {
    const s = setup(platform);
    expect(await s.media.resolveChatVideo(s.row.videoUrl, null)).toBe(`https://example.com${s.row.videoUrl}?ak=stream`);
    expect(s.downloadFile).not.toHaveBeenCalled();
    s.lookup.mockResolvedValue("/local/video.mp4");
    expect(await s.media.resolveChatVideo(s.row.videoUrl, null)).toBe("/local/video.mp4");
  });

  it("starts one bounded background download only after the user starts playback", async () => {
    const s = setup(platform);
    s.media.handleVideoMsgTap(s.row);
    s.media.handleVideoMsgTap({ ...s.row, videoUrl: "/api/f/s3/other.mp4" });
    expect(s.play).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(s.downloadFile).toHaveBeenCalledTimes(1));
    expect(s.sign).toHaveBeenCalledWith(s.row.videoUrl, true);
    expect(s.sign.mock.invocationCallOrder[0]).toBeLessThan(s.downloadFile.mock.invocationCallOrder[0]);
    expect(s.downloadFile.mock.calls[0][0]).toMatchObject({ url: `https://example.com${s.row.videoUrl}?ak=stream`, header: {} });
    expect(s.downloadFile.mock.calls[0][0].header).toEqual({});
    expect(s.resolve).toHaveBeenCalledWith(s.row.videoUrl, "video", "conv", expect.any(Function));
    s.finish();
    await vi.waitFor(() => expect(s.downloadFile).toHaveBeenCalledTimes(2));
    s.finish("/tmp/second-video");
    await vi.waitFor(() => expect(s.media.chatVideoCacheBusy).toBe(false));
  });

  it.each([0, 64 * 1024 * 1024 + 1])("caches a user-played video with size %i", async (size) => {
    const s = setup(platform);
    s.media.handleVideoMsgTap({ ...s.row, videoSize: size });
    await vi.waitFor(() => expect(s.downloadFile).toHaveBeenCalledTimes(1));
    s.progress({ totalBytesWritten: 64 * 1024 * 1024 + 1, totalBytesExpectedToWrite: 0 });
    expect(s.abort).not.toHaveBeenCalled();
    s.finish();
    await vi.waitFor(() => expect(s.media.chatVideoCacheBusy).toBe(false));
  });

  it("aborts a growing download on account change", async () => {
    const s = setup(platform);
    s.media.handleVideoMsgTap({ ...s.row, videoSize: 64 * 1024 * 1024 + 1 });
    await vi.waitFor(() => expect(s.downloadFile).toHaveBeenCalledTimes(1));
    s.progress({ totalBytesWritten: 64 * 1024 * 1024 + 1, totalBytesExpectedToWrite: 0 });
    expect(s.abort).not.toHaveBeenCalled();
    s.switchAccount();
    s.progress({ totalBytesWritten: 1, totalBytesExpectedToWrite: 1024 });
    expect(s.abort).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(s.media.chatVideoCacheBusy).toBe(false));
  });

  it("aborts in-flight work on page release even without native completion", async () => {
    const s = setup(platform);
    s.media.handleVideoMsgTap(s.row);
    await vi.waitFor(() => expect(s.downloadFile).toHaveBeenCalledTimes(1));
    s.media.releaseChatVideos();
    expect(s.abort).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(s.media.chatVideoCacheBusy).toBe(false));
  });

  it.each(["logout", "release"])("does not start a download after %s during signing", async (event) => {
    const s = setup(platform);
    let finishSigning!: (url: string) => void;
    s.sign.mockImplementationOnce(() => new Promise<string>((resolve) => { finishSigning = resolve; }));
    s.media.handleVideoMsgTap(s.row);
    expect(s.sign).toHaveBeenCalledTimes(1);
    if (event === "logout") s.switchAccount();
    else s.media.releaseChatVideos();
    finishSigning("https://example.com/signed?ak=test");
    await Promise.resolve();
    await Promise.resolve();
    expect(s.downloadFile).not.toHaveBeenCalled();
  });

  it("does not fall back to a bearer download when signing fails", async () => {
    const s = setup(platform);
    s.sign.mockRejectedValueOnce(new Error("signing failed"));
    s.media.handleVideoMsgTap(s.row);
    await vi.waitFor(() => expect(s.media.chatVideoCacheBusy).toBe(false));
    expect(s.downloadFile).not.toHaveBeenCalled();
  });

  it("times out a download that never reports progress or completion", async () => {
    vi.useFakeTimers();
    try {
      const s = setup(platform);
      s.media.handleVideoMsgTap(s.row);
      await vi.advanceTimersByTimeAsync(120000);
      expect(s.abort).toHaveBeenCalledTimes(1);
      expect(s.media.chatVideoCacheBusy).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
