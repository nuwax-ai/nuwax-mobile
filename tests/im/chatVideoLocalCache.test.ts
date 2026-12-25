import { describe, expect, it, vi } from "vitest";
import { loadVideoCovers, loadVideoMedia } from "./videoMediaHarness";
import { loadUtsClass } from "./runtimeHarness";
// Vitest 默认剥离 App 行字段，这里和 ChatMedia 一样加载原生分支。
const ImMsgRow = loadUtsClass("pages/message/components/chat-view-model/message-types.uts", "ImMsgRow", {}, "APP-ANDROID");

const ref = <T>(value: T) => ({ value });

function setup(platform: string, complete = false, overrides: Record<string, unknown> = {}) {
  let stamp = "account-a";
  const downloadFile = vi.fn();
  const showToast = vi.fn();
  const trace = vi.fn();
  const control = loadUtsClass("utils/chatVideoControl.uts",
    "({ chatVideoCurrentRef, updateChatVideoProgress, finishAndroidVideoProgress })", { ref }, "APP-ANDROID");
  const progress = vi.fn(control.updateChatVideoProgress);
  const address = vi.fn(async (_key: string, _url: string, _conv: string, cover: boolean) =>
    "http://127.0.0.1:43210/token/" + (cover ? "cover" : "play") + "/1");
  const play = vi.fn();
  const pause = vi.fn();
  const seek = vi.fn();
  const requestFullScreen = vi.fn();
  const player = { play, pause, seek, requestFullScreen, requestFullscreen: requestFullScreen };
  const page: { fullscreenElement: typeof player | null } = { fullscreenElement: null };
  const keepAwake = vi.fn();
  const releaseAwake = vi.fn();
  const setKeepScreenOn = vi.fn();
  const element = vi.fn((): typeof player | null => player);
  const nextTick = vi.fn((fn: () => void) => Promise.resolve().then(fn));
  const lookup = vi.fn(async () => "");
  const resolve = vi.fn((_url, _kind, _conv, fetch) => fetch());
  const sign = vi.fn(async (url: string, _forDownload?: boolean) => `https://example.com${url}?ak=stream`);
  const iosControl = platform === "APP-IOS" ? loadUtsClass("utils/chatVideoControl.uts",
    "({ openIosChatVideoOverlay, confirmChatVideoFullscreen, isChatVideoFullscreen, chatVideoFullscreen, startChatVideoBackSwipe, finishChatVideoBackSwipe, exitChatVideoFullscreenOnBack })",
    { ref, getCurrentPages: () => [page], uni: { getWindowInfo: () => ({ windowHeight: 800 }) } }, platform) : {};
  const Media = loadVideoMedia({
    recordDiagnosticMeasurements: trace, flushVideoBlockIndex: vi.fn(),
    ref, ChatAudioPlayback: class {}, ChatThumbnailCache: class {}, IMAGE_CHAT_WIDTH: 448, IMAGE_AVATAR_WIDTH: 192,
    chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    nextTick, t: (key: string) => key, getCurrentPages: () => [page],
    uni: { downloadFile, getElementById: element, showToast, setKeepScreenOn },
    hasCompleteVideoBlocks: () => complete,
    ChatVideoRangeServer: class { address = address; close() {} },
    lookupLocalMediaFile: lookup, resolveLocalMediaFile: resolve,
    localMediaResourceKey: (url: string) => url.startsWith("/api/f/s3/") ? url : "",
    getApiBaseUrl: () => "https://example.com", getImSessionStamp: () => stamp,
    resolveAuthProtectedFileFetchUrl: (url: string) => url.startsWith("https://") ? url : `https://example.com${url}`,
    buildAuthProtectedFileHeaders: () => ({ Authorization: "Bearer secret" }), isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    fetchAuthProtectedFileAkUrl: sign,
    isChatVideoPlaying: (key: string) => playing.has(key), isVoipAudioOccupied: () => false,
    setChatVideoPlaying: (key: string, value: boolean) => { value ? playing.add(key) : playing.delete(key); },
    updateChatVideoProgress: progress,
    finishAndroidVideoProgress: control.finishAndroidVideoProgress,
    keepAndroidChatVideoAwake: keepAwake, releaseAndroidChatVideoAwake: releaseAwake,
    ...iosControl, ...overrides,
  }, platform);
  const timer = vi.fn((_fn: () => void, _delay: number) => 1);
  const playing = new Set<string>();
  const media = new Media({
    session: { convId: ref("conv"), isChatCurrent: () => true, isChatActive: () => true,
      scheduleChatUiTimeout: timer, cancelChatUiTimeout: vi.fn() },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false },
    messageActions: { multiGuard: () => false },
    timeline: { historyDiagnostics: { listInstance: "test" } },
  });
  media.stopChatAudio = vi.fn();
  const row = Object.assign(new ImMsgRow(), { msgId: "v", videoUrl: "/api/f/s3/v.mp4", videoPlayUrl: "stream", videoSize: 1024 });
  Object.assign(media.view.timeline, { messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]), setChatVideoPinned: vi.fn() });
  return { media, row, control, iosControl, showToast, trace, lookup, resolve, sign, downloadFile, address, play, pause, seek, requestFullScreen, element, timer, progress, keepAwake, releaseAwake, setKeepScreenOn, player, page, switchAccount: () => { stamp = "account-b"; } };
}

