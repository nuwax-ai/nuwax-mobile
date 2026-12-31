import { expect, it, vi } from "vitest";
import { ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { loadUtsClass } from "./runtimeHarness";
import { chatTimelineImports } from "./chatTimelineHarness";

const platforms = ["APP-ANDROID", "APP-IOS", "APP-HARMONY"];

it.each(platforms)("%s 上方媒体增高、缩小只补实际差值，下方变化、重复通知及用户接管不滚动", platform => {
  const writes: number[] = [];
  let scroll = 500;
  let growth = 0;
  const write = (pos: number) => { scroll = pos; writes.push(pos); };
  const body = {
    getBoundingClientRect: () => ({ top: 80, height: 600 }),
    get scrollTop() { return scroll; }, set scrollTop(pos: number) { write(pos); },
    scroller: { scrollTo: ({ yOffset }: { yOffset: number }) => write(yOffset) },
    getAndroidView: () => ({ getScrollY: () => scroll * 3, scrollTo: (_x: number, pos: number) => write(pos / 3) }),
  };
  const nodes = new Map<string, unknown>([
    ["im-chat-body", body],
    ["chat-window-origin", { getBoundingClientRect: () => ({ top: 80 - scroll }) }],
    ["msg-image", { getBoundingClientRect: () => ({ top: 80 + 360 - scroll, height: 200 + growth }) }],
    ["msg-text", { getBoundingClientRect: () => ({ top: 80 + 560 + growth - scroll, height: 88 }) }],
  ]);
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
    uni: { getElementById: (id: string) => nodes.get(id),
      getWindowInfo: () => ({ windowWidth: 390, windowHeight: 800, pixelRatio: 3 }) },
  }, platform);
  const t = new Timeline({ session: { isChatActive: () => true } });
  const rows = ["image", "text"].map(msgId => Object.assign(new ImMsgRow(), { msgId }));
  t.messages.value = rows;
  t.chatRowOffsets.replace([200, 88]);
  t.chatRowIndices.set("image", 0);
  t.chatRowIndices.set("text", 1);
  t.chatRows = { value: { entries: rows.map((message, index) => ({ index, message })) } };
  t.chatLastScrollTop = scroll;
  t.chatWindowCompact = false;
  t.entryFollowLatest = false;
  t.listSettled.value = true;
  t.scheduleChatWindowMeasure = vi.fn();
  const original = (Number.prototype as any).toInt;
  try {
    (Number.prototype as any).toInt = function () { return Math.trunc(this); };
    t.measureChatWindow();
    growth = 136;
    t.handleChatContentResize();
    t.handleChatContentResize();
    expect(writes).toEqual([636]);
    growth = 80;
    t.handleChatContentResize();
    expect(scroll).toBe(580);
    // 原生列表已对齐，不能二次补偿。
    growth += 60; scroll += 60;
    t.handleChatContentResize();
    t.chatScrolling.value = true; growth += 64;
    t.handleChatContentResize();
    t.chatScrolling.value = false;
    t.shouldPullHistoryFromTop();
    t.handleChatContentResize();
    expect(writes).toEqual([636, 580]);
    t.measureChatWindow();
    t.historyLock.value = true;
    growth += 50;
    t.handleChatContentResize();
    expect(writes).toHaveLength(2);
  } finally {
    if (original == null) delete (Number.prototype as any).toInt;
    else (Number.prototype as any).toInt = original;
  }
});

