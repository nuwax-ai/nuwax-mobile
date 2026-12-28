import { describe, expect, it, vi } from "vitest";
import {
  appendUniqueFavoriteRows,
  applyFavoriteLocalMeta,
  reuseFavoriteListDetails,
  normalizeFavoriteCoverUrl,
  buildFavoriteListBody,
  buildFavoriteTypeTabs,
  collectFavoriteItemTypes,
  filterFavoriteRowsByTags,
  computeFavoriteHasMore,
  extractFavoriteDetailLinkUrl,
  extractFavoritePlainLink,
  extractFavoriteDetailSourceRef,
  favoriteNoteNeedsVideoCover,
  isVideoMediaFileUrl,
  readFavoriteSourceName,
  formatFavoriteTime,
  isPureLinkFavorite,
  syncFavoriteLinkText,
  parseFavoriteListData,
  parseFavoriteSummaryTags,
} from "@/utils/favorite.uts";
import {
  apiFavoriteAddChatRecord,
  apiFavoriteAddDirect,
  apiFavoriteAddImMessage,
  apiFavoriteAddNote,
  apiFavoriteDelete,
  apiFavoriteDeleteTag,
  apiFavoriteDetail,
  apiFavoriteRenameTag,
  apiFavoriteUpdate,
  apiFavoriteUpdateNote,
} from "@/servers/favorite.uts";
import { FavoriteSourceMeta } from "@/utils/favoriteSourceMeta.uts";
import { getFavoriteSourceMeta } from "@/utils/favoriteSourceStore.uts";
import { getFavoriteRevision } from "@/servers/favorite.uts";
import {
  extractFavoriteDetailBodyText,
  extractFavoriteLocation,
  extractFavoriteDetailSenderAvatar,
  extractFavoriteMessageOrigin,
  buildFavoriteChatRecordItemsJson,
  resolveMergeItemSenderId,
  extractFavoriteEditableText,
  extractFavoriteDetailFileUrl,
  extractFavoriteVideoCoverUrl,
  extractFavoriteVideoUrl,
  extractFavoriteDetailFileName,
  parseFavoriteDetailMergedRecord,
} from "@/utils/favoriteDetail.uts";
import { buildFavoriteForwardItems } from "@/utils/favoriteForward.uts";
import {
  applyNoteMarks,
  noteDeltaPlainText,
  noteDeltaToMarkdown,
  noteMarkdownPlainText,
  noteMarkdownToDelta,
  noteMarkdownToRuns,
  extractFavoriteNoteFirstMedia,
  favoriteRowNoteContent,
  favoriteRowFileAttachmentUrl,
  favoriteRowFileSize,
  favoriteRowNoteLine,
  noteListKindOf,
  splitFavoriteNote,
  splitFavoriteNoteEditor,
  isFavoriteNoteDocumentDelta,
  replaceFavoriteNoteEditorSection,
  favoriteNoteSummaryAttachments,
  toggleNoteListPrefix,
} from "@/utils/favoriteNote.uts";

vi.mock("@/utils/authSessionIdentity", () => ({ getAuthSessionIdentity: () => "favorite-test-account" }));
vi.mock("@/utils/im/imSessionScope", () => ({ getImSessionStamp: () => "0|favorite-test-account" }));

const requestMock = vi.hoisted(() => vi.fn());
vi.mock("@/servers/useRequest", () => ({ default: requestMock }));

vi.mock("@/utils/i18n", () => {
  const translations: Record<string, string> = {
    "Mobile.Favorite.all": "全部",
    "Mobile.Favorite.typeMedia": "图片与视频",
    "Mobile.Favorite.typeFile": "文件",
    "Mobile.Favorite.typeLink": "链接",
    "Mobile.Favorite.typeLocation": "位置",
    "Mobile.Favorite.typeText": "文本",
    "Mobile.Favorite.typeMarkdown": "富文本",
    "Mobile.Favorite.typeChatRecord": "聊天记录",
    "Mobile.Favorite.typeImage": "图片",
    "Mobile.Favorite.typeVideo": "视频",
    "Mobile.Favorite.typeUnknown": "收藏",
    "Mobile.Favorite.dateToday": "今天",
    "Mobile.Favorite.dateYesterday": "昨天",
    "Mobile.Favorite.dateMonthDay": "{month}月{day}日",
    "Mobile.Favorite.dateYearMonthDay": "{year}年{month}月{day}日",
    "Mobile.Favorite.mergeGroupTitle": "群聊的聊天记录",
    "Mobile.Favorite.mergeP2pTitle": "{a}和{b}的聊天记录",
    "Mobile.Favorite.mergeRecordTitle": "聊天记录",
    "Mobile.Message.imSearchUnknownUser": "未知用户",
  };
  const paramsToRecord = (params: unknown): Record<string, string | number> => {
    if (params instanceof Map) {
      return Object.fromEntries(params.entries());
    }
    return (params ?? {}) as Record<string, string | number>;
  };
  return {
    emptyI18nParams: () => new Map<string, string | number>(),
    toI18nParams: (map: Map<string, string | number>) => map,
    t: (key: string, params?: unknown) => {
      let text = translations[key] ?? key;
      const record = paramsToRecord(params);
      Object.keys(record).forEach((name) => {
        text = text.replaceAll(`{${name}}`, `${record[name]}`);
      });
      return text;
    },
  };
});

const now = new Date(2026, 11, 19, 10, 0, 0);