it("holds the active Android video view awake only while playing", () => {
  const s = setup("APP-ANDROID");
  s.media.handleVideoPlaying(s.row.msgId);
  expect(s.keepAwake).toHaveBeenCalledWith("chatVideoPlayer-v", s.player);
  s.media.handleVideoPaused(s.row.msgId);
  expect(s.releaseAwake).toHaveBeenCalledWith("chatVideoPlayer-v");
  s.media.handleVideoPlaying(s.row.msgId);
  s.media.pauseChatVideos();
  expect(s.releaseAwake).toHaveBeenLastCalledWith("chatVideoPlayer-v");
});

it.each(["APP-IOS", "APP-HARMONY"])("releases %s screen wake state on pause and page hide", platform => {
  const s = setup(platform);
  s.media.handleVideoPlaying(s.row.msgId);
  expect(s.setKeepScreenOn).toHaveBeenLastCalledWith({ keepScreenOn: true });
  s.media.handleVideoPaused(s.row.msgId);
  expect(s.setKeepScreenOn).toHaveBeenLastCalledWith({ keepScreenOn: false });
  s.media.handleVideoPlaying(s.row.msgId);
  s.media.pauseChatVideos();
  expect(s.setKeepScreenOn).toHaveBeenLastCalledWith({ keepScreenOn: false });
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 点播进入全屏，退出停播并还原同一张封面，允许再次点播", async platform => {
  const s = setup(platform);
  const id = s.row.msgId;
  s.row.videoCoverUrl = "/cover.jpg";
  s.media.handleVideoMsgTap(s.row);
  await vi.waitFor(() => expect(s.play).toHaveBeenCalledOnce());
  if (platform === "APP-IOS") {
    expect(s.media.iosVideoId.value).toBe(id);
    expect(s.media.iosVideoSrc.value).toBe("stream");
    expect(s.requestFullScreen).not.toHaveBeenCalled();
  } else if (platform === "APP-HARMONY") {
    s.page.fullscreenElement = s.player;
    s.media.handleContainerVideoShellChange(id);
  } else {
    s.media.handleVideoFullscreenChange(id, { detail: { fullScreen: true } });
  }
  s.media.handleVideoPlaying(id);
  if (platform === "APP-IOS") {
    s.iosControl.startChatVideoBackSwipe({ touches: [{ clientX: 100, clientY: 140 }] });
    s.iosControl.finishChatVideoBackSwipe({ type: "touchend", changedTouches: [{ clientX: 102, clientY: 370 }] });
    expect(s.media.iosVideoId.value).toBe("");
    expect(s.iosControl.exitChatVideoFullscreenOnBack()).toBe(false);
  } else if (platform === "APP-HARMONY") {
    s.page.fullscreenElement = null;
    s.media.handleContainerVideoShellChange(id);
  } else {
    s.media.handleVideoFullscreenChange(id, { detail: { fullScreen: false } });
  }
  expect(s.pause).toHaveBeenCalledOnce();
  if (platform === "APP-ANDROID") expect(s.releaseAwake).toHaveBeenCalledWith("chatVideoPlayer-v");
  else expect(s.setKeepScreenOn).toHaveBeenLastCalledWith({ keepScreenOn: false });
  // 原生播放器在退出动画后卸载，页面覆盖层可同步卸载。
  if (platform !== "APP-IOS") expect(s.row.videoPlayUrl).toBe("stream");
  await vi.waitFor(() => expect(s.row.videoPlayUrl).toBe(""));
  expect(s.row.videoCoverUrl).toBe("/cover.jpg");
  expect(s.media.videoStartId.value).toBe("");
  s.media.handleVideoMsgTap(s.row);
  await vi.waitFor(() => expect(s.play).toHaveBeenCalledTimes(2));
  s.media.pauseChatVideos();
  if (platform === "APP-IOS") {
    expect(s.iosControl.isChatVideoFullscreen()).toBe(false);
    expect(s.row.videoPlayUrl).toBe("");
  }
});

it("iOS 缓冲时关闭后，迟到的 waiting、挂载重试和播放事件不会重开视频或常亮", async () => {
  const s = setup("APP-IOS");
  s.media.handleVideoMsgTap(s.row);
  expect(s.iosControl.exitChatVideoFullscreenOnBack()).toBe(true);
  await Promise.resolve();
  s.media.handleVideoWaiting(s.row.msgId);
  for (const [fn] of s.timer.mock.calls) fn();
  s.media.handleVideoPlaying(s.row.msgId);
  expect(s.play).not.toHaveBeenCalled();
  expect(s.setKeepScreenOn).not.toHaveBeenCalledWith({ keepScreenOn: true });
  expect(s.media.iosVideoSrc.value).toBe("");
  expect(s.media.videoStartId.value).toBe("");
});

