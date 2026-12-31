import { setImmediate as flushPromises } from "node:timers/promises";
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
  const overlayControl = loadUtsClass("utils/chatVideoControl.uts",
    "({ openChatVideoOverlay, confirmChatVideoFullscreen, isChatVideoFullscreen, chatVideoFullscreen, startChatVideoBackSwipe, finishChatVideoBackSwipe, exitChatVideoFullscreenOnBack })",
    { ref, getCurrentPages: () => [page], uni: { getWindowInfo: () => ({ windowHeight: 800 }) } }, platform);
  const Media = loadVideoMedia({
    recordDiagnosticMeasurements: trace, flushVideoBlockIndex: vi.fn(),
    ref, ChatAudioPlayback: class {}, ChatThumbnailCache: class { size() { return 0; } }, IMAGE_CHAT_WIDTH: 448, IMAGE_AVATAR_WIDTH: 192,
    chatVideoFullscreen: ref(false), createImWorkSampler: () => () => {},
    nextTick, t: (key: string) => key, getCurrentPages: () => [page],
    uni: { downloadFile, getElementById: element, showToast, setKeepScreenOn },
    hasCompleteVideoBlocks: () => complete,
    ChatVideoRangeServer: class { address = address; close() {} releaseCover() {} },
    buildVideoCover: (_source: string, done: (path: string, seconds: number) => void) => done("", 0),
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
    ...overlayControl, ...overrides,
  }, platform);
  const timer = vi.fn((_fn: () => void, _delay: number) => 1);
  const playing = new Set<string>();
  const media = new Media({
    session: { convId: ref("conv"), isChatCurrent: () => true, isChatActive: () => true,
      scheduleChatUiTimeout: timer, cancelChatUiTimeout: vi.fn() },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false },
    messageActions: { multiGuard: () => false },
    timeline: { historyDiagnostics: { listInstance: "test" }, chatScrolling: ref(false), chatRenderProtected: ref(false), chatRenderWindow: ref({ start: 0, end: 1 }) },
  });
  media.stopChatAudio = vi.fn();
  media.scheduleChatMediaRefresh = vi.fn();
  const row = Object.assign(new ImMsgRow(), { msgId: "v", videoUrl: "/api/f/s3/v.mp4", videoPlayUrl: "stream", videoSize: 1024 });
  Object.assign(media.view.timeline, { messages: ref([row]), chatRowIndices: new Map([[row.msgId, 0]]), setChatVideoPinned: vi.fn(),
    videoRowInViewport: () => true, canPinVideoBottom: () => false });
  return { media, row, control, overlayControl, showToast, trace, lookup, resolve, sign, downloadFile, address, play, pause, seek, requestFullScreen, element, timer, progress, keepAwake, releaseAwake, setKeepScreenOn, player, page, switchAccount: () => { stamp = "account-b"; } };
}

function coverScenario(platform: string, overrides: Record<string, unknown> = {}) {
  const s = setup(platform, false, {
    peekLocalVideoAspect: () => 16 / 9, peekLocalVideoDuration: () => 9, deleteVideoCover: vi.fn(), ...overrides,
  });
  s.row.videoPlayUrl = "";
  const { timeline, session } = s.media.view;
  session.scheduleChatUiTimeout = (fn: () => void, delay: number) => setTimeout(fn, delay);
  session.cancelChatUiTimeout = (timer: number) => clearTimeout(timer);
  return { ...s, timeline, session };
}