describe("收藏列表", () => {
  it("收藏类型按快捷入口和展开面板的展示顺序排列", () => {
    const tabs = buildFavoriteTypeTabs();
    expect(tabs.map((tab) => tab.key)).toEqual([
      "media",
      "file",
      "link",
      "chat_record",
      "text",
      "markdown",
      "location",
    ]);
    expect(tabs[0].itemTypes).toEqual(["image", "video"]);
    expect(tabs[3].itemTypes).toEqual(["chat_record"]);
    expect(tabs[4]).toMatchObject({ labelKey: "Mobile.Favorite.typeText", itemTypes: ["text"] });
    expect(tabs[5]).toMatchObject({ labelKey: "Mobile.Favorite.typeMarkdown", itemTypes: ["markdown"] });
    expect(tabs[6]).toMatchObject({ labelKey: "Mobile.Favorite.typeLocation", itemTypes: ["location"] });
  });

  it("多标签匹配任意所选标签，保留原顺序且不重复", () => {
    const rows = parseFavoriteListData({ items: [
      { id: "31", tags: ["工作", "周报"] },
      { id: "30", tags: ["个人"] },
      { id: "29", tags: ["周报"] },
      { id: "28", tags: ["工作"] },
    ] }, now).rows;
    expect(filterFavoriteRowsByTags(rows, ["工作", "周报"]).map((row) => row.id)).toEqual(["31", "29", "28"]);
  });

  it("请求体只带非空筛选项并保留类型数组", () => {
    const tabs = buildFavoriteTypeTabs();
    const types = collectFavoriteItemTypes([tabs[0], tabs[1]]);
    const withFilters = buildFavoriteListBody(2, 20, types, " 工作 ", " 周报 ");
    expect(withFilters["page"]).toBe(2);
    expect(withFilters["pageSize"]).toBe(20);
    expect(withFilters["itemTypes"]).toEqual(["image", "video", "file"]);
    expect(withFilters["tag"]).toBe("工作");
    expect(withFilters["keyword"]).toBe("周报");

    const all = buildFavoriteListBody(1, 20, [] as string[], "  ", " ");
    expect(all["itemTypes"]).toBeUndefined();
    expect(all["tag"]).toBeUndefined();
    expect(all["keyword"]).toBeUndefined();

    const location = tabs.find((tab) => tab.key == "location")!;
    const locationFilter = buildFavoriteListBody(1, 20, collectFavoriteItemTypes([location]), "", "");
    expect(locationFilter["itemTypes"]).toEqual(["location"]);
  });

  it("列表项映射：int64 id 保留为字符串，文件/链接/文本字段各取所需", () => {
    const rawData = {
      total: "2",
      items: [
        {
          id: "225429701454200828",
          itemType: "file",
          title: "2026-郑强-III A946H8(交强险).pdf",
          summary: "",
          coverUrl: "",
          fileSize: "1447035",
          created: "2026-10-24T10:12:00",
          tags: ["保险", "车"],
        },
        {
          id: 123,
          itemType: "link",
          title: "《职工带薪年休假条例》将修订！",
          summary: "带薪年假美滋滋~",
          coverUrl: "https://example.com/cover.jpg",
          fileSize: 0,
          created: "2025-08-24T08:00:00",
          tags: [],
        },
      ],
    };
    const result = parseFavoriteListData(rawData, now);
    expect(result.total).toBe(2);
    expect(result.rows).toHaveLength(2);

    const fileRow = result.rows[0];
    expect(fileRow.id).toBe("225429701454200828");
    expect(fileRow.key).toBe("fav-225429701454200828");
    expect(fileRow.primaryText).toBe("2026-郑强-III A946H8(交强险).pdf");
    expect(fileRow.secondaryText).toBe("PDF 1.4 MB");
    expect(fileRow.tags).toEqual(["保险", "车"]);
    expect(fileRow.tagsText).toBe("#保险 #车");
    expect(fileRow.metaLeftText).toBe("文件");
    expect(fileRow.timeText).toBe("10月24日");
    expect(fileRow.typeLabel).toBe("文件");

    const linkRow = result.rows[1];
    expect(linkRow.id).toBe("123");
    expect(linkRow.secondaryText).toBe("带薪年假美滋滋~");
    expect(linkRow.metaLeftText).toBe("链接");
    expect(linkRow.timeText).toBe("2025年8月24日");
    expect(linkRow.coverUrl).toBe("https://example.com/cover.jpg");
  });

  it("翻页去重且 hasMore 依据 total / 满页兜底", () => {
    const page1 = parseFavoriteListData({
      total: 3,
      items: [
        { id: "1", itemType: "text", title: "A", summary: "", tags: [] },
        { id: "2", itemType: "text", title: "B", summary: "", tags: [] },
      ],
    }, now).rows;
    const page2 = parseFavoriteListData({
      total: 3,
      items: [
        { id: "2", itemType: "text", title: "B", summary: "", tags: [] },
        { id: "3", itemType: "text", title: "C", summary: "", tags: [] },
      ],
    }, now).rows;
    const merged = appendUniqueFavoriteRows(page1, page2);
    expect(merged.map((row) => row.id)).toEqual(["1", "2", "3"]);

    expect(computeFavoriteHasMore(2, 2, 3, 20)).toBe(true);
    expect(computeFavoriteHasMore(3, 1, 3, 20)).toBe(false);
    expect(computeFavoriteHasMore(20, 20, 0, 20)).toBe(true);
    expect(computeFavoriteHasMore(5, 5, 0, 20)).toBe(false);
    expect(computeFavoriteHasMore(0, 0, 3, 20)).toBe(false);
  });

  it("汇总标签解析忽略空名并保留条数顺序", () => {
    const tags = parseFavoriteSummaryTags({
      total: 5,
      tags: [
        { tagName: "工作", count: 3 },
        { tagName: " ", count: 2 },
        { tagName: "生活", count: "1" },
      ],
    });
    expect(tags.map((tag) => [tag.tagName, tag.count])).toEqual([
      ["工作", 3],
      ["生活", 1],
    ]);
  });

  it("长按收藏以 im 来源提交 convId 与 msgIds，雪花号按原始数字直传", async () => {
    requestMock.mockResolvedValue({ code: "0000" });
    await apiFavoriteAddImMessage("225429701454200828", "225429701454200829");
    expect(requestMock).toHaveBeenCalledWith({
      url: "/api/favorite/add",
      method: "POST",
      data: '{"source":"im","convId":225429701454200828,"msgIds":[225429701454200829]}',
      suppressErrorToast: true,
    });
    await expect(apiFavoriteAddImMessage("abc", "1")).rejects.toThrow();
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("日期只到日期：今天/昨天/当月日/跨年日", () => {
    const today = new Date(2026, 11, 19, 10, 0, 0);
    expect(formatFavoriteTime("2026-12-19T08:00:00", today)).toBe("今天");
    expect(formatFavoriteTime("2026-12-18T23:59:00", today)).toBe("昨天");
    expect(formatFavoriteTime("2026-10-24T10:12:00", today)).toBe("10月24日");
    expect(formatFavoriteTime("2025-08-24T08:00:00", today)).toBe("2025年8月24日");
  });

  it("来源文案：会话名优先，笔记显示当前用户名且不带图标", () => {
    const sourceRow = parseFavoriteListData({
      total: 1,
      items: [{
        id: "10",
        itemType: "text",
        title: "消息",
        summary: "内容",
        source: "im",
        sourceName: "老王（备注）",
        tags: ["工作"],
      }],
    }, now).rows[0];
    expect(sourceRow.metaLeftText).toBe("老王（备注）");
    expect(sourceRow.metaIcon).toBe("");
    expect(sourceRow.tags).toEqual(["工作"]);

    const noteRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "11", itemType: "text", title: "", summary: "随手记", source: "direct", tags: [] }],
    }, now).rows[0];
    applyFavoriteLocalMeta(noteRow, null, "小明");
    expect(noteRow.isNote).toBe(true);
    expect(noteRow.metaIcon).toBe("");
    expect(noteRow.metaLeftText).toBe("小明");

    const localRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "12", itemType: "image", title: "图", summary: "", tags: [] }],
    }, now).rows[0];
    const localMeta = new FavoriteSourceMeta();
    localMeta.sourceName = "产品群";
    localMeta.sourceType = "im";
    applyFavoriteLocalMeta(localRow, localMeta, "小明");
    expect(localRow.metaLeftText).toBe("产品群");
    expect(localRow.metaIcon).toBe("");
  });

  it("合并转发：保留收藏标题，无标题时生成默认标题，显示预览与媒体", () => {
    const groupRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "20", itemType: "chat_record", title: "自定义标题", summary: "", tags: [] }],
    }, now).rows[0];
    const groupMeta = new FavoriteSourceMeta();
    groupMeta.sourceName = "研发群";
    groupMeta.sourceType = "im";
    groupMeta.mergeIsGroup = true;
    groupMeta.mergePreview1 = "张三：第一条";
    groupMeta.mergePreview2 = "李四：第二条";
    groupMeta.mergeImageUrl = "/api/f/img-key";
    applyFavoriteLocalMeta(groupRow, groupMeta, "小明");
    expect(groupRow.primaryText).toBe("自定义标题");
    expect(groupRow.previewLines).toEqual(["张三：第一条", "李四：第二条"]);
    expect(groupRow.coverUrl).toBe("/api/f/img-key");
    expect(groupRow.metaLeftText).toBe("研发群");

    const p2pRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "21", itemType: "chat_record", title: "", summary: "", tags: [] }],
    }, now).rows[0];
    const p2pMeta = new FavoriteSourceMeta();
    p2pMeta.sourceName = "老王";
    p2pMeta.sourceType = "im";
    p2pMeta.mergePeerName = "老王";
    p2pMeta.mergeMyName = "小明";
    p2pMeta.mergePreview1 = "小明：你好";
    p2pMeta.mergeFileName = "需求文档.pdf";
    p2pMeta.mergeFileUrl = "/api/f/doc";
    applyFavoriteLocalMeta(p2pRow, p2pMeta, "小明");
    expect(p2pRow.primaryText).toBe("小明和老王的聊天记录");
    expect(p2pRow.previewLines).toEqual(["小明：你好"]);
    expect(p2pRow.fileName).toBe("需求文档.pdf");
  });

  it("链接完整地址可来自接口或本地补充，图片回填到封面", () => {
    const fromServer = parseFavoriteListData({
      total: 1,
      items: [{
        id: "30",
        itemType: "link",
        title: "文章标题",
        summary: "摘要",
        url: "https://example.com/a/b?c=1",
        tags: [],
      }],
    }, now).rows[0];
    expect(fromServer.linkUrl).toBe("https://example.com/a/b?c=1");
    expect(fromServer.secondaryText).toBe("摘要");
    expect(fromServer.showLinkUrl).toBe(false);

    const fromSummary = parseFavoriteListData({
      total: 1,
      items: [{
        id: "31",
        itemType: "link",
        title: "文章标题",
        summary: "https://example.com/x",
        tags: [],
      }],
    }, now).rows[0];
    expect(fromSummary.linkUrl).toBe("https://example.com/x");
    expect(fromSummary.secondaryText).toBe("");

    const localRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "32", itemType: "link", title: "标题", summary: "", coverUrl: "", tags: [] }],
    }, now).rows[0];
    const meta = new FavoriteSourceMeta();
    meta.sourceName = "产品群";
    meta.sourceType = "im";
    meta.linkUrl = "https://example.com/full";
    meta.linkImageUrl = "https://example.com/cover.jpg";
    applyFavoriteLocalMeta(localRow, meta, "小明");
    expect(localRow.linkUrl).toBe("https://example.com/full");
    expect(localRow.coverUrl).toBe("https://example.com/cover.jpg");
  });

  it("删除收藏以 ids 数组提交雪花号", async () => {
    requestMock.mockReset();
    requestMock.mockResolvedValue({ code: "0000", data: 1 });
    await apiFavoriteDelete(["225429701454200828", "225429701454200829"]);
    expect(requestMock).toHaveBeenCalledWith({
      url: "/api/favorite/delete",
      method: "POST",
      data: '{"ids":[225429701454200828,225429701454200829]}',
      suppressErrorToast: true,
    });
    await expect(apiFavoriteDelete([])).rejects.toThrow();
    await expect(apiFavoriteDelete(["abc"])).rejects.toThrow();
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("详情接口可补取链接地址，支持顶层或 content 内字段", async () => {
    expect(extractFavoriteDetailLinkUrl({ url: "https://a.example/x" })).toBe("https://a.example/x");
    expect(extractFavoriteDetailLinkUrl({ content: { linkUrl: "https://b.example/y" } })).toBe("https://b.example/y");
    expect(extractFavoriteDetailLinkUrl({ content: '{"url":"https://c.example/z"}' })).toBe("https://c.example/z");

    requestMock.mockReset();
    requestMock.mockResolvedValue({ code: "0000", data: { id: "1", content: { url: "https://d.example" } } });
    await apiFavoriteDetail("225429701454200828");
    expect(requestMock).toHaveBeenCalledWith({
      url: "/api/favorite/detail",
      method: "POST",
      data: '{"id":225429701454200828}',
      suppressErrorToast: true,
    });
    await expect(apiFavoriteDetail("abc")).rejects.toThrow();
  });

  it("纯链接消息用网址展示，保留带上下文的消息和笔记", () => {
    const url = "https://baidu.com";
    const markdown = "[https://baidu.com](https://baidu.com)";
    const rows = parseFavoriteListData({ items: [
      { id: "81", itemType: "text", source: "im", summary: markdown },
      { id: "82", itemType: "link", title: markdown, url },
      { id: "83", itemType: "text", source: "im", title: url, summary: "参考资料 " + url },
      { id: "84", itemType: "text", source: "direct", summary: url },
    ] }, now).rows;
    expect(rows.map((row) => row.showLinkUrl)).toEqual([true, true, false, false]);
    expect(rows[0].linkUrl).toBe(url);
    expect(rows[0].primaryText).toBe("");
    expect(rows[1].linkUrl).toBe(url);
    const preview = parseFavoriteListData({ items: [{
      id: "85", itemType: "link", title: "百度一下，你就知道",
      summary: "中文搜索引擎", coverUrl: "https://baidu.com/cover.png", url,
    }] }, now).rows[0];
    const source = new FavoriteSourceMeta();
    source.plainLinkUrl = extractFavoritePlainLink(markdown);
    applyFavoriteLocalMeta(preview, source, "");
    expect(preview.showLinkUrl).toBe(true);
    expect(preview.linkUrl).toBe(url);
    expect(preview.primaryText).toBe("");
    expect(preview.secondaryText).toBe("");
    expect(preview.coverUrl).toBe("");
    expect(extractFavoritePlainLink("<" + url + ">")).toBe(url);
    expect(extractFavoritePlainLink("[https://baidu.com](https://other.example)")).toBe("");
  });

  it("纯链接收藏（标题只是域名或 URL）只展示链接地址", () => {
    const pure = parseFavoriteListData({
      total: 1,
      items: [{
        id: "40",
        itemType: "link",
        title: "testagent.xspaceagi.com",
        summary: "//testagent.xspaceagi.com/repo/doc/abc",
        url: "https://testagent.xspaceagi.com/repo/doc/abc",
        tags: [],
      }],
    }, now).rows[0];
    expect(isPureLinkFavorite(pure)).toBe(true);
    expect(pure.linkUrl).toBe("https://testagent.xspaceagi.com/repo/doc/abc");
    expect(pure.primaryText).toBe("");
    expect(pure.secondaryText).toBe("");
    expect(pure.showLinkUrl).toBe(true);

    const titled = parseFavoriteListData({
      total: 1,
      items: [{
        id: "41",
        itemType: "link",
        title: "女娲平台发布说明",
        summary: "本次更新内容",
        url: "https://example.com/news/1",
        tags: [],
      }],
    }, now).rows[0];
    expect(isPureLinkFavorite(titled)).toBe(false);
    expect(titled.primaryText).toBe("女娲平台发布说明");
    expect(titled.secondaryText).toBe("本次更新内容");
    expect(titled.showLinkUrl).toBe(false);

    const detailFilled = parseFavoriteListData({
      total: 1,
      items: [{
        id: "42",
        itemType: "link",
        title: "example.com",
        summary: "",
        tags: [],
      }],
    }, now).rows[0];
    expect(detailFilled.primaryText).toBe("example.com");
    detailFilled.linkUrl = "https://example.com/a/b";
    syncFavoriteLinkText(detailFilled);
    expect(detailFilled.primaryText).toBe("");
    expect(detailFilled.showLinkUrl).toBe(true);
  });

  it("详情回包含 sourceRef 时可用于解析来源会话名", () => {
    expect(extractFavoriteDetailSourceRef({ sourceRef: "225429701454200828" })).toBe("225429701454200828");
    expect(extractFavoriteDetailSourceRef({ content: { convId: "123" } })).toBe("123");
    expect(extractFavoriteDetailSourceRef({ sourceRef: "0" })).toBe("");
    expect(readFavoriteSourceName({ itemType: "video", conversationName: "产品群" })).toBe("产品群");
    expect(readFavoriteSourceName({ itemType: "video", title: "视频" })).toBe("");
  });

  it("收藏详情解析合并转发：兼容 merge 快照与 ChatItem 结构，媒体按类型归类", () => {
    const record = parseFavoriteDetailMergedRecord({
      sourceRef: "225429701454200828",
      id: "1",
      content: {
        title: "研发群聊天记录",
        items: [
          { senderId: 1001, senderName: "张三", sender: { avatarUrl: "/api/user/avatar/1/a" }, sendTime: 1700000000000, msgType: "text", text: "第一行" },
          {
            senderName: "李四",
            time: "2026-12-20T10:00:00",
            msgType: "image",
            attachments: [{ url: "/api/f/a.jpg", kind: "image", fileName: "a.jpg" }],
          },
          {
            senderName: "王五",
            msgType: "file",
            attachments: [{ url: "/api/f/doc.pdf", fileName: "需求.pdf", size: 1024 }],
          },
          {
            senderName: "赵六",
            attachments: [{ url: "https://example.com/v.mp4", fileName: "v.mp4", mime: "video/mp4" }],
          },
        ],
      },
    });
    expect(record.title).toBe("研发群聊天记录");
    expect(record.convId).toBe("225429701454200828");
    expect(record.items).toHaveLength(4);
    expect(record.items[0].text).toBe("第一行");
    expect(record.items[0].senderAvatar).toBe("/api/user/avatar/1/a");
    expect(record.items[0].senderId).toBe("1001");
    expect(extractFavoriteDetailSenderAvatar({ content: { senderAvatarUrl: "/api/user/avatar/2/b" } })).toBe("/api/user/avatar/2/b");
    expect(record.items[1].sendTime).toBeGreaterThan(0);
    expect(record.items[1].images[0].url).toBe("/api/f/a.jpg");
    expect(record.items[2].files[0].fileName).toBe("需求.pdf");
    expect(record.items[2].files[0].size).toBe(1024);
    expect(record.items[3].videos[0].fileName).toBe("v.mp4");
  });

  it("restores an original URL saved before the session counter restarted", () => {
    const values = new Map<string, string>([
      ["favorite_source_meta_3|favorite-test-account_42", '{"plainLinkUrl":"https://baidu.com"}'],
      ["favorite_source_meta_5|other-account_42", '{"plainLinkUrl":"https://example.com"}'],
    ]);
    const originalUni = globalThis.uni;
    vi.stubGlobal("uni", {
      ...originalUni,
      getStorageInfoSync: () => ({ keys: [...values.keys()] }),
      getStorageSync: (key: string) => values.get(key) ?? "",
      setStorageSync: (key: string, value: string) => { values.set(key, value); },
    });
    try {
      expect(getFavoriteSourceMeta("42")?.plainLinkUrl).toBe("https://baidu.com");
      values.delete("favorite_source_meta_3|favorite-test-account_42");
      expect(getFavoriteSourceMeta("42")?.plainLinkUrl).toBe("https://baidu.com");
    } finally {
      vi.stubGlobal("uni", originalUni);
    }
  });

  it("marks the list stale only after a successful favorite write", async () => {
    const before = getFavoriteRevision();
    requestMock.mockResolvedValueOnce({ code: "0000", data: false });
    await apiFavoriteDeleteTag("work");
    expect(getFavoriteRevision()).toBe(before);
    requestMock.mockResolvedValueOnce({ code: "0000", data: true });
    await apiFavoriteDeleteTag("work");
    expect(getFavoriteRevision()).toBe(before + 1);
  });

  it("收藏列表刷新沿用已解析的封面和纯链接，更新标题与标签", () => {
    const previous = parseFavoriteListData({ items: [
      { id: "42", itemType: "video", sourceName: "产品群", coverUrl: "/cache/cover.jpg" },
      { id: "43", itemType: "link", title: "原网页标题" },
    ] }, now).rows;
    previous[1].plainLinkUrl = "https://baidu.com";
    const refreshed = parseFavoriteListData({ items: [
      { id: "42", itemType: "video", title: "新标题", tags: ["工作"] },
      { id: "43", itemType: "link", title: "网页标题", summary: "网页描述" },
    ] }, now).rows;
    reuseFavoriteListDetails(refreshed, previous);
    expect(refreshed[0].coverUrl).toBe("/cache/cover.jpg");
    expect(normalizeFavoriteCoverUrl("/data/user/0/app/cache/poster.jpg", "https://api.example")).toBe("/data/user/0/app/cache/poster.jpg");
    expect(normalizeFavoriteCoverUrl("/api/f/poster.jpg", "https://api.example")).toBe("https://api.example/api/f/poster.jpg");
    expect(refreshed[0].sourceName).toBe("产品群");
    expect(refreshed[0].title).toBe("新标题");
    expect(refreshed[0].tags).toEqual(["工作"]);
    expect(refreshed[1].showLinkUrl).toBe(true);
    expect(refreshed[1].linkUrl).toBe("https://baidu.com");
  });

  it("视频收藏可通过详情恢复服务端封面或用于取帧的视频地址", () => {
    const withPoster = { fileUrl: "/api/f/video.mp4", content: { posterUrl: "/api/f/poster.jpg" } };
    expect(extractFavoriteVideoCoverUrl(withPoster)).toBe("/api/f/poster.jpg");
    expect(extractFavoriteVideoUrl(withPoster)).toBe("/api/f/video.mp4");
    const withoutPoster = { content: JSON.stringify({ fileKey: "videos/original.mp4" }) };
    expect(extractFavoriteVideoCoverUrl(withoutPoster)).toBe("");
    expect(extractFavoriteVideoUrl(withoutPoster)).toBe("/api/f/videos/original.mp4");
    expect(extractFavoriteVideoUrl({ coverUrl: "/api/f/poster.jpg" })).toBe("");
  });

  it("收藏详情提取文件地址/名称与正文（含 content 兜底）", () => {
    expect(extractFavoriteDetailFileUrl({ fileUrl: "/api/f/x.pdf" })).toBe("/api/f/x.pdf");
    expect(extractFavoriteDetailFileUrl({ content: { url: "https://e.com/a.png" } })).toBe("https://e.com/a.png");
    expect(extractFavoriteDetailFileUrl({ fileKey: "s3/abc" })).toBe("/api/f/s3/abc");
    expect(extractFavoriteDetailFileName({ fileName: "a.pdf" }, "fallback")).toBe("a.pdf");
    expect(extractFavoriteDetailFileName({ content: { fileName: "b.docx" } }, "fallback")).toBe("b.docx");
    expect(extractFavoriteDetailBodyText({ content: { text: "笔记正文" } })).toBe("笔记正文");
    expect(extractFavoriteDetailBodyText({
      content: { location: { name: "公司", address: "高新区 1 号" } },
    })).toBe("公司\n高新区 1 号");
  });

  it("笔记阅读按顺序显示正文、图片和平台附件，代码示例保留为正文", () => {
    const note = ["**第一段**", "![image](/api/f/cover)", "[报告(终稿).pdf](/api/f/report)", "~~~md", "![示例](/api/f/demo)", "~~~", "第二段"].join("\n");
    const blocks = splitFavoriteNote(note);
    expect(blocks.map((block) => block.kind)).toEqual(["text", "image", "file", "text"]);
    expect(blocks[1].url).toBe("/api/f/cover");
    expect(blocks[2].text).toBe("报告(终稿).pdf");
    expect(blocks[3].text).toContain("![示例](/api/f/demo)");
  });

  it("连续在附件前后插入和删除中文，保留原始附件引用及空段", () => {
    const photo = "![image](/api/f/photo)";
    const audio = "[录音.mp3](/api/f/voice)";
    let note = "前文\n" + photo + "\n" + audio + "\n后文";
    const writeSection = (index: number, value: string) => {
      const section = splitFavoriteNoteEditor(note)[index];
      expect(section.kind).toBe("text");
      note = replaceFavoriteNoteEditorSection(note, section.start, section.end, value);
    };
    expect(splitFavoriteNoteEditor(note).map((block) => block.kind))
      .toEqual(["text", "image", "text", "audio", "text"]);
    writeSection(2, "图片说明");
    writeSection(2, "图片说明\n补充内容");
    writeSection(0, "前");
    writeSection(0, "");
    writeSection(0, "重新输入");
    writeSection(4, "更新");
    expect(note).toBe(["重新输入", photo, "图片说明", "补充内容", audio, "更新"].join("\n"));
  });

  it("中文换行的文档快照保留正文，编辑增量不作为文档使用", () => {
    const delta = { ops: [{ insert: "第一行\n第二行\n" }] };
    expect(isFavoriteNoteDocumentDelta(delta)).toBe(true);
    expect(noteDeltaToMarkdown(delta).markdown).toBe("第一行\n第二行");
    expect(isFavoriteNoteDocumentDelta({ ops: [{ retain: 4 }, { insert: "第二行\n" }] })).toBe(false);
  });

  it("详情中的同一行附件可渲染，摘要仅补充正文缺失的预览", () => {
    const summary = "**![image](/api/f/s3/photo.jpg)** **对的对的** ![audio](/api/f/voice) ![video](/api/f/clip) [报告.pdf](/api/f/report)";
    const blocks = splitFavoriteNoteEditor(summary);
    expect(blocks.filter((block) => block.kind != "text").map((block) => [block.kind, block.url])).toEqual([
      ["image", "/api/f/s3/photo.jpg"], ["audio", "/api/f/voice"], ["video", "/api/f/clip"], ["file", "/api/f/report"],
    ]);
    expect(blocks.filter((block) => block.kind == "text" && block.text.trim().length > 0).map((block) => block.text))
      .toEqual([" **对的对的** "]);
    expect(blocks.map((block) => block.text).join("")).toBe(summary);
    const body = "完整正文\n![image](/api/f/s3/photo.jpg)";
    expect(splitFavoriteNote(favoriteNoteSummaryAttachments(summary, body)).map((block) => block.kind)).toEqual(["audio", "video", "file"]);
    expect(favoriteNoteSummaryAttachments(summary, summary)).toBe("");
    expect(favoriteNoteSummaryAttachments("![image](/api/f/truncated", body)).toBe("");
  });

  it("笔记里的视频附件独立成块，并作为列表卡片缩略图", () => {
    const note = "前言\n![video](/api/f/clip)\n![image](/api/f/cover)";
    expect(splitFavoriteNote(note).map((block) => block.kind)).toEqual(["text", "video", "image"]);
    const media = extractFavoriteNoteFirstMedia(note);
    const withAudio = "![audio](/api/f/voice)\n[clip.mp4](/api/f/clip)";
    expect(splitFavoriteNote(withAudio).map((block) => block.kind)).toEqual(["audio", "video"]);
    expect(extractFavoriteNoteFirstMedia(withAudio).kind).toBe("video");
    expect(media.kind).toBe("video");
    expect(media.url).toBe("/api/f/clip");

    const row = parseFavoriteListData({
      items: [{ id: "61", itemType: "text", source: "direct", title: "旅行记录", summary: "前言", tags: [] }],
    }, new Date()).rows[0];
    const meta = new FavoriteSourceMeta();
    meta.noteCoverUrl = "/api/f/cover";
    meta.noteCoverIsVideo = true;
    applyFavoriteLocalMeta(row, meta, "小明");
    expect(row.coverUrl).toBe("/api/f/cover");
    expect(row.noteCoverIsVideo).toBe(true);
    expect(row.noteHasMedia).toBe(true);

    const fallbackRow = parseFavoriteListData({
      items: [{ id: "62", itemType: "text", source: "direct", title: "", summary: "![video](/api/f/clip)", tags: [] }],
    }, new Date()).rows[0];
    applyFavoriteLocalMeta(fallbackRow, null, "小明");
    expect(fallbackRow.coverUrl).toBe("/api/f/clip");
    expect(fallbackRow.noteCoverIsVideo).toBe(true);
    expect(fallbackRow.noteHasMedia).toBe(true);
    expect(fallbackRow.primaryText).toBe("");

    // 本地首帧缩略图优先于正文首个媒体引用（视频原地址当图片加载必失败）。
    const localVideoMeta = new FavoriteSourceMeta();
    localVideoMeta.noteCoverUrl = "unifile://usr/nuwax-favorite-cover/video-62.jpg";
    localVideoMeta.noteCoverIsVideo = true;
    applyFavoriteLocalMeta(fallbackRow, localVideoMeta, "小明");
    expect(fallbackRow.coverUrl).toBe("unifile://usr/nuwax-favorite-cover/video-62.jpg");
    expect(fallbackRow.noteCoverIsVideo).toBe(true);

    // 富文本/插入视频笔记无本地首帧时保留视频原址，由列表补取封面。
    const missingCoverRow = parseFavoriteListData({
      items: [{ id: "131", itemType: "markdown", source: "direct", title: "标题", summary: "正文\n![video](/api/f/clip.mp4)", tags: [] }],
    }, new Date()).rows[0];
    expect(isVideoMediaFileUrl("/api/f/clip.mp4")).toBe(true);
    expect(isVideoMediaFileUrl("/api/f/cover.jpg")).toBe(false);
    expect(favoriteNoteNeedsVideoCover(missingCoverRow)).toBe(true);
    const missingMeta = new FavoriteSourceMeta();
    missingMeta.noteCoverSourceUrl = "/api/f/clip.mp4";
    missingMeta.noteCoverIsVideo = true;
    applyFavoriteLocalMeta(missingCoverRow, missingMeta, "小明");
    expect(missingCoverRow.noteVideoUrl).toBe("/api/f/clip.mp4");
    expect(missingCoverRow.coverUrl).toBe("/api/f/clip.mp4");
    expect(favoriteNoteNeedsVideoCover(missingCoverRow)).toBe(true);
    localVideoMeta.noteCoverSourceUrl = "/api/f/clip.mp4";
    applyFavoriteLocalMeta(fallbackRow, localVideoMeta, "小明");
    expect(fallbackRow.noteVideoUrl).toBe("/api/f/clip.mp4");
    expect(favoriteNoteNeedsVideoCover(fallbackRow)).toBe(false);

    const richNote = parseFavoriteListData({
      items: [{ id: "63", itemType: "markdown", source: "direct", title: "旅行记录", summary: note }],
    }, new Date()).rows[0];
    expect(richNote).toMatchObject({ isNote: true, primaryText: "旅行记录", secondaryText: "前言", coverUrl: "/api/f/clip" });

    const plainNote = parseFavoriteListData({
      items: [{ id: "64", itemType: "text", source: "direct", summary: "纯文字笔记" }],
    }, new Date()).rows[0];
    expect(plainNote).toMatchObject({ isNote: true, primaryText: "纯文字笔记", noteHasMedia: false, noteHasAudio: false });

    const audioOnlyRow = parseFavoriteListData({
      items: [{ id: "67", itemType: "text", source: "direct", title: "!audio", summary: "![audio](/api/f/voice)", tags: [] }],
    }, new Date()).rows[0];
    applyFavoriteLocalMeta(audioOnlyRow, null, "小明");
    expect(audioOnlyRow).toMatchObject({ noteHasMedia: true, noteHasAudio: true, coverUrl: "", primaryText: "" });

    const bareAudioRow = parseFavoriteListData({
      items: [{ id: "69", itemType: "markdown", source: "direct", title: "audio", summary: "![audio](/api/f/voice)", tags: [] }],
    }, new Date()).rows[0];
    applyFavoriteLocalMeta(bareAudioRow, null, "小明");
    expect(bareAudioRow).toMatchObject({ primaryText: "", secondaryText: "", noteHasAudio: true });

    const audioMetaRow = parseFavoriteListData({
      items: [{ id: "68", itemType: "text", source: "direct", title: "", summary: "", tags: [] }],
    }, new Date()).rows[0];
    const audioMeta = new FavoriteSourceMeta();
    audioMeta.noteHasAudio = true;
    applyFavoriteLocalMeta(audioMetaRow, audioMeta, "小明");
    expect(audioMetaRow).toMatchObject({ noteHasMedia: true, noteHasAudio: true, coverUrl: "" });
  });

  it("笔记列表标题只保留纯文案，不展示资源附件假标题", () => {
    const rows = parseFavoriteListData({ items: [
      { id: "71", itemType: "markdown", source: "direct", title: "!image", summary: "", tags: [] },
      { id: "72", itemType: "markdown", source: "direct", title: "!video", summary: "!video", tags: [] },
      { id: "73", itemType: "markdown", source: "direct", title: "!image", summary: "![image](/api/f/x)\n我的笔记", tags: [] },
      { id: "74", itemType: "markdown", source: "direct", title: "!audio", summary: "我的第二条", tags: [] },
      { id: "75", itemType: "markdown", source: "direct", title: "报告.pdf", summary: "[报告.pdf](/api/f/report)", tags: [] },
      { id: "76", itemType: "markdown", source: "direct", title: "正文标题", summary: "![image](/api/f/x)", tags: [] },
      { id: "77", itemType: "markdown", source: "direct", title: "image", summary: "![image](/api/f/x)", tags: [] },
    ] }, new Date()).rows;
    expect(rows[0]).toMatchObject({ primaryText: "", secondaryText: "" });
    expect(rows[1]).toMatchObject({ primaryText: "", secondaryText: "" });
    expect(rows[2]).toMatchObject({ primaryText: "我的笔记", secondaryText: "" });
    expect(rows[3]).toMatchObject({ primaryText: "我的第二条", secondaryText: "" });
    expect(rows[4]).toMatchObject({ primaryText: "", secondaryText: "" });
    expect(rows[5]).toMatchObject({ primaryText: "正文标题", secondaryText: "" });
    expect(rows[6]).toMatchObject({ primaryText: "", secondaryText: "" });
  });

  it("收藏卡片隐藏资源 Markdown，保留正文、普通链接和首个封面", () => {
    const note = [
      "说明 ![image](/api/f/cover(1)) 正文",
      "- **![video](/api/f/clip)**",
      "[录音](https://example.com/voice.m4a?download=1)",
      "[附件](/api/f/report)",
      "[参考](https://example.com/docs)",
      "![image](/api/f/truncated",
    ].join("\n");
    const rows = parseFavoriteListData({ items: [
      { id: "65", itemType: "markdown", title: "记录", summary: note, coverUrl: "/api/f/cover(1)" },
      { id: "66", itemType: "video", title: "片段", summary: "![video](/api/f/clip) 视频说明" },
      { id: "67", itemType: "chat_record", title: "聊天记录", summary: "![image](/api/f/cover)\n第一条\n第二条" },
    ] }, new Date()).rows;
    expect(rows[0]).toMatchObject({ primaryText: "记录", secondaryText: "说明  正文\n参考", coverUrl: "/api/f/cover(1)", summary: note });
    expect(rows[1].primaryText).toBe("视频说明");
    expect(rows[2].previewLines).toEqual(["第一条", "第二条"]);
  });

  it("收藏卡片去掉 Markdown 语法符号，原始正文保留", () => {
    const note = [
      "# 标题 **重点**",
      "> 引用 `code` 与 [链接](https://example.com/a(1))",
      "- 第一项 ~~删除~~ *斜体*",
      "2. __加粗__ 与 <u>下划线</u>",
      "| 列一 | 列二 |",
      "| --- | --- |",
      "| a | b |",
      "```",
      "**代码块原样**",
      "```",
    ].join("\n");
    const rows = parseFavoriteListData({ items: [
      { id: "90", itemType: "markdown", title: "**粗标题** #tag", summary: note },
      { id: "91", itemType: "text", title: "文本", summary: "**加粗** 和 *斜体*，普通 2*3 保留" },
    ] }, new Date()).rows;
    expect(rows[0].primaryText).toBe("粗标题 #tag");
    expect(rows[0].secondaryText).toBe([
      "标题 重点",
      "引用 code 与 链接",
      "第一项 删除 斜体",
      "加粗 与 下划线",
      "列一   列二",
      "a   b",
      "**代码块原样**",
    ].join("\n"));
    expect(rows[0].summary).toBe(note);
    expect(rows[1].primaryText).toBe("文本");
    expect(rows[1].secondaryText).toBe("加粗 和 斜体，普通 2*3 保留");

    const truncated = parseFavoriteListData({ items: [
      { id: "92", itemType: "markdown", title: "**截断标题", summary: "**截断摘要\n正文**" },
      { id: "93", itemType: "link", title: "链接", summary: "带薪年假美滋滋~" },
    ] }, new Date()).rows;
    expect(truncated[0]).toMatchObject({ primaryText: "截断标题", secondaryText: "截断摘要\n正文" });
    expect(truncated[1].secondaryText).toBe("带薪年假美滋滋~");
  });

  it("笔记卡片隐藏行中被摘要截断的粗体标记并保留原文", () => {
    const summary = "您婆婆哦**信心";
    const rows = parseFavoriteListData({ items: [
      { id: "94", itemType: "markdown", title: "记录 ***粗斜体", summary },
      { id: "95", itemType: "text", title: "算式", summary: "计算 2**3 的值" },
    ] }, new Date()).rows;
    expect(rows[0]).toMatchObject({ primaryText: "记录 粗斜体", secondaryText: "您婆婆哦信心", summary });
    expect(rows[1].secondaryText).toBe("计算 2**3 的值");
  });

  it("笔记工具栏：列表前缀切换与保存时按行包装样式", () => {
    expect(toggleNoteListPrefix("第一行", "ol")).toBe("1. 第一行");
    expect(noteListKindOf("1. 第一行")).toBe("ol");
    expect(toggleNoteListPrefix("1. 第一行", "ul")).toBe("- 第一行");
    expect(noteListKindOf("- 第一行")).toBe("ul");
    expect(toggleNoteListPrefix("- 第一行", "ul")).toBe("第一行");
    expect(toggleNoteListPrefix("a\n- b", "ol")).toBe("a\n1. b");
    expect(noteListKindOf("a\n1. b")).toBe("ol");

    expect(applyNoteMarks("hello", true, false, false, false)).toBe("**hello**");
    expect(applyNoteMarks("1. hello", false, true, true, false)).toBe("1. *~~hello~~*");
    expect(applyNoteMarks(" ", true, true, true, true)).toBe(" ");
  });

  it("笔记富文本：Markdown 与编辑器 delta 互转并映射光标", () => {
    const runs = noteMarkdownToRuns("**粗** ~~删~~ <u>下</u> *斜*\n2. 行");
    expect(runs.map((r) => [r.text, r.bold, r.italic, r.strike, r.underline])).toEqual([
      ["粗", true, false, false, false],
      [" ", false, false, false, false],
      ["删", false, false, true, false],
      [" ", false, false, false, false],
      ["下", false, false, false, true],
      [" ", false, false, false, false],
      ["斜", false, true, false, false],
      ["\n", false, false, false, false],
      ["2. 行", false, false, false, false],
    ]);
    expect(noteMarkdownPlainText("**粗体**\n<u>下划线</u>")).toBe("粗体\n下划线");

    const delta = JSON.parse(JSON.stringify(noteMarkdownToDelta("**粗** 普通\n<u>下</u>"))) as any;
    expect(delta.ops).toEqual([
      { insert: "粗", attributes: { bold: true } },
      { insert: " 普通" },
      { insert: "\n" },
      { insert: "下", attributes: { underline: true } },
      { insert: "\n" },
    ]);
    expect(noteDeltaPlainText(delta)).toBe("粗 普通\n下");
    expect(noteDeltaToMarkdown(delta).markdown).toBe("**粗** 普通\n<u>下</u>");
    expect(noteDeltaToMarkdown(delta, 0).cursor).toBe(2);
    expect(noteDeltaToMarkdown(delta, 1).cursor).toBe(5);
    expect(noteDeltaToMarkdown({ ops: [{ insert: "\n" }] }).markdown).toBe("");

    const marked = applyNoteMarks("hello", true, true, true, true);
    const roundTrip = JSON.parse(JSON.stringify(noteMarkdownToDelta(marked))) as any;
    expect(noteDeltaToMarkdown(roundTrip).markdown).toBe(marked);
  });

  it("Markdown 收藏按笔记归类并可读取完整正文", () => {
    const note = parseFavoriteListData({ items: [{ id: "72", itemType: "markdown", summary: "文字" }] }, now).rows[0];
    applyFavoriteLocalMeta(note, null, "作者");
    expect(note.isNote).toBe(true);
    expect(note.typeLabel).toBe("富文本");
    expect(note.metaIcon).toBe("");
    expect(extractFavoriteEditableText({ content: { text: "文字\n![audio](/api/f/a)" } })).toBe("文字\n![audio](/api/f/a)");
  });

  it("新建笔记按 direct+markdown 提交，更新只传 id 与 text", async () => {
    requestMock.mockReset();
    requestMock.mockResolvedValue({ code: "0000", data: { id: "99" } });
    await apiFavoriteAddNote('带"引号"\n第二行');
    expect(requestMock).toHaveBeenCalledWith({
      url: "/api/favorite/add",
      method: "POST",
      data: '{"source":"direct","itemType":"markdown","text":"带\\"引号\\"\\n第二行"}',
      suppressErrorToast: true,
    });
    requestMock.mockClear();
    await apiFavoriteUpdateNote("225429701454200828", "更新正文");
    expect(requestMock).toHaveBeenCalledWith({
      url: "/api/favorite/update",
      method: "POST",
      data: '{"id":225429701454200828,"text":"更新正文"}',
      suppressErrorToast: true,
    });
  });

  it("单条收藏移除最后一个标签时提交空数组，其他字段省略", async () => {
    requestMock.mockClear();
    await apiFavoriteUpdate("225429701454200828", null, null, []);
    expect(requestMock).toHaveBeenCalledWith(expect.objectContaining({
      url: "/api/favorite/update",
      data: '{"id":225429701454200828,"tags":[]}',
    }));
    await apiFavoriteUpdate("225429701454200828", "收藏标题", null, null);
    expect(requestMock).toHaveBeenLastCalledWith(expect.objectContaining({
      url: "/api/favorite/update",
      data: '{"id":225429701454200828,"title":"收藏标题"}',
    }));
  });

  it("全局标签管理使用独立接口和标签名，不调用删除收藏接口", async () => {
    requestMock.mockClear();
    await apiFavoriteRenameTag("项目 A", "项目 B");
    await apiFavoriteDeleteTag("项目 B");
    expect(requestMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
      url: "/api/favorite/tag/rename",
      data: { oldName: "项目 A", newName: "项目 B" },
    }));
    expect(requestMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
      url: "/api/favorite/tag/delete",
      data: { name: "项目 B" },
    }));
  });

  it("重新编辑文本时保留原正文，仅有摘要时不允许回写", () => {
    const original = "  **预览**\n\n![图片](https://e.com/a.png)\n";
    expect(extractFavoriteEditableText({ content: { text: original } })).toBe(original);
    expect(extractFavoriteEditableText({ content: JSON.stringify({ text: original }) })).toBe(original);
    expect(extractFavoriteEditableText({ summary: "预览" })).toBeNull();
  });

  it("收藏选择后插入笔记：资源转成附件 Markdown，笔记取完整正文，链接取地址", () => {
    const linkRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "81", itemType: "link", title: "卡片", summary: "摘要", url: "https://e.com/card", tags: [] }],
    }, now).rows[0];
    expect(favoriteRowNoteContent(linkRow, { itemType: "link", content: { url: "https://e.com/detail" } })).toBe("https://e.com/detail");
    expect(favoriteRowNoteContent(linkRow, null)).toBe("https://e.com/card");

    const noteRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "82", itemType: "markdown", source: "direct", title: "截断", summary: "预览", tags: [] }],
    }, now).rows[0];
    expect(favoriteRowNoteContent(noteRow, { itemType: "markdown", content: { text: "完整正文\n![image](/api/f/a.jpg)" } }))
      .toBe("完整正文\n![image](/api/f/a.jpg)");

    const imageRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "83", itemType: "image", title: "图", coverUrl: "/api/f/cover.jpg", tags: [] }],
    }, now).rows[0];
    expect(favoriteRowNoteContent(imageRow, { itemType: "image", fileUrl: "/api/f/a.jpg" })).toBe("![image](/api/f/a.jpg)");
    expect(favoriteRowNoteContent(imageRow, null)).toBe("![image](/api/f/cover.jpg)");

    const videoRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "84", itemType: "video", title: "视频", summary: "", tags: [] }],
    }, now).rows[0];
    expect(favoriteRowNoteContent(videoRow, { itemType: "video", videoUrl: "https://e.com/v.mp4" })).toBe("![video](https://e.com/v.mp4)");

    const fileRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "85", itemType: "file", title: "报告", summary: "", fileSize: 100, tags: [] }],
    }, now).rows[0];
    const fileDetail = { itemType: "file", fileUrl: "/api/f/report", fileName: "报告.pdf", fileSize: "86016" };
    expect(favoriteRowNoteContent(fileRow, fileDetail)).toBe("[报告.pdf](/api/f/report)");
    expect(favoriteRowFileAttachmentUrl(fileRow, fileDetail)).toBe("/api/f/report");
    expect(favoriteRowFileSize(fileRow, fileDetail)).toBe(86016);
  });

  it("收藏选择后插入笔记的文本：链接取地址，聊天记录取标题与两条预览", () => {
    const linkRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "50", itemType: "link", title: "纯链接", summary: "", url: "https://e.com/a", tags: [] }],
    }, now).rows[0];
    expect(favoriteRowNoteLine(linkRow)).toBe("https://e.com/a");

    const textRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "51", itemType: "text", title: "", summary: "笔记正文", tags: [] }],
    }, now).rows[0];
    expect(favoriteRowNoteLine(textRow)).toBe("笔记正文");

    const recordRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "52", itemType: "chat_record", title: "群聊的聊天记录", summary: "张三：一\n李四：二\n王五：三", tags: [] }],
    }, now).rows[0];
    expect(favoriteRowNoteLine(recordRow)).toBe("群聊的聊天记录\n张三：一\n李四：二");
  });

  it("收藏逐条转发：笔记正文与资源拆条，链接与媒体归一成对应消息形态", () => {
    const noteRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "91", itemType: "markdown", source: "direct", title: "笔记", summary: "摘要", tags: [] }],
    }, now).rows[0];
    const noteItems = buildFavoriteForwardItems(noteRow, {
      itemType: "markdown",
      content: { text: "完整正文\n![image](/api/f/a.jpg)\n![audio](/api/f/voice)\n[报告.pdf](/api/f/report)" },
    });
    expect(noteItems.map((item) => item.kind)).toEqual(["text", "image", "audio", "file"]);
    expect(noteItems[0].text).toBe("完整正文");
    expect(noteItems[1]).toMatchObject({ kind: "image", url: "/api/f/a.jpg", mime: "image/jpeg" });
    expect(noteItems[2]).toMatchObject({ kind: "audio", url: "/api/f/voice", mime: "audio/wav" });
    expect(noteItems[3]).toMatchObject({ kind: "file", url: "/api/f/report", fileName: "报告.pdf" });

    const linkRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "92", itemType: "link", title: "示例链接", summary: "链接说明", tags: [] }],
    }, now).rows[0];
    const linkItems = buildFavoriteForwardItems(linkRow, { itemType: "link", url: "https://e.com/doc", title: "详情标题" });
    expect(linkItems).toHaveLength(1);
    expect(linkItems[0].kind).toBe("card");
    expect(linkItems[0].title).toBe("详情标题");
    expect(linkItems[0].url).toBe("https://e.com/doc");
    expect(linkItems[0].text).toBe("链接说明");

    const imageRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "93", itemType: "image", title: "图", tags: [] }],
    }, now).rows[0];
    const imageItems = buildFavoriteForwardItems(imageRow, { itemType: "image", fileUrl: "/api/f/a.jpg", fileName: "a.jpg", mimeType: "image/png" });
    expect(imageItems).toHaveLength(1);
    expect(imageItems[0]).toMatchObject({ kind: "image", url: "/api/f/a.jpg", fileName: "a.jpg", mime: "image/png" });

    const fileRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "94", itemType: "file", title: "报告", summary: "", fileSize: 100, tags: [] }],
    }, now).rows[0];
    const fileItems = buildFavoriteForwardItems(fileRow, { itemType: "file", fileUrl: "/api/f/report", fileName: "报告.pdf", fileSize: "86016" });
    expect(fileItems).toHaveLength(1);
    expect(fileItems[0]).toMatchObject({
      kind: "file",
      url: "/api/f/report",
      fileName: "报告.pdf",
      fileSize: 86016,
      mime: "application/octet-stream",
    });
  });

  it("收藏逐条转发：聊天记录转合并转发快照，不把本机路径写进快照", () => {
    const recordRow = parseFavoriteListData({
      total: 1,
      items: [{ id: "95", itemType: "chat_record", title: "群聊的聊天记录", summary: "", tags: [] }],
    }, now).rows[0];
    const detail = {
      itemType: "chat_record",
      content: {
        items: [
          { senderName: "张三", sendTime: 1700000000000, msgType: "text", text: "你好" },
          {
            senderName: "李四",
            sendTime: 1700000001000,
            msgType: "image",
            attachments: [
              { kind: "image", url: "/api/f/a.jpg", fileName: "a.jpg" },
              { kind: "image", url: "/data/storage/el2/base/cache/local.jpg", fileName: "local.jpg" },
            ],
          },
        ],
      },
    };
    const merged = buildFavoriteForwardItems(recordRow, detail);
    expect(merged).toHaveLength(1);
    const item = merged[0];
    expect(item.kind).toBe("merge_forward");
    expect(item.mergeTitle).toBe("群聊的聊天记录");
    const items = JSON.parse(item.mergeItemsJson ?? "[]") as Array<Record<string, unknown>>;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ senderName: "张三", msgType: "text", text: "你好" });
    expect(items[1]).toMatchObject({ senderName: "李四", msgType: "image" });
    expect(items[1].attachments).toEqual([{ kind: "image", url: "/api/f/a.jpg", fileName: "a.jpg" }]);
  });

  it("合并转发收藏 items：带 senderId 与附件，旧快照可从头像地址反推 senderId", () => {
    const record = parseFavoriteDetailMergedRecord({
      content: {
        items: [
          { senderId: 11, senderName: "张三", sendTime: 1700000000000, msgType: "image", text: "", attachments: [{ url: "https://e.com/api/f/a.jpg", fileName: "a.jpg", kind: "image" }] },
          { senderName: "李四", sender: { avatarUrl: "https://e.com/api/user/avatar/1794215421/hash" }, sendTime: 1700000001000, msgType: "text", text: "你好" },
          { senderName: "王五", senderAvatar: "/var/mobile/local-avatar.jpg", sendTime: 0, text: "本地头像" },
        ],
      },
    });
    expect(resolveMergeItemSenderId(record.items[0])).toBe("11");
    expect(resolveMergeItemSenderId(record.items[1])).toBe("1794215421");
    expect(resolveMergeItemSenderId(record.items[2])).toBe("");

    const json = buildFavoriteChatRecordItemsJson(record.items, "未知用户");
    const arr = JSON.parse(json) as Array<Record<string, any>>;
    expect(arr).toHaveLength(3);
    expect(arr[0]).toMatchObject({ role: "USER", senderId: 11, senderName: "张三" });
    expect(arr[0].attachments).toEqual([
      { fileUrl: "https://e.com/api/f/a.jpg", fileName: "a.jpg", mimeType: "image/jpeg" },
    ]);
    expect(arr[1]).toMatchObject({ senderId: 1794215421, senderName: "李四", text: "你好" });
    expect(typeof arr[1].time).toBe("string");
    expect(arr[2].senderId).toBeUndefined();
    expect(arr[2].senderName).toBe("王五");
    expect(json.indexOf('"senderId":1794215421')).toBeGreaterThan(0);

    requestMock.mockClear();
    requestMock.mockResolvedValue({ code: "0000", data: { id: 7 } });
    return apiFavoriteAddChatRecord(json, "群聊的聊天记录").then(() => {
      expect(requestMock).toHaveBeenCalledWith({
        url: "/api/favorite/add",
        method: "POST",
        data: `{"source":"direct","itemType":"chat_record","title":"群聊的聊天记录","items":${json}}`,
        suppressErrorToast: true,
      });
    });
  });
});