it("handles Harmony container fullscreen controls and restores its poster on exit", () => {
  vi.useFakeTimers();
  try {
    const s = setup("APP-HARMONY");
    s.page.fullscreenElement = s.player;
    s.media.handleContainerVideoShellChange(s.row.msgId);
    s.media.handleVideoPlaying(s.row.msgId);
    s.media.toggleContainerFullscreenVideo(s.row.msgId);
    expect(s.pause).toHaveBeenCalledOnce();
    s.page.fullscreenElement = null;
    s.media.handleContainerVideoShellChange(s.row.msgId);
    vi.advanceTimersByTime(250);
    expect(s.row.videoPlayUrl).toBe("");
  } finally {
    vi.useRealTimers();
  }
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("prepares multiple visible covers serially during pressure on %s", async (platform) => {
  const rows = ["one", "two"].map((id) => Object.assign(new ImMsgRow(), { msgId: id, videoUrl: `/api/f/s3/${id}.mp4` }));
  const pending: Array<(path: string, seconds: number) => void> = [];
  const build = vi.fn((_source: string, callback: (path: string, seconds: number) => void) => { pending.push(callback); });
  const Media = loadVideoMedia({
    ref, ChatAudioPlayback: class {}, ChatThumbnailCache: class {}, IMAGE_CHAT_WIDTH: 448, IMAGE_AVATAR_WIDTH: 192,
    chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    getImSessionStamp: () => "session", getApiBaseUrl: () => "https://example.com",
    lookupLocalMediaFile: async () => "/cache/video.mp4", resolveLocalMediaFile: async (_url: string, _kind: string, _conv: string, fetch: () => Promise<string>) => await fetch(),
    buildVideoCover: build, deleteVideoCover: vi.fn(), isAuthProtectedFileUrl: () => true, peekLocalVideoAspect: () => 0,
  }, platform);
  const media = new Media({ session: { convId: ref("g"), isChatCurrent: () => true, isChatActive: () => true },
    timeline: { messages: ref(rows), chatRenderWindow: ref({ start: 0, end: 2 }), chatScrolling: ref(false),
      chatRenderProtected: ref(true), historyDiagnostics: { listInstance: "test" } } });
  media.scheduleChatMediaRefresh = vi.fn();
  media.refreshVideoCovers();
  await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(1));
  pending.shift()!("/tmp/cover-two.jpg", 12.5);
  await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(2));
  expect(rows[1].videoCoverUrl).toBe("/tmp/cover-two.jpg");
  pending.shift()!("/tmp/cover-one.jpg", 4);
  await vi.waitFor(() => expect(rows[0].videoCoverUrl).toBe("/tmp/cover-one.jpg"));
  expect(rows.map(row => [row.videoDuration, row.videoPlayUrl])).toEqual([[4, ""], [12.5, ""]]);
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
  const trace = vi.fn();
  const Media = loadVideoMedia({
    recordDiagnosticMeasurements: trace,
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
  expect(trace).toHaveBeenCalledWith("chat_video", "/pages/message/chat", expect.stringContaining("stage=release"));
  finish("/tmp/old-cover.jpg");
  await vi.waitFor(() => expect(remove).toHaveBeenCalledWith("/tmp/old-cover.jpg"));
  expect(row.videoCoverUrl).toBe("");
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("uses bounded cover routes and preserves protected queries on %s", async (platform) => {
  const s = setup(platform);
  const { resolveVideoCoverSource } = loadVideoCovers({
    lookupLocalMediaFile: s.lookup, getApiBaseUrl: () => "https://example.com",
    isAuthProtectedFileUrl: (url: string) => url.startsWith("/api/f/"),
    localMediaResourceKey: (url: string) => url.startsWith("/api/f/s3/") && !url.includes("?") ? url : "",
    resolveAuthProtectedFileFetchUrl: (url: string) => `https://example.com${url}`,
    fetchAuthProtectedFileAkUrl: s.sign,
  }, platform);
  const directCoverAddress = vi.fn(async () => "bounded");
  const resolve = (url: string) => resolveVideoCoverSource(url, "g", { address: s.address, directCoverAddress });
  expect(await resolve("/api/f/s3/unwatched.mp4")).toContain("/cover/1");
  expect(await resolve("/api/f/s3/video.mp4?sk=unknown")).toBe("bounded");
  expect(directCoverAddress).toHaveBeenCalledWith("https://example.com/api/f/s3/video.mp4?sk=unknown");
  expect(await resolve("https://example.net/public.mp4")).toBe("bounded");
  expect(s.sign).not.toHaveBeenCalled();
  expect(await resolve("/api/f/legacy/video.mp4")).toBe("bounded");
  expect(directCoverAddress).toHaveBeenCalledWith("https://example.com/api/f/legacy/video.mp4?ak=stream");
  expect(s.address).toHaveBeenCalledOnce();
});

it("finishes the Android clock on ended without rounding up a manual pause or seeking", () => {
  const s = setup("APP-ANDROID");
  const clock = s.control.chatVideoCurrentRef("chatVideoPlayer-v");
  s.media.handleVideoTimeUpdate("v", { detail: { currentTime: 11.85, duration: 12 } });
  s.media.handleVideoPaused("v");
  expect(clock.value).toBe(11.85);
  s.media.handleVideoEnded("v");
  expect(clock.value).toBe(12);
  expect(s.seek).not.toHaveBeenCalled();
  s.media.handleVideoTimeUpdate("v", { detail: { currentTime: 0.3, duration: 12 } });
  expect(clock.value).toBe(0.3);
});

it("delivers one iOS tap when the native element appears after nextTick without waiting", async () => {
  const s = setup("APP-IOS");
  s.row.videoPlayUrl = "";
  s.element.mockReturnValueOnce(null);
  s.media.handleVideoMsgTap(s.row);
  await vi.waitFor(() => expect(s.element).toHaveBeenCalledOnce());
  expect(s.play).not.toHaveBeenCalled();
  const mounted = s.timer.mock.calls.find(([, delay]) => delay < 1000)![0];
  mounted();
  expect(s.play).toHaveBeenCalledOnce();
  s.media.handleVideoPlaying(s.row.msgId);
  mounted();
  expect(s.play).toHaveBeenCalledOnce();
});

it("recovers a silent iOS range player once and ignores the timeout after play", async () => {
  const s = setup("APP-IOS");
  s.row.videoPlayUrl = "";
  s.media.handleVideoMsgTap(s.row);
  await vi.waitFor(() => expect(s.play).toHaveBeenCalledOnce());
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    s.timer.mock.calls[0][0]();
    await vi.waitFor(() => expect(s.play).toHaveBeenCalledTimes(2));
    expect(s.address).toHaveBeenCalledOnce();
    expect(s.row.videoPlayUrl).toContain("?ak=stream");
    s.media.handleVideoPlaying(s.row.msgId);
    s.timer.mock.calls.find(([, delay]) => delay === 15000)![0]();
    expect(s.sign).toHaveBeenCalledOnce();
    expect(s.row.videoStarting).toBe(false);
    expect(s.row.videoPlayUrl).toContain("?ak=stream");
  } finally { log.mockRestore(); }
});

describe("Android chat video fullscreen acknowledgement", () => {
  function tappedVideo() {
    const control = loadUtsClass("utils/chatVideoControl.uts",
      "({ beginChatVideoFullscreen, confirmChatVideoFullscreen, isChatVideoFullscreen, setChatVideoFullscreen, chatVideoFullscreen })",
      { ref }, "APP-ANDROID");
    const s = setup("APP-ANDROID", false, control);
    s.media.view.session.scheduleChatUiTimeout = setTimeout;
    s.media.view.session.cancelChatUiTimeout = clearTimeout;
    Object.assign(s.row, { videoPlayUrl: "", videoLocalSource: "/cache/v.mp4", videoCoverUrl: "/poster.jpg" });
    s.media.handleVideoMsgTap(s.row);
    return s;
  }

  it("clears the loading indicator on dismissal before the first play event and permits a fresh tap", async () => {
    vi.useFakeTimers();
    try {
      const s = tappedVideo();
      await vi.advanceTimersByTimeAsync(0);
      s.media.handleVideoFullscreenChange(s.row.msgId, { detail: { fullScreen: true } });
      s.media.handleVideoFullscreenChange(s.row.msgId, { detail: { fullScreen: false } });
      await vi.advanceTimersByTimeAsync(2500);
      expect(s.media.videoStartId.value).toBe("");
      expect(s.row).toMatchObject({ videoPlayUrl: "", videoStarting: false, videoCoverUrl: "/poster.jpg" });
      expect(s.requestFullScreen).toHaveBeenCalledOnce();
      s.media.handleVideoMsgTap(s.row);
      await vi.advanceTimersByTimeAsync(0);
      expect(s.requestFullScreen).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it.each(["confirmed", "native", "lost", "hidden", "timeout"])("handles %s fullscreen callbacks without leaving inline playback", async outcome => {
    vi.useFakeTimers();
    try {
      const s = tappedVideo();
      await vi.advanceTimersByTimeAsync(0);
      expect(s.requestFullScreen).toHaveBeenCalledOnce();
      s.media.handleVideoPlaying(s.row.msgId);
      const confirm = () => s.media.handleVideoFullscreenChange(s.row.msgId, { detail: { fullScreen: true } });
      if (outcome === "confirmed") confirm();
      if (outcome === "native") s.page.fullscreenElement = s.player;
      if (outcome === "hidden") s.media.pauseChatVideos();
      await vi.advanceTimersByTimeAsync(700);
      const retry = outcome === "lost" || outcome === "timeout";
      expect(s.requestFullScreen).toHaveBeenCalledTimes(retry ? 2 : 1);
      if (outcome === "lost") confirm();
      await vi.advanceTimersByTimeAsync(2000);
      expect(s.requestFullScreen).toHaveBeenCalledTimes(retry ? 2 : 1);
      if (outcome === "timeout") {
        expect(s.pause).toHaveBeenCalledOnce();
        expect(s.row).toMatchObject({ videoPlayUrl: "", videoStarting: false, videoCoverUrl: "/poster.jpg" });
        s.media.handleVideoMsgTap(s.row);
        await vi.advanceTimersByTimeAsync(0);
        expect(s.requestFullScreen).toHaveBeenCalledTimes(3);
      } else if (outcome !== "hidden") {
        expect(s.pause).not.toHaveBeenCalled();
        expect(s.play).toHaveBeenCalledOnce();
      }
    } finally { vi.useRealTimers(); }
  });
});

it("transfers a tap across upload confirmation and recovers a silent local player", async () => {
  const s = setup("APP-ANDROID");
  Object.assign(s.row, { videoLocalSource: "/cache/upload.mp4", videoPlayUrl: "" });
  // 确认时列表仍在滚动，封面排队不能耽误已经发生的点播。
  s.media.view.timeline.chatScrolling = ref(true);
  s.media.videoStartId.value = "local-1";
  s.media.videoFullscreenPendingId = "local-1";
  s.media.continueSentVideo("local-1", s.row);
  await vi.waitFor(() => expect(s.requestFullScreen).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(s.play).toHaveBeenCalledOnce());
  expect(s.media.videoStartId.value).toBe(s.row.msgId);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    s.timer.mock.calls[0][0]();
    await vi.waitFor(() => expect(s.play).toHaveBeenCalledTimes(2));
    expect(s.address).toHaveBeenCalledOnce();
    s.media.handleVideoPlaying(s.row.msgId);
    expect(s.media.videoStartId.value).toBe("");
  } finally { log.mockRestore(); }
});

it("uses a qualified HEVC hint only after an unclassified Harmony playback retry fails", async () => {
  const s = setup("APP-HARMONY");
  s.media.scheduleChatMediaRefresh = vi.fn();
  s.media.videoServer = { address: s.address, isHevcPlayback: vi.fn(() => true) };
  s.media.videoStartId.value = s.row.msgId;
  s.media.handleVideoError(s.row.msgId, {});
  await vi.waitFor(() => expect(s.play).toHaveBeenCalledOnce());
  expect(s.showToast).not.toHaveBeenCalled();
  s.media.handleVideoError(s.row.msgId, {});
  expect(s.showToast).toHaveBeenCalledExactlyOnceWith({ title: "Mobile.Message.videoHevcFailed", icon: "none" });
  expect(s.media.videoServer.isHevcPlayback).toHaveBeenCalledWith(expect.stringContaining("/play/"));
  expect(s.downloadFile).not.toHaveBeenCalled();
  expect(s.row.videoPlayUrl).toBe("");
});

it("unmounts the failed range player before retry and clears a silent retry", async () => {
  const s = setup("APP-HARMONY");
  s.media.scheduleChatMediaRefresh = vi.fn();
  s.media.videoServer = { address: s.address, isHevcPlayback: () => false };
  s.row.videoPlayUrl = "http://127.0.0.1:43210/token/play/1";
  s.media.videoStartId.value = s.row.msgId;
  s.media.handleVideoError(s.row.msgId, {});
  expect(s.row.videoPlayUrl).toBe("");
  expect(s.lookup).not.toHaveBeenCalled();
  expect(s.media.preparingVideoRows.size).toBe(0);
  await vi.waitFor(() => expect(s.play).toHaveBeenCalledOnce());
  expect(s.row.videoPlayUrl).toContain("/play/1");
  s.timer.mock.calls.find(([, delay]) => delay === 15000)![0]();
  expect(s.row.videoPlayUrl).toBe("");
  expect(s.media.videoStartId.value).toBe("");
  expect(s.showToast).toHaveBeenCalledExactlyOnceWith({ title: "Mobile.Message.videoPlayFailed", icon: "none" });
});

it("cancels a queued player retry when leaving the chat", async () => {
  const s = setup("APP-ANDROID");
  s.media.videoStartId.value = s.row.msgId;
  s.media.handleVideoError(s.row.msgId, {});
  s.media.releaseChatVideos();
  await Promise.resolve();
  expect(s.media.preparingVideoRows.size).toBe(0);
  expect(s.address).not.toHaveBeenCalled();
  expect(s.play).not.toHaveBeenCalled();
  expect(s.showToast).not.toHaveBeenCalled();
});

it.each(["APP-IOS", "APP-HARMONY"])("releases timed-out cover routes without starting another decoder on %s", async (platform) => {
  vi.useFakeTimers();
  const build = vi.fn();
  const server = { directCoverAddress: async () => "http://127.0.0.1:456/cover/1", releaseCover: vi.fn(), cachedCoverParts: vi.fn() };
  const { loadVideoCover } = loadVideoCovers({
    getImSessionStamp: () => "session", buildVideoCover: build, isAuthProtectedFileUrl: () => false,
    lookupLocalMediaFile: async () => "",
    resolveLocalMediaFile: (_url: string, _kind: string, _conv: string, fetch: () => Promise<string>) => fetch(),
  }, platform);
  try {
    const result = loadVideoCover("https://example.com/v.mp4", "group", server, () => true, new Set(), "", "", 9, vi.fn());
    await vi.advanceTimersByTimeAsync(25000);
    expect(await result).toMatchObject({ path: "", duration: 9 });
    expect(build).toHaveBeenCalledOnce();
    expect(server.cachedCoverParts).not.toHaveBeenCalled();
    expect(server.releaseCover).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

describe.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("video cache on %s", (platform) => {
  it("uses the range source on tap, and reuses a legacy complete file", async () => {
    const s = setup(platform);
    expect(await s.media.resolveChatVideo(s.row.videoUrl, null)).toContain("/play/1");
    s.lookup.mockResolvedValue("/local/video.mp4");
    expect(await s.media.resolveChatVideo(s.row.videoUrl, null)).toBe("/local/video.mp4");
    // 微信式点按即全屏：挂载行直接 requestFullScreen + 起播（nextTick 异步）。
    s.media.handleVideoMsgTap(s.row);
    await vi.waitFor(() => expect(s.play).toHaveBeenCalledOnce());
    if (platform === "APP-IOS") expect(s.iosControl.isChatVideoFullscreen()).toBe(true);
    else expect(s.requestFullScreen).toHaveBeenCalledWith(platform !== "APP-ANDROID"
      ? { orientation: "portrait", navigationUI: "hide" } : { direction: 0 });
    s.media.handleVideoPlaying(s.row.msgId);
    expect(s.sign).not.toHaveBeenCalled();
    expect(s.downloadFile).not.toHaveBeenCalled();
  });

  it("retains one tap through a delayed mount and consumes it before manual replay", async () => {
    const s = setup(platform);
    s.row.videoPlayUrl = "";
    s.element.mockReturnValueOnce(null);
    s.media.handleVideoMsgTap(s.row);
    await vi.waitFor(() => expect(s.element).toHaveBeenCalled());
    expect(s.row.videoPlayUrl).toContain("/play/");
    // A missing element on the first render must not consume the tap.
    expect(s.media.videoStartId.value).toBe(s.row.msgId);
    expect(s.row.videoStarting).toBe(true);
    if (platform === "APP-IOS") {
      s.media.handleVideoWaiting(s.row.msgId);
      s.media.handleVideoWaiting(s.row.msgId);
      expect(s.play).toHaveBeenCalledOnce();
      s.play.mockClear();
    }
    s.media.handleVideoPlaying(s.row.msgId);
    expect(s.media.videoStartId.value).toBe("");
    if (platform === "APP-IOS") expect(s.iosControl.isChatVideoFullscreen()).toBe(true);
    else await vi.waitFor(() => expect(s.requestFullScreen).toHaveBeenCalledOnce());
    s.media.chatVideoFullscreenSettleTimer = setTimeout(s.play, 300);
    s.media.handleVideoEnded(s.row.msgId);
    if (platform === "APP-IOS") s.media.handleVideoWaiting(s.row.msgId);
    expect(s.media.chatVideoFullscreenSettleTimer).toBe(0);
    expect(s.pause).toHaveBeenCalledOnce();
    expect(s.seek).not.toHaveBeenCalled();
    expect(s.play).not.toHaveBeenCalled();
    // 微信式再点：已结束的行重新全屏起播（iOS/Android 挂载时序不同，用相对计数）。
    if (platform === "APP-IOS") s.iosControl.exitChatVideoFullscreenOnBack();
    const replays = s.play.mock.calls.length;
    s.media.handleVideoMsgTap(s.row);
    await vi.waitFor(() => expect(s.play.mock.calls.length).toBeGreaterThan(replays));
  });

  it.each(["APP-ANDROID", "APP-HARMONY"])("enters fullscreen as soon as the player mounts on %s", async (platform) => {
    const s = setup(platform);
    s.row.videoPlayUrl = "";
    // 播放器挂载当拍即接管全屏（requestFullScreen 与 play 同拍），不产生行内小窗播放。
    s.media.handleVideoMsgTap(s.row);
    await vi.waitFor(() => expect(s.requestFullScreen).toHaveBeenCalledOnce());
    expect(s.play).toHaveBeenCalledOnce();
    expect(s.media.videoFullscreenPendingId).toBe("");
  });

  it("restores the poster and replays from scratch after an inline end on %s", async () => {
    const s = setup(platform);
    // 微信式播完复位：行内回封面 + ▶（卸下 videoPlayUrl），再点重新预载起播。
    s.media.handleVideoEnded(s.row.msgId);
    expect(s.row.videoPlayUrl).toBe("");
    s.media.handleVideoMsgTap(s.row);
    await vi.waitFor(() => expect(s.play).toHaveBeenCalledOnce());
    expect(s.row.videoPlayUrl).toContain("/play/");
  });

  it("plays a just-sent video before its index or cover is ready and falls back on the same tap", async () => {
    const s = setup(platform);
    const path = "/tmp/sent.mp4";
    Object.assign(s.row, { local: true, videoLocalSource: path, videoPlayUrl: "", videoCoverUrl: "", videoCoverLoading: true });
    s.media.view.timeline.chatRowIndices.clear();
    s.media.handleVideoMsgTap(s.row);
    expect(s.row.videoCoverLoading).toBe(false);
    await vi.waitFor(() => expect(s.play).toHaveBeenCalledOnce());
    expect(s.row.videoPlayUrl).toBe(path);
    expect(s.lookup).not.toHaveBeenCalled();
    expect(s.address).not.toHaveBeenCalled();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      s.media.handleVideoError(s.row.msgId);
      await vi.waitFor(() => expect(s.play).toHaveBeenCalledTimes(2));
      expect(s.row.videoPlayUrl).toContain(platform === "APP-IOS" ? "?ak=stream" : "/play/");
      expect(s.row.videoLocalSource).toBe("");
      s.media.handleVideoPlaying(s.row.msgId);
      expect(s.row.videoStarting).toBe(false);
    } finally { log.mockRestore(); }
  });

  it("stops an unsupported player once and ignores late callbacks without dropping the poster", () => {
    const s = setup(platform);
    s.media.scheduleChatMediaRefresh = vi.fn();
    Object.assign(s.row, { videoCoverUrl: "/poster.jpg", videoDuration: 9, videoStarting: true });
    s.media.videoStartId.value = s.row.msgId;
    const error = platform === "APP-HARMONY" ? "331350546 VID_DEC_ERR-video/hevc-unsupport interface" :
      platform === "APP-IOS" ? "AVFoundationErrorDomain Code=-11833" : "ERROR_CODE_DECODING_FORMAT_UNSUPPORTED";
    const detail = platform === "APP-ANDROID"
      ? { errCode: 300001, errMsg: `${error} ?ak=secret` }
      : { errCode: 300001, errMsg: "player failed ?ak=secret", cause: { message: error } };
    s.media.handleVideoError(s.row.msgId, { detail });
    s.media.handleVideoError(s.row.msgId, { detail });
    s.media.handleVideoPlaying(s.row.msgId);
    expect(s.row).toMatchObject({ videoPlayUrl: "", videoStarting: false, videoCoverUrl: "/poster.jpg", videoDuration: 9 });
    expect(s.media.videoStartId.value).toBe("");
    expect(s.media.view.timeline.setChatVideoPinned).not.toHaveBeenCalledWith(s.row.msgId, true);
    expect(s.media.preparingVideoRows.size).toBe(0);
    expect(s.showToast).toHaveBeenCalledExactlyOnceWith({ title: "Mobile.Message.videoCodecUnsupported", icon: "none" });
    expect(JSON.stringify(s.trace.mock.calls)).not.toContain("secret");
    expect(s.downloadFile).not.toHaveBeenCalled();
  });

  it("starts a mounted source and carries a pending tap across the one source retry", async () => {
    const s = setup(platform);
    s.row.videoPlayUrl = "";
    s.media.handleVideoMsgTap(s.row);
    await vi.waitFor(() => expect(s.play).toHaveBeenCalledOnce());
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      s.media.handleVideoError(s.row.msgId, { detail: { errCode: 100001, errMsg: "network error" } });
      await vi.waitFor(() => expect(s.play).toHaveBeenCalledTimes(2));
      expect(s.showToast).not.toHaveBeenCalled();
      expect(s.address).toHaveBeenCalledTimes(platform === "APP-IOS" ? 1 : 2);
      if (platform === "APP-IOS") expect(s.row.videoPlayUrl).toContain("?ak=stream");
      s.media.handleVideoPlaying(s.row.msgId);
      expect(s.media.videoStartId.value).toBe("");
    } finally { log.mockRestore(); }
  });

  it("cancels a pending play if the page hides before the source resolves", async () => {
    const s = setup(platform);
    s.row.videoPlayUrl = "";
    s.media.scheduleChatMediaRefresh = vi.fn();
    s.media.handleVideoMsgTap(s.row);
    s.media.pauseChatVideos();
    await vi.waitFor(() => expect(s.row.videoPlayUrl).toContain("/play/"));
    expect(s.media.videoStartId.value).toBe("");
    expect(s.play).not.toHaveBeenCalled();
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
    s.row.videoCoverUrl = "";
    s.media.videoCoverAttempts.add(s.row.videoUrl);
    s.media.refreshVideoCovers = vi.fn();
    s.media.handleVideoPaused(s.row.msgId);
    expect(s.media.refreshVideoCovers).not.toHaveBeenCalled();
    expect(s.row.videoStarting).toBe(false);
    s.play.mockClear();
    // 微信式点按即全屏：挂载行 tap 经 nextTick 异步起播。
    s.media.handleVideoMsgTap(s.row);
    await vi.waitFor(() => expect(s.play).toHaveBeenCalledOnce());
    expect(s.seek).not.toHaveBeenCalled();
    s.media.handleVideoPlaying(s.row.msgId);
    expect(s.progress).toHaveBeenLastCalledWith(key, 2.1, 8);
    s.row.videoPlayUrl = "";
    await s.media.preloadChatVideoRow(s.row.msgId, s.row.videoUrl);
    expect(s.progress).toHaveBeenLastCalledWith(key, 0, 8);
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

it("keeps the player mounted while ending fullscreen and restores the poster after exit", async () => {
  vi.useFakeTimers();
  try {
    const s = setup("APP-ANDROID");
    // 全屏中播完：不立即拆 <video>（原生视图还在全屏容器里）。
    s.media.handleVideoFullscreenChange(s.row.msgId, { detail: { fullScreen: true } });
    s.media.handleVideoEnded(s.row.msgId);
    expect(s.row.videoPlayUrl).toBe("stream");
    // 退出全屏：布局稳定后复位回封面 + ▶。
    s.media.handleVideoFullscreenChange(s.row.msgId, { detail: { fullScreen: false } });
    vi.advanceTimersByTime(250);
    expect(s.row.videoPlayUrl).toBe("");
  } finally {
    vi.useRealTimers();
  }
});

it("restores the poster when a replaying video exits fullscreen on Android", async () => {
  vi.useFakeTimers();
  try {
    const s = setup("APP-ANDROID");
    s.media.handleVideoFullscreenChange(s.row.msgId, { detail: { fullScreen: true } });
    s.media.handleVideoEnded(s.row.msgId);
    // 全屏内重播后退出，仍回到原封面和待播放状态。
    s.media.handleVideoPlaying(s.row.msgId);
    s.media.handleVideoFullscreenChange(s.row.msgId, { detail: { fullScreen: false } });
    vi.advanceTimersByTime(250);
    expect(s.row.videoPlayUrl).toBe("");
  } finally {
    vi.useRealTimers();
  }
});

it("delays cover feedback, keeps metadata on frame failure and discards timed-out frames", async () => {
  vi.useFakeTimers();
  const loading = vi.fn();
  const remove = vi.fn();
  let finish!: (path: string, seconds: number) => void;
  const { loadVideoCover } = loadVideoCovers({
    getImSessionStamp: () => "session", deleteVideoCover: remove,
    resolveLocalMediaFile: (_url: string, _kind: string, _conv: string, fetch: () => Promise<string>) => fetch(),
    buildVideoCover: (_source: string, callback: typeof finish) => { finish = callback; },
  }, "APP-ANDROID");
  const start = () => loadVideoCover("/local/video", "group", {}, () => true, new Set(), "/local/video", "", 0, loading);
  try {
    const quick = start();
    await vi.advanceTimersByTimeAsync(1999);
    finish("", 15);
    expect((await quick).duration).toBe(15);
    expect(loading).not.toHaveBeenCalled();
    const stuck = start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(loading).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(10000);
    expect(await stuck).toBeNull();
    expect(loading).toHaveBeenLastCalledWith(false);
    finish("/tmp/late.jpg", 15);
    expect(remove).toHaveBeenCalledWith("/tmp/late.jpg");
  } finally {
    vi.useRealTimers();
  }
});

it.each([false, true])("uses a continuous Android stream for high bitrate unless already cached (complete=%s)", async (complete) => {
  const s = setup("APP-ANDROID", complete);
  Object.assign(s.row, { videoPlayUrl: "", videoSize: 30664821, videoDuration: 8.76 });
  s.media.scheduleChatMediaRefresh = vi.fn();
  s.media.handleVideoMsgTap(s.row);
  await vi.waitFor(() => expect(s.play).toHaveBeenCalledOnce());
  expect(s.row.videoPlayUrl).toContain(complete ? "/play/" : "?ak=stream");
  expect(s.sign).toHaveBeenCalledTimes(complete ? 0 : 1);
  expect(s.downloadFile).not.toHaveBeenCalled();
});
