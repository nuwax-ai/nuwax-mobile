import { ImMsgAtt, ImMsgRow, ImRichLine } from "../../pages/message/components/chat-view-model/message-types.uts";
import { expect, it, vi } from 'vitest';
import { loadUtsClass } from './runtimeHarness';
import { chatTimelineImports } from './chatTimelineHarness';
import { applyChatRichText } from '../../pages/message/components/chat-view-model/message-rich-text.uts';

function fixture(cached: unknown[] | null, cachedHasMore: boolean | null = null, scope: Record<string, unknown> = {}, platform = 'APP-ANDROID') {
  const bottom = vi.fn();
  const history = vi.fn(async () => {});
  let finish: () => void = () => {};
  const sync = vi.fn(() => new Promise<void>(resolve => finish = resolve));
  const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
    ...chatTimelineImports,
    getCachedChatRecords: () => cached,
    getCachedChatHasMore: () => cachedHasMore,
    createListDiagnosticPerformance: () => ({ startData: () => 0, timedDataReady: vi.fn() }),
    setChatNewMsgTipCount: vi.fn(),
    ...scope,
  }, platform);
  const timeline = new Timeline({
    session: { convId: { value: 'a' }, myUserId: { value: 'self' }, members: { value: [] }, isChatCurrent: () => true, chatUiTimerCount: () => 0 },
    delivery: { chatOutbox: { restoreFailedRows: vi.fn() } },
    gestures: { pullEntryDialog: false },
    realtime: { reportReadIfNeeded: vi.fn(), refreshReadStatus: vi.fn(), readInfoCount: () => 0 },
  });
  timeline.mergeSyncedMessages = vi.fn();
  timeline.scrollToBottom = bottom;
  timeline.loadHistory = history;
  timeline.silentSyncLatest = sync;
  return {
    initHistory: () => timeline.initHistory(), userTookOver: () => { timeline.entryFollowLatest = false; },
    bottom, history, finish: () => finish(), timeline,
  };
}
it('鸿蒙普通缓存重进不等首帧，搜索定位和未命中缓存的首进先让页面绘制', async () => {
  let releasePaint: () => void = () => {};
  const paint = new Promise<void>(resolve => releasePaint = resolve);
  function make(cached: unknown[] | null) {
    const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
      ...chatTimelineImports,
      getCachedChatRecords: () => cached,
      createListDiagnosticPerformance: () => ({ startData: () => 0, timedDataReady: vi.fn() }),
      setChatNewMsgTipCount: vi.fn(),
    }, 'APP-HARMONY');
    const media = { waitHarmonyFirstPaint: vi.fn(() => paint) };
    const timeline = new Timeline({
      session: { convId: { value: 'a' }, myUserId: { value: 'self' }, members: { value: [] }, isChatCurrent: () => true, chatUiTimerCount: () => 0 },
      delivery: { chatOutbox: { restoreFailedRows: vi.fn() } },
      gestures: { pullEntryDialog: false },
      realtime: { reportReadIfNeeded: vi.fn(), refreshReadStatus: vi.fn(), readInfoCount: () => 0 },
      media,
    });
    timeline.mergeSyncedMessages = vi.fn();
    timeline.scrollToBottom = vi.fn();
    timeline.loadHistory = vi.fn(async () => {});
    timeline.silentSyncLatest = vi.fn(async () => {});
    return { timeline, media };
  }
  const cached = make([{ msgId: 'cached' }]);
  await cached.timeline.initHistory();
  expect(cached.timeline.entryResolved.value).toBe(true);
  expect(cached.timeline.entryFromCache.value).toBe(true);
  expect(cached.media.waitHarmonyFirstPaint).not.toHaveBeenCalled();
  expect(cached.timeline.scrollToBottom).toHaveBeenCalledTimes(1);

  const target = [{ msgId: 'hit', seq: 12 }];
  for (const records of [target, null]) {
    const { timeline: push, media } = make(records);
    push.pushEntry = true;
    push.pendingJumpId = 'hit';
    push.beginLocateLoading = vi.fn();
    const pendingPush = push.initHistory();
    if (records != null) {
      await pendingPush;
      expect(push.mergeSyncedMessages).toHaveBeenCalledWith(target);
      expect(push.silentSyncLatest).toHaveBeenCalledOnce();
      expect(push.scrollToBottom).not.toHaveBeenCalled();
    } else {
      expect(media.waitHarmonyFirstPaint).toHaveBeenCalledOnce();
      expect(push.loadHistory).not.toHaveBeenCalled();
    }
  }
  const search = make(target).timeline;
  const closed = make(target).timeline;
  for (const t of [search, closed]) {
    t.pendingJumpId = 'hit';
    t.beginLocateLoading = vi.fn();
  }
  const entering = search.initHistory();
  const leaving = closed.initHistory();
  closed.view.session.isChatCurrent = () => false;
  expect(search.mergeSyncedMessages).not.toHaveBeenCalled();

  const network = make(null);
  const pending = network.timeline.initHistory();
  await Promise.resolve();
  await Promise.resolve();
  expect(network.media.waitHarmonyFirstPaint).toHaveBeenCalledTimes(1);
  expect(network.timeline.entryResolved.value).toBe(false);
  expect(network.timeline.entryFromCache.value).toBe(false);
  releasePaint();
  await Promise.all([pending, entering, leaving]);
  expect(search.entryFromCache.value).toBe(true);
  expect(search.mergeSyncedMessages).toHaveBeenCalledWith(target);
  expect(search.silentSyncLatest).toHaveBeenCalledOnce();
  expect(search.scrollToBottom).not.toHaveBeenCalled();
  expect(closed.mergeSyncedMessages).not.toHaveBeenCalled();
  expect(closed.silentSyncLatest).not.toHaveBeenCalled();
  expect(network.timeline.entryResolved.value).toBe(true);
  expect(network.timeline.entryFromCache.value).toBe(false);
  expect(network.timeline.loadHistory).toHaveBeenCalledWith(0);
});
it.each([
  [1, 12, [10, 11, 12], true],
  [3, 12, [10, 11, 12], true],
  [4, 13, [9, 10, 11, 12], false],
  [1, 13, [10, 11, 12], false],
  [3, 12, [9, 10, 12], false],
  [1, 0, [10, 11, 12], false],
] as const)('未读 %i 条，列表最新序号 %i，缓存 %j，提前贴底 %s', async (count, latest, seqs, fast) => {
  const f = fixture([{ msgId: 'cached' }]);
  const t = f.timeline;
  t.entryUnreadSnapshot = count;
  t.entryLastMsgSeq = latest;
  t.unreadViewportRead = true;
  t.mergeSyncedMessages = () => {
    t.messages.value = seqs.map(seq => Object.assign(new ImMsgRow(), { msgId: String(seq), seq }));
  };
  const pending = f.initHistory();
  await Promise.resolve();
  expect(f.bottom).toHaveBeenCalledTimes(fast ? 1 : 0);
  expect(t.view.realtime.reportReadIfNeeded).not.toHaveBeenCalled();
  f.finish();
  await pending;
  expect(t.unreadViewportRead).toBe(!fast);
  expect(t.entryUnreadSnapshot).toBe(count);
  expect(t.unreadDividerMsgId.value).toBe('');
  expect(f.bottom).toHaveBeenCalledTimes(fast ? 1 : 0);
  expect(t.view.realtime.reportReadIfNeeded).toHaveBeenCalledWith(12);
});
it.each([3, 4])('最新服务端页本身跳号时，重进按 %i 条真实可见消息定位，不等再次同步', async n => {
  const cache = loadUtsClass('utils/im/imChatCache.uts',
    '({ getCachedChatRecords, setCachedChatRecords, isRecentServerChatPage })',
    { getImSessionStamp: () => 'me' });
  const records = [16, 14, 13, 12, 11].map(seq => ({ convId: 'a', seq, msgId: String(seq) }));
  cache.setCachedChatRecords('a', n === 3 ? records : records.slice().reverse(), true);
  const f = fixture(cache.getCachedChatRecords('a'), true, {
    isRecentServerChatPage: cache.isRecentServerChatPage,
    ...loadUtsClass('pages/message/components/chat-view-model/message-record.uts', '({readNumber, readString})', {}),
  });
  const t = f.timeline;
  Object.assign(t, { entryUnreadSnapshot: n, entryLastMsgSeq: 16, unreadViewportRead: true });
  const place = t.scrollToAnchorWithSettle = vi.fn();
  t.mergeSyncedMessages = () => {
    t.messages.value = records.slice().reverse().map(r => Object.assign(new ImMsgRow(), r));
  };
  const pending = f.initHistory();
  await Promise.resolve();
  if (n === 3) expect(f.bottom).toHaveBeenCalledOnce();
  else expect(place).toHaveBeenCalledWith('msg-12');
  expect(t.view.realtime.reportReadIfNeeded).not.toHaveBeenCalled();
  f.finish();
  await pending;
  expect(t.unreadDividerMsgId.value).toBe(n === 4 ? '12' : '');
  expect(t.view.realtime.reportReadIfNeeded).toHaveBeenCalledWith(16);
});

it('原页仍有中间消息而渲染行缺失时，不能把本地缺条当作服务端跳号', async () => {
  const records = [16, 15, 14, 13].map(seq => ({ convId: 'a', seq, msgId: String(seq) }));
  const f = fixture(records, true, {
    isRecentServerChatPage: () => true,
    ...loadUtsClass('pages/message/components/chat-view-model/message-record.uts', '({readNumber, readString})', {}),
  });
  const t = f.timeline;
  Object.assign(t, { entryUnreadSnapshot: 3, entryLastMsgSeq: 16, unreadViewportRead: true });
  t.mergeSyncedMessages = () => {
    t.messages.value = [13, 14, 16].map(seq => Object.assign(new ImMsgRow(), { msgId: String(seq), seq }));
  };
  const pending = f.initHistory();
  await Promise.resolve();
  expect(f.bottom).not.toHaveBeenCalled();
  expect(t.unreadViewportRead).toBe(true);
  f.finish();
  await pending;
});

it('跳号页只信当前账号最近拉取的同一份缓存，不信磁盘、已失效、已过期或被替换的页', () => {
  const records = [{ convId: 'a', seq: 16, msgId: '16' }];
  let account = 'one';
  const cache = loadUtsClass('utils/im/imChatCache.uts',
    '({getCachedChatRecords, setCachedChatRecords, invalidateCachedChatRecords, isRecentServerChatPage})',
    { getImSessionStamp: () => account, readChatSnapshot: () => ({ records, hasMore: true }) });
  const valid = (page: unknown) => cache.isRecentServerChatPage('a', page);
  const fresh = () => {
    cache.setCachedChatRecords('a', records, true);
    return cache.getCachedChatRecords('a');
  };
  vi.useFakeTimers();
  try {
    expect(valid(cache.getCachedChatRecords('a'))).toBe(false);
    const page = fresh();
    expect(valid(page)).toBe(true);
    vi.advanceTimersByTime(61000);
    expect(valid(page)).toBe(false);
    const replaced = fresh();
    const removed = fresh();
    expect(valid(replaced)).toBe(false);
    cache.invalidateCachedChatRecords('a');
    expect(valid(removed)).toBe(false);
    const old = fresh();
    account = 'two';
    expect(valid(old)).toBe(false);
  } finally { vi.useRealTimers(); }
});

it('缓存尾部完整时先钉住首条未读，同步新增消息不挪动分隔线', async () => {
  const f = fixture([{msgId: 'cached'}]);
  const t = f.timeline;
  Object.assign(t, { entryUnreadSnapshot: 4, entryLastMsgSeq: 12, unreadViewportRead: true });
  const place = t.scrollToAnchorWithSettle = vi.fn();
  t.mergeSyncedMessages = () => {
    t.messages.value = [8, 9, 10, 11, 12].map(seq => Object.assign(new ImMsgRow(), {msgId: String(seq), seq}));
  };
  const pending = f.initHistory();
  await Promise.resolve();
  expect(place).toHaveBeenCalledWith('msg-9');
  expect(t.unreadDividerMsgId.value).toBe('9');
  expect(t.view.realtime.reportReadIfNeeded).not.toHaveBeenCalled();
  t.messages.value.push(Object.assign(new ImMsgRow(), {msgId: '13', seq: 13}));
  f.finish();
  await pending;
  await t.locateFirstUnread();
  expect(place).toHaveBeenCalledOnce();
  expect(t.unreadDividerMsgId.value).toBe('9');
  expect(f.bottom).not.toHaveBeenCalled();
});

it('opens cached chats at the latest message, then follows fresh sync', async () => {
  const f = fixture([{msgId:'cached'}]);
  await f.initHistory();
  expect(f.bottom).toHaveBeenCalledTimes(1);
  expect(f.history).not.toHaveBeenCalled();
  f.timeline.messages.value = [new ImMsgRow()];
  f.finish(); await Promise.resolve();
  expect(f.bottom).toHaveBeenCalledTimes(2);
});
it.each([true, false, null])('restores cached pagination metadata: %s', async hasMore => {
  const f = fixture([{msgId:'cached'}], hasMore);
  await f.initHistory();
  expect(f.timeline.hasMore.value).toBe(hasMore ?? true);
  f.finish();
});
it('stops a pending sync jump after the user starts reading history, but still allows an explicit jump', async () => {
  vi.useFakeTimers();
  try {
    const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
      ...chatTimelineImports, nextTick: (fn: () => void) => Promise.resolve().then(fn),
      createListDiagnosticPerformance: () => ({}),
    }, 'APP-ANDROID');
    const timeline = new Timeline({ session: { isChatCurrent: () => true, isChatActive: () => true } });
    timeline.listSettled.value = true;
    timeline.silentSyncLatest = vi.fn(async () => { timeline.messages.value = [new ImMsgRow()]; });
    timeline.resetNewMsgTipForEntry = vi.fn();
    timeline.putChatAnchorInWindow = vi.fn();
    timeline.scheduleJumpLatestCheck = vi.fn();
    const writes: string[] = [];
    let anchor = '';
    Object.defineProperty(timeline.scrollAnchor, 'value', {
      get: () => anchor,
      set: (value: string) => { anchor = value; if (value) writes.push(value); },
    });
    await timeline.settleAfterSync(true);
    await vi.advanceTimersByTimeAsync(40);
    timeline.entryFollowLatest = false;
    await vi.advanceTimersByTimeAsync(150);
    expect(writes).toEqual(['chat-bottom']);

    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(160);
    expect(writes).toEqual(['chat-bottom', 'chat-bottom', 'chat-bottom']);
  } finally {
    vi.useRealTimers();
  }
});