it("重进时只复用同账号、宽度、字体、版本匹配的已加载卡片，替换消息或切换账号不能复用", () => {
  let owner = "a", font = 16;
  const disk = new Map<string, unknown>();
  const Layout = loadUtsClass("pages/message/components/chat-view-runtime/chat-card-layouts.uts", "ChatCardLayouts", {
    getCurrentLanguage: () => "zh", uni: { getWindowInfo: () => ({ pixelRatio: 2 }) },
    UTSHarmony: { getUIAbilityContext: () => ({ config: { fontSizeScale: font } }) },
    getImSessionStamp: () => owner,
    saveChatSnapshot: (_kind: string, id: string, data: unknown) => disk.set(owner + id, data),
    readChatSnapshot: (_kind: string, id: string) => disk.get(owner + id),
  }, "APP-HARMONY");
  const row = Object.assign(new ImMsgRow(), { msgId: "12", msgType: "vote", dataCard: { dataId: "3" } });
  const cache = new Layout();
  cache.prepare("room", 260);
  cache.record(row, 190); cache.flush();
  expect(disk.size).toBe(0);
  row.cardLayoutReady = true;
  cache.record(row, 314); cache.flush();
  const restored = (width = 260) => {
    const fresh = new Layout();
    fresh.prepare("room", width); fresh.restore(row);
    return row.cardPlaceholderHeight;
  };
  expect(restored()).toBe(314);
  expect(restored(190)).toBe(0);
  font = 19; expect(restored()).toBe(0);
  font = 16; row.revisionAt++; expect(restored()).toBe(0);
  row.revisionAt--; row.dataCard.dataId = "4"; expect(restored()).toBe(0);
  row.dataCard.dataId = "3";
  cache.record(row, 324);
  owner = "b"; cache.flush();
  expect(restored()).toBe(0);
});

it("日程在途预取由挂载组件接管，旧账号或无权响应不能写入展示快照", async () => {
  let session = "a", resolve!: (r: unknown) => void;
  const save = vi.fn();
  const api = vi.fn(() => new Promise(done => { resolve = done; }));
  const { warmChatCalendar, takeCalendarPrefetch } = loadUtsClass("utils/im/chatCalendarPrefetch.uts",
    "({ warmChatCalendar, takeCalendarPrefetch })", {
      getImSessionStamp: () => session, ensureMyUserIdReady: async () => {}, validateImVoteId: () => true,
      apiCalendarDetail: api, CalendarIdReq: class {}, readChatSnapshot: () => null, saveChatSnapshot: save,
      apiResData: (res: any) => res.data, isApiSuccess: (res: any) => res.ok,
    });
  const response = { ok: true, data: { id: "42" } };
  const next = () => warmChatCalendar("42", () => true);
  const first = next(); await Promise.resolve();
  const claimed = takeCalendarPrefetch("42");
  resolve(response); await first; expect(await claimed).toBe(response);
  expect(api).toHaveBeenCalledTimes(1);
  const second = next(); await Promise.resolve(); session = "b";
  resolve(response); await second;
  const third = next(); await Promise.resolve();
  resolve({ ...response, ok: false }); await third;
  expect(save).not.toHaveBeenCalled();
  const fourth = next(); await Promise.resolve();
  resolve(response); await fourth;
  expect(save).toHaveBeenCalledWith("calendar", "42", response.data);
});

it.each(["APP-HARMONY", "APP-IOS"])("%s 上翻只给新补入的屏外行临时留位，停稳后按自然高度排版", platform => {
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({ observeWindowFlush: vi.fn() }),
    UTSJSONObject: class {}, setTimeout: vi.fn(() => 1),
  }, platform);
  const t = new Timeline({
    session: { isChatActive: () => true, isGroupLike: { value: false } },
    presentation: { dividerTimeOf: () => "" },
    gestures: { cancelChatRowPress: vi.fn() },
    media: { refreshChatWindowMedia: vi.fn(), releaseChatWindowRow: vi.fn(), restoreCachedChatWindowRow: vi.fn() },
  });
  t.messages.value = Array.from({ length: 120 }, (_, index) =>
    Object.assign(new ImMsgRow(), { msgId: String(index + 1), bodyText: "内容" }));
  t.syncChatWindowRows();
  t.listSettled.value = true;
  t.entryFollowLatest = false;
  t.chatLastScrollTop = t.chatRowOffsets.at(70);
  t.updateChatWindow();
  const start = t.chatRenderWindow.value.start;
  t.chatScrolling.value = true;
  t.chatScrollDirection = -1;
  t.chatLastScrollTop = t.chatRowOffsets.at(start - 2);
  t.updateChatWindow();
  const reserved = () => t.chatRows.value.entries.filter((e: any) => e.message && e.spacerStyle.minHeight);
  expect(reserved().length).toBeGreaterThan(0);
  expect(reserved().every((e: any) => e.index < start - 2 && !e.spacerStyle.height)).toBe(true);
  const before = reserved().map((e: any) => e.message.msgId);
  t.entryUserTouched = true;
  t.refreshMountedMediaWindow();
  expect(reserved().map((e: any) => e.message.msgId)).toEqual(before);
  t.chatScrolling.value = false;
  expect(reserved()).toEqual([]);
  if (platform !== "APP-HARMONY") return;
  // 屏外预取完成不能挪动整段历史的起点，也不能因媒体回填删除已挂载的头几行。
  const first = t.chatRenderWindow.value.start;
  const top = t.chatRowOffsets.at(first);
  const above = t.messages.value[first - 1];
  t.readingId = t.messages.value[first].msgId;
  t.estimateChatRowHeight = () => 1000;
  t.refreshOffscreenMediaHeight(above);
  t.refreshMountedMediaWindow();
  expect(t.chatRowOffsets.at(first)).toBe(top);
  expect(t.chatRenderWindow.value.start).toBe(first);
});