it("sends direct resource fields and itemType to the favorite endpoint", async () => {
  requestMock.mockResolvedValue({ code: "0000", data: { id: "1" } });
  await apiFavoriteAddDirect("video", { fileKey: "clip.mp4", fileUrl: "/api/f/clip.mp4", mimeType: "video/mp4" });
  expect(requestMock).toHaveBeenLastCalledWith({
    url: "/api/favorite/add", method: "POST", suppressErrorToast: true,
    data: { source: "direct", itemType: "video", fileKey: "clip.mp4", fileUrl: "/api/f/clip.mp4", mimeType: "video/mp4" },
  });
});

it("hides the placeholder in new and legacy direct media favorites", () => {
  const rows = parseFavoriteListData({ items: [
    { id: "1", source: "direct", itemType: "image", summary: "分享", fileKey: "photo.png" },
    { id: "2", source: "direct", itemType: "markdown", title: "分享", summary: "分享\n\n![video](/api/f/clip.mp4)" },
    { id: "3", source: "direct", itemType: "text", summary: "分享" },
  ] }, new Date()).rows;
  expect(rows[0]).toMatchObject({ primaryText: "", coverUrl: "/api/f/photo.png" });
  expect(rows[1]).toMatchObject({ primaryText: "", secondaryText: "", noteCoverIsVideo: true });
  expect(rows[2].primaryText).toBe("分享");
});