function entryLayout(platform: string, bottomTop: () => number | null, session: Record<string, unknown> = {},
  lastRow?: () => { top: number, height: number } | null, scope: Record<string, unknown> = {}) {
  const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
    ...chatTimelineImports, nextTick: (fn: () => void) => Promise.resolve().then(fn),
    createListDiagnosticPerformance: () => ({}),
    uni: { ...chatTimelineImports.uni, getElementById: (id: string) => {
      if (id === 'im-chat-body') return { getBoundingClientRect: () => ({ top: 100, height: 600 }) };
      if (id.startsWith('msg-')) {
        const rect = lastRow?.();
        return rect ? { getBoundingClientRect: () => rect } : null;
      }
      const top = bottomTop();
      return id === 'chat-bottom' && top != null ? { getBoundingClientRect: () => ({ top, height: 2 }) } : null;
    } },
    ...scope,
  }, platform);
  const timeline = new Timeline({ gestures: { pullEntryDialog: false }, session: { isChatActive: () => true, allowsHiddenEntrySettle: () => false, ...session } });
  timeline.messages.value = [new ImMsgRow()];
  timeline.putChatAnchorInWindow = vi.fn();
  timeline.scheduleJumpLatestCheck = vi.fn();
  return timeline;
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 视频补取只覆盖可见行，贴底时兼容尚未上报的滚动位置", platform => {
  const t = entryLayout(platform, () => null);
  t.messages.value = Array.from({ length: 6 }, () => new ImMsgRow());
  t.chatRowOffsets.replace([100, 100, 100, 100, 100, 100]);
  t.chatRenderWindow.value.end = 6;
  t.chatViewport = 200;
  t.entryFollowLatest = true;
  const visible = () => [0, 1, 2, 3, 4, 5].filter(index => t.videoRowInViewport(index));
  expect(visible()).toEqual([4, 5]);
  t.entryUserTouched = true;
  t.chatRowsOrigin = 40;
  t.chatLastScrollTop = 190;
  expect(visible()).toEqual([1, 2, 3]);
  t.chatLastScrollTop = 240;
  expect(visible()).toEqual([2, 3]);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 下拉首屏等待正文高度稳定，松手不重复滚底，晚到的撑高仍补位", async platform => {
  vi.useFakeTimers();
  try {
    let height = 900;
    let bottom = 698;
    const body = { get scrollHeight() { return height; }, getBoundingClientRect: () => ({ top: 100, height: 600 }) };
    const end = { getBoundingClientRect: () => ({ top: bottom, height: 2 }) };
    const row = { getBoundingClientRect: () => ({ top: bottom - 56, height: 56 }) };
    const t = entryLayout(platform, () => bottom, { scheduleChatUiTimeout: setTimeout }, undefined, {
      uni: { ...chatTimelineImports.uni, getElementById: (id: string) =>
        id === "im-chat-body" ? body : id === "chat-bottom" ? end : id.startsWith("msg-") ? row : null },
    });
    t.view.gestures = { pullEntryDialog: true, resetStageSwipe: vi.fn(), pageTouchResetTimer: 0 };
    t.historyDiagnostics.scroll = vi.fn();
    t.updateChatWindow = vi.fn();
    t.historyGaps.prefetchVisible = vi.fn();
    t.scrollToBottom();
    await vi.advanceTimersByTimeAsync(20);
    t.handleChatScroll({ detail: { scrollTop: 300, deltaY: 300 } });
    expect(t.listSettled.value).toBe(false);
    height += 100; // 上方长文撑开，原生仍跟随底部，末行位置不变。
    await vi.advanceTimersByTimeAsync(20);
    expect(t.listSettled.value).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(t.listSettled.value).toBe(true);

    const scroll = vi.spyOn(t, "scrollToBottom");
    t.preparePullEntryCommit();
    await vi.advanceTimersByTimeAsync(40);
    expect(scroll).not.toHaveBeenCalled();
    t.preparePullEntryCommit();
    bottom += 50;
    await vi.advanceTimersByTimeAsync(40);
    expect(scroll).toHaveBeenCalledExactlyOnceWith(true);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["APP-ANDROID", "APP-IOS"])("%s 松手沿用预加载的贴底探测，期间高度变化需重新确认", async platform => {
  vi.useFakeTimers();
  try {
    let active = false;
    let height = 800;
    const t = entryLayout(platform, () => 698, {
      isChatActive: () => active, allowsHiddenEntrySettle: () => !active, scheduleChatUiTimeout: setTimeout,
    }, undefined, {
      uni: { ...chatTimelineImports.uni, getElementById: (id: string) => id === "im-chat-body"
        ? { scrollHeight: height, getBoundingClientRect: () => ({ top: 100, height: 600 }) }
        : { getBoundingClientRect: () => ({ top: 698, height: 2 }) } },
    });
    t.view.gestures = { pullEntryDialog: true, resetStageSwipe: vi.fn(), pageTouchResetTimer: 0 };
    t.scrollToBottom();
    await vi.advanceTimersByTimeAsync(185);
    active = true;
    t.preparePullEntryCommit();
    height += 100;
    await vi.advanceTimersByTimeAsync(34);
    expect(t.listSettled.value).toBe(false);
    expect(t.putChatAnchorInWindow).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(32);
    expect(t.listSettled.value).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["APP-ANDROID", "APP-IOS"])("%s 预加载消息晚到时在松手前补位，不干扰普通隐藏页和用户上翻", async platform => {
  vi.useFakeTimers();
  try {
    let preloaded = false;
    const t = entryLayout(platform, () => 800, {
      isChatActive: () => false, allowsHiddenEntrySettle: () => preloaded,
    });
    t.listSettled.value = true;
    t.scrollAnchor.value = "chat-bottom";
    t.handleChatContentResize();
    expect(t.putChatAnchorInWindow).not.toHaveBeenCalled();
    preloaded = true;
    t.entryUserTouched = true;
    t.handleChatContentResize();
    expect(t.putChatAnchorInWindow).not.toHaveBeenCalled();
    t.entryUserTouched = false;
    t.handleChatContentResize();
    await Promise.resolve();
    t.handleChatContentResize();
    expect(t.putChatAnchorInWindow).toHaveBeenCalledExactlyOnceWith("chat-bottom");
    expect(t.scrollAnchor.value).toBe("chat-bottom");
  } finally {
    vi.useRealTimers();
  }
});

it.each(['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'])('does not move a settled text page on late sync or redundant size notifications on %s', async platform => {
  vi.useFakeTimers();
  try {
    let top = 698;
    const timeline = entryLayout(platform, () => top, { isChatCurrent: () => true }, () => ({ top: 642, height: 56 }));
    timeline.resetNewMsgTipForEntry = vi.fn();
    timeline.scheduleChatWindowMeasure = vi.fn();
    timeline.silentSyncLatest = async () => {};
    let anchor = '';
    const writes: string[] = [];
    Object.defineProperty(timeline.scrollAnchor, 'value', {
      get: () => anchor, set: (value: string) => { anchor = value; writes.push(value); },
    });
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(80);
    expect(timeline.listSettled.value).toBe(true);
    await timeline.settleAfterSync(true);
    timeline.handleChatContentResize();
    await vi.advanceTimersByTimeAsync(400);
    expect(writes).toEqual(['', 'chat-bottom']);
    top = 800;
    timeline.handleChatContentResize();
    timeline.handleChatContentResize();
    await vi.advanceTimersByTimeAsync(30);
    top = 698;
    await vi.advanceTimersByTimeAsync(400);
    expect(writes).toEqual(['', 'chat-bottom', '', 'chat-bottom']);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'])('follows asynchronous message height changes only while the entry still targets the bottom on %s', platform => {
  let top = 698;
  const timeline = entryLayout(platform, () => top);
  timeline.listSettled.value = true;
  timeline.scrollAnchor.value = 'chat-bottom';
  timeline.scrollToBottom = vi.fn();
  timeline.scheduleChatWindowMeasure = vi.fn();
  timeline.handleChatContentResize();
  expect(timeline.scrollToBottom).not.toHaveBeenCalled();
  top = 810;
  timeline.handleChatContentResize();
  expect(timeline.scrollToBottom).toHaveBeenCalledTimes(1);
  expect(timeline.scrollToBottom).toHaveBeenCalledWith(true);
  timeline.entryFollowLatest = false;
  timeline.handleChatContentResize();
  timeline.entryFollowLatest = true;
  timeline.scrollAnchor.value = 'msg-10';
  timeline.handleChatContentResize();
  timeline.scrollAnchor.value = 'chat-bottom';
  timeline.unreadLocating = true;
  timeline.handleChatContentResize();
  timeline.unreadLocating = false;
  timeline.historyLock.value = true;
  timeline.handleChatContentResize();
  timeline.historyLock.value = false;
  timeline.view.session.isChatActive = () => false;
  timeline.handleChatContentResize();
  expect(timeline.scrollToBottom).toHaveBeenCalledTimes(1);
  expect(timeline.scheduleChatWindowMeasure).toHaveBeenCalledTimes(7);
});

it.each(['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'])('%s 回到最新后收起浮钮并恢复跟随，拦截的点击不改变历史位置', platform => {
  const timeline = entryLayout(platform, () => 780);
  timeline.view.gestures = { pageTapSwallowed: () => true };
  timeline.listSettled.value = true;
  timeline.entryFollowLatest = false;
  timeline.scrollToBottom = vi.fn();
  timeline.scheduleChatWindowMeasure = vi.fn();
  timeline.showJumpLatest.value = true;
  timeline.handleJumpLatest();
  expect(timeline.showJumpLatest.value).toBe(true);
  expect(timeline.entryFollowLatest).toBe(false);
  expect(timeline.scrollToBottom).not.toHaveBeenCalled();
  timeline.view.gestures.pageTapSwallowed = () => false;
  timeline.handleJumpLatest();
  expect(timeline.showJumpLatest.value).toBe(false);
  expect(timeline.entryFollowLatest).toBe(true);
  expect(timeline.scrollToBottom).toHaveBeenCalledOnce();
  timeline.scrollAnchor.value = 'chat-bottom';
  timeline.handleChatContentResize();
  expect(timeline.scrollToBottom).toHaveBeenLastCalledWith(true);
});

it('sending a message resumes following later layout changes until the user takes over again', () => {
  const timeline = entryLayout('APP-ANDROID', () => 780);
  timeline.view.session.myUserId = { value: 'self' };
  timeline.view.session.myDisplayName = { value: 'Me' };
  timeline.view.session.myAvatar = { value: '' };
  timeline.listSettled.value = true;
  timeline.entryFollowLatest = false;
  timeline.scrollAnchor.value = 'chat-bottom';
  timeline.scrollToBottom = vi.fn();
  timeline.scheduleChatWindowMeasure = vi.fn();

  timeline.appendOutgoingMessage(new ImMsgRow());
  timeline.handleChatContentResize();
  expect(timeline.scrollToBottom).toHaveBeenCalledOnce();
  expect(timeline.scrollToBottom).toHaveBeenCalledWith(true);

  timeline.entryFollowLatest = false; // 发送后上翻历史，不应再被异步布局拉回
  timeline.handleChatContentResize();
  expect(timeline.scrollToBottom).toHaveBeenCalledOnce();
});

it.each(['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'])('%s 进群和发送时锚点被旧滚动范围截断，按新高度补齐末条', async platform => {
  vi.useFakeTimers();
  try {
    for (const sending of [false, true]) {
      let offset = 400;
      const body = {
        ...(platform === 'APP-HARMONY' ? { isConnected: true } : {}),
        scrollHeight: 1000, get scrollTop() { return offset; },
        getBoundingClientRect: () => ({ top: 100, height: 600 }),
        scrollTo: (_x: number, y: number) => { offset = Math.min(y, body.scrollHeight - 600); },
      };
      const end = { getBoundingClientRect: () => ({ top: 100 + body.scrollHeight - offset - 10, height: 10 }) };
      const timeline = entryLayout(platform, () => null, {}, undefined, {
        uni: { ...chatTimelineImports.uni, getElementById: (id: string) =>
          id === 'im-chat-body' ? body : id === 'chat-bottom' ? end : null },
      });
      timeline.listSettled.value = sending;
      timeline.entryUserTouched = sending;
      timeline.scheduleChatWindowMeasure = vi.fn();
      Object.defineProperty(timeline.resumeScrollTop, 'value', {
        get: () => offset, set: (y: number) => body.scrollTo(0, y),
      });
      timeline.scrollToBottom();
      // 锚点写入后原生列表才取得富文本视频的高度，重复写同一锚点没有滚动。
      await vi.advanceTimersByTimeAsync(60);
      body.scrollHeight += 280;
      timeline.handleChatContentResize();
      await vi.advanceTimersByTimeAsync(450);
      expect(timeline.listSettled.value).toBe(true);
      expect(offset, sending ? '发送' : '进群').toBe(680);
    }
  } finally {
    vi.useRealTimers();
  }
});

it('发送后用户上翻，待执行的锚点重试不能拉回末尾', async () => {
  vi.useFakeTimers();
  try {
    const timeline = entryLayout('APP-ANDROID', () => 900);
    timeline.listSettled.value = true;
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(50);
    timeline.entryFollowLatest = false;
    const writes = vi.fn();
    Object.defineProperty(timeline.scrollAnchor, 'value', { get: () => 'chat-bottom', set: writes });
    await vi.advanceTimersByTimeAsync(500);
    expect(writes).not.toHaveBeenCalled();
    expect(timeline.resumeScrollTop.value).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it.each([false, true])('small unread entry follows the bottom only if user did not touch: %s', async touched => {
  const timeline = entryLayout('APP-ANDROID', () => 698);
  timeline.view.session.isChatCurrent = () => true;
  timeline.unreadViewportRead = true;
  timeline.entryUnreadSnapshot = 1;
  timeline.entryUserTouched = touched;
  timeline.scrollToBottom = vi.fn();
  await timeline.locateFirstUnread();
  expect(timeline.scrollToBottom).toHaveBeenCalledOnce();
  expect(timeline.unreadDividerMsgId.value).toBe("");
  expect(timeline.entryFollowLatest).toBe(!touched);
});

it.each(['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'])('reveals a stable last row before the retry on %s', async platform => {
  vi.useFakeTimers();
  try {
    const timeline = entryLayout(platform, () => 698, {}, () => ({ top: 600, height: 98 }));
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(32);
    expect(timeline.listSettled.value).toBe(false);
    await vi.advanceTimersByTimeAsync(32);
    expect(timeline.listSettled.value).toBe(true);
    await vi.advanceTimersByTimeAsync(360);
    expect(timeline.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('waits for the final message to appear and stop resizing even when the anchor is visible', async () => {
  vi.useFakeTimers();
  try {
    let row: { top: number, height: number } | null = null;
    const timeline = entryLayout('APP-HARMONY', () => 698, {}, () => row);
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(20);
    row = { top: 600, height: 98 };
    await vi.advanceTimersByTimeAsync(20);
    row = { top: 300, height: 398 };
    await vi.advanceTimersByTimeAsync(20);
    expect(timeline.listSettled.value).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(timeline.listSettled.value).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('retries a measured offscreen row early and waits for two bottom samples', async () => {
  vi.useFakeTimers();
  try {
    let top = 1200;
    const timeline = entryLayout('APP-HARMONY', () => top, {},
      () => top > 700 ? null : { top: top - 80, height: 80 });
    let anchor = '', writes = 0;
    Object.defineProperty(timeline.scrollAnchor, 'value', {
      get: () => anchor,
      set: (v: string) => { anchor = v; if (v && ++writes == 2) top = 698; },
    });
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(40);
    expect(writes).toBe(2);
    expect(timeline.listSettled.value).toBe(false);
    await vi.advanceTimersByTimeAsync(25);
    expect(timeline.listSettled.value).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('confirms a last row that becomes measurable just before the retry deadline', async () => {
  vi.useFakeTimers();
  try {
    let ready = false;
    const timeline = entryLayout('APP-IOS', () => 698, {}, () => ready ? { top: 635, height: 63 } : null);
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(130);
    ready = true;
    await vi.advanceTimersByTimeAsync(20);
    expect(timeline.listSettled.value).toBe(false);
    await vi.advanceTimersByTimeAsync(15);
    expect(timeline.listSettled.value).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it.each([false, true])('keeps an in-flight bottom check only for unchanged sync (changed=%s)', async changed => {
  vi.useFakeTimers();
  try {
    const timeline = entryLayout('APP-ANDROID', () => 698, { isChatCurrent: () => true },
      () => ({ top: 600, height: 98 }));
    timeline.resetNewMsgTipForEntry = vi.fn();
    timeline.silentSyncLatest = async () => {
      if (changed) timeline.messages.value = [new ImMsgRow(), new ImMsgRow()];
    };
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(25);
    await timeline.settleAfterSync(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(timeline.listSettled.value).toBe(!changed);
    await vi.advanceTimersByTimeAsync(30);
    expect(timeline.listSettled.value).toBe(true);
    expect(timeline.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it.each(['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'])('resumes the pending first anchor after a hide between native writes on %s', async platform => {
  vi.useFakeTimers();
  try {
    const noop = () => {};
    const exitVideo = vi.fn();
    const resetVideo = vi.fn();
    const Session = loadUtsClass('pages/message/components/chat-view-runtime/chat-session.uts', 'ChatSession', {
      ...chatTimelineImports, getImSessionStamp: () => 's', unbindChatTabsContext: noop,
      cancelAndroidChatVideoInlineLayout: noop, clearChatNewMsgTipJumpHandler: noop,
      exitChatVideoFullscreenOnBack: exitVideo, setChatVideoFullscreen: resetVideo,
    }, platform);
    const timeline = entryLayout(platform, () => 698, {}, () => ({ top: 600, height: 98 }));
    Object.assign(timeline, {
      historyDiagnostics: { stopScroll: noop }, recordChatLifecycle: noop, endLocateLoading: noop,
      markNewMsgTipSeen: noop, saveScrollMemo: noop,
    });
    const Gestures = loadUtsClass('pages/message/components/chat-view-runtime/chat-gestures.uts', 'ChatGestures', {
      ...chatTimelineImports, startChatVideoBackSwipe: noop, finishChatVideoBackSwipe: noop,
      resetChatSwipeClickGuard: noop, markChatSwipeClickSwallowed: noop, AndroidChatBodyTouchLock: { setLocked: noop, stopFling: () => false },
    }, platform);
    const longPress = vi.fn();
    const gestures = new Gestures({ timeline, messageActions: { handleMsgLongPress: longPress } });
    const drawer = vi.fn();
    gestures.moreDrawerRef.value = { $callMethod: drawer };
    const session = new Session({
      timeline, composer: { closeGuidePromptSheet: noop, flushChatDraft: noop, toolPressedKey: {} },
      media: { chatAudio: { onHide: noop }, pauseChatVideos: noop },
      voiceInput: { stopVoiceWaveTimer: noop, voiceStage: { value: 'editing' } }, gestures,
      realtime: { readReporter: { clearTimer: noop, flushReadReportOnLeave: noop } },
      keyboard: { stopAndroidImePolling: noop, clearKbWatchdog: noop, cancelIosKbDebounce: noop, cancelIosKbShortHold: noop },
    });
    session.pageVisible = true;
    const finger = { identifier: 1, screenX: 40, screenY: 110, clientX: 40, clientY: 110 };
    gestures.handlePageTouchStart({ touches: [finger] });
    gestures.handlePageTouchEnd({ touches: [], changedTouches: [{ ...finger, screenY: 60 }] });
    expect(gestures.pageTapSwallowed()).toBe(true);
    gestures.handleMsgTouchStart({ msgId: '10' }, { touches: [finger] });
    timeline.scrollToBottom();
    timeline.scrollToAnchorWithSettle('msg-10');
    // Both writes are queued. Hide after the old value is cleared but before nextTick.
    session.onPageHide();
    expect(exitVideo).toHaveBeenCalledOnce();
    expect(exitVideo.mock.invocationCallOrder[0]).toBeLessThan(resetVideo.mock.invocationCallOrder[0]);
    expect(drawer).toHaveBeenCalledWith('dismiss');
    expect(gestures.pageTapSwallowed()).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(longPress).not.toHaveBeenCalled();
    expect(timeline.listSettled.value).toBe(false);
    expect(timeline.deferredAnchor).toBe('msg-10');
    session.pageVisible = true;
    timeline.scrollToAnchorWithSettle(timeline.deferredAnchor);
    await vi.advanceTimersByTimeAsync(400);
    expect(timeline.scrollAnchor.value).toBe('msg-10');
    expect(timeline.listSettled.value).toBe(true);
    session.onPageHide();
    expect(timeline.deferredAnchor).toBe('');
  } finally {
    vi.useRealTimers();
  }
});

it('rejects stale entry probes on a new target, a cancelled entry or hidden preloading', async () => {
  vi.useFakeTimers();
  try {
    const row = () => ({ top: 180, height: 70 });
    const replaced = entryLayout('APP-IOS', () => 250, {}, row);
    const cancelled = entryLayout('APP-ANDROID', () => 250, {}, row);
    const preload = entryLayout('APP-HARMONY', () => 250, {
      isChatActive: () => false, allowsHiddenEntrySettle: () => true,
    }, row);
    for (const timeline of [replaced, cancelled, preload]) timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(25);
    replaced.scrollToAnchorWithSettle('msg-10');
    cancelled.cancelSettle();
    await vi.advanceTimersByTimeAsync(90);
    for (const timeline of [replaced, cancelled, preload]) expect(timeline.listSettled.value).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    expect(replaced.scrollAnchor.value).toBe('msg-10');
    expect(replaced.listSettled.value).toBe(true);
    expect(preload.listSettled.value).toBe(true);
    expect(cancelled.listSettled.value).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('快捷任务卡在已显示的聊天里展开后重新贴底，用户改看历史后不再跟随回执', async () => {
  vi.useFakeTimers();
  try {
    let top = 800;
    const timeline = entryLayout('APP-ANDROID', () => top, { convId: { value: 'im' } });
    timeline.listSettled.value = true;
    const writes: string[] = [];
    let anchor = '';
    Object.defineProperty(timeline.scrollAnchor, 'value', {
      get: () => anchor,
      set: (value: string) => { anchor = value; if (value) writes.push(value); },
    });
    timeline.scrollToBottom(true);
    await vi.advanceTimersByTimeAsync(160);
    expect(writes).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(64);
    expect(writes).toEqual(['chat-bottom', 'chat-bottom', 'chat-bottom']);
    top = 698;
    await vi.advanceTimersByTimeAsync(70);
    expect(timeline.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
    timeline.entryFollowLatest = false;
    timeline.messages.value[0].seq = 100;
    timeline.historyGaps.trackPage([{ seq: 23, convId: 'im' }]);
    timeline.historyGaps.readFrom(23);
    expect(timeline.historyGaps.readBoundary.value).toBe(23);
    timeline.scrollToBottom(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(timeline.historyGaps.readBoundary.value).toBe(23);
    expect(writes).toHaveLength(3);
  } finally {
    vi.useRealTimers();
  }
});

it('settles a hidden stage preload chat so pulling down does not reveal a blank page', async () => {
  vi.useFakeTimers();
  try {
    const preload = entryLayout('APP-ANDROID', () => 250, {
      isChatActive: () => false,
      allowsHiddenEntrySettle: () => true,
    });
    preload.scrollToBottom();
    await vi.advanceTimersByTimeAsync(220);
    expect(preload.listSettled.value).toBe(true);

    const hidden = entryLayout('APP-ANDROID', () => 250, {
      isChatActive: () => false,
      allowsHiddenEntrySettle: () => false,
    });
    hidden.scrollToBottom();
    await vi.advanceTimersByTimeAsync(400);
    expect(hidden.listSettled.value).toBe(false);
    expect(hidden.deferredAnchor).toBe('chat-bottom');
  } finally {
    vi.useRealTimers();
  }
});

it.each(['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'])('keeps the first frame hidden until the bottom stays visible on %s', async platform => {
  vi.useFakeTimers();
  try {
    let top = 876;
    const timeline = entryLayout(platform, () => top);
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(220);
    expect(timeline.listSettled.value).toBe(false);
    top = 690;
    await vi.advanceTimersByTimeAsync(32);
    expect(timeline.listSettled.value).toBe(false);
    top = 720; // Late layout pushed the last row below the viewport again.
    await vi.advanceTimersByTimeAsync(32);
    expect(timeline.listSettled.value).toBe(false);
    top = 690;
    await vi.advanceTimersByTimeAsync(64);
    expect(timeline.listSettled.value).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

function harmonySlowEntry() {
  const timeline = entryLayout('APP-HARMONY', () => null);
  timeline.messages.value[0].msgId = 'tail';
  const element = (id: string, top: () => number, height: number) => ({
    isConnected: true, getAttribute: () => id, getBoundingClientRect: () => ({ top: top(), height }),
  });
  const bottom = () => 2698 - body.scrollTop;
  const body = {
    ...element('im-chat-body', () => 100, 600),
    children: [element('chat-window-origin', () => 100, 0), element('chat-bottom', bottom, 2)],
    scrollTop: 0, scrollHeight: 2600, scrollTo: vi.fn(),
  };
  const slot = { children: [element('msg-tail', () => bottom() - 90, 90)] };
  timeline.chatListElement = { isConnected: true, parentElement: body, children: [slot] };
  return { timeline, body, slot };
}

it.each(['旧锚点仍在屏内', '锚点已移出屏幕', '用户已上翻'])('鸿蒙连续发送，%s', async scenario => {
  vi.useFakeTimers();
  try {
    const { timeline, body, slot } = harmonySlowEntry();
    timeline.listSettled.value = true;
    timeline.entryUserTouched = true;
    // 走真实的发送入列和渲染窗口更新，只模拟原生布局。
    delete timeline.putChatAnchorInWindow;
    timeline.scheduleChatWindowMeasure = vi.fn();
    timeline.historyDiagnostics.observeWindowFlush = vi.fn();
    timeline.view.presentation = { isMine: () => true, dividerTimeOf: () => '' };
    timeline.view.media = { restoreCachedChatWindowRow: vi.fn(), refreshChatWindowMedia: vi.fn() };
    Object.assign(timeline.view.session, {
      myUserId: { value: 'self' }, myDisplayName: { value: 'Me' }, myAvatar: { value: '' }, isGroupLike: { value: true },
    });
    body.scrollTop = 2000;
    // 原生列表仍使用发送前的滚动范围，重写同一锚点和绑定 scroll-top 都没有移动。
    const scrollTo = vi.fn(({ yOffset }) => { body.scrollTop = Math.min(yOffset, body.scrollHeight - 600); });
    Object.assign(body, { scroller: { scrollTo } });
    const end = body.children[1];
    end.getBoundingClientRect = () => ({
      top: scenario === '旧锚点仍在屏内' ? 698 : body.scrollHeight + 98 - body.scrollTop, height: 2,
    });
    for (const id of ['one', 'two']) {
      const row = Object.assign(new ImMsgRow(), { msgId: id, bodyText: id, local: true });
      timeline.appendOutgoingMessage(row);
      timeline.scrollToBottom();
      expect(timeline.chatRows.value.entries.at(-1).message.msgId).toBe(id);
      await vi.advanceTimersByTimeAsync(40);
      timeline.scrollToBottom(true); // 回执
      // 新行晚于锚点复测才完成原生布局，期间旧锚点仍在屏内。
      if (scenario === '旧锚点仍在屏内') await vi.advanceTimersByTimeAsync(230);
      body.scrollHeight += 80;
      const bottom = body.scrollHeight + 100 - 2;
      slot.children.push({
        isConnected: true, getAttribute: () => 'msg-' + id,
        getBoundingClientRect: () => ({ top: bottom - body.scrollTop - 80, height: 80 }),
      });
      if (scenario === '用户已上翻') {
        await vi.advanceTimersByTimeAsync(200);
        timeline.entryFollowLatest = false;
        timeline.shouldPullHistoryFromTop();
      }
      await vi.advanceTimersByTimeAsync(500);
      const last = slot.children.at(-1)!.getBoundingClientRect();
      if (scenario === '用户已上翻') {
        expect(scrollTo).not.toHaveBeenCalled();
        expect(body.scrollTop).toBe(2000);
      } else {
        expect(last.top + last.height).toBe(698);
      }
      expect(vi.getTimerCount()).toBe(0);
    }
  } finally {
    vi.useRealTimers();
  }
});

it('鸿蒙首屏锚点和 scroll-top 落空后按原生内容高度补滚，末行真正出现才揭幕', async () => {
  vi.useFakeTimers();
  try {
    const { timeline, body, slot } = harmonySlowEntry();
    const row = slot.children.pop()!;
    // 慢布局中第一次原生滚动也没有生效。
    body.scrollTo.mockImplementationOnce(() => {}).mockImplementation(() => { body.scrollTop = 2000; });
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(405);
    expect(body.scrollTo).toHaveBeenCalledTimes(2);
    expect(body.scrollTo).toHaveBeenCalledWith(0, 2600);
    expect(timeline.listSettled.value).toBe(false);
    slot.children.push(row);
    await vi.advanceTimersByTimeAsync(65);
    expect(timeline.listSettled.value).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['布局先到', '揭幕先到'])('鸿蒙首屏被重置到顶部占位时，只修正当前列表一次（%s）', async order => {
  vi.useFakeTimers();
  try {
    const { timeline, body } = harmonySlowEntry();
    body.scrollTop = 2000;
    timeline.scrollToBottom();
    if (order === '布局先到') timeline.noteChatListLaidOut();
    await vi.advanceTimersByTimeAsync(80);
    expect(timeline.listSettled.value).toBe(true);
    expect(body.scrollTo).not.toHaveBeenCalled();
    body.scrollTop = 0;
    if (order === '揭幕先到') timeline.noteChatListLaidOut();
    await vi.advanceTimersByTimeAsync(200);
    timeline.noteChatListLaidOut();
    await vi.advanceTimersByTimeAsync(500);
    expect(body.scrollTo).toHaveBeenCalledExactlyOnceWith(0, 2600);
    expect(timeline.resumeScrollTop.value).toBe(2600);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['touch', 'search', 'unread', 'leave', 'bottom'])('鸿蒙实测补滚不打断 %s', async scenario => {
  vi.useFakeTimers();
  try {
    const { timeline, body } = harmonySlowEntry();
    body.scrollTop = 2000;
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(400);
    timeline.noteChatListLaidOut();
    if (scenario !== 'bottom') body.scrollTop = 0;
    if (scenario === 'touch') timeline.entryUserTouched = true;
    if (scenario === 'search') timeline.pendingJumpId = 'earlier';
    if (scenario === 'unread') timeline.unreadLocating = true;
    if (scenario === 'leave') timeline.cancelSettle();
    await vi.advanceTimersByTimeAsync(500);
    expect(body.scrollTo).not.toHaveBeenCalled();
    expect(timeline.resumeScrollTop.value).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('鸿蒙首屏补滚尊重触摸接管，原生滚动失效时限次结束并标记超时', async () => {
  vi.useFakeTimers();
  try {
    const { timeline, body } = harmonySlowEntry();
    const reveal = vi.spyOn(timeline, 'revealChatList');
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(600);
    expect(reveal).toHaveBeenCalledWith('timeout');
    expect(body.scrollTo).toHaveBeenCalledTimes(2);
    const next = harmonySlowEntry();
    next.timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(230);
    next.timeline.entryUserTouched = true;
    next.timeline.entryFollowLatest = false;
    await vi.advanceTimersByTimeAsync(500);
    expect(next.body.scrollTo).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('shows a short chat without waiting for overflow and lets a history target replace a pending bottom', async () => {
  vi.useFakeTimers();
  try {
    const short = entryLayout('APP-IOS', () => 250);
    short.scrollToBottom();
    await vi.advanceTimersByTimeAsync(220);
    expect(short.listSettled.value).toBe(true);

    const history = entryLayout('APP-HARMONY', () => 920);
    history.scrollToBottom();
    await vi.advanceTimersByTimeAsync(190);
    history.scrollToAnchorWithSettle('msg-10');
    await vi.advanceTimersByTimeAsync(160);
    expect(history.listSettled.value).toBe(true);
    expect(history.scrollAnchor.value).toBe('msg-10');
    expect(history.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('cancels pending entry probes and bounds the wait for missing native nodes', async () => {
  vi.useFakeTimers();
  try {
    const timeline = entryLayout('APP-ANDROID', () => null);
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(190);
    timeline.cancelSettle();
    await vi.advanceTimersByTimeAsync(500);
    expect(timeline.listSettled.value).toBe(false);
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(400);
    expect(timeline.listSettled.value).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('opens uncached chats at the latest page', async () => {
  const f = fixture(null);
  await f.initHistory();
  expect(f.history).toHaveBeenCalledWith(0);
  expect(f.bottom).toHaveBeenCalledOnce();
});

it("allows retrying failed older history pages without resetting the chat", async () => {
  const invalidateCachedChatRecords = vi.fn(), invalidateCachedConvMembers = vi.fn();
  const apiImMessages = vi.fn(async () => ({ code: "503" }));
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports,
    apiImMessages, invalidateCachedChatRecords, invalidateCachedConvMembers,
    apiResCode: (response: { code: string }) => response.code,
    SUCCESS_CODE: "0000",
    canRecordLocalDiagnosticLogs: () => false,
    createListDiagnosticPerformance: () => ({ startData: () => 0 }),
    ChatPerformance: class { historyPage() {} },
  }, "APP-HARMONY");
  const timeline = new Timeline({
    session: { pageVisible: true, isChatCurrent: () => true, isChatActive: () => true, convId: { value: "a" } },
  });
  const oldest = Object.assign(new ImMsgRow(), { msgId: "10", seq: 10 });
  timeline.messages.value = [oldest];
  timeline.firstVisibleRowKey = () => oldest;
  timeline.cancelSettle = vi.fn();
  timeline.hasMore.value = true;

  await timeline.handleLoadOlder();
  await timeline.handleLoadOlder();
  expect(apiImMessages.mock.calls).toEqual([["a", 10, 80], ["a", 10, 80]]);
  expect(timeline.loadFailed.value).toBe(false);
  expect(timeline.messages.value).toEqual([oldest]);

  await timeline.loadHistory(0);
  expect(timeline.loadFailed.value).toBe(true);
  expect(invalidateCachedChatRecords).not.toHaveBeenCalled();
  apiImMessages.mockResolvedValueOnce({ code: "IM_20104" });
  await timeline.loadHistory(0, "", true);
  expect(invalidateCachedChatRecords).toHaveBeenCalledWith("a");
  expect(invalidateCachedConvMembers).toHaveBeenCalledWith("a");
  expect(timeline.messages.value).toEqual([]);
});

function firstPageFixture(platform: string, bodyHeight = 0, rowOffset = 0, preserve = vi.fn()) {
  const showToast = vi.fn();
  const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
    ...chatTimelineImports,
    t: (key: string) => key,
    preserveImPrependAnchor: preserve,
    nextTick: (fn: () => void) => Promise.resolve().then(fn),
    uni: { ...chatTimelineImports.uni, showToast, getElementById: (id: string) => {
      if (id === 'chat-window-origin') return { getBoundingClientRect: () => ({ top: 90 - rowOffset }) };
      if (id === 'im-chat-body' && bodyHeight > 0) return { scrollTop: 0, getBoundingClientRect: () => ({ top: 90, height: bodyHeight }) };
      return null;
    } },
    setTimeout: () => 1, createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
  }, platform);
  const restore = vi.fn();
  const timeline = new Timeline({
    session: { isChatActive: () => true, convId: { value: 'test' }, isGroupLike: { value: true } },
    presentation: { isMine: () => false, dividerTimeOf: (i: number) => i === 0 ? '12:00' : '' },
    gestures: { cancelChatRowPress: vi.fn() },
    media: { restoreCachedChatWindowRow: restore, releaseChatWindowRow: vi.fn(), refreshChatWindowMedia: vi.fn() },
  });
  const rows = Array.from({ length: 20 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: String(i + 1), msgType: 'video', videoUrl: '/video/' + i, status: 1, videoAspect: 9 / 16,
  }));
  timeline.messages.value = rows;
  return { timeline, rows, restore, showToast };
}

it.each(['APP-HARMONY', 'APP-ANDROID', 'APP-IOS'])('%s 仅为有效待办和日程预留卡片高度，撤回后恢复文字高度', platform => {
  const { timeline } = firstPageFixture(platform);
  for (const msgType of ['todo', 'schedule']) {
    const row = Object.assign(new ImMsgRow(), { msgType, dataCard: { dataId: '123' } });
    expect(timeline.estimateChatRowHeight(row, 0)).toBe(148 + 18 + 23 + 34);
    row.revoked = true;
    expect(timeline.estimateChatRowHeight(row, 0)).toBe(platform === 'APP-IOS' ? 30 + 34 : 70);
    row.revoked = false;
    row.dataCard.dataId = '';
    expect(timeline.estimateChatRowHeight(row, 0)).toBe(70);
  }
});

it.each(['APP-HARMONY', 'APP-ANDROID'])('%s 上方长文从占位换成折叠预览时保持正文位置，窄屏换行后重算', platform => {
  const { timeline } = firstPageFixture(platform);
  const row = Object.assign(new ImMsgRow(), {
    msgId: 'long', msgType: 'text', bodyText: ('一二三四五六七八九十'.repeat(3) + '\n').repeat(80),
  });
  applyChatRichText(row, [], true);
  timeline.messages.value = [row];
  timeline.syncChatWindowRows();
  const before = timeline.chatRowOffsets.at(1);
  expect(row.bodyPreviewDeferred).toBe(true);
  expect(before).toBeGreaterThan(25 * 30);
  applyChatRichText(row, []);
  expect(timeline.estimateChatRowHeight(row, 0)).toBe(before);
  timeline.updateChatListWidth(244);
  expect(timeline.chatRowOffsets.at(1)).toBeGreaterThan(before);
});

it('鸿蒙按实际独占的地图和转发卡片估高，普通文本及混排保留原路径', () => {
  const { timeline } = firstPageFixture('APP-HARMONY');
  const row = Object.assign(new ImMsgRow(), { msgType: 'text', bodyText: 'https://uri.amap.com/marker?position=116.4,39.9' });
  const height = () => timeline.estimateChatRowHeight(row, 1);
  expect(height()).toBe(228 + 18 + 23);
  row.hasOrderedSegments = true;
  expect(height()).toBeLessThan(228);
  row.hasOrderedSegments = false;
  row.bodyText = '文字 ' + row.bodyText;
  expect(height()).toBeLessThan(228);
  row.msgType = 'merge_forward';
  expect(height()).toBe(84 + 18 + 23);
});

it.each(['APP-IOS', 'APP-ANDROID', 'APP-HARMONY'])('%s 多图气泡按附件、内边距和行距算高度，带正文时才增加文本高度', platform => {
  const { timeline } = firstPageFixture(platform);
  const row = Object.assign(new ImMsgRow(), {
    msgType: 'rich_text',
    imageAtts: ['one', 'two'].map(url => Object.assign(new ImMsgAtt(), { url, width: 200, height: 200 })),
  });
  const height = () => timeline.estimateChatRowHeight(row, 1);
  const galleryHeight = 2 * (130 + 6) + 2 * 12 + 18 + 23;
  expect(height()).toBe(galleryHeight);
  row.bodyText = '相册';
  expect(height()).toBe(galleryHeight + 25);
  row.bodyText = '';
  timeline.view.presentation.isMine = () => true;
  expect(height()).toBe(galleryHeight - 23);
});

it('鸿蒙按当前列表的消息 ID 测高，跳过占位和离屏节点，换绑后重新取高且不扫描整页', () => {
  const globalLookup = vi.fn(() => null);
  const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
    ...chatTimelineImports,
    uni: { ...chatTimelineImports.uni, getElementById: globalLookup },
    setTimeout: () => 1, createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
  }, 'APP-HARMONY');
  const t = new Timeline({
    session: { isChatActive: () => true, isGroupLike: { value: false } },
    presentation: { dividerTimeOf: () => '' },
    gestures: { cancelChatRowPress: vi.fn() },
    media: { restoreCachedChatWindowRow: vi.fn(), releaseChatWindowRow: vi.fn() },
  });
  const rows = ['a', 'b', 'c'].map(msgId => Object.assign(new ImMsgRow(), { msgId, bodyText: msgId }));
  t.messages.value = rows;
  t.syncChatWindowRows();
  t.chatRenderWindow.value = { start: 0, end: 3 };
  const node = (id: string, top: number, height: number) => ({
    isConnected: true, getAttribute: () => id, getBoundingClientRect: () => ({ top, height }),
  });
  const a = node('msg-a', 18, 82);
  const b = node('msg-b', 100, 106);
  const c = node('msg-c', 206, 140);
  const body = { ...node('im-chat-body', 100, 600), children: [node('chat-window-origin', 18, 0)] };
  const slots = [{ children: [] }, { children: [b] }, { children: [a] }, { children: [c] }];
  t.chatListElement = { isConnected: true, parentElement: body, children: slots };
  t.chatLastScrollTop = 82;
  t.measureChatWindow();
  expect(t.chatRowOffsets.at(3)).toBe(328);
  expect(t.firstVisibleRowKey().msgId).toBe('b');
  b.isConnected = false;
  t.measureChatWindow();
  expect(t.firstVisibleRowKey().msgId).toBe('c');
  expect(t.chatRowOffsets.at(3)).toBe(328);
  slots[1].children = [node('msg-b', 100, 150)];
  t.measureChatWindow();
  expect(t.chatRowOffsets.at(3)).toBe(372);
  expect(t.firstVisibleRowKey().msgId).toBe('b');
  expect(globalLookup).not.toHaveBeenCalled();
});

it('鸿蒙长消息在列表回调传入整窗宽度时仍给已读圈留位，分屏后按实际宽度收窄', () => {
  let windowWidth = 350;
  const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
    ...chatTimelineImports,
    uni: { getWindowInfo: () => ({ windowWidth, windowHeight: 800 }) },
    createListDiagnosticPerformance: () => ({}),
  }, 'APP-HARMONY');
  const timeline = new Timeline({ session: {} });
  const initial = timeline.bubbleWidth.value;
  expect(initial + 38 + 10 + 3 + 14 + 8).toBeLessThanOrEqual(windowWidth - 24);
  timeline.updateChatListWidth(windowWidth);
  expect(timeline.bubbleWidth.value).toBe(initial);
  timeline.updateChatListWidth(280);
  expect(timeline.bubbleWidth.value).toBe(200);
  windowWidth = 480;
  timeline.updateChatListWidth(456);
  expect(timeline.bubbleWidth.value).toBe(342);
});

it('窄屏切换后，屏外宽图按新气泡宽度估高，首屏仍挂满视口', () => {
  const { timeline } = firstPageFixture('APP-ANDROID');
  timeline.messages.value = Array.from({ length: 30 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: String(i), msgType: 'image', imageUrl: '/image/' + i, imageNaturalWidth: 2000, imageNaturalHeight: 1000,
  }));
  timeline.entryFromCache.value = true;
  timeline.putChatAnchorInWindow('chat-bottom');
  expect(timeline.bubbleWidth.value).toBe(252);
  timeline.rememberHistoryRowHeight(1, '1');
  timeline.updateChatListWidth(280);
  // 280 减去头像及状态列的 80，2:1 图片高 100，行距 18，群昵称 23。
  expect(timeline.chatRowOffsets.at(2) - timeline.chatRowOffsets.at(1)).toBe(141);
  const window = timeline.chatRenderWindow.value;
  expect(window.end).toBe(30);
  expect((window.end - window.start) * 141).toBeGreaterThanOrEqual(800);
});

it.each(['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'])('mounts the latest viewport first and restores older rows on %s', platform => {
  const { timeline, rows, restore } = firstPageFixture(platform);
  // Cached onPageShow or a network watcher can update the list before the anchor is written.
  timeline.updateChatWindow();
  const { start, end } = timeline.chatRenderWindow.value;
  // 800px viewport plus overscan fits three tall videos. Avoid mounting another screenful.
  expect(end - start).toBe(3);
  expect(end).toBe(rows.length);
  expect(timeline.chatRows.value.count).toBe(20);
  expect(timeline.chatRows.value.entries[0].spacerStyle.height).toBe(timeline.chatRowOffsets.at(start) + 'px');
  expect(timeline.chatRows.value.entries.at(-1).message).toBe(rows.at(-1));
  timeline.putChatAnchorInWindow('chat-bottom');
  expect(restore).toHaveBeenCalledTimes(end - start);
  expect(timeline.isChatRowDetailed('1')).toBe(false);
  timeline.listSettled.value = true;
  // The first touch takes over the bottom anchor even during the entry transition.
  expect(timeline.shouldPullHistoryFromTop()).toBe(false);
  timeline.chatScrolling.value = true;
  const nextOffset = (start - 1) * (320 + 18 + 23) + 34;
  timeline.chatLastScrollTop = nextOffset;
  timeline.updateChatWindow();
  const expanded = timeline.chatRenderWindow.value.start;
  expect(expanded).toBeLessThan(start);
  expect(timeline.chatRowOffsets.at(start - 1)).toBe(nextOffset);
  timeline.chatLastScrollTop = timeline.chatRowOffsets.at(rows.length) - 800;
  timeline.updateChatWindow();
  expect(timeline.chatRenderWindow.value.start).toBe(expanded);
  timeline.chatLastScrollTop = 0;
  timeline.updateChatWindow();
  expect(timeline.chatRows.value.entries[0].message).toBe(rows[0]);
  expect(timeline.shouldPullHistoryFromTop()).toBe(true);
  expect(timeline.chatRenderWindow.value.end).toBe(rows.length);
  expect(restore).toHaveBeenCalledTimes(rows.length);
  timeline.putChatAnchorInWindow('msg-15');
  expect(timeline.isChatRowDetailed('15')).toBe(true);
});

it.each(['APP-HARMONY', 'APP-ANDROID', 'APP-IOS'])('keeps the visible tail after a silent native scroll on %s', platform => {
  const { timeline, restore } = firstPageFixture(platform, 640, 20 * 361 + 34 - 640);
  timeline.scheduleJumpLatestCheck = vi.fn();
  timeline.putChatAnchorInWindow('chat-bottom');
  timeline.settlingAnchor = 'chat-bottom';
  const mounted = restore.mock.calls.length;
  timeline.finishSettle();
  timeline.cancelChatWindowMeasure();
  timeline.measureChatWindow();
  timeline.updateChatWindow(true);
  expect(restore).toHaveBeenCalledTimes(mounted);
  expect(timeline.shouldPullHistoryFromTop()).toBe(false);
  timeline.chatLastScrollTop = 0;
  timeline.chatScrolling.value = true;
  timeline.updateChatWindow();
  expect(timeline.chatRenderWindow.value.start).toBe(0);
});

it('三星前插时保护靠近可视区的长文，视频封面刷新不撤掉绘制前补偿', () => {
  const stop = vi.fn();
  const preserve = vi.fn(() => stop);
  const { timeline: t } = firstPageFixture('APP-ANDROID', 640, 0, preserve);
  t.messages.value = Array.from({ length: 100 }, (_, index) => Object.assign(new ImMsgRow(), {
    msgId: String(index), msgType: 'text', bodyText: '正文', status: 1,
  }));
  t.syncChatWindowRows();
  t.entryFollowLatest = false;
  t.entryUserTouched = true;
  t.listSettled.value = true;
  t.chatViewport = 640;
  t.chatLastScrollTop = t.chatRowOffsets.at(52);
  t.updateChatWindow();
  const start = t.chatRenderWindow.value.start;
  t.chatScrolling.value = true;
  t.chatScrollDirection = -1;
  t.chatLastScrollTop = t.chatRowOffsets.at(start + 1);
  t.updateChatWindow();
  expect(preserve).toHaveBeenCalledWith('im-chat-body', 'msg-' + (start + 1), expect.any(Function));
  const range = { ...t.chatRenderWindow.value };
  t.refreshMountedMediaWindow();
  expect(t.chatRenderWindow.value).toMatchObject(range);
  expect(stop).not.toHaveBeenCalled();
  t.putChatAnchorInWindow('chat-bottom');
  expect(stop).toHaveBeenCalledTimes(1);
});

it('Android 首次上翻用新旧窗口共有的消息补偿顶部占位与实高之差，跳转前撤销', () => {
  const stop = vi.fn();
  const preserve = vi.fn(() => stop);
  const { timeline: t } = firstPageFixture('APP-ANDROID', 640, 0, preserve);
  t.entryFromCache.value = true;
  t.putChatAnchorInWindow('chat-bottom');
  const first = t.chatRenderWindow.value.start;
  expect(preserve).not.toHaveBeenCalled();
  t.listSettled.value = true;
  t.entryUserTouched = true;
  t.entryFollowLatest = false;
  t.shouldPullHistoryFromTop();
  t.chatScrolling.value = true;
  t.chatLastScrollTop = t.chatRowOffsets.at(first) - 200;
  t.updateChatWindow();
  expect(t.chatRenderWindow.value.start).toBeLessThan(first);
  expect(preserve).toHaveBeenCalledWith('im-chat-body', 'msg-' + (first + 1), expect.any(Function));
  t.putChatAnchorInWindow('msg-2');
  expect(stop).toHaveBeenCalledOnce();
});

it('Android 缓存进群从 40 条补到 43 条，原生未回传位置时保留末屏直到手势接管', () => {
  const { timeline: t } = firstPageFixture('APP-ANDROID');
  t.entryFromCache.value = true;
  const rows = Array.from({ length: 43 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: String(i + 1), msgType: 'text', bodyText: '一条消息', status: 1,
  }));
  t.messages.value = rows.slice(0, 40);
  t.scrollAnchor.value = 'chat-bottom';
  t.putChatAnchorInWindow('chat-bottom');
  t.listSettled.value = true;
  t.messages.value = rows;
  t.syncChatWindowRows();
  t.updateChatWindow(true);
  expect(t.chatRenderWindow.value.end).toBe(43);
  const start = t.chatRenderWindow.value.start;
  expect(start).toBeGreaterThan(0);
  t.chatWindowAnchorUntil = Date.now() - 1;
  t.updateChatWindow(true);
  expect(t.chatRenderWindow.value.end).toBe(43);
  expect(t.chatRenderWindow.value.start).toBe(start);
  t.shouldPullHistoryFromTop();
  t.updateChatWindow(true);
  expect(t.chatRenderWindow.value.start).toBe(0);
});

it.each(['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'].flatMap(platform => [true, false].map(cached => ({platform, cached}))))(
  '$platform 进群 cached=$cached 按已知单图和整组图片尺寸挂载末屏，不提前恢复屏外媒体', ({platform, cached}) => {
  const { timeline, rows, restore } = firstPageFixture(platform, 0);
  const single = Object.assign(new ImMsgRow(), {
    msgId: 'single', msgType: 'image', imageUrl: '/last', imageNaturalWidth: 300, imageNaturalHeight: 600,
  });
  const gallery = Object.assign(new ImMsgRow(), {
    msgId: 'gallery', msgType: 'rich_text',
    imageAtts: ['a', 'b', 'c'].map(url => Object.assign(new ImMsgAtt(), { url, width: 200, height: 400 })),
  });
  timeline.messages.value = [...rows, gallery, single];
  timeline.entryFromCache.value = cached;
  timeline.updateChatWindow();
  timeline.putChatAnchorInWindow('chat-bottom');
  expect(timeline.chatRenderWindow.value).toMatchObject({ start: rows.length, end: rows.length + 2 });
  expect(restore.mock.calls.map(([row]) => row.msgId).sort()).toEqual(['gallery', 'single']);
});

it('鸿蒙缓存首帧前按整窗预算挂载末屏，不按未测量放大的 1.25 倍预算多挂行', () => {
  const { timeline } = firstPageFixture('APP-HARMONY', 0);
  timeline.view.media.harmonyImgOn = { value: false };
  timeline.entryFromCache.value = true;
  timeline.messages.value = Array.from({ length: 17 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: String(i + 1), msgType: 'text', bodyText: 'hello',
  }));
  timeline.putChatAnchorInWindow('chat-bottom');
  timeline.updateChatWindow(true);
  const { start, end } = timeline.chatRenderWindow.value;
  // 整窗 800 预算：短文本行估算 56，覆盖首屏但不再挂到 1000 预算的 18 行。
  expect((end - start) * 56).toBeGreaterThanOrEqual(800);
  expect((end - start) * 56).toBeLessThan(1000);
});

it('iOS 退场时撤销待测量任务并阻止迟到的重排，若路由取消可恢复测量', () => {
  vi.useFakeTimers();
  try {
    const getElementById = vi.fn(() => null);
    const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
      ...chatTimelineImports, uni: {...chatTimelineImports.uni, getElementById},
      createListDiagnosticPerformance: () => ({}), setTimeout, clearTimeout, Date,
    }, 'APP-IOS');
    const t = new Timeline({ session: { isChatActive: () => true } });
    t.scheduleChatWindowMeasure();
    t.chatScrolling.value = true;
    t.scheduleJumpLatestCheck(60);
    const rev = t.historyVisibilityRevision;
    t.pauseChatWindowForBack();
    expect(t.chatScrolling.value).toBe(false);
    expect(t.historyVisibilityRevision).toBeGreaterThan(rev);
    expect(vi.getTimerCount()).toBe(0);
    t.scheduleChatWindowMeasure();
    vi.advanceTimersByTime(350);
    expect(getElementById).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    t.scheduleChatWindowMeasure();
    vi.advanceTimersByTime(100);
    expect(getElementById).toHaveBeenCalledWith('im-chat-body');
  } finally {
    vi.useRealTimers();
  }
});

it('鸿蒙缓存长文按已建的行索引减少首批挂载，始终覆盖末屏且不影响下拉和网络进入', () => {
  function tail(cached: boolean, pull: boolean) {
    const {timeline: t} = firstPageFixture('APP-HARMONY', 0);
    t.view.media.harmonyImgOn = {value: false};
    t.entryFromCache.value = cached;
    t.view.gestures.pullEntryDialog = pull;
    t.messages.value = Array.from({length: 40}, (_, i) => Object.assign(new ImMsgRow(), {
      msgId: String(i + 1), msgType: 'text', bodyText: '项目进展和测试结果'.repeat(28),
    }));
    t.putChatAnchorInWindow('chat-bottom');
    const {start,end} = t.chatRenderWindow.value;
    expect(end).toBe(40);
    expect(t.chatRowOffsets.at(end) - t.chatRowOffsets.at(start)).toBeGreaterThanOrEqual(800);
    return end - start;
  }
  const regular = tail(true, false);
  expect(regular).toBeGreaterThanOrEqual(4);
  expect(regular).toBeLessThan(tail(true, true));
  expect(regular).toBeLessThan(tail(false, false));
});

it('uses the actual list height for text and falls back safely during transitions', () => {
  for (const height of [0, 50, 640]) {
    const { timeline, rows } = firstPageFixture('APP-HARMONY', height);
    timeline.messages.value = rows.map(row => Object.assign(new ImMsgRow(), {
      msgId: row.msgId, msgType: 'text', bodyText: 'hello',
    }));
    timeline.putChatAnchorInWindow('chat-bottom');
    timeline.updateChatWindow(true);
    const { start, end } = timeline.chatRenderWindow.value;
    expect((end - start) * 56).toBeGreaterThanOrEqual(800);
    if (height === 640) expect(end - start).toBeLessThan(18);
    if (height === 0) expect((end - start) * 56).toBeGreaterThanOrEqual(1000);
  }
});

it('expands the first window when measured rows are shorter than cached video estimates', () => {
  const { timeline, rows } = firstPageFixture('APP-IOS');
  timeline.putChatAnchorInWindow('chat-bottom');
  const { start, end } = timeline.chatRenderWindow.value;
  for (let i = start; i < end; i++) {
    timeline.chatMeasuredHeights.set(rows[i].msgId, 126);
    timeline.chatRowOffsets.setHeight(i, 126);
  }
  timeline.updateChatWindow();
  const expanded = timeline.chatRenderWindow.value.start;
  expect(expanded).toBeLessThan(start);
  expect(timeline.chatRowOffsets.at(end) - timeline.chatRowOffsets.at(expanded)).toBeGreaterThanOrEqual(1000);
});

it.each(['APP-ANDROID', 'APP-IOS'])('%s 缓存未读首屏只挂足够贴底或定位的消息，分隔线目标行不得被占位替换', platform => {
  for (const unread of [3, 4]) {
    const { timeline: t, rows } = firstPageFixture(platform, 640);
    t.entryFromCache.value = true;
    t.entryUnreadSnapshot = unread;
    t.unreadViewportRead = true;
    t.syncChatWindowRows();
    t.updateChatWindow(true);
    const range = t.chatRenderWindow.value;
    expect(range.start).toBeGreaterThan(0);
    expect(range.end).toBe(rows.length);
    expect(range.start).toBeLessThanOrEqual(rows.length - unread);
  }
});

it.each(['1', '10', '20'])('鸿蒙从搜索进入只为命中消息 %s 附近的行恢复媒体，保留上下文和回最新', id => {
  const { timeline: t, rows, restore } = firstPageFixture('APP-HARMONY', 640);
  t.pendingJumpId = id;
  t.beginEntryRecord('entry');
  t.entryFromCache.value = true;
  t.syncChatWindowRows();
  t.updateChatWindow(true);
  expect(restore).not.toHaveBeenCalled();
  t.entryFollowLatest = false;
  t.flashHighlight = vi.fn();
  t.applyPendingJump();
  expect(t.flashHighlight).toHaveBeenCalledWith(id);
  const shown = () => t.chatRows.value.entries.filter(entry => entry.message != null).map(entry => entry.message.msgId);
  expect(shown()).toContain(id);
  expect(shown().length).toBeLessThan(rows.length / 2);
  expect(restore).toHaveBeenCalledTimes(shown().length);
  t.listSettled.value = true;
  t.chatWindowAnchorUntil = 0;
  t.chatLastScrollTop = 0;
  t.updateChatWindow(true);
  expect(shown()).toContain('1');
  t.scrollToBottom();
  expect(shown()).toContain('20');
});

it.each(['APP-HARMONY', 'APP-ANDROID', 'APP-IOS'])('%s 通知首屏短消息实测换窗保留相邻行，触摸后允许回收', platform => {
  const { timeline: t, rows } = firstPageFixture(platform, 640);
  rows.forEach(row => Object.assign(row, { msgType: 'text', bodyText: '通知', videoUrl: '' }));
  t.pendingJumpId = '19';
  t.pushEntry = true;
  t.beginEntryRecord('entry');
  t.entryFollowLatest = false;
  t.flashHighlight = vi.fn();
  t.applyPendingJump();
  const range = t.chatRenderWindow.value;
  expect(range.start).toBeGreaterThan(0);
  expect(range.start).toBeLessThan(18);
  t.listSettled.value = true;
  t.chatViewport = t.chatRowOffsets.at(rows.length) - t.chatRowOffsets.at(range.start + 1);
  t.updateChatWindow(true);
  expect(t.chatRenderWindow.value.start).toBe(range.start);
  t.entryUserTouched = true;
  t.chatWindowAnchorUntil = 0;
  t.chatLastScrollTop = 0;
  t.updateChatWindow(true);
  expect(t.chatRenderWindow.value.start).toBe(0);
  expect(t.chatRenderWindow.value.end).toBeLessThan(rows.length);
});

it('鸿蒙搜索长文首屏不挂屏外前文，原生回报晚于普通锚点保护期仍保留命中行', () => {
  const { timeline: t, rows } = firstPageFixture('APP-HARMONY', 640);
  Object.assign(rows[14], { msgType: 'text', videoUrl: '', bodyText: '长消息正文\n'.repeat(100) });
  t.pendingJumpId = '15';
  t.beginEntryRecord('entry');
  t.entryFollowLatest = false;
  t.flashHighlight = vi.fn();
  t.applyPendingJump();
  const mounted = () => t.chatRows.value.entries.flatMap(e => e.message ? [e.message.msgId] : []);
  expect(mounted()[0]).toEqual('15');
  t.chatWindowAnchorUntil = Date.now() - 1;
  t.chatLastScrollTop = 0;
  t.updateChatWindow(true);
  expect(mounted()[0]).toEqual('15');
  t.listSettled.value = true;
  t.entryUserTouched = true;
  t.updateChatWindow(true);
  expect(mounted()).toContain('1');
});

it.each(['APP-HARMONY', 'APP-ANDROID', 'APP-IOS'].flatMap(platform => [true, false].map(cached => ({ platform, cached }))))(
  '$platform 通知只有消息 ID，随后又来新消息仍定位到被点的那条，已缓存=$cached', async ({ platform, cached }) => {
  const { timeline: t, rows, showToast } = firstPageFixture(platform, 640);
  t.pushEntry = true;
  const id = '1923456789012345678';
  const message = Object.assign(new ImMsgRow(), { msgId: id, seq: 21, msgType: 'text', bodyText: '通知内容' });
  const newer = Object.assign(new ImMsgRow(), { msgId: '1923456789012345679', seq: 22, msgType: 'text', bodyText: '其他消息' });
  if (cached) rows.push(message, newer);
  t.view.session.isChatCurrent = () => true;
  t.view.session.pageVisible = true;
  t.pendingJumpId = id;
  t.beginEntryRecord('entry');
  t.entryFromCache.value = true;
  t.beginLocateLoading = t.endLocateLoading = vi.fn();
  t.flashHighlight = vi.fn();
  t.resolveJumpSeqByMsgId = vi.fn(async () => 21);
  t.fetchJumpWindow = vi.fn(async () => { t.messages.value = [...rows, message, newer]; });
  await t.jumpToMsg(id, 0);
  if (cached) {
    expect(t.resolveJumpSeqByMsgId).not.toHaveBeenCalled();
    expect(t.fetchJumpWindow).not.toHaveBeenCalled();
  } else {
    expect(t.resolveJumpSeqByMsgId).toHaveBeenCalledWith(id);
    expect(t.fetchJumpWindow).toHaveBeenCalledWith(21);
  }
  expect(showToast).not.toHaveBeenCalled();
  expect(t.flashHighlight).toHaveBeenCalledWith(id);
  expect(t.chatWindowAnchor).toBe('msg-' + id);
  expect(t.entryFollowLatest).toBe(false);
  expect(t.isChatRowDetailed(id)).toBe(true);
});

it('鸿蒙搜索结果已被删除时仍能显示最新消息，不停在空窗口', async () => {
  const { timeline: t, showToast } = firstPageFixture('APP-HARMONY', 640);
  t.view.session.isChatCurrent = () => true;
  t.pendingJumpId = 'deleted';
  t.beginEntryRecord('entry');
  t.entryFromCache.value = true;
  t.updateChatWindow(true);
  t.beginLocateLoading = t.endLocateLoading = vi.fn();
  t.fetchJumpWindow = vi.fn(async () => {});
  t.resolveJumpSeqByMsgId = vi.fn(async () => 0);
  await t.jumpToMsg('deleted', 100);
  expect(showToast).toHaveBeenCalledOnce();
  expect(t.scrollAnchor.value).toBe('chat-bottom');
  expect(t.isChatRowDetailed('20')).toBe(true);
});

it('leaves short conversations and unread or search entry targets fully addressable', () => {
  for (const scenario of ['short', 'unread', 'search', 'collapsed']) {
    const { timeline, rows } = firstPageFixture('APP-ANDROID');
    if (scenario === 'short') rows.splice(3);
    if (scenario === 'unread') timeline.unreadViewportRead = true;
    if (scenario === 'search') timeline.pendingJumpId = '1';
    if (scenario === 'collapsed') rows.slice(1).forEach(row => { row.revoked = true; });
    timeline.syncChatWindowRows();
    timeline.updateChatWindow(true);
    expect(timeline.chatRenderWindow.value).toMatchObject({ start: 0, end: rows.length });
  }
});

it('keeps the live history window bounded and tracks only actual window updates', () => {
  const observeWindowFlush = vi.fn();
  const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
    ...chatTimelineImports,
    createListDiagnosticPerformance: () => ({ observeWindowFlush }),
    chatForegroundPressure: { value: false },
    setTimeout: vi.fn(() => 1),
  }, 'APP-HARMONY');
  const timeline = new Timeline({
    session: { isChatActive: () => true, isGroupLike: { value: false } },
    presentation: { dividerTimeOf: () => "" },
    gestures: { cancelChatRowPress: vi.fn() },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn(), restoreCachedChatWindowRow: vi.fn() },
  });
  timeline.messages.value = Array.from({ length: 1000 }, (_, index) => Object.assign(new ImMsgRow(), {
    msgId: String(index + 1), msgType: 'text', status: 1, bodyText: 'hello', replyId: '',
    imageUrl: '', imageAtts: [], linkAtts: [], audioUrl: '', videoUrl: '',
    cardTitle: '', mergeItems: [], voipMediaType: '',
  }));
  const visible = () => timeline.chatRows.value.entries.map((entry: { message: { msgId: string } | null }) => entry.message).filter(Boolean);
  timeline.putChatAnchorInWindow('chat-bottom');
  expect(visible().at(-1)?.msgId).toBe('1000');
  expect(visible().length).toBeLessThan(40);
  expect(observeWindowFlush).toHaveBeenCalledTimes(1);

  timeline.updateChatWindow();
  expect(observeWindowFlush).toHaveBeenCalledTimes(1);

  timeline.putChatAnchorInWindow('msg-1');
  expect(visible()[0]?.msgId).toBe('1');
  expect(visible().length).toBeLessThan(40);
  expect(timeline.chatRows.value.count).toBe(1000);
  expect(observeWindowFlush).toHaveBeenCalledTimes(2);
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("keeps image bindings through a fast reversal but bounds the retained window on %s", platform => {
  const pressure = { value: false };
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, chatForegroundPressure: pressure,
    createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
    setTimeout: () => 1,
  }, platform);
  const media = { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn(), restoreCachedChatWindowRow: vi.fn() };
  const timeline = new Timeline({
    session: { isChatActive: () => true, isGroupLike: { value: false } },
    gestures: { cancelChatRowPress: vi.fn() }, presentation: { dividerTimeOf: () => "" }, media,
  });
  const rows = Array.from({ length: 500 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: String(i), msgType: "image", imageUrl: "/cache/" + i, imageLoaded: true, imageNaturalWidth: 240, imageNaturalHeight: 360,
  }));
  timeline.messages.value = rows;
  timeline.syncChatWindowRows();
  timeline.chatRowOffsets.replace(rows.map(() => 360));
  timeline.chatScrolling.value = true;
  const slide = (index: number, sign: number) => {
    timeline.chatLastScrollTop = timeline.chatRowOffsets.at(index);
    timeline.chatScrollDirection = sign;
    timeline.updateChatWindow();
    const window = timeline.chatRenderWindow.value;
    expect(window.start).toBeLessThanOrEqual(index);
    expect(timeline.chatRowOffsets.at(window.end)).toBeGreaterThanOrEqual(timeline.chatLastScrollTop + 800);
    return window;
  };
  slide(100, 1);
  const binding = timeline.chatRowBindingOf(rows[100]);
  expect(binding).toBeGreaterThan(0);
  slide(105, 1);
  timeline.chatScrolling.value = false;
  timeline.updateChatWindow();
  expect(timeline.chatRowBindingOf(rows[100])).toBe(binding);
  timeline.chatScrolling.value = true;
  slide(100, -1);
  expect(timeline.chatRowBindingOf(rows[100])).toBe(binding);
  expect(media.releaseChatWindowRow).not.toHaveBeenCalledWith(rows[100]);

  // 同一段距离，若中间隔着地图卡片，不能为了复用一张图片延长整段卡片的生命周期。
  Object.assign(rows[102], { msgType: "location", locationValid: true, imageUrl: "", imageLoaded: false });
  slide(105, 1);
  expect(timeline.chatRowBindingOf(rows[100])).toBe(0);
  expect(timeline.chatRowBindingOf(rows[102])).toBe(0);
  for (let i = 104; i < 400; i += 4) {
    const window = slide(i, 1);
    expect(window.end - window.start).toBeLessThanOrEqual(14);
  }
  expect(timeline.chatRowBindingOf(rows[392])).toBeGreaterThan(0);
  pressure.value = true;
  timeline.updateChatWindow(true);
  expect(timeline.chatRowBindingOf(rows[392])).toBe(0);
  slide(15, -1);
  expect(timeline.chatRowBindingOf(rows[396])).toBe(0);
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("retires overscan and rehydrates rich rows on %s", (platform) => {
  let measuredScrollTop = 0;
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports,
    createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
    setTimeout: vi.fn(() => 1),
    uni: {
      getWindowInfo: () => ({ windowHeight: 800 }),
      getElementById: (id: string) => ({
        getBoundingClientRect: () => ({
          top: id === "chat-window-origin" ? -measuredScrollTop : 0,
          height: id === "im-chat-body" ? 800 : 34,
        }),
      }),
    },
  }, platform);
  const releaseChatWindowRow = vi.fn();
  const cancelChatRowPress = vi.fn();
  const timeline = new Timeline({
    session: { isChatActive: () => true, isGroupLike: { value: false } },
    presentation: { dividerTimeOf: () => "", applyRichToRow: (row: ImMsgRow) => { row.lines = [new ImRichLine()]; } },
    gestures: { cancelChatRowPress },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow, restoreCachedChatWindowRow: vi.fn() },
  });
  const rows = Array.from({ length: 500 }, (_, index) => Object.assign(new ImMsgRow(), {
    msgId: String(index + 1), bodyFormatted: true, bodyText: "**text**",
  }));
  timeline.messages.value = rows;
  timeline.syncChatWindowRows();
  timeline.chatLastScrollTop = timeline.chatRowOffsets.at(100);
  timeline.chatScrolling.value = true;
  timeline.updateChatWindow();
  const moving = timeline.chatRenderWindow.value;
  const edge = rows[moving.start];
  const oldBinding = timeline.chatRowBindingOf(edge);
  const center = rows[100];
  const centerBinding = timeline.chatRowBindingOf(center);
  expect(oldBinding).toBeGreaterThan(0);
  expect(edge.lines).toHaveLength(1);

  timeline.chatScrolling.value = false;
  timeline.updateChatWindow();
  const settled = timeline.chatRenderWindow.value;
  expect(settled.start).toBeGreaterThan(moving.start);
  expect(settled.end).toBeLessThanOrEqual(moving.end);
  expect(timeline.chatRowBindingOf(center)).toBe(centerBinding);
  expect(timeline.chatRowBindingOf(edge)).toBe(0);
  expect(cancelChatRowPress).toHaveBeenCalledWith(edge.msgId);
  expect(releaseChatWindowRow).toHaveBeenCalledWith(edge);
  expect(releaseChatWindowRow).not.toHaveBeenCalledWith(center);
  expect(edge.lines).toEqual([]);
  expect(edge.bodyText).toBe("**text**");

  measuredScrollTop = timeline.chatLastScrollTop;
  timeline.measureChatWindow();
  const measured = timeline.chatRenderWindow.value;
  expect(measured.end).toBeGreaterThan(settled.end);
  expect(timeline.chatRowOffsets.at(measured.start)).toBeLessThanOrEqual(measuredScrollTop);
  expect(timeline.chatRowOffsets.at(measured.end)).toBeGreaterThanOrEqual(measuredScrollTop + 800);

  timeline.putChatAnchorInWindow("msg-" + edge.msgId);
  expect(edge.lines).toHaveLength(1);
  expect(timeline.chatRowBindingOf(edge)).toBeGreaterThan(oldBinding);

  const replacement = Object.assign(new ImMsgRow(), { msgId: edge.msgId, bodyFormatted: true, bodyText: "**edited**" });
  const index = rows.indexOf(edge);
  timeline.applyHistoryRowBodies(new Map([[index, replacement]]));
  expect(timeline.chatRowBindingOf(edge)).toBe(0);
  expect(edge.lines).toEqual([]);
  expect(replacement.lines).toHaveLength(1);
  expect(timeline.chatRowBindingOf(replacement)).toBeGreaterThan(oldBinding);
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("preserves video row geometry when unmeasured rows leave the scrolling window on %s", (platform) => {
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports,
    createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
    setTimeout: vi.fn(() => 1),
    uni: {
      getWindowInfo: () => ({ windowHeight: 800 }),
      getElementById: (id: string) => id.startsWith("msg-")
        ? { getBoundingClientRect: () => ({ height: 168 }) } : null,
    },
  }, platform);
  const timeline = new Timeline({
    session: { isChatActive: () => true, isGroupLike: { value: false }, convId: { value: "conv" } },
    presentation: { dividerTimeOf: () => "" },
    gestures: { cancelChatRowPress: vi.fn() },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn(), restoreCachedChatWindowRow: vi.fn() },
  });
  timeline.messages.value = Array.from({ length: 100 }, (_, index) => Object.assign(new ImMsgRow(), {
    msgId: String(index), msgType: "video", videoUrl: "/video", status: 1,
  }));
  timeline.syncChatWindowRows();
  timeline.chatScrolling.value = true;
  timeline.chatLastScrollTop = timeline.chatRowOffsets.at(50);
  timeline.updateChatWindow();
  const positionOf = (id: string): number => {
    let top = 0;
    for (const entry of timeline.chatRows.value.entries) {
      if (entry.message?.msgId === id) return top;
      top += entry.message != null ? 168 : parseFloat(entry.spacerStyle.height);
    }
    throw new Error("anchor row missing");
  };
  const before = positionOf("55");
  timeline.chatLastScrollTop = timeline.chatRowOffsets.at(55);
  timeline.updateChatWindow();
  expect(positionOf("55")).toBe(before);
});

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("prepares deferred long history only when it enters the window on %s", (platform) => {
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports,
    createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
    setTimeout: vi.fn(() => 1),
  }, platform);
  const timeline = new Timeline({
    session: { isChatActive: () => true, isGroupLike: { value: false } },
    presentation: { dividerTimeOf: () => "", applyRichToRow: (row: ImMsgRow) => applyChatRichText(row, []) },
    gestures: { cancelChatRowPress: vi.fn() },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn(), restoreCachedChatWindowRow: vi.fn() },
  });
  const rows = Array.from({ length: 100 }, (_, index) => {
    const row = Object.assign(new ImMsgRow(), { msgId: String(index + 1), bodyText: "**long** ".repeat(100) });
    applyChatRichText(row, [], true);
    return row;
  });
  timeline.messages.value = rows;
  timeline.putChatAnchorInWindow("msg-1");
  expect(rows[0].bodyPreview).toContain("long");
  expect(rows[0].bodyPreviewDeferred).toBe(false);
  expect(rows[99].bodyPreviewDeferred).toBe(true);
  expect(rows[99].bodyPreview).toBe("");
  timeline.putChatAnchorInWindow("chat-bottom");
  expect(rows[99].bodyPreviewDeferred).toBe(false);
  expect(rows[99].bodyPreview).toContain("long");
});

it("refreshes the iOS history window from the actual offset when pagination unlocks", () => {
  const body = { scrollTop: 3500 };
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports,
    uni: { getWindowInfo: () => ({ windowWidth: 390, windowHeight: 800 }), getElementById: (id: string) => id === "im-chat-body" ? body : null },
    createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
    setTimeout: vi.fn(() => 1),
  }, "APP-IOS");
  const timeline = new Timeline({
    session: { isChatActive: () => true, isGroupLike: { value: false } },
    presentation: { dividerTimeOf: () => "" },
    gestures: { cancelChatRowPress: vi.fn() },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn(), restoreCachedChatWindowRow: vi.fn() },
  });
  timeline.messages.value = Array.from({ length: 100 }, (_, index) => Object.assign(new ImMsgRow(), {
    msgId: String(index + 1), msgType: "text", status: 1, bodyText: "hello",
  }));
  timeline.historyLock.value = true;
  timeline.putChatAnchorInWindow("msg-1");
  expect(timeline.chatRenderWindow.value.end).toBeLessThan(40);
  timeline.releaseHistoryLock("stable");
  expect(timeline.chatRowOffsets.coversViewport(timeline.chatRenderWindow.value, body.scrollTop, 800)).toBe(true);
});

it("鸿蒙手势接管未读定位后释放旧锚点，跨未读线折返时文字行不会换绑到别的消息", async () => {
  const { timeline: t } = firstPageFixture("APP-HARMONY");
  t.messages.value = Array.from({ length: 90 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: String(i + 1), status: 1, msgType: i === 85 ? "system" : "text",
    bodyText: "群内的消息".repeat(i % 3 + 1), bodyFormatted: i % 3 === 0, lines: [{}],
  }));
  t.view.presentation.applyRichToRow = (row: ImMsgRow) => { row.lines = [{}]; };
  t.view.session.isChatCurrent = () => true;
  t.view.realtime = { reportReadIfNeeded: vi.fn() };
  t.entryUnreadSnapshot = 5;
  t.unreadViewportRead = true;
  await t.locateFirstUnread();
  expect(t.scrollAnchor.value).toBe("msg-86");
  expect(t.unreadDividerMsgId.value).toBe("86");
  t.listSettled.value = true;
  t.shouldPullHistoryFromTop();
  expect(t.scrollAnchor.value).toBe("");
  t.chatScrolling.value = true;
  const owners = new Map<string, string>();
  for (const index of [75, 61, 76, 65, 79]) {
    t.chatLastScrollTop = t.chatRowOffsets.at(index);
    t.updateChatWindow();
    const visible = t.chatRows.value.entries.filter((e: any) => e.message != null);
    expect(visible.length).toBeLessThan(45);
    for (const entry of visible) {
      const id = entry.message.msgId;
      expect(owners.get(entry.key) ?? id).toBe(id);
      owners.set(entry.key, id);
    }
  }
  expect(t.unreadDividerMsgId.value).toBe("86");
  expect(t.chatRows.value.entries.slice(-5).map((e: any) => e.message?.msgId)).toEqual(["86", "87", "88", "89", "90"]);
  t.messages.value.push(Object.assign(new ImMsgRow(), { msgId: "91", msgType: "text", status: 1, bodyText: "新到达" }));
  t.updateChatWindow(true);
  t.reportReadAuto();
  expect(t.unreadDividerMsgId.value).toBe("86");
  expect(t.scrollAnchor.value).toBe("");
});

it("keeps iOS message keys tied to the message when paging through image history", () => {
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports,
    createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
    setTimeout: vi.fn(() => 1),
  }, "APP-IOS");
  const timeline = new Timeline({
    session: { isChatActive: () => true, isGroupLike: { value: false } },
    presentation: { dividerTimeOf: () => "", applyRichToRow: vi.fn() },
    gestures: { cancelChatRowPress: vi.fn() },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn(), restoreCachedChatWindowRow: vi.fn() },
  });
  timeline.messages.value = Array.from({ length: 100 }, (_, index) => Object.assign(new ImMsgRow(), {
    msgId: String(index + 1), msgType: "rich_text", status: 1,
    imageAtts: [Object.assign(new ImMsgAtt(), { url: "/attachment.png" })],
  }));
  const rendered = () => timeline.chatRows.value.entries.filter((entry: { message: unknown }) => entry.message);
  timeline.putChatAnchorInWindow("chat-bottom");
  const latest = rendered();
  expect(latest.length).toBeLessThan(40);
  expect(latest.every((entry: { key: string; message: ImMsgRow }) => entry.key === `row:${entry.message.msgId}`)).toBe(true);
  timeline.putChatAnchorInWindow("msg-1");
  const older = rendered();
  expect(older.length).toBeLessThan(40);
  expect(older.every((entry: { key: string; message: ImMsgRow }) => entry.key === `row:${entry.message.msgId}`)).toBe(true);
  const latestKeys = new Map(latest.map((entry: { key: string; message: ImMsgRow }) => [entry.key, entry.message.msgId]));
  expect(older.every((entry: { key: string; message: ImMsgRow }) => !latestKeys.has(entry.key) || latestKeys.get(entry.key) === entry.message.msgId)).toBe(true);
});

it("reuses compatible media slots and preserves overlapping messages and playback", () => {
  const timers: (() => void)[] = [];
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports,
    createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
    setTimeout: (callback: () => void) => timers.push(callback),
    clearTimeout: vi.fn(),
  }, "APP-ANDROID");
  const releaseChatWindowRow = vi.fn();
  const cancelChatRowPress = vi.fn();
  const timeline = new Timeline({
    session: { isChatActive: () => true, isGroupLike: { value: false }, convId: { value: "conv" } },
    presentation: { dividerTimeOf: () => "" },
    gestures: { cancelChatRowPress },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow, restoreCachedChatWindowRow: vi.fn() },
  });
  const imageAttachment = Object.assign(new ImMsgAtt(), { url: "/attachment.png" });
  timeline.messages.value = Array.from({ length: 150 }, (_, index) => Object.assign(new ImMsgRow(), {
    msgId: String(index + 1),
    msgType: index === 149 ? "video" : index % 2 === 0 ? "image" : "rich_text",
    status: 1, bodyText: "text " + index, senderAvatar: "/avatar/" + index,
    imageUrl: index % 2 === 0 ? "/test-image/" + index : "",
    imageAtts: index % 2 !== 0 ? [imageAttachment] : [],
    videoUrl: index === 149 ? "/test-video" : "",
  }));
  const rows = () => timeline.chatRows.value.entries.filter((entry: { message: unknown }) => entry.message);
  const keyPrefix = "message-slot:";
  const slotRows = (): { key: string; message: ImMsgRow }[] =>
    rows().filter((entry: { key: string }) => entry.key.startsWith(keyPrefix));
  timeline.putChatAnchorInWindow("chat-bottom");
  expect(rows().at(-1)?.key).toBe("row:150");
  const lastSlots = slotRows().map(({ key, message }) => [key, message.msgId]);
  timeline.setChatVideoPinned("150", true);
  timeline.chatScrolling.value = true;
  timeline.putChatAnchorInWindow("msg-1");
  expect(rows().at(-1)?.key).toBe("row:150");
  timeline.setChatVideoPinned("150", false);
  expect(rows().at(-1)?.key).not.toBe("row:150");
  const firstSlots = slotRows();
  const shared = Math.min(firstSlots.length, lastSlots.length);
  expect(shared).toBeGreaterThan(1);
  const oldKeys = new Set(lastSlots.map(([key]) => key));
  expect(firstSlots.some(({ key }) => key.startsWith("message-slot:picture:") && oldKeys.has(key))).toBe(true);
  expect(firstSlots.some(({ key }) => key.startsWith("message-slot:pictures:") && oldKeys.has(key))).toBe(true);
  expect(firstSlots[0].message).toMatchObject({ msgId: "1", imageUrl: "/test-image/0", senderAvatar: "/avatar/0" });
  expect(firstSlots[1].message).toMatchObject({ msgId: "2", bodyText: "text 1", imageAtts: [imageAttachment] });
  expect(rows().every((entry: { message: ImMsgRow }) => timeline.isChatRowDetailed(entry.message.msgId))).toBe(true);
  expect(releaseChatWindowRow).toHaveBeenCalled();
  expect(cancelChatRowPress).toHaveBeenCalledWith("150");
  const before = new Map(firstSlots.map(({ key, message }) => [message.msgId, key]));
  timeline.putChatAnchorInWindow("msg-4");
  const overlap = slotRows().filter(({ message }) => before.has(message.msgId));
  expect(overlap.length).toBeGreaterThan(0);
  expect(overlap.every(({ key, message }) => before.get(message.msgId) === key)).toBe(true);
});

it("keeps visible rows complete throughout deep history pagination", () => {
  const pressure = { value: false };
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports,
    chatForegroundPressure: pressure,
    createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
    setTimeout: vi.fn(() => 1),
  }, "APP-ANDROID");
  const timeline = new Timeline({
    session: { isChatActive: () => true, isGroupLike: { value: false } },
    gestures: { cancelChatRowPress: vi.fn() },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn(), restoreCachedChatWindowRow: vi.fn() },
    presentation: { applyRichToRow: vi.fn(), dividerTimeOf: () => "" },
  });
  timeline.messages.value = Array.from({ length: 500 }, (_, index) => Object.assign(new ImMsgRow(), {
    msgId: String(index + 1), msgType: "image", imageUrl: "/test-image",
  }));
  for (let index = 1; index < 500; index += 24) {
    timeline.putChatAnchorInWindow("msg-" + index);
  }
  expect(timeline.chatRenderProtected.value).toBe(false);
  timeline.putChatAnchorInWindow("msg-400");
  const visible = timeline.chatRows.value.entries.filter((entry: { message: ImMsgRow | null }) => entry.message != null);
  expect(visible.some((entry: { message: ImMsgRow }) => entry.message.msgId === "400")).toBe(true);
  expect(visible.every((entry: { message: ImMsgRow }) => timeline.isChatRowDetailed(entry.message.msgId))).toBe(true);
  expect(timeline.messages.value).toHaveLength(500);
});

it("retries a failed first page once when reconnect precedes the failure callback", async () => {
  const f = fixture(null);
  f.history.mockImplementation(async () => {
    f.timeline.handleRetry(true);
    throw new Error("network");
  });
  await f.initHistory();
  expect(f.history).toHaveBeenCalledTimes(2);
  expect(f.timeline.loadFailed.value).toBe(true);
  expect(f.timeline.loading.value).toBe(false);
  f.history.mockResolvedValue(undefined);
  f.timeline.handleRetry();
  await Promise.resolve();
  expect(f.history).toHaveBeenCalledTimes(3);
  expect(f.timeline.loadFailed.value).toBe(false);
});

it.each(['APP-IOS', 'APP-ANDROID', 'APP-HARMONY'])('%s 在页面先于 App 恢复时重放一次挂起的定位，不抢走已显示会话的阅读位置', async platform => {
  vi.useFakeTimers();
  try {
    let active = false;
    const revision = { value: 0 };
    let resume: () => void;
    const Timeline = loadUtsClass('pages/message/components/chat-view-runtime/chat-timeline.uts', 'ChatTimeline', {
      ...chatTimelineImports, createListDiagnosticPerformance: () => ({}), nextTick: (fn: () => void) => Promise.resolve().then(fn),
      appForegroundRevision: revision,
      watch: (get: () => unknown, cb: () => void) => {
        const before = get();
        revision.value++;
        if (get() !== before) resume = cb;
      },
    }, platform);
    const timeline = new Timeline({ session: {
      isChatCurrent: () => true, chatInitialized: true, isChatActive: () => active, allowsHiddenEntrySettle: () => false,
    } });
    timeline.recordChatLifecycle = vi.fn();
    timeline.putChatAnchorInWindow = vi.fn();
    timeline.scheduleJumpLatestCheck = vi.fn();
    timeline.watchChatWindow();
    timeline.scrollToAnchorWithSettle('msg-10');
    resume!();
    expect(timeline.deferredAnchor).toBe('msg-10');
    active = true;
    resume!();
    resume!();
    await vi.advanceTimersByTimeAsync(400);
    expect(timeline.listSettled.value).toBe(true);
    expect(timeline.scrollAnchor.value).toBe('msg-10');
    timeline.entryFollowLatest = false;
    resume!();
    expect(timeline.putChatAnchorInWindow).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("鸿蒙慢布局在揭幕前后分别限一次纠偏，已触摸或末端可见时不抢位置", () => {
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
    uni: { ...chatTimelineImports.uni, getElementById: (id: string) => ({
      getBoundingClientRect: () => ({ top: id === "im-chat-body" ? 100 : 40, height: 600 }),
    }) },
  }, "APP-HARMONY");
  const timeline = new Timeline({ session: { isChatActive: () => true } });
  timeline.messages.value = [new ImMsgRow()];
  timeline.scrollAnchor.value = "chat-bottom";
  expect(timeline.correctMissedEntryBottom(0)).toBe(false);
  timeline.entryUserTouched = true;
  expect(timeline.correctMissedEntryBottom(240)).toBe(false);
  timeline.entryUserTouched = false;
  expect(timeline.correctMissedEntryBottom(240)).toBe(true);
  expect(timeline.resumeScrollTop.value).toBeGreaterThanOrEqual(300);
  expect(timeline.correctMissedEntryBottom(500)).toBe(false);
  const oldTop = timeline.resumeScrollTop.value;
  timeline.listSettled.value = true;
  expect(timeline.correctMissedEntryBottom(0)).toBe(false);
  expect(timeline.correctMissedEntryBottom(240)).toBe(true);
  expect(timeline.resumeScrollTop.value).not.toBe(oldTop);
  expect(timeline.correctMissedEntryBottom(240)).toBe(false);
});

it("预取仅可被同一会话、同一轮历史和同一删除版本使用", async () => {
  let revision = 0;
  const api = vi.fn(async (convId, before, limit) => ({ code: "0000", data: { records: [{ convId, before, limit }] } }));
  const Source = loadUtsClass("pages/message/components/chat-view-runtime/chat-history-source.uts", "ChatHistorySource", {
    ...chatTimelineImports, apiImMessages: api, chatDeleteVersion: () => revision,
    apiResCode: (r: { code: string }) => r.code, apiResData: (r: { data: unknown }) => r.data, SUCCESS_CODE: "0000",
  });
  const source = new Source();
  const read = (convId: string, generation: number) => source.readPage(convId, 99, generation, () => true, vi.fn());
  source.prefetch("a", 99, 0);
  source.prefetch("a", 99, 0);
  await read("a", 0);
  expect(api.mock.calls).toEqual([["a", 99, 80]]);
  source.prefetch("a", 99, 0);
  expect((await read("b", 0)).data.records[0].convId).toBe("b");
  await read("a", 1);
  revision++;
  await read("a", 0);
  expect(api).toHaveBeenCalledTimes(5);
});

it("鸿蒙首屏过慢且没有 scroll 回调时保留尾部窗口，手指接管即允许上翻", () => {
  const { timeline } = firstPageFixture("APP-HARMONY");
  timeline.putChatAnchorInWindow("chat-bottom");
  timeline.scrollAnchor.value = "chat-bottom";
  const start = timeline.chatRenderWindow.value.start;
  timeline.listSettled.value = true;
  timeline.chatWindowAnchorUntil = Date.now() - 1000;
  timeline.settlingAnchor = "chat-bottom";
  timeline.scrollAnchor.value = "";
  timeline.updateChatWindow(true);
  expect(timeline.chatRenderWindow.value.start).toBe(start);
  timeline.scrollAnchor.value = "chat-bottom";
  timeline.settlingAnchor = "";
  timeline.chatLastScrollTop = 0;
  timeline.updateChatWindow(true);
  expect(timeline.chatRenderWindow.value.start).toBe(start);
  timeline.shouldPullHistoryFromTop();
  timeline.updateChatWindow(true);
  expect(timeline.chatRenderWindow.value.start).toBe(0);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 原生滚底且末行可见即可展示，撤销滞后的定位重试", async platform => {
  vi.useFakeTimers();
  try {
    const t = entryLayout(platform, () => 698, {}, () => ({ top: 620, height: 78 }));
    t.historyDiagnostics.scroll = vi.fn();
    t.updateChatWindow = vi.fn();
    t.scrollToBottom();
    await Promise.resolve();
    t.handleChatScroll({ detail: { scrollTop: 1000, deltaY: 1000 } });
    expect(t.listSettled.value).toBe(true);
    t.scrollAnchor.value = "";
    await vi.advanceTimersByTimeAsync(120);
    expect(t.scrollAnchor.value).toBe("");
  } finally {
    vi.useRealTimers();
  }
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 首批 40 条视频快速滑到历史入口时不同时挂满整页", platform => {
  const { timeline: t, rows } = firstPageFixture(platform);
  t.messages.value = rows.concat(rows.map((row, i) => Object.assign(new ImMsgRow(), row, { msgId: String(i + 21) })));
  t.putChatAnchorInWindow("chat-bottom");
  t.listSettled.value = true;
  t.entryUserTouched = true;
  t.entryFollowLatest = false;
  t.shouldPullHistoryFromTop();
  t.chatScrolling.value = true;
  for (let i = 32; i >= 0; i -= 4) {
    t.chatLastScrollTop = t.chatRowOffsets.at(i);
    t.updateChatWindow();
    const w = t.chatRenderWindow.value;
    expect(w.start).toBeLessThanOrEqual(i);
    expect(t.chatRowOffsets.at(w.end)).toBeGreaterThanOrEqual(t.chatLastScrollTop + 800);
    expect(w.end - w.start).toBeLessThan(16);
  }
  expect(t.shouldPullHistoryFromTop()).toBe(true);
});

it.each([[true, false], [false, false], [true, true]])("鸿蒙历史前插保留正文锚点，按拖动 %s 和内存保护 %s 预留上一屏", (moving, protectedWindow) => {
  const { timeline: t } = firstPageFixture("APP-HARMONY");
  t.messages.value = Array.from({ length: 120 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: String(i), msgType: "text", bodyText: "短消息", status: 1,
  }));
  t.listSettled.value = true;
  t.entryUserTouched = true;
  t.entryFollowLatest = false;
  t.chatScrolling.value = moving;
  t.chatRenderProtected.value = protectedWindow;
  t.loadingOlder.value = true;
  t.chatScrollDirection = -1;
  t.putChatAnchorInWindow("msg-80");
  const anchor = t.chatRowOffsets.at(80);
  const viewport = t.chatViewport;
  const initial = t.chatRenderWindow.value;
  expect(t.isChatRowDetailed("80")).toBe(true);
  expect(t.chatRowOffsets.coversViewport(initial, anchor, viewport)).toBe(true);
  const compact = t.chatRowOffsets.range(anchor, viewport, true);
  expect(initial.end).toBe(compact.end);
  if (moving && !protectedWindow) {
    expect(initial.start).toBe(compact.start - 2);
  } else {
    expect(initial.start).toBe(compact.start);
    expect(anchor - t.chatRowOffsets.at(initial.start)).toBeLessThan(viewport / 2);
  }
  t.loadingOlder.value = false;
  t.chatRenderProtected.value = false;
  t.chatScrolling.value = true;
  t.shouldPullHistoryFromTop();
  t.chatLastScrollTop = anchor - 100;
  t.updateChatWindow();
  expect(t.chatRowOffsets.coversViewport(t.chatRenderWindow.value, anchor - 100, viewport, -1)).toBe(true);
  expect(t.isChatRowDetailed("80")).toBe(true);
  if (moving && !protectedWindow) {
    // 上方紧邻一张图片和一条超过一屏的长文，挂上这两条就能盖住上翻路程。
    t.chatRowOffsets.setHeight(79, viewport / 2);
    t.chatRowOffsets.setHeight(78, viewport * 2);
    t.loadingOlder.value = true;
    t.putChatAnchorInWindow("msg-80");
    expect(t.chatRenderWindow.value.start).toBe(78);
    expect(t.chatRowOffsets.coversViewport(t.chatRenderWindow.value, t.chatRowOffsets.at(80), viewport, -1)).toBe(true);
  }
});

it("鸿蒙长文首屏翻到历史入口时只保留附近正文，折返可重新显示末条", () => {
  const { timeline: t } = firstPageFixture("APP-HARMONY");
  t.messages.value = Array.from({ length: 40 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: String(i + 1), msgType: "text", bodyText: "长消息".repeat(100), status: 1,
  }));
  t.putChatAnchorInWindow("chat-bottom");
  t.listSettled.value = true;
  t.entryUserTouched = true;
  t.entryFollowLatest = false;
  t.shouldPullHistoryFromTop();
  t.chatScrolling.value = true;
  t.chatScrollDirection = -1;
  t.chatLastScrollTop = 0;
  t.updateChatWindow();
  expect(t.isChatRowDetailed("1")).toBe(true);
  expect(t.isChatRowDetailed("40")).toBe(false);
  expect(t.shouldPullHistoryFromTop()).toBe(true);
  t.chatScrollDirection = 1;
  t.chatLastScrollTop = t.chatRowOffsets.at(40) - 800;
  t.updateChatWindow();
  expect(t.isChatRowDetailed("40")).toBe(true);
  expect(t.isChatRowDetailed("1")).toBe(false);
});

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 文字为主的首批消息来回滚动不重复挂载末行", platform => {
  const { timeline: t, restore } = firstPageFixture(platform);
  t.messages.value = Array.from({ length: 40 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: String(i + 1), msgType: "text", bodyText: "一条文字消息", status: 1,
  }));
  t.putChatAnchorInWindow("chat-bottom");
  t.listSettled.value = true;
  t.entryUserTouched = true;
  t.entryFollowLatest = false;
  t.shouldPullHistoryFromTop();
  t.chatScrolling.value = true;
  restore.mockClear();
  t.chatLastScrollTop = 0;
  t.updateChatWindow();
  expect(t.chatRenderWindow.value.start).toBe(0);
  t.chatLastScrollTop = t.chatRowOffsets.at(40) - 800;
  t.updateChatWindow();
  expect(restore.mock.calls.some(([row]) => row.msgId === "40")).toBe(false);
});

it("鸿蒙首屏还差不到 120px 时也要显示完整末条，不把接近最新当作已贴底", () => {
  const query = {
    select: () => ({ boundingClientRect: () => {} }),
    exec: (cb: (result: unknown[]) => void) => cb([{ top: 100, height: 600 }, { top: 790 }]),
  };
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
    uni: { ...chatTimelineImports.uni, createSelectorQuery: () => query, getElementById: (id: string) => ({
      getBoundingClientRect: () => ({ top: id === "im-chat-body" ? 100 : -300, height: 600 }),
    }) },
  }, "APP-HARMONY");
  const t = new Timeline({
    session: { isChatCurrent: () => true, isChatActive: () => true },
    messageActions: { multiSelectMode: { value: false } }, keyboard: { kbLandedTs: 0, bodySlackPx: { value: 0 } },
  });
  t.messages.value = [new ImMsgRow()];
  t.listSettled.value = true;
  t.scrollAnchor.value = "chat-bottom";
  t.scheduleJumpLatestCheck = vi.fn();
  t.checkJumpLatest();
  expect(t.resumeScrollTop.value).toBeGreaterThanOrEqual(490);
  expect(t.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
});

/** 诊断开启时的依赖。进页记录到揭幕或页面卸载时才写出。 */
function recording(record: ReturnType<typeof vi.fn>, extra: Record<string, unknown> = {}) {
  return {
    recordDiagnosticMeasurements: record,
    canRecordLocalDiagnosticLogs: () => true,
    createListDiagnosticPerformance: () => ({ startData: () => 1, timedDataReady: vi.fn(), setStage: vi.fn(), listInstance: '1798183042383-54' }),
    ChatPerformance: class { lifecycle() {} },
    ...extra,
  };
}
const entryLine = (record: ReturnType<typeof vi.fn>, index = 0) => record.mock.calls[index] as [string, string, string];

it('进页记录等到揭幕才写：从页面显示起算的揭幕耗时、列表有尺寸的时刻、加载提示时长和揭幕路径', async () => {
  vi.useFakeTimers();
  try {
    const record = vi.fn();
    const f = fixture([{ msgId: 'cached' }], null, recording(record));
    f.timeline.scheduleJumpLatestCheck = vi.fn();
    await f.initHistory();
    expect(record).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10);
    f.timeline.noteChatPageShown(Date.now());
    vi.advanceTimersByTime(30);
    f.timeline.noteChatListLaidOut();
    vi.advanceTimersByTime(45);
    f.timeline.finishSettle('probe');
    const [name, route, line] = entryLine(record);
    expect([name, route]).toEqual(['chat_entry', '/pages/message/chat']);
    expect(line).toContain('list_instance=1798183042383-54 trigger=entry entry=page source=memory target=bottom');
    expect(line).toMatch(/reveal_ms=75 layout_ms=30 indicator_ms=0 reason=probe$/);
    f.timeline.finishSettle('follow');
    expect(record).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('到离开都没揭幕的进页在卸载时写出；磁盘快照记作 disk；页面显示之前的加载提示不计入', async () => {
  vi.useFakeTimers();
  try {
    const record = vi.fn();
    const f = fixture([{ msgId: 'cached' }], null, recording(record, { cachedChatRecordsFromDisk: () => true }));
    await f.initHistory();
    f.timeline.noteEntryLoading(true);
    vi.advanceTimersByTime(10);
    f.timeline.noteChatPageShown(Date.now());
    vi.advanceTimersByTime(40);
    f.timeline.noteEntryLoading(false);
    expect(record).not.toHaveBeenCalled();
    f.timeline.recordChatLifecycle('dispose');
    expect(entryLine(record)[2]).toMatch(/source=disk target=bottom .*reveal_ms=-1 layout_ms=-1 indicator_ms=40 reason=none$/);
  } finally {
    vi.useRealTimers();
  }
  const record = vi.fn();
  const network = fixture(null, null, recording(record));
  await network.initHistory();
  network.timeline.recordChatLifecycle('dispose');
  expect(entryLine(record)[2]).toMatch(/trigger=entry entry=page source=network target=bottom info_ms=0 paint_ms=0/);
});

it('加载提示的显示条件只有一处：网络首屏排版期间显示，命中缓存时不显示', () => {
  const timeline = fixture(null).timeline;
  timeline.view.navigation = { showGroupWelcome: { value: false } };
  timeline.messages.value = [new ImMsgRow()];
  timeline.listSettled.value = false;
  expect(timeline.entryLoadingVisible.value).toBe(true);
  timeline.entryFromCache.value = true;
  expect(timeline.entryLoadingVisible.value).toBe(false);
  timeline.entryFromCache.value = false;
  timeline.view.navigation.showGroupWelcome.value = true;
  expect(timeline.entryLoadingVisible.value).toBe(false);
  timeline.view.navigation.showGroupWelcome.value = false;
  timeline.listSettled.value = true;
  expect(timeline.entryLoadingVisible.value).toBe(false);
  timeline.messages.value = [];
  timeline.loading.value = true;
  expect(timeline.entryLoadingVisible.value).toBe(true);
});

it.each(['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'])('%s 重进先挂满可见的两条竖屏视频，首帧不挂屏外视频', platform => {
  const { timeline, rows, restore } = firstPageFixture(platform, 640);
  Object.assign(timeline.view.session, {
    isChatActive: () => false, allowsHiddenEntrySettle: () => false, canLayoutBeforeFirstShow: () => true,
  });
  timeline.entryFromCache.value = true;
  timeline.scrollToBottom();
  expect(restore.mock.calls.map(([row]) => row.msgId)).toEqual(rows.slice(-2).map(row => row.msgId));
  expect(timeline.chatRenderWindow.value.end).toBe(rows.length);
});

it.each(['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'])('%s 缓存列表先于 onShow 布局时直接显示末条，onShow 不重复滚动', platform => {
  let active = false;
  const pin = vi.fn(() => () => {});
  const timeline = entryLayout(platform, () => 698, {
    isChatActive: () => active, canLayoutBeforeFirstShow: () => !active,
  }, () => ({ top: 600, height: 98 }), { pinChatBottomBeforeDraw: pin });
  timeline.view.gestures = { pullEntryDialog: false };
  timeline.entryFromCache.value = true;
  timeline.scrollToBottom();
  expect(timeline.scrollAnchor.value).toBe('chat-bottom');
  expect(timeline.listSettled.value).toBe(false);
  timeline.noteChatListLaidOut();
  expect(timeline.listSettled.value).toBe(true);
  active = true;
  timeline.resumeDeferredAnchor();
  expect(timeline.putChatAnchorInWindow).toHaveBeenCalledOnce();
  expect(timeline.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
  expect(pin).toHaveBeenCalledTimes(platform === 'APP-ANDROID' ? 1 : 0);
});

it('安卓首条未读转场后保留绘制前保护，用户一触摸就停止校正', () => {
  let top = 920;
  const pin = vi.fn(() => { top = 100; return vi.fn(); });
  const t = entryLayout('APP-ANDROID', () => 1200, {
    isChatActive: () => false, canLayoutBeforeFirstShow: () => true,
  }, () => ({ top, height: 70 }), { pinChatBottomBeforeDraw: pin });
  t.view.gestures = { pullEntryDialog: false };
  t.entryFromCache.value = true;
  t.unreadViewportRead = true;
  t.unreadDividerMsgId.value = '10';
  t.scrollToAnchorWithSettle('msg-10');
  t.noteChatListLaidOut();
  expect(t.listSettled.value).toBe(true);
  const keep = (pin.mock.calls[0] as any)[2];
  expect(keep()).toBe(true);
  t.entryUserTouched = true;
  expect(keep()).toBe(false);
  t.releaseEntryBottomPin();
});

it.each(['原生滚动没有回调', '页面离开', '用户已接管'])('安卓缓存分隔线在首帧之后才落位时复核位置（%s）', async scenario => {
  vi.useFakeTimers();
  try {
    let top = 930;
    const t = entryLayout('APP-ANDROID', () => 1200, {}, () => ({ top, height: 78 }));
    t.view.gestures = { pullEntryDialog: false };
    t.entryFromCache.value = true;
    t.unreadViewportRead = true;
    t.unreadDividerMsgId.value = '10';
    t.scrollToAnchorWithSettle('msg-10');
    await vi.advanceTimersByTimeAsync(1);
    t.noteChatListLaidOut();
    expect(t.listSettled.value).toBe(false);
    if (scenario === '页面离开') t.cancelSettle();
    if (scenario === '用户已接管') t.entryUserTouched = true;
    await vi.advanceTimersByTimeAsync(28);
    top = 100;
    await vi.advanceTimersByTimeAsync(36);
    expect(t.listSettled.value).toBe(scenario === '原生滚动没有回调');
    if (t.listSettled.value) {
      await vi.advanceTimersByTimeAsync(200);
      expect(t.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
    }
    t.cancelSettle();
  } finally { vi.useRealTimers(); }
});

it('鸿蒙真机首轮长文已有高度却仍在列表外，等行挂载后再用实际原点定位', async () => {
  vi.useFakeTimers();
  try {
    let mounted = false, headerReady = false, y = 0;
    const scrollTo = vi.fn(({ yOffset }) => { y = yOffset; });
    const t = entryLayout('APP-HARMONY', () => null);
    const body = { scroller: { scrollTo, currentOffset: () => ({ yOffset: y }) },
      getBoundingClientRect: () => ({ top: 89, height: 587 }) };
    t.readChatWindowNodes = () => new Map<string, unknown>([
      ['im-chat-body', body],
      ['chat-window-origin', { getBoundingClientRect: () => ({ top: mounted ? (headerReady ? 155 : 107) - y : 528 }) }],
      ['msg-10', { getBoundingClientRect: () => mounted ? { top: (headerReady ? 3799 : 3751) - y, height: headerReady ? 142 : 804 } : { top: 0, height: 804 } }],
      ['chat-bottom', { getBoundingClientRect: () => ({ top: mounted ? 7426 - y : 528, height: 10 }) }],
    ]);
    t.pendingJumpId = '10';
    t.beginEntryRecord('entry');
    t.pendingJumpId = '';
    t.scrollToAnchorWithSettle('msg-10');
    await vi.advanceTimersByTimeAsync(25);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(t.listSettled.value).toBe(false);
    mounted = true;
    await vi.advanceTimersByTimeAsync(16);
    expect(scrollTo).not.toHaveBeenCalled();
    headerReady = true;
    await vi.advanceTimersByTimeAsync(60);
    expect(y).toBe(3710);
    expect(t.listSettled.value).toBe(true);
    await vi.advanceTimersByTimeAsync(700);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it.each(['长文', '跨页长文', '用户接管', '离页'])('鸿蒙搜索原生落位按行顶而不是气泡底部，滞后坐标不重复位移（%s）', async scenario => {
  vi.useFakeTimers();
  try {
    let active = true, native = 0, layout = 0;
    const scrollTo = vi.fn(({ yOffset }) => { native = yOffset; });
    const body = { scroller: { scrollTo, currentOffset: () => ({ yOffset: native }) },
      getBoundingClientRect: () => ({ top: 100, height: 600 }) };
    const t = entryLayout('APP-HARMONY', () => 2450 - layout, { isChatActive: () => active });
    t.readChatWindowNodes = () => new Map<string, unknown>([
      ['im-chat-body', body],
      ['chat-window-origin', { getBoundingClientRect: () => ({ top: 150 - layout }) }],
      ['msg-10', { getBoundingClientRect: () => ({ top: 1050 - layout, height: 1400 }) }],
      ['chat-bottom', { getBoundingClientRect: () => ({ top: 2450 - layout, height: 2 }) }],
    ]);
    if (scenario === '跨页长文') t.historyGaps = { readBoundary: { value: 10 } };
    t.pendingJumpId = '10';
    t.beginEntryRecord('entry');
    t.entryFollowLatest = false;
    t.pendingJumpId = '';
    t.scrollToAnchorWithSettle('msg-10');
    await vi.advanceTimersByTimeAsync(42);
    expect(native).toBe(950);
    expect(t.listSettled.value).toBe(false);
    if (scenario === '离页') { active = false; t.cancelSettle(true); }
    if (scenario === '用户接管') t.entryUserTouched = true;
    layout = scenario === '用户接管' ? 1150 : native;
    await vi.advanceTimersByTimeAsync(35);
    expect(t.listSettled.value).toBe(active);
    await vi.advanceTimersByTimeAsync(600);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(t.scrollAnchor.value).toBe('');
  } finally { vi.useRealTimers(); }
});

it.each(['目标迟迟未挂载', '原生滚动不可用'])('鸿蒙搜索首屏回退到原有锚点并结束等待（%s）', async scenario => {
  vi.useFakeTimers();
  try {
    const t = entryLayout('APP-HARMONY', () => 1800);
    const box = (top: number, height: number) => ({ getBoundingClientRect: () => ({ top, height }) });
    const body = { ...box(100, 600), scroller: {
      currentOffset: () => ({ yOffset: 0 }),
      scrollTo: () => { throw new Error('detached'); },
    } };
    const nodes = new Map<string, unknown>([
      ['im-chat-body', body], ['chat-window-origin', box(100, 1)], ['chat-bottom', box(1800, 2)],
    ]);
    if (scenario === '原生滚动不可用') nodes.set('msg-10', box(1050, 80));
    t.readChatWindowNodes = () => nodes;
    t.pendingJumpId = '10';
    t.beginEntryRecord('entry');
    t.pendingJumpId = '';
    t.scrollToAnchorWithSettle('msg-10');
    await vi.advanceTimersByTimeAsync(800);
    expect(t.listSettled.value).toBe(true);
    expect(t.scrollAnchor.value).toBe('msg-10');
    expect(t.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it.each(['会话内搜索', '未读首屏', '切换目标', 'APP-ANDROID', 'APP-IOS'])('保留已有锚点路径，不用鸿蒙搜索首屏接管 %s', async scenario => {
  vi.useFakeTimers();
  try {
    const t = entryLayout(scenario.startsWith('APP-') ? scenario : 'APP-HARMONY', () => 915);
    t.pendingJumpId = scenario === '未读首屏' ? '' : '10';
    t.unreadViewportRead = scenario === '未读首屏';
    t.beginEntryRecord('entry');
    t.pendingJumpId = '';
    t.listSettled.value = scenario === '会话内搜索';
    const scrollTo = vi.fn();
    const body = { getBoundingClientRect: () => ({ top: 100, height: 600 }),
      scroller: { scrollTo, currentOffset: () => ({ yOffset: 0 }) } };
    t.readChatWindowNodes = () => new Map([['im-chat-body', body]]);
    t.scrollToAnchorWithSettle('msg-10');
    if (scenario === '切换目标') t.scrollToBottom();
    await vi.advanceTimersByTimeAsync(40);
    expect(t.scrollAnchor.value).toBe(scenario === '切换目标' ? 'chat-bottom' : 'msg-10');
    expect(scrollTo).not.toHaveBeenCalled();
    t.cancelSettle();
  } finally { vi.useRealTimers(); }
});

it.each(['APP-HARMONY', 'APP-ANDROID', 'APP-IOS'].flatMap(platform =>
  ['目标贴顶', '末条已贴底', '仍在定位', '用户已接管', '有历史缺口', '非通知'].map(scenario => ({ platform, scenario }))))(
  '$platform 进页按实测位置显示，不重复滚动（$scenario）', async ({ platform, scenario }) => {
  vi.useFakeTimers();
  try {
    let top = 840, end = 952;
    const t = entryLayout(platform, () => end, {}, () => ({ top, height: 78 }));
    t.pushEntry = scenario !== '非通知';
    if (scenario === '有历史缺口') t.historyGaps = { readBoundary: { value: 10 } };
    t.pendingJumpId = '10';
    t.beginEntryRecord('entry');
    t.entryFollowLatest = false;
    t.pendingJumpId = '';
    t.scrollToAnchorWithSettle('msg-10');
    await vi.advanceTimersByTimeAsync(1);
    t.noteChatListLaidOut();
    expect(t.listSettled.value).toBe(false);
    top = scenario === '末条已贴底' || scenario === '仍在定位' ? 620 : 100;
    if (scenario === '末条已贴底') end = 698;
    t.entryUserTouched = scenario === '用户已接管';
    t.noteChatListLaidOut();
    expect(t.listSettled.value).toBe(scenario === '目标贴顶' || scenario === '末条已贴底' ||
      (scenario === '非通知' && platform === 'APP-HARMONY'));
    await vi.advanceTimersByTimeAsync(200);
    expect(t.listSettled.value).toBe(true);
    expect(t.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it.each(['首条未读贴顶', '不足一屏贴底', '用户已接管'])('缓存未读只在目标就位时提前显示，恢复页面不重复定位（%s）', scenario => {
  let top = 280, end = 870, active = false;
  const t = entryLayout('APP-ANDROID', () => end, {
    isChatActive: () => active, canLayoutBeforeFirstShow: () => !active,
  }, () => ({ top, height: 78 }));
  t.view.gestures = { pullEntryDialog: false };
  t.entryFromCache.value = true;
  t.unreadViewportRead = true;
  t.unreadDividerMsgId.value = '10';
  t.scrollToAnchorWithSettle('msg-10');
  t.noteChatListLaidOut();
  expect(t.listSettled.value).toBe(false);
  if (scenario === '不足一屏贴底') end = 698;
  else top = 100;
  t.entryUserTouched = scenario === '用户已接管';
  t.noteChatListLaidOut();
  if (t.entryUserTouched) {
    expect(t.listSettled.value).toBe(false);
    expect(t.scheduleJumpLatestCheck).not.toHaveBeenCalled();
    return;
  }
  expect(t.listSettled.value).toBe(true);
  active = true;
  t.resumeDeferredAnchor();
  expect(t.putChatAnchorInWindow).toHaveBeenCalledOnce();
  expect(t.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
});

it.each(['APP-ANDROID', 'APP-IOS', 'APP-HARMONY'])('%s 首次布局还没滚到底时保留定位，转入后台不揭幕', platform => {
  let top = 920;
  let background = false;
  let active = false;
  const pin = vi.fn(() => top === 698 ? () => {} : null);
  const timeline = entryLayout(platform, () => top, {
    isChatActive: () => active, canLayoutBeforeFirstShow: () => !active && !background,
  }, () => ({ top: 600, height: 98 }), { pinChatBottomBeforeDraw: pin });
  timeline.view.gestures = { pullEntryDialog: false };
  timeline.entryFromCache.value = true;
  timeline.scrollToBottom();
  timeline.noteChatListLaidOut();
  expect(timeline.listSettled.value).toBe(false);
  top = 698;
  background = true;
  timeline.noteChatListLaidOut();
  expect(timeline.listSettled.value).toBe(false);
  background = false;
  active = true;
  timeline.resumeDeferredAnchor();
  expect(timeline.listSettled.value).toBe(true);
});

it('安卓封面迟到时在绘制前保留底部间距，用户接管后不再跟随', () => {
  vi.useFakeTimers();
  const original = (Number.prototype as any).toInt;
  try {
    (Number.prototype as any).toInt = function (this: number) { return Math.trunc(this); };
    let scrollY = 900;
    let top = 683;
    let draw: any = null;
    const observer = {
      isAlive: () => true, addOnPreDrawListener: (listener: any) => { draw = listener; },
      removeOnPreDrawListener: () => { draw = null; },
    };
    const view = {
      getViewTreeObserver: () => observer, getScrollY: () => scrollY, invalidate: vi.fn(),
      scrollTo: (_x: number, y: number) => { scrollY = y; },
    };
    const body = { getAndroidView: () => view, getBoundingClientRect: () => ({ top: 100, height: 600 }) };
    const end = { getBoundingClientRect: () => ({ top: top - (scrollY - 900) / 3, height: 2 }) };
    const uni = { getWindowInfo: () => ({ pixelRatio: 3 }), getElementById: (id: string) =>
      id === 'im-chat-body' ? body : id === 'chat-bottom' ? end : null };
    const pinChatBottomBeforeDraw = loadUtsClass('utils/im/imPrependAnchor.uts', 'pinChatBottomBeforeDraw', { uni }, 'APP-ANDROID');
    const timeline = entryLayout('APP-ANDROID', () => null, {}, undefined, { uni, pinChatBottomBeforeDraw });
    timeline.view.gestures = { pullEntryDialog: false };
    timeline.listSettled.value = true;
    timeline.scrollAnchor.value = 'chat-bottom';
    timeline.scheduleChatWindowMeasure = vi.fn();
    // 4 秒后首张竖屏封面替换占位，列表尺寸通知时底锚点仍是上一帧的坐标。
    vi.advanceTimersByTime(4000);
    timeline.handleChatContentResize();
    top += 170;
    expect(draw?.onPreDraw()).toBe(false);
    expect(scrollY).toBe(1410);
    expect(end.getBoundingClientRect().top).toBe(683);
    vi.advanceTimersByTime(700);
    expect(draw).toBeNull();
    timeline.handleChatContentResize();
    timeline.entryUserTouched = true;
    timeline.entryFollowLatest = false;
    top += 170;
    expect(draw.onPreDraw()).toBe(true);
    expect(scrollY).toBe(1410);
    expect(draw).toBeNull();
  } finally {
    if (original == null) delete (Number.prototype as any).toInt;
    else (Number.prototype as any).toInt = original;
    vi.useRealTimers();
  }
});

it('安卓缓存贴底进入：原生贴底成功就同步揭幕，守卫生效期间的重排不另起滚动', () => {
  vi.useFakeTimers();
  try {
    let top = 800;
    const cancel = vi.fn();
    const pin = vi.fn().mockReturnValue(cancel);
    const timeline = entryLayout('APP-ANDROID', () => top, {}, undefined, { pinChatBottomBeforeDraw: pin });
    timeline.view.gestures = { pullEntryDialog: false };
    timeline.entryFromCache.value = true;
    timeline.scheduleChatWindowMeasure = vi.fn();
    timeline.scrollToBottom();
    expect(pin.mock.calls[0].slice(0, 2)).toEqual(['im-chat-body', 'chat-bottom']);
    expect(timeline.listSettled.value).toBe(true);
    expect(timeline.scrollAnchor.value).toBe('chat-bottom');
    expect(pin.mock.calls[0][2]()).toBe(true);
    const rescroll = vi.fn();
    timeline.scrollToBottom = rescroll;
    timeline.handleChatContentResize();
    expect(rescroll).not.toHaveBeenCalled();
    // 揭幕之后守卫仍在岗；用户摸了列表、改成别的定位目标或离页才撤。
    timeline.entryUserTouched = true;
    expect(pin.mock.calls[0][2]()).toBe(false);
    timeline.entryUserTouched = false;
    timeline.scrollAnchor.value = 'msg-1';
    expect(pin.mock.calls[0][2]()).toBe(false);
    timeline.scrollAnchor.value = 'chat-bottom';
    expect(pin.mock.calls[0][2]()).toBe(true);
    pin.mock.calls[0][3]();
    expect(rescroll).not.toHaveBeenCalled();
    // 守卫到期且无法重新挂载时，保留原来的补滚。
    pin.mockReturnValueOnce(null);
    timeline.handleChatContentResize();
    expect(rescroll).toHaveBeenCalledOnce();
    expect(rescroll).toHaveBeenCalledWith(true);
    expect(cancel).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('离页时撤下贴底守卫', () => {
  const cancel = vi.fn();
  const timeline = entryLayout('APP-ANDROID', () => 800, {}, undefined, { ...recording(vi.fn()), pinChatBottomBeforeDraw: () => cancel });
  timeline.view.gestures = { pullEntryDialog: false };
  timeline.entryFromCache.value = true;
  timeline.scheduleChatWindowMeasure = vi.fn();
  timeline.scheduleJumpLatestCheck = vi.fn();
  timeline.scrollToBottom();
  expect(cancel).not.toHaveBeenCalled();
  timeline.recordChatLifecycle('hide');
  expect(cancel).toHaveBeenCalledOnce();
});

it('安卓缓存列表在首次原生布局时补贴底，成功后不再等待定时探测或重写锚点', async () => {
  vi.useFakeTimers();
  try {
    const cancel = vi.fn();
    const pin = vi.fn().mockReturnValueOnce(null).mockReturnValue(cancel);
    const timeline = entryLayout('APP-ANDROID', () => 800, {}, undefined, { pinChatBottomBeforeDraw: pin });
    timeline.view.gestures = { pullEntryDialog: false };
    timeline.entryFromCache.value = true;
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(1);
    expect(timeline.listSettled.value).toBe(false);
    timeline.noteChatListLaidOut();
    expect(timeline.listSettled.value).toBe(true);
    await vi.advanceTimersByTimeAsync(350);
    expect(timeline.scrollAnchor.value).toBe('chat-bottom');
    expect(timeline.scheduleJumpLatestCheck).toHaveBeenCalledOnce();
    expect(cancel).not.toHaveBeenCalled();
    timeline.releaseEntryBottomPin();
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it.each(['正常', '触摸', '跳转', '退后台'])('安卓缓存首屏下一帧只复核仍在跟随底部的会话（%s）', scenario => {
  vi.useFakeTimers();
  try {
    let active = true;
    let ready = false;
    const pin = vi.fn(() => ready ? () => {} : null);
    const t = entryLayout('APP-ANDROID', () => ready ? 698 : 800, {
      isChatActive: () => active, canLayoutBeforeFirstShow: () => false,
    }, () => ({ top: 600, height: 98 }), { pinChatBottomBeforeDraw: pin });
    t.view.gestures = { pullEntryDialog: false };
    t.entryFromCache.value = true;
    t.scrollToBottom();
    t.noteChatListLaidOut();
    expect(t.listSettled.value).toBe(false);
    ready = true;
    active = scenario !== '退后台';
    t.entryUserTouched = scenario === '触摸';
    if (scenario === '跳转') t.pendingJumpId = '42';
    expect(t.tryRevealCachedBottom()).toBe(scenario === '正常');
    expect(t.listSettled.value).toBe(scenario === '正常');
    expect(t.tryRevealCachedBottom()).toBe(false);
    t.cancelSettle();
    t.releaseEntryBottomPin();
  } finally {
    vi.useRealTimers();
  }
});

it('安卓初始布局未完成时等两次探测，贴底显示后仍保护后续重排', async () => {
  vi.useFakeTimers();
  try {
    let top = 690;
    const cancel = vi.fn();
    const pin = vi.fn().mockReturnValueOnce(null).mockReturnValue(cancel);
    const timeline = entryLayout('APP-ANDROID', () => top, {}, () => ({ top: 600, height: 90 }), { pinChatBottomBeforeDraw: pin });
    timeline.view.gestures = { pullEntryDialog: false };
    timeline.entryFromCache.value = true;
    timeline.scrollToBottom();
    expect(timeline.listSettled.value).toBe(false);
    await vi.advanceTimersByTimeAsync(32);
    expect(timeline.listSettled.value).toBe(false);
    await vi.advanceTimersByTimeAsync(32);
    expect(timeline.listSettled.value).toBe(true);
    top += 300;
    timeline.scheduleChatWindowMeasure = vi.fn();
    timeline.scrollToBottom = vi.fn();
    timeline.handleChatContentResize();
    expect(timeline.scrollToBottom).not.toHaveBeenCalled();
    timeline.releaseEntryBottomPin();
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('安卓缓存首屏的锚点被旧滚动范围截断，等原生高度更新并贴底再显示', async () => {
  vi.useFakeTimers();
  try {
    let top = 800;
    const cancel = vi.fn();
    const pin = vi.fn().mockReturnValue(null);
    const timeline = entryLayout('APP-ANDROID', () => top, {}, () => ({ top: top - 90, height: 90 }),
      { pinChatBottomBeforeDraw: pin });
    timeline.view.gestures = { pullEntryDialog: false };
    timeline.entryFromCache.value = true;
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(220);
    expect(timeline.listSettled.value).toBe(false);
    pin.mockImplementation(() => { top = 698; return cancel; });
    await vi.advanceTimersByTimeAsync(100);
    expect(timeline.listSettled.value).toBe(true);
    expect(top).toBe(698);
    timeline.releaseEntryBottomPin();
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it.each(['APP-ANDROID', 'APP-IOS'])('%s 首次布局晚于贴底超时时，核验后补滚', async platform => {
  vi.useFakeTimers();
  try {
    let top: number | null = null;
    const timeline = entryLayout(platform, () => top);
    timeline.view.gestures = { pullEntryDialog: false };
    timeline.scheduleChatWindowMeasure = vi.fn();
    const reveal = vi.spyOn(timeline, 'revealChatList');
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(450);
    expect(reveal).toHaveBeenCalledWith('timeout');
    const follow = vi.spyOn(timeline, 'scrollToBottom');
    top = 800;
    timeline.noteChatListLaidOut();
    expect(follow).toHaveBeenCalledExactlyOnceWith(true);
  } finally {
    vi.useRealTimers();
  }
});

it('这些进页不走原生贴底：网络首屏、未读或跳转定位、用户已触摸、预热实例、非安卓', () => {
  vi.useFakeTimers();
  const skip = (platform: string, setup: (timeline: any) => void) => {
    const pin = vi.fn(() => null);
    const timeline = entryLayout(platform, () => 698, {}, undefined, { pinChatBottomBeforeDraw: pin });
    timeline.view.gestures = { pullEntryDialog: false };
    timeline.entryFromCache.value = true;
    setup(timeline);
    timeline.scrollToBottom();
    expect(pin).not.toHaveBeenCalled();
  };
  skip('APP-ANDROID', timeline => { timeline.entryFromCache.value = false; });
  skip('APP-ANDROID', timeline => { timeline.unreadViewportRead = true; });
  skip('APP-ANDROID', timeline => { timeline.pendingJumpId = 'm1'; });
  skip('APP-ANDROID', timeline => { timeline.entryUserTouched = true; });
  skip('APP-ANDROID', timeline => { timeline.view.gestures.pullEntryDialog = true; });
  skip('APP-IOS', () => {});
  skip('APP-HARMONY', () => {});
  vi.useRealTimers();
});

it('iOS 只在已贴底且未被用户接管的列表保护迟到的视频尺寸', () => {
  const timeline = entryLayout('APP-IOS', () => 800, {});
  timeline.entryFromCache.value = true;
  timeline.scrollAnchor.value = 'chat-bottom';
  timeline.listSettled.value = true;
  expect(timeline.canPinVideoBottom()).toBe(true);
  timeline.entryUserTouched = true;
  expect(timeline.canPinVideoBottom()).toBe(false);
  timeline.entryUserTouched = false;
  timeline.unreadLocating = true;
  expect(timeline.canPinVideoBottom()).toBe(false);
  timeline.unreadLocating = false;
  timeline.scrollAnchor.value = 'msg-4';
  expect(timeline.canPinVideoBottom()).toBe(false);
});

function pushedPage() {
  let session = "session";
  const c = loadUtsClass("utils/im/imChatCache.uts",
    "({getCachedChatRecords, setCachedChatRecords, rememberReceivedChatRecord, getCachedChatHasMore, isRecentServerChatPage, invalidateCachedChatRecords, patchCachedChatReaction})",
    { getImSessionStamp: () => session });
  const dispatch = loadUtsClass("utils/im/imWsEventBridge.uts", "dispatchImEnvelope", {
    IM_OP: { MSG_RECV: 3002, MSG_REVOKE: 3004 }, eventBus: { emit: vi.fn() },
    imFormatId: (v: unknown) => String(v ?? ""), ...c,
  });
  const msg = (seq: number) => ({ convId: 'a', msgId: String(seq), seq, senderId: 'other',
    sendTime: 1000 + seq, msgType: 'video', body: { width: 90, height: 160 } });
  const push = (seq: number, extra = {}) => dispatch({ op: 3002, body: { ...msg(seq), ...extra } });
  return { c, msg, push, switchAccount: () => { session = 'next'; } };
}

it.each([
  ['APP-ANDROID', 1, 1], ['APP-ANDROID', 3, 2], ['APP-ANDROID', 3, 3],
  ['APP-IOS', 3, 2], ['APP-HARMONY', 3, 2],
] as const)('%s 有 %i 条未读且快照缺 %i 条时补齐贴底，报读仍等同步', async (platform, unread, missing) => {
  const { c, msg, push } = pushedPage();
  c.setCachedChatRecords('a', [msg(9), msg(10)], false);
  for (let i = missing; i > 0; i--) push(10 + i);
  const f = fixture(null, null, c, platform);
  const t = f.timeline;
  t.entryUnreadSnapshot = unread;
  t.entryLastMsgSeq = 10 + missing;
  t.unreadViewportRead = true;
  t.mergeSyncedMessages = (records: any[]) => {
    t.messages.value = records.map(r => Object.assign(new ImMsgRow(), r));
  };
  const pending = f.initHistory();
  expect(t.messages.value.map(r => r.seq)).toEqual([9, 10, 11, 12, 13].slice(0, 2 + missing));
  expect(f.bottom).toHaveBeenCalledOnce();
  expect(t.view.realtime.reportReadIfNeeded).not.toHaveBeenCalled();
  expect(t.unreadDividerMsgId.value).toBe('');
  f.finish();
  await pending;
  expect(t.view.realtime.reportReadIfNeeded).toHaveBeenCalledWith(10 + missing);
  expect(f.bottom).toHaveBeenCalledOnce();
});

it('推送只补全对应会话的完整尾部，缺序、重复、撤回及更换登录态均不能提前展示', () => {
  const { c, msg, push, switchAccount } = pushedPage();
  c.setCachedChatRecords('a', [msg(10)], false);
  const original = c.getCachedChatRecords('a');
  push(11, { convId: 'b' });
  push(12);
  expect(c.getCachedChatRecords('a', 12)).toBe(original);
  push(11, { body: null });
  expect(c.getCachedChatRecords('a', 11)).toBe(original);
  push(11, { msgId: '10' });
  expect(c.getCachedChatRecords('a', 11)).toBe(original);
  c.invalidateCachedChatRecords('a');
  c.setCachedChatRecords('a', [msg(10)], false);
  push(11);
  expect(c.getCachedChatRecords('a', 12)).toHaveLength(1);
  switchAccount();
  c.setCachedChatRecords('a', [msg(10)], false);
  expect(c.getCachedChatRecords('a', 11)).toHaveLength(1);
});

it('补齐后仍限制为一页，不覆盖原始快照，也不把推送拼接页当作服务端跳号的依据', () => {
  const { c, msg, push } = pushedPage();
  c.setCachedChatRecords('a', Array.from({length: 40}, (_, i) => msg(i + 1)), false);
  push(41);
  c.patchCachedChatReaction('a', '41', ['ok']);
  const extended = c.getCachedChatRecords('a', 41);
  expect(extended).toHaveLength(40);
  expect(extended[0].seq).toBe(2);
  expect(extended[39].reactions).toEqual(['ok']);
  expect(c.getCachedChatHasMore('a')).toBe(true);
  expect(c.isRecentServerChatPage('a', extended)).toBe(false);
  expect(c.getCachedChatRecords('a')[39].seq).toBe(40);
});

it('登录态内的磁盘快照等到进入时再读取，补齐不预拉、不把推送写入磁盘', () => {
  const page = [{ convId: 'a', msgId: '10', seq: 10 }];
  const read = vi.fn(() => ({ records: page, hasMore: false }));
  const save = vi.fn();
  const c = loadUtsClass("utils/im/imChatCache.uts",
    "({getCachedChatRecords, rememberReceivedChatRecord, cachedChatRecordsFromDisk})",
    { getImSessionStamp: () => 'active', readChatSnapshot: read, saveChatSnapshot: save });
  c.rememberReceivedChatRecord({ convId: 'a', msgId: '11', seq: 11, senderId: 'other', sendTime: 1011,
    msgType: 'video', body: { width: 90, height: 160 } });
  expect(read).not.toHaveBeenCalled();
  expect(c.getCachedChatRecords('a', 11).map(row => row.seq)).toEqual([10, 11]);
  expect(c.cachedChatRecordsFromDisk()).toBe(true);
  expect(page).toHaveLength(1);
  expect(save).not.toHaveBeenCalled();
});

it('4 条未读仍按分隔线定位，不用推送替代未补齐的历史页', async () => {
  const { c, push, msg } = pushedPage();
  c.setCachedChatRecords('a', [msg(8), msg(9), msg(10), msg(11)], false);
  push(12);
  const f = fixture(null, null, c);
  const t = f.timeline;
  t.entryUnreadSnapshot = 4;
  t.entryLastMsgSeq = 12;
  t.unreadViewportRead = true;
  t.locateFirstUnread = vi.fn();
  t.mergeSyncedMessages = (records: any[]) => {
    t.messages.value = records.map(r => Object.assign(new ImMsgRow(), r));
  };
  const pending = f.initHistory();
  expect(t.messages.value.at(-1).seq).toBe(11);
  expect(t.locateFirstUnread).not.toHaveBeenCalled();
  expect(f.bottom).not.toHaveBeenCalled();
  f.finish();
  await pending;
  expect(t.unreadViewportRead).toBe(true);
});

it('缓存落后两条时可同时补齐已确认的自发视频和收到的回复，缺四条时仍等同步', () => {
  const { c, msg, push } = pushedPage();
  c.setCachedChatRecords('a', [msg(10)], false);
  push(11, { senderId: 'self' });
  push(12, { msgType: 'text', body: { text: 'ok' } });
  expect(c.getCachedChatRecords('a', 12).map(row => row.seq)).toEqual([10, 11, 12]);
  push(13);
  push(14);
  expect(c.getCachedChatRecords('a', 14)).toEqual([msg(10)]);
});

it('未展开的引用和撤回通知不会把已删除内容补回旧快照', () => {
  const { c, msg, push } = pushedPage();
  c.setCachedChatRecords('a', [msg(10)], false);
  push(11, { replyToMsgId: '9' });
  push(11, { msgStatus: 2 });
  expect(c.getCachedChatRecords('a', 11)).toEqual([msg(10)]);
});

it("鸿蒙缓存进群在 scrollTop 滞后时仍用当前列表实测位置确认末行", async () => {
  vi.useFakeTimers();
  try {
    const { timeline, body, slot } = harmonySlowEntry();
    body.children[1].getBoundingClientRect = () => ({ top: 698, height: 2 });
    slot.children[0].getBoundingClientRect = () => ({ top: 608, height: 90 });
    timeline.scrollToBottom();
    await vi.advanceTimersByTimeAsync(90);
    expect(timeline.listSettled.value).toBe(false);
    body.children[0].getBoundingClientRect = () => ({ top: -1900, height: 0 });
    await vi.advanceTimersByTimeAsync(170);
    expect(body.scrollTop).toBe(0);
    expect(timeline.listSettled.value).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
it('鸿蒙连续上翻两次都保留重叠行的占位，停稳后恢复自然高度', () => {
  const { timeline: t } = firstPageFixture('APP-HARMONY', 600);
  t.messages.value = Array.from({ length: 100 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: String(i + 1), msgType: 'text', bodyText: '历史消息', status: 1,
  }));
  t.syncChatWindowRows();
  t.listSettled.value = true;
  t.entryFollowLatest = false;
  t.chatViewport = 600;
  t.chatScrolling.value = true;
  t.chatScrollDirection = -1;
  t.chatLastScrollTop = t.chatRowOffsets.at(80);
  t.updateChatWindow(true);
  const reserved = () => t.chatRows.value.entries
    .filter((e: any) => e.message != null && e.spacerStyle.minHeight != null)
    .map((e: any) => e.message.msgId);
  const move = () => {
    t.chatLastScrollTop = t.chatRowOffsets.at(t.chatRenderWindow.value.start);
    t.updateChatWindow();
  };
  move();
  const first = reserved();
  expect(first.length).toBeGreaterThan(0);
  move();
  expect(reserved()).toContain(first[0]);
  t.chatScrolling.value = false;
  expect(reserved()).toEqual([]);
});

it.each([true, false])('iOS 长文首屏按实际折行估高，减少屏外挂载并覆盖最后一屏（缓存 %s）', cached => {
  const { timeline: t, restore } = firstPageFixture('APP-IOS');
  t.entryFromCache.value = cached;
  t.messages.value = Array.from({ length: 40 }, (_, i) => Object.assign(new ImMsgRow(), {
    msgId: String(i), msgType: 'text', bodyText: '范围、日期、验收说明以及长文换行。'.repeat(14),
  }));
  t.putChatAnchorInWindow('chat-bottom');
  const rows = t.chatRows.value;
  expect(rows.entries.at(-1).message.msgId).toBe('39');
  expect(t.chatRowOffsets.at(40) - rows.leadingGap).toBeGreaterThanOrEqual(800);
  expect(restore.mock.calls.length).toBeLessThan(8);
  expect(rows.trailingGap).toBe(0);
});

it('iOS 反向滚动时原生边界和本轮实际挂载内容对应，触顶后可继续翻页', () => {
  const { timeline: t, rows } = firstPageFixture('APP-IOS');
  t.messages.value = Array.from({ length: 100 }, (_, i) => Object.assign(new ImMsgRow(), rows[i % rows.length], { msgId: String(i) }));
  t.putChatAnchorInWindow('chat-bottom');
  t.listSettled.value = true;
  t.entryUserTouched = true;
  t.entryFollowLatest = false;
  t.shouldPullHistoryFromTop();
  t.chatScrolling.value = true;
  t.rapidChatScroll = true;
  for (const pos of [62, 19, 48, 0]) {
    t.chatScrollDirection = pos === 48 ? 1 : -1;
    t.chatLastScrollTop = t.chatRowOffsets.at(pos);
    t.updateChatWindow();
    const view = t.chatRows.value;
    const first = view.entries[0], last = view.entries.at(-1);
    expect(view.leadingGap).toBe(first.message == null ? parseFloat(first.spacerStyle.height) : 0);
    expect(view.trailingGap).toBe(last.message == null ? parseFloat(last.spacerStyle.height) : 0);
    expect(view.leadingGap).toBeLessThanOrEqual(t.chatLastScrollTop);
    expect(t.chatRowOffsets.at(100) - view.trailingGap).toBeGreaterThanOrEqual(t.chatLastScrollTop + 800);
  }
  expect(t.shouldPullHistoryFromTop()).toBe(true);
});

it('iOS 首帧只排一次延后媒体刷新，新定位不会被普通触摸取消', () => {
  const { timeline: t } = firstPageFixture('APP-IOS');
  const tasks: (() => void)[] = [];
  t.view.session.scheduleChatUiTimeout = (cb: () => void) => tasks.push(cb);
  t.entryMediaPending = true;
  t.revealChatList('scroll');
  t.revealChatList('confirm');
  expect(tasks).toHaveLength(1);
  expect(t.view.media.refreshChatWindowMedia).not.toHaveBeenCalled();
  tasks[0]();
  expect(t.view.media.refreshChatWindowMedia).toHaveBeenCalledTimes(1);
  t.scrollAnchor.value = 'chat-bottom';
  t.pendingJumpId = '42';
  t.shouldPullHistoryFromTop();
  expect(t.scrollAnchor.value).toBe('chat-bottom');
  t.pendingJumpId = '';
  t.shouldPullHistoryFromTop();
  expect(t.scrollAnchor.value).toBe('');
});

it('iOS 触顶锁住翻页期间仍保留视口附近的消息，避免重新挂载首批长文和视频', () => {
  const { timeline: t, rows } = firstPageFixture('APP-IOS');
  t.messages.value = Array.from({ length: 40 }, (_, i) =>
    Object.assign(new ImMsgRow(), rows[i % rows.length], { msgId: String(i) }));
  t.putChatAnchorInWindow('chat-bottom');
  t.listSettled.value = true;
  t.entryUserTouched = true;
  t.entryFollowLatest = false;
  t.shouldPullHistoryFromTop();
  t.chatScrolling.value = true;
  t.chatLastScrollTop = 0;
  t.engageHistoryLock();
  try {
    const head = t.chatRows.value;
    expect(head.leadingGap).toBe(0);
    expect(head.entries[0].message.msgId).toBe('0');
    expect(head.trailingGap).toBeGreaterThan(0);
    expect(head.entries.filter(e => e.message != null).length).toBeLessThan(16);
    t.updateChatWindow(true);
    expect(t.chatRenderWindow.value.end).toBeLessThan(16);
  } finally {
    t.releaseHistoryLock('no-anchor');
  }
});

it("鸿蒙前插引用、语音和竖图时，下一条正文之前的占位等于三行实高之和", () => {
  const { timeline } = firstPageFixture("APP-HARMONY");
  timeline.view.presentation.quotePreview = (row: ImMsgRow) => row.replyText;
  const quote = Object.assign(new ImMsgRow(), {
    msgType: "text", bodyText: "厉害", replyId: "361", replySenderName: "d", replyText: "太好了",
  });
  const voice = Object.assign(new ImMsgRow(), { msgType: "audio", audioUrl: "/voice" });
  const image = Object.assign(new ImMsgRow(), {
    msgType: "image", imageUrl: "/portrait", imageNaturalWidth: 150, imageNaturalHeight: 320,
  });
  const height = (row: ImMsgRow) => timeline.estimateChatRowHeight(row, 1);
  // 每行含 23px 发送者和 18px 行距。正文单行 25，引用 58，语音条 26。
  expect(height(quote) + height(voice) + height(image)).toBe(148 + 91 + 361);
  expect(timeline.estimateChatRowHeight(voice, 0)).toBe(91 + 34);
  quote.replySenderName = "";
  expect(height(quote)).toBe(129);
  quote.replyText = "连续中文".repeat(20);
  expect(height(quote)).toBe(148);
  quote.replyText = "第一行\n第二行\n第三行";
  expect(height(quote)).toBe(148);
  quote.replyText = "";
  expect(height(quote)).toBe(90);
  quote.replyText = "无引用时不占位";
  quote.replyId = "";
  expect(height(quote)).toBe(90);
  timeline.view.presentation.isMine = () => true;
  expect(height(voice)).toBe(68);
});