it.each(["APP-HARMONY", "APP-IOS"])("%s 上翻后立即折返，行离开窗口时保留槽位总高，实测缓存仍用正文高度", platform => {
  const node = {
    getBoundingClientRect: () => ({ height: 200 }),
    parentElement: { getBoundingClientRect: () => ({ height: 228 }) },
  };
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
    uni: { ...chatTimelineImports.uni, getElementById: (id: string) => id == "msg-top" ? node : null },
  }, platform);
  const t = new Timeline({
    gestures: { cancelChatRowPress: vi.fn() },
    media: { restoreCachedChatWindowRow: vi.fn(), releaseChatWindowRow: vi.fn() },
  });
  const rows = ["top", "visible"].map(msgId => Object.assign(new ImMsgRow(), { msgId }));
  t.messages.value = rows;
  rows.forEach((r, index) => t.chatRowIndices.set(r.msgId, index));
  t.chatRowOffsets.replace([228, 120]);
  t.retainChatWindow({ start: 0, end: 2 }, true);
  t.enteringAboveEnd = 1;
  t.chatScrolling.value = true;
  t.retainChatWindow({ start: 1, end: 2 }, true);
  expect(t.chatRowOffsets.at(1)).toBe(228);
  expect(t.chatMeasuredHeights.get("top")).toBe(200);
});

it.each([["APP-HARMONY", 0], ["APP-HARMONY", 28], ["APP-IOS", 28]] as const)("%s 解除临时行高时只回收长文上方空隙，滚动事件偏差 %i，后续不重复补偿", (platform, lag) => {
  let scroll = 500, space = 36;
  const scrollTo = vi.fn(({ yOffset }) => { scroll = yOffset; });
  const nodes = new Map<string, any>([
    ["im-chat-body", { getBoundingClientRect: () => ({ top: 0, height: 600 }),
      get scrollTop() { return scroll; }, set scrollTop(yOffset: number) { scrollTo({ yOffset }); },
      scroller: { scrollTo, currentOffset: () => ({ yOffset: scroll }) } }],
    ["chat-window-origin", { getBoundingClientRect: () => ({ top: -scroll }) }],
  ]);
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
    uni: { getElementById: (id: string) => nodes.get(id), getWindowInfo: () => ({ windowWidth: 390, windowHeight: 800 }) },
  }, platform);
  const t = new Timeline({ session: { isChatActive: () => true } });
  const rows = ["above", "long", "photo"].map(msgId => Object.assign(new ImMsgRow(), { msgId }));
  t.messages.value = rows;
  t.chatRowOffsets.replace([436, 450, 210]);
  t.chatRows = { value: { entries: rows.map((message, index) => ({ index, message })) } };
  rows.forEach(({ msgId }, index) => {
    t.chatRowIndices.set(msgId, index);
    const height = [400, 420, 200][index];
    nodes.set("msg-" + msgId, {
      getBoundingClientRect: () => ({ top: [0, 400 + space, 820 + space][index] - scroll, height }),
      parentElement: { getBoundingClientRect: () => ({ height: height + [space, 30, 10][index] }) },
    });
  });
  t.chatLastScrollTop = scroll + lag;
  t.entryFollowLatest = false;
  t.listSettled.value = true;
  t.enteringAboveEnd = 3;
  t.scheduleChatWindowMeasure = vi.fn();
  t.measureChatWindow();
  expect(t.readingId).toBe("long");
  space = 0;
  t.enteringAboveEnd = 0;
  t.handleChatContentResize();
  expect(scrollTo).toHaveBeenCalledTimes(1);
  expect(nodes.get("msg-long").getBoundingClientRect().top).toBe(-64);
});

