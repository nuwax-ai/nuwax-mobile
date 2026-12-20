import { describe, expect, it, vi } from "vitest";
import {
  appendUniqueFavoriteRows,
  applyFavoriteLocalMeta,
  buildFavoriteListBody,
  buildFavoriteTypeTabs,
  computeFavoriteHasMore,
  extractFavoriteDetailLinkUrl,
  extractFavoriteDetailSourceRef,
  formatFavoriteTime,
  isPureLinkFavorite,
  syncFavoriteLinkText,
  parseFavoriteListData,
  parseFavoriteSummaryTags,
} from "@/utils/favorite.uts";
import { apiFavoriteAddImMessage, apiFavoriteDelete, apiFavoriteDetail } from "@/servers/favorite.uts";
import { FavoriteSourceMeta } from "@/utils/favoriteSourceMeta.uts";
import {
  extractFavoriteDetailBodyText,
  extractFavoriteDetailFileUrl,
  extractFavoriteDetailFileName,
  parseFavoriteDetailMergedRecord,
} from "@/utils/favoriteDetail.uts";

const requestMock = vi.hoisted(() => vi.fn());
vi.mock("@/servers/useRequest", () => ({ default: requestMock }));

vi.mock("@/utils/i18n", () => {
  const translations: Record<string, string> = {
    "Mobile.Favorite.all": "全部",
    "Mobile.Favorite.typeMedia": "图片与视频",
    "Mobile.Favorite.typeFile": "文件",
    "Mobile.Favorite.typeLink": "链接",
    "Mobile.Favorite.typeLocation": "位置",
    "Mobile.Favorite.typeText": "笔记",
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
  it("类型页签不含全部，默认首项为图片与视频", () => {
    const tabs = buildFavoriteTypeTabs();
    expect(tabs.map((tab) => tab.key)).toEqual([
      "media",
      "file",
      "link",
      "location",
      "text",
      "chat_record",
    ]);
    expect(tabs[0].itemTypes).toEqual(["image", "video"]);
  });

  it("请求体只带非空筛选项并保留类型数组", () => {
    const withFilters = buildFavoriteListBody(2, 20, ["image", "video"], " 工作 ", " 周报 ");
    expect(withFilters["page"]).toBe(2);
    expect(withFilters["pageSize"]).toBe(20);
    expect(withFilters["itemTypes"]).toEqual(["image", "video"]);
    expect(withFilters["tag"]).toBe("工作");
    expect(withFilters["keyword"]).toBe("周报");

    const all = buildFavoriteListBody(1, 20, [] as string[], "  ", " ");
    expect(all["itemTypes"]).toBeUndefined();
    expect(all["tag"]).toBeUndefined();
    expect(all["keyword"]).toBeUndefined();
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

  it("来源文案：会话名优先，笔记显示笔记图标与当前用户名", () => {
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
    expect(noteRow.metaIcon).toBe("note");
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

  it("合并转发：群聊显示群聊的聊天记录，私聊显示双方聊天记录，最多两条预览与右侧媒体", () => {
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
    expect(groupRow.primaryText).toBe("群聊的聊天记录");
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
  });

  it("收藏详情解析合并转发：兼容 merge 快照与 ChatItem 结构，媒体按类型归类", () => {
    const record = parseFavoriteDetailMergedRecord({
      sourceRef: "225429701454200828",
      id: "1",
      content: {
        title: "研发群聊天记录",
        items: [
          { senderName: "张三", sendTime: 1700000000000, msgType: "text", text: "第一行" },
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
    expect(record.items[1].sendTime).toBeGreaterThan(0);
    expect(record.items[1].images[0].url).toBe("/api/f/a.jpg");
    expect(record.items[2].files[0].fileName).toBe("需求.pdf");
    expect(record.items[2].files[0].size).toBe(1024);
    expect(record.items[3].videos[0].fileName).toBe("v.mp4");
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
});