it("reads senders from origin for single messages and from each item for merged records", () => {
  const time = "2026-12-20T10:00:00Z";
  const sender = { senderId: "225429701454200828", senderName: "雷哥", senderAvatar: "/api/f/avatar", time };
  const single = { itemType: "text", content: JSON.stringify({ text: "你好", origin: sender }) };
  expect(extractFavoriteMessageOrigin(single)).toMatchObject({ senderId: sender.senderId, senderName: sender.senderName, senderAvatar: sender.senderAvatar, sendTime: Date.parse(time) });
  expect(readFavoriteSourceName(single)).toBe("雷哥");
  const merged = { itemType: "chat_record", content: { conversationTitle: "产品群", conversationType: "GROUP",
    conversationAvatar: "/api/f/group", items: [{ ...sender, role: "USER", text: "你好", attachments: [], location: null }] } };
  expect(readFavoriteSourceName(merged)).toBe("产品群");
  expect(parseFavoriteDetailMergedRecord(merged)).toMatchObject({
    title: "产品群", conversationType: "GROUP", conversationAvatar: "/api/f/group", items: [
      { senderId: sender.senderId, senderName: sender.senderName, senderAvatar: sender.senderAvatar, sendTime: Date.parse(time) },
    ],
  });
});


it("presents direct article links and recoverable older favorites as cards", () => {
  const url = "https://m.toutiao.com/is/example/";
  const rows = parseFavoriteListData({ items: [
    { id: "71", source: "direct", itemType: "link", content: { actionUrl: url } },
    { id: "72", source: "direct", itemType: "text", title: "文章标题", summary: "推荐阅读 " + url + "。" },
    { id: "73", source: "direct", itemType: "markdown", summary: "[文章标题](" + url + ")" },
    { id: "74", source: "direct", itemType: "markdown", summary: "说明\n![image](/api/f/cover.jpg)" },
  ] }, new Date()).rows;
  expect(rows.slice(0, 3).map(row => [row.linkUrl, row.showSharedLinkCard, row.isNote])).toEqual(
    Array.from({ length: 3 }, () => [url, true, false]));
  expect(rows[0].primaryText).toBe("m.toutiao.com");
  expect(rows[2].primaryText).toBe("文章标题");
  expect(rows[3].isNote).toBe(true);
});