it("iOS 把屏外折叠长文多估的高度转到窗口之前，停稳后两条正文的间距不再改变", () => {
  let scroll = 1000;
  const nodes = new Map<string, any>([
    ["im-chat-body", { getBoundingClientRect: () => ({ top: 0, height: 600 }),
      get scrollTop() { return scroll; }, set scrollTop(y: number) { scroll = y; } }],
    ["chat-window-origin", { getBoundingClientRect: () => ({ top: -scroll }) }],
  ]);
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}), UTSJSONObject: class {},
    uni: { ...chatTimelineImports.uni, getElementById: (id: string) => nodes.get(id) },
  }, "APP-IOS");
  const t = new Timeline({ session: { isChatActive: () => true } });
  const rows = ["old", "fold", "next", "bottom"].map(msgId => Object.assign(new ImMsgRow(), { msgId }));
  t.messages.value = rows;
  rows.forEach((r, i) => t.chatRowIndices.set(r.msgId, i));
  t.chatRowOffsets.replace([200, 716, 200, 560]);
  t.chatRenderWindow.value = { start: 1, end: 4 };
  t.listSettled.value = true;
  t.entryFollowLatest = false;
  t.chatScrolling.value = true;
  t.enteringAboveEnd = 3;
  const place = (id: string, top: number, height: number) => nodes.set("msg-" + id, {
    getBoundingClientRect: () => ({ top: top - scroll, height }),
    parentElement: { getBoundingClientRect: () => ({ height: height }) },
  });
  place("fold", 200, 600);
  place("next", 916, 200);
  place("bottom", 1116, 560);
  const oldWindow = { start: 0, end: 3 };
  t.measureIosEnteringRows(oldWindow);
  expect(t.chatRows.value.leadingGap).toBe(200);
  t.measureIosEnteringRows(t.chatRenderWindow.value);
  t.measureIosEnteringRows(t.chatRenderWindow.value);
  const moving = t.chatRows.value;
  expect(moving.leadingGap).toBe(316);
  expect(moving.entries.slice(0, 2).map((e: any) => e.spacerStyle.height)).toEqual(["116px", "200px"]);
  expect(moving.entries[2].spacerStyle.minHeight).toBe("600px");
  expect(moving.leadingGap + 600 - scroll).toBe(-84);
  expect(scroll).toBe(1000);
  // 再上翻后，上一条仅露尾端，原来 116px 的多余间距已经在视口外。
  scroll = 860;
  place("fold", 316, 600);
  t.chatScrolling.value = false;
  t.measureChatWindow();
  expect(scroll).toBe(744);
  expect(t.chatRows.value.leadingGap).toBe(200);
  expect(200 + 600 - scroll).toBe(56);
  expect(t.chatMeasuredHeights.get("fold")).toBe(600);
});