describe.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 接收视频封面自愈", platform => {
  it("共用的首次请求失败后，消息刷新不会抢跑，停稳自动补图和时长", async () => {
    vi.useFakeTimers();
    try {
      const s = coverScenario(platform);
      let finish!: (value: string) => void;
      s.resolve.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
        .mockResolvedValueOnce("/recovered.jpg");
      s.media.queueIncomingVideo(s.row);
      await flushPromises();
      finish("");
      await flushPromises();
      for (let i = 0; i < 3; i++) {
        s.timeline.messages.value.push(Object.assign(new ImMsgRow(), { msgId: "text" + i }));
        s.timeline.chatRenderWindow.value.end++;
        await s.media.preloadChatVideos();
      }
      await vi.advanceTimersByTimeAsync(1999);
      expect(s.resolve).toHaveBeenCalledOnce();
      s.timeline.chatScrolling.value = true;
      await vi.advanceTimersByTimeAsync(1500);
      expect(s.resolve).toHaveBeenCalledOnce();
      s.timeline.chatScrolling.value = false;
      s.media.view.session.isChatActive = () => false;
      await s.media.preloadChatVideos();
      expect(s.resolve).toHaveBeenCalledOnce();
      s.media.view.session.isChatActive = () => true;
      await s.media.preloadChatVideos();
      await flushPromises();
      expect(s.resolve).toHaveBeenCalledTimes(2);
      expect(s.row.videoCoverUrl).toBe("/recovered.jpg");
      expect(s.row.videoDuration).toBe(9);
      expect(s.play).not.toHaveBeenCalled();
      expect(s.downloadFile).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("已经有本地封面时只补秒数，首次只读到秒数时能补封面", async () => {
    vi.useFakeTimers();
    try {
      const build = vi.fn((_src, done, metadataOnly) => done(metadataOnly ? "" : "/ok.jpg", 9));
      const cached = coverScenario(platform, {
        peekLocalVideoCover: () => "/disk.jpg", peekLocalVideoDuration: () => 0, buildVideoCover: build,
      });
      cached.resolve.mockResolvedValue("/disk.jpg");
      await cached.media.preloadChatVideos();
      await flushPromises();
      expect(cached.row).toMatchObject({ videoCoverUrl: "/disk.jpg", videoDuration: 9 });
      expect(build).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.any(Function), true);
      build.mockClear().mockImplementationOnce((_src, done) => done("", 9));
      const partial = coverScenario(platform, { buildVideoCover: build });
      partial.media.queueIncomingVideo(partial.row);
      await flushPromises();
      expect(partial.row).toMatchObject({ videoCoverUrl: "", videoDuration: 9 });
      await vi.advanceTimersByTimeAsync(3000);
      expect(partial.row).toMatchObject({ videoCoverUrl: "/ok.jpg", videoDuration: 9 });
      expect(build).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("多个失败的封面只共用一个定时器，补取串行且只覆盖可见的两条", async () => {
    vi.useFakeTimers();
    try {
      const s = coverScenario(platform);
      const rows = Array.from({ length: 10 }, (_, i) =>
        Object.assign(new ImMsgRow(), { msgId: String(i), videoUrl: "/api/f/s3/" + i + ".mp4" }));
      s.timeline.messages.value = rows;
      s.timeline.chatRenderWindow.value.end = 10;
      s.timeline.videoRowInViewport = (i: number) => i < 2;
      s.resolve.mockResolvedValue("");
      await s.media.preloadChatVideos();
      await flushPromises();
      expect(s.resolve).toHaveBeenCalledTimes(10);
      expect(vi.getTimerCount()).toBe(1);
      let done!: (path: string) => void;
      s.resolve.mockImplementationOnce(() => new Promise(resolve => { done = resolve; }));
      await vi.advanceTimersByTimeAsync(3000);
      for (let i = 0; i < 20; i++) await s.media.preloadChatVideos();
      expect(s.resolve).toHaveBeenCalledTimes(11);
      done("/ok.jpg");
      await flushPromises();
      expect(s.resolve.mock.calls.slice(10).map(call => call[0])).toEqual([rows[1].videoUrl, rows[0].videoUrl]);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("持续失败只延迟重试一次，重连或回页共用最后一次机会", async () => {
    vi.useFakeTimers();
    try {
      const s = coverScenario(platform);
      s.resolve.mockResolvedValue("");
      s.media.queueIncomingVideo(s.row);
      await vi.advanceTimersByTimeAsync(60000);
      expect(s.resolve).toHaveBeenCalledTimes(2);
      for (let i = 0; i < 5; i++) {
        s.media.resumeVideoCoverRetries();
        await s.media.preloadChatVideos();
        await vi.advanceTimersByTimeAsync(60000);
      }
      expect(s.resolve).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("离窗、撤回、卸载、切账号或缓存已补齐时不再取帧", async () => {
    vi.useFakeTimers();
    try {
      for (const reason of ["outside", "revoked", "released", "cached", "replaced", "account"]) {
        const s = coverScenario(platform);
        s.resolve.mockResolvedValue("");
        s.media.queueIncomingVideo(s.row);
        await flushPromises();
        if (reason === "outside") s.timeline.videoRowInViewport = () => false;
        if (reason === "revoked") s.row.revoked = true;
        if (reason === "released") s.media.releaseChatVideos();
        if (reason === "cached") Object.assign(s.row, { videoDuration: 5, videoCoverUrl: "/from-cache.jpg" });
        if (reason === "replaced") s.timeline.messages.value = [new ImMsgRow()];
        if (reason === "account") {
          s.switchAccount();
          s.session.isChatCurrent = () => false;
          s.session.isChatActive = () => false;
        }
        await vi.advanceTimersByTimeAsync(10000);
        expect(s.resolve, reason).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
        if (reason === "outside") {
          s.timeline.videoRowInViewport = () => true;
          await s.media.preloadChatVideos();
          await flushPromises();
          expect(s.resolve).toHaveBeenCalledTimes(2);
        }
      }
    } finally { vi.useRealTimers(); }
  });
});

it("大量坏视频不累积任务，不反复请求已淘汰的失败行，隐藏时取消唤醒", async () => {
  vi.useFakeTimers();
  try {
    const s = coverScenario("APP-ANDROID");
    const rows = Array.from({ length: 150 }, (_, i) =>
      Object.assign(new ImMsgRow(), { msgId: String(i), videoUrl: "/api/f/s3/" + i + ".mp4" }));
    s.timeline.messages.value = rows;
    s.timeline.chatRenderProtected.value = true;
    s.resolve.mockResolvedValue("");
    for (let i = 0; i < rows.length; i += 5) {
      s.timeline.chatRenderWindow.value = { start: i, end: i + 5 };
      await s.media.preloadChatVideos();
      await flushPromises();
    }
    expect(s.resolve).toHaveBeenCalledTimes(150);
    expect(s.media.videoCoverRetries.size).toBeLessThanOrEqual(64);
    expect(vi.getTimerCount()).toBe(1);
    s.session.isChatActive = () => false;
    s.media.pauseChatVideos();
    expect(vi.getTimerCount()).toBe(0);
    s.session.isChatActive = () => true;
    s.timeline.chatRenderWindow.value = { start: 0, end: 5 };
    await s.media.preloadChatVideos();
    await vi.advanceTimersByTimeAsync(60000);
    expect(s.resolve).toHaveBeenCalledTimes(150);
    s.media.releaseChatVideos();
    expect(s.media.videoCoverRetries.size).toBe(0);
  } finally { vi.useRealTimers(); }
});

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
  await flushPromises();
  expect(s.play).toHaveBeenCalledOnce();
  expect(s.media.overlayVideoId.value).toBe(id);
  expect(s.media.overlayVideoSrc.value).toBe("stream");
  expect(s.requestFullScreen).not.toHaveBeenCalled();
  s.media.handleVideoPlaying(id);
  s.overlayControl.startChatVideoBackSwipe({ touches: [{ clientX: 100, clientY: 140 }] });
  s.overlayControl.finishChatVideoBackSwipe({ type: "touchend", changedTouches: [{ clientX: 102, clientY: 370 }] });
  expect(s.media.overlayVideoId.value).toBe("");
  expect(s.overlayControl.exitChatVideoFullscreenOnBack()).toBe(false);
  expect(s.pause).toHaveBeenCalledOnce();
  if (platform === "APP-ANDROID") expect(s.releaseAwake).toHaveBeenCalledWith("chatVideoPlayer-v");
  else expect(s.setKeepScreenOn).toHaveBeenLastCalledWith({ keepScreenOn: false });
  await flushPromises();
  expect(s.row.videoPlayUrl).toBe("");
  expect(s.row.videoCoverUrl).toBe("/cover.jpg");
  expect(s.media.videoStartId.value).toBe("");
  s.media.handleVideoMsgTap(s.row);
  await flushPromises();
  expect(s.play).toHaveBeenCalledTimes(2);
  s.media.pauseChatVideos();
  expect(s.overlayControl.isChatVideoFullscreen()).toBe(false);
  expect(s.row.videoPlayUrl).toBe("");
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 全屏返回时从缓存恢复被清空的封面", async platform => {
  const s = setup(platform, false, { peekLocalVideoCover: () => "/cached-cover.jpg" });
  s.row.videoCoverUrl = "/cached-cover.jpg";
  s.media.handleVideoMsgTap(s.row);
  await flushPromises();
  s.media.releaseChatWindowRow(s.row);
  expect(s.row.videoCoverUrl).toBe("");
  expect(s.overlayControl.exitChatVideoFullscreenOnBack()).toBe(true);
  expect(s.row.videoCoverUrl).toBe("/cached-cover.jpg");
  expect(s.resolve).not.toHaveBeenCalled();
  expect(s.pause).toHaveBeenCalledOnce();
});

it.each([true, false])("全屏返回只重试一次缺失封面（取帧成功：%s）", async success => {
  const s = setup("APP-ANDROID", false, { peekLocalVideoAspect: () => 16 / 9 });
  s.row.videoDuration = 10;
  const retriedCover = success ? "/recovered-cover.jpg" : "";
  s.resolve.mockResolvedValueOnce("").mockResolvedValueOnce(retriedCover);
  await s.media.preloadChatVideos();
  await flushPromises();
  expect(s.row.videoCoverUrl).toBe("");
  expect(s.resolve).toHaveBeenCalledOnce();
  s.media.handleVideoMsgTap(s.row);
  await flushPromises();
  expect(s.overlayControl.exitChatVideoFullscreenOnBack()).toBe(true);
  await flushPromises();
  await s.media.preloadChatVideos();
  expect(s.row.videoCoverUrl).toBe(retriedCover);
  expect(s.resolve).toHaveBeenCalledTimes(2);
  expect(s.play).toHaveBeenCalledOnce();
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 缓冲时关闭后，迟到的 waiting、挂载重试和播放事件不会重开视频或常亮", async platform => {
  const s = setup(platform);
  s.media.handleVideoMsgTap(s.row);
  expect(s.overlayControl.exitChatVideoFullscreenOnBack()).toBe(true);
  await Promise.resolve();
  s.media.handleVideoWaiting(s.row.msgId);
  for (const [fn] of s.timer.mock.calls) fn();
  s.media.handleVideoPlaying(s.row.msgId);
  expect(s.play).not.toHaveBeenCalled();
  expect(s.setKeepScreenOn).not.toHaveBeenCalledWith({ keepScreenOn: true });
  expect(s.keepAwake).not.toHaveBeenCalled();
  expect(s.media.overlayVideoSrc.value).toBe("");
  expect(s.media.videoStartId.value).toBe("");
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
  await flushPromises();
  expect(build).toHaveBeenCalledTimes(1);
  pending.shift()!("/tmp/cover-two.jpg", 12.5);
  await flushPromises();
  expect(build).toHaveBeenCalledTimes(2);
  expect(rows[1].videoCoverUrl).toBe("/tmp/cover-two.jpg");
  pending.shift()!("/tmp/cover-one.jpg", 4);
  await flushPromises();
  expect(rows[0].videoCoverUrl).toBe("/tmp/cover-one.jpg");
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
  await flushPromises();
  expect(s.media.videoLoadingId.value).toBe(s.row.msgId);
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
    timeline: { messages: ref([row]), chatRenderWindow: ref({ start: 0, end: 1 }), chatScrolling: ref(false), chatRenderProtected: ref(false),
      historyDiagnostics: { listInstance: "test" } } });
  media.scheduleChatMediaRefresh = vi.fn();
  media.refreshVideoCovers();
  await flushPromises();
  expect(finish).toBeTypeOf("function");
  media.releaseChatVideos();
  expect(trace).toHaveBeenCalledWith("chat_video", "/pages/message/chat", expect.stringContaining("stage=release"));
  finish("/tmp/old-cover.jpg");
  await flushPromises();
  expect(remove).toHaveBeenCalledWith("/tmp/old-cover.jpg");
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

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("delivers one %s tap when the native element appears after nextTick without waiting", async platform => {
  const s = setup(platform);
  s.row.videoPlayUrl = "";
  s.element.mockReturnValueOnce(null);
  s.media.handleVideoMsgTap(s.row);
  await flushPromises();
  expect(s.element).toHaveBeenCalledOnce();
  expect(s.play).not.toHaveBeenCalled();
  const mounted = s.timer.mock.calls.find(([, delay]) => delay < 1000)![0];
  mounted();
  expect(s.play).toHaveBeenCalledOnce();
  s.media.handleVideoPlaying(s.row.msgId);
  mounted();
  expect(s.play).toHaveBeenCalledOnce();
});

it.each(["解析中", "挂载中"])("Android %s同一视频行换实例后仍能一次点击全屏起播", async stage => {
  const s = setup("APP-ANDROID");
  if (stage === "解析中") s.row.videoPlayUrl = "";
  s.media.handleVideoMsgTap(s.row);
  const next = Object.assign(new ImMsgRow(), { msgId: s.row.msgId, videoUrl: s.row.videoUrl });
  s.media.view.timeline.messages.value = [next];
  s.media.view.timeline.chatRowBindingOf = (row: unknown) => row === next ? 2 : 0;
  s.media.releaseChatWindowRow(s.row);
  await flushPromises();
  expect(s.overlayControl.isChatVideoFullscreen()).toBe(true);
  expect(s.play).toHaveBeenCalledOnce();
  s.media.handleVideoPlaying(next.msgId);
  expect(s.media.videoStartId.value).toBe("");
  expect(s.keepAwake).toHaveBeenCalledOnce();
  expect(s.overlayControl.exitChatVideoFullscreenOnBack()).toBe(true);
  expect(next.videoPlayUrl).toBe("");
});

it("Android 解析期间视频真正离窗，旧点击不能打开全屏", async () => {
  const s = setup("APP-ANDROID");
  s.row.videoPlayUrl = "";
  s.media.handleVideoMsgTap(s.row);
  s.media.view.timeline.chatRowBindingOf = () => 0;
  s.media.releaseChatWindowRow(s.row);
  await flushPromises();
  expect(s.play).not.toHaveBeenCalled();
  expect(s.overlayControl.isChatVideoFullscreen()).toBe(false);
});

it("Android 解析中改点另一条视频，先前的地址返回不抢全屏", async () => {
  const s = setup("APP-ANDROID");
  s.row.videoPlayUrl = "";
  const other = Object.assign(new ImMsgRow(), { msgId: "other", videoUrl: "/api/f/s3/other.mp4", videoPlayUrl: "/other.mp4" });
  s.media.view.timeline.messages.value.push(other);
  s.media.handleVideoMsgTap(s.row);
  s.media.handleVideoMsgTap(other);
  await flushPromises();
  expect(s.play).toHaveBeenCalledOnce();
  expect(s.media.overlayVideoId.value).toBe("other");
  expect(s.media.overlayVideoSrc.value).toBe("/other.mp4");
  s.media.handleVideoPlaying("other");
  expect(s.overlayControl.exitChatVideoFullscreenOnBack()).toBe(true);
  s.media.handleVideoMsgTap(s.row);
  await flushPromises();
  expect(s.media.overlayVideoId.value).toBe("v");
  expect(s.play).toHaveBeenCalledTimes(2);
});

it("Android 分段地址失效时切直链，每次手动点播最多自动重试一次", async () => {
  const s = setup("APP-ANDROID");
  s.row.videoPlayUrl = "";
  for (let i = 1; i <= 2; i++) {
    s.media.handleVideoMsgTap(s.row);
    await flushPromises();
    expect(s.media.overlayVideoSrc.value).toContain("/play/");
    s.media.handleVideoError(s.row.msgId);
    await flushPromises();
    expect(s.media.overlayVideoSrc.value).toContain("?ak=stream");
    expect(s.play).toHaveBeenCalledTimes(i * 2);
    s.media.handleVideoError(s.row.msgId);
    await flushPromises();
    expect(s.overlayControl.isChatVideoFullscreen()).toBe(false);
    expect(s.showToast).toHaveBeenCalledTimes(i);
  }
});

it("Android 首次解析为空后可重新点播，不复用失败结果", async () => {
  const s = setup("APP-ANDROID");
  s.row.videoPlayUrl = "";
  s.address.mockResolvedValueOnce("");
  s.sign.mockResolvedValueOnce("");
  s.media.handleVideoMsgTap(s.row);
  await flushPromises();
  expect(s.showToast).toHaveBeenCalledOnce();
  s.media.handleVideoMsgTap(s.row);
  await flushPromises();
  expect(s.play).toHaveBeenCalledOnce();
  expect(s.overlayControl.isChatVideoFullscreen()).toBe(true);
});

it("Android 首次补播还没有原生节点，挂载后起播，退出后不再重试", async () => {
  const s = setup("APP-ANDROID");
  s.element.mockReturnValueOnce(null).mockReturnValueOnce(null);
  s.media.handleVideoMsgTap(s.row);
  await flushPromises();
  const mounts = () => s.timer.mock.calls.filter(([, delay]) => delay < 1000);
  mounts()[0][0]();
  expect(s.play).not.toHaveBeenCalled();
  expect(mounts()).toHaveLength(2);
  mounts()[1][0]();
  expect(s.play).toHaveBeenCalledOnce();
  s.overlayControl.exitChatVideoFullscreenOnBack();
  mounts()[1][0]();
  expect(s.play).toHaveBeenCalledOnce();
});

it("recovers a silent iOS range player once and ignores the timeout after play", async () => {
  const s = setup("APP-IOS");
  s.row.videoPlayUrl = "";
  s.media.handleVideoMsgTap(s.row);
  await flushPromises();
  expect(s.play).toHaveBeenCalledOnce();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    s.timer.mock.calls[0][0]();
    await flushPromises();
    expect(s.play).toHaveBeenCalledTimes(2);
    expect(s.address).toHaveBeenCalledOnce();
    expect(s.row.videoPlayUrl).toContain("?ak=stream");
    s.media.handleVideoPlaying(s.row.msgId);
    s.timer.mock.calls.find(([, delay]) => delay === 15000)![0]();
    expect(s.sign).toHaveBeenCalledOnce();
    expect(s.row.videoStarting).toBe(false);
    expect(s.row.videoPlayUrl).toContain("?ak=stream");
  } finally { log.mockRestore(); }
});

it("transfers a tap across upload confirmation and recovers a silent local player", async () => {
  const s = setup("APP-ANDROID");
  Object.assign(s.row, { videoLocalSource: "/cache/upload.mp4", videoPlayUrl: "" });
  // 确认时列表仍在滚动，封面排队不能耽误已经发生的点播。
  s.media.view.timeline.chatScrolling = ref(true);
  s.media.videoStartId.value = "local-1";
  s.media.continueSentVideo("local-1", s.row);
  await flushPromises();
  expect(s.media.overlayVideoId.value).toBe(s.row.msgId);
  expect(s.play).toHaveBeenCalledOnce();
  expect(s.media.videoStartId.value).toBe(s.row.msgId);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    s.timer.mock.calls[0][0]();
    await flushPromises();
    expect(s.play).toHaveBeenCalledTimes(2);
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
  await flushPromises();
  expect(s.play).toHaveBeenCalledOnce();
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
  await flushPromises();
  expect(s.play).toHaveBeenCalledOnce();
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
    s.media.handleVideoMsgTap(s.row);
    await flushPromises();
    expect(s.play).toHaveBeenCalledOnce();
    expect(s.overlayControl.isChatVideoFullscreen()).toBe(true);
    s.media.handleVideoPlaying(s.row.msgId);
    expect(s.sign).not.toHaveBeenCalled();
    expect(s.downloadFile).not.toHaveBeenCalled();
  });

  it("retains one tap through a delayed mount and consumes it before manual replay", async () => {
    const s = setup(platform);
    s.row.videoPlayUrl = "";
    s.element.mockReturnValueOnce(null);
    s.media.handleVideoMsgTap(s.row);
    await flushPromises();
    expect(s.element).toHaveBeenCalled();
    expect(s.row.videoPlayUrl).toContain("/play/");
    // A missing element on the first render must not consume the tap.
    expect(s.media.videoStartId.value).toBe(s.row.msgId);
    expect(s.row.videoStarting).toBe(true);
    s.media.handleVideoWaiting(s.row.msgId);
    s.media.handleVideoWaiting(s.row.msgId);
    expect(s.play).toHaveBeenCalledOnce();
    s.play.mockClear();
    s.media.handleVideoPlaying(s.row.msgId);
    expect(s.media.videoStartId.value).toBe("");
    expect(s.overlayControl.isChatVideoFullscreen()).toBe(true);
    s.media.handleVideoEnded(s.row.msgId);
    s.media.handleVideoWaiting(s.row.msgId);
    expect(s.pause).toHaveBeenCalledOnce();
    expect(s.seek).not.toHaveBeenCalled();
    expect(s.play).not.toHaveBeenCalled();
    expect(s.media.overlayVideoId.value).toBe(s.row.msgId);
    s.media.toggleOverlayPlayback(s.row.msgId);
    expect(s.play).toHaveBeenCalledOnce();
    s.media.handleVideoPlaying(s.row.msgId);
    s.overlayControl.exitChatVideoFullscreenOnBack();
    expect(s.row.videoPlayUrl).toBe("");
    const replays = s.play.mock.calls.length;
    s.media.handleVideoMsgTap(s.row);
    await flushPromises();
    expect(s.play.mock.calls.length).toBeGreaterThan(replays);
  });

  it("keeps the overlay during scrubbing and cancels a partial swipe on close", async () => {
    const s = setup(platform);
    const touch = (clientY: number) => [{ clientX: 90, clientY }];
    const control = s.overlayControl;
    s.media.handleVideoMsgTap(s.row);
    await flushPromises();
    expect(s.play).toHaveBeenCalledOnce();
    s.media.handleVideoPlaying(s.row.msgId);
    control.startChatVideoBackSwipe({ touches: touch(660) });
    control.finishChatVideoBackSwipe({ type: "touchend", changedTouches: touch(760) });
    expect(control.isChatVideoFullscreen()).toBe(true);
    control.startChatVideoBackSwipe({ touches: touch(140) });
    expect(control.exitChatVideoFullscreenOnBack()).toBe(true);
    s.media.handleVideoMsgTap(s.row);
    await flushPromises();
    expect(s.play).toHaveBeenCalledTimes(2);
    control.finishChatVideoBackSwipe({ type: "touchend", changedTouches: touch(340) });
    expect(control.isChatVideoFullscreen()).toBe(true);
    s.media.releaseChatVideos();
    expect(control.isChatVideoFullscreen()).toBe(false);
  });

  it("plays a just-sent video before its index or cover is ready and falls back on the same tap", async () => {
    const s = setup(platform);
    const path = "/tmp/sent.mp4";
    Object.assign(s.row, { local: true, videoLocalSource: path, videoPlayUrl: "", videoCoverUrl: "", videoCoverLoading: true });
    s.media.view.timeline.chatRowIndices.clear();
    s.media.handleVideoMsgTap(s.row);
    expect(s.row.videoCoverLoading).toBe(false);
    await flushPromises();
    expect(s.play).toHaveBeenCalledOnce();
    expect(s.row.videoPlayUrl).toBe(path);
    expect(s.lookup).not.toHaveBeenCalled();
    expect(s.address).not.toHaveBeenCalled();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      s.media.handleVideoError(s.row.msgId);
      await flushPromises();
      expect(s.play).toHaveBeenCalledTimes(2);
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
    await flushPromises();
    expect(s.play).toHaveBeenCalledOnce();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      s.media.handleVideoError(s.row.msgId, { detail: { errCode: 100001, errMsg: "network error" } });
      await flushPromises();
      expect(s.play).toHaveBeenCalledTimes(2);
      expect(s.showToast).not.toHaveBeenCalled();
      expect(s.row.videoPlayUrl).toContain(platform === "APP-HARMONY" ? "/play/" : "?ak=stream");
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
    await flushPromises();
    expect(s.row.videoPlayUrl).toContain("/play/");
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
    s.media.refreshVideoCovers = vi.fn();
    s.media.handleVideoPaused(s.row.msgId);
    expect(s.media.refreshVideoCovers).not.toHaveBeenCalled();
    expect(s.row.videoStarting).toBe(false);
    s.play.mockClear();
    // 微信式点按即全屏：挂载行 tap 经 nextTick 异步起播。
    s.media.handleVideoMsgTap(s.row);
    await flushPromises();
    expect(s.play).toHaveBeenCalledOnce();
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

it.each(["APP-HARMONY", "APP-IOS", "APP-ANDROID"])("%s 高清封面未生成时仅回读本账号旧封面，账号切换后丢弃结果", async platform => {
  let stamp = "one";
  const lookup = vi.fn(async () => "/old.jpg");
  const resolve = vi.fn(async () => "");
  const write = vi.fn();
  const { loadVideoCover } = loadVideoCovers({
    resolveLocalMediaFile: resolve,
    lookupLocalMediaFile: lookup,
    peekLocalVideoAspect: (_url: string, _group: string, _path: string, legacy: boolean) => legacy ? 9 / 16 : 0,
    peekLocalVideoDuration: (_url: string, _group: string, _path: string, legacy: boolean) => legacy ? 13 : 0,
    rememberLocalVideoMetadata: write,
    getImSessionStamp: () => stamp,
  }, platform);
  const start = () => loadVideoCover("/video", "group", {}, () => true, new Set(), "", "", 0, vi.fn());
  for (const failure of ["empty", "offline"]) {
    if (failure === "offline") resolve.mockRejectedValueOnce(new Error("offline"));
    expect(await start()).toMatchObject({ path: "/old.jpg", duration: 13, aspect: 9 / 16 });
  }
  expect(write).not.toHaveBeenCalled();
  expect(lookup).toHaveBeenCalledWith("/video", "video", "group", platform === "APP-HARMONY" ? "video-cover-v2" : "video-cover-v1");
  lookup.mockImplementationOnce(async () => { stamp = "two"; return "/old.jpg"; });
  expect(await start()).toBeNull();
});

it("delays cover feedback, keeps metadata on frame failure and discards timed-out frames", async () => {
  vi.useFakeTimers();
  const loading = vi.fn();
  const remove = vi.fn();
  let finish!: (path: string, seconds: number) => void;
  const { loadVideoCover } = loadVideoCovers({
    getImSessionStamp: () => "session", deleteVideoCover: remove,
    lookupLocalMediaFile: async () => "",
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
  await flushPromises();
  expect(s.play).toHaveBeenCalledOnce();
  expect(s.row.videoPlayUrl).toContain(complete ? "/play/" : "?ak=stream");
  expect(s.sign).toHaveBeenCalledTimes(complete ? 0 : 1);
  if (!complete) {
    s.media.handleVideoError(s.row.msgId);
    await flushPromises();
    expect(s.media.overlayVideoSrc.value).toContain("/play/");
    expect(s.play).toHaveBeenCalledTimes(2);
  }
  expect(s.downloadFile).not.toHaveBeenCalled();
});