it("extracts valid location content across list/detail shapes and preserves hydrated points", () => {
  const point = { latitude: 30.5, longitude: 104.1, name: "广场", address: "成都" };
  for (const content of [point, { location: point }, JSON.stringify({ location: JSON.stringify(point) })]) {
    expect(extractFavoriteLocation({ itemType: "location", content })).toMatchObject(point);
  }
  expect(extractFavoriteLocation({ itemType: "location", location: point })).toMatchObject(point);
  expect(extractFavoriteLocation({ itemType: "location", content: { location: { name: "缺少坐标" } } })).toBeNull();
  expect(extractFavoriteLocation({ itemType: "location", content: { latitude: 91, longitude: 104 } })).toBeNull();
  const previous = parseFavoriteListData({ items: [{ id: "90", itemType: "location", content: { location: point } }] }, new Date()).rows;
  expect(previous[0]).toMatchObject({ location: point, isNote: false, typeLabel: "位置" });
  const next = parseFavoriteListData({ items: [{ id: "90", itemType: "location" }] }, new Date()).rows;
  reuseFavoriteListDetails(next, previous);
  expect(next[0].location).toMatchObject(point);
  const legacy = parseFavoriteListData({ items: [{ id: "91", itemType: "text", source: "direct",
    summary: "https://uri.amap.com/marker?position=104.1,30.5&name=广场" }] }, new Date()).rows[0];
  expect(legacy).toMatchObject({ itemType: "location", location: { latitude: 30.5, longitude: 104.1 }, isNote: false });
});