it.each(platforms)("%s 轻触后仅在原已贴底时补偿视频增高，不跟随新消息或接管后续手势", platform => {
  let scroll = 400;
  let bottom = 1000;
  const writes: number[] = [];
  const write = (y: number) => { writes.push(y); scroll = y; };
  const body = {
    getBoundingClientRect: () => ({ top: 80, height: 600 }),
    get scrollTop() { return scroll; }, set scrollTop(y: number) { write(y); },
    scroller: { scrollTo: ({ yOffset }: { yOffset: number }) => write(yOffset) },
    getAndroidView: () => ({ getScrollY: () => scroll * 3, scrollTo: (_x: number, y: number) => write(y / 3) }),
  };
  const nodes = new Map<string, unknown>([
    ["im-chat-body", body],
    ["chat-window-origin", { getBoundingClientRect: () => ({ top: 80 - scroll }) }],
    ["chat-bottom", { getBoundingClientRect: () => ({ top: 80 + bottom - 10 - scroll, height: 10 }) }],
    ["msg-v", { getBoundingClientRect: () => ({ top: 80 + 781 - scroll, height: bottom - 809 }) }],
  ]);
  const pin = vi.fn((_body: string, _id: string) => null);
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}), pinChatBottomBeforeDraw: pin,
    uni: { getElementById: (id: string) => nodes.get(id),
      getWindowInfo: () => ({ windowWidth: 360, windowHeight: 780, pixelRatio: 3 }) },
  }, platform);
  const t = new Timeline({ session: { isChatActive: () => true } });
  const row = Object.assign(new ImMsgRow(), { msgId: "v", videoUrl: "/v.mp4" });
  t.messages.value = [row];
  t.chatRowIndices.set(row.msgId, 0);
  t.chatRowBindingOf = () => 1;
  t.chatRenderWindow.value = { start: 0, end: 1 };
  t.entryUserTouched = t.listSettled.value = true;
  t.entryFollowLatest = false;
  t.chatLastScrollTop = scroll;
  t.scheduleChatWindowMeasure = vi.fn();
  const original = (Number.prototype as any).toInt;
  try {
    (Number.prototype as any).toInt = function () { return Math.trunc(this); };
    t.keepVideoReadingPosition(row);
    if (platform === "APP-ANDROID") expect(pin.mock.calls[0][1]).toBe("chat-bottom");
    bottom += 170;
    t.handleChatContentResize();
    t.handleChatContentResize();
    expect(writes).toEqual([570]);
    expect(t.entryFollowLatest).toBe(false);
    t.keepVideoReadingPosition(row);
    t.messages.value.push(new ImMsgRow());
    bottom += 56;
    t.handleChatContentResize();
    expect(writes).toEqual([570]);
    t.shouldPullHistoryFromTop();
    t.messages.value.pop();
    t.keepVideoReadingPosition(row);
    if (platform === "APP-ANDROID") expect(pin.mock.calls.at(-1)?.[1]).toBe("msg-v");
    bottom += 170;
    t.handleChatContentResize();
    expect(writes).toEqual([570]);
    bottom = 1170;
    t.keepVideoReadingPosition(row);
    t.shouldPullHistoryFromTop();
    bottom += 170;
    t.handleChatContentResize();
    expect(writes).toEqual([570]);
  } finally {
    if (original == null) delete (Number.prototype as any).toInt;
    else (Number.prototype as any).toInt = original;
  }
});

it("三星只保护当前可见视频，在位置变化前装好绘制守卫，下一次触摸立即释放", () => {
  const release = vi.fn();
  const pin = vi.fn(() => release);
  const box = { top: 376, height: 182 };
  const row = Object.assign(new ImMsgRow(), { msgId: "438" });
  const body = { getBoundingClientRect: () => ({ top: 100, height: 640 }) };
  const node = { getBoundingClientRect: () => box };
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}), pinChatBottomBeforeDraw: pin,
    uni: { ...chatTimelineImports.uni, getElementById: (id: string) => id === "im-chat-body" ? body : node },
  }, "APP-ANDROID");
  const t = new Timeline({ session: { isChatActive: () => true } });
  t.listSettled.value = true;
  t.chatRowBindingOf = (target: unknown) => target === row ? 1 : 0;
  t.keepVideoReadingPosition(row);
  t.entryFollowLatest = false;
  t.chatScrolling.value = true;
  t.keepVideoReadingPosition(row);
  t.chatScrolling.value = false;
  t.keepVideoReadingPosition(new ImMsgRow());
  expect(pin).not.toHaveBeenCalled();
  t.keepVideoReadingPosition(row);
  t.keepVideoReadingPosition(row);
  expect(pin).toHaveBeenCalledTimes(1);
  expect(pin).toHaveBeenCalledWith("im-chat-body", "msg-438", expect.any(Function), expect.any(Function), true, false, 276);
  t.shouldPullHistoryFromTop();
  expect(release).toHaveBeenCalledTimes(1);
  box.top = -50;
  t.keepVideoReadingPosition(row);
  expect(pin).toHaveBeenCalledTimes(1);
});

