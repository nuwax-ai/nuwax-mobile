import { describe, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";

const ref = <T>(value: T) => ({ value });

function setup(platform: string) {
  let stamp = "account-a";
  const downloadFile = vi.fn();
  const progress = vi.fn();
  const address = vi.fn(async (_key: string, _url: string, _conv: string, cover: boolean) =>
    "http://127.0.0.1:43210/token/" + (cover ? "cover" : "play") + "/1");
  const play = vi.fn();
  const lookup = vi.fn(async () => "");
  const resolve = vi.fn((_url, _kind, _conv, fetch) => fetch());
  const sign = vi.fn(async (url: string, _forDownload?: boolean) => `https://example.com${url}?ak=stream`);
  const Media = loadUtsClass("pages/message/components/chat-view-runtime/chat-media.uts", "ChatMedia", {
    ref, ChatAudioPlayback: class {}, ChatThumbnailCache: class {}, IMAGE_CHAT_WIDTH: 448, IMAGE_AVATAR_WIDTH: 192,
    chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    uni: { downloadFile, getElementById: () => ({ play, pause: vi.fn() }) },
    ChatVideoRangeServer: class { address = address; close() {} },
    lookupLocalMediaFile: lookup, resolveLocalMediaFile: resolve,
    localMediaResourceKey: (url: string) => url.startsWith("/api/f/s3/") ? url : "",
    getApiBaseUrl: () => "https://example.com", getImSessionStamp: () => stamp,
    resolveAuthProtectedFileFetchUrl: (url: string) => url.startsWith("https://") ? url : `https://example.com${url}`,
    buildAuthProtectedFileHeaders: () => ({ Authorization: "Bearer secret" }), isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    fetchAuthProtectedFileAkUrl: sign,
    isChatVideoPlaying: () => false, isVoipAudioOccupied: () => false, setChatVideoPlaying: vi.fn(), updateChatVideoProgress: progress,
  }, platform);
  const media = new Media({
    session: { convId: ref("conv"), isChatCurrent: () => true },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false },
    messageActions: { multiGuard: () => false },
    timeline: { historyDiagnostics: { listInstance: "test" } },
  });
  media.stopChatAudio = vi.fn();
  const row = Object.assign(new ImMsgRow(), { msgId: "v", videoUrl: "/api/f/s3/v.mp4", videoPlayUrl: "stream", videoSize: 1024 });
  Object.assign(media.view.timeline, { messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]), setChatVideoPinned: vi.fn() });
  return { media, row, lookup, resolve, sign, downloadFile, address, play, progress, switchAccount: () => { stamp = "account-b"; } };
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

it("shows video loading only when preparation actually requests a remote source", async () => {
  const s = setup("APP-ANDROID");
  s.media.scheduleChatMediaRefresh = vi.fn();
  let finishLookup!: (path: string) => void;
  s.lookup.mockImplementationOnce(() => new Promise(resolve => { finishLookup = resolve; }));
  const fromDisk = s.media.preloadChatVideoRow(s.row.msgId, s.row.videoUrl);
  expect(s.media.videoLoadingId.value).toBe("");
  finishLookup("/cache/movie.mp4");
  await fromDisk;
  expect(s.row.videoPlayUrl).toBe("/cache/movie.mp4");
  expect(s.media.videoLoadingId.value).toBe("");
  expect(s.address).not.toHaveBeenCalled();

  await s.media.preloadChatVideoRow(s.row.msgId, s.row.videoUrl);
  expect(s.row.videoPlayUrl).toContain("/play/");
  expect(s.media.videoLoadingId.value).toBe("");
  expect(s.sign).not.toHaveBeenCalled();

  s.address.mockResolvedValueOnce("");
  const remote = "/api/f/s3/other.mp4";
  const finishSigning: Array<(path: string) => void> = [];
  s.sign.mockImplementationOnce(() => new Promise(resolve => { finishSigning.push(resolve); }));
  s.row.videoUrl = remote;
  const fromNetwork = s.media.preloadChatVideoRow(s.row.msgId, remote);
  await vi.waitFor(() => expect(s.media.videoLoadingId.value).toBe(s.row.msgId));
  finishSigning[0]("https://example.com/other.mp4?ak=stream");
  await fromNetwork;
  expect(s.media.videoLoadingId.value).toBe("");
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
    .toContain("/cover/1");
  expect(s.downloadFile).not.toHaveBeenCalled();
  expect(s.sign).not.toHaveBeenCalled();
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

describe.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("video cache on %s", (platform) => {
  it("uses the range source on tap, and reuses a legacy complete file", async () => {
    const s = setup(platform);
    expect(await s.media.resolveChatVideo(s.row.videoUrl, null)).toContain("/play/1");
    s.lookup.mockResolvedValue("/local/video.mp4");
    expect(await s.media.resolveChatVideo(s.row.videoUrl, null)).toBe("/local/video.mp4");
    s.media.handleVideoMsgTap(s.row);
    s.media.handleVideoPlaying(s.row.msgId);
    expect(s.play).toHaveBeenCalledOnce();
    expect(s.sign).not.toHaveBeenCalled();
    expect(s.downloadFile).not.toHaveBeenCalled();
  });

  it("keeps the cover until play and resets stale time only for a new player", async () => {
    const s = setup(platform);
    s.row.videoCoverUrl = "/local/frame.jpg";
    s.row.videoPlayUrl = "";
    s.media.scheduleChatMediaRefresh = vi.fn();
    await s.media.preloadChatVideoRow(s.row.msgId, s.row.videoUrl);
    expect(s.row.videoStarting).toBe(true);
    expect(s.row.videoCoverUrl).toBe("/local/frame.jpg");
    const key = "chatVideoPlayer-v";
    expect(s.progress).toHaveBeenLastCalledWith(key, 0, 0);
    s.media.handleVideoPlaying(s.row.msgId);
    expect(s.row.videoStarting).toBe(false);
    s.media.handleVideoTimeUpdate(s.row.msgId, { detail: { currentTime: 2.1, duration: 8 } });
    s.media.handleVideoPaused(s.row.msgId);
    expect(s.row.videoStarting).toBe(false);
    s.media.handleVideoMsgTap(s.row);
    s.media.handleVideoPlaying(s.row.msgId);
    expect(s.progress).toHaveBeenLastCalledWith(key, 2.1, 8);
    s.row.videoPlayUrl = "";
    await s.media.preloadChatVideoRow(s.row.msgId, s.row.videoUrl);
    expect(s.progress).toHaveBeenLastCalledWith(key, 0, 0);
  });

  it("prepares only covers until a user requests playback", async () => {
    const s = setup(platform);
    s.media.refreshVideoCovers = vi.fn();
    await s.media.preloadChatVideos();
    expect(s.media.refreshVideoCovers).toHaveBeenCalledOnce();
    expect(s.address).not.toHaveBeenCalled();
    expect(s.downloadFile).not.toHaveBeenCalled();
  });
});