it("renders IM location favorites from the server lat/lng contract", () => {
  const location = { lat: 30.5, lng: 104.1, coordType: "gcj02", name: "体育馆", address: "示例路313号" };
  const content = { ...location, origin: { senderId: "55", senderName: "发送人", time: "2026-12-22T11:05:10Z" } };
  const detail = { id: "148", itemType: "location", source: "im", sourceRef: "100",
    title: location.name, summary: location.address, content };
  const expected = { latitude: location.lat, longitude: location.lng, name: location.name, address: location.address };
  for (const value of [content, JSON.stringify(content), { location }]) {
    expect(extractFavoriteLocation({ ...detail, content: value })).toMatchObject(expected);
  }
  const row = parseFavoriteListData({ items: [detail] }, now).rows[0];
  expect(row).toMatchObject({ itemType: "location", location: expected, isNote: false });
  for (const value of [{ lat: "30.5", lng: 104.1 }, { lat: 91, lng: 104.1 }, { lat: 30.5 },
    { lat: 30.5, lng: Infinity }]) {
    expect(extractFavoriteLocation({ ...detail, content: value })).toBeNull();
  }
});

it("forwards location favorites with coordinates and retains hydrated locations when detail fails", () => {
  const point = { latitude: 30.5, longitude: 104.1, name: "体育馆", address: "示例路" };
  const detail = { itemType: "location", source: "im", content: {
    lat: point.latitude, lng: point.longitude, coordType: "gcj02", name: point.name, address: point.address,
  } };
  const row = parseFavoriteListData({ items: [{ id: "148", itemType: "location", title: point.name }] }, now).rows[0];
  const forwarded = buildFavoriteForwardItems(row, detail);
  expect(forwarded).toHaveLength(1);
  expect(forwarded[0]).toMatchObject({ kind: "location", location: point, text: "" });
  row.location = extractFavoriteLocation(detail);
  expect(buildFavoriteForwardItems(row, null)[0]).toMatchObject({ kind: "location", location: point });
  row.location = null;
  expect(buildFavoriteForwardItems(row, null)).toEqual([]);
});