it("iOS 撤回提示按单行和日期条估高，不预留原来的聊天气泡", () => {
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
  }, "APP-IOS");
  const t = new Timeline({ presentation: { dividerTimeOf: (i: number) => i === 0 ? "昨天" : "" } });
  const row = Object.assign(new ImMsgRow(), { revoked: true, digest: "撤回" });
  expect(t.estimateChatRowHeight(row, 1)).toBe(30);
  expect(t.estimateChatRowHeight(row, 0)).toBe(64);
});

it("iOS 只露出上一条底部行距时，回收多余高度应固定下一条可读正文", () => {
  let y = 390;
  const nodes = new Map<string, any>([
    ["im-chat-body", { getBoundingClientRect: () => ({ top: 0, height: 620 }),
      get scrollTop() { return y; }, set scrollTop(v: number) { y = v; } }],
    ["chat-window-origin", { getBoundingClientRect: () => ({ top: -y }) }],
    ["msg-before", { getBoundingClientRect: () => ({ top: -y, height: 400 }),
      parentElement: { getBoundingClientRect: () => ({ height: 427 }) } }],
    ["msg-revoked", { getBoundingClientRect: () => ({ top: 427 - y, height: 30 }) }],
    ["msg-470", { getBoundingClientRect: () => ({ top: 457 - y, height: 610 }) }],
  ]);
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}),
    uni: { ...chatTimelineImports.uni, getElementById: (id: string) => nodes.get(id) },
  }, "APP-IOS");
  const t = new Timeline({ session: { isChatActive: () => true } });
  const rows = ["before", "revoked", "470"].map(msgId => Object.assign(new ImMsgRow(), { msgId, revoked: msgId === "revoked" }));
  t.messages.value = rows;
  t.chatRows = { value: { entries: rows.map((message, index) => ({ message, index })) } };
  rows.forEach((r, i) => t.chatRowIndices.set(r.msgId, i));
  t.chatRowOffsets.replace([427, 30, 610]);
  t.enteringAboveEnd = 2;
  t.entryFollowLatest = false;
  t.listSettled.value = true;
  t.measureChatWindow();
  expect(t.readingId).toBe("revoked");
  expect(400 + 30 - y).toBe(67);
});

it("iOS 前插后按同一消息的新正文节点校正，解锁时不再强制换窗", () => {
  vi.useFakeTimers();
  try {
    let scroll = 0;
    const body = {
      scrollHeight: 900, getBoundingClientRect: () => ({ top: 0, height: 600 }),
      get scrollTop() { return scroll; }, set scrollTop(y: number) { scroll = y; },
    };
    let node = { getBoundingClientRect: () => ({ top: 82, height: 360 }) };
    const uni = { ...chatTimelineImports.uni, getElementById: (id: string) =>
      id === "im-chat-body" ? body : id === "content-msg-1" ? node : null };
    const preserveImPrependAnchor = loadUtsClass("utils/im/imPrependAnchor.uts", "preserveImPrependAnchor", { uni }, "APP-IOS");
    const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
      ...chatTimelineImports, createListDiagnosticPerformance: () => ({}), uni, preserveImPrependAnchor,
    }, "APP-IOS");
    const t = new Timeline({ session: { isChatActive: () => true }, presentation: { dividerTimeOf: () => "" } });
    t.updateChatWindow = vi.fn();
    t.historyLock.value = true;
    const restore = t.engagePrependAnchor("msg-1");
    t.chatRowIndices.set("1", 1);
    t.chatRowOffsets.replace([1082, 360]);
    restore();
    scroll = t.resumeScrollTop.value;
    body.scrollHeight += 1282;
    node = { getBoundingClientRect: () => ({ top: 1364 - scroll, height: 360 }) };
    vi.advanceTimersByTime(160);
    expect(node.getBoundingClientRect().top).toBe(82);
    expect(t.historyLock.value).toBe(false);
    expect(t.updateChatWindow).not.toHaveBeenCalledWith(true);
  } finally {
    vi.useRealTimers();
  }
});

it("iOS 长文尾部和下一条消息都可见时，停稳不收缩行距，换出后只缓存实高", () => {
  const nodes = new Map<string, any>([
    ["im-chat-body", { scrollTop: 300, getBoundingClientRect: () => ({ top: 0, height: 620 }) }],
    ["chat-window-origin", { getBoundingClientRect: () => ({ top: -300 }) }],
    ["msg-fold", { getBoundingClientRect: () => ({ top: -300, height: 400 }),
      parentElement: { getBoundingClientRect: () => ({ height: 427 }) } }],
    ["msg-next", { getBoundingClientRect: () => ({ top: 127, height: 610 }) }],
  ]);
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({}), UTSJSONObject: class {},
    uni: { ...chatTimelineImports.uni, getElementById: (id: string) => nodes.get(id) },
  }, "APP-IOS");
  const t = new Timeline({
    session: { isChatActive: () => true }, gestures: { cancelChatRowPress: vi.fn() },
    media: { restoreCachedChatWindowRow: vi.fn(), releaseChatWindowRow: vi.fn() },
  });
  t.messages.value = ["fold", "next"].map(msgId => Object.assign(new ImMsgRow(), { msgId }));
  t.messages.value.forEach((r: ImMsgRow, index: number) => t.chatRowIndices.set(r.msgId, index));
  t.chatRowOffsets.replace([427, 610]);
  t.chatRenderWindow.value = { start: 0, end: 2 };
  t.retainChatWindow(t.chatRenderWindow.value, true);
  t.enteringAboveEnd = 1;
  t.entryFollowLatest = false;
  t.listSettled.value = true;
  t.measureChatWindow();
  t.enteringAboveEnd = 0;
  expect(t.chatRows.value.entries[0].spacerStyle.minHeight).toBe("427px");
  t.retainChatWindow({ start: 1, end: 2 }, true);
  expect(t.chatRowOffsets.at(1)).toBe(427);
  expect(t.chatMeasuredHeights.get("fold")).toBe(400);
  t.retainChatWindow(t.chatRenderWindow.value, true);
  expect(t.chatRows.value.entries[0].spacerStyle.minHeight).toBeUndefined();
});

it("iOS 前插完成时 scrollTop 仍为旧页顶，按屏内正文所在的窗口接续滚动", () => {
  const body = { scrollTop: 0, getBoundingClientRect: () => ({ top: 100, height: 640 }) };
  let top = 100 - 24000;
  const origin = { getBoundingClientRect: () => ({ top }) };
  const uni = { ...chatTimelineImports.uni, getElementById: (id: string) =>
    id === "im-chat-body" ? body : id === "chat-window-origin" ? origin : null };
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, createListDiagnosticPerformance: () => ({ scroll: vi.fn() }), uni,
  }, "APP-IOS");
  const t = new Timeline({ session: { isChatActive: () => true } });
  t.chatRowsOrigin = 32;
  t.chatViewport = 640;
  t.historyLock.value = true;
  t.chatWindowAnchor = "msg-367";
  t.chatRenderWindow.value = { start: 76, end: 85 };
  t.chatRowOffsets.replace(Array(360).fill(300));
  t.readingResumeAt = Date.now() - 8000;
  t.chatLastScrollTop = 23998;
  t.updateChatWindow = vi.fn();
  t.releaseHistoryLock("stable");
  expect(t.chatLastScrollTop).toBe(24032);
  expect(body.scrollTop).toBe(0);
  t.listSettled.value = true;
  t.scheduleJumpLatestCheck = vi.fn();
  t.reportReadAuto = vi.fn();
  t.chatScrollIdleTimer = 1;
  // 停留约九秒才开始第一次反向手势，旧坐标可能到此时才随事件到达。
  t.handleChatScroll({ detail: { scrollTop: 0 } });
  expect(t.chatLastScrollTop).toBe(24032);
  expect(t.chatScrolling.value).toBe(false);
  // 真实位置已经随手势回到顶部，同样的回调必须生效。
  top = 132;
  t.handleChatScroll({ detail: { scrollTop: 0 } });
  expect(t.chatLastScrollTop).toBe(0);
});
